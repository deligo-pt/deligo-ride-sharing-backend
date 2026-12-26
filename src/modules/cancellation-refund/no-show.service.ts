import type {
  CancellationPolicy,
  Prisma,
  Refund,
  Ride,
  RideNoShow,
  RideNoShowType,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { haversineDistanceMeters } from '../../utils/geo.utils';
import { ZERO } from '../../utils/money';
import { AdminAuditService } from '../admin/admin-audit.service';
import { reassignRideWithNewDispatch } from '../dispatch/dispatch.reassignment.service';
import type { FinanceAdmin } from '../earning/earning.approval';
import { SYSTEM_ACTOR } from '../earning/earning.state';
import {
  afterRideCancelled,
  cancelRideInTx,
  loadRideForCancellation,
  type CancelRideInput,
} from '../ride/ride.cancellation.service';
import { canonicalRideStatus } from '../ride/ride.constant';
import { RideErrors } from '../ride/ride.errors';
import { PERMISSION } from './cancellation-refund.constant';
import { CancellationRefundErrors } from './cancellation-refund.errors';
import {
  announceRefund,
  notifyAdmins,
  notifyUsers,
  ridePeople,
} from './cancellation-refund.notification';
import { lockRideRefunds, recordCancellationHistory } from './cancellation-refund.state';
import type {
  CustomerNoShowBody,
  DriverNoShowBody,
  NoShowReviewBody,
} from './cancellation-refund.validation';
import { CancellationService } from './cancellation.service';
import { RefundEligibilityService } from './eligibility.service';
import { CancellationPolicyService, waitingEndsAt } from './policy.service';
import { RefundApprovalService } from './refund.approval';

/**
 * §8 and §16. A no-show is decided from server-side facts: the arrival Part 15 verified, the waiting
 * time of an approved policy and the assignment history. What a person claims is only added to them.
 */

type LoadedRide = Awaited<ReturnType<typeof loadRideForCancellation>>;

interface Waiting {
  policy: CancellationPolicy;
  startedAt: Date;
  endedAt: Date;
}

/** The policy and the finished waiting time, or the reason why it is too early. */
const requireWaiting = async (
  ride: Ride,
  type: RideNoShowType,
  startedAt: Date | null,
  now: Date,
): Promise<Waiting> => {
  const policy = await CancellationPolicyService.resolve(prisma, {
    source: type === 'CUSTOMER_NO_SHOW' ? 'DRIVER' : 'CUSTOMER',
    scenario: type,
    ride,
    at: now,
  });
  const endedAt = waitingEndsAt(startedAt, policy?.waitingPeriodSeconds ?? null);
  if (!policy || !startedAt || !endedAt) throw CancellationRefundErrors.noShowPolicyMissing();
  if (endedAt > now) {
    throw CancellationRefundErrors.noShowWaiting(
      Math.ceil((endedAt.getTime() - now.getTime()) / 1_000),
    );
  }
  return { policy, startedAt, endedAt };
};

const findExisting = (
  rideId: string,
  noShowType: RideNoShowType,
  reportedAgainst: string,
): Promise<RideNoShow | null> =>
  prisma.rideNoShow.findUnique({
    where: { rideId_noShowType_reportedAgainst: { rideId, noShowType, reportedAgainst } },
  });

/** The verification Part 13 stored with the arrival. A point sent by the client does not count. */
const verifiedArrival = async (rideId: string): Promise<Prisma.JsonObject> => {
  const arrival = await prisma.rideStatusHistory.findFirst({
    where: { rideId, newStatus: 'DRIVER_ARRIVED' },
    orderBy: { createdAt: 'desc' },
    select: { metadata: true },
  });
  const verification = (arrival?.metadata as Prisma.JsonObject | null)?.arrivalVerification as
    Prisma.JsonObject | undefined;
  if (verification?.verified !== true) throw CancellationRefundErrors.noShowEvidenceMissing();
  return verification;
};

const recordReport = (
  tx: TransactionClient,
  noShow: RideNoShow,
  actor: { userId: string | null; role: string },
): Promise<boolean> =>
  recordCancellationHistory(tx, {
    rideId: noShow.rideId,
    cancellationId: noShow.cancellationId,
    action: `${noShow.noShowType}_REPORTED`,
    newStatus: noShow.status,
    actor,
    metadata: {
      noShowId: noShow.id,
      waitingStartedAt: noShow.waitingStartedAt?.toISOString() ?? null,
      waitingEndedAt: noShow.waitingEndedAt?.toISOString() ?? null,
    },
    idempotencyKey: `no-show:${noShow.id}`,
  });

/** §8.1. The Ride, the cancellation and the report commit together. */
const reportCustomer = async (
  driverUserId: string,
  rideId: string,
  body: CustomerNoShowBody,
): Promise<{ noShow: RideNoShow; replayed: boolean }> => {
  const ride = await loadRideForCancellation(rideId);
  if (ride.driverProfile?.userId !== driverUserId) throw RideErrors.driverNotAssigned();
  const existing = await findExisting(rideId, 'CUSTOMER_NO_SHOW', ride.customerId);
  if (existing) return { noShow: existing, replayed: true };
  if (!config.cancellationRefund.customerNoShowEnabled) {
    throw CancellationRefundErrors.noShowDisabled();
  }
  if (canonicalRideStatus(ride.status) !== 'DRIVER_ARRIVED') {
    throw CancellationRefundErrors.noShowStatusInvalid(ride.status);
  }
  const now = new Date();
  const waiting = await requireWaiting(ride, 'CUSTOMER_NO_SHOW', ride.arrivedAt, now);
  const arrival = await verifiedArrival(rideId);

  const input: CancelRideInput = {
    rideId,
    actor: { id: driverUserId, role: 'DRIVER' },
    actorType: 'DRIVER',
    scenario: 'CUSTOMER_NO_SHOW',
    reasonCode: 'CUSTOMER_NO_SHOW',
    reason: body.note,
  };
  const { noShow, result } = await prisma.$transaction(async (tx) => {
    const cancelled = await cancelRideInTx(tx, ride, input);
    const report = await tx.rideNoShow.create({
      data: {
        rideId,
        cancellationId: cancelled.cancellation.id,
        reportedBy: driverUserId,
        reportedAgainst: ride.customerId,
        noShowType: 'CUSTOMER_NO_SHOW',
        evidence: {
          arrivalVerification: arrival,
          policyId: waiting.policy.id,
          policyVersion: waiting.policy.version,
          contactAttempts: (body.contactAttempts ?? []).map((attempt) => ({
            channel: attempt.channel,
            attemptedAt: attempt.attemptedAt.toISOString(),
          })),
          driverNote: body.note ?? null,
        },
        waitingStartedAt: waiting.startedAt,
        waitingEndedAt: waiting.endedAt,
      },
    });
    await recordReport(tx, report, { userId: driverUserId, role: 'DRIVER' });
    return { noShow: report, result: cancelled };
  });
  await afterRideCancelled(ride, input, result);
  notifyUsers(
    [ride.customerProfile.userId],
    'No-show recorded',
    'Your driver waited at the pickup point and reported that you did not arrive.',
    { rideId, noShowId: noShow.id },
  );
  notifyForReview(noShow);
  return { noShow, replayed: false };
};

const notifyForReview = (noShow: RideNoShow): void =>
  notifyAdmins(PERMISSION.NO_SHOW_REVIEW, 'No-show recorded', 'A no-show report can be reviewed.', {
    noShowId: noShow.id,
    rideId: noShow.rideId,
    noShowType: noShow.noShowType,
  });

/** Where Part 15 last saw the Driver, reduced to a distance: no coordinates are copied (§16.3). */
const driverPosition = async (ride: Ride): Promise<Prisma.InputJsonObject> => {
  const state = await prisma.driverLocationState.findUnique({
    where: { driverProfileId: ride.driverProfileId! },
    select: { latitude: true, longitude: true, freshness: true, receivedAt: true },
  });
  if (!state) return { available: false };
  const distance = haversineDistanceMeters(
    state.latitude,
    state.longitude,
    ride.pickupLatitude,
    ride.pickupLongitude,
  );
  return {
    available: true,
    freshness: state.freshness,
    receivedAt: state.receivedAt.toISOString(),
    distanceToPickupMeters: Math.round(distance),
  };
};

const createDriverReport = async (
  ride: LoadedRide,
  waiting: Waiting,
  report: { reportedBy: string | null; note?: string; outcome?: string },
): Promise<RideNoShow> => {
  const evidence = {
    driverPosition: await driverPosition(ride),
    policyId: waiting.policy.id,
    policyVersion: waiting.policy.version,
    requestedOutcome: report.outcome ?? null,
    customerNote: report.note ?? null,
  };
  return prisma.$transaction(async (tx) => {
    const identity = {
      rideId: ride.id,
      noShowType: 'DRIVER_NO_SHOW' as const,
      reportedAgainst: ride.driverProfileId!,
    };
    await tx.rideNoShow.createMany({
      data: [
        {
          ...identity,
          reportedBy: report.reportedBy,
          evidence,
          waitingStartedAt: waiting.startedAt,
          waitingEndedAt: waiting.endedAt,
        },
      ],
      skipDuplicates: true,
    });
    const noShow = await tx.rideNoShow.findUniqueOrThrow({
      where: { rideId_noShowType_reportedAgainst: identity },
    });
    await recordReport(
      tx,
      noShow,
      report.reportedBy ? { userId: report.reportedBy, role: 'CUSTOMER' } : SYSTEM_ACTOR,
    );
    return noShow;
  });
};

const assertDriverMissing = (ride: Ride): void => {
  const status = canonicalRideStatus(ride.status);
  if (status === 'DRIVER_ARRIVED') throw CancellationRefundErrors.noShowDriverArrived();
  if (status !== 'DRIVER_ASSIGNED' && status !== 'DRIVER_ARRIVING') {
    throw CancellationRefundErrors.noShowStatusInvalid(ride.status);
  }
};

/**
 * A repeat finds the Ride cancelled, without a Driver, or with a new Driver who still has time. A
 * new Driver whose waiting time is over is a report of its own.
 */
const isRepeatedReport = async (ride: Ride, last: RideNoShow): Promise<boolean> => {
  if (ride.status === 'CANCELLED' || !ride.driverProfileId) return true;
  if (ride.driverProfileId === last.reportedAgainst) return false;
  const now = new Date();
  const policy = await CancellationPolicyService.resolve(prisma, {
    source: 'CUSTOMER',
    scenario: 'DRIVER_NO_SHOW',
    ride,
    at: now,
  });
  const endsAt = waitingEndsAt(ride.assignedAt, policy?.waitingPeriodSeconds ?? null);
  return endsAt === null || endsAt > now;
};

/** §8.2. The Customer chooses another Driver (Part 14) or the end of the Ride (Part 13). */
const reportDriver = async (
  customerUserId: string,
  rideId: string,
  body: DriverNoShowBody,
): Promise<{ noShow: RideNoShow; replayed: boolean }> => {
  if (!config.cancellationRefund.driverNoShowEnabled) {
    throw CancellationRefundErrors.noShowDisabled();
  }
  const ride = await loadRideForCancellation(rideId);
  if (ride.customerProfile.userId !== customerUserId) throw CancellationRefundErrors.rideNotFound();
  const last = await prisma.rideNoShow.findFirst({
    where: { rideId, noShowType: 'DRIVER_NO_SHOW' },
    orderBy: { createdAt: 'desc' },
  });
  if (last && (await isRepeatedReport(ride, last))) return { noShow: last, replayed: true };
  assertDriverMissing(ride);
  const waiting = await requireWaiting(ride, 'DRIVER_NO_SHOW', ride.assignedAt, new Date());
  const noShow = await createDriverReport(ride, waiting, {
    reportedBy: customerUserId,
    note: body.note,
    outcome: body.outcome,
  });

  if (body.outcome === 'REASSIGN') {
    await reassignRideWithNewDispatch({
      rideId,
      actor: { id: null, role: 'SYSTEM' },
      reason: 'Driver no-show reported by the customer',
    });
  } else {
    const input: CancelRideInput = {
      rideId,
      actor: { id: customerUserId, role: 'CUSTOMER' },
      actorType: 'CUSTOMER',
      scenario: 'DRIVER_NO_SHOW',
      reasonCode: 'LONG_WAITING_TIME',
      reason: body.note,
    };
    const result = await prisma.$transaction(async (tx) => {
      const cancelled = await cancelRideInTx(tx, ride, input);
      await tx.rideNoShow.update({
        where: { id: noShow.id },
        data: { cancellationId: cancelled.cancellation.id },
      });
      return cancelled;
    });
    await afterRideCancelled(ride, input, result);
  }
  notifyUsers(
    [ride.driverProfile?.userId],
    'No-show recorded',
    'The customer reported that you did not arrive at the pickup point.',
    { rideId, noShowId: noShow.id },
  );
  notifyForReview(noShow);
  return {
    noShow: await prisma.rideNoShow.findUniqueOrThrow({ where: { id: noShow.id } }),
    replayed: false,
  };
};

/** Records an overdue Driver for review. It never changes the Ride or the Driver. */
const detectDriver = async (rideId: string): Promise<boolean> => {
  const ride = await loadRideForCancellation(rideId);
  assertDriverMissing(ride);
  if (await findExisting(rideId, 'DRIVER_NO_SHOW', ride.driverProfileId!)) return false;
  const waiting = await requireWaiting(ride, 'DRIVER_NO_SHOW', ride.assignedAt, new Date());
  notifyForReview(await createDriverReport(ride, waiting, { reportedBy: null }));
  return true;
};

/** §16.2: the start of the waiting period, once, from the authoritative arrival. */
const recordWaitingStarted = async (rideId: string): Promise<boolean> => {
  const ride = await prisma.ride.findUnique({ where: { id: rideId } });
  if (!ride?.arrivedAt || canonicalRideStatus(ride.status) !== 'DRIVER_ARRIVED') return false;
  const policy = await CancellationPolicyService.resolve(prisma, {
    source: 'DRIVER',
    scenario: 'CUSTOMER_NO_SHOW',
    ride,
    at: new Date(),
  });
  const endsAt = waitingEndsAt(ride.arrivedAt, policy?.waitingPeriodSeconds ?? null);
  return prisma.$transaction((tx) =>
    recordCancellationHistory(tx, {
      rideId,
      action: 'WAITING_PERIOD_STARTED',
      actor: SYSTEM_ACTOR,
      metadata: {
        waitingStartedAt: ride.arrivedAt!.toISOString(),
        waitingEndsAt: endsAt?.toISOString() ?? null,
        policyId: policy?.id ?? null,
        policyVersion: policy?.version ?? null,
      },
      idempotencyKey: `waiting-started:${rideId}:${ride.arrivedAt!.toISOString()}`,
    }),
  );
};

/** Takes back what a rejected Customer no-show cost: the fee, and what the policy kept. */
const undoCharges = async (
  tx: TransactionClient,
  actor: FinanceAdmin,
  noShow: RideNoShow,
  reason: string,
): Promise<Refund[]> => {
  if (noShow.noShowType !== 'CUSTOMER_NO_SHOW' || !noShow.cancellationId) return [];
  const fee = await tx.cancellationFee.findUnique({
    where: { cancellationId: noShow.cancellationId },
  });
  const reversed = fee
    ? (
        await CancellationService.adjustFeeInTx(
          tx,
          actor,
          noShow.cancellationId,
          ZERO,
          reason,
          PERMISSION.NO_SHOW_REVIEW,
        )
      ).refunds
    : [];
  await lockRideRefunds(tx, noShow.rideId);
  const position = await RefundEligibilityService.position(tx, noShow.rideId);
  if (!position || position.refundApplicable || position.available.isZero()) return reversed;
  const { refunds } = await RefundApprovalService.requestByAdmin(
    tx,
    actor,
    {
      rideId: noShow.rideId,
      amount: null,
      reason: 'DISPUTE_RESOLUTION',
      requestReference: `no-show-review:${noShow.id}`,
    },
    reason,
  );
  return [...reversed, ...refunds];
};

const review = async (
  actor: FinanceAdmin,
  noShowId: string,
  { decision, reason }: NoShowReviewBody,
): Promise<{ noShow: RideNoShow; refunds: Refund[] }> => {
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "ride_no_shows" WHERE "id" = ${noShowId} FOR UPDATE`;
    const before = await tx.rideNoShow.findUnique({ where: { id: noShowId } });
    if (!before) throw CancellationRefundErrors.noShowNotFound();
    if (before.status !== 'RECORDED') throw CancellationRefundErrors.noShowReviewed();
    const status = decision === 'CONFIRM' ? 'CONFIRMED' : 'REJECTED';
    const noShow = await tx.rideNoShow.update({
      where: { id: noShowId },
      data: {
        status,
        reviewedBy: actor.userId,
        reviewedAt: new Date(),
        reviewReason: reason,
      },
    });
    await recordCancellationHistory(tx, {
      rideId: noShow.rideId,
      cancellationId: noShow.cancellationId,
      action: 'NO_SHOW_REVIEWED',
      previousStatus: before.status,
      newStatus: status,
      actor,
      reason,
      metadata: { noShowId },
    });
    await AdminAuditService.record(tx, {
      actor: { type: actor.role, userId: actor.userId, sessionId: actor.sessionId ?? null },
      module: 'cancellation-refund',
      eventType: 'no_show.reviewed',
      action: decision === 'CONFIRM' ? 'APPROVE' : 'REJECT',
      resourceType: 'RIDE_NO_SHOW',
      resourceId: noShowId,
      permissionCode: PERMISSION.NO_SHOW_REVIEW,
      reason,
      changedFields: ['status'],
      before: { status: before.status },
      after: { status },
      requestId: actor.requestId ?? null,
    });
    const refunds = decision === 'REJECT' ? await undoCharges(tx, actor, noShow, reason) : [];
    return { noShow, refunds };
  });
  const { customer, driver } = await ridePeople(result.noShow.rideId);
  notifyUsers(
    [customer, driver],
    'No-show reviewed',
    decision === 'CONFIRM' ? 'The no-show was confirmed.' : 'The no-show was not confirmed.',
    { rideId: result.noShow.rideId, noShowId, status: result.noShow.status },
  );
  result.refunds.forEach((refund) => announceRefund(refund.id));
  return result;
};

export const NoShowService = {
  reportCustomer,
  reportDriver,
  detectDriver,
  recordWaitingStarted,
  review,
};
