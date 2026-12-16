import { ConfigProvider } from '../settings/config.provider';

/**
 * The Ride rules (Part 13), read through ConfigProvider. Load once per operation and pass the result
 * down; do not keep it between requests or jobs.
 */
export const loadRideConfig = async () => {
  const [
    idempotencyRetentionHours,
    serviceAreaEnforced,
    supportedServiceAreas,
    requirePaymentMethod,
    requireArrivalLocation,
    dispatchExpiryMinutes,
    arrivalDistanceMeters,
  ] = await Promise.all([
    ConfigProvider.getNumber('rides.idempotency.retention_hours'),
    ConfigProvider.getBoolean('rides.service_area.enforced'),
    ConfigProvider.getJson<string[]>('rides.service_area.supported_list'),
    ConfigProvider.getBoolean('rides.payment_method.required'),
    ConfigProvider.getBoolean('rides.arrival.location_required'),
    ConfigProvider.getNumber('rides.dispatch.expiry_minutes'),
    ConfigProvider.getNumber('location.arrival.distance_meters'),
  ]);

  return {
    idempotencyRetentionHours,
    serviceAreaEnforced,
    supportedServiceAreas,
    requirePaymentMethod,
    requireArrivalLocation,
    dispatchExpiryMinutes,
    driverArrivalRadiusKm: arrivalDistanceMeters / 1_000,
  };
};

export type RideRuntimeConfig = Awaited<ReturnType<typeof loadRideConfig>>;

export const loadScheduledRideConfig = async () => {
  const [graceMinutes, busyRetrySeconds, maxBusyRetries] = await Promise.all([
    ConfigProvider.getNumber('rides.scheduled.dispatch_grace_minutes'),
    ConfigProvider.getNumber('rides.scheduled.busy_retry_seconds'),
    ConfigProvider.getNumber('rides.scheduled.max_busy_retries_count'),
  ]);
  return {
    dispatchGraceMs: graceMinutes * 60_000,
    busyRetryDelayMs: busyRetrySeconds * 1_000,
    maxBusyRetries,
  };
};
