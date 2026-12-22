import {
  Prisma,
  type DriverEarning,
  type DriverEarningAdjustment,
  type DriverEarningAdjustmentType,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { minDecimal, multiply, roundMoney, toDecimal, toFixedMoney } from '../../utils/money';
import { calculateEarning } from './earning.calculator';
import {
  CONFIRMED_PAYMENT_STATUSES,
  EARNING_ADJUSTMENT_REFERENCE_PREFIX,
  EARNING_CURRENCY,
  EARNING_EVENT_NAMES,
  EARNING_REFERENCE_PREFIX,
  HOLDABLE_EARNING_STATUSES,
  PAYABLE_EARNING_STATUSES,
} from './earning.constant';
import { EarningErrors, EarningGenerationError } from './earning.errors';
import { EarningLedger } from './earning.ledger';
import { notifyDriver } from './earning.notification';
import { EarningPolicyService } from './earning.policy.service';
import {
  SYSTEM_ACTOR,
  changeEarning,
  financeReference,
  lockDriverPayable,
  outstandingOf,
  payableOf,
  publishEarningEvent,
  settledStatus,
  type FinanceActor,
} from './earning.state';

const isUniqueViolation = (err: unknown): boolean => (err as { code?: string }).code === 'P2002';

const notify = (earning: DriverEarning, title: string, message: string): void =>
  notifyDriver(earning.driverId, title, message, {
    earningId: earning.id,
    earningReference: earning.earningReference,
    status: earning.earningStatus,
  });

/** Locks the Driver's funds, then re-reads the earning under that lock. */
const lockEarning = async (tx: TransactionClient, earningId: string): Promise<DriverEarning> => {
  const seen = await tx.driverEarning.findUnique({
    where: { id: earningId },
    select: { driverId: true },
  });
  if (!seen) throw EarningErrors.notFound();
  await lockDriverPayable(tx, seen.driverId);
  return tx.driverEarning.findUniqueOrThrow({ where: { id: earningId } });
};

// ------------------------------------------------------------------------------ generation (§6)

const policySnapshot = (policy: object): Prisma.InputJsonObject =>
  JSON.parse(JSON.stringify(policy)) as Prisma.InputJsonObject;

const createForRide = async (
  tx: TransactionClient,
  rideId: string,
): Promise<DriverEarning | null> => {
  const ride = await tx.ride.findUnique({
    where: { id: rideId },
    include: { rideFare: true, payment: { select: { paymentReference: true } } },
  });
  if (!ride || ride.status !== 'COMPLETED' || !ride.completedAt) return null;
  if (!ride.driverProfileId) {
    throw new EarningGenerationError('DRIVER_MISSING', 'The completed Ride has no Driver.');
  }
  const driverId = ride.driverProfileId;
  await lockDriverPayable(tx, driverId);
  if (await tx.driverEarning.findUnique({ where: { rideId }, select: { id: true } })) return null;

  const fare = ride.rideFare;
  if (!fare)
    throw new EarningGenerationError('FINAL_FARE_MISSING', 'The Ride has no final fare yet.');
  if (fare.currency !== EARNING_CURRENCY) {
    throw new EarningGenerationError(
      'CURRENCY_UNSUPPORTED',
      `Currency ${fare.currency} is not supported.`,
    );
  }
  if (fare.finalPayableAmount.isNegative() || (fare.driverId && fare.driverId !== driverId)) {
    throw new EarningGenerationError(
      'FINAL_FARE_INVALID',
      'The final fare does not match the completed Ride.',
    );
  }
  if (!ride.operatorId) {
    throw new EarningGenerationError(
      'OPERATOR_CONTEXT_MISSING',
      'The Ride was assigned without an Operator.',
    );
  }
  const association = await tx.driverOperatorAssociation.findFirst({
    where: {
      driverProfileId: driverId,
      tvdeOperatorId: ride.operatorId,
      activatedAt: { lte: ride.completedAt },
      OR: [{ terminatedAt: null }, { terminatedAt: { gte: ride.assignedAt ?? ride.createdAt } }],
    },
    orderBy: { activatedAt: 'desc' },
    select: { contractType: true },
  });
  if (!association) {
    throw new EarningGenerationError(
      'ASSOCIATION_INVALID',
      'The Driver had no active association with the Operator of the Ride.',
    );
  }
  const policy = await EarningPolicyService.resolve(tx, {
    operatorId: ride.operatorId,
    rideType: ride.rideType,
    contractType: association.contractType,
    at: ride.completedAt,
  });
  if (!policy) {
    throw new EarningGenerationError(
      'POLICY_NOT_FOUND',
      'No earning policy applied when the Ride completed.',
    );
  }

  const result = calculateEarning(fare, policy);
  const earning = await tx.driverEarning.create({
    data: {
      earningReference: financeReference(EARNING_REFERENCE_PREFIX),
      driverId,
      operatorId: ride.operatorId,
      rideId,
      rideReference: ride.rideReference,
      rideType: ride.rideType,
      rideCompletedAt: ride.completedAt,
      paymentReference: ride.payment?.paymentReference ?? null,
      finalFareReference: fare.id,
      grossEligibleAmount: result.gross,
      platformCommission: result.commission,
      deductions: result.deductions,
      netEarningAmount: result.net,
      currency: EARNING_CURRENCY,
      payoutResponsibility: config.driverEarnings.payoutResponsibility,
      earningPolicyId: policy.id,
      earningPolicyVersion: policy.version,
      earningPolicySnapshot: policySnapshot(policy),
      calculationBreakdown: result.breakdown,
      calculatedAt: new Date(),
    },
  });
  const posted = await changeEarning(tx, earning, {
    action: 'CREATED',
    actor: SYSTEM_ACTOR,
    data: { ledgerTransactionId: await EarningLedger.postEarning(tx, earning) },
  });
  await tx.driverEarningIssue.updateMany({
    where: { rideId, status: 'OPEN' },
    data: { status: 'RESOLVED', resolvedAt: new Date() },
  });
  await publishEarningEvent(tx, EARNING_EVENT_NAMES.CREATED, posted, SYSTEM_ACTOR);
  return posted;
};

const recordIssue = async (rideId: string, failure: EarningGenerationError): Promise<void> => {
  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    select: { driverProfileId: true },
  });
  const now = new Date();
  await prisma.driverEarningIssue.upsert({
    where: { rideId },
    create: {
      rideId,
      driverId: ride?.driverProfileId,
      code: failure.code,
      message: failure.message,
    },
    update: {
      code: failure.code,
      message: failure.message,
      status: 'OPEN',
      resolvedAt: null,
      attempts: { increment: 1 },
      lastSeenAt: now,
    },
  });
};

