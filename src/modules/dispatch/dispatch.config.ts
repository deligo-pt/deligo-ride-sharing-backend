import { config } from '../../config';

/**
 * Part 14 — mutable runtime view of the Dispatch configuration.
 *
 * Business values are never hardcoded in the dispatch logic: they are read from this object, which
 * is initialized from environment configuration. Tests and future runtime configuration can adjust
 * a mutable copy without restarting the process, mirroring `ride.config.ts`.
 */
export const dispatchRuntimeConfig = {
  initialRadiusKm: config.dispatch.initialRadiusKm,
  radiusStepKm: config.dispatch.radiusStepKm,
  maxRadiusKm: config.dispatch.maxRadiusKm,
  maxRounds: config.dispatch.maxRounds,
  offerTimeoutSeconds: config.dispatch.offerTimeoutSeconds,
  retryDelaySeconds: config.dispatch.retryDelaySeconds,
  maxDurationSeconds: config.dispatch.maxDurationSeconds,
  maxSearchRounds: config.dispatch.maxSearchRounds,
  offerBatchSize: config.dispatch.offerBatchSize,
  maxOffersPerDriver: config.dispatch.maxOffersPerDriver,
  locationFreshnessSeconds: config.dispatch.locationFreshnessSeconds,
  reservationTtlSeconds: config.dispatch.reservationTtlSeconds,
  reservationGraceSeconds: config.dispatch.reservationGraceSeconds,
  rankingMode: config.dispatch.rankingMode,
  autoReassignCases: [...config.dispatch.autoReassignCases],
  redisFailureMode: config.dispatch.redisFailureMode,
  pushFallbackEnabled: config.dispatch.pushFallbackEnabled,
  offerDisclosure: config.dispatch.offerDisclosure,
  persistentReservationsEnabled: config.dispatch.persistentReservationsEnabled,
  maintenanceIntervalSeconds: config.dispatch.maintenanceIntervalSeconds,
  stuckSessionGraceSeconds: config.dispatch.stuckSessionGraceSeconds,
  outboxMaxAttempts: config.dispatch.outboxMaxAttempts,
  outboxRetryBaseMs: config.dispatch.outboxRetryBaseMs,
  outboxRetryMaxMs: config.dispatch.outboxRetryMaxMs,
  outboxFailedRequeueMs: config.dispatch.outboxFailedRequeueMs,
};

export type DispatchRuntimeConfig = typeof dispatchRuntimeConfig;

export const resetDispatchRuntimeConfig = (): void => {
  Object.assign(dispatchRuntimeConfig, {
    initialRadiusKm: config.dispatch.initialRadiusKm,
    radiusStepKm: config.dispatch.radiusStepKm,
    maxRadiusKm: config.dispatch.maxRadiusKm,
    maxRounds: config.dispatch.maxRounds,
    offerTimeoutSeconds: config.dispatch.offerTimeoutSeconds,
    retryDelaySeconds: config.dispatch.retryDelaySeconds,
    maxDurationSeconds: config.dispatch.maxDurationSeconds,
    maxSearchRounds: config.dispatch.maxSearchRounds,
    offerBatchSize: config.dispatch.offerBatchSize,
    maxOffersPerDriver: config.dispatch.maxOffersPerDriver,
    locationFreshnessSeconds: config.dispatch.locationFreshnessSeconds,
    reservationTtlSeconds: config.dispatch.reservationTtlSeconds,
    reservationGraceSeconds: config.dispatch.reservationGraceSeconds,
    rankingMode: config.dispatch.rankingMode,
    autoReassignCases: [...config.dispatch.autoReassignCases],
    redisFailureMode: config.dispatch.redisFailureMode,
    pushFallbackEnabled: config.dispatch.pushFallbackEnabled,
    offerDisclosure: config.dispatch.offerDisclosure,
    persistentReservationsEnabled: config.dispatch.persistentReservationsEnabled,
    maintenanceIntervalSeconds: config.dispatch.maintenanceIntervalSeconds,
    stuckSessionGraceSeconds: config.dispatch.stuckSessionGraceSeconds,
    outboxMaxAttempts: config.dispatch.outboxMaxAttempts,
    outboxRetryBaseMs: config.dispatch.outboxRetryBaseMs,
    outboxRetryMaxMs: config.dispatch.outboxRetryMaxMs,
    outboxFailedRequeueMs: config.dispatch.outboxFailedRequeueMs,
  });
};
