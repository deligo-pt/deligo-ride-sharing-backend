import { Queue } from 'bullmq';
import { Gauge } from '@prometheus-io/client';
import type { Server } from 'socket.io';
import prisma from '../../config/db';
import { PaymentMetrics } from '../../modules/payment/payment.observability';
import redis from '../../utils/redis-client';
import { inTime } from '../in-time';
import { DEAD_LETTER_QUEUE_NAME } from '../queue/dead-letter.queue';
import { observedQueues } from '../queue/worker.factory';
import { log } from './logger';
import { metricsRegistry } from './metrics';

const registers = [metricsRegistry];
const queues = new Map<string, Queue>();

const queueFor = (queueName: string): Queue => {
  const existing = queues.get(queueName);
  if (existing) return existing;
  const created = new Queue(queueName, { connection: redis });
  queues.set(queueName, created);
  return created;
};

/**
 * A source that is down leaves its metric out of the answer; the rest is still reported. The last
 * value has to be removed for that: it would hide the outage, and `absent()` would never alert.
 */
const guarded = (metric: string, read: () => Promise<void>) =>
  async function collect(this: Gauge<string>): Promise<void> {
    try {
      await inTime(read());
    } catch (err) {
      this.reset();
      this.remove();
      log('warn', 'metrics.collect_failed', {
        metric,
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  };

let registered = false;

/** Metrics that are read when Prometheus asks, instead of being counted as things happen. */
export const registerCollectors = (io?: Pick<Server, 'engine'>): void => {
  if (registered) return;
  registered = true;

  const connections: Gauge<'state'> = new Gauge({
    name: 'deligo_db_connections',
    help: 'Connections to this database by state, from every client',
    labelNames: ['state'] as const,
    registers,
    collect: guarded('db_connections', async () => {
      const rows = await prisma.$queryRaw<{ state: string; count: number }[]>`
        SELECT COALESCE(state, 'other') AS state, COUNT(*)::int AS count
          FROM pg_stat_activity WHERE datname = current_database() GROUP BY 1`;
      connections.reset();
      for (const { state, count } of rows) connections.set({ state }, count);
    }),
  });

  const redisLatency: Gauge = new Gauge({
    name: 'deligo_redis_latency_seconds',
    help: 'Round trip of one Redis PING',
    registers,
    collect: guarded('redis_latency', async () => {
      const startedAt = performance.now();
      await redis.ping();
      redisLatency.set((performance.now() - startedAt) / 1_000);
    }),
  });

  const redisMemory: Gauge = new Gauge({
    name: 'deligo_redis_memory_bytes',
    help: 'Memory used by Redis',
    registers,
    collect: guarded('redis_memory', async () => {
      const used = /used_memory:(\d+)/.exec(await redis.info('memory'));
      if (used) redisMemory.set(Number(used[1]));
    }),
  });

  const queueJobs: Gauge<'queue' | 'state'> = new Gauge({
    name: 'deligo_queue_jobs',
    help: 'Jobs per queue and state (waiting, active, delayed, failed)',
    labelNames: ['queue', 'state'] as const,
    registers,
    collect: guarded('queue_jobs', async () => {
      const names = [...observedQueues(), DEAD_LETTER_QUEUE_NAME];
      await Promise.all(
        names.map(async (queue) => {
          const counts = await queueFor(queue).getJobCounts(
            'waiting',
            'active',
            'delayed',
            'failed',
          );
          for (const [state, count] of Object.entries(counts)) {
            queueJobs.set({ queue, state }, count);
          }
        }),
      );
    }),
  });

  const outboxBacklog: Gauge<'status'> = new Gauge({
    name: 'deligo_outbox_backlog',
    help: 'Outbox events that are not published yet, by status',
    labelNames: ['status'] as const,
    registers,
    collect: guarded('outbox_backlog', async () => {
      const [pending, failed] = await Promise.all(
        (['PENDING', 'FAILED'] as const).map((status) =>
          prisma.outboxEvent.count({ where: { status } }),
        ),
      );
      outboxBacklog.set({ status: 'pending' }, pending);
      outboxBacklog.set({ status: 'failed' }, failed);
    }),
  });

  const payments: Gauge<'counter'> = new Gauge({
    name: 'deligo_payment_counter',
    help: 'Payment processing counters of this process, including failures',
    labelNames: ['counter'] as const,
    registers,
    collect: () => {
      const { counters } = PaymentMetrics.snapshot() as { counters: Record<string, number> };
      for (const [counter, value] of Object.entries(counters)) payments.set({ counter }, value);
    },
  });

  if (!io) return;
  const sockets: Gauge = new Gauge({
    name: 'deligo_socket_connections',
    help: 'Open Socket.IO connections of this instance',
    registers,
    collect: (): void => sockets.set(io.engine?.clientsCount ?? 0),
  });
};
