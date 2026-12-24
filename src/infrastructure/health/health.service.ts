import { Queue } from 'bullmq';
import { config } from '../../config';
import prisma from '../../config/db';
import { settingsReady } from '../../modules/settings/settings.startup';
import { OUTBOX_RELAY_QUEUE_NAME } from '../../queues/outbox-relay.queue';
import redis from '../../utils/redis-client';
import { isShuttingDown } from '../lifecycle';
import { providerStatuses } from '../providers/provider.client';
import { fileStorage } from '../storage/s3-file-storage.provider';

export type DependencyStatus = 'UP' | 'DEGRADED' | 'DOWN';

export interface DependencyHealth {
  dependency: string;
  /** A critical dependency decides readiness. The others only degrade the service. */
  critical: boolean;
  status: DependencyStatus;
  latencyMs?: number;
  detail?: string;
}

export interface HealthReport {
  status: 'ready' | 'degraded' | 'unavailable';
  checkedAt: string;
  dependencies: DependencyHealth[];
}

type Check = () => Promise<Pick<DependencyHealth, 'status' | 'detail'>>;

const CHECK_TIMEOUT_MS = 2_000;
/** Probes and dashboards share a result, so asking often costs nothing. */
const CACHE_MS = 3_000;

const inTime = async <T>(work: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
};

const run = async (
  dependency: string,
  critical: boolean,
  check: Check,
): Promise<DependencyHealth> => {
  const startedAt = performance.now();
  // The reason stays in the logs: this report is readable without signing in.
  const result = await inTime(check()).catch(() => ({ status: 'DOWN' as const }));
  return {
    dependency,
    critical,
    ...result,
    latencyMs: Math.round(performance.now() - startedAt),
  };
};

const checkDatabase: Check = async () => {
  await prisma.$queryRaw`SELECT 1`;
  return { status: 'UP' };
};

const checkRedis: Check = async () => {
  await redis.ping();
  return { status: 'UP' };
};

let probeQueue: Queue | null = null;

/** Every process that runs jobs listens on the outbox relay queue, so its workers stand for all. */
const checkQueue: Check = async () => {
  probeQueue ??= new Queue(OUTBOX_RELAY_QUEUE_NAME, { connection: redis });
  const workers = await probeQueue.getWorkersCount();
  return workers > 0 ? { status: 'UP' } : { status: 'DEGRADED', detail: 'NO_WORKERS' };
};

const checkStorage: Check = async () =>
  (await fileStorage.bucketExists(config.rustfs.bucket))
    ? { status: 'UP' }
    : { status: 'DOWN', detail: 'BUCKET_MISSING' };

const checkSettings = (): DependencyHealth => ({
  dependency: 'platform-settings',
  critical: false,
  ...(settingsReady()
    ? { status: 'UP' }
    : { status: 'DEGRADED', detail: 'CRITICAL_SETTINGS_UNSET' }),
});

/** Judged by recent traffic. A probe that called the providers would cost money and quota. */
const providerHealth = (): DependencyHealth[] =>
  providerStatuses()
    .filter(({ provider }) => provider !== 'OBJECT_STORAGE')
    .map(({ provider, circuit, available }) => ({
      dependency: `provider:${provider.toLowerCase().replace(/_/g, '-')}`,
      critical: false,
      status: available && circuit === 'CLOSED' ? 'UP' : 'DEGRADED',
      detail: `CIRCUIT_${circuit}`,
    }));

const summarise = (dependencies: DependencyHealth[]): HealthReport => ({
  status: dependencies.some(({ critical, status }) => critical && status === 'DOWN')
    ? 'unavailable'
    : dependencies.some(({ status }) => status !== 'UP')
      ? 'degraded'
      : 'ready',
  checkedAt: new Date().toISOString(),
  dependencies,
});

/** Shares one run between callers and keeps its result for a moment. */
const cached = (load: () => Promise<HealthReport>): (() => Promise<HealthReport>) => {
  let current: { report: Promise<HealthReport>; expiresAt: number } | null = null;
  return () => {
    if (!current || current.expiresAt <= Date.now()) {
      current = { report: load(), expiresAt: Date.now() + CACHE_MS };
    }
    return current.report;
  };
};

const criticalChecks = (): Promise<DependencyHealth[]> =>
  Promise.all([run('postgresql', true, checkDatabase), run('redis', true, checkRedis)]);

const readiness = cached(async () => summarise([...(await criticalChecks()), checkSettings()]));

const dependencies = cached(async () => {
  const [critical, queue, storage] = await Promise.all([
    criticalChecks(),
    run('job-queue', false, checkQueue),
    run('object-storage', false, checkStorage),
  ]);
  return summarise([...critical, queue, storage, checkSettings(), ...providerHealth()]);
});

export const HealthService = {
  /** Whether this instance may receive traffic. Only critical dependencies count. */
  async readiness(): Promise<HealthReport> {
    if (isShuttingDown()) {
      return { status: 'unavailable', checkedAt: new Date().toISOString(), dependencies: [] };
    }
    return readiness();
  },
  dependencies,
};
