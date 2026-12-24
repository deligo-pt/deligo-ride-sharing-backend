import { createWorker } from '../infrastructure/queue/worker.factory';
import { runWalletMaintenance } from '../modules/wallet/wallet.maintenance.service';
import {
  WALLET_MAINTENANCE_QUEUE_NAME,
  scheduleWalletMaintenance,
} from './wallet-maintenance.queue';
import { bullmqConnection } from './ride.queue';

const message = (err: unknown): string =>
  err instanceof Error ? err.message.slice(0, 200) : 'unknown';

export const startWalletMaintenanceWorker = async (): Promise<{ close: () => Promise<void> }> => {
  const worker = createWorker(
    WALLET_MAINTENANCE_QUEUE_NAME,
    async () => {
      try {
        const result = await runWalletMaintenance();
        if (Object.values(result).some((value) => value > 0)) {
          console.info('[wallet] maintenance cycle', JSON.stringify(result));
        }
      } catch (err) {
        console.error('[wallet] maintenance cycle failed', message(err));
        throw err;
      }
    },
    { connection: bullmqConnection, concurrency: 1 },
  );
  worker.on('failed', (job, err) => {
    console.warn('[wallet] maintenance job failed', job?.id ?? 'unknown', message(err));
  });
  worker.on('error', (err) => {
    console.warn('[wallet] maintenance worker error', message(err));
  });
  await scheduleWalletMaintenance();
  console.info('Wallet maintenance worker scheduled');
  return { close: () => worker.close() };
};