/** Idempotent. Null when nothing was created: already done, not completed, or recorded as an issue. */
const generateForRide = async (rideId: string): Promise<DriverEarning | null> => {
  let earning: DriverEarning | null;
  try {
    earning = await prisma.$transaction((tx) => createForRide(tx, rideId));
  } catch (err) {
    if (isUniqueViolation(err)) return null;
    if (!(err instanceof EarningGenerationError)) throw err;
    await recordIssue(rideId, err);
    return null;
  }
  if (!earning) return null;
  notify(
    earning,
    'New earning',
    `You earned €${toFixedMoney(earning.netEarningAmount)} for ride ${earning.rideReference}.`,
  );
  await applyWaitingRefunds(rideId);
  return earning;
};

// ---------------------------------------------------------------------------- availability (§7)

/** Applies a payout responsibility confirmed after the earning was created, and posts it. */
const confirmResponsibility = async (earningId: string): Promise<boolean> =>
  prisma.$transaction(async (tx) => {
    const earning = await lockEarning(tx, earningId);
    const { payoutResponsibility } = config.driverEarnings;
    if (earning.payoutResponsibility !== 'UNCONFIRMED' || payoutResponsibility === 'UNCONFIRMED')
      return false;
    const confirmed: DriverEarning = { ...earning, payoutResponsibility };
    await changeEarning(tx, earning, {
      action: 'RESPONSIBILITY_CONFIRMED',
      actor: SYSTEM_ACTOR,
      metadata: { payoutResponsibility },
      data: {
        payoutResponsibility,
        ledgerTransactionId: await EarningLedger.postEarning(tx, confirmed),
      },
    });
    const adjustments = await tx.driverEarningAdjustment.findMany({
      where: { earningId, status: 'APPLIED', ledgerTransactionId: null },
    });
    for (const adjustment of adjustments) {
      await tx.driverEarningAdjustment.update({
        where: { id: adjustment.id },
        data: {
          ledgerTransactionId: await EarningLedger.postAdjustment(tx, confirmed, adjustment),
        },
      });
    }
    return true;
  });

