/**
 * Part 14 — structured dispatch observability (no personal data, no exact coordinates).
 */
export type DispatchLogLevel = 'info' | 'warn' | 'error';

export interface DispatchLogContext {
  operation: string;
  rideId?: string | null;
  rideReference?: string | null;
  sessionId?: string | null;
  attemptId?: string | null;
  offerId?: string | null;
  driverProfileId?: string | null;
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

const sanitize = (ctx: DispatchLogContext): Record<string, unknown> => ({
  scope: 'dispatch',
  timestamp: new Date().toISOString(),
  operation: ctx.operation,
  rideId: ctx.rideId ?? undefined,
  rideReference: ctx.rideReference ?? undefined,
  sessionId: ctx.sessionId ?? undefined,
  attemptId: ctx.attemptId ?? undefined,
  offerId: ctx.offerId ?? undefined,
  driverProfileId: ctx.driverProfileId ?? undefined,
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

export const logDispatch = (level: DispatchLogLevel, ctx: DispatchLogContext): void => {
  const line = JSON.stringify({ ...sanitize(ctx), level });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.info(line);
};

export interface DispatchMetricsSnapshot {
  sessionsStarted: number;
  assignments: number;
  assignmentFailures: number;
  noDriverFound: number;
  cancellations: number;
  offersCreated: number;
  offersSent: number;
  offersAccepted: number;
  offersRejected: number;
  offersTimedOut: number;
  offersWithdrawn: number;
  offerDeliveryFailures: number;
  staleLocationExclusions: number;
  workerErrors: number;
  outboxPublishingFailures: number;
  outboxBacklog: number;
  redisFailures: number;
  reservationCleanups: number;
  retries: number;
  reassignments: number;
  stalePresenceRemovals: number;
  averageAssignmentTimeMs: number;
  successfulAssignmentRate: number;
  acceptanceRate: number;
  rejectionRate: number;
  timeoutRate: number;
}

export type DispatchMetricCounter = Exclude<
  keyof DispatchMetricsSnapshot,
  | 'acceptanceTimeTotalMs'
  | 'acceptanceCount'
  | 'outboxBacklog'
  | 'averageAssignmentTimeMs'
  | 'successfulAssignmentRate'
  | 'acceptanceRate'
  | 'rejectionRate'
  | 'timeoutRate'
>;

const counters: {
  [K in DispatchMetricCounter]: number;
} & { acceptanceTimeTotalMs: number; acceptanceCount: number } = {
  sessionsStarted: 0,
  assignments: 0,
  assignmentFailures: 0,
  noDriverFound: 0,
  cancellations: 0,
  offersCreated: 0,
  offersSent: 0,
  offersAccepted: 0,
  offersRejected: 0,
  offersTimedOut: 0,
  offersWithdrawn: 0,
  offerDeliveryFailures: 0,
  staleLocationExclusions: 0,
  workerErrors: 0,
  outboxPublishingFailures: 0,
  redisFailures: 0,
  reservationCleanups: 0,
  retries: 0,
  reassignments: 0,
  stalePresenceRemovals: 0,
  acceptanceTimeTotalMs: 0,
  acceptanceCount: 0,
};

export const DispatchMetrics = {
  increment: (key: DispatchMetricCounter, by = 1): void => {
    counters[key] += by;
  },
  observeAcceptanceTime: (durationMs: number): void => {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    counters.acceptanceTimeTotalMs += durationMs;
    counters.acceptanceCount += 1;
  },
  snapshot: (outboxBacklog = 0): DispatchMetricsSnapshot => {
    const { acceptanceTimeTotalMs, acceptanceCount, ...rest } = counters;
    return {
      ...rest,
      outboxBacklog,
      averageAssignmentTimeMs:
        acceptanceCount > 0 ? Math.round(acceptanceTimeTotalMs / acceptanceCount) : 0,
      successfulAssignmentRate:
        counters.sessionsStarted > 0
          ? Math.round((counters.assignments / counters.sessionsStarted) * 10_000) / 100
          : 0,
      acceptanceRate:
        counters.offersSent > 0
          ? Math.round((counters.offersAccepted / counters.offersSent) * 10_000) / 100
          : 0,
      rejectionRate:
        counters.offersSent > 0
          ? Math.round((counters.offersRejected / counters.offersSent) * 10_000) / 100
          : 0,
      timeoutRate:
        counters.offersSent > 0
          ? Math.round((counters.offersTimedOut / counters.offersSent) * 10_000) / 100
          : 0,
    };
  },
  reset: (): void => {
    for (const key of Object.keys(counters) as Array<keyof typeof counters>) {
      counters[key] = 0;
    }
  },
};
