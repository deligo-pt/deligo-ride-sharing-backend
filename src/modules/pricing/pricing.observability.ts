import { redact } from '../../utils/redact';

/**
 * Part 16 §25 — pricing monitoring counters. Logs carry ids, codes and amounts only (never personal
 * data or free text), so the metrics can feed financial and operational reporting safely.
 */
const counters = new Map<string, number>();
const latencies: number[] = [];
const MAX_LATENCY_SAMPLES = 500;

const increment = (name: string, by = 1): void => {
  counters.set(name, (counters.get(name) ?? 0) + by);
};

const observeLatency = (ms: number): void => {
  latencies.push(ms);
  if (latencies.length > MAX_LATENCY_SAMPLES) latencies.shift();
};

const snapshot = (): Record<string, unknown> => {
  const sortedLatency = [...latencies].sort((a, b) => a - b);
  const percentile = (p: number): number | null =>
    sortedLatency.length === 0
      ? null
      : sortedLatency[
          Math.min(sortedLatency.length - 1, Math.floor((sortedLatency.length - 1) * p))
        ];
  return {
    counters: Object.fromEntries(counters.entries()),
    latencyMs: {
      samples: sortedLatency.length,
      p50: percentile(0.5),
      p95: percentile(0.95),
      max: sortedLatency.length > 0 ? sortedLatency[sortedLatency.length - 1] : null,
    },
  };
};

const reset = (): void => {
  counters.clear();
  latencies.length = 0;
};

export const PricingMetrics = { increment, observeLatency, snapshot, reset };

export interface PricingLogInput {
  operation: string;
  rideId?: string;
  quoteId?: string;
  rideFareId?: string;
  adjustmentId?: string;
  pricingConfigId?: string;
  actorId?: string | null;
  code?: string;
  metadata?: Record<string, unknown>;
}

export const logPricing = (level: 'info' | 'warn' | 'error', input: PricingLogInput): void => {
  const entry = redact({
    component: 'pricing',
    level,
    ...input,
    timestamp: new Date().toISOString(),
  });
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.info(line);
};
