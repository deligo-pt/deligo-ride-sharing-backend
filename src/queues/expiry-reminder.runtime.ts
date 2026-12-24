import { Queue, type ConnectionOptions, type Job, type Worker } from 'bullmq';
import { createWorker } from '../infrastructure/queue/worker.factory';
import {
  deliverExpiryReminder,
  dispatchDueDeliveries,
  type DeliveryResult,
  type DispatchDueResult,
  type ExpiryDeliveryDeps,
} from '../modules/expiry-reminder/expiry-reminder.delivery';
import {
  reconcileExpiryReminders,
  type ExpiryReconcileResult,
  type ExpiryReconcilerDb,
} from '../modules/expiry-reminder/expiry-reminder.reconciler';

export const EXPIRY_RECONCILE_QUEUE_NAME = 'expiry-reminder-reconcile';
export const EXPIRY_DELIVERY_QUEUE_NAME = 'expiry-reminder-delivery';
export const EXPIRY_RECONCILE_SCHEDULER_ID = 'expiry-reminder-reconcile-schedule';
export const EXPIRY_RECONCILE_CRON = '*/15 * * * *';

export const EXPIRY_DELIVERY_CONCURRENCY = 5;
export const EXPIRY_DELIVERY_RATE_LIMIT = { max: 2, duration: 1000 } as const;

export interface ExpiryDeliveryJobData {
  deliveryId: string;
}

export interface ExpiryReminderRuntimeOptions extends Omit<ExpiryDeliveryDeps, 'db'> {
  db: ExpiryDeliveryDeps['db'] & ExpiryReconcilerDb;
  connection: ConnectionOptions;
  prefix?: string;
  batchSize?: number;
  rateLimit?: { max: number; duration: number };
  log?: (message: string) => void;
}

export interface ExpiryReminderTickResult {
  reconcile: ExpiryReconcileResult;
  dispatch: DispatchDueResult;
}

export interface ExpiryReminderRuntime {
  reconcileQueue: Queue;
  deliveryQueue: Queue<ExpiryDeliveryJobData>;
  reconcileWorker: Worker;
  deliveryWorker: Worker<ExpiryDeliveryJobData, DeliveryResult>;
  tick(): Promise<ExpiryReminderTickResult>;
  schedule(): Promise<void>;
  close(): Promise<void>;
}

export const expiryDeliveryJobId = (deliveryId: string): string => `expiry-delivery-${deliveryId}`; // BullMQ rejects ":" in custom job ids

export const createExpiryReminderRuntime = (
  options: ExpiryReminderRuntimeOptions,
): ExpiryReminderRuntime => {
  const { connection, prefix, db, batchSize } = options;
  const log = options.log ?? ((): void => undefined);
  const shared = { connection, ...(prefix !== undefined && { prefix }) };

  const reconcileQueue = new Queue(EXPIRY_RECONCILE_QUEUE_NAME, {
    ...shared,
    defaultJobOptions: {
      removeOnComplete: { age: 86_400, count: 100 },
      removeOnFail: { age: 86_400, count: 100 },
      attempts: 1,
    },
  });
  const deliveryQueue = new Queue<ExpiryDeliveryJobData>(EXPIRY_DELIVERY_QUEUE_NAME, {
    ...shared,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: true, attempts: 1 },
  });

  const enqueue = async (deliveryIds: string[]): Promise<void> => {
    await deliveryQueue.addBulk(
      deliveryIds.map((deliveryId) => ({
        name: 'deliver',
        data: { deliveryId },
        opts: { jobId: expiryDeliveryJobId(deliveryId) },
      })),
    );
  };

  const tick = async (): Promise<ExpiryReminderTickResult> => {
    const now = options.now();
    const reconcile = await reconcileExpiryReminders(db, { now, batchSize });
    const dispatch = await dispatchDueDeliveries(db, {
      now,
      audience: options.audience,
      batchSize,
      enqueue,
    });
    const { totals } = reconcile;
    log(
      `tick: due=${totals.candidatesDue} inserted=${totals.rowsInserted} ` +
        `duplicates=${totals.duplicateRowsSkipped} enqueued=${dispatch.enqueued}` +
        (reconcile.ok ? '' : ` errors=${JSON.stringify(reconcile.errorsBySource)}`),
    );
    return { reconcile, dispatch };
  };

  const reconcileWorker = createWorker(EXPIRY_RECONCILE_QUEUE_NAME, () => tick(), {
    ...shared,
    concurrency: 1,
  });

  const deliveryWorker = createWorker<ExpiryDeliveryJobData, DeliveryResult>(
    EXPIRY_DELIVERY_QUEUE_NAME,
    (job: Job<ExpiryDeliveryJobData>) =>
      deliverExpiryReminder(
        {
          db,
          now: options.now,
          audience: options.audience,
          push: options.push,
          email: options.email,
          sendTimeoutMs: options.sendTimeoutMs,
          random: options.random,
        },
        job.data.deliveryId,
      ),
    {
      ...shared,
      concurrency: EXPIRY_DELIVERY_CONCURRENCY,
      limiter: options.rateLimit ?? EXPIRY_DELIVERY_RATE_LIMIT,
    },
  );

  deliveryWorker.on('completed', (job, result) => {
    if (result.outcome !== 'SENT') {
      log(`delivery ${job.data.deliveryId}: ${result.outcome} ${result.code ?? ''}`.trim());
    }
  });
  deliveryWorker.on('failed', (job, error) =>
    log(`delivery ${job?.data.deliveryId ?? '?'} job failed (${error.name})`),
  );
  reconcileWorker.on('failed', (_job, error) => log(`tick failed (${error.name})`));
  deliveryWorker.on('error', (error) => log(`delivery worker error (${error.name})`));
  reconcileWorker.on('error', (error) => log(`reconcile worker error (${error.name})`));

  return {
    reconcileQueue,
    deliveryQueue,
    reconcileWorker,
    deliveryWorker,
    tick,
    schedule: async (): Promise<void> => {
      await reconcileQueue.upsertJobScheduler(
        EXPIRY_RECONCILE_SCHEDULER_ID,
        { pattern: EXPIRY_RECONCILE_CRON },
        { name: 'tick' },
      );
    },
    close: async (): Promise<void> => {
      await Promise.all([reconcileWorker.close(), deliveryWorker.close()]);
      await Promise.all([reconcileQueue.close(), deliveryQueue.close()]);
    },
  };
};
