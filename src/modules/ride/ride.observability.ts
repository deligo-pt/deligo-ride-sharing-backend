import { randomUUID } from 'crypto';
import type { Request } from 'express';
import { dispatchAssignment } from '../../infrastructure/monitoring/metrics';

/**
 * Structured Ride observability (Part 13 §20).
 *
 * Every log line is one JSON object with the fields an operator needs to follow a ride: ids, the
 * operation, the status change and the error code. Personal data (names, phone, e-mail, exact
 * coordinates, payment references) is deliberately never logged.
 */
export type RideLogLevel = 'info' | 'warn' | 'error';

export interface RideLogContext {
  operation: string;
  rideId?: string | null;
  rideReference?: string | null;
  correlationId?: string | null;
  actorId?: string | null;
  actorRole?: string | null;
  previousStatus?: string | null;
  newStatus?: string | null;
  eventId?: string | null;
  code?: string | null;
  durationMs?: number | null;
  metadata?: Record<string, string | number | boolean | null> | null;
}

const sanitize = (ctx: RideLogContext): Record<string, unknown> => ({
  scope: 'ride',
  timestamp: new Date().toISOString(),
  level: undefined,
  operation: ctx.operation,
  rideId: ctx.rideId ?? undefined,
  rideReference: ctx.rideReference ?? undefined,
  correlationId: ctx.correlationId ?? undefined,
  actorId: ctx.actorId ?? undefined,
  actorRole: ctx.actorRole ?? undefined,
  previousStatus: ctx.previousStatus ?? undefined,
  newStatus: ctx.newStatus ?? undefined,
  eventId: ctx.eventId ?? undefined,
  code: ctx.code ?? undefined,
  durationMs: ctx.durationMs ?? undefined,
  ...(ctx.metadata ?? {}),
});

export const logRide = (level: RideLogLevel, ctx: RideLogContext): void => {
  const line = JSON.stringify({ ...sanitize(ctx), level });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.info(line);
};

/** Reads X-Correlation-Id, or mints one. Never trusts it beyond logging. */
export const correlationIdFrom = (req: Request): string => {
  const raw = req.headers['x-correlation-id'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 128
    ? value.trim()
    : randomUUID();
};

export interface RideMetricsSnapshot {
  created: number;
  searching: number;
  assigned: number;
  started: number;
  completed: number;
  cancelled: number;
  noDriverFound: number;
  expired: number;
  transitionConflicts: number;
  assignmentFailures: number;
  dispatchIntegrationFailures: number;
  outboxPublishingFailures: number;
  completionFailures: number;
  downstreamFailures: number;
  averageAssignmentTimeMs: number;
}

export type RideMetricCounter = Exclude<keyof RideMetricsSnapshot, 'averageAssignmentTimeMs'>;

interface RideMetricState extends Record<RideMetricCounter, number> {
  assignmentDurationTotalMs: number;
  assignmentCount: number;
}

const counters: RideMetricState = {
  created: 0,
  searching: 0,
  assigned: 0,
  started: 0,
  completed: 0,
  cancelled: 0,
  noDriverFound: 0,
  expired: 0,
  transitionConflicts: 0,
  assignmentFailures: 0,
  dispatchIntegrationFailures: 0,
  outboxPublishingFailures: 0,
  completionFailures: 0,
  downstreamFailures: 0,
  assignmentDurationTotalMs: 0,
  assignmentCount: 0,
};

export const RideMetrics = {
  increment: (key: RideMetricCounter, by = 1): void => {
    counters[key] += by;
  },
  /** Records the time from SEARCHING to the final assignment; the snapshot exposes the average. */
  observeAssignmentTime: (durationMs: number): void => {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    dispatchAssignment.observe(durationMs / 1_000);
    counters.assignmentDurationTotalMs += durationMs;
    counters.assignmentCount += 1;
  },
  snapshot: (): RideMetricsSnapshot => {
    const { assignmentDurationTotalMs, assignmentCount, ...rest } = counters;
    return {
      ...rest,
      averageAssignmentTimeMs:
        assignmentCount > 0 ? Math.round(assignmentDurationTotalMs / assignmentCount) : 0,
    };
  },
};
