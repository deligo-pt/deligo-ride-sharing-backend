import { Prisma, type Ride } from '@prisma/client';
import prisma from '../../config/db';
import { PricingService } from './pricing.service';
import type { FareBreakdown } from './pricing.interface';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { EligibilityService } from '../driver/eligibility.service';
import { ReferralService } from '../referral/referral.service';
import { ReceiptService } from './receipt.service';
import { RideErrors } from './ride.errors';
import { enqueueRideEvent, flushRideEvents } from './ride.events';
import { transitionRide } from './ride.lifecycle.service';
import { closeActiveRideAssignment } from './ride.assignment.service';
import { canonicalRideStatus } from './ride.constant';
import { RideMetrics, logRide } from './ride.observability';

/**
 * Driver-side Ride operations: arriving, arrived, start, complete.
 *
 * Every method:
 *  - proves the authenticated Driver is the Ride's assigned Driver;
 *  - validates the current status (the lifecycle matrix is the final authority);
 *  - writes the status history and the outbox event in the same transaction;
 *  - emits the real-time/notification update after the commit.
 *
 * Completion is idempotent and payment-decoupled: the Ride becomes COMPLETED even if the payment
 * row or a notification fails, and repeated calls never duplicate history, events or payments.
 */

interface DriverLocation {
  lat?: number;
  lng?: number;
}

const assignedRide = async (
  driverUserId: string,
  rideId: string,
): Promise<{
  ride: Ride & {
    customerProfile: { id: string; userId: string };
    driverProfile: { id: string; userId: string } | null;
  };
  driverProfileId: string;
}> => {
  const driverProfile = await prisma.driverProfile.findUnique({
    where: { userId: driverUserId },
    select: { id: true, user: { select: { status: true, isDeleted: true } } },
  });
  if (!driverProfile) {
    throw RideErrors.driverNotAssigned();
  }
  // An already-assigned Ride continues through its lifecycle even if the Driver's standing
  // changed (eligibility revocation, suspension): only a deleted account is refused here. New
  // assignments are still gated by EligibilityService and an ACTIVE account.
  if (driverProfile.user.isDeleted) {
    throw RideErrors.accessDenied('Your driver account is not active.');
  }

  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    include: {
      customerProfile: { select: { id: true, userId: true } },
      driverProfile: { select: { id: true, userId: true } },
    },
  });

  if (!ride || ride.isDeleted) throw RideErrors.notFound(rideId);
  if (ride.driverProfileId !== driverProfile.id) throw RideErrors.driverNotAssigned();
  if (!ride.driverProfile) throw RideErrors.driverNotAssigned();

  return { ride, driverProfileId: driverProfile.id };
};

const notifyCustomer = (
  userId: string,
  title: string,
  message: string,
  data: Record<string, unknown>,
  context: string,
): void => {
  void NotificationService.dispatch(
    {
      userId,
      type: 'RIDE_UPDATE',
      title,
      message,
      data,
    },
    ['IN_APP', 'WEBSOCKET', 'PUSH'],
  ).catch((err: unknown) => {
    RideMetrics.increment('downstreamFailures');
    logNotificationFailure(context)(err);
  });
};

const emitRideStatus = (ride: Ride, updatedBy: 'DRIVER' | 'CUSTOMER' | 'ADMIN' | 'SYSTEM'): void =>
  NotificationService.emitRideStatus({
    rideId: ride.id,
    status: ride.status,
    updatedBy,
  });

const requireStatus = (ride: Ride, allowed: readonly Ride['status'][], operation: string): void => {
  if (!allowed.includes(ride.status)) throw RideErrors.invalidStatus(ride.status, operation);
};

