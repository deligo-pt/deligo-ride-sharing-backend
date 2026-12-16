import type { RideStatus } from '@prisma/client';

export const NEARBY_DRIVER_RADIUS_KM = 5;

/** Largest accepted gap between the client's `estimatedFare` and the cached `grandTotal`. */
export const FARE_MATCH_TOLERANCE = 0.01;
/** Absorbs binary rounding, e.g. 100.01 - 100 evaluates to slightly more than 0.01. */
export const FLOAT_COMPARISON_EPSILON = 1e-9;

/** Two points closer than this are treated as the same place for a Ride request. */
export const MIN_TRIP_DISTANCE_METERS = 50;

/**
 * Part 13 §8.1 final-telemetry protection. A Driver cannot inflate the fare by submitting an
 * arbitrary distance/duration: values must be finite, positive, inside the hard caps and within a
 * bounded deviation from the estimate the Customer accepted.
 */
export const MAX_FINAL_DISTANCE_KM = 1_000;
export const MAX_FINAL_DURATION_MINUTES = 24 * 60;
export const MAX_FINAL_DISTANCE_DEVIATION_FACTOR = 3;
export const MAX_FINAL_DURATION_DEVIATION_FACTOR = 3;
export const FINAL_DISTANCE_DEVIATION_GRACE_KM = 10;
export const FINAL_DURATION_DEVIATION_GRACE_MINUTES = 30;
export const MAX_FINAL_TOLLS = 200;
export const MAX_FINAL_WAITING_MINUTES = 180;

/** Part 13 §4.3: passenger capacity per requested vehicle category. */
export const VEHICLE_PASSENGER_CAPACITY = {
  Motorcycle: 1,
  Micro: 3,
  Hatchback: 4,
  Sedan: 4,
  SUV: 6,
  PickupTruck: 5,
} as const;

/** Hard upper bound for any request, before the per-category check. */
export const MAX_PASSENGERS = 8;

/** Idempotency records are kept for this long; a request that reuses the key within the window is
 * a replay, and after the window the record is ignored/swept. Documented in Part 13 docs. */
export const RIDE_IDEMPOTENCY_RETENTION_HOURS = 24;

/** How long a driver location is considered fresh for the customer tracking endpoint. */
export const RIDE_TRACKING_STALE_SECONDS = 120;

/**
 * Part 13 §17.4 outbox delivery policy.
 *
 * A recoverable transport failure is retried with exponential backoff. After the attempt limit the
 * row becomes FAILED; the maintenance sweep requeues it after the cooldown, so an event can still be
 * delivered once the transport recovers. No transport is never treated as a successful delivery.
 */
export const RIDE_OUTBOX_MAX_ATTEMPTS = 3;
export const RIDE_OUTBOX_RETRY_BASE_MS = 30_000;
export const RIDE_OUTBOX_RETRY_MAX_MS = 15 * 60_000;
export const RIDE_OUTBOX_FAILED_REQUEUE_MS = 30 * 60_000;

/**
 * Part 13 §5.4 transition matrix. `ACCEPTED`, `EMERGENCY` and `SCHEDULED` are the legacy/support
 * states kept from earlier parts; the lifecycle service maps ACCEPTED to DRIVER_ASSIGNED.
 */
