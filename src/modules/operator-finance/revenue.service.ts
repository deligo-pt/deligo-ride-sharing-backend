import type { OperatorRevenue, Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { toFixedMoney } from '../../utils/money';
import { SYSTEM_ACTOR, financeReference } from '../earning/earning.state';
import { OperatorAgreementService } from './agreement.service';
import { OperatorImpactService, type AfterCommit } from './impact.service';
import {
  COLLECTED_PAYMENT_STATUSES,
  FAILED_PAYMENT_STATUSES,
  OPERATOR_FINANCE_CURRENCY,
  OPERATOR_FINANCE_EVENTS,
  REFERENCE_PREFIX,
  UNCONFIRMED_STATUSES,
} from './operator-finance.constant';
import { RevenueCalculationError, type RevenueIssueCode } from './operator-finance.errors';
import { OperatorLedger, isPayableRecognised } from './operator-finance.ledger';
import { notifyFinanceAdmins, notifyOperatorFinance } from './operator-finance.notification';
import {
  changeRevenue,
  lockOperatorPayable,
  lockRevenue,
  payableOf,
  publishRevenueEvent,
} from './operator-finance.state';
import { calculateRevenue, needsDriverEarning } from './revenue.calculator';

/** Generation, confirmation and availability of Operator revenue (§6 to §8). */

const snapshot = (value: object): Prisma.InputJsonObject =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonObject;

const fail = (code: RevenueIssueCode, message: string): RevenueCalculationError =>
  new RevenueCalculationError(code, message);

const createForRide = async (
  tx: TransactionClient,
  rideId: string,
): Promise<OperatorRevenue | null> => {
  const ride = await tx.ride.findUnique({
    where: { id: rideId },
    include: { rideFare: true, payment: true, driverEarning: true },
  });
  if (!ride || ride.status !== 'COMPLETED' || !ride.completedAt) return null;
  // Prepaid-only: the platform never received this money, so it cannot owe a part of it.
  if (ride.paymentMethod === 'CASH') return null;
  if (!ride.operatorId)
    throw fail('OPERATOR_MISSING', 'The Ride was assigned without an Operator.');
  const { operatorId, driverProfileId: driverId, rideFare: fare, payment } = ride;
  if (!driverId) throw fail('DRIVER_MISSING', 'The completed Ride has no Driver.');
  await lockOperatorPayable(tx, operatorId);
  if (await tx.operatorRevenue.findUnique({ where: { rideId }, select: { id: true } })) return null;

  const association = await tx.driverOperatorAssociation.count({
    where: {
      driverProfileId: driverId,
      tvdeOperatorId: operatorId,
      activatedAt: { lte: ride.completedAt },
      OR: [{ terminatedAt: null }, { terminatedAt: { gte: ride.assignedAt ?? ride.createdAt } }],
    },
  });
  if (association === 0) {
    throw fail(
      'ASSOCIATION_INVALID',
      'The Driver had no active association with the Operator of the Ride.',
    );
  }
  if (!fare) throw fail('FINAL_FARE_MISSING', 'The Ride has no final fare yet.');
  if (fare.finalPayableAmount.isNegative() || (fare.driverId && fare.driverId !== driverId)) {
    throw fail('FINAL_FARE_INVALID', 'The final fare does not match the completed Ride.');
  }
  if (!payment) throw fail('PAYMENT_MISSING', 'The Ride has no payment record.');
  if (FAILED_PAYMENT_STATUSES.includes(payment.status)) {
    throw fail('PAYMENT_INVALID', `The payment of the Ride is ${payment.status}.`);
  }
  if ([fare.currency, payment.currency].some((code) => code !== OPERATOR_FINANCE_CURRENCY)) {
    throw fail('CURRENCY_UNSUPPORTED', `Only ${OPERATOR_FINANCE_CURRENCY} is supported.`);
  }

  const agreement = await OperatorAgreementService.resolve(tx, {
    operatorId,
    rideType: ride.rideType,
    at: ride.completedAt,
  });
  const earning = ride.driverEarning;
  if (
    earning &&
    needsDriverEarning(agreement) &&
    (earning.driverId !== driverId ||
      earning.operatorId !== operatorId ||
      earning.currency !== agreement.currency ||
      earning.earningStatus === 'REVERSED')
  ) {
    throw fail('DRIVER_EARNING_INVALID', 'The Driver earning does not match the completed Ride.');
  }
  const result = calculateRevenue(fare, agreement, earning);

  const revenue = await tx.operatorRevenue.create({
    data: {
      revenueReference: financeReference(REFERENCE_PREFIX.REVENUE),
      idempotencyKey: `operator-revenue:${rideId}:${operatorId}:${agreement.version}`,
      operatorId,
      rideId,
      rideReference: ride.rideReference,
      rideCompletedAt: ride.completedAt,
      paymentId: payment.id,
      driverId,
      grossEligibleAmount: result.grossEligibleAmount,
      driverEarningAmount: result.driverEarningAmount,
      platformCommission: result.platformCommission,
      deductions: result.deductions,
      operatorRevenue: result.operatorRevenue,
      currency: agreement.currency,
      commercialAgreementId: agreement.id,
      agreementVersion: agreement.version,
      agreementSnapshot: snapshot(agreement),
      fareSnapshot: snapshot(fare),
      driverEarningSnapshot: earning
        ? snapshot({
            earningId: earning.id,
            earningReference: earning.earningReference,
            earningStatus: earning.earningStatus,
            grossEligibleAmount: earning.grossEligibleAmount,
            netEarningAmount: earning.netEarningAmount,
            currency: earning.currency,
            earningPolicyVersion: earning.earningPolicyVersion,
            calculatedAt: earning.calculatedAt,
          })
        : undefined,
      calculationBreakdown: result.breakdown,
      calculatedAt: new Date(),
    },
  });
  const recorded = await changeRevenue(tx, revenue, { action: 'CREATED', actor: SYSTEM_ACTOR });
  await tx.operatorRevenueIssue.updateMany({
    where: { rideId, status: 'OPEN' },
    data: { status: 'RESOLVED', resolvedAt: new Date() },
  });
  await publishRevenueEvent(tx, OPERATOR_FINANCE_EVENTS.REVENUE_RECORDED, recorded, SYSTEM_ACTOR);
  return recorded;
};

/** Normally written by another consumer of the same event moments later. */
const WAITING_CODES: RevenueIssueCode[] = [
  'FINAL_FARE_MISSING',
  'PAYMENT_MISSING',
  'DRIVER_EARNING_MISSING',
];
const WAITING_ATTEMPTS_BEFORE_NOTICE = 3;

const recordIssue = async (rideId: string, failure: RevenueCalculationError): Promise<void> => {
  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    select: {
      operatorId: true,
      driverProfileId: true,
      rideReference: true,
      rideFare: { select: { id: true } },
      payment: { select: { id: true, status: true } },
      driverEarning: { select: { id: true, earningStatus: true } },
    },
  });
  const sourceReferences: Prisma.InputJsonObject = {
    rideReference: ride?.rideReference ?? null,
    driverId: ride?.driverProfileId ?? null,
    rideFareId: ride?.rideFare?.id ?? null,
    paymentId: ride?.payment?.id ?? null,
    paymentStatus: ride?.payment?.status ?? null,
    driverEarningId: ride?.driverEarning?.id ?? null,
    driverEarningStatus: ride?.driverEarning?.earningStatus ?? null,
  };
  const { code, message } = failure;
  const issue = await prisma.operatorRevenueIssue.upsert({
    where: { rideId },
    create: { rideId, operatorId: ride?.operatorId, code, message, sourceReferences },
    update: {
      code,
      message,
      sourceReferences,
      status: 'OPEN',
      resolvedAt: null,
      attempts: { increment: 1 },
      lastSeenAt: new Date(),
    },
  });
  if (issue.attempts === (WAITING_CODES.includes(code) ? WAITING_ATTEMPTS_BEFORE_NOTICE : 1)) {
    notifyFinanceAdmins(
      'admin:operator-finance:view',
      'Operator revenue could not be calculated',
      `Ride ${ride?.rideReference ?? rideId}: ${message}`,
      { issueId: issue.id, rideId, code },
    );
  }
};

