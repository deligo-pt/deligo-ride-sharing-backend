import type { DriverEarning, DriverPayout, DriverPayoutAllocation, Prisma } from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { ZERO, minDecimal, toFixedMoney } from '../../utils/money';
import { BALANCE_EARNING_STATUSES, LEDGER_SOURCE } from '../earning/earning.constant';
import {
  changeEarning,
  outstandingOf,
  settledStatus,
  type FinanceActor,
} from '../earning/earning.state';
import { LEDGER_ACCOUNT_CODES } from '../wallet/wallet.constant';
import { LedgerService } from '../wallet/ledger.service';
import { PAYOUT_EVENT_NAMES, TRANSFER_RETURNED } from './payout.constant';
import { PayoutErrors } from './payout.errors';
import { changePayout, publishPayoutEvent } from './payout.state';

/**
 * Reserves, consumes and releases payable funds. Every function expects the caller to hold the
 * Driver's payable lock.
 */

/** What this Driver can be paid in one Operator context, oldest first. */
export const payableEarnings = async (
  tx: TransactionClient,
  driverId: string,
  operatorId?: string | null,
): Promise<DriverEarning[]> => {
  const earnings = await tx.driverEarning.findMany({
    where: {
      driverId,
      ...(operatorId !== undefined && { operatorId }),
      payoutResponsibility: 'PLATFORM',
      earningStatus: { in: [...BALANCE_EARNING_STATUSES] },
    },
    orderBy: [{ rideCompletedAt: 'asc' }, { id: 'asc' }],
  });
  return earnings.filter((earning) => !outstandingOf(earning).isZero());
};

export const availableIn = (earnings: readonly DriverEarning[]): Prisma.Decimal =>
  earnings.reduce((sum, earning) => sum.plus(outstandingOf(earning)), ZERO);

/** Debts are always recovered in full; the oldest earnings then fill the requested amount. */
export const reserve = async (
  tx: TransactionClient,
  payout: DriverPayout,
  earnings: readonly DriverEarning[],
  actor: FinanceActor,
): Promise<void> => {
  const debts = earnings.filter((earning) => outstandingOf(earning).isNegative());
  const credits = earnings.filter((earning) => !outstandingOf(earning).isNegative());
  let remaining = payout.requestedAmount.minus(availableIn(debts));
  for (const earning of [...debts, ...credits]) {
    const outstanding = outstandingOf(earning);
    const amount = outstanding.isNegative() ? outstanding : minDecimal(outstanding, remaining);
    if (amount.isZero()) break;
    if (!outstanding.isNegative()) remaining = remaining.minus(amount);
    await tx.driverPayoutAllocation.create({
      data: { payoutId: payout.id, earningId: earning.id, amount },
    });
    await changeEarning(tx, earning, {
      action: 'RESERVED',
      actor,
      metadata: { payoutId: payout.id, amount: toFixedMoney(amount) },
      data: { reservedAmount: { increment: amount } },
    });
  }
  if (!remaining.isZero())
    throw PayoutErrors.insufficientBalance(toFixedMoney(availableIn(earnings)));
};

const moveAllocations = async (
  tx: TransactionClient,
  payout: DriverPayout,
  from: 'ACTIVE' | 'CONSUMED',
  actor: FinanceActor,
  move: (allocation: DriverPayoutAllocation) => {
    action: string;
    allocation: Prisma.DriverPayoutAllocationUncheckedUpdateInput;
    reserved: Prisma.Decimal;
    paid: Prisma.Decimal;
  },
): Promise<void> => {
  const allocations = await tx.driverPayoutAllocation.findMany({
    where: { payoutId: payout.id, status: from },
  });
  for (const allocation of allocations) {
    const change = move(allocation);
    await tx.driverPayoutAllocation.update({
      where: { id: allocation.id },
      data: change.allocation,
    });
    const earning = await tx.driverEarning.findUniqueOrThrow({
      where: { id: allocation.earningId },
    });
    const after: DriverEarning = {
      ...earning,
      reservedAmount: earning.reservedAmount.plus(change.reserved),
      paidAmount: earning.paidAmount.plus(change.paid),
    };
    await changeEarning(tx, earning, {
      to: change.paid.isZero() ? undefined : settledStatus(after),
      action: change.action,
      actor,
      metadata: { payoutId: payout.id, amount: toFixedMoney(allocation.amount) },
      data: { reservedAmount: after.reservedAmount, paidAmount: after.paidAmount },
    });
  }
};

