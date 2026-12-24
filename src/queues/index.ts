import { startApprovalExpiryWorker } from './approval-expiry.worker';
import { startCancellationRefundMaintenanceWorker } from './cancellation-refund-maintenance.worker';
import { startDispatchMaintenanceWorker } from './dispatch-maintenance.worker';
import { startDriverEarningsMaintenanceWorker } from './driver-earnings-maintenance.worker';
import { startEligibilitySweepWorker } from './eligibility-sweep.worker';
import { startExpiryReminderWorkers } from './expiry-reminder.worker';
import { startLocationHistoryWorker } from './location-history.worker';
import { startLocationMaintenanceWorker } from './location-maintenance.worker';
import { startOperatorFinanceMaintenanceWorker } from './operator-finance-maintenance.worker';
import { startOutboxRelayWorker } from './outbox-relay.worker';
import { startPaymentMaintenanceWorker } from './payment-maintenance.worker';
import { startPricingMaintenanceWorker } from './pricing-maintenance.worker';
import { startReferralSweepWorker } from './referral-sweep.worker';
import { startRideMaintenanceWorker } from './ride-maintenance.worker';
import { startRideWorker } from './ride.worker';
import { startVehicleExpiryWorker } from './vehicle-expiry.worker';
import { startWalletMaintenanceWorker } from './wallet-maintenance.worker';

interface Closable {
  close: () => Promise<void>;
}

/** Every worker of the platform. The API runs them when ENABLE_WORKER=true, else `worker.ts`. */
const STARTERS: Array<() => Promise<Closable | null>> = [
  startRideWorker,
  startExpiryReminderWorkers,
  startReferralSweepWorker,
  startEligibilitySweepWorker,
  startRideMaintenanceWorker,
  startDispatchMaintenanceWorker,
  startOutboxRelayWorker,
  startApprovalExpiryWorker,
  startLocationMaintenanceWorker,
  startLocationHistoryWorker,
  startPricingMaintenanceWorker,
  startPaymentMaintenanceWorker,
  startWalletMaintenanceWorker,
  startDriverEarningsMaintenanceWorker,
  startOperatorFinanceMaintenanceWorker,
  startCancellationRefundMaintenanceWorker,
  startVehicleExpiryWorker,
];

export const startAllWorkers = async (): Promise<Closable> => {
  const running: Closable[] = [];
  for (const start of STARTERS) {
    const worker = await start();
    if (worker) running.push(worker);
  }
  return {
    /** Waits for the jobs in progress. */
    close: async (): Promise<void> => {
      const results = await Promise.allSettled(running.map((worker) => worker.close()));
      const failure = results.find((result) => result.status === 'rejected');
      if (failure) throw failure.reason;
    },
  };
};
