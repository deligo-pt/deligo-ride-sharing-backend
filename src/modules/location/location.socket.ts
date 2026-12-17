import type { Server } from 'socket.io';
import prisma from '../../config/db';
import { redis } from '../../utils/redis';
import type {
  AuthenticatedSocket,
  ClientToServerEvents,
  DriverLocationErrorEventPayload,
  DriverTrackingStatusPayload,
  RideTrackingLocationPayload,
  RideTrackingStatusPayload,
  ServerToClientEvents,
  SocketData,
} from '../../sockets/socket.types';
import { TRACKING_ROOM_PREFIXES } from './location.constant';
import { LocationIngestionService } from './location.ingestion.service';
import { LocationTrackingService } from './location.tracking.service';
import { LocationMetrics, logLocation } from './location.observability';

type IoServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const extractRideId = (payload: unknown): string | null => {
  if (typeof payload === 'string') return payload;
  if (payload && typeof payload === 'object') {
    const value = (payload as { rideId?: unknown }).rideId;
    if (typeof value === 'string') return value;
  }
  return null;
};

const agentErrorPayload = (err: unknown): DriverLocationErrorEventPayload => {
  const code =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : 'LOCATION_INVALID';
  const message = err instanceof Error ? err.message : 'Invalid location update.';
  return { acknowledged: false, code, message };
};

const rawSocketEmit = (
  socket: AuthenticatedSocket,
  event: string,
  payload: unknown,
): void => {
  (socket.emit as unknown as (event: string, payload: unknown) => boolean)(event, payload);
};

const rateLimitedError: DriverLocationErrorEventPayload = {
  acknowledged: false,
  code: 'RATE_LIMIT_EXCEEDED',
  message: 'Too many location updates. Please slow down.',
};

