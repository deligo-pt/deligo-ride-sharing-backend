import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from '@prometheus-io/client';

/**
 * Prometheus metrics of this process (Part 22 §22.2). Labels hold names and codes only, never ids:
 * each distinct value is a time series that is kept in memory.
 */
export const metricsRegistry = new Registry();

const registers = [metricsRegistry];
const REQUEST_BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];
const QUERY_BUCKETS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 5];

export const httpRequests = new Counter({
  name: 'deligo_http_requests_total',
  help: 'HTTP requests by method, route and status code',
  labelNames: ['method', 'route', 'status'] as const,
  registers,
});

export const httpDuration = new Histogram({
  name: 'deligo_http_request_duration_seconds',
  help: 'HTTP request latency',
  labelNames: ['method', 'route'] as const,
  buckets: REQUEST_BUCKETS,
  registers,
});

export const dbQueryDuration = new Histogram({
  name: 'deligo_db_query_duration_seconds',
  help: 'PostgreSQL query latency',
  buckets: QUERY_BUCKETS,
  registers,
});

export const dbSlowQueries = new Counter({
  name: 'deligo_db_slow_queries_total',
  help: 'Queries slower than DATABASE_SLOW_QUERY_MS',
  registers,
});

export const dbErrors = new Counter({
  name: 'deligo_db_errors_total',
  help: 'Errors reported by the database client',
  registers,
});

export const jobs = new Counter({
  name: 'deligo_jobs_total',
  help: 'Background job runs by queue and outcome. A timed_out run is also counted as failed',
  labelNames: ['queue', 'outcome'] as const,
  registers,
});

export const jobDuration = new Histogram({
  name: 'deligo_job_duration_seconds',
  help: 'Background job duration',
  labelNames: ['queue'] as const,
  buckets: [0.01, 0.05, 0.25, 1, 5, 15, 60, 300, 600],
  registers,
});

export const deadLetters = new Counter({
  name: 'deligo_dead_letter_jobs_total',
  help: 'Jobs moved to the dead-letter queue',
  labelNames: ['queue'] as const,
  registers,
});

export const providerRequests = new Counter({
  name: 'deligo_provider_requests_total',
  help: 'External provider calls by outcome (success, rejected, outage, circuit_open)',
  labelNames: ['provider', 'operation', 'outcome'] as const,
  registers,
});

export const providerDuration = new Histogram({
  name: 'deligo_provider_request_duration_seconds',
  help: 'External provider latency',
  labelNames: ['provider'] as const,
  buckets: REQUEST_BUCKETS,
  registers,
});

export const providerAvailable = new Gauge({
  name: 'deligo_provider_available',
  help: '1 when the last call reached the provider, 0 after an outage',
  labelNames: ['provider'] as const,
  registers,
});

export const dispatchAssignment = new Histogram({
  name: 'deligo_dispatch_assignment_duration_seconds',
  help: 'Time from the start of the Driver search to the assignment',
  buckets: [1, 5, 10, 20, 30, 60, 120, 300, 600],
  registers,
});

export const outboxEvents = new Counter({
  name: 'deligo_outbox_events_total',
  help: 'Outbox deliveries by result (published, failed)',
  labelNames: ['result'] as const,
  registers,
});

let defaultsStarted = false;

/** CPU, memory, event loop and garbage collection of the process. */
export const startProcessMetrics = (service: string): void => {
  if (defaultsStarted) return;
  defaultsStarted = true;
  metricsRegistry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: metricsRegistry, prefix: 'deligo_' });
};
