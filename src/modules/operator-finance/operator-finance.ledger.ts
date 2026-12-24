import type {
  OperatorPayableTransactionType,
  OperatorRevenue,
  OperatorSettlement,
  OperatorSettlementAdjustment,
  Prisma,
} from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { config } from '../../config';
import { LEDGER_ACCOUNT_CODES } from '../wallet/wallet.constant';
import { LedgerService } from '../wallet/ledger.service';
import { LEDGER_SOURCE } from './operator-finance.constant';

/**
 * Postings to OPERATOR_PAYABLE in the single Part 18 ledger (ADR-013). Each writes, in the caller's
 * transaction, one journal and one `OperatorPayableTransaction` that says which Operator it belongs
 * to. Platform commission is not posted: its recognition is an open accounting decision (§23).
 */

export const isPayableRecognised = (): boolean =>
  config.operatorFinance.payableRecognition === 'ON_CONFIRMATION';

interface PayablePosting {
  operatorId: string;
  operatorRevenueId: string | null;
  transactionType: OperatorPayableTransactionType;
  /** Positive when the platform owes the Operator more. */
  amount: Prisma.Decimal;
  currency: string;
  counterAccount: string;
  sourceType: string;
  sourceId: string;
  description: string;
}

const post = async (tx: TransactionClient, posting: PayablePosting): Promise<string | null> => {
  if (posting.amount.isZero()) return null;
  const amount = posting.amount.abs();
  const credit = posting.amount.isPositive();
  const payable = LEDGER_ACCOUNT_CODES.OPERATOR_PAYABLE;
  const idempotencyKey = `${posting.sourceType.toLowerCase().replaceAll('_', '-')}:${posting.sourceId}`;
  const journal = await LedgerService.postJournal(tx, {
    sourceType: posting.sourceType,
    sourceId: posting.sourceId,
    description: posting.description,
    currency: posting.currency,
    idempotencyKey,
    lines: [
      { accountCode: credit ? posting.counterAccount : payable, debit: amount },
      { accountCode: credit ? payable : posting.counterAccount, credit: amount },
    ],
  });
  if (journal.applied) {
    await tx.operatorPayableTransaction.create({
      data: {
        operatorId: posting.operatorId,
        operatorRevenueId: posting.operatorRevenueId,
        transactionType: posting.transactionType,
        direction: credit ? 'CREDIT' : 'DEBIT',
        amount,
        currency: posting.currency,
        referenceType: posting.sourceType,
        referenceId: posting.sourceId,
        description: posting.description,
        idempotencyKey,
        ledgerTransactionId: journal.ledgerTransactionId,
      },
    });
  }
  return journal.ledgerTransactionId;
};

const adjustmentKind = (
  adjustment: OperatorSettlementAdjustment,
): { transactionType: OperatorPayableTransactionType; counterAccount: string } => {
  switch (adjustment.adjustmentType) {
    case 'REFUND':
      return {
        transactionType: 'REFUND_ADJUSTMENT',
        counterAccount: LEDGER_ACCOUNT_CODES.REFUND_CLEARING,
      };
    case 'CHARGEBACK':
      return {
        transactionType: 'CHARGEBACK_ADJUSTMENT',
        counterAccount: LEDGER_ACCOUNT_CODES.REFUND_CLEARING,
      };
    case 'SETTLEMENT_REVERSAL':
      return {
        transactionType: 'SETTLEMENT_REVERSAL',
        counterAccount: LEDGER_ACCOUNT_CODES.OPERATOR_SETTLEMENT_CLEARING,
      };
    default:
      return {
        transactionType: 'ADJUSTMENT',
        counterAccount: LEDGER_ACCOUNT_CODES.FINANCIAL_ADJUSTMENT,
      };
  }
};

const postAdjustment = async (
  tx: TransactionClient,
  adjustment: OperatorSettlementAdjustment,
): Promise<OperatorSettlementAdjustment> => {
  if (adjustment.ledgerPostedAt) return adjustment;
  const ledgerTransactionId = await post(tx, {
    operatorId: adjustment.operatorId,
    operatorRevenueId: adjustment.operatorRevenueId,
    amount: adjustment.amount,
    currency: adjustment.currency,
    sourceType: LEDGER_SOURCE.ADJUSTMENT,
    sourceId: adjustment.id,
    description: `Operator adjustment ${adjustment.adjustmentReference}`,
    ...adjustmentKind(adjustment),
  });
  return tx.operatorSettlementAdjustment.update({
    where: { id: adjustment.id },
    data: { ledgerPostedAt: new Date(), ledgerTransactionId },
  });
};

/** Posts a confirmed revenue and every adjustment that was waiting for it. Returns what to store. */
const postRevenue = async (
  tx: TransactionClient,
  revenue: OperatorRevenue,
): Promise<{ ledgerPostedAt: Date; ledgerTransactionId: string | null }> => {
  const ledgerTransactionId = await post(tx, {
    operatorId: revenue.operatorId,
    operatorRevenueId: revenue.id,
    transactionType: 'REVENUE',
    amount: revenue.operatorRevenue,
    currency: revenue.currency,
    counterAccount: LEDGER_ACCOUNT_CODES.RIDE_PAYMENT_CLEARING,
    sourceType: LEDGER_SOURCE.REVENUE,
    sourceId: revenue.id,
    description: `Operator revenue ${revenue.revenueReference}`,
  });
  const waiting = await tx.operatorSettlementAdjustment.findMany({
    where: { operatorRevenueId: revenue.id, status: 'APPLIED', ledgerPostedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  for (const adjustment of waiting) await postAdjustment(tx, adjustment);
  return { ledgerPostedAt: new Date(), ledgerTransactionId };
};

const postSettlement = (
  tx: TransactionClient,
  settlement: OperatorSettlement,
): Promise<string | null> =>
  post(tx, {
    operatorId: settlement.operatorId,
    operatorRevenueId: null,
    transactionType: 'SETTLEMENT',
    amount: settlement.settlementAmount.negated(),
    currency: settlement.currency,
    counterAccount: LEDGER_ACCOUNT_CODES.OPERATOR_SETTLEMENT_CLEARING,
    sourceType: LEDGER_SOURCE.SETTLEMENT,
    sourceId: settlement.id,
    description: `Operator settlement ${settlement.settlementReference}`,
  });

export const OperatorLedger = { postRevenue, postAdjustment, postSettlement };