export const RIDE_TRANSITIONS: Record<RideStatus, readonly RideStatus[]> = {
  SCHEDULED: ['REQUESTED', 'CANCELLED'],
  REQUESTED: ['SEARCHING', 'CANCELLED'],
  SEARCHING: ['DRIVER_ASSIGNED', 'NO_DRIVER_FOUND', 'EXPIRED', 'CANCELLED'],
  // Direct arrival is accepted for clients that do not emit DRIVER_ARRIVING; the canonical path
  // remains DRIVER_ASSIGNED -> DRIVER_ARRIVING -> DRIVER_ARRIVED.
  DRIVER_ASSIGNED: ['DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'SEARCHING', 'CANCELLED', 'EMERGENCY'],
  // A reassignment may replace the Driver while they are travelling to or waiting at pickup. It
  // is an explicit, recorded operational event; an IN_PROGRESS ride is never reassigned.
  DRIVER_ARRIVING: ['DRIVER_ARRIVED', 'DRIVER_ASSIGNED', 'SEARCHING', 'CANCELLED', 'EMERGENCY'],
  DRIVER_ARRIVED: ['IN_PROGRESS', 'DRIVER_ASSIGNED', 'SEARCHING', 'CANCELLED', 'EMERGENCY'],
  IN_PROGRESS: ['COMPLETED', 'EMERGENCY'],
  COMPLETED: [],
  CANCELLED: [],
  NO_DRIVER_FOUND: [],
  EXPIRED: [],
  // Legacy compatibility.
  ACCEPTED: ['DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'SEARCHING', 'CANCELLED', 'EMERGENCY'],
  EMERGENCY: ['COMPLETED', 'CANCELLED'],
};

/** Statuses after which a Ride is closed and may not silently return to an active status. */
export const TERMINAL_RIDE_STATUSES = [
  'COMPLETED',
  'CANCELLED',
  'NO_DRIVER_FOUND',
  'EXPIRED',
] as const satisfies readonly RideStatus[];

/** ACCEPTED is the pre-Part-13 name for DRIVER_ASSIGNED. */
export const LEGACY_STATUS_ALIASES: Partial<Record<RideStatus, RideStatus>> = {
  ACCEPTED: 'DRIVER_ASSIGNED',
};

/** Resolves a stored status to the canonical Part 13 lifecycle value. */
export const canonicalRideStatus = (status: RideStatus): RideStatus =>
  LEGACY_STATUS_ALIASES[status] ?? status;

/**
 * A driver is "on a ride" in these statuses (the ride has a driver and is not finished). Mirrored
 * by the partial unique index rides_driverProfileId_active_key.
 */
export const ACTIVE_DRIVER_RIDE_STATUSES = [
  'DRIVER_ASSIGNED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'IN_PROGRESS',
  'ACCEPTED',
  'EMERGENCY',
] as const satisfies readonly RideStatus[];

/**
 * A customer has an open ride in these statuses (SCHEDULED rides do not count until they are
 * dispatched). Mirrored by the partial unique index rides_customerId_active_key.
 */
export const ACTIVE_CUSTOMER_RIDE_STATUSES = [
  'REQUESTED',
  'SEARCHING',
  ...ACTIVE_DRIVER_RIDE_STATUSES,
] as const satisfies readonly RideStatus[];

/** Statuses in which dispatch may still assign a driver (first assignment or reassignment). */
export const ASSIGNABLE_RIDE_STATUSES = [
  'REQUESTED',
  'SEARCHING',
  'DRIVER_ASSIGNED',
  'DRIVER_ARRIVING',
  'ACCEPTED',
] as const satisfies readonly RideStatus[];

/** Statuses a Ride may be cancelled from by a Customer. */
export const CUSTOMER_CANCELLABLE_STATUSES = [
  'REQUESTED',
  'SEARCHING',
  'DRIVER_ASSIGNED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'ACCEPTED',
] as const satisfies readonly RideStatus[];

/** Statuses a Driver may cancel from (an active trip is an Admin-only exceptional workflow). */
export const DRIVER_CANCELLABLE_STATUSES = [
  'DRIVER_ASSIGNED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'ACCEPTED',
] as const satisfies readonly RideStatus[];

/** Statuses an Admin may cancel from. IN_PROGRESS requires the exceptional workflow. */
export const ADMIN_CANCELLABLE_STATUSES = [
  'SCHEDULED',
  'REQUESTED',
  'SEARCHING',
  'DRIVER_ASSIGNED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'IN_PROGRESS',
  'ACCEPTED',
  'EMERGENCY',
] as const satisfies readonly RideStatus[];

/** Status timestamp column written by each transition. */
export const STATUS_TIMESTAMP_MAP = {
  SEARCHING: 'searchStartedAt',
  DRIVER_ASSIGNED: 'assignedAt',
  ACCEPTED: 'assignedAt',
  DRIVER_ARRIVING: 'driverArrivingAt',
  DRIVER_ARRIVED: 'arrivedAt',
  IN_PROGRESS: 'startedAt',
  COMPLETED: 'completedAt',
  CANCELLED: 'cancelledAt',
  NO_DRIVER_FOUND: 'noDriverFoundAt',
  EXPIRED: 'expiredAt',
} as const satisfies Partial<Record<RideStatus, string>>;

export const RIDE_STATUS_NOTICES: Partial<Record<RideStatus, { title: string; message: string }>> =
  {
    SEARCHING: {
      title: 'Looking for a driver',
      message: 'We are searching for the closest available driver.',
    },
    DRIVER_ASSIGNED: {
      title: 'Driver found',
      message: 'A driver accepted your ride and is on the way to the pickup location.',
    },
    DRIVER_ARRIVING: {
      title: 'Driver on the way',
      message: 'Your driver is travelling to the pickup location.',
    },
    DRIVER_ARRIVED: {
      title: 'Your driver has arrived',
      message: 'Your driver is waiting at the pickup location.',
    },
    IN_PROGRESS: { title: 'Trip started', message: 'Your trip is now in progress.' },
    COMPLETED: {
      title: 'Trip completed',
      message: 'You have reached your destination. Thanks for riding with Deligo!',
    },
    CANCELLED: { title: 'Ride cancelled', message: 'This ride has been cancelled.' },
    NO_DRIVER_FOUND: {
      title: 'No driver found',
      message: 'We could not find an available driver for this ride.',
    },
    EXPIRED: {
      title: 'Ride request expired',
      message: 'Your ride request expired before a driver could be assigned.',
    },
  };

export const TRACKING_TOKEN_TTL_SECONDS = 86_400;
export const TRACKING_BASE_URL = 'https://deligo.com/track';
