import { Worker } from 'bullmq';
import { VehicleExpiryService } from '../modules/vehicle/vehicle.expiry.service';
import { VEHICLE_EXPIRY_QUEUE_NAME } from './vehicle-expiry.queue';
import { bullmqConnection } from './ride.queue';

export const vehicleExpiryWorker = new Worker(
  VEHICLE_EXPIRY_QUEUE_NAME,
  async () => {
    const result = await VehicleExpiryService.sweep();
    console.info(
      `[VehicleExpiryWorker] Sweep complete: scanned ${result.scanned}, expired ${result.expiredVehicles}.`,
    );
  },
  {
    connection: bullmqConnection,
    concurrency: 1,
  },
);

vehicleExpiryWorker.on('completed', () => {
  console.info('[VehicleExpiryWorker] Sweep job completed.');
});

vehicleExpiryWorker.on('failed', (job, err) => {
  console.error(`[VehicleExpiryWorker] Job ${job?.id ?? 'unknown'} failed:`, err.message);
});

vehicleExpiryWorker.on('error', (err) => {
  console.error('[VehicleExpiryWorker] Worker error:', err.message);
});

console.info('[VehicleExpiryWorker] Worker started on queue:', VEHICLE_EXPIRY_QUEUE_NAME);
