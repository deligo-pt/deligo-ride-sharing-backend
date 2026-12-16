import type { LocationSource, RideStatus } from '@prisma/client';
import prisma from '../../config/db';
import { redis } from '../../utils/redis';
import { haversineDistanceMeters } from '../../utils/geo.utils';
import { NotificationService } from '../notification/notification.service';
import { DispatchLocationIntegration } from '../dispatch/dispatch.location.integration';
import { loadLocationConfig, type LocationRuntimeConfig } from './location.config';
import {
  ACTIVE_TRACKING_RIDE_STATUSES,
  LocationCacheKeys,
  MAX_FUTURE_TIMESTAMP_SKEW_MS,
  TRACKING_ROOM_PREFIXES,
} from './location.constant';
import { LocationErrors } from './location.errors';
import { LocationCacheService } from './location.cache.service';
import { LocationStateService } from './location.state.service';
import { LocationHistoryService } from './location.history.service';
import { LocationTrackingService } from './location.tracking.service';
import { LocationGeofenceService } from './location.geofence.service';
import { publishLocationEvent } from './location.events';
import { recordLocationRiskSignal } from './location.risk.service';
import { LocationMetrics, logLocation } from './location.observability';
import { LocationUpdateSchema, LegacyLocationUpdateSchema } from './location.validation';
import type {
  CachedLocationPayload,
  DriverTrackingStatus,
  NormalizedLocationUpdate,
} from './location.types';
import { DriverAvailabilityService } from '../../utils/redis';
import { asDriverId } from '../../types/identity';

interface DriverProfileContext {
  id: string;
  userId: string | null;
  isDeleted: boolean;
  accountStatus: string;
  isAvailable: boolean;
  user: { status: string; isDeleted: boolean; role: string } | null;
}

interface ActiveRideContext {
  id: string;
  status: RideStatus;
}