/** Idempotent. Null when nothing was created: disabled, done, not completed, or now an issue. */
const generateForRide = async (rideId: string): Promise<OperatorRevenue | null> => {
  if (!config.operatorFinance.revenueEnabled) return null;
  let revenue: OperatorRevenue | null;
  try {
    revenue = await prisma.$transaction((tx) => createForRide(tx, rideId));
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') return null;
    if (!(err instanceof RevenueCalculationError)) throw err;
    await recordIssue(rideId, err);
    return null;
  }
  if (!revenue) return null;
  notifyOperatorFinance(
    revenue.operatorId,
    'New revenue record',
    `Ride ${revenue.rideReference} generated €${toFixedMoney(revenue.operatorRevenue)} of revenue.`,
    { revenueId: revenue.id, revenueReference: revenue.revenueReference },
  );
  await confirm(revenue.id);
  return revenue;
};

const postPayable = async (
  tx: TransactionClient,
  revenue: OperatorRevenue,
): Promise<OperatorRevenue> => {
  if (!isPayableRecognised() || revenue.ledgerPostedAt || !revenue.confirmedAt) return revenue;
  return changeRevenue(tx, revenue, {
    action: 'PAYABLE_POSTED',
    actor: SYSTEM_ACTOR,
    data: await OperatorLedger.postRevenue(tx, revenue),
  });
};

