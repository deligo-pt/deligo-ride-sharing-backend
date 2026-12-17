import type { Prisma, RideTrackingSession, RideTrackingSessionStatus } from '@prisma/client';
import prisma from '../../config/db';
import { redis } from '../../utils/redis';
import { asDriverId } from '../../types/identity';
import { NotificationService } from '../notification/notification.service';
import { DispatchLocationIntegration } from '../dispatch/dispatch.location.integration';
import { loadLocationConfig } from './location.config';
import {
  LocationCacheKeys,
  TRACKING_ENABLED_RIDE_STATUSES,
  TRACKING_ROOM_PREFIXES,
} from './location.constant';
import { LocationErrors } from './location.errors';
import { LocationCacheService } from './location.cache.service';
import { publishLocationEvent } from './location.events';
import { LocationMetrics, logLocation } from './location.observability';
import type {
  TrackingRideRecord,
  TrackingSnapshot,
  TrackingStatusView,
} from './location.types';

const SESSION_REDIS_TTL_SECONDS = 86_400;

type LatestLocationState = Prisma.DriverLocationStateGetPayload<Record<string, never>>;

const isTargetStatus = (status: string): boolean =>
  TRACKING_ENABLED_RIDE_STATUSES.includes(status as never);

const findTrackingRide = async (rideId: string): Promise<TrackingRideRecord | null> => {
  const ride = await prisma.ride.findFirst({
    where: { id: rideId, isDeleted: false },
    select: {
      id: true,
      rideReference: true,
      status: true,
      customerId: true,
      driverProfileId: true,
      operatorId: true,
      pickupLatitude: true,
      pickupLongitude: true,
      dropoffLatitude: true,
      dropoffLongitude: true,
      customerProfile: { select: { id: true, userId: true } },
      driverProfile: {
        select: {
          id: true,
          userId: true,
          averageRating: true,
          isDeleted: true,
          user: { select: { firstName: true, lastName: true } },
          vehicleAssignments: {
            where: { status: 'ACTIVE' },
            take: 1,
            select: {
              vehicle: {
                select: {
                  vehicleType: true,
                  brand: true,
                  model: true,
                  color: true,
                  licensePlate: true,
                },
              },
            },
          },
        },
      },
    },
  });
  if (!ride) return null;

  const driverProfile = ride.driverProfile;
  const vehicle = driverProfile?.vehicleAssignments[0]?.vehicle ?? null;
  return {
    id: ride.id,
    rideReference: ride.rideReference,
    status: ride.status,
    customerProfileId: ride.customerProfile.id,
    customerUserId: ride.customerProfile.userId,
    driverProfileId: driverProfile?.id ?? null,
    driverUserId: driverProfile?.userId ?? null,
    operatorId: ride.operatorId,
    pickupLatitude: ride.pickupLatitude,
    pickupLongitude: ride.pickupLongitude,
    dropoffLatitude: ride.dropoffLatitude,
    dropoffLongitude: ride.dropoffLongitude,
    driver:
      driverProfile && !driverProfile.isDeleted
        ? {
            id: driverProfile.id,
            firstName: driverProfile.user?.firstName ?? null,
            lastName: driverProfile.user?.lastName ?? null,
            averageRating: driverProfile.averageRating,
            vehicle: vehicle
              ? {
                  vehicleType: vehicle.vehicleType,
                  brand: vehicle.brand,
                  model: vehicle.model,
                  color: vehicle.color ?? null,
                  licensePlate: vehicle.licensePlate,
                }
              : null,
          }
        : null,
  };
};

