import type { RideStatus } from '@prisma/client';

export const NEARBY_DRIVER_RADIUS_KM = 5;

/** Largest accepted gap between the client's `estimatedFare` and the cached `grandTotal`. */
export const FARE_MATCH_TOLERANCE = 0.01;
/** Absorbs binary rounding, e.g. 100.01 - 100 evaluates to slightly more than 0.01. */
export const FLOAT_COMPARISON_EPSILON = 1e-9;

export const RIDE_STATUS_NOTICES: Partial<Record<RideStatus, { title: string; message: string }>> =
  {
    DRIVER_ARRIVED: {
      title: 'Your driver has arrived',
      message: 'Your driver is waiting at the pickup location.',
    },
    IN_PROGRESS: { title: 'Trip started', message: 'Your trip is now in progress.' },
    COMPLETED: {
      title: 'Trip completed',
      message: 'You have reached your destination. Thanks for riding with Deligo!',
    },
  };

export const RIDE_TRANSITIONS: Record<RideStatus, readonly RideStatus[]> = {
  SCHEDULED: ['REQUESTED', 'CANCELLED'],
  REQUESTED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['DRIVER_ARRIVED', 'CANCELLED', 'EMERGENCY'],
  DRIVER_ARRIVED: ['IN_PROGRESS', 'CANCELLED', 'EMERGENCY'],
  IN_PROGRESS: ['COMPLETED', 'CANCELLED', 'EMERGENCY'],
  EMERGENCY: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

/**
 * A driver is "on a ride" in these statuses (the ride has a driver and is not finished). Mirrored
 * by the partial unique index rides_driverProfileId_active_key.
 */
export const ACTIVE_DRIVER_RIDE_STATUSES = [
  'ACCEPTED',
  'DRIVER_ARRIVED',
  'IN_PROGRESS',
  'EMERGENCY',
] as const satisfies readonly RideStatus[];

/**
 * A customer has an open ride in these statuses (SCHEDULED rides do not count until they are
 * dispatched). Mirrored by the partial unique index rides_customerId_active_key.
 */
export const ACTIVE_CUSTOMER_RIDE_STATUSES = [
  'REQUESTED',
  ...ACTIVE_DRIVER_RIDE_STATUSES,
] as const satisfies readonly RideStatus[];

export const STATUS_TIMESTAMP_MAP = {
  DRIVER_ARRIVED: 'arrivedAt',
  IN_PROGRESS: 'startedAt',
  COMPLETED: 'completedAt',
} as const;

export const TRACKING_TOKEN_TTL_SECONDS = 86_400;
export const TRACKING_BASE_URL = 'https://deligo.com/track';
