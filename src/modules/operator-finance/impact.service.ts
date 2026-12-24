import { Prisma, type OperatorChargebackStage, type OperatorRevenue } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { ZERO, minDecimal, multiply, roundMoney, toDecimal, toFixedMoney } from '../../utils/money';
import { SYSTEM_ACTOR } from '../earning/earning.state';
import { OperatorAdjustmentService, type AppliedAdjustment } from './adjustment.service';
import { OperatorHoldService } from './hold.service';
import { CHARGEBACK_STAGE_ORDER, HOLD_REFERENCE } from './operator-finance.constant';
import { OperatorFinanceErrors } from './operator-finance.errors';
import { announce, notifyFinanceAdmins } from './operator-finance.notification';
import { lockRevenue, payableOf } from './operator-finance.state';

/**
 * The effect of refunds and disputes on Operator revenue (§18). Nothing is deducted unless the
 * business enabled it; until then the revenue is held and a person decides.
 */

/** What to tell people once the transaction has committed. */
export type AfterCommit = () => void;

const reviewNotice = (revenue: OperatorRevenue, subject: string): void =>
  notifyFinanceAdmins(
    'admin:operator-finance:view',
    `${subject} needs review`,
    `Operator revenue ${revenue.revenueReference} is on hold until it is decided.`,
    { revenueId: revenue.id, operatorId: revenue.operatorId },
  );

const holdFor = async (
  tx: TransactionClient,
  revenue: OperatorRevenue,
  source: { referenceType: string; referenceId: string; reason: string; subject: string },
  after: AfterCommit[],
): Promise<void> => {
  const { subject, ...reference } = source;
  const placed = await OperatorHoldService.placeSystemHold(tx, revenue, {
    ...reference,
    holdType: 'DISPUTE',
  });
  if (!placed) return;
  after.push(() => {
    placed.cancelled.forEach(announce);
    OperatorHoldService.notify(placed.hold);
    reviewNotice(revenue, subject);
  });
};

const releaseHolds = async (
  tx: TransactionClient,
  revenueId: string,
  reference: { referenceType: string; referenceId: string | { in: string[] } },
  reason: string,
): Promise<void> => {
  const holds = await tx.operatorFinancialHold.findMany({
    where: { operatorRevenueId: revenueId, status: 'ACTIVE', createdBy: null, ...reference },
  });
  for (const hold of holds) await OperatorHoldService.release(tx, hold, SYSTEM_ACTOR, reason);
};

const pushApplied = (after: AfterCommit[], applied: AppliedAdjustment | null): void => {
  if (!applied) return;
  after.push(() => {
    applied.cancelled.forEach(announce);
    OperatorAdjustmentService.notify(applied);
  });
};

// -------------------------------------------------------------------------------- refunds (§18.1)

/**
 * Brings a revenue in line with the refunds Part 17 completed, in proportion to the final fare. It
 * works towards a target, so repeats and late events change nothing. A refund whose hold a person
 * released was decided and is left out. Expects the Operator's lock.
 */
