/**
 * Pins platform settings for one test, in this process only. Test files use the field names of the
 * loaded rule objects; this maps them to the setting keys behind them.
 */
import { ConfigProvider } from '../../src/modules/settings/config.provider';
import type { SettingKey } from '../../src/modules/settings/setting.definitions';
import { dispatchWorkerConfig, type DispatchRuntimeConfig } from '../../src/modules/dispatch/dispatch.config';
import type { RideRuntimeConfig } from '../../src/modules/ride/ride.config';

type Field<T> = [SettingKey, (value: T) => unknown];
const same = <T>(key: SettingKey): Field<T> => [key, (value) => value];
const meters = (key: SettingKey): Field<number> => [key, (km) => Math.round(km * 1_000)];

const DISPATCH_FIELDS = {
  initialRadiusKm: meters('dispatch.search.initial_radius_meters'),
  radiusStepKm: meters('dispatch.search.expansion_step_meters'),
  maxRadiusKm: meters('dispatch.search.max_radius_meters'),
  maxRounds: same('dispatch.search.max_rounds'),
  maxSearchRounds: same('dispatch.session.max_search_rounds'),
  maxDurationSeconds: same('dispatch.session.max_duration_seconds'),
  retryDelaySeconds: same('dispatch.session.retry_delay_seconds'),
  offerTimeoutSeconds: same('dispatch.offer.timeout_seconds'),
  offerBatchSize: same('dispatch.offer.batch_size_count'),
  maxOffersPerDriver: same('dispatch.offer.max_simultaneous_per_driver_count'),
  autoReassignCases: same('dispatch.reassignment.auto_cases'),
} as const;

const RIDE_FIELDS = {
  serviceAreaEnforced: same('rides.service_area.enforced'),
  supportedServiceAreas: same('rides.service_area.supported_list'),
  requirePaymentMethod: same('rides.payment_method.required'),
  requireArrivalLocation: same('rides.arrival.location_required'),
} as const;

const LOCATION_FIELDS = {
  cacheTtlSeconds: same('location.cache.ttl_seconds'),
  accuracyMaxMeters: same('location.accuracy.max_meters'),
  updateMaxAgeSeconds: same('location.update.max_age_seconds'),
  validationMaxSpeedKmh: same('location.validation.max_speed_kmh'),
  suspicionEnabled: same('location.suspicion.enabled'),
  suspicionMaxSpeedKmh: same('location.suspicion.max_speed_kmh'),
  suspicionMaxJumpMeters: same('location.suspicion.max_jump_meters'),
  historyStorageStrategy: same('location.history.storage_strategy'),
  historySampleIntervalSeconds: same('location.history.sample_interval_seconds'),
  arrivalDistanceMeters: same('location.arrival.distance_meters'),
} as const;

type WorkerFields = Partial<
  Pick<typeof dispatchWorkerConfig, 'outboxMaxAttempts' | 'outboxFailedRequeueMs'>
>;

const workerDefaults = { ...dispatchWorkerConfig };

const apply = (
  fields: Record<string, Field<never>>,
  values: Record<string, unknown>,
): void => {
  for (const [name, value] of Object.entries(values)) {
    const [key, convert] = fields[name] as Field<unknown>;
    ConfigProvider.setOverride(key, convert(value));
  }
};

export const overrideDispatchConfig = (
  values: Partial<Pick<DispatchRuntimeConfig, keyof typeof DISPATCH_FIELDS>> & WorkerFields,
): void => {
  const { outboxMaxAttempts, outboxFailedRequeueMs, ...settings } = values;
  if (outboxMaxAttempts !== undefined) dispatchWorkerConfig.outboxMaxAttempts = outboxMaxAttempts;
  if (outboxFailedRequeueMs !== undefined) {
    dispatchWorkerConfig.outboxFailedRequeueMs = outboxFailedRequeueMs;
  }
  apply(DISPATCH_FIELDS, settings);
};

export const overrideRideConfig = (
  values: Partial<Pick<RideRuntimeConfig, keyof typeof RIDE_FIELDS>>,
): void => apply(RIDE_FIELDS, values);

export const overrideLocationConfig = (
  values: Partial<Record<keyof typeof LOCATION_FIELDS, unknown>>,
): void => apply(LOCATION_FIELDS, values);

export const resetSettingOverrides = (): void => {
  ConfigProvider.clearOverrides();
  Object.assign(dispatchWorkerConfig, workerDefaults);
};
