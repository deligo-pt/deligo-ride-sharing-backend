import type { CancellationPolicyScenario, Ride, UserRole } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { isAdminRole } from '../../utils/roles';
import { ForbiddenError } from '../../utils/errors';
import { PromotionService } from '../promotion/promotion.service';
import { EligibilityService } from '../driver/eligibility.service';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import type { RideTransitionActor } from './ride.lifecycle.service';
import { transitionRide } from './ride.lifecycle.service';
import { closeActiveRideAssignment } from './ride.assignment.service';
import { canonicalRideStatus } from './ride.constant';
import { RideErrors } from './ride.errors';
import { enqueueRideEvent, flushRideEvents } from './ride.events';
import { recordRideAudit } from './ride.audit';
import { logRide } from './ride.observability';
import { syncDispatchCancellationInTx } from '../dispatch/dispatch.sync.service';
import { cleanupRedisForRideOffers } from '../dispatch/dispatch.sync.service';
import { driverUserId } from '../driver/driver.identity';
import {
  CancellationRecorder,
  type CancellationRequest,
} from '../cancellation-refund/cancellation.recorder';
import { OTHER_REASON } from '../cancellation-refund/cancellation-refund.constant';
import { CancellationReasonService } from '../cancellation-refund/reason.service';

/**
 * Part 13 §9 — multi-actor cancellation coordination.
 *
 * Ride Management owns the orchestration, authorization and status transition. The business record,
 * fee and refund belong to Part 21: its recorder writes the cancellation in the same transaction,
 * and the `ride.cancelled` contract starts the financial settlement.
 */

export type RideCancellationActor = 'CUSTOMER' | 'DRIVER' | 'ADMIN';

export interface CancelRideInput {
  rideId: string;
  actor: RideTransitionActor;
  actorType: RideCancellationActor;
  /** Free text. Optional when `reasonCode` says enough. */
  reason?: string;
  reasonCode?: string;
  scenario?: CancellationPolicyScenario;
  /** Set when an administrator approved a cancellation that was waiting for review. */
  approved?: { cancellationId: string; authorizedBy: string };
  note?: string;
  cancellationFeeReference?: string;
  ipAddress?: string;
  userAgent?: string;
  correlationId?: string;
}

/** Present only when an approved exceptional termination carries the cancellation out (ADR-015). */
export interface ExceptionalTermination {
  approvalId: string;
  requestedByUserId: string | null;
}

export interface CancelRideResult {
  ride: Ride;
  alreadyCancelled: boolean;
  /** The policy needs an administrator: the Ride is unchanged until then. */
  pendingApproval: boolean;
  previousStatus: Ride['status'] | null;
}

const NO_REASON = 'No reason was given';
const INTERNAL_REASON = 'Cancelled by support';

/** What the Ride shows everyone. A restricted reason stays in the Part 21 record (§25.1). */
const reasonTextOf = ({ reason, reasonCode }: CancelRideInput): string =>
  reasonCode && CancellationReasonService.publicReason(reasonCode) === null
    ? INTERNAL_REASON
    : reason?.trim() || reasonCode || NO_REASON;

const cancellationRequest = (ride: Ride, input: CancelRideInput): CancellationRequest => {
  const text = input.reason?.trim() || null;
  return {
    ride,
    source: input.actorType,
    scenario: input.scenario,
    actor: { userId: input.actor.id, role: input.actor.role },
    reasonCode: input.reasonCode ?? OTHER_REASON,
    description: text === input.reasonCode ? null : text,
    internalNote: input.note ?? null,
  };
};

const customerCancellable = (status: Ride['status']): boolean => {
  // ADR-015: a Customer cannot cancel a Ride once it is IN_PROGRESS.
  const canonical = canonicalRideStatus(status);
  return [
    'SCHEDULED',
    'REQUESTED',
    'SEARCHING',
    'DRIVER_ASSIGNED',
    'DRIVER_ARRIVING',
    'DRIVER_ARRIVED',
  ].includes(canonical);
};