export const markDriverArriving = async (input: {
  driverUserId: string;
  rideId: string;
  location?: DriverLocation;
  correlationId?: string;
}): Promise<Ride> => {
  const { ride } = await assignedRide(input.driverUserId, input.rideId);

  if (canonicalRideStatus(ride.status) === 'DRIVER_ASSIGNED') {
    const updated = await prisma.$transaction(async (tx) => {
      const result = await transitionRide({
        tx,
        ride,
        action: 'DRIVER_ARRIVING',
        actor: { id: input.driverUserId, role: 'DRIVER' },
        source: 'DRIVER_APP',
        reason: 'Driver started travelling to the pickup location',
        metadata: input.location
          ? { location: { lat: input.location.lat ?? null, lng: input.location.lng ?? null } }
          : undefined,
        correlationId: input.correlationId,
      });

      if (result.changed) {
        await enqueueRideEvent(tx, {
          rideId: ride.id,
          eventType: 'RIDE_DRIVER_ARRIVING',
          payload: {
            rideId: ride.id,
            rideReference: ride.rideReference,
            driverProfileId: ride.driverProfileId,
            ...(input.location
              ? { location: { lat: input.location.lat ?? null, lng: input.location.lng ?? null } }
              : {}),
          },
        });
      }
      return result;
    });

    if (!updated.changed) return updated.ride;
    emitRideStatus(updated.ride, 'DRIVER');
    notifyCustomer(
      ride.customerProfile.userId,
      'Driver on the way',
      'Your driver is travelling to the pickup location.',
      { rideId: ride.id, status: updated.ride.status },
      'ride-driver-arriving',
    );
    await flushRideEvents(ride.id);
    return updated.ride;
  }

  // Already arriving/arrived: this is a harmless duplicate, not a second transition.
  if (canonicalRideStatus(ride.status) === 'DRIVER_ARRIVING') return ride;
  requireStatus(
    ride,
    ['DRIVER_ASSIGNED', 'ACCEPTED', 'DRIVER_ARRIVING'],
    'mark the driver as arriving',
  );
  return ride;
};

export const markDriverArrived = async (input: {
  driverUserId: string;
  rideId: string;
  location?: DriverLocation;
  correlationId?: string;
}): Promise<Ride> => {
  const { ride } = await assignedRide(input.driverUserId, input.rideId);
  const status = canonicalRideStatus(ride.status);

  if (status === 'DRIVER_ARRIVED') return ride;
  if (status !== 'DRIVER_ASSIGNED' && status !== 'DRIVER_ARRIVING') {
    requireStatus(ride, ['DRIVER_ASSIGNED', 'ACCEPTED', 'DRIVER_ARRIVING'], 'confirm arrival');
  }

  const result = await prisma.$transaction(async (tx) => {
    const transition = await transitionRide({
      tx,
      ride,
      action: 'DRIVER_ARRIVED',
      actor: { id: input.driverUserId, role: 'DRIVER' },
      source: 'DRIVER_APP',
      reason: 'Driver confirmed arrival at the pickup location',
      metadata: input.location
        ? { location: { lat: input.location.lat ?? null, lng: input.location.lng ?? null } }
        : undefined,
      correlationId: input.correlationId,
    });

    if (transition.changed) {
      await enqueueRideEvent(tx, {
        rideId: ride.id,
        eventType: 'RIDE_DRIVER_ARRIVED',
        payload: {
          rideId: ride.id,
          rideReference: ride.rideReference,
          arrivedAt: transition.ride.arrivedAt?.toISOString() ?? new Date().toISOString(),
          ...(input.location
            ? { location: { lat: input.location.lat ?? null, lng: input.location.lng ?? null } }
            : {}),
        },
      });
    }
    return transition;
  });

  if (result.changed) {
    emitRideStatus(result.ride, 'DRIVER');
    notifyCustomer(
      ride.customerProfile.userId,
      'Your driver has arrived',
      'Your driver is waiting at the pickup location.',
      { rideId: ride.id, status: result.ride.status },
      'ride-driver-arrived',
    );
    await flushRideEvents(ride.id);
  }
  return result.ride;
};

