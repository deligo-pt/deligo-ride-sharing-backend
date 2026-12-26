import 'dotenv/config';
import { Queue } from 'bullmq';
import {
  DEAD_LETTER_QUEUE_NAME,
  type DeadLetterEntry,
} from './infrastructure/queue/dead-letter.queue';
import { log } from './infrastructure/monitoring/logger';
import { bullmqConnection } from './queues/ride.queue';

/**
 * Lists jobs that used up their retries, or runs one of them again:
 *   npm run jobs:dead-letter
 *   npm run jobs:dead-letter -- retry <entry id>
 * The job itself checks the current state before it acts, so a repeat of finished work is harmless.
 */
const deadLetter = new Queue<DeadLetterEntry>(DEAD_LETTER_QUEUE_NAME, {
  connection: bullmqConnection,
});

const list = async (): Promise<void> => {
  const entries = await deadLetter.getJobs(['waiting'], 0, 199);
  console.info(
    JSON.stringify(
      entries.map(({ id, data }) => ({ id, ...data })),
      null,
      2,
    ),
  );
};

const retry = async (id: string): Promise<void> => {
  const entry = await deadLetter.getJob(id);
  if (!entry) throw new Error(`There is no dead-letter entry ${id}`);
  const { data } = entry;
  const { queueName, originalJobId } = data;
  const queue = new Queue(queueName, { connection: bullmqConnection });
  try {
    const job = await queue.getJob(originalJobId);
    if (!job || !(await job.isFailed())) {
      throw new Error(`Job ${originalJobId} is no longer in the failed list of ${queueName}`);
    }
    // Marked first: a job that fails again at once sets its entry back to PENDING.
    await entry.updateData({ ...data, recoveryStatus: 'REQUEUED' });
    try {
      await job.retry();
    } catch (err) {
      await entry.updateData(data);
      throw err;
    }
    log('info', 'job.dead_letter_retried', { queue: queueName, jobId: originalJobId });
  } finally {
    await queue.close();
  }
};

const main = async (): Promise<void> => {
  const [command = 'list', id] = process.argv.slice(2);
  if (command === 'list') return list();
  if (command === 'retry' && id) return retry(id);
  throw new Error('Usage: jobs:dead-letter [list | retry <entry id>]');
};

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