const driverCancellable = (status: Ride['status']): boolean =>
  ['DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'ACCEPTED'].includes(
    canonicalRideStatus(status),
  );

const adminCancellable = (status: Ride['status']): boolean =>
  !['COMPLETED', 'CANCELLED', 'NO_DRIVER_FOUND', 'EXPIRED'].includes(canonicalRideStatus(status));

const assertMayCancel = (ride: Ride, input: CancelRideInput): void => {
  if (input.actorType === 'CUSTOMER') {
    if (!customerCancellable(ride.status)) {
      throw RideErrors.cancellationNotAllowed(
        `A customer cannot cancel a ride in status ${ride.status}.`,
      );
    }
    return;
  }

  if (input.actorType === 'DRIVER') {
    if (!driverCancellable(ride.status)) {
      throw RideErrors.cancellationNotAllowed(
        `A driver cannot cancel a ride in status ${ride.status}.`,
      );
    }
    return;
  }

  if (!isAdminRole(input.actor.role)) {
    throw new ForbiddenError('Administrator access is required to cancel this ride.');
  }
  if (!adminCancellable(ride.status)) {
    throw RideErrors.cancellationNotAllowed(`A ride in status ${ride.status} cannot be cancelled.`);
  }
  const underWay =
    canonicalRideStatus(ride.status) === 'IN_PROGRESS' ||
    (canonicalRideStatus(ride.status) === 'EMERGENCY' && ride.startedAt !== null);
  if (underWay) {
    throw RideErrors.cancellationNotAllowed(
      'A ride in progress ends only through the exceptional termination, which needs a second ' +
        'administrator.',
    );
  }
};

export const loadRideForCancellation = async (rideId: string) => {
  const ride = await prisma.ride.findFirst({
    where: { id: rideId, isDeleted: false },
    include: {
      customerProfile: { select: { id: true, userId: true } },
      driverProfile: { select: { id: true, userId: true } },
    },
  });
  if (!ride) throw RideErrors.notFound(rideId);
  return ride;
};

type CancellableRide = Awaited<ReturnType<typeof loadRideForCancellation>>;

