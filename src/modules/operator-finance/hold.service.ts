import {
  Prisma,
  type OperatorFinancialHold,
  type OperatorHoldType,
  type OperatorRevenue,
  type OperatorSettlement,
} from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { toFixedMoney } from '../../utils/money';
import { SYSTEM_ACTOR, type FinanceActor } from '../earning/earning.state';
import {
  HOLDABLE_STATUSES,
  OPERATOR_FINANCE_CURRENCY,
  SETTLEABLE_STATUSES,
  SUBJECT,
} from './operator-finance.constant';
import { OperatorFinanceErrors } from './operator-finance.errors';
import { notifyOperatorFinance } from './operator-finance.notification';
import {
  applyActiveHold,
  changeRevenue,
  lockOperatorPayable,
  outstandingOf,
  recordHistory,
  settledStatus,
} from './operator-finance.state';
import { cancelUnsentSettlements } from './settlement.funds';
import type { HoldBody } from './operator-finance.validation';

/** Financial holds (§11.2). A hold restricts settlement; it never changes an amount that is owed. */

const recordHold = (
  tx: TransactionClient,
  hold: OperatorFinancialHold,
  actor: FinanceActor,
  action: 'HOLD_CREATED' | 'HOLD_RELEASED',
  reason: string,
): Promise<void> =>
  recordHistory(tx, {
    operatorId: hold.operatorId,
    subjectType: SUBJECT.HOLD,
    subjectId: hold.id,
    action,
    previousStatus: action === 'HOLD_RELEASED' ? 'ACTIVE' : null,
    newStatus: hold.status,
    actor,
    reason,
    metadata: {
      holdType: hold.holdType,
      amount: hold.amount ? toFixedMoney(hold.amount) : null,
      operatorRevenueId: hold.operatorRevenueId,
    },
  });

const create = async (
  tx: TransactionClient,
  operatorId: string,
  dto: HoldBody,
  actor: FinanceActor,
): Promise<OperatorFinancialHold> => {
  await lockOperatorPayable(tx, operatorId);
  const revenue = dto.operatorRevenueId
    ? await tx.operatorRevenue.findFirst({ where: { id: dto.operatorRevenueId, operatorId } })
    : null;
  if (dto.operatorRevenueId) {
    if (!revenue) throw OperatorFinanceErrors.revenueNotFound();
    const { revenueStatus: status } = revenue;
    const nothingLeft =
      SETTLEABLE_STATUSES.includes(status) && !outstandingOf(revenue).isPositive();
    if (!HOLDABLE_STATUSES.includes(status) || !revenue.reservedAmount.isZero() || nothingLeft) {
      throw OperatorFinanceErrors.holdNotAllowed();
    }
  }
  const hold = await tx.operatorFinancialHold.create({
    data: {
      operatorId,
      holdType: dto.holdType,
      amount: dto.amount ? new Prisma.Decimal(dto.amount) : null,
      currency: OPERATOR_FINANCE_CURRENCY,
      reason: dto.reason,
      operatorRevenueId: revenue?.id ?? null,
      referenceType: dto.referenceType ?? null,
      referenceId: dto.referenceId ?? null,
      createdBy: actor.userId,
    },
  });
  await recordHold(tx, hold, actor, 'HOLD_CREATED', dto.reason);
  if (revenue) await applyActiveHold(tx, revenue, actor);
  return hold;
};

/**
 * Holds a revenue for a refund or a dispute nobody has decided yet. One hold per source, for ever:
 * after a person released it, the same refund does not bring it back.
 */
const placeSystemHold = async (
  tx: TransactionClient,
  revenue: OperatorRevenue,
  source: {
    holdType: OperatorHoldType;
    referenceType: string;
    referenceId: string;
    reason: string;
  },
): Promise<{ hold: OperatorFinancialHold; cancelled: OperatorSettlement[] } | null> => {
  const { referenceType, referenceId } = source;
  const known = await tx.operatorFinancialHold.count({
    where: { operatorRevenueId: revenue.id, referenceType, referenceId, createdBy: null },
  });
  if (known > 0) return null;
  const hold = await tx.operatorFinancialHold.create({
    data: {
      ...source,
      operatorId: revenue.operatorId,
      operatorRevenueId: revenue.id,
      currency: revenue.currency,
    },
  });
  await recordHold(tx, hold, SYSTEM_ACTOR, 'HOLD_CREATED', source.reason);
  const cancelled = await cancelUnsentSettlements(tx, revenue.id, SYSTEM_ACTOR, source.reason);
  const current = await tx.operatorRevenue.findUniqueOrThrow({ where: { id: revenue.id } });
  await applyActiveHold(tx, current, SYSTEM_ACTOR);
  return { hold, cancelled };
};

/** Marks a hold released and returns its revenue to the status it had, once no other hold is left. */
const release = async (
  tx: TransactionClient,
  hold: OperatorFinancialHold,
  actor: FinanceActor,
  releaseReason: string,
  approvedBy: string | null = null,
): Promise<OperatorFinancialHold> => {
  const updated = await tx.operatorFinancialHold.updateMany({
    where: { id: hold.id, status: 'ACTIVE' },
    data: {
      status: 'RELEASED',
      releasedAt: new Date(),
      releasedBy: actor.userId,
      approvedBy,
      releaseReason,
    },
  });
  if (updated.count === 0) throw OperatorFinanceErrors.holdReleased();
  const released = await tx.operatorFinancialHold.findUniqueOrThrow({ where: { id: hold.id } });
  await recordHold(tx, released, actor, 'HOLD_RELEASED', releaseReason);
  if (!hold.operatorRevenueId) return released;

  const others = await tx.operatorFinancialHold.count({
    where: { operatorRevenueId: hold.operatorRevenueId, status: 'ACTIVE' },
  });
  const revenue = await tx.operatorRevenue.findUniqueOrThrow({
    where: { id: hold.operatorRevenueId },
  });
  if (others === 0 && revenue.revenueStatus === 'ON_HOLD') {
    await changeRevenue(tx, revenue, {
      to: settledStatus({ ...revenue, revenueStatus: revenue.heldFromStatus ?? 'PENDING' }),
      action: 'RELEASED',
      actor,
      reason: releaseReason,
      metadata: { holdId: hold.id },
      data: { heldFromStatus: null },
    });
  }
  return released;
};

const find = async (
  tx: TransactionClient,
  operatorId: string,
  holdId: string,
): Promise<OperatorFinancialHold> => {
  await lockOperatorPayable(tx, operatorId);
  const hold = await tx.operatorFinancialHold.findFirst({ where: { id: holdId, operatorId } });
  if (!hold) throw OperatorFinanceErrors.holdNotFound();
  return hold;
};

const notify = (hold: OperatorFinancialHold): void => {
  const scope = hold.operatorRevenueId
    ? 'a revenue record'
    : hold.amount
      ? `€${toFixedMoney(hold.amount)}`
      : 'your settlements';
  const active = hold.status === 'ACTIVE';
  notifyOperatorFinance(
    hold.operatorId,
    active ? 'Financial hold placed' : 'Financial hold released',
    active
      ? `A hold was placed on ${scope}. What you are owed is unchanged.`
      : `The hold on ${scope} was released.`,
    { holdId: hold.id, holdType: hold.holdType, status: hold.status },
  );
};

export const OperatorHoldService = { create, placeSystemHold, release, find, notify };
