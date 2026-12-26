import { UnrecoverableError, Worker, type Job, type WorkerOptions } from 'bullmq';
import { config } from '../../config';
import { backgroundContext, runInContext } from '../monitoring/execution-context';
import { log } from '../monitoring/logger';
import { deadLetters, jobDuration, jobs } from '../monitoring/metrics';
import { withSpan } from '../monitoring/tracing';
import { createDeadLetterStore } from './dead-letter.queue';

export type JobProcessor<Data, Result> = (job: Job<Data, Result>) => Promise<Result>;

/** Queues this process works on, for the queue depth metric. */
const observed = new Set<string>();
export const observedQueues = (): string[] => [...observed];

const correlationIdOf = (job: Job): string => {
  const data = job.data as { correlationId?: unknown } | null;
  return typeof data?.correlationId === 'string' ? data.correlationId : `job-${job.id ?? job.name}`;
};

/**
 * A job that hangs would block its queue for good. It is not retried at once, because the first run
 * may still be busy: a recurring job runs again on its schedule, any other goes to dead letter.
 */
const withTimeout = async <Result>(queueName: string, work: Promise<Result>): Promise<Result> => {
  const { jobTimeoutMs } = config.worker;
  if (jobTimeoutMs === 0) return work;
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      jobs.inc({ queue: queueName, outcome: 'timed_out' });
      reject(new UnrecoverableError(`Job exceeded ${jobTimeoutMs} ms`));
    }, jobTimeoutMs);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
};

const isFinal = (job: Job, err: Error): boolean =>
  err instanceof UnrecoverableError ||
  err.name === 'UnrecoverableError' ||
  job.attemptsMade >= (job.opts.attempts ?? 1);

/**
 * Every BullMQ worker is created here, so all of them have the same correlation ids, metrics,
 * timeout, failure alert and dead-letter handling (Part 22 §11.2).
 */
export const createWorker = <Data = unknown, Result = unknown>(
  queueName: string,
  processor: JobProcessor<Data, Result>,
  options: WorkerOptions,
): Worker<Data, Result> => {
  observed.add(queueName);
  // A counter that first appears with its first failure shows no increase, so no alert would fire.
  jobs.inc({ queue: queueName, outcome: 'failed' }, 0);
  deadLetters.inc({ queue: queueName }, 0);
  const store = createDeadLetterStore({
    connection: options.connection,
    ...(options.prefix !== undefined && { prefix: options.prefix }),
  });

  const worker = new Worker<Data, Result>(
    queueName,
    (job) =>
      runInContext(backgroundContext(correlationIdOf(job as Job)), async () => {
        const stopTimer = jobDuration.startTimer({ queue: queueName });
        try {
          return await withSpan('job.process', { queue: queueName, jobType: job.name }, () =>
            withTimeout(queueName, processor(job)),
          );
        } finally {
          stopTimer();
        }
      }),
    options,
  );

  worker.on('completed', () => jobs.inc({ queue: queueName, outcome: 'completed' }));
  worker.on('failed', (job, err) => {
    jobs.inc({ queue: queueName, outcome: 'failed' });
    if (!job || !isFinal(job as Job, err)) return;
    const recurring = Boolean(job.repeatJobKey);
    log('error', 'job.failed', {
      alert: true,
      queue: queueName,
      jobId: job.id,
      jobType: job.name,
      attemptsMade: job.attemptsMade,
      correlationId: correlationIdOf(job as Job),
      recurring,
      error: err.message.slice(0, 300),
    });
    // The next run of a recurring job is its recovery, so only one-off jobs are kept.
    if (recurring) return;
    deadLetters.inc({ queue: queueName });
    store.add(queueName, job as Job, err).catch((storeErr: unknown) => {
      log('error', 'job.dead_letter_failed', {
        queue: queueName,
        jobId: job.id,
        error: storeErr instanceof Error ? storeErr.message : 'unknown',
      });
    });
  });
  worker.on('closed', () => void store.close().catch(() => undefined));
  return worker;
};
