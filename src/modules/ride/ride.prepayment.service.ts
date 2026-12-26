import type { PaymentStatus } from '@prisma/client';
import prisma from '../../config/db';
import { CancellationRecorder } from '../cancellation-refund/cancellation.recorder';
import { startDispatchForRide } from '../dispatch/dispatch.orchestrator.service';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { PromotionService } from '../promotion/promotion.service';
import { WalletPaymentService } from '../wallet/wallet.payment.service';
import { loadRideConfig } from './ride.config';
import { enqueueRideEvent, flushRideEvents } from './ride.events';
import { transitionRide } from './ride.lifecycle.service';
import { logRide } from './ride.observability';
import { isRidePrepaid } from './ride.prepayment';

/** A booked Ride waits in REQUESTED until it is paid for; this moves it on, one way or the other. */

/** The provider may still confirm these, so the Ride is not given up on yet. */
const PAYMENT_IN_FLIGHT: PaymentStatus[] = ['INITIATED', 'PROCESSING', 'REQUIRES_ACTION'];

const UNPAID_REASON = 'PAYMENT_NOT_RECEIVED: the ride was not paid for in time';
const BATCH_SIZE = 100;

const errorText = (err: unknown): string =>
  err instanceof Error ? err.message.slice(0, 200) : 'unknown';

/** Idempotent. True when this call started the Driver search. */
const startSearchForPaidRide = async (rideId: string): Promise<boolean> => {
  const started = await prisma.$transaction(async (tx) => {
    const ride = await tx.ride.findUnique({
      where: { id: rideId },
      include: { customerProfile: { select: { userId: true } } },
    });
    if (!ride || ride.isDeleted || ride.status !== 'REQUESTED' || ride.driverProfileId) return null;
    if (!(await isRidePrepaid(tx, rideId))) return null;
    const transition = await transitionRide({
      tx,
      ride,
      action: 'START_SEARCH',
      actor: { id: null, role: 'SYSTEM' },
      source: 'SYSTEM',
      reason: 'Payment confirmed; driver search started',
      idempotent: true,
    });
    if (!transition.changed) return null;
    await enqueueRideEvent(tx, {
      rideId,
      eventType: 'RIDE_SEARCH_STARTED',
      payload: {
        rideId,
        rideReference: ride.rideReference,
        vehicleType: ride.vehicleType,
        pickup: { lat: ride.pickupLatitude, lng: ride.pickupLongitude },
      },
    });
    return ride;
  });
  if (!started) return false;

  try {
    await startDispatchForRide(rideId);
  } catch (err) {
    // The Ride is committed in SEARCHING; dispatch recovery resumes it from the outbox.
    logRide('error', {
      operation: 'dispatch',
      rideId,
      code: 'DISPATCH_INTEGRATION_FAILED',
      metadata: { message: errorText(err) },
    });
  }
  void NotificationService.dispatch(
    {
      userId: started.customerProfile.userId,
      type: 'RIDE_UPDATE',
      title: Number(started.estimatedFare) === 0 ? 'Ride confirmed' : 'Payment received',
      message: 'We are looking for an available driver near your pickup location.',
      data: { rideId, status: 'SEARCHING' },
    },
    ['IN_APP', 'WEBSOCKET', 'PUSH'],
  ).catch(logNotificationFailure('ride-requested'));
  await flushRideEvents(rideId);
  return true;
};

const cancelUnpaidRide = async (rideId: string, now: Date): Promise<boolean> => {
  const cancelled = await prisma.$transaction(async (tx) => {
    const ride = await tx.ride.findUnique({
      where: { id: rideId },
      include: { customerProfile: { select: { userId: true } } },
    });
    if (!ride || ride.status !== 'REQUESTED' || ride.driverProfileId) return null;
    if (await isRidePrepaid(tx, rideId)) return null;
    const { ride: updated } = await transitionRide({
      tx,
      ride,
      action: 'CANCEL',
      actor: { id: null, role: 'SYSTEM' },
      source: 'SCHEDULER',
      reason: UNPAID_REASON,
      data: { cancelledAt: now, cancellationReason: UNPAID_REASON, promoDiscount: 0 },
    });
    await PromotionService.releaseRidePromo(tx, rideId);
    await enqueueRideEvent(tx, {
      rideId,
      eventType: 'RIDE_CANCELLED',
      payload: {
        rideId,
        previousStatus: 'REQUESTED',
        cancelledBy: null,
        cancelledByRole: 'SYSTEM',
        actorType: 'SYSTEM',
        reason: UNPAID_REASON,
        refundRequested: false,
        stoppedDispatch: false,
      },
    });
    await CancellationRecorder.recordSystemInTx(tx, {
      ride: updated,
      previousStatus: ride.status,
      reasonCode: 'PAYMENT_FAILED',
      description: UNPAID_REASON,
      at: now,
    });
    return ride;
  });
  if (!cancelled) return false;

  // The wallet part of a split payment whose card part never went through.
  await WalletPaymentService.onExternalFailed(rideId, 'RIDE_PAYMENT_TIMEOUT');
  void NotificationService.dispatch({
    userId: cancelled.customerProfile.userId,
    type: 'RIDE_CANCELLED',
    title: 'Ride cancelled',
    message: 'Your ride was cancelled because the payment was not completed.',
    data: { rideId, status: 'CANCELLED' },
  }).catch(logNotificationFailure('ride-unpaid'));
  await flushRideEvents(rideId);
  return true;
};

/**
 * Safety net for the payment events: starts the search for paid Rides still waiting, and cancels
 * those left unpaid for longer than the dispatch expiry time.
 */
const settleAwaitingPayment = async (now = new Date()): Promise<string[]> => {
  const { dispatchExpiryMinutes } = await loadRideConfig();
  const cutoff = now.getTime() - dispatchExpiryMinutes * 60_000;
  const rides = await prisma.ride.findMany({
    where: { status: 'REQUESTED', driverProfileId: null, isDeleted: false },
    orderBy: { requestedAt: 'asc' },
    take: BATCH_SIZE,
    select: { id: true, requestedAt: true, payment: { select: { status: true } } },
  });
  const settled: string[] = [];
  for (const ride of rides) {
    try {
      if (await startSearchForPaidRide(ride.id)) {
        settled.push(ride.id);
      } else if (
        ride.requestedAt.getTime() <= cutoff &&
        !(ride.payment && PAYMENT_IN_FLIGHT.includes(ride.payment.status)) &&
        (await cancelUnpaidRide(ride.id, now))
      ) {
        settled.push(ride.id);
      }
    } catch (err) {
      logRide('error', {
        operation: 'maintenance:awaiting_payment',
        rideId: ride.id,
        metadata: { message: errorText(err) },
      });
    }
  }
  return settled;
};

/** `payment.authorized`, `payment.captured` and `payment.succeeded`. */
const onPaymentSecured = async (payload: Record<string, unknown>): Promise<void> => {
  if (typeof payload.rideId === 'string') await startSearchForPaidRide(payload.rideId);
};

export const RidePrepaymentService = {
  startSearchForPaidRide,
  settleAwaitingPayment,
  onPaymentSecured,
};