/** One budget per Driver, shared by the current and the legacy location event. */
const checkSocketRateLimit = async (driverProfileId: string): Promise<boolean> => {
  try {
    const key = `rl:location-socket:${driverProfileId}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, 60);
    return count <= 180;
  } catch {
    return true;
  }
};

const getDriverStatusPayload = async (driverProfileId: string): Promise<DriverTrackingStatusPayload> => {
  const status = await LocationIngestionService.getDriverTrackingStatus(driverProfileId);
  return {
    driverId: status.driverId,
    trackingEnabled: status.trackingEnabled,
    trackingStatus: status.trackingStatus,
    online: status.online,
    activeRideId: status.activeRideId,
    activeTrackingSessionId: status.activeTrackingSessionId,
    freshness: status.freshness,
    stale: status.stale,
    lastUpdatedAt: status.lastUpdatedAt,
    updateIntervalSeconds: status.updateIntervalSeconds,
  };
};

const buildInitialLocationPayload = (
  rideId: string,
  snapshot: Awaited<ReturnType<typeof LocationTrackingService.getCustomerTrackingSnapshot>>,
): RideTrackingLocationPayload | null => {
  const point = snapshot.location ?? snapshot.lastKnownLocation;
  if (!point || !snapshot.driver) return null;
  return {
    rideId,
    driverId: snapshot.driver.id,
    latitude: point.latitude,
    longitude: point.longitude,
    lat: point.lat,
    lng: point.lng,
    accuracy: point.accuracy,
    altitude: point.altitude,
    heading: point.heading,
    speed: point.speed,
    timestamp: point.timestamp,
    lastUpdatedAt: point.receivedAt,
    receivedAt: point.receivedAt,
    sequence: point.sequence,
    stale: point.stale,
    freshness: point.freshness,
    initial: true,
  };
};

const handleDriverLocationUpdate = async (
  socket: AuthenticatedSocket,
  payload: unknown,
  ack?: (response: unknown) => void,
): Promise<void> => {
  const { role, driverProfileId, sessionId } = socket.data.user;
  if (role !== 'DRIVER' || !driverProfileId) {
    LocationMetrics.increment('unauthorizedTrackingAttempts');
    const error: DriverLocationErrorEventPayload = {
      acknowledged: false,
      code: 'LOCATION_TRACKING_NOT_AUTHORIZED',
      message: 'Only an authenticated Driver may send a location update.',
    };
    socket.emit('driver:location:error', error);
    ack?.(error);
    return;
  }
  if (!(await checkSocketRateLimit(driverProfileId))) {
    socket.emit('driver:location:error', rateLimitedError);
    ack?.(rateLimitedError);
    return;
  }
  try {
    const result = await LocationIngestionService.ingestForDriverProfileId(
      driverProfileId,
      payload,
      {
        transport: 'SOCKET',
        source: 'GPS',
        correlationId: sessionId ?? null,
      },
    );
    const updated = {
      acknowledged: true as const,
      driverId: result.driverId,
      latitude: result.latitude,
      longitude: result.longitude,
      accuracy: result.accuracy,
      altitude: result.altitude,
      heading: result.heading,
      speed: result.speed,
      timestamp: result.recordedAt,
      receivedAt: result.receivedAt,
      sequence: result.sequence,
      source: result.source,
      rideId: result.rideId,
      stale: false as const,
      cacheUpdated: result.cacheUpdated,
      geoUpdated: result.geoUpdated,
      suspiciousSignals: result.suspiciousSignals,
      trackingActive: result.trackingActive,
      trackingSessionId: result.trackingSessionId,
    };
    socket.emit('driver:location:updated', updated);
    ack?.(updated);
    const statusPayload = await getDriverStatusPayload(driverProfileId);
    socket.emit('driver:location:status', statusPayload);
  } catch (err) {
    const error = agentErrorPayload(err);
    socket.emit('driver:location:error', error);
    ack?.(error);
    logLocation('info', {
      operation: 'socket:driver-location-update',
      driverId: driverProfileId,
      code: error.code,
    });
  }
};

const handleLegacyDriverLocationUpdate = async (
  socket: AuthenticatedSocket,
  payload: unknown,
): Promise<void> => {
  const { role, driverProfileId } = socket.data.user;
  if (role !== 'DRIVER' || !driverProfileId) {
    socket.emit('error', { message: 'Only drivers may emit driver_location_update.' });
    return;
  }
  if (!payload || typeof payload !== 'object') {
    socket.emit('error', { message: 'driver_location_update requires numeric lat and lng.' });
    return;
  }
  if (!(await checkSocketRateLimit(driverProfileId))) {
    socket.emit('driver:location:error', rateLimitedError);
    socket.emit('error', { message: rateLimitedError.message });
    return;
  }
  try {
    const result = await LocationIngestionService.ingestForDriverProfileId(
      driverProfileId,
      payload,
      { transport: 'SOCKET', legacy: true, source: 'MANUAL' },
    );
    const livePayload = {
      driverId: driverProfileId,
      lat: result.latitude,
      lng: result.longitude,
      heading: result.heading ?? undefined,
      speed: result.speed ?? undefined,
      timestamp: result.receivedAt,
    };
    // Preserve the previous legacy room-scoped delivery after validation.
    socket.rooms.forEach((room) => {
      if (room.startsWith('ride_')) {
        socket.to(room).emit('live_location', livePayload);
      }
    });
  } catch (err) {
    const error = agentErrorPayload(err);
    socket.emit('driver:location:error', error);
    socket.emit('error', { message: error.message });
  }
};

const handleRideTrackingJoin = async (
  socket: AuthenticatedSocket,
  payload: unknown,
  ack?: (response: unknown) => void,
): Promise<void> => {
  const { id: userId, role } = socket.data.user;
  const rideId = extractRideId(payload);
  if (role !== 'CUSTOMER') {
    const status: RideTrackingStatusPayload = {
      rideId: rideId ?? '',
      trackingActive: false,
      trackingEnabled: false,
      canTrack: false,
      status: 'DENIED',
      allowed: false,
      reason: 'Only an authenticated Customer may join Ride tracking.',
    };
    socket.emit('ride:tracking:status', status);
    ack?.({ acknowledged: false, ...status });
    return;
  }
  if (!rideId || !uuidPattern.test(rideId)) {
    const error = {
      message: 'ride:tracking:join requires { "rideId": "uuid" }.',
      code: 'RIDE_TRACKING_INVALID_RIDE_ID',
    };
    socket.emit('error', error);
    rawSocketEmit(socket, 'ride:tracking:status', {
      rideId: rideId ?? '',
      trackingActive: false,
      trackingEnabled: false,
      canTrack: false,
      status: 'DENIED',
      allowed: false,
      reason: error.message,
    });
    ack?.({ acknowledged: false, ...error });
    return;
  }

  const result = await LocationTrackingService.authorizeSocketTrackingJoin(userId, rideId);
  if (!result.allowed || !result.snapshot) {
    const status: RideTrackingStatusPayload = {
      rideId,
      trackingActive: false,
      trackingEnabled: false,
      canTrack: false,
      status: result.snapshot?.tracking.status ?? 'DENIED',
      connectionStatus: 'ENDED',
      allowed: false,
      reason: result.reason ?? 'You are not allowed to track this Ride.',
      rideStatus: result.snapshot?.rideStatus,
    };
    socket.emit('ride:tracking:status', status);
    ack?.({ acknowledged: false, ...status });
    return;
  }

  const snapshot = result.snapshot;
  await socket.join(TRACKING_ROOM_PREFIXES.ride(rideId));
  const status: RideTrackingStatusPayload = {
    rideId,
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
    allowed: true,
  };
  const initialLocation = buildInitialLocationPayload(rideId, snapshot);
  if (initialLocation) socket.emit('ride:tracking:location', initialLocation);
  socket.emit('ride:tracking:status', status);
  ack?.({
    acknowledged: true,
    rideId,
    status,
    snapshot,
  });
};

const handleRideTrackingLeave = async (
  socket: AuthenticatedSocket,
  payload: unknown,
  ack?: (response: unknown) => void,
): Promise<void> => {
  const rideId = extractRideId(payload);
  if (!rideId || !uuidPattern.test(rideId)) {
    socket.emit('error', { message: 'ride:tracking:leave requires { "rideId": "uuid" }.' });
    ack?.({ acknowledged: false, message: 'rideId must be a valid UUID' });
    return;
  }
  await socket.leave(TRACKING_ROOM_PREFIXES.ride(rideId));
  const status: RideTrackingStatusPayload = {
    rideId,
    trackingActive: false,
    trackingEnabled: true,
    canTrack: false,
    status: 'LEFT',
    connectionStatus: 'ENDED',
    allowed: false,
  };
  socket.emit('ride:tracking:status', status);
  ack?.({ acknowledged: true, ...status });
};

/**
 * Attaches Part 15 rooms and handlers to a connection. Called from the central Socket.IO handler
 * after the existing authentication middleware has populated `socket.data.user`.
 */
export const attachLocationSocketFeatures = (
  _io: IoServer,
  socket: AuthenticatedSocket,
): void => {
  void _io;
  const { id: userId, role, driverProfileId, customerProfileId } = socket.data.user;

  if (role === 'DRIVER' && driverProfileId) {
    void Promise.resolve(socket.join(TRACKING_ROOM_PREFIXES.driver(driverProfileId))).catch(
      (err: unknown) => {
        logLocation('warn', {
          operation: 'socket:driver-room',
          driverId: driverProfileId,
          code: 'LOCATION_SOCKET_ROOM_JOIN_FAILED',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
      },
    );
    void getDriverStatusPayload(driverProfileId)
      .then((status) => socket.emit('driver:location:status', status))
      .catch(() => undefined);
  }
  if (role === 'CUSTOMER' && customerProfileId) {
    void Promise.resolve(socket.join(TRACKING_ROOM_PREFIXES.customer(customerProfileId))).catch(
      (err: unknown) => {
        logLocation('warn', {
          operation: 'socket:customer-room',
          code: 'LOCATION_SOCKET_ROOM_JOIN_FAILED',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
      },
    );
  }
  if (role === 'TVDE_OPERATOR') {
    void prisma.tvdeOperator
      .findFirst({
        where: { userId, status: 'APPROVED' },
        select: { id: true },
      })
      .then(async (operator) => {
        if (operator) await socket.join(TRACKING_ROOM_PREFIXES.operator(operator.id));
      })
      .catch((err: unknown) => {
        logLocation('warn', {
          operation: 'socket:operator-rooms',
          actorId: userId,
          code: 'LOCATION_SOCKET_ROOM_FAILED',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
      });
  }
  if (role === 'FLEET_MANAGER') {
    void prisma.operatorMember
      .findMany({
        where: {
          userId,
          status: 'ACTIVE',
          permissions: { has: 'DRIVER_VIEW' },
          tvdeOperator: { status: 'APPROVED' },
        },
        select: { tvdeOperatorId: true },
      })
      .then(async (memberships) => {
        for (const membership of memberships) {
          await socket.join(TRACKING_ROOM_PREFIXES.operator(membership.tvdeOperatorId));
        }
      })
      .catch((err: unknown) => {
        logLocation('warn', {
          operation: 'socket:fleet-rooms',
          actorId: userId,
          code: 'LOCATION_SOCKET_ROOM_FAILED',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
      });
  }

  const safeHandle = (operation: string, action: Promise<void>): void => {
    void action.catch((err: unknown) => {
      logLocation('warn', {
        operation,
        code: 'LOCATION_SOCKET_HANDLER_FAILED',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
    });
  };

  socket.on('driver:location:update', (payload, ack) => {
    safeHandle('socket:driver-location-update', handleDriverLocationUpdate(socket, payload, ack));
  });
  socket.on('driver_location_update', (payload) => {
    safeHandle(
      'socket:legacy-driver-location-update',
      handleLegacyDriverLocationUpdate(socket, payload),
    );
  });
  socket.on('ride:tracking:join', (payload, ack) => {
    safeHandle('socket:ride-tracking-join', handleRideTrackingJoin(socket, payload, ack));
  });
  socket.on('ride:tracking:leave', (payload, ack) => {
    safeHandle('socket:ride-tracking-leave', handleRideTrackingLeave(socket, payload, ack));
  });
};

export { getDriverStatusPayload, buildInitialLocationPayload, LocationMetrics };
