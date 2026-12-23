import { randomBytes } from 'node:crypto';
import type { DriverEarning, DriverEarningStatus, Prisma } from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { toFixedMoney } from '../../utils/money';
import { EARNING_TRANSITIONS } from './earning.constant';
import { EarningErrors } from './earning.errors';

export interface FinanceActor {
  userId: string | null;
  role: string;
}

export const SYSTEM_ACTOR: FinanceActor = { userId: null, role: 'SYSTEM' };

export const financeReference = (prefix: string): string =>
  `${prefix}-${randomBytes(6).toString('hex').toUpperCase()}`;

/** Serialises every change to one Driver's payable funds, so no amount is ever counted twice. */
export const lockDriverPayable = async (tx: TransactionClient, driverId: string): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`driver-payable:${driverId}`}))`;
};

type Amounts = Pick<
  DriverEarning,
  'netEarningAmount' | 'adjustmentAmount' | 'paidAmount' | 'reservedAmount'
>;

export const payableOf = (earning: Amounts): Prisma.Decimal =>
  earning.netEarningAmount.plus(earning.adjustmentAmount);

/** Still owed and not yet held by a payout. Negative when the Driver was paid more than is due. */
export const outstandingOf = (earning: Amounts): Prisma.Decimal =>
  payableOf(earning).minus(earning.paidAmount).minus(earning.reservedAmount);

interface Change {
  to?: DriverEarningStatus;
  action: string;
  actor: FinanceActor;
  reason?: string | null;
  metadata?: Prisma.InputJsonObject;
  data?: Prisma.DriverEarningUncheckedUpdateInput;
}

/** The only writer of an earning's life cycle: checks the transition, the version, and records history. */
export const changeEarning = async (
  tx: TransactionClient,
  earning: DriverEarning,
  change: Change,
): Promise<DriverEarning> => {
  const to = change.to ?? earning.earningStatus;
  if (to !== earning.earningStatus && !EARNING_TRANSITIONS[earning.earningStatus].includes(to)) {
    throw EarningErrors.invalidTransition(earning.earningStatus, to);
  }
  const updated = await tx.driverEarning.updateMany({
    where: { id: earning.id, version: earning.version },
    data: { ...change.data, earningStatus: to, version: { increment: 1 } },
  });
  if (updated.count === 0) throw EarningErrors.conflict();
  await tx.driverEarningHistory.create({
    data: {
      earningId: earning.id,
      action: change.action,
      previousStatus: earning.earningStatus,
      newStatus: to,
      actorId: change.actor.userId,
      actorRole: change.actor.role,
      reason: change.reason ?? null,
      metadata: change.metadata,
    },
  });
  return tx.driverEarning.findUniqueOrThrow({ where: { id: earning.id } });
};

/** The status an earning settles in after money moved on it. */
export const settledStatus = (earning: DriverEarning): DriverEarningStatus => {
  const { earningStatus: status } = earning;
  if (status === 'REVERSED' || status === 'ON_HOLD') return status;
  const owed = payableOf(earning).minus(earning.paidAmount);
  if (owed.isZero()) return 'PAID';
  if (owed.isNegative() || status === 'ADJUSTED') return 'ADJUSTED';
  return earning.paidAmount.greaterThan(0) ? 'PARTIALLY_PAID' : 'AVAILABLE';
};

export const publishEarningEvent = (
  tx: TransactionClient,
  eventName: string,
  earning: DriverEarning,
  actor: FinanceActor,
  extra: Prisma.InputJsonObject = {},
): Promise<void> =>
  enqueueOutboxEvent(tx, {
    eventName,
    aggregateType: 'DRIVER_EARNING',
    aggregateId: earning.id,
    actorType: actor.role,
    actorId: actor.userId,
    payload: {
      earningId: earning.id,
      earningReference: earning.earningReference,
      driverId: earning.driverId,
      operatorId: earning.operatorId,
      rideId: earning.rideId,
      status: earning.earningStatus,
      netEarningAmount: toFixedMoney(earning.netEarningAmount),
      payableAmount: toFixedMoney(payableOf(earning)),
      currency: earning.currency,
      ...extra,
    },
  });
