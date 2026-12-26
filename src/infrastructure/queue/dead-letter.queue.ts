import { Queue, type ConnectionOptions, type Job } from 'bullmq';
import { redactContacts } from '../../utils/redact';

export const DEAD_LETTER_QUEUE_NAME = 'dead-letter';

const RETENTION_MS = 30 * 86_400_000;
const CLEAN_BATCH = 1_000;

/** A reference to a job that used up its retries. The payload itself stays with the failed job. */
export interface DeadLetterEntry {
  originalJobId: string;
  queueName: string;
  jobType: string;
  payloadReference: Record<string, string>;
  failureReason: string;
  attemptsMade: number;
  failedAt: string;
  correlationId: string | null;
  recoveryStatus: 'PENDING' | 'REQUEUED';
}

/** Identifiers only: a payload can hold personal data such as a position. */
const referencesOf = (data: unknown): Record<string, string> =>
  Object.fromEntries(
    Object.entries((data ?? {}) as Record<string, unknown>).filter(
      (entry): entry is [string, string] =>
        /Id$/.test(entry[0]) && typeof entry[1] === 'string' && entry[1].length <= 64,
    ),
  );

export interface DeadLetterStore {
  add(queueName: string, job: Job, err: Error): Promise<void>;
  close(): Promise<void>;
}

/** Nothing consumes this queue: an entry waits for a person (`npm run jobs:dead-letter`). */
export const createDeadLetterStore = (options: {
  connection: ConnectionOptions;
  prefix?: string;
}): DeadLetterStore => {
  let queue: Queue<DeadLetterEntry> | null = null;
  return {
    async add(queueName, job, err): Promise<void> {
      queue ??= new Queue<DeadLetterEntry>(DEAD_LETTER_QUEUE_NAME, options);
      const references = referencesOf(job.data);
      const { correlationId = null, ...payloadReference } = references as Record<string, string> & {
        correlationId?: string;
      };
      const originalJobId = job.id ?? 'unknown';
      const data: DeadLetterEntry = {
        originalJobId,
        queueName,
        jobType: job.name,
        payloadReference,
        failureReason: redactContacts(err.message).slice(0, 300),
        attemptsMade: job.attemptsMade,
        failedAt: new Date().toISOString(),
        correlationId,
        recoveryStatus: 'PENDING',
      };
      const jobId = `${queueName}-${originalJobId}`.replace(/:/g, '-');
      const entry = await queue.add(job.name, data, { jobId });
      // An id that exists is not added again: a job that was run again and failed again has one.
      await entry.updateData(data);
      await queue.clean(RETENTION_MS, CLEAN_BATCH, 'wait');
    },
    async close(): Promise<void> {
      await queue?.close();
      queue = null;
    },
  };
};
