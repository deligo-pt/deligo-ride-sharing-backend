import type { DriverPayout, DriverPayoutDestination } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { toFixedMoney } from '../../utils/money';
import { EARNING_CURRENCY } from '../earning/earning.constant';
import { notifyOperator } from '../earning/earning.notification';
import {
  SYSTEM_ACTOR,
  financeReference,
  lockDriverPayable,
  type FinanceActor,
} from '../earning/earning.state';
import { getPayoutGateway } from './gateway/payout.gateway.registry';
import {
  OPEN_PAYOUT_STATUSES,
  PAYOUT_EVENT_NAMES,
  PAYOUT_REFERENCE_PREFIX,
  UNSENT_PAYOUT_STATUSES,
} from './payout.constant';
import { maskedDestination } from './payout.destination.service';
import { PayoutErrors } from './payout.errors';
import {
  availableIn,
  consumeReservation,
  payableEarnings,
  releaseReservation,
  reserve,
} from './payout.settlement';
import { changePayout, lockPayout, notifyPayout, publishPayoutEvent } from './payout.state';
import type { PayoutRequestBody } from './payout.validation';

const assertPayoutsAvailable = (): void => {
  if (!config.driverPayouts.enabled) throw PayoutErrors.disabled();
  if (config.driverEarnings.payoutResponsibility !== 'PLATFORM')
    throw PayoutErrors.responsibilityUnconfirmed();
  getPayoutGateway(config.driverPayouts.provider);
};

const findDestination = async (
  tx: TransactionClient,
  driverId: string,
  destinationId: string | undefined,
): Promise<DriverPayoutDestination> => {
  const destination = await tx.driverPayoutDestination.findFirst({
    where: { driverId, ...(destinationId ? { id: destinationId } : { isDefault: true }) },
  });
  if (!destination)
    throw destinationId ? PayoutErrors.destinationNotFound() : PayoutErrors.destinationRequired();
  if (destination.verificationStatus !== 'VERIFIED') {
    throw PayoutErrors.destinationNotVerified(destination.verificationStatus);
  }
  return destination;
};

/** Which approvals this amount needs (§12). Anything not explicitly automatic needs an administrator. */
const needsAdminApproval = (payout: Pick<DriverPayout, 'requestedAmount'>): boolean => {
  const { approvalMode, autoApprovalMaxAmount } = config.driverPayouts;
  if (approvalMode === 'AUTOMATIC') return false;
  return approvalMode === 'ADMIN' || payout.requestedAmount.greaterThan(autoApprovalMaxAmount);
};

export const approve = async (
  tx: TransactionClient,
  payout: DriverPayout,
  actor: FinanceActor,
  reason: string | null,
): Promise<DriverPayout> => {
  const approved = await changePayout(tx, payout, {
    to: 'APPROVED',
    action: 'APPROVED',
    actor,
    reason,
    data: {
      approvedAmount: payout.requestedAmount,
      approvedAt: new Date(),
      approvedById: actor.userId,
      reviewReason: null,
    },
  });
  await publishPayoutEvent(tx, PAYOUT_EVENT_NAMES.APPROVED, approved, actor);
  return approved;
};

export const notifyApproved = (payout: DriverPayout): void =>
  notifyPayout(
    payout,
    'Payout approved',
    `Your payout of €${toFixedMoney(payout.requestedAmount)} was approved.`,
  );

