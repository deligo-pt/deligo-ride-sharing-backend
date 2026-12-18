import { config as appConfig } from '../../config';
import { ConfigProvider } from '../settings/config.provider';

/** Infrastructure/maintenance tunables not stored as Global Settings. */
export const pricingMaintenanceConfig = {
  maintenanceIntervalSeconds: appConfig.pricing.maintenanceIntervalSeconds,
};

export const loadPricingConfig = async () => {
  const [
    quoteExpiryMinutes,
    maxBillableDistanceKm,
    distanceDeviationFactor,
    distanceDeviationGraceKm,
    distanceFallbackStrategy,
    maxAverageSpeedKmh,
    maxBillableDurationMinutes,
    durationDeviationFactor,
    durationDeviationGraceMinutes,
    maxWaitingMinutes,
    maxTolls,
    surgeEnabled,
    surgeMaxMultiplier,
    maintenanceIntervalSeconds,
    recoveryEnabled,
    reconciliationEnabled,
    tripDataMinAccuracyMeters,
    tripDataMaxGapSeconds,
    tripDataMinCoveragePercent,
  ] = await Promise.all([
    ConfigProvider.getNumber('pricing.quote.expiry_minutes'),
    ConfigProvider.getNumber('pricing.distance.max_billable_km'),
    ConfigProvider.getNumber('pricing.distance.max_deviation_factor'),
    ConfigProvider.getNumber('pricing.distance.deviation_grace_km'),
    ConfigProvider.getString('pricing.distance.fallback_strategy'),
    ConfigProvider.getNumber('pricing.distance.max_average_speed_kmh'),
    ConfigProvider.getNumber('pricing.duration.max_billable_minutes'),
    ConfigProvider.getNumber('pricing.duration.max_deviation_factor'),
    ConfigProvider.getNumber('pricing.duration.deviation_grace_minutes'),
    ConfigProvider.getNumber('pricing.waiting.max_minutes'),
    ConfigProvider.getNumber('pricing.tolls.max_amount'),
    ConfigProvider.getBoolean('pricing.surge.enabled'),
    ConfigProvider.getNumber('pricing.surge.max_multiplier'),
    ConfigProvider.getNumber('pricing.maintenance.interval_seconds'),
    ConfigProvider.getBoolean('pricing.recovery.enabled'),
    ConfigProvider.getBoolean('pricing.reconciliation.enabled'),
    ConfigProvider.getNumber('location.trip_data.min_accuracy_meters'),
    ConfigProvider.getNumber('location.trip_data.max_gap_seconds'),
    ConfigProvider.getNumber('location.trip_data.min_coverage_percent'),
  ]);

  return {
    quoteExpiryMinutes,
    maxBillableDistanceKm,
    distanceDeviationFactor,
    distanceDeviationGraceKm,
    distanceFallbackStrategy:
      distanceFallbackStrategy === 'MANUAL_REVIEW'
        ? ('MANUAL_REVIEW' as const)
        : ('ROUTING' as const),
    maxAverageSpeedKmh,
    maxBillableDurationMinutes,
    durationDeviationFactor,
    durationDeviationGraceMinutes,
    maxWaitingMinutes,
    maxTolls,
    surgeEnabled,
    surgeMaxMultiplier: Number(surgeMaxMultiplier),
    maintenanceIntervalSeconds,
    recoveryEnabled,
    reconciliationEnabled,
    tripDataMinAccuracyMeters,
    tripDataMaxGapSeconds,
    tripDataMinCoveragePercent,
  };
};

export type PricingRuntimeConfig = Awaited<ReturnType<typeof loadPricingConfig>>;