const normalizeStrict = (raw: unknown): NormalizedLocationUpdate => {
  const parsed = LocationUpdateSchema.safeParse(raw);
  if (!parsed.success) {
    throw LocationErrors.invalidPayload(parsed.error.issues[0]?.message ?? 'Invalid location payload.', {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  const v = parsed.data;
  return {
    latitude: v.latitude,
    longitude: v.longitude,
    accuracy: v.accuracy,
    altitude: v.altitude ?? null,
    heading: v.heading ?? null,
    speed: v.speed ?? null,
    recordedAt: new Date(v.timestamp),
    sequence: v.sequence ?? null,
    source: 'GPS',
    deviceId: v.deviceId ?? null,
    sessionId: v.sessionId ?? null,
  };
};

const normalizeLegacy = (
  raw: unknown,
  config: LocationRuntimeConfig,
  source: LocationSource = 'MANUAL',
): NormalizedLocationUpdate => {
  const parsed = LegacyLocationUpdateSchema.safeParse(raw);
  if (!parsed.success) {
    throw LocationErrors.invalidPayload(parsed.error.issues[0]?.message ?? 'Invalid location payload.', {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  const v = parsed.data;
  const latitude = v.latitude ?? v.lat;
  const longitude = v.longitude ?? v.lng;
  if (latitude === undefined || longitude === undefined) {
    throw LocationErrors.invalidCoordinate();
  }
  return {
    latitude,
    longitude,
    // Legacy `{ lat, lng }` clients do not send accuracy: use the configured accepted ceiling so
    // the compatibility adapter still routes through the same validation and distance verification.
    accuracy: v.accuracy ?? config.accuracyMaxMeters,
    altitude: v.altitude ?? null,
    heading: v.heading ?? null,
    speed: v.speed ?? null,
    recordedAt: v.timestamp ? new Date(v.timestamp) : new Date(),
    sequence: v.sequence ?? null,
    source: v.accuracy !== undefined ? 'GPS' : source,
    deviceId: v.deviceId ?? null,
    sessionId: v.sessionId ?? null,
  };
};

const validateUpdateAgainstPolicy = async (
  driverId: string,
  update: NormalizedLocationUpdate,
  config: LocationRuntimeConfig,
): Promise<void> => {
  if (
    !Number.isFinite(update.latitude) ||
    !Number.isFinite(update.longitude) ||
    update.latitude < -90 ||
    update.latitude > 90 ||
    update.longitude < -180 ||
    update.longitude > 180
  ) {
    throw LocationErrors.invalidCoordinate();
  }
  if (!Number.isFinite(update.recordedAt.getTime())) {
    throw LocationErrors.invalidTimestamp();
  }
  const now = Date.now();
  if (update.recordedAt.getTime() > now + MAX_FUTURE_TIMESTAMP_SKEW_MS) {
    throw LocationErrors.invalidTimestamp('The location timestamp is in the future.');
  }
  if (now - update.recordedAt.getTime() > config.updateMaxAgeSeconds * 1_000) {
    throw LocationErrors.staleTimestamp();
  }
  if (!Number.isFinite(update.accuracy) || update.accuracy <= 0) {
    throw LocationErrors.invalidPayload('accuracy must be a positive number.');
  }
  if (update.accuracy > config.accuracyMaxMeters) {
    let count: number;
    try {
      count = await redis.incr(LocationCacheKeys.poorAccuracy(driverId));
      await redis.expire(LocationCacheKeys.poorAccuracy(driverId), 300);
    } catch {
      count = 0;
    }
    if (count >= 3) {
      await recordLocationRiskSignal({
        driverId,
        type: 'REPEATED_POOR_ACCURACY',
        severity: 'LOW',
        details: { accuracy: update.accuracy, maxAccuracyMeters: config.accuracyMaxMeters },
      });
    }
    throw LocationErrors.inaccurateGps(update.accuracy, config.accuracyMaxMeters);
  }
  if (update.speed !== null && (!Number.isFinite(update.speed) || update.speed < 0)) {
    throw LocationErrors.invalidSpeed(update.speed, config.validationMaxSpeedKmh);
  }
  if (update.speed !== null && update.speed > config.validationMaxSpeedKmh) {
    throw LocationErrors.invalidSpeed(update.speed, config.validationMaxSpeedKmh);
  }
  if (update.heading !== null && (!Number.isFinite(update.heading) || update.heading < 0 || update.heading > 360)) {
    throw LocationErrors.invalidHeading(update.heading);
  }
};

const findActiveRide = async (driverProfileId: string): Promise<ActiveRideContext | null> =>
  prisma.ride.findFirst({
    where: {
      driverProfileId,
      isDeleted: false,
      status: { in: [...ACTIVE_TRACKING_RIDE_STATUSES] },
    },
    orderBy: { updatedAt: 'desc' },
    select: { id: true, status: true },
  });

const loadDriverProfile = async (where: { id?: string; userId?: string }): Promise<DriverProfileContext> => {
  const profile = await prisma.driverProfile.findFirst({
    where: where.id ? { id: where.id } : { userId: where.userId },
    select: {
      id: true,
      userId: true,
      isDeleted: true,
      accountStatus: true,
      isAvailable: true,
      user: { select: { status: true, isDeleted: true, role: true } },
    },
  });
  if (!profile) throw LocationErrors.driverProfileNotFound();
  return profile;
};

const detectSuspicion = async (
  driverId: string,
  rideId: string | null,
  update: NormalizedLocationUpdate,
  config: LocationRuntimeConfig,
): Promise<string[]> => {
  if (!config.suspicionEnabled) return [];
  const previous = await prisma.driverLocationState.findUnique({
    where: { driverProfileId: driverId },
    select: {
      latitude: true,
      longitude: true,
      recordedAt: true,
      receivedAt: true,
      speed: true,
      accuracy: true,
    },
  });
  if (!previous) return [];

  const signals: Array<{
    type: 'LARGE_JUMP' | 'IMPOSSIBLE_SPEED' | 'REPEATED_COORDINATES' | 'INCONSISTENT_TIMESTAMP' | 'REPEATED_POOR_ACCURACY';
    severity: 'LOW' | 'MEDIUM' | 'HIGH';
    details: Record<string, unknown>;
  }> = [];

  const distanceMeters = haversineDistanceMeters(
    previous.latitude,
    previous.longitude,
    update.latitude,
    update.longitude,
  );
  const deltaSeconds = (update.recordedAt.getTime() - previous.recordedAt.getTime()) / 1000;
  if (deltaSeconds > 0) {
    const impliedSpeedKmh = (distanceMeters / 1000) / (deltaSeconds / 3600);
    if (impliedSpeedKmh > config.suspicionMaxSpeedKmh) {
      signals.push({
        type: 'IMPOSSIBLE_SPEED',
        severity: 'HIGH',
        details: { impliedSpeedKmh: Math.round(impliedSpeedKmh * 100) / 100, deltaSeconds },
      });
    }
  }
  if (distanceMeters > config.suspicionMaxJumpMeters) {
    signals.push({
      type: 'LARGE_JUMP',
      severity: 'MEDIUM',
      details: { distanceMeters: Math.round(distanceMeters * 100) / 100 },
    });
  }
  if (distanceMeters < 1 && ((update.speed ?? 0) > 1 || (previous.speed ?? 0) > 1)) {
    signals.push({
      type: 'REPEATED_COORDINATES',
      severity: 'MEDIUM',
      details: { reportedSpeed: update.speed ?? previous.speed ?? null },
    });
  }
  if (update.recordedAt.getTime() - Date.now() > 2_000) {
    signals.push({
      type: 'INCONSISTENT_TIMESTAMP',
      severity: 'LOW',
      details: { clockSkewMs: update.recordedAt.getTime() - Date.now() },
    });
  }

  const emitted: string[] = [];
  for (const signal of signals) {
    await recordLocationRiskSignal({
      driverId,
      rideId,
      type: signal.type,
      severity: signal.severity,
      details: signal.details,
    });
    emitted.push(signal.type);
  }
  return emitted;
};

const buildLocationEventPayload = (input: {
  driverId: string;
  rideId: string | null;
  update: NormalizedLocationUpdate;
  receivedAt: Date;
  trackingActive: boolean;
  sessionId: string | null;
}) => ({
  driverId: input.driverId,
  rideId: input.rideId,
  sequence: input.update.sequence,
  source: input.update.source,
  receivedAt: input.receivedAt.toISOString(),
  trackingActive: input.trackingActive,
  sessionId: input.sessionId,
});

const broadcastToTrackingRooms = async (input: {
  rideId: string;
  driverId: string;
  update: NormalizedLocationUpdate;
  receivedAt: Date;
  fresh: boolean;
}): Promise<boolean> => {
  const context = await LocationTrackingService.getBroadcastContext(input.rideId, input.driverId);
  if (!context || !context.fresh) return false;

  const payload = {
    rideId: input.rideId,
    driverId: input.driverId,
    latitude: input.update.latitude,
    longitude: input.update.longitude,
    lat: input.update.latitude,
    lng: input.update.longitude,
    accuracy: input.update.accuracy,
    altitude: input.update.altitude,
    heading: input.update.heading,
    speed: input.update.speed,
    timestamp: input.update.recordedAt.toISOString(),
    lastUpdatedAt: input.receivedAt.toISOString(),
    receivedAt: input.receivedAt.toISOString(),
    sequence: input.update.sequence,
    stale: false as const,
    freshness: 'FRESH' as const,
  };

  try {
    await redis.set(
      LocationCacheKeys.rideLocation(input.rideId),
      JSON.stringify(payload),
      'EX',
      86_400,
    );
  } catch (err) {
    LocationMetrics.increment('redisUpdateFailures');
    logLocation('warn', {
      operation: 'broadcast:ride-location-cache',
      rideId: input.rideId,
      driverId: input.driverId,
      code: 'LOCATION_CACHE_UNAVAILABLE',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  const io = NotificationService.getIo();
  if (io) {
    const rideRoom = TRACKING_ROOM_PREFIXES.ride(input.rideId);
    const customerRoom = TRACKING_ROOM_PREFIXES.customer(context.session.customerProfileId);
    let emitter = io.to(rideRoom).to(customerRoom);
    const operatorIds = new Set<string>();
    if (context.ride.operatorId) operatorIds.add(context.ride.operatorId);
    try {
      const associations = await prisma.driverOperatorAssociation.findMany({
        where: { driverProfileId: input.driverId, status: 'ACTIVE' },
        select: { tvdeOperatorId: true },
      });
      for (const association of associations) operatorIds.add(association.tvdeOperatorId);
    } catch {
      // Operator room fan-out is best effort.
    }
    for (const operatorId of operatorIds) {
      emitter = emitter.to(TRACKING_ROOM_PREFIXES.operator(operatorId));
    }
    emitter.emit('ride:tracking:location', payload);
    LocationMetrics.increment('locationsBroadcast');
  }
  return true;
};

export const LocationIngestionService = {
  async ingestForUserId(
    driverUserId: string,
    payload: unknown,
    options: {
      transport: 'HTTP' | 'SOCKET' | 'LEGACY';
      source?: LocationSource;
      legacy?: boolean;
      correlationId?: string | null;
    } = { transport: 'HTTP' },
  ) {
    const profile = await loadDriverProfile({ userId: driverUserId });
    return this.ingestForProfile(profile, payload, options);
  },

  async ingestForDriverProfileId(
    driverProfileId: string,
    payload: unknown,
    options: {
      transport: 'HTTP' | 'SOCKET' | 'LEGACY';
      source?: LocationSource;
      legacy?: boolean;
      correlationId?: string | null;
    } = { transport: 'SOCKET' },
  ) {
    const profile = await loadDriverProfile({ id: driverProfileId });
    return this.ingestForProfile(profile, payload, options);
  },

  async ingestForProfile(
    profile: DriverProfileContext,
    rawPayload: unknown,
    options: {
      transport: 'HTTP' | 'SOCKET' | 'LEGACY';
      source?: LocationSource;
      legacy?: boolean;
      correlationId?: string | null;
    },
  ) {
    const startedAt = Date.now();
    LocationMetrics.increment('updatesReceived');
    const driverId = asDriverId(profile.id);
    try {
      const config = await loadLocationConfig();
      const activeRide = await findActiveRide(profile.id);

      if (
        !profile.user ||
        profile.isDeleted ||
        profile.user.isDeleted ||
        profile.user.status !== 'ACTIVE'
      ) {
        throw LocationErrors.driverAccountInactive();
      }

      const preference = await prisma.driverLocationPreference.findUnique({
        where: { driverProfileId: profile.id },
        select: { trackingEnabled: true },
      });
      if (preference?.trackingEnabled === false && !activeRide) {
        throw LocationErrors.trackingDisabled();
      }
      const online =
        profile.isAvailable ||
        (await DriverAvailabilityService.isAvailable(driverId).catch(() => false));
      // New HTTP/Socket.IO endpoints enforce the offline policy. The legacy Part 13 alias keeps
      // accepting its old payload shape for background compatibility, but never marks the Driver
      // available; Part 14 availability remains authoritative for dispatch.
      if (!activeRide && !online && !options.legacy) {
        throw LocationErrors.driverOffline();
      }

      const update = options.legacy
        ? normalizeLegacy(rawPayload, config, options.source ?? 'MANUAL')
        : normalizeStrict(rawPayload);
      if (options.source) update.source = options.source;

      try {
        await validateUpdateAgainstPolicy(profile.id, update, config);
      } catch (err) {
        LocationMetrics.increment('validationFailures');
        LocationMetrics.increment('updatesRejected');
        await publishLocationEvent({
          eventName: 'driver.location.invalid',
          aggregateType: 'DRIVER',
          aggregateId: profile.id,
          payload: {
            driverId: profile.id,
            code: err instanceof Error && 'code' in err ? String((err as { code?: string }).code) : 'LOCATION_INVALID',
            rideId: activeRide?.id ?? null,
          },
        });
        throw err;
      }

      const previousState = await prisma.driverLocationState.findUnique({
        where: { driverProfileId: profile.id },
        select: { recordedAt: true, receivedAt: true },
      });
      // Suspicious checks run against the current latest state before it is replaced.
      const suspiciousSignals = await detectSuspicion(
        profile.id,
        activeRide?.id ?? null,
        update,
        config,
      );

      const receivedAt = new Date();
      const stateResult = await LocationStateService.persistValidatedLocation(
        profile.id,
        update,
        { receivedAt, rideId: activeRide?.id ?? null },
      );

      if (!stateResult.accepted) {
        LocationMetrics.increment('updatesRejected');
        if (stateResult.reason === 'DUPLICATE_UPDATE') LocationMetrics.increment('duplicateUpdates');
        if (stateResult.reason === 'OUT_OF_ORDER_UPDATE') {
          LocationMetrics.increment('outOfOrderUpdates');
        }
        if (stateResult.reason === 'SEQUENCE_CONFLICT') {
          LocationMetrics.increment('validationFailures');
        }
        await publishLocationEvent({
          eventName: 'driver.location.invalid',
          aggregateType: 'DRIVER',
          aggregateId: profile.id,
          payload: {
            driverId: profile.id,
            code: `LOCATION_${stateResult.reason}`,
            rideId: activeRide?.id ?? null,
          },
        });
        if (stateResult.reason === 'DUPLICATE_UPDATE') throw LocationErrors.duplicateUpdate();
        if (stateResult.reason === 'OUT_OF_ORDER_UPDATE') throw LocationErrors.outOfOrderUpdate();
        throw LocationErrors.sequenceConflict();
      }

      LocationMetrics.increment('updatesAccepted');
      if (previousState) {
        const interval = receivedAt.getTime() - previousState.receivedAt.getTime();
        LocationMetrics.observeUpdateInterval(interval);
      }

      let cacheUpdated = false;
      let cachedPayload: CachedLocationPayload | null = null;
      try {
        const cacheResult = await LocationCacheService.writeLatest(driverId, update, {
          config,
          receivedAt,
          rideId: activeRide?.id ?? null,
          accuracyAccepted: true,
        });
        cacheUpdated = cacheResult.cacheUpdated;
        cachedPayload = cacheResult.payload;
      } catch (err) {
        LocationMetrics.increment('redisUpdateFailures');
        logLocation('warn', {
          operation: 'ingest:redis-cache',
          driverId: profile.id,
          rideId: activeRide?.id ?? null,
          code: 'LOCATION_CACHE_UNAVAILABLE',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
      }
      void cachedPayload;

      let geoUpdated = false;
      // Strict HTTP/Socket.IO updates only refresh Part 14's online GEO presence while the Driver
      // is operationally online. Active-Ride tracking continues offline without re-indexing; the
      // legacy Part 13 alias retains its discovery contract without changing availability.
      const shouldUpdatePart14 = online || Boolean(options.legacy);
      if (cacheUpdated && shouldUpdatePart14) {
        try {
          const remainingTtl = Math.max(
            1,
            Math.min(
              config.cacheTtlSeconds,
              Math.floor(
                (receivedAt.getTime() + config.updateMaxAgeSeconds * 1_000 - Date.now()) / 1_000,
              ),
            ),
          );
          geoUpdated = await DispatchLocationIntegration.onValidatedDriverLocation(
            driverId,
            update.longitude,
            update.latitude,
            remainingTtl,
          );
        } catch (err) {
          LocationMetrics.increment('geoIntegrationFailures');
          logLocation('warn', {
            operation: 'ingest:part14-integration',
            driverId: profile.id,
            rideId: activeRide?.id ?? null,
            code: 'LOCATION_GEO_INTEGRATION_FAILED',
            metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
          });
        }
      }

      let historyStored = false;
      try {
        historyStored = await LocationHistoryService.recordIfNeeded(
          {
            driverId: profile.id,
            rideId: activeRide?.id ?? null,
            update,
            receivedAt,
          },
          config,
        );
      } catch (err) {
        logLocation('warn', {
          operation: 'ingest:history',
          driverId: profile.id,
          rideId: activeRide?.id ?? null,
          code: 'LOCATION_HISTORY_WRITE_FAILED',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
      }

      let trackingActive = false;
      let trackingSessionId: string | null = null;
      if (activeRide && cacheUpdated) {
        try {
          const session = await LocationTrackingService.syncSessionForRideId(activeRide.id);
          trackingSessionId = session?.id ?? null;
          trackingActive = Boolean(session);
          if (session) {
            await broadcastToTrackingRooms({
              rideId: activeRide.id,
              driverId: profile.id,
              update,
              receivedAt,
              fresh: true,
            });
          }
        } catch (err) {
          LocationMetrics.increment('trackingSessionFailures');
          logLocation('warn', {
            operation: 'ingest:broadcast',
            driverId: profile.id,
            rideId: activeRide.id,
            code: 'LOCATION_BROADCAST_FAILED',
            metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
          });
        }
      }

      try {
        await LocationGeofenceService.evaluateGeofences({
          driverId: profile.id,
          rideId: activeRide?.id ?? null,
          latitude: update.latitude,
          longitude: update.longitude,
        });
      } catch (err) {
        logLocation('warn', {
          operation: 'ingest:geofences',
          driverId: profile.id,
          rideId: activeRide?.id ?? null,
          code: 'LOCATION_GEOFENCE_EVALUATION_FAILED',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
      }

      await publishLocationEvent({
        eventName: 'location.updated',
        aggregateType: 'DRIVER',
        aggregateId: profile.id,
        payload: buildLocationEventPayload({
          driverId: profile.id,
          rideId: activeRide?.id ?? null,
          update,
          receivedAt,
          trackingActive,
          sessionId: trackingSessionId,
        }),
      });

      LocationMetrics.observeLatency(Date.now() - startedAt);

      return {
        accepted: true as const,
        driverId: profile.id,
        latitude: update.latitude,
        longitude: update.longitude,
        accuracy: update.accuracy,
        altitude: update.altitude,
        heading: update.heading,
        speed: update.speed,
        recordedAt: update.recordedAt.toISOString(),
        receivedAt: receivedAt.toISOString(),
        sequence: update.sequence,
        source: update.source,
        rideId: activeRide?.id ?? null,
        stale: false as const,
        cacheUpdated,
        geoUpdated,
        suspiciousSignals,
        historyStored,
        trackingActive,
        trackingSessionId,
      };
    } catch (err) {
      const code =
        err instanceof Error && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code
          : null;
      if (!code || !code.startsWith('LOCATION_')) {
        logLocation('error', {
          operation: 'ingest:unexpected',
          driverId: profile.id,
          code: 'LOCATION_INGESTION_FAILED',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
      }
      throw err;
    }
  },

  async getTrackingPreference(driverProfileId: string): Promise<boolean> {
    const row = await prisma.driverLocationPreference.findUnique({
      where: { driverProfileId },
      select: { trackingEnabled: true },
    });
    return row?.trackingEnabled ?? true;
  },

  async updateTrackingPreference(driverProfileId: string, trackingEnabled: boolean): Promise<{
    driverId: string;
    trackingEnabled: boolean;
    activeRideId: string | null;
  }> {
    const activeRide = await findActiveRide(driverProfileId);
    if (!trackingEnabled && activeRide) {
      throw LocationErrors.activeRideRequiresTracking();
    }
    await prisma.driverLocationPreference.upsert({
      where: { driverProfileId },
      create: { driverProfileId, trackingEnabled },
      update: { trackingEnabled },
    });
    return { driverId: driverProfileId, trackingEnabled, activeRideId: activeRide?.id ?? null };
  },

  async getDriverTrackingStatus(driverProfileId: string): Promise<DriverTrackingStatus> {
    const config = await loadLocationConfig();
    const profile = await prisma.driverProfile.findUnique({
      where: { id: driverProfileId },
      select: { id: true, isAvailable: true, accountStatus: true, isDeleted: true },
    });
    const state = await prisma.driverLocationState.findUnique({
      where: { driverProfileId },
    });
    const activeRide = await findActiveRide(driverProfileId);
    const session = activeRide
      ? await LocationTrackingService.syncSessionForRideId(activeRide.id)
      : null;
    const preference = await this.getTrackingPreference(driverProfileId);
    const online =
      Boolean(profile?.isAvailable) ||
      (await DriverAvailabilityService.isAvailable(asDriverId(driverProfileId)).catch(() => false));
    const fresh =
      state !== null &&
      state.freshness === 'FRESH' &&
      Date.now() - state.receivedAt.getTime() <= config.updateMaxAgeSeconds * 1_000;
    const locationForState = state
    ? {
        latitude: state.latitude,
        longitude: state.longitude,
        lat: state.latitude,
        lng: state.longitude,
        accuracy: state.accuracy,
        altitude: state.altitude,
        heading: state.heading,
        speed: state.speed,
        recordedAt: state.recordedAt.toISOString(),
        receivedAt: state.receivedAt.toISOString(),
        sequence: state.sequence,
        source: state.source,
        rideId: state.rideId,
        stale: !fresh || (!online && !activeRide),
        freshness:
          !fresh || (!online && !activeRide) ? ('STALE' as const) : ('FRESH' as const),
      }
    : null;

  const currentStateKey = activeRide?.status ?? (online ? 'ONLINE' : 'OFFLINE');
    const updateIntervalSeconds =
      config.updateIntervalsSeconds[currentStateKey] ?? config.updateIntervalsSeconds.ONLINE ?? null;

    return {
      driverId: driverProfileId,
      trackingEnabled: preference,
      trackingStatus:
        activeRide && session
          ? 'ACTIVE'
          : preference === false
            ? 'DISABLED'
            : online
              ? 'ONLINE'
              : 'OFFLINE',
      online,
      activeRideId: activeRide?.id ?? null,
      activeTrackingSessionId: session?.id ?? null,
      freshness: !state
        ? 'UNAVAILABLE'
        : !online && !activeRide
          ? 'STALE'
          : fresh
            ? 'FRESH'
            : 'STALE',
      stale: !state || !fresh || (!online && !activeRide),
      lastUpdatedAt: state?.receivedAt.toISOString() ?? null,
      currentLocation: locationForState,
      updateIntervalSeconds,
      updateIntervalsSeconds: config.updateIntervalsSeconds,
      errors: [],
    };
  },

  async getDriverCurrentLocation(driverProfileId: string) {
    const config = await loadLocationConfig();
    const state = await prisma.driverLocationState.findUnique({
      where: { driverProfileId },
    });
    const activeRide = await findActiveRide(driverProfileId);
    const preference = await this.getTrackingPreference(driverProfileId);
    const online =
      (await prisma.driverProfile.findUnique({
        where: { id: driverProfileId },
        select: { isAvailable: true },
      }))?.isAvailable === true ||
      (await DriverAvailabilityService.isAvailable(asDriverId(driverProfileId)).catch(() => false));
    if (!state) {
      return {
        driverId: driverProfileId,
        available: false,
        location: null,
        freshness: 'UNAVAILABLE' as const,
        stale: true,
        lastUpdatedAt: null,
        activeRideId: activeRide?.id ?? null,
        trackingEnabled: preference,
        trackingStatus:
          activeRide ? 'ACTIVE' : preference === false ? 'DISABLED' : online ? 'ONLINE' : 'OFFLINE',
        updateIntervalSeconds:
          config.updateIntervalsSeconds[activeRide?.status ?? (online ? 'ONLINE' : 'OFFLINE')] ?? null,
      };
    }
    const fresh =
      state.freshness === 'FRESH' &&
      Date.now() - state.receivedAt.getTime() <= config.updateMaxAgeSeconds * 1_000;
    const effectiveFresh = fresh && (online || Boolean(activeRide));
    return {
      driverId: driverProfileId,
      available: true,
      location: {
        latitude: state.latitude,
        longitude: state.longitude,
        lat: state.latitude,
        lng: state.longitude,
        accuracy: state.accuracy,
        altitude: state.altitude,
        heading: state.heading,
        speed: state.speed,
        recordedAt: state.recordedAt.toISOString(),
        receivedAt: state.receivedAt.toISOString(),
        sequence: state.sequence,
        source: state.source,
        rideId: state.rideId,
        stale: !effectiveFresh,
        freshness: effectiveFresh ? ('FRESH' as const) : ('STALE' as const),
      },
      freshness: effectiveFresh ? ('FRESH' as const) : ('STALE' as const),
      stale: !effectiveFresh,
      lastUpdatedAt: state.receivedAt.toISOString(),
      activeRideId: activeRide?.id ?? null,
      trackingEnabled: preference,
      trackingStatus:
        activeRide ? 'ACTIVE' : preference === false ? 'DISABLED' : online ? 'ONLINE' : 'OFFLINE',
      updateIntervalSeconds:
        config.updateIntervalsSeconds[activeRide?.status ?? (online ? 'ONLINE' : 'OFFLINE')] ?? null,
    };
  },

  async resolveDriverProfileIdByUserId(userId: string): Promise<string> {
    const profile = await loadDriverProfile({ userId });
    return profile.id;
  },
};

export { normalizeLegacy, normalizeStrict };
