import type {
  OperatorRevenue,
  OperatorSettlement,
  OperatorSettlementAdjustment,
  Prisma,
} from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { ZERO, clampZero, minDecimal, toFixedMoney } from '../../utils/money';
import type { FinanceActor } from '../earning/earning.state';
import {
  OPERATOR_FINANCE_EVENTS,
  SETTLEABLE_STATUSES,
  UNSENT_SETTLEMENT_STATUSES,
} from './operator-finance.constant';
import { OperatorLedger } from './operator-finance.ledger';
import {
  adjustmentOutstanding,
  applyActiveHold,
  changeRevenue,
  changeSettlement,
  outstandingOf,
  publishSettlementEvent,
  settledStatus,
} from './operator-finance.state';

/**
 * What an Operator can be settled, and the reservations on it (§9, §12.1). Every function expects
 * the caller to hold the Operator's payable lock.
 */

export type SettleableItem = { outstanding: Prisma.Decimal; at: Date } & (
  | { kind: 'REVENUE'; revenue: OperatorRevenue }
  | { kind: 'ADJUSTMENT'; adjustment: OperatorSettlementAdjustment }
);

/** Available revenue and stand-alone adjustments, oldest first. Debts are always included. */
export const settleableItems = async (
  tx: TransactionClient,
  operatorId: string,
  before?: Date,
): Promise<SettleableItem[]> => {
  const [revenues, adjustments] = await Promise.all([
    tx.operatorRevenue.findMany({
      where: {
        operatorId,
        ledgerPostedAt: { not: null },
        OR: [
          { revenueStatus: { in: [...SETTLEABLE_STATUSES] } },
          { revenueStatus: 'REVERSED', settledAmount: { not: 0 } },
        ],
      },
    }),
    tx.operatorSettlementAdjustment.findMany({
      where: {
        operatorId,
        operatorRevenueId: null,
        status: 'APPLIED',
        ledgerPostedAt: { not: null },
      },
    }),
  ]);
  const items: SettleableItem[] = [
    ...revenues.map((revenue) => ({
      kind: 'REVENUE' as const,
      revenue,
      outstanding: outstandingOf(revenue),
      at: revenue.rideCompletedAt,
    })),
    ...adjustments.map((adjustment) => ({
      kind: 'ADJUSTMENT' as const,
      adjustment,
      outstanding: adjustmentOutstanding(adjustment),
      at: adjustment.createdAt,
    })),
  ];
  return items
    .filter(
      ({ outstanding, at }) =>
        !outstanding.isZero() && (outstanding.isNegative() || !before || at < before),
    )
    .sort((a, b) => a.at.getTime() - b.at.getTime());
};

export const totalOf = (items: readonly SettleableItem[]): Prisma.Decimal =>
  items.reduce((sum, item) => sum.plus(item.outstanding), ZERO);

export interface OperatorHolds {
  /** A hold on the whole Operator: nothing is settled until it is released. */
  blocked: boolean;
  /** Held amounts that belong to no particular revenue. */
  amount: Prisma.Decimal;
}

export const operatorHolds = async (
  tx: TransactionClient,
  operatorId: string,
): Promise<OperatorHolds> => {
  const holds = await tx.operatorFinancialHold.findMany({
    where: { operatorId, operatorRevenueId: null, status: 'ACTIVE' },
    select: { amount: true },
  });
  return {
    blocked: holds.some((hold) => hold.amount === null),
    amount: holds.reduce((sum, hold) => sum.plus(hold.amount ?? ZERO), ZERO),
  };
};

export interface Reservation {
  item: SettleableItem;
  amount: Prisma.Decimal;
}

/** Debts are recovered in full; the oldest credits then fill the amount. */
export const planReservation = (
  items: readonly SettleableItem[],
  amount: Prisma.Decimal,
): Reservation[] => {
  const debts = items.filter((item) => item.outstanding.isNegative());
  const plan: Reservation[] = debts.map((item) => ({ item, amount: item.outstanding }));
  let remaining = amount.minus(totalOf(debts));
  for (const item of items) {
    if (item.outstanding.isNegative()) continue;
    const part = minDecimal(item.outstanding, clampZero(remaining));
    if (part.isZero()) break;
    remaining = remaining.minus(part);
    plan.push({ item, amount: part });
  }
  return plan;
};

const moveAdjustment = (
  tx: TransactionClient,
  adjustmentId: string,
  reserved: Prisma.Decimal,
  settled: Prisma.Decimal,
): Promise<unknown> =>
  tx.operatorSettlementAdjustment.update({
    where: { id: adjustmentId },
    data: { reservedAmount: { increment: reserved }, settledAmount: { increment: settled } },
  });

export const reserve = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
  plan: readonly Reservation[],
  actor: FinanceActor,
): Promise<void> => {
  for (const { item, amount } of plan) {
    const source =
      item.kind === 'REVENUE'
        ? { operatorRevenueId: item.revenue.id }
        : { adjustmentId: item.adjustment.id };
    await tx.operatorSettlementAllocation.create({
      data: { settlementId: settlement.id, amount, ...source },
    });
    if (item.kind === 'REVENUE') {
      await changeRevenue(tx, item.revenue, {
        action: 'RESERVED',
        actor,
        metadata: { settlementId: settlement.id, amount: toFixedMoney(amount) },
        data: { reservedAmount: { increment: amount } },
      });
    } else {
      await moveAdjustment(tx, item.adjustment.id, amount, ZERO);
    }
  }
};