/**
 * The approved availability conditions, also used by the job to select candidates. A partly refunded
 * payment was captured too, but it counts only once the refund was taken from the earning.
 */
const availabilityWhere = (): Prisma.DriverEarningWhereInput => ({
  earningStatus: { in: ['PENDING', 'PROCESSING'] },
  payoutResponsibility: { not: 'UNCONFIRMED' },
  rideCompletedAt: {
    lte: new Date(Date.now() - config.driverEarnings.availabilityDelayHours * 3_600_000),
  },
  ...(config.driverEarnings.requirePaymentConfirmation && {
    OR: [
      { ride: { payment: { status: { in: CONFIRMED_PAYMENT_STATUSES } } } },
      {
        ride: { payment: { status: 'PARTIALLY_REFUNDED' } },
        adjustments: { some: { sourceType: 'REFUND', status: 'APPLIED' } },
      },
    ],
  }),
});

const makeAvailable = async (earningId: string): Promise<boolean> => {
  if (!config.driverEarnings.availabilityEnabled) return false;
  const available = await prisma.$transaction(async (tx) => {
    let earning = await lockEarning(tx, earningId);
    const eligible = await tx.driverEarning.count({
      where: { id: earningId, ...availabilityWhere() },
    });
    if (eligible === 0) return null;
    if (earning.earningStatus === 'PENDING') {
      earning = await changeEarning(tx, earning, {
        to: 'PROCESSING',
        action: 'VALIDATING',
        actor: SYSTEM_ACTOR,
      });
    }
    const payment = await tx.payment.findUnique({
      where: { rideId: earning.rideId },
      select: { paymentReference: true },
    });
    const updated = await changeEarning(tx, earning, {
      to: 'AVAILABLE',
      action: 'MADE_AVAILABLE',
      actor: SYSTEM_ACTOR,
      data: {
        availableAt: new Date(),
        paymentReference: earning.paymentReference ?? payment?.paymentReference ?? null,
      },
    });
    await publishEarningEvent(tx, EARNING_EVENT_NAMES.AVAILABLE, updated, SYSTEM_ACTOR);
    return updated;
  });
  if (!available) return false;
  notify(
    available,
    'Earning available',
    `€${toFixedMoney(payableOf(available))} is now available for payout.`,
  );
  return true;
};

// ------------------------------------------------------------------------------ hold and release

const holdInTx = async (
  tx: TransactionClient,
  earning: DriverEarning,
  actor: FinanceActor,
  reason: string,
  systemHold: boolean,
): Promise<DriverEarning> => {
  const settled =
    PAYABLE_EARNING_STATUSES.includes(earning.earningStatus) &&
    !outstandingOf(earning).isPositive();
  if (
    !HOLDABLE_EARNING_STATUSES.includes(earning.earningStatus) ||
    settled ||
    !earning.reservedAmount.isZero()
  ) {
    throw EarningErrors.notHoldable();
  }
  const held = await changeEarning(tx, earning, {
    to: 'ON_HOLD',
    action: 'HELD',
    actor,
    reason,
    data: { heldFromStatus: earning.earningStatus, holdReason: reason, systemHold },
  });
  await publishEarningEvent(tx, EARNING_EVENT_NAMES.HELD, held, actor, {
    previousStatus: earning.earningStatus,
  });
  return held;
};

