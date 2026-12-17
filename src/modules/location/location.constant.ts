import type { RideStatus } from '@prisma/client';

export const LOCATION_SOURCES = ['GPS', 'NETWORK', 'FUSED', 'MANUAL', 'UNKNOWN'] as const;

/** Ride statuses during which Customer live tracking may be available (configurable policy). */
export const TRACKING_ENABLED_RIDE_STATUSES: readonly RideStatus[] = [
  'DRIVER_ASSIGNED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'IN_PROGRESS',
  'ACCEPTED',
  'EMERGENCY',
];

export const ACTIVE_TRACKING_RIDE_STATUSES = TRACKING_ENABLED_RIDE_STATUSES;

export const TERMINAL_TRACKING_RIDE_STATUSES: readonly RideStatus[] = [
  'COMPLETED',
  'CANCELLED',
  'NO_DRIVER_FOUND',
  'EXPIRED',
];

export const TRACKING_ROOM_PREFIXES = {
  driver: (driverId: string): string => `driver:${driverId}`,
  ride: (rideId: string): string => `ride:${rideId}`,
  customer: (customerId: string): string => `customer:${customerId}`,
  operator: (operatorId: string): string => `operator:${operatorId}`,
} as const;

export const LocationCacheKeys = {
  latest: (driverId: string): string => `driver:location:${driverId}`,
  meta: (driverId: string): string => `driver:location:meta:${driverId}`,
  rideTracking: (rideId: string): string => `ride:tracking:${rideId}`,
  rideParticipants: (rideId: string): string => `ride:tracking:participants:${rideId}`,
  rideLocation: (rideId: string): string => `ride:tracking:location:${rideId}`,
  historySample: (driverId: string): string => `location:history:sample:${driverId}`,
  poorAccuracy: (driverId: string): string => `location:poor-accuracy:${driverId}`,
  geofenceState: (driverId: string): string => `location:geofences:${driverId}`,
  updateThrottle: (driverId: string): string => `location:throttle:${driverId}`,
} as const;

export const LOCATION_DIRECTIONS = {
  forgedSuspicious: ['LARGE_JUMP', 'IMPOSSIBLE_SPEED', 'REPEATED_COORDINATES', 'INCONSISTENT_TIMESTAMP'],
} as const;

/** Historical storage strategies (Part 15 §12.2). */
export const LOCATION_HISTORY_STRATEGIES = ['ALL_VALID', 'SAMPLED', 'RIDE_ONLY', 'OFF'] as const;

/** Maximum future clock skew accepted on a device timestamp. */
export const MAX_FUTURE_TIMESTAMP_SKEW_MS = 5_000;

/** Persisted internal system event names (Part 15 §9.2). */
export const LOCATION_INTERNAL_EVENTS = [
  'location.updated',
  'driver.location.stale',
  'driver.location.invalid',
  'driver.location.suspicious',
  'driver.tracking.started',
  'driver.tracking.stopped',
  'ride.tracking.started',
  'ride.tracking.completed',
  'ride.tracking.revoked',
  'location.geofence.entered',
  'location.geofence.exited',
] as const;