const syncRefunds = async (
  tx: TransactionClient,
  revenue: OperatorRevenue,
  after: AfterCommit[],
): Promise<OperatorRevenue> => {
  const refunds = await tx.paymentRefund.findMany({
    where: { paymentId: revenue.paymentId, status: 'SUCCEEDED' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (refunds.length === 0 || revenue.revenueStatus === 'REVERSED') return revenue;
  const supported = refunds.every((refund) => refund.currency === revenue.currency);

  if (!config.operatorFinance.refundAdjustmentEnabled || !supported) {
    for (const refund of refunds) {
      await holdFor(
        tx,
        revenue,
        {
          referenceType: HOLD_REFERENCE.REFUND,
          referenceId: refund.id,
          reason: 'REFUND_REVIEW_REQUIRED',
          subject: 'A refund',
        },
        after,
      );
    }
    return tx.operatorRevenue.findUniqueOrThrow({ where: { id: revenue.id } });
  }

  const decided = new Set(
    (
      await tx.operatorFinancialHold.findMany({
        where: {
          operatorRevenueId: revenue.id,
          referenceType: HOLD_REFERENCE.REFUND,
          status: 'RELEASED',
          releasedBy: { not: null },
        },
        select: { referenceId: true },
      })
    ).map((hold) => hold.referenceId),
  );
  const counted = refunds.filter((refund) => !decided.has(refund.id));
  const fare = toDecimal(
    (revenue.fareSnapshot as { finalPayableAmount: string }).finalPayableAmount,
  );
  if (counted.length === 0 || !fare.isPositive() || fare.isZero()) return revenue;

  const refunded = minDecimal(
    counted.reduce((sum, refund) => sum.plus(refund.amount), ZERO),
    fare,
  );
  const { _sum } = await tx.operatorSettlementAdjustment.aggregate({
    where: { operatorRevenueId: revenue.id, adjustmentType: 'REFUND', status: 'APPLIED' },
    _sum: { amount: true },
  });
  const target = refunded.equals(fare)
    ? payableOf(revenue).negated()
    : roundMoney(multiply(revenue.operatorRevenue, refunded).div(fare))
        .negated()
        .minus(_sum.amount ?? ZERO);
  const amount = target.lessThan(payableOf(revenue).negated())
    ? payableOf(revenue).negated()
    : target;
  if (amount.isNegative() && !amount.isZero()) {
    const latest = counted[counted.length - 1];
    pushApplied(
      after,
      await OperatorAdjustmentService.applyInstruction(tx, revenue, {
        adjustmentType: 'REFUND',
        amount,
        reason: refunded.equals(fare) ? 'CUSTOMER_REFUND_FULL' : 'CUSTOMER_REFUND_PARTIAL',
        reference: latest.id,
        // The refunded sum tells apart refunds that complete in another order than they were created.
        idempotencyKey: `operator-refund:${revenue.id}:${latest.id}:${toFixedMoney(refunded)}`,
      }),
    );
  }
  await releaseHolds(
    tx,
    revenue.id,
    {
      referenceType: HOLD_REFERENCE.REFUND,
      referenceId: { in: counted.map((refund) => refund.id) },
    },
    'REFUND_ADJUSTMENT_APPLIED',
  );
  return tx.operatorRevenue.findUniqueOrThrow({ where: { id: revenue.id } });
};

// ---------------------------------------------------------------------------- chargebacks (§18.2)

export interface ChargebackInstruction {
  /** The provider's or Part 21's own reference of the dispute. */
  disputeReference: string;
  paymentId: string;
  stage: OperatorChargebackStage;
  /** The part the Operator bears. Only for FINAL_ALLOCATION. */
  allocatedAmount?: Prisma.Decimal;
}

const HOLDING_STAGES: OperatorChargebackStage[] = ['OPENED', 'UNDER_REVIEW', 'LOST'];

const applyFinalAllocation = async (
  tx: TransactionClient,
  revenue: OperatorRevenue,
  disputeReference: string,
  allocated: Prisma.Decimal,
  after: AfterCommit[],
): Promise<void> => {
  const idempotencyKey = `operator-chargeback:${disputeReference}`;
  const earlier = await tx.operatorSettlementAdjustment.findUnique({ where: { idempotencyKey } });
  if (earlier && !earlier.amount.negated().equals(allocated)) {
    throw OperatorFinanceErrors.chargebackInvalid(
      'This dispute was already allocated differently.',
    );
  }
  if (!earlier && allocated.greaterThan(payableOf(revenue))) {
    throw OperatorFinanceErrors.chargebackInvalid('The allocation is larger than the revenue.');
  }
  if (!earlier && allocated.isPositive() && !allocated.isZero()) {
    if (!config.operatorFinance.chargebackAdjustmentEnabled) return;
    pushApplied(
      after,
      await OperatorAdjustmentService.applyInstruction(tx, revenue, {
        adjustmentType: 'CHARGEBACK',
        amount: allocated.negated(),
        reason: 'CHARGEBACK_FINAL_ALLOCATION',
        reference: disputeReference,
        idempotencyKey,
      }),
    );
  }
  await releaseHolds(
    tx,
    revenue.id,
    { referenceType: HOLD_REFERENCE.DISPUTE, referenceId: disputeReference },
    'CHARGEBACK_ALLOCATED',
  );
};

/** Expects the Operator's lock. */
const applyChargebackInTx = async (
  tx: TransactionClient,
  revenue: OperatorRevenue,
  instruction: ChargebackInstruction,
  after: AfterCommit[],
): Promise<boolean> => {
  const { disputeReference, stage, allocatedAmount } = instruction;
  if ((stage === 'FINAL_ALLOCATION') !== (allocatedAmount !== undefined)) {
    throw OperatorFinanceErrors.chargebackInvalid(
      'Exactly the final allocation carries an allocated amount.',
    );
  }
  if (allocatedAmount?.isNegative()) {
    throw OperatorFinanceErrors.chargebackInvalid('The allocated amount cannot be negative.');
  }
  const known = await tx.operatorChargebackCase.findUnique({ where: { disputeReference } });
  if (known && known.operatorRevenueId !== revenue.id) {
    throw OperatorFinanceErrors.chargebackInvalid('This dispute belongs to another payment.');
  }
  // A late, earlier stage is ignored; the same stage again only finishes what was left undone.
  if (known && CHARGEBACK_STAGE_ORDER[stage] < CHARGEBACK_STAGE_ORDER[known.stage]) return false;
  await tx.operatorChargebackCase.upsert({
    where: { disputeReference },
    create: {
      disputeReference,
      operatorId: revenue.operatorId,
      operatorRevenueId: revenue.id,
      paymentId: revenue.paymentId,
      stage,
      allocatedAmount,
      currency: revenue.currency,
    },
    update: { stage, ...(allocatedAmount && { allocatedAmount }) },
  });

  if (HOLDING_STAGES.includes(stage) || stage === 'FINAL_ALLOCATION') {
    await holdFor(
      tx,
      revenue,
      {
        referenceType: HOLD_REFERENCE.DISPUTE,
        referenceId: disputeReference,
        reason: 'CHARGEBACK_REVIEW_REQUIRED',
        subject: 'A payment dispute',
      },
      after,
    );
  }
  const current = await tx.operatorRevenue.findUniqueOrThrow({ where: { id: revenue.id } });
  if (allocatedAmount) {
    await applyFinalAllocation(tx, current, disputeReference, allocatedAmount, after);
  }
  if (stage === 'WON' || stage === 'REVERSED') {
    const deducted = await tx.operatorSettlementAdjustment.findUnique({
      where: { idempotencyKey: `operator-chargeback:${disputeReference}` },
    });
    if (stage === 'REVERSED' && deducted) {
      pushApplied(
        after,
        await OperatorAdjustmentService.applyInstruction(tx, current, {
          adjustmentType: 'CHARGEBACK',
          amount: deducted.amount.negated(),
          reason: 'CHARGEBACK_REVERSED',
          reference: disputeReference,
          idempotencyKey: `operator-chargeback-reversal:${disputeReference}`,
        }),
      );
    }
    await releaseHolds(
      tx,
      revenue.id,
      { referenceType: HOLD_REFERENCE.DISPUTE, referenceId: disputeReference },
      `CHARGEBACK_${stage}`,
    );
  }
  return true;
};

/** Part 17 reports only that a payment is disputed, without a reference of its own. */
const paymentDispute = (paymentId: string): string => `payment:${paymentId}`;

const openPaymentDispute = async (
  tx: TransactionClient,
  revenue: OperatorRevenue,
  after: AfterCommit[],
): Promise<void> => {
  const payment = await tx.payment.findUniqueOrThrow({
    where: { id: revenue.paymentId },
    select: { status: true },
  });
  if (payment.status !== 'DISPUTED') return;
  const { paymentId } = revenue;
  const disputeReference = paymentDispute(paymentId);
  await applyChargebackInTx(tx, revenue, { disputeReference, paymentId, stage: 'OPENED' }, after);
};

/** Refunds and disputes of one revenue, re-read from Part 17. Safe to repeat. */
const sync = async (
  tx: TransactionClient,
  revenue: OperatorRevenue,
  after: AfterCommit[],
): Promise<OperatorRevenue> => {
  const refunded = await syncRefunds(tx, revenue, after);
  await openPaymentDispute(tx, refunded, after);
  return tx.operatorRevenue.findUniqueOrThrow({ where: { id: revenue.id } });
};

const syncPayment = async (paymentId: string): Promise<boolean> => {
  const seen = await prisma.operatorRevenue.findFirst({
    where: { paymentId },
    select: { id: true },
  });
  if (!seen) return false;
  const after: AfterCommit[] = [];
  const changed = await prisma.$transaction(async (tx) => {
    after.length = 0;
    const revenue = await lockRevenue(tx, seen.id);
    return (await sync(tx, revenue, after)).version !== revenue.version;
  });
  after.forEach((notify) => notify());
  return changed || after.length > 0;
};

/** The authorised instruction of a later stage (Part 21, or an operator of the platform's tools). */
const applyChargeback = async (instruction: ChargebackInstruction): Promise<boolean> => {
  const seen = await prisma.operatorRevenue.findFirst({
    where: { paymentId: instruction.paymentId },
    select: { id: true },
  });
  if (!seen) throw OperatorFinanceErrors.revenueNotFound();
  const after: AfterCommit[] = [];
  const applied = await prisma.$transaction(async (tx) => {
    after.length = 0;
    return applyChargebackInTx(tx, await lockRevenue(tx, seen.id), instruction, after);
  });
  after.forEach((notify) => notify());
  return applied;
};

/** Refunds and disputes whose event was lost: they have neither a hold nor an adjustment yet. */
const pendingPayments = async (limit: number): Promise<string[]> =>
  (
    await prisma.$queryRaw<Array<{ paymentId: string }>>(Prisma.sql`
      SELECT DISTINCT o."paymentId"
        FROM "operator_revenues" o
        JOIN "payments" p ON p."id" = o."paymentId"
        LEFT JOIN "payment_refunds" f ON f."paymentId" = p."id" AND f."status" = 'SUCCEEDED'
       WHERE o."revenueStatus" <> 'REVERSED'
         AND ((f."id" IS NOT NULL AND o."operatorRevenue" + o."adjustments" > 0
               AND NOT EXISTS (SELECT 1 FROM "operator_financial_holds" h
                                WHERE h."operatorRevenueId" = o."id" AND h."referenceId" = f."id")
               AND NOT EXISTS (SELECT 1 FROM "operator_settlement_adjustments" a
                                WHERE a."operatorRevenueId" = o."id" AND a."adjustmentType" = 'REFUND'
                                  AND a."status" = 'APPLIED' AND a."createdAt" >= f."updatedAt"))
           OR (p."status" = 'DISPUTED'
               AND NOT EXISTS (SELECT 1 FROM "operator_chargeback_cases" c WHERE c."paymentId" = p."id")))
       LIMIT ${limit}`)
  ).map((row) => row.paymentId);

export const OperatorImpactService = { sync, syncPayment, applyChargeback, pendingPayments };
