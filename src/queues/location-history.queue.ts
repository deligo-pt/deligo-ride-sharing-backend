import { Queue } from 'bullmq';
import { currentContext } from '../infrastructure/monitoring/execution-context';
import { bullmqConnection } from './ride.queue';

export interface LocationHistoryRetryJob {
  driverId: string;
  rideId: string | null;
  latitude: number;
  longitude: number;
  accuracy: number;
  altitude: number | null;
  heading: number | null;
  speed: number | null;
  recordedAt: string;
  receivedAt: string;
  sequence: number | null;
  source: string;
  deviceId: string | null;
  sessionId: string | null;
  correlationId?: string;
}

export const LOCATION_HISTORY_QUEUE_NAME = 'location-history';

let locationHistoryQueue: Queue<LocationHistoryRetryJob> | null = null;

export function enqueueLocationHistoryRetry(job: LocationHistoryRetryJob): Promise<void> {
  if (!locationHistoryQueue) {
    locationHistoryQueue = new Queue<LocationHistoryRetryJob>(LOCATION_HISTORY_QUEUE_NAME, {
      connection: bullmqConnection,
      defaultJobOptions: {
        removeOnComplete: { age: 3_600, count: 120 },
        removeOnFail: { age: 7 * 86_400, count: 200 },
        attempts: 5,
        backoff: { type: 'exponential', delay: 5_000 },
      },
    });
  }
  const correlationId = currentContext()?.correlationId;
  return locationHistoryQueue
    .add('retry-history-write', { ...job, correlationId })
    .then(() => undefined);
}