const closeReservation = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
  outcome: 'CONSUMED' | 'RELEASED',
  actor: FinanceActor,
): Promise<void> => {
  const allocations = await tx.operatorSettlementAllocation.findMany({
    where: { settlementId: settlement.id, status: 'ACTIVE' },
  });
  const consumed = outcome === 'CONSUMED';
  const now = new Date();
  for (const allocation of allocations) {
    const { amount, operatorRevenueId, adjustmentId } = allocation;
    await tx.operatorSettlementAllocation.update({
      where: { id: allocation.id },
      data: { status: outcome, ...(consumed ? { consumedAt: now } : { releasedAt: now }) },
    });
    const settled = consumed ? amount : ZERO;
    if (adjustmentId) await moveAdjustment(tx, adjustmentId, amount.negated(), settled);
    if (!operatorRevenueId) continue;
    const revenue = await tx.operatorRevenue.findUniqueOrThrow({
      where: { id: operatorRevenueId },
    });
    const after: OperatorRevenue = {
      ...revenue,
      reservedAmount: revenue.reservedAmount.minus(amount),
      settledAmount: revenue.settledAmount.plus(settled),
    };
    const moved = await changeRevenue(tx, revenue, {
      to: consumed ? settledStatus(after) : undefined,
      action: consumed ? 'SETTLED' : 'RESERVATION_RELEASED',
      actor,
      metadata: { settlementId: settlement.id, amount: toFixedMoney(amount) },
      data: { reservedAmount: after.reservedAmount, settledAmount: after.settledAmount },
    });
    await applyActiveHold(tx, moved, actor);
  }
};

/** Ends a settlement that never moved money and gives its reservation back. */
export const closeUnpaid = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
  to: 'CANCELLED' | 'REJECTED',
  actor: FinanceActor,
  reason: string | null,
): Promise<OperatorSettlement> => {
  const closed = await changeSettlement(tx, settlement, {
    to,
    action: to,
    actor,
    reason,
    data: { completedAt: new Date(), reviewReason: null },
  });
  await closeReservation(tx, closed, 'RELEASED', actor);
  return closed;
};

/** Before a revenue is reduced or held: a settlement not yet sent would pay a wrong amount. */
export const cancelUnsentSettlements = async (
  tx: TransactionClient,
  revenueId: string,
  actor: FinanceActor,
  reason: string,
): Promise<OperatorSettlement[]> => {
  const settlements = await tx.operatorSettlement.findMany({
    where: {
      settlementStatus: { in: UNSENT_SETTLEMENT_STATUSES },
      allocations: { some: { operatorRevenueId: revenueId, status: 'ACTIVE' } },
    },
  });
  const cancelled: OperatorSettlement[] = [];
  for (const settlement of settlements) {
    cancelled.push(await closeUnpaid(tx, settlement, 'CANCELLED', actor, reason));
  }
  return cancelled;
};

/** The transfer is confirmed: reservation, ledger and status change together (§27.1). */
export const succeed = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
  actor: FinanceActor,
): Promise<OperatorSettlement> => {
  await closeReservation(tx, settlement, 'CONSUMED', actor);
  await OperatorLedger.postSettlement(tx, settlement);
  const done = await changeSettlement(tx, settlement, {
    to: 'SUCCEEDED',
    action: 'SUCCEEDED',
    actor,
    data: {
      completedAt: new Date(),
      failureCode: null,
      failureReason: null,
      reviewReason: null,
    },
  });
  await publishSettlementEvent(tx, OPERATOR_FINANCE_EVENTS.SETTLEMENT_SUCCEEDED, done, actor);
  return done;
};

export const fail = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
  actor: FinanceActor,
  failure: { code: string; reason: string },
): Promise<OperatorSettlement> => {
  await closeReservation(tx, settlement, 'RELEASED', actor);
  const failed = await changeSettlement(tx, settlement, {
    to: 'FAILED',
    action: 'FAILED',
    actor,
    reason: failure.reason,
    data: {
      completedAt: new Date(),
      failureCode: failure.code,
      failureReason: failure.reason,
      reviewReason: null,
    },
  });
  await publishSettlementEvent(tx, OPERATOR_FINANCE_EVENTS.SETTLEMENT_FAILED, failed, actor);
  return failed;
};

/** Why this reservation may no longer be paid out, or null when it still stands. */
export const reservationProblem = async (
  tx: TransactionClient,
  settlement: Pick<OperatorSettlement, 'id' | 'operatorId'>,
): Promise<string | null> => {
  const holds = await operatorHolds(tx, settlement.operatorId);
  if (holds.blocked) return 'OPERATOR_ON_HOLD';
  const allocations = await tx.operatorSettlementAllocation.findMany({
    where: { settlementId: settlement.id, status: 'ACTIVE' },
    include: {
      operatorRevenue: { include: { holds: { where: { status: 'ACTIVE' }, take: 1 } } },
    },
  });
  if (allocations.length === 0) return 'RESERVATION_MISSING';
  if (allocations.some(({ operatorRevenue }) => (operatorRevenue?.holds.length ?? 0) > 0)) {
    return 'REVENUE_ON_HOLD';
  }
  // A debt that appeared after the reservation means it would now pay too much.
  const left = totalOf(await settleableItems(tx, settlement.operatorId));
  return left.lessThan(holds.amount) && (left.isNegative() || holds.amount.isPositive())
    ? 'PAYABLE_CHANGED_AFTER_RESERVATION'
    : null;
};
