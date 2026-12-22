import prisma from '../../config/db';
import { config } from '../../config';
import { WALLET_ADVISORY_LOCK_MAINTENANCE } from './wallet.constant';
import { WalletPaymentService } from './wallet.payment.service';
import { WalletReconciliationService } from './wallet.reconciliation.service';
import { WalletReportService } from './wallet.report.service';
import { WalletReservationService } from './wallet.reservation.service';
import { WalletTopUpService } from './wallet.topup.service';

/**
 * Part 18 §23: the periodic wallet jobs. Safe on several workers and on repeat: each step
 * re-reads state under the wallet lock, and a transaction-scoped advisory lock keeps one worker
 * on the cycle at a time.
 */

export interface WalletMaintenanceResult {
  reservationsExpired: number;
  topUpsCompleted: number;
  topUpsFailed: number;
  splitPaymentsRecovered: number;
  reconciliationRan: number;
  reconciliationDiscrepancies: number;
}

/** Split payments whose external part settled while the wallet part is still held. */
const recoverSplitPayments = async (batchSize = 100): Promise<number> => {
  const held = await prisma.walletReservation.findMany({
    where: { sourceType: 'WALLET_PAYMENT', status: 'ACTIVE' },
    orderBy: { createdAt: 'asc' },
    take: batchSize,
    select: { sourceId: true },
  });
  let recovered = 0;
  for (const reservation of held) {
    const payment = await prisma.payment.findUnique({
      where: { rideId: reservation.sourceId },
      select: { status: true, paymentReference: true },
    });
    if (!payment) continue;
    if (payment.status === 'CAPTURED' || payment.status === 'SUCCEEDED') {
      if (await WalletPaymentService.onExternalCaptured(reservation.sourceId, payment.paymentReference)) recovered += 1;
    } else if (payment.status === 'CANCELLED' || payment.status === 'EXPIRED') {
      if (await WalletPaymentService.onExternalFailed(reservation.sourceId, `PAYMENT_${payment.status}`)) recovered += 1;
    }
  }
  return recovered;
};

const run = async (): Promise<WalletMaintenanceResult> => {
  const result: WalletMaintenanceResult = {
    reservationsExpired: 0,
    topUpsCompleted: 0,
    topUpsFailed: 0,
    splitPaymentsRecovered: 0,
    reconciliationRan: 0,
    reconciliationDiscrepancies: 0,
  };

  const gotLease = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ locked: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtext(${WALLET_ADVISORY_LOCK_MAINTENANCE})) AS "locked"`;
    if (!rows[0]?.locked) return false;
    result.reservationsExpired = await WalletReservationService.expireDue();
    const topUps = await WalletTopUpService.recoverStuck();
    result.topUpsCompleted = topUps.completed;
    result.topUpsFailed = topUps.failed;
    result.splitPaymentsRecovered = await recoverSplitPayments();
    return true;
  }, { timeout: 120_000, maxWait: 5_000 });
  if (!gotLease) return result;

  if (await WalletReconciliationService.isDue()) {
    const outcome = await WalletReconciliationService.run('SCHEDULED');
    if (!outcome.skipped) {
      result.reconciliationRan = 1;
      result.reconciliationDiscrepancies = outcome.discrepancies;
      if (config.isProduction || outcome.discrepancies > 0) {
        const to = new Date();
        const report = await WalletReportService.summary(new Date(to.getTime() - 24 * 3_600_000), to);
        console.info('[wallet] summary', JSON.stringify(report.customerWalletLiabilities), JSON.stringify(report.volume));
      }
    }
  }
  return result;
};

export const WalletMaintenanceService = { run, recoverSplitPayments };
export const runWalletMaintenance = run;
