import { createWorker } from '../infrastructure/queue/worker.factory';
import { runRideMaintenance } from '../modules/ride/ride.maintenance.service';
import { RIDE_MAINTENANCE_QUEUE_NAME, scheduleRideMaintenance } from './ride-maintenance.queue';
import { bullmqConnection } from './ride.queue';

export const startRideMaintenanceWorker = async (): Promise<{ close: () => Promise<void> }> => {
  const worker = createWorker(
    RIDE_MAINTENANCE_QUEUE_NAME,
    async () => {
      const result = await runRideMaintenance();
      if (
        result.expired > 0 ||
        result.noDriverFound > 0 ||
        result.outboxRideIdsRetried > 0 ||
        result.outboxRequeued > 0 ||
        result.emergenciesRestored > 0 ||
        result.ineligibleReleased > 0 ||
        result.scheduledRidesRestored > 0
      ) {
        console.info(
          `[RideMaintenance] expired ${result.expired}, no-driver ${result.noDriverFound}, ` +
            `skipped ${result.skipped}, outbox rides retried ${result.outboxRideIdsRetried}, ` +
            `outbox requeued ${result.outboxRequeued}, emergencies restored ` +
            `${result.emergenciesRestored}, ineligible released ${result.ineligibleReleased}, ` +
            `scheduled rides restored ${result.scheduledRidesRestored}.`,
        );
      }
    },
    { connection: bullmqConnection, concurrency: 1 },
  );

  worker.on('failed', (job, err) => {
    console.error(`[RideMaintenance] job ${job?.id ?? 'unknown'} failed:`, err.message);
  });
  worker.on('error', (err) => {
    console.error('[RideMaintenance] worker error:', err.message);
  });

  await scheduleRideMaintenance();
  console.info('Ride maintenance sweep scheduled (every minute)');
  return { close: () => worker.close() };
};
