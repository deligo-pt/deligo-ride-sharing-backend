import { Queue } from 'bullmq';
import { bullmqConnection } from './ride.queue';

export const VEHICLE_EXPIRY_QUEUE_NAME = 'vehicle-expiry';
export const VEHICLE_EXPIRY_JOB = 'vehicle-expiry-sweep';
/** Daily at 02:00 Lisbon time. On-read synchronisation covers between sweeps. */
export const VEHICLE_EXPIRY_CRON = '0 2 * * *';
export const VEHICLE_EXPIRY_TIMEZONE = 'Europe/Lisbon';

export const vehicleExpiryQueue = new Queue(VEHICLE_EXPIRY_QUEUE_NAME, {
  connection: bullmqConnection,
  defaultJobOptions: {
    removeOnComplete: { age: 7 * 86_400, count: 30 },
    removeOnFail: { age: 30 * 86_400, count: 100 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 5_000 },
  },
});

/**
 * Registers the repeatable sweep. BullMQ deduplicates the same job name and repeat pattern, so
 * calling this from both server and worker startup does not create two schedules.
 */
export async function scheduleVehicleExpirySweep(): Promise<void> {
  await vehicleExpiryQueue.add(
    VEHICLE_EXPIRY_JOB,
    {},
    {
      repeat: {
        pattern: VEHICLE_EXPIRY_CRON,
        tz: VEHICLE_EXPIRY_TIMEZONE,
      },
    },
  );
}