export const releaseReservation = (
  tx: TransactionClient,
  payout: DriverPayout,
  actor: FinanceActor,
): Promise<void> =>
  moveAllocations(tx, payout, 'ACTIVE', actor, ({ amount }) => ({
    action: 'RESERVATION_RELEASED',
    allocation: { status: 'RELEASED', releasedAt: new Date() },
    reserved: amount.negated(),
    paid: ZERO,
  }));

export const consumeReservation = (
  tx: TransactionClient,
  payout: DriverPayout,
  actor: FinanceActor,
): Promise<void> =>
  moveAllocations(tx, payout, 'ACTIVE', actor, ({ amount }) => ({
    action: 'PAID',
    allocation: { status: 'CONSUMED', consumedAt: new Date() },
    reserved: amount.negated(),
    paid: amount,
  }));

const ledgerKey = (payout: DriverPayout): string => `driver-payout:${payout.id}`;

export const succeed = async (
  tx: TransactionClient,
  payout: DriverPayout,
  actor: FinanceActor,
  reason: string | null = null,
): Promise<DriverPayout> => {
  await consumeReservation(tx, payout, actor);
  await LedgerService.postJournal(tx, {
    sourceType: LEDGER_SOURCE.PAYOUT,
    sourceId: payout.id,
    description: `Driver payout ${payout.payoutReference}`,
    currency: payout.currency,
    idempotencyKey: ledgerKey(payout),
    actorId: actor.userId,
    lines: [
      { accountCode: LEDGER_ACCOUNT_CODES.DRIVER_PAYABLE, debit: payout.requestedAmount },
      { accountCode: LEDGER_ACCOUNT_CODES.DRIVER_PAYOUT_CLEARING, credit: payout.requestedAmount },
    ],
  });
  const done = await changePayout(tx, payout, {
    to: 'SUCCEEDED',
    action: 'SUCCEEDED',
    actor,
    reason,
    data: {
      paidAmount: payout.requestedAmount,
      completedAt: new Date(),
      failureCode: null,
      failureReason: null,
      reviewReason: null,
    },
  });
  await publishPayoutEvent(tx, PAYOUT_EVENT_NAMES.SUCCEEDED, done, actor);
  return done;
};

export const fail = async (
  tx: TransactionClient,
  payout: DriverPayout,
  actor: FinanceActor,
  failure: { code: string; reason: string },
): Promise<DriverPayout> => {
  await releaseReservation(tx, payout, actor);
  const failed = await changePayout(tx, payout, {
    to: 'FAILED',
    action: 'FAILED',
    actor,
    reason: failure.reason,
    data: {
      failureCode: failure.code,
      failureReason: failure.reason,
      reviewReason: null,
      completedAt: new Date(),
    },
  });
  await publishPayoutEvent(tx, PAYOUT_EVENT_NAMES.FAILED, failed, actor);
  return failed;
};

/** The bank returned a completed transfer: the ledger entry is mirrored and the money is owed again. */
export const reversePaid = async (
  tx: TransactionClient,
  payout: DriverPayout,
  actor: FinanceActor,
  reason: string,
): Promise<DriverPayout> => {
  const journal = await tx.ledgerTransaction.findUniqueOrThrow({
    where: { idempotencyKey: ledgerKey(payout) },
  });
  await LedgerService.reverseJournal(tx, journal.id, {
    idempotencyKey: `driver-payout-reversal:${payout.id}`,
    description: `Returned Driver payout ${payout.payoutReference}`,
    actorId: actor.userId,
  });
  await moveAllocations(tx, payout, 'CONSUMED', actor, ({ amount }) => ({
    action: 'PAYOUT_REVERSED',
    allocation: { status: 'RELEASED', releasedAt: new Date() },
    reserved: ZERO,
    paid: amount.negated(),
  }));
  const failed = await changePayout(tx, payout, {
    to: 'FAILED',
    action: 'PAYOUT_REVERSED',
    actor,
    reason,
    data: {
      paidAmount: ZERO,
      failureCode: TRANSFER_RETURNED,
      failureReason: 'The bank returned the transfer.',
    },
  });
  await publishPayoutEvent(tx, PAYOUT_EVENT_NAMES.FAILED, failed, actor);
  return failed;
};
