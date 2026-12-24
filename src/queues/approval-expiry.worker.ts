import { createWorker } from '../infrastructure/queue/worker.factory';
import '../modules/approvals/approval.executors';
import { MakerCheckerService } from '../modules/approvals/maker-checker.service';
import { APPROVAL_EXPIRY_QUEUE_NAME, scheduleApprovalExpiry } from './approval-expiry.queue';
import { bullmqConnection } from './ride.queue';

export const startApprovalExpiryWorker = async (): Promise<{ close: () => Promise<void> }> => {
  const worker = createWorker(
    APPROVAL_EXPIRY_QUEUE_NAME,
    async () => ({ expired: await MakerCheckerService.expireDue() }),
    { connection: bullmqConnection, concurrency: 1 },
  );

  worker.on('failed', (job, err) => {
    console.error(`[ApprovalExpiry] job ${job?.id ?? 'unknown'} failed:`, err.message);
  });
  worker.on('error', (err) => {
    console.error('[ApprovalExpiry] worker error:', err.message);
  });

  await scheduleApprovalExpiry();
  console.info('Approval expiry worker scheduled');
  return { close: () => worker.close() };
};
