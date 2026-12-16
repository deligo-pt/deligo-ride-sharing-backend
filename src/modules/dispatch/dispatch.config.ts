import { config } from '../../config';
import { ConfigProvider } from '../settings/config.provider';

/**
 * Worker infrastructure settings. They come from the environment: they describe how this deployment
 * runs its queues, not a platform rule an administrator changes.
 */
export const dispatchWorkerConfig = {
  redisFailureMode: config.dispatch.redisFailureMode,
  maintenanceIntervalSeconds: config.dispatch.maintenanceIntervalSeconds,
  outboxMaxAttempts: config.dispatch.outboxMaxAttempts,
  outboxRetryBaseMs: config.dispatch.outboxRetryBaseMs,
  outboxRetryMaxMs: config.dispatch.outboxRetryMaxMs,
  outboxFailedRequeueMs: config.dispatch.outboxFailedRequeueMs,
};

const KM = 1_000;

/**
 * The matching rules (Part 14), read through ConfigProvider. Load once per operation and pass the
 * result down; do not keep it between requests or jobs.
 */
export const loadDispatchConfig = async () => {
  const [
    initialRadiusMeters,
    radiusStepMeters,
    maxRadiusMeters,
    maxRounds,
    maxSearchRounds,
    maxDurationSeconds,
    retryDelaySeconds,
    stuckSessionGraceSeconds,
    offerTimeoutSeconds,
    offerBatchSize,
    maxOffersPerDriver,
    offerDisclosure,
    pushFallbackEnabled,
    locationFreshnessSeconds,
    reservationTtlSeconds,
    reservationGraceSeconds,
    persistentReservationsEnabled,
    rankingMode,
    autoReassignCases,
  ] = await Promise.all([
    ConfigProvider.getNumber('dispatch.search.initial_radius_meters'),
    ConfigProvider.getNumber('dispatch.search.expansion_step_meters'),
    ConfigProvider.getNumber('dispatch.search.max_radius_meters'),
    ConfigProvider.getNumber('dispatch.search.max_rounds'),
    ConfigProvider.getNumber('dispatch.session.max_search_rounds'),
    ConfigProvider.getNumber('dispatch.session.max_duration_seconds'),
    ConfigProvider.getNumber('dispatch.session.retry_delay_seconds'),
    ConfigProvider.getNumber('dispatch.session.stuck_grace_seconds'),
    ConfigProvider.getNumber('dispatch.offer.timeout_seconds'),
    ConfigProvider.getNumber('dispatch.offer.batch_size_count'),
    ConfigProvider.getNumber('dispatch.offer.max_simultaneous_per_driver_count'),
    ConfigProvider.getString('dispatch.offer.disclosure_level'),
    ConfigProvider.getBoolean('dispatch.offer.push_fallback.enabled'),
    ConfigProvider.getNumber('dispatch.driver.location_freshness_seconds'),
    ConfigProvider.getNumber('dispatch.reservation.ttl_seconds'),
    ConfigProvider.getNumber('dispatch.reservation.grace_seconds'),
    ConfigProvider.getBoolean('dispatch.reservation.persistent.enabled'),
    ConfigProvider.getString('dispatch.ranking.mode'),
    ConfigProvider.getJson<string[]>('dispatch.reassignment.auto_cases'),
  ]);

  return {
    initialRadiusKm: initialRadiusMeters / KM,
    radiusStepKm: radiusStepMeters / KM,
    maxRadiusKm: maxRadiusMeters / KM,
    maxRounds,
    maxSearchRounds,
    maxDurationSeconds,
    retryDelaySeconds,
    stuckSessionGraceSeconds,
    offerTimeoutSeconds,
    offerBatchSize,
    maxOffersPerDriver,
    offerDisclosure: offerDisclosure as 'MINIMAL' | 'STANDARD',
    pushFallbackEnabled,
    locationFreshnessSeconds,
    reservationTtlSeconds,
    reservationGraceSeconds,
    persistentReservationsEnabled,
    rankingMode: rankingMode as 'DISTANCE' | 'DISTANCE_ETA',
    autoReassignCases,
  };
};

export type DispatchRuntimeConfig = Awaited<ReturnType<typeof loadDispatchConfig>>;