const notifyHeld = (earning: DriverEarning): void =>
  notify(
    earning,
    'Earning on hold',
    `Earning ${earning.earningReference} is on hold while it is reviewed.`,
  );

const releaseInTx = async (
  tx: TransactionClient,
  earning: DriverEarning,
  actor: FinanceActor,
  reason: string | null,
): Promise<DriverEarning> => {
  if (earning.earningStatus !== 'ON_HOLD') throw EarningErrors.notOnHold();
  const before = earning.heldFromStatus ?? 'PENDING';
  const to = PAYABLE_EARNING_STATUSES.includes(before)
    ? settledStatus({ ...earning, earningStatus: before })
    : before;
  const released = await changeEarning(tx, earning, {
    to: to === 'PAID' ? 'ADJUSTED' : to,
    action: 'RELEASED',
    actor,
    reason,
    data: { heldFromStatus: null, holdReason: null, systemHold: false },
  });
  if (PAYABLE_EARNING_STATUSES.includes(released.earningStatus)) {
    await publishEarningEvent(tx, EARNING_EVENT_NAMES.AVAILABLE, released, actor, {
      releasedFromHold: true,
    });
  }
  return released;
};

const notifyReleased = (earning: DriverEarning): void =>
  notify(earning, 'Earning released', `Earning ${earning.earningReference} is no longer on hold.`);

/** §28.3 Q18, opt-in: a suspended Driver's unpaid earnings are held, and released on reactivation. */
const syncAccountHold = async (driverId: string): Promise<number> => {
  if (!config.driverEarnings.holdOnAccountSuspension) return 0;
  const changed = await prisma.$transaction(
    async (tx) => {
      await lockDriverPayable(tx, driverId);
      const driver = await tx.driverProfile.findUnique({
        where: { id: driverId },
        select: { accountStatus: true },
      });
      if (!driver) return [];
      const active = driver.accountStatus === 'ACTIVE';
      const earnings = await tx.driverEarning.findMany({
        where: active
          ? { driverId, earningStatus: 'ON_HOLD', systemHold: true }
          : { driverId, earningStatus: { in: [...HOLDABLE_EARNING_STATUSES] }, reservedAmount: 0 },
      });
      const result: DriverEarning[] = [];
      for (const earning of earnings) {
        if (active) {
          result.push(await releaseInTx(tx, earning, SYSTEM_ACTOR, 'DRIVER_ACCOUNT_ACTIVE'));
        } else if (outstandingOf(earning).isPositive()) {
          result.push(
            await holdInTx(
              tx,
              earning,
              SYSTEM_ACTOR,
              `DRIVER_ACCOUNT_${driver.accountStatus}`,
              true,
            ),
          );
        }
      }
      return result;
    },
    { timeout: 60_000 },
  );
  changed.forEach((earning) =>
    (earning.earningStatus === 'ON_HOLD' ? notifyHeld : notifyReleased)(earning),
  );
  return changed.length;
};

// ------------------------------------------------------------------- adjustments and reversals

/**
 * Applies an authorised adjustment. The original calculation is untouched; on money already paid it
 * leaves a debt that the next payout in the same Operator context recovers.
 */