const request = async (
  driverId: string,
  userId: string,
  dto: PayoutRequestBody,
  idempotencyKey: string,
): Promise<{ payout: DriverPayout; replayed: boolean }> => {
  const actor: FinanceActor = { userId, role: 'DRIVER' };
  const key = `${driverId}:${idempotencyKey}`;

  const result = await prisma.$transaction(async (tx) => {
    await lockDriverPayable(tx, driverId);
    const earlier = await tx.driverPayout.findUnique({ where: { idempotencyKey: key } });
    if (earlier) {
      const same =
        (!dto.amount || earlier.requestedAmount.equals(dto.amount)) &&
        (!dto.destinationId || earlier.payoutDestinationId === dto.destinationId) &&
        (!dto.operatorId || earlier.operatorId === dto.operatorId);
      if (!same) throw PayoutErrors.idempotencyConflict();
      return { payout: earlier, replayed: true };
    }

    assertPayoutsAvailable();
    const driver = await tx.driverProfile.findUniqueOrThrow({
      where: { id: driverId },
      select: { accountStatus: true },
    });
    if (driver.accountStatus !== 'ACTIVE')
      throw PayoutErrors.driverNotEligible(driver.accountStatus);
    const destination = await findDestination(tx, driverId, dto.destinationId);
    const open = await tx.driverPayout.count({
      where: { driverId, payoutStatus: { in: OPEN_PAYOUT_STATUSES } },
    });
    if (open >= config.driverPayouts.maxOpenRequests) throw PayoutErrors.tooManyOpen();

    // One payout covers one Operator context, so obligations of different Operators never mix (§19.4).
    let earnings = await payableEarnings(tx, driverId, dto.operatorId);
    const contexts = [...new Set(earnings.map((earning) => earning.operatorId))].filter(
      (operatorId) =>
        availableIn(earnings.filter((earning) => earning.operatorId === operatorId)).isPositive(),
    );
    if (contexts.length > 1) throw PayoutErrors.operatorContextRequired(contexts);
    const [operatorId = null] = contexts;
    earnings = earnings.filter((earning) => earning.operatorId === operatorId);

    const available = availableIn(earnings);
    const { minAmount, maxAmount, partialPayoutsEnabled } = config.driverPayouts;
    const amount = dto.amount ? available.minus(available).plus(dto.amount) : available;
    if (!available.isPositive() || available.isZero() || amount.greaterThan(available)) {
      throw PayoutErrors.insufficientBalance(toFixedMoney(available));
    }
    if (!partialPayoutsEnabled && !amount.equals(available)) {
      throw PayoutErrors.partialDisabled(toFixedMoney(available));
    }
    if (amount.lessThan(minAmount)) throw PayoutErrors.belowMinimum(toFixedMoney(minAmount));
    if (maxAmount > 0 && amount.greaterThan(maxAmount))
      throw PayoutErrors.aboveMaximum(toFixedMoney(maxAmount));

    let payout = await tx.driverPayout.create({
      data: {
        payoutReference: financeReference(PAYOUT_REFERENCE_PREFIX),
        driverId,
        operatorId,
        requestedAmount: amount,
        currency: EARNING_CURRENCY,
        payoutMethod: destination.destinationType,
        payoutDestinationId: destination.id,
        destinationSnapshot: maskedDestination(destination),
        provider: config.driverPayouts.provider,
        idempotencyKey: key,
        operatorReviewRequired: config.driverPayouts.operatorReviewEnabled && operatorId !== null,
      },
    });
    await reserve(tx, payout, earnings, actor);
    payout = await changePayout(tx, payout, { action: 'REQUESTED', actor });
    await publishPayoutEvent(tx, PAYOUT_EVENT_NAMES.REQUESTED, payout, actor);

    if (payout.operatorReviewRequired || needsAdminApproval(payout)) {
      payout = await changePayout(tx, payout, {
        to: 'PENDING_REVIEW',
        action: 'SENT_TO_REVIEW',
        actor: SYSTEM_ACTOR,
      });
    } else {
      payout = await approve(tx, payout, SYSTEM_ACTOR, 'AUTOMATIC_APPROVAL');
    }
    return { payout, replayed: false };
  });

  if (!result.replayed) {
    const { payout } = result;
    const amount = toFixedMoney(payout.requestedAmount);
    notifyPayout(
      payout,
      'Payout request received',
      `We received your payout request for €${amount}.`,
    );
    if (payout.payoutStatus === 'APPROVED') notifyApproved(payout);
    if (payout.operatorReviewRequired) {
      notifyOperator(
        payout.operatorId,
        'PAYOUT_REVIEW',
        'Payout to review',
        `Payout ${payout.payoutReference} needs your review.`,
        {
          payoutId: payout.id,
        },
      );
    }
  }
  return result;
};

const cancel = async (driverId: string, userId: string, payoutId: string): Promise<DriverPayout> =>
  prisma.$transaction(async (tx) => {
    await lockDriverPayable(tx, driverId);
    const payout = await tx.driverPayout.findFirst({ where: { id: payoutId, driverId } });
    if (!payout) throw PayoutErrors.notFound();
    if (!config.driverPayouts.cancellationEnabled) throw PayoutErrors.cancellationDisabled();
    if (!UNSENT_PAYOUT_STATUSES.includes(payout.payoutStatus))
      throw PayoutErrors.notCancellable(payout.payoutStatus);
    const actor: FinanceActor = { userId, role: 'DRIVER' };
    await releaseReservation(tx, payout, actor);
    return changePayout(tx, payout, {
      to: 'CANCELLED',
      action: 'CANCELLED',
      actor,
      data: { completedAt: new Date() },
    });
  });

