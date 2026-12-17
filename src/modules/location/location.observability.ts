export type LocationLogLevel = 'info' | 'warn' | 'error';

export interface LocationLogContext {
  operation: string;
  driverId?: string | null;
  rideId?: string | null;
  sessionId?: string | null;
  eventId?: string | null;
  code?: string | null;
  correlationId?: string | null;
  actorId?: string | null;
  actorRole?: string | null;
  durationMs?: number | null;
  metadata?: Record<string, string | number | boolean | null> | null;
}

/**
 * Part 15 §19 — sensitive coordinates must never appear in application logs or monitoring output.
 * The logger accepts only allow-listed identifiers, codes and counts; there is deliberately no
 * place for latitude/longitude in `LocationLogContext`.
 */
const COORDINATE_KEY = /^(lat|latitude|lng|longitude|coordinates?|location)$/i;

const redactCoordinateText = (value: string): string =>
  value
    .replace(
      /\b(latitude|longitude|lat|lng)\b(\s*[:=]\s*)-?\d+(?:\.\d+)?/gi,
      '$1$2[redacted]',
    )
    .slice(0, 500);

const sanitizeMetadata = (
  metadata?: Record<string, string | number | boolean | null> | null,
): Record<string, string | number | boolean | null> => {
  if (!metadata) return {};
  const safe: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (COORDINATE_KEY.test(key)) continue;
    safe[key] = typeof value === 'string' ? redactCoordinateText(value) : value;
  }
  return safe;
};

export const logLocation = (level: LocationLogLevel, ctx: LocationLogContext): void => {
  const line = JSON.stringify({
    scope: 'location',
    timestamp: new Date().toISOString(),
    level,
    operation: ctx.operation,
    driverId: ctx.driverId ?? undefined,
    rideId: ctx.rideId ?? undefined,
    sessionId: ctx.sessionId ?? undefined,
    eventId: ctx.eventId ?? undefined,
    code: ctx.code ?? undefined,
    correlationId: ctx.correlationId ?? undefined,
    actorId: ctx.actorId ?? undefined,
    actorRole: ctx.actorRole ?? undefined,
    durationMs: ctx.durationMs ?? undefined,
    ...sanitizeMetadata(ctx.metadata),
  });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.info(line);
};

const counters = {
  updatesReceived: 0,
  updatesAccepted: 0,
  updatesRejected: 0,
  validationFailures: 0,
  duplicateUpdates: 0,
  outOfOrderUpdates: 0,
  suspiciousSignals: 0,
  redisUpdateFailures: 0,
  geoIntegrationFailures: 0,
  trackingSessionFailures: 0,
  historyWriteFailures: 0,
  historyRecordsWritten: 0,
  historyRecordsDeleted: 0,
  reconnectionCount: 0,
  unauthorizedTrackingAttempts: 0,
  geofenceVerificationFailures: 0,
  geofenceEvents: 0,
  locationsBroadcast: 0,
  backgroundJobFailures: 0,
  reconciliationFailures: 0,
  staleDriversMarked: 0,
  sessionsClosed: 0,
  cacheEntriesRebuilt: 0,
  latencyTotalMs: 0,
  latencyCount: 0,
  updateIntervalTotalMs: 0,
  updateIntervalCount: 0,
};

export type LocationMetricCounter = keyof typeof counters;

export interface LocationMetricsSnapshot {
  updatesReceived: number;
  updatesAccepted: number;
  updatesRejected: number;
  validationFailures: number;
  duplicateUpdates: number;
  outOfOrderUpdates: number;
  suspiciousSignals: number;
  redisUpdateFailures: number;
  geoIntegrationFailures: number;
  trackingSessionFailures: number;
  historyWriteFailures: number;
  historyRecordsWritten: number;
  historyRecordsDeleted: number;
  reconnectionCount: number;
  unauthorizedTrackingAttempts: number;
  geofenceVerificationFailures: number;
  geofenceEvents: number;
  locationsBroadcast: number;
  backgroundJobFailures: number;
  reconciliationFailures: number;
  staleDriversMarked: number;
  sessionsClosed: number;
  cacheEntriesRebuilt: number;
  averageProcessingLatencyMs: number;
  averageUpdateIntervalMs: number;
}

export const LocationMetrics = {
  increment: (key: LocationMetricCounter, by = 1): void => {
    counters[key] += by;
  },
  observeLatency: (durationMs: number): void => {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    counters.latencyTotalMs += durationMs;
    counters.latencyCount += 1;
  },
  observeUpdateInterval: (intervalMs: number): void => {
    if (!Number.isFinite(intervalMs) || intervalMs < 0) return;
    counters.updateIntervalTotalMs += intervalMs;
    counters.updateIntervalCount += 1;
  },
  snapshot: (): LocationMetricsSnapshot => {
    const { latencyTotalMs, latencyCount, updateIntervalTotalMs, updateIntervalCount, ...rest } =
      counters;
    return {
      ...rest,
      averageProcessingLatencyMs:
        latencyCount > 0 ? Math.round((latencyTotalMs / latencyCount) * 100) / 100 : 0,
      averageUpdateIntervalMs:
        updateIntervalCount > 0
          ? Math.round((updateIntervalTotalMs / updateIntervalCount) * 100) / 100
          : 0,
    };
  },
  reset: (): void => {
    for (const key of Object.keys(counters) as LocationMetricCounter[]) {
      counters[key] = 0;
    }
  },
};
