import type {
  OperatorRevenue,
  OperatorRevenueStatus,
  OperatorSettlement,
  OperatorSettlementAdjustment,
  OperatorSettlementStatus,
  Prisma,
} from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { toFixedMoney } from '../../utils/money';
import type { FinanceActor } from '../earning/earning.state';
import {
  HOLDABLE_STATUSES,
  REVENUE_TRANSITIONS,
  SETTLEABLE_STATUSES,
  SETTLEMENT_TRANSITIONS,
  SUBJECT,
} from './operator-finance.constant';
import { OperatorFinanceErrors } from './operator-finance.errors';

/** Serialises every change to one Operator's payable, so no amount is ever counted twice. */
export const lockOperatorPayable = async (
  tx: TransactionClient,
  operatorId: string,
): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`operator-payable:${operatorId}`}))`;
};

export const recordHistory = async (
  tx: TransactionClient,
  entry: {
    operatorId: string;
    subjectType: (typeof SUBJECT)[keyof typeof SUBJECT];
    subjectId: string;
    action: string;
    previousStatus?: string | null;
    newStatus?: string | null;
    actor: FinanceActor;
    reason?: string | null;
    metadata?: Prisma.InputJsonObject;
  },
): Promise<void> => {
  const { actor, ...data } = entry;
  await tx.operatorFinanceHistory.create({
    data: { ...data, actorId: actor.userId, actorRole: actor.role },
  });
};

// ------------------------------------------------------------------------------------- revenue

type RevenueAmounts = Pick<
  OperatorRevenue,
  'operatorRevenue' | 'adjustments' | 'settledAmount' | 'reservedAmount'
>;

export const payableOf = (revenue: RevenueAmounts): Prisma.Decimal =>
  revenue.operatorRevenue.plus(revenue.adjustments);

/** Still owed and not held by a settlement. Negative when more was settled than is due. */
export const outstandingOf = (revenue: RevenueAmounts): Prisma.Decimal =>
  payableOf(revenue).minus(revenue.settledAmount).minus(revenue.reservedAmount);

/** The same for an adjustment that belongs to no revenue record. */
export const adjustmentOutstanding = (
  row: Pick<OperatorSettlementAdjustment, 'amount' | 'settledAmount' | 'reservedAmount'>,
): Prisma.Decimal => row.amount.minus(row.settledAmount).minus(row.reservedAmount);

/** Locks the Operator's payable, then re-reads the revenue under that lock. */
export const lockRevenue = async (
  tx: TransactionClient,
  revenueId: string,
): Promise<OperatorRevenue> => {
  const seen = await tx.operatorRevenue.findUnique({
    where: { id: revenueId },
    select: { operatorId: true },
  });
  if (!seen) throw OperatorFinanceErrors.revenueNotFound();
  await lockOperatorPayable(tx, seen.operatorId);
  return tx.operatorRevenue.findUniqueOrThrow({ where: { id: revenueId } });
};

/** The only writer of a revenue's life cycle: checks the transition, the version, records history. */
export const changeRevenue = async (
  tx: TransactionClient,
  revenue: OperatorRevenue,
  change: {
    to?: OperatorRevenueStatus;
    action: string;
    actor: FinanceActor;
    reason?: string | null;
    metadata?: Prisma.InputJsonObject;
    data?: Prisma.OperatorRevenueUncheckedUpdateInput;
  },
): Promise<OperatorRevenue> => {
  const from = revenue.revenueStatus;
  const to = change.to ?? from;
  if (to !== from && !REVENUE_TRANSITIONS[from].includes(to)) {
    throw OperatorFinanceErrors.revenueTransition(from, to);
  }
  const updated = await tx.operatorRevenue.updateMany({
    where: { id: revenue.id, version: revenue.version },
    data: { ...change.data, revenueStatus: to, version: { increment: 1 } },
  });
  if (updated.count === 0) throw OperatorFinanceErrors.conflict();
  await recordHistory(tx, {
    operatorId: revenue.operatorId,
    subjectType: SUBJECT.REVENUE,
    subjectId: revenue.id,
    action: change.action,
    previousStatus: from,
    newStatus: to,
    actor: change.actor,
    reason: change.reason,
    metadata: change.metadata,
  });
  return tx.operatorRevenue.findUniqueOrThrow({ where: { id: revenue.id } });
};

/** The status a revenue settles in after money moved on it. */
export const settledStatus = (revenue: OperatorRevenue): OperatorRevenueStatus => {
  const { revenueStatus: status } = revenue;
  if (!SETTLEABLE_STATUSES.includes(status)) return status;
  const owed = payableOf(revenue).minus(revenue.settledAmount);
  if (owed.isNegative()) return 'ADJUSTED';
  if (owed.isZero()) return revenue.settledAmount.isZero() ? status : 'SETTLED';
  if (status === 'ADJUSTED') return status;
  return revenue.settledAmount.isZero() ? 'AVAILABLE_FOR_SETTLEMENT' : 'PARTIALLY_SETTLED';
};

/** Moves a held revenue to ON_HOLD once no settlement reserves it any more. */
export const applyActiveHold = async (
  tx: TransactionClient,
  revenue: OperatorRevenue,
  actor: FinanceActor,
): Promise<OperatorRevenue> => {
  const holdable =
    HOLDABLE_STATUSES.includes(revenue.revenueStatus) &&
    revenue.reservedAmount.isZero() &&
    !(SETTLEABLE_STATUSES.includes(revenue.revenueStatus) && !outstandingOf(revenue).isPositive());
  if (!holdable) return revenue;
  const hold = await tx.operatorFinancialHold.findFirst({
    where: { operatorRevenueId: revenue.id, status: 'ACTIVE' },
    orderBy: { createdAt: 'asc' },
  });
  if (!hold) return revenue;
  return changeRevenue(tx, revenue, {
    to: 'ON_HOLD',
    action: 'HELD',
    actor,
    reason: hold.reason,
    metadata: { holdId: hold.id },
    data: { heldFromStatus: revenue.revenueStatus },
  });
};

export const publishRevenueEvent = (
  tx: TransactionClient,
  eventName: string,
  revenue: OperatorRevenue,
  actor: FinanceActor,
): Promise<void> =>
  enqueueOutboxEvent(tx, {
    eventName,
    aggregateType: 'OPERATOR_REVENUE',
    aggregateId: revenue.id,
    actorType: actor.role,
    actorId: actor.userId,
    payload: {
      revenueId: revenue.id,
      revenueReference: revenue.revenueReference,
      operatorId: revenue.operatorId,
      rideId: revenue.rideId,
      driverId: revenue.driverId,
      status: revenue.revenueStatus,
      operatorRevenue: toFixedMoney(revenue.operatorRevenue),
      payableAmount: toFixedMoney(payableOf(revenue)),
      currency: revenue.currency,
      agreementVersion: revenue.agreementVersion,
    },
  });

// ---------------------------------------------------------------------------------- settlement

export const lockSettlement = async (
  tx: TransactionClient,
  settlementId: string,
): Promise<OperatorSettlement> => {
  const seen = await tx.operatorSettlement.findUnique({
    where: { id: settlementId },
    select: { operatorId: true },
  });
  if (!seen) throw OperatorFinanceErrors.settlementNotFound();
  await lockOperatorPayable(tx, seen.operatorId);
  return tx.operatorSettlement.findUniqueOrThrow({ where: { id: settlementId } });
};

/** The only writer of a settlement's status: checks the transition, the version, records history. */
export const changeSettlement = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
  change: {
    to?: OperatorSettlementStatus;
    action: string;
    actor: FinanceActor;
    reason?: string | null;
    metadata?: Prisma.InputJsonObject;
    data?: Prisma.OperatorSettlementUncheckedUpdateInput;
  },
): Promise<OperatorSettlement> => {
  const from = settlement.settlementStatus;
  const to = change.to ?? from;
  if (to !== from && !SETTLEMENT_TRANSITIONS[from].includes(to)) {
    throw OperatorFinanceErrors.settlementTransition(from, to);
  }
  const updated = await tx.operatorSettlement.updateMany({
    where: { id: settlement.id, version: settlement.version },
    data: { ...change.data, settlementStatus: to, version: { increment: 1 } },
  });
  if (updated.count === 0) throw OperatorFinanceErrors.conflict();
  await tx.operatorSettlementHistory.create({
    data: {
      settlementId: settlement.id,
      action: change.action,
      previousStatus: from,
      newStatus: to,
      actorId: change.actor.userId,
      actorRole: change.actor.role,
      reason: change.reason ?? null,
      metadata: change.metadata,
    },
  });
  return tx.operatorSettlement.findUniqueOrThrow({ where: { id: settlement.id } });
};

export const publishSettlementEvent = (
  tx: TransactionClient,
  eventName: string,
  settlement: OperatorSettlement,
  actor: FinanceActor,
): Promise<void> =>
  enqueueOutboxEvent(tx, {
    eventName,
    aggregateType: 'OPERATOR_SETTLEMENT',
    aggregateId: settlement.id,
    actorType: actor.role,
    actorId: actor.userId,
    payload: {
      settlementId: settlement.id,
      settlementReference: settlement.settlementReference,
      operatorId: settlement.operatorId,
      status: settlement.settlementStatus,
      settlementAmount: toFixedMoney(settlement.settlementAmount),
      currency: settlement.currency,
      failureCode: settlement.failureCode,
    },
  });
