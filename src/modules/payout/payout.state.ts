import type { DriverPayout, DriverPayoutStatus, Prisma } from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { toFixedMoney } from '../../utils/money';
import { notifyDriver } from '../earning/earning.notification';
import { lockDriverPayable, type FinanceActor } from '../earning/earning.state';
import { PAYOUT_TRANSITIONS } from './payout.constant';
import { PayoutErrors } from './payout.errors';

/** Locks the Driver's funds, then re-reads the payout under that lock. */
export const lockPayout = async (
  tx: TransactionClient,
  payoutId: string,
): Promise<DriverPayout> => {
  const seen = await tx.driverPayout.findUnique({
    where: { id: payoutId },
    select: { driverId: true },
  });
  if (!seen) throw PayoutErrors.notFound();
  await lockDriverPayable(tx, seen.driverId);
  return tx.driverPayout.findUniqueOrThrow({ where: { id: payoutId } });
};

/** The only writer of a payout's status: checks the transition, the version, and records history. */
export const changePayout = async (
  tx: TransactionClient,
  payout: DriverPayout,
  change: {
    to?: DriverPayoutStatus;
    action: string;
    actor: FinanceActor;
    reason?: string | null;
    metadata?: Prisma.InputJsonObject;
    data?: Prisma.DriverPayoutUncheckedUpdateInput;
  },
): Promise<DriverPayout> => {
  const to = change.to ?? payout.payoutStatus;
  if (to !== payout.payoutStatus && !PAYOUT_TRANSITIONS[payout.payoutStatus].includes(to)) {
    throw PayoutErrors.invalidTransition(payout.payoutStatus, to);
  }
  const updated = await tx.driverPayout.updateMany({
    where: { id: payout.id, version: payout.version },
    data: { ...change.data, payoutStatus: to, version: { increment: 1 } },
  });
  if (updated.count === 0) throw PayoutErrors.conflict();
  await tx.driverPayoutHistory.create({
    data: {
      payoutId: payout.id,
      action: change.action,
      previousStatus: payout.payoutStatus,
      newStatus: to,
      actorId: change.actor.userId,
      actorRole: change.actor.role,
      reason: change.reason ?? null,
      metadata: change.metadata,
    },
  });
  return tx.driverPayout.findUniqueOrThrow({ where: { id: payout.id } });
};

export const publishPayoutEvent = (
  tx: TransactionClient,
  eventName: string,
  payout: DriverPayout,
  actor: FinanceActor,
): Promise<void> =>
  enqueueOutboxEvent(tx, {
    eventName,
    aggregateType: 'DRIVER_PAYOUT',
    aggregateId: payout.id,
    actorType: actor.role,
    actorId: actor.userId,
    payload: {
      payoutId: payout.id,
      payoutReference: payout.payoutReference,
      driverId: payout.driverId,
      operatorId: payout.operatorId,
      status: payout.payoutStatus,
      requestedAmount: toFixedMoney(payout.requestedAmount),
      paidAmount: toFixedMoney(payout.paidAmount),
      currency: payout.currency,
      failureCode: payout.failureCode,
    },
  });

export const notifyPayout = (payout: DriverPayout, title: string, message: string): void =>
  notifyDriver(payout.driverId, title, message, {
    payoutId: payout.id,
    payoutReference: payout.payoutReference,
    status: payout.payoutStatus,
  });
