import type {
  OperatorAdjustmentType,
  OperatorRevenue,
  OperatorSettlement,
  OperatorSettlementAdjustment,
  Prisma,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { toFixedMoney } from '../../utils/money';
import { SYSTEM_ACTOR, financeReference, type FinanceActor } from '../earning/earning.state';
import { OperatorAgreementService } from './agreement.service';
import {
  OPERATOR_FINANCE_EVENTS,
  REFERENCE_PREFIX,
  SETTLEABLE_STATUSES,
  SUBJECT,
} from './operator-finance.constant';
import { OperatorFinanceErrors, RevenueCalculationError } from './operator-finance.errors';
import { OperatorLedger, isPayableRecognised } from './operator-finance.ledger';
import { notifyFinanceAdmins, notifyOperatorFinance } from './operator-finance.notification';
import {
  applyActiveHold,
  changeRevenue,
  lockOperatorPayable,
  outstandingOf,
  payableOf,
  publishRevenueEvent,
  recordHistory,
} from './operator-finance.state';
import { cancelUnsentSettlements } from './settlement.funds';

/**
 * Applies authorised adjustments (§8.2, §18). The original calculation is never touched. On revenue
 * that was already settled a deduction leaves a debt, which the next settlement recovers.
 */

export interface AppliedAdjustment {
  adjustment: OperatorSettlementAdjustment;
  revenue: OperatorRevenue | null;
  cancelled: OperatorSettlement[];
}

const statusAfter = (
  revenue: OperatorRevenue,
  amount: Prisma.Decimal,
): Prisma.OperatorRevenueUncheckedUpdateInput & {
  revenueStatus: OperatorRevenue['revenueStatus'];
} => {
  const { revenueStatus: status, heldFromStatus } = revenue;
  const settleable = (value: OperatorRevenue['revenueStatus'] | null): boolean =>
    value !== null && (SETTLEABLE_STATUSES.includes(value) || value === 'SETTLED');
  if (amount.isNegative() && payableOf(revenue).plus(amount).isZero()) {
    return { revenueStatus: 'REVERSED', heldFromStatus: null };
  }
  if (status === 'REVERSED') {
    if (revenue.availableAt) return { revenueStatus: 'ADJUSTED' };
    return { revenueStatus: revenue.confirmedAt ? 'CONFIRMED' : 'PENDING' };
  }
  if (settleable(status)) return { revenueStatus: 'ADJUSTED' };
  if (status === 'ON_HOLD' && settleable(heldFromStatus)) {
    return { revenueStatus: status, heldFromStatus: 'ADJUSTED' };
  }
  return { revenueStatus: status };
};

const applyToRevenue = async (
  tx: TransactionClient,
  seen: OperatorRevenue,
  adjustment: OperatorSettlementAdjustment,
  actor: FinanceActor,
): Promise<{ revenue: OperatorRevenue; cancelled: OperatorSettlement[] }> => {
  const { amount } = adjustment;
  let revenue = seen;
  // Only a chargeback that is itself reversed brings a reversed revenue back.
  const reinstated =
    revenue.revenueStatus === 'REVERSED' &&
    adjustment.adjustmentType === 'CHARGEBACK' &&
    amount.isPositive();
  if (revenue.revenueStatus === 'REVERSED' && !reinstated) {
    throw OperatorFinanceErrors.adjustmentInvalid('A reversed revenue cannot be adjusted.');
  }
  if (payableOf(revenue).plus(amount).isNegative()) {
    throw OperatorFinanceErrors.adjustmentInvalid('The adjustment is larger than the revenue.');
  }
  let cancelled: OperatorSettlement[] = [];
  if (amount.isNegative() && outstandingOf(revenue).plus(amount).isNegative()) {
    cancelled = await cancelUnsentSettlements(tx, revenue.id, actor, 'REVENUE_ADJUSTED');
    revenue = await tx.operatorRevenue.findUniqueOrThrow({ where: { id: revenue.id } });
  }
  const { revenueStatus, ...data } = statusAfter(revenue, amount);
  const updated = await changeRevenue(tx, revenue, {
    to: revenueStatus,
    action: revenueStatus === 'REVERSED' ? 'REVERSED' : 'ADJUSTED',
    actor,
    reason: adjustment.reason,
    metadata: {
      adjustmentId: adjustment.id,
      adjustmentReference: adjustment.adjustmentReference,
      amount: toFixedMoney(amount),
    },
    data: { ...data, adjustments: { increment: amount } },
  });
  if (revenueStatus === 'REVERSED') {
    await publishRevenueEvent(tx, OPERATOR_FINANCE_EVENTS.REVENUE_REVERSED, updated, actor);
  }
  return { revenue: reinstated ? await applyActiveHold(tx, updated, actor) : updated, cancelled };
};

/** Expects the Operator's lock. Revenue, adjustment and ledger change together (§27.1). */
const apply = async (
  tx: TransactionClient,
  pending: OperatorSettlementAdjustment,
  actor: FinanceActor,
): Promise<AppliedAdjustment> => {
  const seen = pending.operatorRevenueId
    ? await tx.operatorRevenue.findUniqueOrThrow({ where: { id: pending.operatorRevenueId } })
    : null;
  const change = seen ? await applyToRevenue(tx, seen, pending, actor) : null;
  let adjustment = await tx.operatorSettlementAdjustment.update({
    where: { id: pending.id },
    data: { status: 'APPLIED', approvedAt: new Date(), approvedBy: actor.userId },
  });
  // An adjustment of unposted revenue is posted together with it.
  if (change ? change.revenue.ledgerPostedAt !== null : isPayableRecognised()) {
    adjustment = await OperatorLedger.postAdjustment(tx, adjustment);
  }
  await recordHistory(tx, {
    operatorId: adjustment.operatorId,
    subjectType: SUBJECT.ADJUSTMENT,
    subjectId: adjustment.id,
    action: 'APPLIED',
    previousStatus: pending.status,
    newStatus: 'APPLIED',
    actor,
    reason: adjustment.reason,
    metadata: {
      adjustmentType: adjustment.adjustmentType,
      amount: toFixedMoney(adjustment.amount),
    },
  });
  return { adjustment, revenue: change?.revenue ?? null, cancelled: change?.cancelled ?? [] };
};

/** An authorised refund or chargeback allocation. The key makes a repeated instruction harmless. */
const applyInstruction = async (
  tx: TransactionClient,
  revenue: OperatorRevenue,
  instruction: {
    adjustmentType: Extract<OperatorAdjustmentType, 'REFUND' | 'CHARGEBACK'>;
    amount: Prisma.Decimal;
    reason: string;
    reference: string;
    idempotencyKey: string;
  },
): Promise<AppliedAdjustment | null> => {
  const { idempotencyKey } = instruction;
  if (await tx.operatorSettlementAdjustment.findUnique({ where: { idempotencyKey } })) return null;
  const pending = await tx.operatorSettlementAdjustment.create({
    data: {
      ...instruction,
      adjustmentReference: financeReference(REFERENCE_PREFIX.ADJUSTMENT),
      operatorId: revenue.operatorId,
      operatorRevenueId: revenue.id,
      currency: revenue.currency,
    },
  });
  return apply(tx, pending, SYSTEM_ACTOR);
};

/**
 * The Operator's share of a collected cancellation fee, authorised by Part 21. Null when no
 * commercial agreement covered the Ride.
 */
const applyCancellationShare = async (instruction: {
  operatorId: string;
  rideId: string;
  amount: Prisma.Decimal;
  currency: string;
  reason: string;
  reference: string;
}): Promise<OperatorSettlementAdjustment | null> => {
  const { operatorId, rideId, amount, currency, reason, reference } = instruction;
  const idempotencyKey = `operator-${reference}`;
  const applied = await prisma.$transaction(async (tx) => {
    await lockOperatorPayable(tx, operatorId);
    const existing = await tx.operatorSettlementAdjustment.findUnique({
      where: { idempotencyKey },
    });
    if (existing) return { adjustment: existing, revenue: null, cancelled: [], repeated: true };
    const ride = await tx.ride.findUniqueOrThrow({ where: { id: rideId } });
    try {
      await OperatorAgreementService.resolve(tx, {
        operatorId,
        rideType: ride.rideType,
        at: ride.cancelledAt ?? ride.updatedAt,
      });
    } catch (err) {
      if (err instanceof RevenueCalculationError) return null;
      throw err;
    }
    const pending = await tx.operatorSettlementAdjustment.create({
      data: {
        adjustmentReference: financeReference(REFERENCE_PREFIX.ADJUSTMENT),
        operatorId,
        adjustmentType: 'COMMERCIAL_CREDIT',
        amount,
        currency,
        reason,
        reference: rideId,
        idempotencyKey,
      },
    });
    return { ...(await apply(tx, pending, SYSTEM_ACTOR)), repeated: false };
  });
  if (applied && !applied.repeated) notify(applied);
  return applied?.adjustment ?? null;
};

const notify = ({ adjustment, revenue }: AppliedAdjustment): void => {
  const amount = toFixedMoney(adjustment.amount.abs());
  const reversed = revenue?.revenueStatus === 'REVERSED';
  notifyOperatorFinance(
    adjustment.operatorId,
    reversed ? 'Revenue reversed' : 'Financial adjustment',
    reversed
      ? `Revenue ${revenue.revenueReference} was reversed.`
      : `${adjustment.amount.isNegative() ? 'A deduction' : 'A credit'} of €${amount} was applied.`,
    {
      adjustmentId: adjustment.id,
      adjustmentReference: adjustment.adjustmentReference,
      revenueId: revenue?.id ?? null,
    },
  );
  if (revenue && outstandingOf(revenue).isNegative()) {
    notifyFinanceAdmins(
      'admin:operator-finance:view',
      'Unexpected Operator payable change',
      `Revenue ${revenue.revenueReference} was settled for more than it is now worth.`,
      { revenueId: revenue.id, operatorId: revenue.operatorId },
    );
  }
};

export const OperatorAdjustmentService = {
  apply,
  applyInstruction,
  applyCancellationShare,
  notify,
};