/** The cancellation itself. Everything in it commits with the caller's transaction. */
export const cancelRideInTx = async (
  tx: TransactionClient,
  ride: CancellableRide,
  input: CancelRideInput,
  exceptional?: ExceptionalTermination,
) => {
  const reason = reasonTextOf(input);
  const source =
    input.actorType === 'ADMIN'
      ? 'ADMIN_API'
      : input.actorType === 'DRIVER'
        ? 'DRIVER_APP'
        : 'CUSTOMER_APP';

  const transition = await transitionRide({
    tx,
    ride,
    action: 'CANCEL',
    actor: input.actor,
    source,
    reason,
    exceptional: exceptional !== undefined,
    correlationId: input.correlationId,
    metadata: {
      note: input.note ?? null,
      exceptional: exceptional !== undefined,
      approvalId: exceptional?.approvalId ?? null,
      requestedByUserId: exceptional?.requestedByUserId ?? null,
    },
    data: {
      cancelledById: input.actor.id,
      cancelledByRole:
        input.actor.role === 'SYSTEM' || input.actor.role === 'DISPATCH'
          ? null
          : input.actor.role,
      cancellationReason: reason,
      cancellationNote: input.note ?? null,
      cancellationFeeReference: input.cancellationFeeReference ?? null,
    },
  });

  const { fee, cancellation } = await CancellationRecorder.recordInTx(tx, {
    ...cancellationRequest(transition.ride, input),
    scenario: exceptional ? 'EMERGENCY_TERMINATION' : input.scenario,
    approved: input.approved,
    approvalReference: exceptional?.approvalId ?? null,
    previousStatus: ride.status,
    correlationId: input.correlationId ?? null,
  });
  const cancellationFeeReference =
    input.cancellationFeeReference ?? (fee?.feeAmount.isZero() === false ? fee.id : null);
  if (cancellationFeeReference !== transition.ride.cancellationFeeReference) {
    await tx.ride.update({ where: { id: ride.id }, data: { cancellationFeeReference } });
  }

  // Part 13 §9.3 — write the Admin audit row immediately after the guarded transition, before
  // any availability/Redis side effect. A failure rolls the whole cancellation back.
  if (input.actorType === 'ADMIN') {
    await recordRideAudit(tx, {
      actorId: input.actor.id,
      actorRole: input.actor.role as UserRole,
      action: 'RIDE_CANCELLED',
      resourceId: ride.id,
      rideId: ride.id,
      description: reason,
      before: { status: ride.status },
      after: { status: 'CANCELLED' },
      metadata: {
        note: input.note ?? null,
        exceptional: exceptional !== undefined,
        approvalId: exceptional?.approvalId ?? null,
        cancellationId: cancellation.id,
        cancellationFeeReference,
      },
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
    });
  }

  await closeActiveRideAssignment(tx, ride.id, `Ride cancelled: ${reason}`);
  await PromotionService.releaseRidePromo(tx, ride.id);

  // Part 13 §9.4 + Part 14 §10 — stop dispatch completely: every outstanding offer is withdrawn
  // and every active DispatchSession is cancelled in the same transaction as the Ride
  // cancellation. A stale client cannot accept the offer afterwards.
  const dispatchSync = await syncDispatchCancellationInTx(tx, {
    rideId: ride.id,
    reason,
    actorId: input.actor.id,
    actorRole: input.actor.role,
    correlationId: input.correlationId ?? null,
  });
  const outstandingOffers = dispatchSync.outstandingOffers.map((offer) => ({
    driverProfileId: offer.driverProfileId,
    driverProfile: { userId: offer.driverUserId },
    offerId: offer.offerId,
  }));

  let standing: Awaited<ReturnType<typeof EligibilityService.resumeAvailabilityAfterRide>> | null =
    null;
  if (ride.driverProfile) {
    standing = await EligibilityService.resumeAvailabilityAfterRide(
      tx,
      driverUserId(ride.driverProfile),
      ride.driverProfile.id,
    );
  }

  await enqueueRideEvent(tx, {
    rideId: ride.id,
    eventType: 'RIDE_CANCELLED',
    payload: {
      rideId: ride.id,
      rideReference: ride.rideReference,
      previousStatus: ride.status,
      cancelledBy: input.actor.id,
      cancelledByRole: input.actor.role,
      actorType: input.actorType,
      terminationType: exceptional ? 'EXCEPTIONAL' : 'NORMAL',
      reason,
      cancellationId: cancellation.id,
      cancellationFeeReference,
      // Part 21 settles the payment when it receives this event.
      refundRequested: true,
      stoppedDispatch: true,
      withdrawnOfferDriverProfileIds: outstandingOffers.map((offer) => offer.driverProfileId),
      withdrawnOfferCount: outstandingOffers.length,
    },
  });

  return {
    ride: { ...transition.ride, cancellationFeeReference },
    cancellation,
    standing,
    offeredDrivers: outstandingOffers,
  };
};

