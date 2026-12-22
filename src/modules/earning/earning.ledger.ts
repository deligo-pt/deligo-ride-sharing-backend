import type { DriverEarning, DriverEarningAdjustment } from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { LEDGER_ACCOUNT_CODES } from '../wallet/wallet.constant';
import { LedgerService } from '../wallet/ledger.service';
import { LEDGER_SOURCE } from './earning.constant';

/**
 * Posting instructions to the single Part 18 ledger (ADR-013). Only a payable the platform itself
 * owes is posted: under any other responsibility the liability belongs elsewhere. Commission is not
 * posted, because revenue recognition is not Part 19's decision (§22).
 */

const isPosted = (earning: Pick<DriverEarning, 'payoutResponsibility'>): boolean =>
  earning.payoutResponsibility === 'PLATFORM';

/** Returns the journal id, or null when there is nothing to post. */
const postEarning = async (
  tx: TransactionClient,
  earning: DriverEarning,
): Promise<string | null> => {
  if (!isPosted(earning) || earning.netEarningAmount.isZero()) return null;
  const journal = await LedgerService.postJournal(tx, {
    sourceType: LEDGER_SOURCE.EARNING,
    sourceId: earning.id,
    description: `Driver earning ${earning.earningReference}`,
    currency: earning.currency,
    idempotencyKey: `driver-earning:${earning.id}`,
    lines: [
      { accountCode: LEDGER_ACCOUNT_CODES.RIDE_PAYMENT_CLEARING, debit: earning.netEarningAmount },
      { accountCode: LEDGER_ACCOUNT_CODES.DRIVER_PAYABLE, credit: earning.netEarningAmount },
    ],
  });
  return journal.ledgerTransactionId;
};

const postAdjustment = async (
  tx: TransactionClient,
  earning: DriverEarning,
  adjustment: DriverEarningAdjustment,
): Promise<string | null> => {
  if (!isPosted(earning)) return null;
  const amount = adjustment.amount.abs();
  const counter =
    adjustment.sourceType === 'REFUND'
      ? LEDGER_ACCOUNT_CODES.REFUND_CLEARING
      : LEDGER_ACCOUNT_CODES.FINANCIAL_ADJUSTMENT;
  const [debitAccount, creditAccount] = adjustment.amount.isPositive()
    ? [counter, LEDGER_ACCOUNT_CODES.DRIVER_PAYABLE]
    : [LEDGER_ACCOUNT_CODES.DRIVER_PAYABLE, counter];
  const journal = await LedgerService.postJournal(tx, {
    sourceType: LEDGER_SOURCE.ADJUSTMENT,
    sourceId: adjustment.id,
    description: `Driver earning adjustment ${adjustment.adjustmentReference}`,
    currency: adjustment.currency,
    idempotencyKey: `driver-earning-adjustment:${adjustment.id}`,
    lines: [
      { accountCode: debitAccount, debit: amount },
      { accountCode: creditAccount, credit: amount },
    ],
  });
  return journal.ledgerTransactionId;
};

export const EarningLedger = { postEarning, postAdjustment };
