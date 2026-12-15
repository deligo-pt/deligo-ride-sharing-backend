import { config } from '../../config';

/**
 * Mutable runtime view of the Ride configuration.
 *
 * The environment object is frozen (`as const`) and is read once at startup. Tests and future
 * runtime configuration (an Admin toggling a policy) need a mutable copy without restarting the
 * process. Business code must read this object, never `config.ride` directly.
 */
export const rideRuntimeConfig = {
  idempotencyRetentionHours: config.ride.idempotencyRetentionHours,
  serviceAreaEnforced: config.ride.serviceAreaEnforced,
  supportedServiceAreas: [...config.ride.supportedServiceAreas],
  allowCustomerCancelInProgress: config.ride.allowCustomerCancelInProgress,
  requirePaymentMethod: config.ride.requirePaymentMethod,
  dispatchExpiryMinutes: config.ride.dispatchExpiryMinutes,
  driverArrivalRadiusKm: config.ride.driverArrivalRadiusKm,
  requireArrivalLocation: config.ride.requireArrivalLocation,
};

export type RideRuntimeConfig = typeof rideRuntimeConfig;
