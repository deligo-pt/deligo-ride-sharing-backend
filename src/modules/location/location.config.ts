import { config as appConfig } from '../../config';
import { ConfigProvider } from '../settings/config.provider';
import type { LocationHistoryStrategy } from './location.types';

/** Infrastructure/deployment tunables that are not Global Settings (retention belongs to Part 27). */
export const locationMaintenanceConfig = {
  maintenanceIntervalSeconds: appConfig.location.maintenanceIntervalSeconds,
  historyRetentionDays: appConfig.location.historyRetentionDays,
  historyCleanupBatchSize: appConfig.location.historyCleanupBatchSize,
};

/**
 * Part 15 runtime rules. Loaded once per operation through ConfigProvider (Part 25 Global
 * Settings) so values are never hardcoded or cached between requests.
 */
export const loadLocationConfig = async () => {
  const [
    updateIntervalsSeconds,
    cacheTtlSeconds,
    accuracyMaxMeters,
    updateMaxAgeSeconds,
    validationMaxSpeedKmh,
    suspicionEnabled,
    suspicionMaxSpeedKmh,
    suspicionMaxJumpMeters,
    historyStorageStrategy,
    historySampleIntervalSeconds,
    arrivalDistanceMeters,
  ] = await Promise.all([
    ConfigProvider.getJson<Record<string, number>>('location.update.intervals_seconds'),
    ConfigProvider.getNumber('location.cache.ttl_seconds'),
    ConfigProvider.getNumber('location.accuracy.max_meters'),
    ConfigProvider.getNumber('location.update.max_age_seconds'),
    ConfigProvider.getNumber('location.validation.max_speed_kmh'),
    ConfigProvider.getBoolean('location.suspicion.enabled'),
    ConfigProvider.getNumber('location.suspicion.max_speed_kmh'),
    ConfigProvider.getNumber('location.suspicion.max_jump_meters'),
    ConfigProvider.getString('location.history.storage_strategy'),
    ConfigProvider.getNumber('location.history.sample_interval_seconds'),
    ConfigProvider.getNumber('location.arrival.distance_meters'),
  ]);

  return {
    updateIntervalsSeconds,
    cacheTtlSeconds,
    accuracyMaxMeters,
    updateMaxAgeSeconds,
    validationMaxSpeedKmh,
    suspicionEnabled,
    suspicionMaxSpeedKmh,
    suspicionMaxJumpMeters,
    historyStorageStrategy: historyStorageStrategy as LocationHistoryStrategy,
    historySampleIntervalSeconds,
    arrivalDistanceMeters,
  };
};

export type LocationRuntimeConfig = Awaited<ReturnType<typeof loadLocationConfig>>;