export const startRide = async (input: {
  driverUserId: string;
  rideId: string;
  location?: DriverLocation;
  correlationId?: string;
}): Promise<{ ride: Ride; alreadyStarted: boolean }> => {
  const { ride } = await assignedRide(input.driverUserId, input.rideId);
  const status = canonicalRideStatus(ride.status);

  if (status === 'IN_PROGRESS') {
    throw RideErrors.alreadyStarted();
  }
  if (status !== 'DRIVER_ARRIVED') {
    requireStatus(ride, ['DRIVER_ARRIVED'], 'start');
  }

  const result = await prisma.$transaction(async (tx) => {
    const transition = await transitionRide({
      tx,
      ride,
      action: 'START',
      actor: { id: input.driverUserId, role: 'DRIVER' },
      source: 'DRIVER_APP',
      reason: 'Driver started the ride',
      metadata: input.location
        ? { startLocation: { lat: input.location.lat ?? null, lng: input.location.lng ?? null } }
        : undefined,
      correlationId: input.correlationId,
    });

    if (transition.changed) {
      await enqueueRideEvent(tx, {
        rideId: ride.id,
        eventType: 'RIDE_STARTED',
        payload: {
          rideId: ride.id,
          rideReference: ride.rideReference,
          driverProfileId: ride.driverProfileId,
          startedAt: transition.ride.startedAt?.toISOString() ?? new Date().toISOString(),
          ...(input.location
            ? {
                startLocation: { lat: input.location.lat ?? null, lng: input.location.lng ?? null },
              }
            : {}),
        },
      });
    }
    return transition;
  });

  if (result.changed) {
    emitRideStatus(result.ride, 'DRIVER');
    notifyCustomer(
      ride.customerProfile.userId,
      'Trip started',
      'Your trip is now in progress.',
      { rideId: ride.id, status: result.ride.status },
      'ride-started',
    );
    await flushRideEvents(ride.id);
  }

  return { ride: result.ride, alreadyStarted: false };
};

export interface CompleteRideInput {
  driverUserId: string;
  rideId: string;
  finalDistanceKm?: number;
  finalDurationMinutes?: number;
  actualDistanceKm?: number;
  actualDurationMinutes?: number;
  tolls?: number;
  waitingTimeMinutes?: number;
  endLocation?: DriverLocation;
  correlationId?: string;
}

export interface CompleteRideResult {
  ride: Ride;
  fareBreakdown: FareBreakdown | Prisma.JsonValue | null;
  alreadyCompleted: boolean;
}

const jsonValue = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

