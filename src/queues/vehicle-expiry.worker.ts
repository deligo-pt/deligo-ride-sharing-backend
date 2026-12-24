import { createWorker } from '../infrastructure/queue/worker.factory';
import { VehicleExpiryService } from '../modules/vehicle/vehicle.expiry.service';
import { bullmqConnection } from './ride.queue';
import { VEHICLE_EXPIRY_QUEUE_NAME, scheduleVehicleExpirySweep } from './vehicle-expiry.queue';

export const startVehicleExpiryWorker = async (): Promise<{ close: () => Promise<void> }> => {
  const worker = createWorker(
    VEHICLE_EXPIRY_QUEUE_NAME,
    async () => {
      const result = await VehicleExpiryService.sweep();
      console.info(
        `[VehicleExpiryWorker] Sweep complete: scanned ${result.scanned}, expired ${result.expiredVehicles}.`,
      );
    },
    { connection: bullmqConnection, concurrency: 1 },
  );
  worker.on('error', (err) => {
    console.error('[VehicleExpiryWorker] Worker error:', err.message);
  });
  await scheduleVehicleExpirySweep();
  console.info('🗓️ Vehicle expiry sweep scheduled');
  return { close: () => worker.close() };
};