export const reject = async (
  tx: TransactionClient,
  payout: DriverPayout,
  actor: FinanceActor,
  reason: string,
): Promise<DriverPayout> => {
  if (!UNSENT_PAYOUT_STATUSES.includes(payout.payoutStatus)) {
    throw PayoutErrors.invalidTransition(payout.payoutStatus, 'REJECTED');
  }
  await releaseReservation(tx, payout, actor);
  const rejected = await changePayout(tx, payout, {
    to: 'REJECTED',
    action: 'REJECTED',
    actor,
    reason,
    data: { failureCode: 'REJECTED', failureReason: reason, completedAt: new Date() },
  });
  await publishPayoutEvent(tx, PAYOUT_EVENT_NAMES.REJECTED, rejected, actor);
  return rejected;
};

export const notifyRejected = (payout: DriverPayout): void =>
  notifyPayout(
    payout,
    'Payout rejected',
    `Your payout ${payout.payoutReference} was rejected. The amount is available again.`,
  );

/** The optional Operator step (§12.2). It never replaces an administrator approval that is also due. */
const operatorReview = async (
  operatorId: string,
  actor: FinanceActor,
  payoutId: string,
  decision: 'APPROVE' | 'REJECT',
  reason: string,
): Promise<DriverPayout> => {
  if (!config.driverPayouts.operatorReviewEnabled) throw PayoutErrors.operatorReviewDisabled();
  const reviewed = await prisma.$transaction(async (tx) => {
    const payout = await lockPayout(tx, payoutId);
    if (payout.operatorId !== operatorId) throw PayoutErrors.notFound();
    if (
      payout.payoutStatus !== 'PENDING_REVIEW' ||
      !payout.operatorReviewRequired ||
      payout.operatorReviewedAt
    ) {
      throw PayoutErrors.invalidTransition(
        payout.payoutStatus,
        decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
      );
    }
    const driver = await tx.driverProfile.findUnique({
      where: { id: payout.driverId },
      select: { userId: true },
    });
    if (driver?.userId === actor.userId) throw PayoutErrors.notFound();
    if (decision === 'REJECT') return reject(tx, payout, actor, reason);
    const passed = await changePayout(tx, payout, {
      action: 'OPERATOR_APPROVED',
      actor,
      reason,
      data: { operatorReviewedById: actor.userId, operatorReviewedAt: new Date() },
    });
    return needsAdminApproval(passed)
      ? passed
      : approve(tx, passed, SYSTEM_ACTOR, 'OPERATOR_REVIEWED');
  });
  if (reviewed.payoutStatus === 'REJECTED') notifyRejected(reviewed);
  if (reviewed.payoutStatus === 'APPROVED') notifyApproved(reviewed);
  return reviewed;
};

/**
 * A Driver whose account stopped being active keeps their reserved money, but a payout that was
 * not sent yet goes back to a person to decide (§28.3 Q18).
 */
const returnToReview = async (driverId: string): Promise<number> =>
  prisma.$transaction(async (tx) => {
    await lockDriverPayable(tx, driverId);
    const driver = await tx.driverProfile.findUnique({
      where: { id: driverId },
      select: { accountStatus: true },
    });
    if (!driver || driver.accountStatus === 'ACTIVE') return 0;
    const payouts = await tx.driverPayout.findMany({
      where: { driverId, payoutStatus: { in: ['REQUESTED', 'APPROVED'] } },
    });
    const reviewReason = `DRIVER_ACCOUNT_${driver.accountStatus}`;
    for (const payout of payouts) {
      await changePayout(tx, payout, {
        to: 'PENDING_REVIEW',
        action: 'RETURNED_TO_REVIEW',
        actor: SYSTEM_ACTOR,
        reason: reviewReason,
        data: { reviewReason, approvedAmount: null, approvedAt: null, approvedById: null },
      });
    }
    return payouts.length;
  });

/** §23.5: a finished payout must not hold funds. Payouts with an open outcome are never touched. */
const recoverStaleReservations = async (): Promise<number> => {
  const stale = await prisma.driverPayout.findMany({
    where: {
      payoutStatus: { in: ['SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED'] },
      allocations: { some: { status: 'ACTIVE' } },
    },
    select: { id: true },
    take: config.driverEarnings.batchSize,
  });
  for (const { id } of stale) {
    await prisma.$transaction(async (tx) => {
      const payout = await lockPayout(tx, id);
      if (OPEN_PAYOUT_STATUSES.includes(payout.payoutStatus)) return;
      const settle = payout.payoutStatus === 'SUCCEEDED' ? consumeReservation : releaseReservation;
      await settle(tx, payout, SYSTEM_ACTOR);
    });
  }
  return stale.length;
};

export const PayoutService = {
  request,
  cancel,
  operatorReview,
  returnToReview,
  recoverStaleReservations,
};