/** Part 17 keeps a payment DISPUTED after the dispute was decided. */
const isDisputeDecided = async (tx: TransactionClient, paymentId: string): Promise<boolean> =>
  (await tx.operatorChargebackCase.count({
    where: { paymentId, stage: { in: ['WON', 'REVERSED', 'FINAL_ALLOCATION'] } },
  })) > 0;

/**
 * Validates the payment, takes refunds and disputes into account and confirms the revenue. It becomes
 * a payable only when the platform recognises that liability (§7.3).
 */
const confirm = async (revenueId: string): Promise<boolean> => {
  const after: AfterCommit[] = [];
  const confirmed = await prisma.$transaction(async (tx) => {
    after.length = 0;
    const seen = await lockRevenue(tx, revenueId);
    let revenue = await OperatorImpactService.sync(tx, seen, after);
    if (UNCONFIRMED_STATUSES.includes(revenue.revenueStatus)) {
      const payment = await tx.payment.findUniqueOrThrow({
        where: { id: revenue.paymentId },
        select: { status: true },
      });
      const collected =
        COLLECTED_PAYMENT_STATUSES.includes(payment.status) ||
        (payment.status === 'DISPUTED' && (await isDisputeDecided(tx, revenue.paymentId)));
      if (!collected && payment.status !== 'REFUND_PENDING') return false;
      if (revenue.revenueStatus === 'PENDING') {
        revenue = await changeRevenue(tx, revenue, {
          to: 'PROCESSING',
          action: 'VALIDATING',
          actor: SYSTEM_ACTOR,
        });
      }
      if (!collected) return false;
      revenue = await changeRevenue(tx, revenue, {
        to: 'CONFIRMED',
        action: 'CONFIRMED',
        actor: SYSTEM_ACTOR,
        data: { confirmedAt: new Date() },
      });
    }
    if (revenue.revenueStatus !== 'REVERSED') revenue = await postPayable(tx, revenue);
    return revenue.version !== seen.version;
  });
  after.forEach((notify) => notify());
  return confirmed;
};

const availabilityWhere = (): Prisma.OperatorRevenueWhereInput => ({
  revenueStatus: 'CONFIRMED',
  ledgerPostedAt: { not: null },
  rideCompletedAt: {
    lte: new Date(Date.now() - config.operatorFinance.availabilityDelayHours * 3_600_000),
  },
});

const makeAvailable = async (revenueId: string): Promise<boolean> => {
  if (!config.operatorFinance.availabilityEnabled) return false;
  const after: AfterCommit[] = [];
  const available = await prisma.$transaction(async (tx) => {
    after.length = 0;
    await OperatorImpactService.sync(tx, await lockRevenue(tx, revenueId), after);
    const revenue = await tx.operatorRevenue.findFirst({
      where: { id: revenueId, ...availabilityWhere() },
    });
    if (!revenue) return null;
    return changeRevenue(tx, revenue, {
      to: 'AVAILABLE_FOR_SETTLEMENT',
      action: 'MADE_AVAILABLE',
      actor: SYSTEM_ACTOR,
      data: { availableAt: new Date() },
    });
  });
  after.forEach((notify) => notify());
  if (!available) return false;
  notifyOperatorFinance(
    available.operatorId,
    'Revenue available for settlement',
    `€${toFixedMoney(payableOf(available))} of ride ${available.rideReference} can now be settled.`,
    { revenueId: available.id, revenueReference: available.revenueReference },
  );
  return true;
};

export const OperatorRevenueService = {
  generateForRide,
  confirm,
  availabilityWhere,
  makeAvailable,
};