const applyAdjustment = async (
  tx: TransactionClient,
  earning: DriverEarning,
  adjustment: DriverEarningAdjustment,
  actor: FinanceActor,
): Promise<DriverEarning> => {
  if (earning.earningStatus === 'REVERSED') {
    throw EarningErrors.adjustmentInvalid('A reversed earning cannot be adjusted.');
  }
  if (payableOf(earning).plus(adjustment.amount).isNegative()) {
    throw EarningErrors.adjustmentInvalid('The adjustment is larger than the earning.');
  }
  const reversal = adjustment.adjustmentType === 'REVERSAL';
  const to = reversal
    ? 'REVERSED'
    : PAYABLE_EARNING_STATUSES.includes(earning.earningStatus) || earning.earningStatus === 'PAID'
      ? 'ADJUSTED'
      : earning.earningStatus;
  const updated = await changeEarning(tx, earning, {
    to,
    action: reversal ? 'REVERSED' : 'ADJUSTED',
    actor,
    reason: adjustment.reason,
    metadata: {
      adjustmentId: adjustment.id,
      adjustmentReference: adjustment.adjustmentReference,
      amount: toFixedMoney(adjustment.amount),
    },
    data: { adjustmentAmount: { increment: adjustment.amount } },
  });
  await tx.driverEarningAdjustment.update({
    where: { id: adjustment.id },
    data: {
      status: 'APPLIED',
      approvedAt: new Date(),
      approvedBy: actor.userId,
      ledgerTransactionId: await EarningLedger.postAdjustment(tx, updated, adjustment),
    },
  });
  await publishEarningEvent(
    tx,
    reversal ? EARNING_EVENT_NAMES.REVERSED : EARNING_EVENT_NAMES.ADJUSTED,
    updated,
    actor,
    {
      adjustmentId: adjustment.id,
      adjustmentType: adjustment.adjustmentType,
      adjustmentAmount: toFixedMoney(adjustment.amount),
    },
  );
  return updated;
};

const notifyAdjusted = (earning: DriverEarning): void =>
  earning.earningStatus === 'REVERSED'
    ? notify(earning, 'Earning reversed', `Earning ${earning.earningReference} was reversed.`)
    : notify(
        earning,
        'Earning adjusted',
        `Earning ${earning.earningReference} was adjusted. It is now €${toFixedMoney(payableOf(earning))}.`,
      );

// -------------------------------------------------------------------------------- refunds (§2.8)

export interface RefundImpact {
  rideId: string;
  refundId: string;
  amount: Prisma.Decimal;
  currency: string;
}

const refundSubject = (rideId: string, refundId: string): string => `${rideId}:${refundId}`;