export const completeRide = async (input: CompleteRideInput): Promise<CompleteRideResult> => {
  // An already-running ride must be completable even if the Driver's account was suspended in the
  // meantime: the platform finishes the trip and closes it, it does not strand the customer.
  const { ride, driverProfileId } = await assignedRide(input.driverUserId, input.rideId);
  const status = canonicalRideStatus(ride.status);

  if (status === 'COMPLETED') {
    return {
      ride,
      fareBreakdown: ride.finalFareBreakdown ?? null,
      alreadyCompleted: true,
    };
  }
  if (status !== 'IN_PROGRESS') {
    throw RideErrors.invalidStatus(ride.status, 'complete');
  }

  const distanceKm =
    input.actualDistanceKm ??
    input.finalDistanceKm ??
    ride.distanceKm ??
    ride.estimatedDistance ??
    0;
  const durationMinutes =
    input.actualDurationMinutes ??
    input.finalDurationMinutes ??
    ride.durationMinutes ??
    ride.estimatedDuration ??
    0;

  const fareBreakdown = await PricingService.calculateFinalFare(
    ride.vehicleType,
    distanceKm,
    durationMinutes,
    {
      tolls: input.tolls,
      waitingTimeMinutes: input.waitingTimeMinutes,
      zoneSurcharges: PricingService.parseZoneSurcharges(ride.zoneSurcharges),
      redeemedPromo: await prisma.promoCode.findUnique({ where: { id: ride.promoCodeId ?? '' } }),
    },
  );

  let completed: {
    ride: Ride;
    standing: Awaited<ReturnType<typeof EligibilityService.resumeAvailabilityAfterRide>>;
    qualifiedReferralIds: string[];
  };
  try {
    completed = await prisma.$transaction(async (tx) => {
      await transitionRide({
        tx,
        ride,
        action: 'COMPLETE',
        actor: { id: input.driverUserId, role: 'DRIVER' },
        source: 'DRIVER_APP',
        reason: 'Driver completed the ride at the destination',
        metadata: input.endLocation
          ? {
              endLocation: {
                lat: input.endLocation.lat ?? null,
                lng: input.endLocation.lng ?? null,
              },
            }
          : undefined,
        correlationId: input.correlationId,
        data: {
          finalFare: fareBreakdown.grandTotal,
          promoDiscount: fareBreakdown.discountAmount,
          distanceKm: fareBreakdown.distanceKm,
          durationMinutes: fareBreakdown.estimatedDurationMinutes,
          finalFareBreakdown: jsonValue(fareBreakdown),
          ratingEligible: true,
        },
      });

      await closeActiveRideAssignment(tx, ride.id, 'Ride completed');

      if (ride.promoCodeId) {
        await tx.promoUsage.updateMany({
          where: { rideId: ride.id },
          data: { discountApplied: fareBreakdown.discountAmount },
        });
      }

      await tx.driverProfile.update({
        where: { id: driverProfileId },
        data: { totalRides: { increment: 1 } },
      });
      const standing = await EligibilityService.resumeAvailabilityAfterRide(
        tx,
        input.driverUserId,
        driverProfileId,
      );
      await tx.customerProfile.update({
        where: { id: ride.customerProfile.id },
        data: { totalRides: { increment: 1 } },
      });

      const completedRide = await tx.ride.findUniqueOrThrow({ where: { id: ride.id } });
      const qualifiedReferralIds = await ReferralService.qualifyWithoutBlocking(tx, {
        rideId: ride.id,
        customerUserId: ride.customerProfile.userId,
        driverUserId: input.driverUserId,
        finalFare: completedRide.finalFare,
      });

      await enqueueRideEvent(tx, {
        rideId: ride.id,
        eventType: 'RIDE_COMPLETED',
        payload: {
          rideId: ride.id,
          rideReference: ride.rideReference,
          driverProfileId,
          customerProfileId: ride.customerProfile.id,
          finalFare: fareBreakdown.grandTotal,
          currency: ride.currency,
          distanceKm: fareBreakdown.distanceKm,
          durationMinutes: fareBreakdown.estimatedDurationMinutes,
          completedAt: completedRide.completedAt?.toISOString() ?? new Date().toISOString(),
          paymentStatus: 'PENDING',
          earningsTrigger: true,
        },
      });

      return { ride: completedRide, standing, qualifiedReferralIds };
    });
  } catch (err) {
    RideMetrics.increment('completionFailures');
    throw err;
  }

  await EligibilityService.observe([completed.standing], 'RIDE_CLOSED');
  if (completed.qualifiedReferralIds.length > 0) {
    try {
      await ReferralService.rewardMany(completed.qualifiedReferralIds);
    } catch (err) {
      // The ride is already COMPLETED; the referral sweep retries the payout later.
      RideMetrics.increment('downstreamFailures');
      logRide('error', {
        operation: 'complete:referral',
        rideId: ride.id,
        rideReference: ride.rideReference,
        code: 'REFERRAL_REWARD_FAILED',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
    }
  }

  // Payment settlement belongs to Part 17. Completion only publishes the RIDE_COMPLETED event
  // (paymentStatus: PENDING); no payment row is written here, so a payment failure can never roll
  // back a COMPLETED ride.
  void ReceiptService.generateAndSendReceipt(ride.id);
  emitRideStatus(completed.ride, 'DRIVER');
  notifyCustomer(
    ride.customerProfile.userId,
    'Trip completed',
    'You have reached your destination. Thanks for riding with Deligo!',
    { rideId: ride.id, status: 'COMPLETED' },
    'ride-completed',
  );

  await flushRideEvents(ride.id);

  logRide('info', {
    operation: 'complete',
    rideId: ride.id,
    rideReference: ride.rideReference,
    correlationId: input.correlationId,
    actorId: input.driverUserId,
    actorRole: 'DRIVER',
    previousStatus: ride.status,
    newStatus: 'COMPLETED',
  });

  return { ride: completed.ride, fareBreakdown, alreadyCompleted: false };
};