export const cancelRide = async (request: CancelRideInput): Promise<CancelRideResult> => {
  const ride = await loadRideForCancellation(request.rideId);
  let input = request;

  // Resource-level ownership before any state decision.
  if (input.actorType === 'CUSTOMER' && ride.customerProfile.userId !== input.actor.id) {
    throw RideErrors.accessDenied();
  }
  if (input.actorType === 'DRIVER' && ride.driverProfile?.userId !== input.actor.id) {
    throw RideErrors.driverNotAssigned();
  }

  if (canonicalRideStatus(ride.status) === 'COMPLETED') {
    throw RideErrors.alreadyCompleted();
  }

  if (canonicalRideStatus(ride.status) === 'CANCELLED') {
    // Idempotent duplicate: the first cancellation's reason/actor is never overwritten.
    return { ride, alreadyCancelled: true, pendingApproval: false, previousStatus: null };
  }

  assertMayCancel(ride, input);
  if (!input.approved) {
    const reason = await CancellationReasonService.classify(input.actorType, input);
    input = { ...input, reasonCode: reason.code };
    if (await CancellationRecorder.authorize(cancellationRequest(ride, input))) {
      return { ride, alreadyCancelled: false, pendingApproval: true, previousStatus: ride.status };
    }
  }

  const result = await prisma.$transaction((tx) => cancelRideInTx(tx, ride, input));
  await afterRideCancelled(ride, input, result);

  return {
    ride: result.ride,
    alreadyCancelled: false,
    pendingApproval: false,
    previousStatus: ride.status,
  };
};

/** Redis, real-time and notification work that follows a committed cancellation. */
export const afterRideCancelled = async (
  ride: CancellableRide,
  input: CancelRideInput,
  result: Awaited<ReturnType<typeof cancelRideInTx>>,
): Promise<void> => {
  const reason = reasonTextOf(input);
  await cleanupRedisForRideOffers(
    ride.id,
    result.offeredDrivers.map((offer) => ({
      offerId: offer.offerId,
      driverProfileId: offer.driverProfileId,
    })),
  );

  if (result.standing) {
    await EligibilityService.observe([result.standing], 'RIDE_CLOSED');
  }

  NotificationService.emitRideStatus({
    rideId: ride.id,
    status: 'CANCELLED',
    updatedBy:
      input.actorType === 'ADMIN' ? 'ADMIN' : input.actorType === 'DRIVER' ? 'DRIVER' : 'CUSTOMER',
    reason,
  });

  // Notify everyone except the actor. Operators/Fleet Managers see the event through the normal
  // ride-read APIs, not as a personal notification.
  const recipients = new Set<string>();
  if (input.actorType !== 'CUSTOMER') recipients.add(ride.customerProfile.userId);
  if (ride.driverProfile && input.actorType !== 'DRIVER') {
    recipients.add(driverUserId(ride.driverProfile));
  }
  for (const userId of recipients) {
    void NotificationService.dispatch({
      userId,
      type: 'RIDE_CANCELLED',
      title: 'Ride cancelled',
      message:
        input.actorType === 'ADMIN'
          ? `This ride was cancelled by support. Reason: ${reason}`
          : `The ride was cancelled. Reason: ${reason}`,
      data: { rideId: ride.id, status: 'CANCELLED' },
    }).catch(logNotificationFailure('ride-cancelled'));
  }

  // Drivers who still had an outstanding offer are told that it is no longer available. This is the
  // Part 14 dispatch/notification handoff; the reliable contract is the RIDE_CANCELLED outbox row.
  for (const offer of result.offeredDrivers) {
    const userId = offer.driverProfile.userId;
    if (userId === input.actor.id || recipients.has(userId)) continue;
    recipients.add(userId);
    void NotificationService.dispatch({
      userId,
      type: 'RIDE_CANCELLED',
      title: 'Ride no longer available',
      message: 'This ride was cancelled before you accepted it.',
      data: { rideId: ride.id, status: 'CANCELLED' },
    }).catch(logNotificationFailure('ride-offer-withdrawn'));
  }

  await flushRideEvents(ride.id);

  logRide('info', {
    operation: 'cancel',
    rideId: ride.id,
    rideReference: ride.rideReference,
    correlationId: input.correlationId,
    actorId: input.actor.id,
    actorRole: input.actor.role,
    previousStatus: ride.status,
    newStatus: 'CANCELLED',
    metadata: { actorType: input.actorType },
  });
};