/** A refund that needs a person, or whose earning does not exist yet, stays visible as a finding. */
const flagRefund = async (refund: RefundImpact): Promise<void> => {
  const subject = {
    check: 'REFUND_REVIEW_REQUIRED' as const,
    subjectType: 'RIDE_REFUND',
    subjectId: refundSubject(refund.rideId, refund.refundId),
  };
  if (
    await prisma.driverFinanceReconciliationRecord.findFirst({
      where: subject,
      select: { id: true },
    })
  )
    return;
  try {
    await prisma.driverFinanceReconciliationRecord.create({
      data: { ...subject, actualValue: toFixedMoney(refund.amount) },
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
};

/**
 * The refunded share of the Customer's fare is taken from the earning; refunds that together cover
 * the whole fare reverse it. Applied only when the business enabled it (§28.2 Q12).
 */
const applyRefund = async (refund: RefundImpact): Promise<boolean> => {
  const earning = await prisma.driverEarning.findUnique({
    where: { rideId: refund.rideId },
    select: { id: true },
  });
  if (
    !earning ||
    !config.driverEarnings.refundAdjustmentEnabled ||
    refund.currency !== EARNING_CURRENCY
  ) {
    await flagRefund(refund);
    return false;
  }
  const updated = await prisma.$transaction(async (tx) => {
    const locked = await lockEarning(tx, earning.id);
    const earlier = await tx.driverEarningAdjustment.findMany({
      where: { earningId: earning.id, sourceType: 'REFUND' },
      select: { sourceReference: true, sourceAmount: true },
    });
    const done = earlier.some((row) => row.sourceReference === refund.refundId);
    if (!done && locked.earningStatus !== 'REVERSED' && payableOf(locked).isPositive()) {
      const fare = await tx.rideFare.findUniqueOrThrow({
        where: { id: locked.finalFareReference },
        select: { finalPayableAmount: true },
      });
      const refunded = earlier.reduce(
        (sum, row) => sum.plus(toDecimal(row.sourceAmount)),
        refund.amount,
      );
      const full = refunded.greaterThanOrEqualTo(fare.finalPayableAmount);
      const reduction = full
        ? payableOf(locked)
        : minDecimal(
            roundMoney(
              multiply(locked.netEarningAmount, refund.amount).div(fare.finalPayableAmount),
            ),
            payableOf(locked),
          );
      if (reduction.isPositive() && !reduction.isZero()) {
        const adjustment = await tx.driverEarningAdjustment.create({
          data: {
            adjustmentReference: financeReference(EARNING_ADJUSTMENT_REFERENCE_PREFIX),
            driverId: locked.driverId,
            earningId: locked.id,
            adjustmentType: (full
              ? 'REVERSAL'
              : 'REFUND_ADJUSTMENT') satisfies DriverEarningAdjustmentType,
            amount: reduction.negated(),
            currency: locked.currency,
            reason: full ? 'CUSTOMER_REFUND_FULL' : 'CUSTOMER_REFUND_PARTIAL',
            sourceType: 'REFUND',
            sourceReference: refund.refundId,
            sourceAmount: refund.amount,
            idempotencyKey: `refund:${refund.refundId}:${locked.id}`,
          },
        });
        const result = await applyAdjustment(tx, locked, adjustment, SYSTEM_ACTOR);
        await resolveRefundFlag(tx, refund);
        return result;
      }
    }
    await resolveRefundFlag(tx, refund);
    return null;
  });
  if (updated) notifyAdjusted(updated);
  return updated !== null;
};

const resolveRefundFlag = async (tx: TransactionClient, refund: RefundImpact): Promise<void> => {
  await tx.driverFinanceReconciliationRecord.updateMany({
    where: {
      check: 'REFUND_REVIEW_REQUIRED',
      subjectId: refundSubject(refund.rideId, refund.refundId),
      status: { not: 'RESOLVED' },
    },
    data: { status: 'RESOLVED', resolvedAt: new Date() },
  });
};

/** Refunds that arrived before the earning existed. */
const applyWaitingRefunds = async (rideId: string): Promise<void> => {
  if (!config.driverEarnings.refundAdjustmentEnabled) return;
  const waiting = await prisma.driverFinanceReconciliationRecord.findMany({
    where: {
      check: 'REFUND_REVIEW_REQUIRED',
      subjectId: { startsWith: `${rideId}:` },
      status: { not: 'RESOLVED' },
    },
  });
  for (const record of waiting) {
    await applyRefund({
      rideId,
      refundId: record.subjectId.slice(rideId.length + 1),
      amount: toDecimal(record.actualValue),
      currency: EARNING_CURRENCY,
    });
  }
};

/** Administrator hold: protective, so it needs no second approval. Lifting it does. */
const hold = async (
  earningId: string,
  actor: FinanceActor,
  reason: string,
  audit: (tx: TransactionClient, before: DriverEarning, after: DriverEarning) => Promise<void>,
): Promise<DriverEarning> => {
  const held = await prisma.$transaction(async (tx) => {
    const earning = await lockEarning(tx, earningId);
    const result = await holdInTx(tx, earning, actor, reason, false);
    await audit(tx, earning, result);
    return result;
  });
  notifyHeld(held);
  return held;
};

export const EarningService = {
  generateForRide,
  confirmResponsibility,
  availabilityWhere,
  makeAvailable,
  lockEarning,
  hold,
  releaseInTx,
  notifyReleased,
  syncAccountHold,
  applyAdjustment,
  notifyAdjusted,
  applyRefund,
};