const emitTrackingSocketStatus = (
  rideId: string,
  payload: {
    rideStatus?: string;
    trackingActive: boolean;
    trackingEnabled: boolean;
    canTrack: boolean;
    status: string;
    sessionId?: string | null;
    connectionStatus?: 'LIVE' | 'DEGRADED' | 'ENDED';
    freshness?: 'FRESH' | 'STALE' | 'UNAVAILABLE';
    stale?: boolean;
    lastUpdatedAt?: string | null;
    driverId?: string | null;
    allowed?: boolean;
    reason?: string | null;
  },
): void => {
  const io = NotificationService.getIo();
  if (!io) return;
  try {
    io.to(TRACKING_ROOM_PREFIXES.ride(rideId)).emit('ride:tracking:status', {
      rideId,
      ...payload,
    });
  } catch (err) {
    logLocation('warn', {
      operation: 'socket:tracking-status',
      rideId,
      code: 'LOCATION_SOCKET_EMIT_FAILED',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }
};

const writeSessionRedis = async (session: RideTrackingSession, ride: TrackingRideRecord): Promise<void> => {
  try {
    const payload = {
      sessionId: session.id,
      rideId: session.rideId,
      driverId: session.driverProfileId,
      customerId: session.customerProfileId,
      operatorId: ride.operatorId,
      status: session.status,
      startedAt: session.startedAt.toISOString(),
    };
    await redis.set(
      LocationCacheKeys.rideTracking(session.rideId),
      JSON.stringify(payload),
      'EX',
      SESSION_REDIS_TTL_SECONDS,
    );
    await redis.del(LocationCacheKeys.rideParticipants(session.rideId));
    await redis.sadd(
      LocationCacheKeys.rideParticipants(session.rideId),
      `customer:${session.customerProfileId}`,
      `driver:${session.driverProfileId}`,
    );
    await redis.expire(LocationCacheKeys.rideParticipants(session.rideId), SESSION_REDIS_TTL_SECONDS);
  } catch (err) {
    LocationMetrics.increment('redisUpdateFailures');
    logLocation('warn', {
      operation: 'tracking:session-cache',
      rideId: session.rideId,
      code: 'LOCATION_CACHE_UNAVAILABLE',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }
};

const emitSessionRevoked = async (input: {
  session: RideTrackingSession;
  nextStatus: 'COMPLETED' | 'CANCELLED' | 'REVOKED';
  reason: string;
  eventName: 'ride.tracking.completed' | 'ride.tracking.revoked';
}): Promise<void> => {
  const io = NotificationService.getIo();
  if (io) {
    try {
      io.to(TRACKING_ROOM_PREFIXES.ride(input.session.rideId)).emit('ride:tracking:status', {
        rideId: input.session.rideId,
        trackingActive: false,
        trackingEnabled: true,
        canTrack: false,
        status: input.nextStatus,
        sessionId: input.session.id,
        connectionStatus: 'ENDED' as const,
        reason: input.reason,
        allowed: false,
      });
      io.to(TRACKING_ROOM_PREFIXES.customer(input.session.customerProfileId)).emit(
        'ride:tracking:status',
        {
          rideId: input.session.rideId,
          trackingActive: false,
          trackingEnabled: true,
          canTrack: false,
          status: input.nextStatus,
          sessionId: input.session.id,
          connectionStatus: 'ENDED' as const,
          reason: input.reason,
          allowed: false,
        },
      );
      io.to(TRACKING_ROOM_PREFIXES.driver(input.session.driverProfileId)).emit(
        'driver:tracking:stopped',
        {
          driverId: input.session.driverProfileId,
          rideId: input.session.rideId,
          sessionId: input.session.id,
          status: input.nextStatus,
          reason: input.reason,
        },
      );
      io.in(TRACKING_ROOM_PREFIXES.ride(input.session.rideId)).socketsLeave(
        TRACKING_ROOM_PREFIXES.ride(input.session.rideId),
      );
    } catch (err) {
      logLocation('warn', {
        operation: 'socket:tracking-revoke',
        rideId: input.session.rideId,
        code: 'LOCATION_SOCKET_REVOKE_FAILED',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
    }
  }

  await publishLocationEvent({
    eventName: input.eventName,
    aggregateType: 'RIDE',
    aggregateId: input.session.rideId,
    payload: {
      rideId: input.session.rideId,
      driverId: input.session.driverProfileId,
      customerId: input.session.customerProfileId,
      sessionId: input.session.id,
      reason: input.reason,
    },
  });
  await publishLocationEvent({
    eventName: 'driver.tracking.stopped',
    aggregateType: 'DRIVER',
    aggregateId: input.session.driverProfileId,
    payload: {
      driverId: input.session.driverProfileId,
      rideId: input.session.rideId,
      sessionId: input.session.id,
      status: input.nextStatus,
      reason: input.reason,
    },
  });
};

const closeSessions = async (
  rideId: string,
  nextStatus: 'COMPLETED' | 'CANCELLED' | 'REVOKED',
  reason: string,
): Promise<number> => {
  const sessions = await prisma.rideTrackingSession.findMany({
    where: { rideId, status: 'ACTIVE' },
  });
  if (sessions.length === 0) {
    await redis.del(
      LocationCacheKeys.rideTracking(rideId),
      LocationCacheKeys.rideParticipants(rideId),
      LocationCacheKeys.rideLocation(rideId),
    );
    return 0;
  }
  const now = new Date();
  await prisma.rideTrackingSession.updateMany({
    where: { id: { in: sessions.map((session) => session.id) }, status: 'ACTIVE' },
    data: {
      status: nextStatus,
      endedAt: now,
      ...(nextStatus === 'COMPLETED' ? {} : { revokedAt: now }),
      revocationReason: reason,
    },
  });
  for (const session of sessions) {
    await emitSessionRevoked({
      session,
      nextStatus,
      reason,
      eventName: nextStatus === 'COMPLETED' ? 'ride.tracking.completed' : 'ride.tracking.revoked',
    });
  }
  await redis.del(
    LocationCacheKeys.rideTracking(rideId),
    LocationCacheKeys.rideParticipants(rideId),
    LocationCacheKeys.rideLocation(rideId),
  );
  LocationMetrics.increment('sessionsClosed', sessions.length);
  return sessions.length;
};

/**
 * Ensures the durable tracking session for a Ride matches the authoritative Ride assignment/status.
 * It is idempotent and safe to call from event subscribers, socket joins, HTTP reads and the
 * ingestion/broadcast path (lazy revocation closes the race between an assignment change and async
 * outbox delivery).
 */
const ensureActiveSessionForRide = async (
  ride: TrackingRideRecord,
): Promise<RideTrackingSession | null> => {
  const activeSessions = await prisma.rideTrackingSession.findMany({
    where: { rideId: ride.id, status: 'ACTIVE' },
  });

  if (ride.status === 'COMPLETED') {
    await closeSessions(ride.id, 'COMPLETED', 'RIDE_COMPLETED');
    return null;
  }
  if (ride.status === 'CANCELLED') {
    await closeSessions(ride.id, 'CANCELLED', 'RIDE_CANCELLED');
    return null;
  }
  if (ride.status === 'NO_DRIVER_FOUND' || ride.status === 'EXPIRED') {
    await closeSessions(ride.id, 'REVOKED', `RIDE_${ride.status}`);
    return null;
  }
  if (!isTargetStatus(ride.status) || !ride.driverProfileId || !ride.driver) {
    if (activeSessions.length > 0) {
      await closeSessions(ride.id, 'REVOKED', 'RIDE_TRACKING_NOT_ELIGIBLE');
    }
    return null;
  }

  if (activeSessions.length > 0) {
    const freshSession = activeSessions.find(
      (session) =>
        session.driverProfileId === ride.driverProfileId &&
        session.customerProfileId === ride.customerProfileId,
    );
    if (freshSession) {
      if (activeSessions.length > 1) {
        await prisma.rideTrackingSession.updateMany({
          where: {
            rideId: ride.id,
            status: 'ACTIVE',
            id: { not: freshSession.id },
          },
          data: {
            status: 'REVOKED',
            endedAt: new Date(),
            revokedAt: new Date(),
            revocationReason: 'DUPLICATE_ACTIVE_SESSION',
          },
        });
      }
      await writeSessionRedis(freshSession, ride);
      return freshSession;
    }

    // The Driver or Customer changed (reassignment): revoke the previous tracking generation first
    // so the previous Customer can never receive live updates again.
    await closeSessions(ride.id, 'REVOKED', 'RIDE_DRIVER_REASSIGNED');
  }

  try {
    const session = await prisma.rideTrackingSession.create({
      data: {
        rideId: ride.id,
        driverProfileId: ride.driverProfileId,
        customerProfileId: ride.customerProfileId,
        status: 'ACTIVE',
        metadata: { operatorId: ride.operatorId } as never,
      },
    });
    await writeSessionRedis(session, ride);
    await publishLocationEvent({
      eventName: 'ride.tracking.started',
      aggregateType: 'RIDE',
      aggregateId: ride.id,
      payload: {
        rideId: ride.id,
        driverId: ride.driverProfileId,
        customerId: ride.customerProfileId,
        sessionId: session.id,
        operatorId: ride.operatorId,
      },
    });
    await publishLocationEvent({
      eventName: 'driver.tracking.started',
      aggregateType: 'DRIVER',
      aggregateId: ride.driverProfileId,
      payload: { driverId: ride.driverProfileId, rideId: ride.id, sessionId: session.id },
    });
    const io = NotificationService.getIo();
    if (io) {
      io.to(TRACKING_ROOM_PREFIXES.ride(ride.id)).emit('ride:tracking:status', {
        rideId: ride.id,
        rideStatus: ride.status,
        trackingActive: true,
        trackingEnabled: true,
        canTrack: true,
        status: 'ACTIVE',
        sessionId: session.id,
        connectionStatus: 'LIVE',
        driverId: ride.driverProfileId,
      });
      io.to(TRACKING_ROOM_PREFIXES.driver(ride.driverProfileId)).emit(
        'driver:tracking:started',
        {
          driverId: ride.driverProfileId,
          rideId: ride.id,
          sessionId: session.id,
          status: 'ACTIVE',
        },
      );
    }
    return session;
  } catch (err) {
    // A concurrent caller may have created the single ACTIVE session (partial unique index).
    const raced = await prisma.rideTrackingSession.findFirst({
      where: { rideId: ride.id, status: 'ACTIVE' },
    });
    if (raced) {
      await writeSessionRedis(raced, ride);
      return raced;
    }
    LocationMetrics.increment('trackingSessionFailures');
    logLocation('error', {
      operation: 'tracking:ensure-session',
      rideId: ride.id,
      code: 'TRACKING_SESSION_CREATE_FAILED',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
    return null;
  }
};

const buildLocationView = async (
  driverProfileId: string,
  config: Awaited<ReturnType<typeof loadLocationConfig>>,
) => {
  const state = await prisma.driverLocationState.findUnique({
    where: { driverProfileId },
  });
  if (!state) {
    return {
      state: null,
      location: null,
      freshness: 'UNAVAILABLE' as const,
      stale: true,
    };
  }
  const fresh =
    state.freshness === 'FRESH' &&
    Date.now() - state.receivedAt.getTime() <= config.updateMaxAgeSeconds * 1_000;
  const location = {
    lat: state.latitude,
    lng: state.longitude,
    latitude: state.latitude,
    longitude: state.longitude,
    accuracy: state.accuracy,
    altitude: state.altitude,
    heading: state.heading,
    speed: state.speed,
    timestamp: state.recordedAt.toISOString(),
    recordedAt: state.recordedAt.toISOString(),
    receivedAt: state.receivedAt.toISOString(),
    sequence: state.sequence,
    stale: !fresh,
    freshness: fresh ? ('FRESH' as const) : ('STALE' as const),
  };
  return {
    state,
    location,
    freshness: fresh ? ('FRESH' as const) : ('STALE' as const),
    stale: !fresh,
  };
};

export const LocationTrackingService = {
  loadTrackingRide: findTrackingRide,
  findTrackingRide,
  ensureActiveSessionForRide,

  async syncSessionForRideId(rideId: string): Promise<RideTrackingSession | null> {
    const ride = await findTrackingRide(rideId);
    if (!ride) return null;
    return ensureActiveSessionForRide(ride);
  },

  async getActiveSessionForRide(rideId: string): Promise<RideTrackingSession | null> {
    return prisma.rideTrackingSession.findFirst({
      where: { rideId, status: 'ACTIVE' },
      orderBy: { startedAt: 'desc' },
    });
  },

  async getActiveSessionForDriver(driverProfileId: string): Promise<RideTrackingSession | null> {
    return prisma.rideTrackingSession.findFirst({
      where: { driverProfileId, status: 'ACTIVE' },
      orderBy: { startedAt: 'desc' },
    });
  },

  async revokeSessionsForRide(
    rideId: string,
    status: 'REVOKED' | 'CANCELLED' | 'COMPLETED',
    reason: string,
  ): Promise<number> {
    return closeSessions(rideId, status, reason);
  },

  /** Called by the platform outbox subscribers for ride lifecycle events. */
  async syncFromRideEvent(eventName: string, payload: Record<string, unknown>): Promise<void> {
    const rideId = typeof payload.rideId === 'string' ? payload.rideId : null;
    if (!rideId) return;
    const ride = await findTrackingRide(rideId);
    if (!ride) return;

    if (
      eventName === 'ride.completed' ||
      eventName === 'ride.cancelled' ||
      eventName === 'ride.no_driver_found' ||
      eventName === 'ride.expired' ||
      eventName === 'ride.driver.assigned' ||
      eventName === 'ride.driver.reassigned' ||
      eventName === 'ride.started'
    ) {
      // Re-reads the authoritative Ride; session creation/revocation emits the rider/driver socket
      // and internal events exactly once per lifecycle transition.
      await ensureActiveSessionForRide(ride);
    }
  },

  async getCustomerTrackingSnapshot(
    customerUserId: string,
    rideId: string,
  ): Promise<TrackingSnapshot> {
    const ride = await findTrackingRide(rideId);
    if (!ride) throw LocationErrors.rideNotFound();
    if (ride.customerUserId !== customerUserId) {
      // Hide the existence of another Customer's Ride, matching the existing tracking endpoint.
      LocationMetrics.increment('unauthorizedTrackingAttempts');
      throw LocationErrors.rideNotFound();
    }
    const config = await loadLocationConfig();
    const session = await ensureActiveSessionForRide(ride);
    const locationInfo = ride.driverProfileId
      ? await buildLocationView(ride.driverProfileId, config)
      : { state: null, location: null, freshness: 'UNAVAILABLE' as const, stale: true };
    const isTerminal = ['COMPLETED', 'CANCELLED', 'NO_DRIVER_FOUND', 'EXPIRED'].includes(ride.status);

    let sessionStatus: RideTrackingSessionStatus | 'NONE' = 'NONE';
    if (session) sessionStatus = session.status;
    else if (ride.status === 'COMPLETED') sessionStatus = 'COMPLETED';
    else if (ride.status === 'CANCELLED') sessionStatus = 'CANCELLED';
    else if (isTerminal) sessionStatus = 'REVOKED';

    const trackingActive = Boolean(session) && isTargetStatus(ride.status);
    const freshness = trackingActive ? locationInfo.freshness : 'UNAVAILABLE';
    const stale = trackingActive ? locationInfo.stale : true;
    const location = trackingActive ? locationInfo.location : null;
    const lastKnownLocation = trackingActive ? locationInfo.location : null;
    const available = Boolean(trackingActive && ride.driver && locationInfo.state);

    return {
      rideId: ride.id,
      rideReference: ride.rideReference,
      status: ride.status,
      rideStatus: ride.status,
      bookingStatus: ride.status,
      available,
      driver: trackingActive ? ride.driver : null,
      location,
      tracking: {
        active: trackingActive,
        status: sessionStatus,
        sessionId: session?.id ?? null,
        connectionStatus: trackingActive
          ? freshness === 'FRESH'
            ? 'LIVE'
            : 'DEGRADED'
          : 'ENDED',
      },
      freshness,
      stale,
      lastUpdatedAt: trackingActive ? locationInfo.state?.receivedAt.toISOString() ?? null : null,
      lastKnownLocation,
      trackingEnabled: trackingActive,
      canTrack: trackingActive,
    };
  },

  async getCustomerTrackingStatus(
    customerUserId: string,
    rideId: string,
  ): Promise<TrackingStatusView> {
    const snapshot = await this.getCustomerTrackingSnapshot(customerUserId, rideId);
    return {
      rideId: snapshot.rideId,
      rideReference: snapshot.rideReference,
      rideStatus: snapshot.rideStatus,
      trackingActive: snapshot.tracking.active,
      trackingEnabled: snapshot.trackingEnabled,
      canTrack: snapshot.canTrack,
      status: snapshot.tracking.status,
      sessionId: snapshot.tracking.sessionId,
      connectionStatus: snapshot.tracking.connectionStatus,
      freshness: snapshot.freshness,
      stale: snapshot.stale,
      lastUpdatedAt: snapshot.lastUpdatedAt,
      driverId: snapshot.driver?.id ?? null,
    };
  },

  /**
   * Validates whether a Customer socket may join a Ride tracking room and returns the initial
   * snapshot. Never trusts a client-provided customerId or driverId.
   */
  async authorizeSocketTrackingJoin(
    customerUserId: string,
    rideId: string,
  ): Promise<{ allowed: boolean; reason?: string; snapshot?: TrackingSnapshot }> {
    try {
      const snapshot = await this.getCustomerTrackingSnapshot(customerUserId, rideId);
      if (!snapshot.tracking.active) {
        return {
          allowed: false,
          reason: 'TRACKING_SESSION_NOT_ACTIVE',
          snapshot,
        };
      }
      if (!snapshot.driver) {
        return { allowed: false, reason: 'RIDE_HAS_NO_ASSIGNED_DRIVER', snapshot };
      }
      if (!snapshot.trackingEnabled) {
        return { allowed: false, reason: 'RIDE_NOT_IN_TRACKING_STATE', snapshot };
      }
      return { allowed: true, snapshot };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'You are not allowed to track this Ride.';
      return { allowed: false, reason: message };
    }
  },

  /** Latest location payload for a ride-scoped broadcast, or null when tracking is not active. */
  async getBroadcastContext(rideId: string, driverProfileId: string): Promise<{
    ride: TrackingRideRecord;
    session: RideTrackingSession;
    state: LatestLocationState;
    fresh: boolean;
  } | null> {
    const ride = await findTrackingRide(rideId);
    if (!ride || ride.driverProfileId !== driverProfileId) return null;
    const session = await ensureActiveSessionForRide(ride);
    if (!session) return null;
    const state = await prisma.driverLocationState.findUnique({
      where: { driverProfileId },
    });
    if (!state) return null;
    const config = await loadLocationConfig();
    const fresh =
      state.freshness === 'FRESH' &&
      Date.now() - state.receivedAt.getTime() <= config.updateMaxAgeSeconds * 1_000;
    return { ride, session, state, fresh };
  },

  room(rideId: string): string {
    return TRACKING_ROOM_PREFIXES.ride(rideId);
  },

  /**
   * Part 15 §4.7 — Part 14 owns availability. On an offline transition the online location cache is
   * invalidated/marked stale only when no active Ride exists. An active Ride continues tracking.
   */
  async handleDriverAvailabilityChanged(driverProfileId: string): Promise<void> {
    const profile = await prisma.driverProfile.findUnique({
      where: { id: driverProfileId },
      select: { isAvailable: true, isDeleted: true },
    });
    if (!profile || profile.isDeleted || profile.isAvailable) return;
    const activeRide = await prisma.ride.findFirst({
      where: {
        driverProfileId,
        isDeleted: false,
        status: { in: [...TRACKING_ENABLED_RIDE_STATUSES] },
      },
      select: { id: true },
    });
    if (activeRide) {
      // Ordinary offline must remove dispatch GEO presence through the Part 14 boundary while the
      // active Ride keeps receiving required location updates and fresh tracking state.
      await DispatchLocationIntegration.onDriverLocationStale(asDriverId(driverProfileId)).catch(
        () => undefined,
      );
      return;
    }
    const changed = await prisma.driverLocationState.updateMany({
      where: { driverProfileId, freshness: 'FRESH' },
      data: { freshness: 'STALE', staleAt: new Date() },
    });
    if (changed.count > 0) {
      await LocationCacheService.markStale(driverProfileId, 'DRIVER_OFFLINE').catch(() => undefined);
      await DispatchLocationIntegration.onDriverLocationStale(asDriverId(driverProfileId)).catch(
        () => undefined,
      );
      LocationMetrics.increment('staleDriversMarked');
    }
  },

  async cleanupOrphanedRideKeys(): Promise<number> {
    try {
      const keys = await redis.keys('ride:tracking:*');
      let removed = 0;
      for (const key of keys) {
        const match = /^ride:tracking:(?!participants:|location:)(.+)$/.exec(key);
        if (!match) continue;
        const rideId = match[1];
        const active = await prisma.rideTrackingSession.findFirst({
          where: { rideId, status: 'ACTIVE' },
          select: { id: true },
        });
        if (active) continue;
        await redis.del(
          LocationCacheKeys.rideTracking(rideId),
          LocationCacheKeys.rideParticipants(rideId),
          LocationCacheKeys.rideLocation(rideId),
        );
        removed += 1;
      }
      return removed;
    } catch (err) {
      LocationMetrics.increment('reconciliationFailures');
      logLocation('warn', {
        operation: 'tracking:cleanup-orphans',
        code: 'LOCATION_RECONCILIATION_FAILED',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
      return 0;
    }
  },
};

export { emitTrackingSocketStatus };
