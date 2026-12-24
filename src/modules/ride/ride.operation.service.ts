import { Prisma, type Ride } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AppError } from '../../utils/errors';
import { PricingFinalFareService, type FinalFareRouting } from '../pricing/pricing.final.service';
import type { FareBreakdown } from './pricing.interface';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { EligibilityService } from '../driver/eligibility.service';
import { ReferralService } from '../referral/referral.service';
import { ReceiptService } from './receipt.service';
import { assertRidePrepaid } from './ride.prepayment';
import { RideErrors } from './ride.errors';
import { enqueueRideEvent, flushRideEvents } from './ride.events';
import { transitionRide, type RideTransitionActor } from './ride.lifecycle.service';
import { closeActiveRideAssignment } from './ride.assignment.service';
import { canonicalRideStatus } from './ride.constant';
import { loadLocationConfig } from '../location/location.config';
import { LocationGeofenceService } from '../location/location.geofence.service';
import { loadRideConfig, type RideRuntimeConfig } from './ride.config';
import { RideMetrics, logRide } from './ride.observability';
import { driverUser, driverUserId as userIdOfDriver } from '../driver/driver.identity';
import { DriverAccountReader } from '../driver/driver-account.reader';
import {
  assignedRideIneligibility,
  releaseRidesOfIneligibleDrivers,
} from './ride.suspension.service';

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
    driverProfile: {
      id: string;
      userId: string | null;
      currentLatitude: number | null;
      currentLongitude: number | null;
    } | null;
  };
  driverProfileId: string;
}> => {
  const driverProfile = await prisma.driverProfile.findUnique({
    where: { userId: driverUserId },
    select: {
      id: true,
      currentLatitude: true,
      currentLongitude: true,
      user: { select: { status: true, isDeleted: true } },
    },
  });
  if (!driverProfile) {
    throw RideErrors.driverNotAssigned();
  }
  // An already-assigned Ride continues through its lifecycle even if the Driver's standing
  // changed (eligibility revocation, suspension): only a deleted account is refused here. New
  // assignments are still gated by EligibilityService and an ACTIVE account.
  if (driverUser(driverProfile).isDeleted) {
    throw RideErrors.accessDenied('Your driver account is not active.');
  }

  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    include: {
      customerProfile: { select: { id: true, userId: true } },
      driverProfile: {
        select: { id: true, userId: true, currentLatitude: true, currentLongitude: true },
      },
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

interface ArrivalRide extends Ride {
  driverProfile: {
    currentLatitude: number | null;
    currentLongitude: number | null;
  } | null;
}

/**
 * Part 13 §7.1 + Part 15 §13 — arrival verification is delegated to Part 15. The optional point is
 * a legacy compatibility fallback only; when Part 15 holds a validated latest location that state
 * is authoritative and a stale/inaccurate state can never be bypassed by a submitted coordinate.
 */
const resolveArrivalLocation = (
  ride: ArrivalRide,
  location: DriverLocation | undefined,
): { lat: number; lng: number } | null => {
  const submitted =
    location?.lat !== undefined && location?.lng !== undefined
      ? { lat: location.lat, lng: location.lng }
      : null;
  const stored =
    ride.driverProfile?.currentLatitude !== null &&
    ride.driverProfile?.currentLatitude !== undefined &&
    ride.driverProfile?.currentLongitude !== null &&
    ride.driverProfile?.currentLongitude !== undefined
      ? {
          lat: ride.driverProfile.currentLatitude,
          lng: ride.driverProfile.currentLongitude,
        }
      : null;
  const point = submitted ?? stored;
  if (!point) return null;
  if (
    !Number.isFinite(point.lat) ||
    !Number.isFinite(point.lng) ||
    point.lat < -90 ||
    point.lat > 90 ||
    point.lng < -180 ||
    point.lng > 180
  ) {
    throw RideErrors.arrivalLocationInvalid();
  }
  return point;
};

interface ArrivalCheck {
  point: { lat: number; lng: number } | null;
  /** Kept in the Ride history. `verified` is true only for a position Part 15 tracked itself. */
  evidence: Prisma.InputJsonObject;
}

const verifyArrivalWithPart15 = async (
  ride: Ride,
  driverProfileId: string,
  point: { lat: number; lng: number } | null,
  rideConfig: RideRuntimeConfig,
): Promise<ArrivalCheck> => {
  const verification = await LocationGeofenceService.verifyPickupArrivalDetailed({
    driverProfileId,
    pickupLatitude: ride.pickupLatitude,
    pickupLongitude: ride.pickupLongitude,
    rideId: ride.id,
    fallbackLocation: point
      ? { lat: point.lat, lng: point.lng, accuracy: (await loadLocationConfig()).accuracyMaxMeters }
      : null,
  });
  if (!verification.verified) {
    if (verification.reason === 'OUTSIDE_GEOFENCE') {
      const distanceMeters = verification.distanceMeters ?? 0;
      throw RideErrors.driverNotAtPickup(distanceMeters / 1_000, verification.radiusMeters / 1_000);
    }
    if (verification.reason === 'LOCATION_UNAVAILABLE') {
      if (rideConfig.requireArrivalLocation) throw RideErrors.arrivalLocationRequired();
      return { point: null, evidence: { verified: false } };
    }
    // Stale or inaccurate GPS: Part 15 cannot verify the arrival.
    throw RideErrors.arrivalLocationInvalid();
  }
  const { tracked, distanceMeters, radiusMeters, verifiedAt } = verification;
  return { point, evidence: { verified: tracked, distanceMeters, radiusMeters, verifiedAt } };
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

  // Validate before the transaction: a far-away or unverifiable arrival must not write history,
  // change the status, publish an event or notify the Customer. Part 15 returns the verification
  // result; Part 13 alone decides the final status transition.
  const rideConfig = await loadRideConfig();
  const fallbackPoint = resolveArrivalLocation(ride, input.location);
  const { point: arrivalLocation, evidence } = await verifyArrivalWithPart15(
    ride,
    ride.driverProfileId!,
    fallbackPoint,
    rideConfig,
  );

  const result = await prisma.$transaction(async (tx) => {
    const transition = await transitionRide({
      tx,
      ride,
      action: 'DRIVER_ARRIVED',
      actor: { id: input.driverUserId, role: 'DRIVER' },
      source: 'DRIVER_APP',
      reason: 'Driver confirmed arrival at the pickup location',
      metadata: {
        ...(arrivalLocation && {
          location: { lat: arrivalLocation.lat, lng: arrivalLocation.lng },
        }),
        arrivalVerification: evidence,
      },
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
          ...(arrivalLocation
            ? { location: { lat: arrivalLocation.lat, lng: arrivalLocation.lng } }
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

  let ineligibility: string | null = null;
  const result = await prisma.$transaction(async (tx) => {
    // The Driver account is still active (Part 13 §7.2). Locked, so a suspension cannot slip in.
    await DriverAccountReader.assertCapability(ride.driverProfileId!, 'START_RIDE', tx, {
      lock: true,
    });
    // Part 13 §6.5: eligibility is read again at the last moment before the ride starts.
    ineligibility = await assignedRideIneligibility(tx, ride);
    if (ineligibility) return null;
    await assertRidePrepaid(tx, ride.id);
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

  if (!result) {
    // Nothing was written. The release runs outside that transaction; if it fails, the maintenance
    // job releases the ride, and the ride still cannot start.
    await releaseRidesOfIneligibleDrivers([ride.driverProfileId!]).catch((err: unknown) => {
      logRide('error', {
        operation: 'start:release_ineligible_driver',
        rideId: ride.id,
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : null },
      });
    });
    throw RideErrors.driverNotEligible([
      {
        code: ineligibility ?? 'DRIVER_NOT_ELIGIBLE',
        message: 'You are no longer eligible for this ride, so it cannot be started.',
      },
    ]);
  }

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

type CompletionHints = Pick<
  CompleteRideInput,
  | 'actualDistanceKm'
  | 'finalDistanceKm'
  | 'actualDurationMinutes'
  | 'finalDurationMinutes'
  | 'tolls'
  | 'waitingTimeMinutes'
>;

const mapTelemetryError = (error: unknown): never => {
  if (error instanceof AppError) {
    throw RideErrors.finalTelemetryInvalid(error.message, error.details);
  }
  throw error;
};

/**
 * Part 13 validates the completion telemetry through Part 16's authoritative hint validation.
 * The driver-submitted values are hints only and can never become the authoritative fare input.
 */
export const validateCompletionTelemetry = async (
  ride: Pick<Ride, 'estimatedDistance' | 'estimatedDuration'>,
  input: CompletionHints,
): Promise<void> => {
  try {
    await PricingFinalFareService.validateCompletionHints(ride, input);
  } catch (error) {
    mapTelemetryError(error);
  }
};

export type CompletionRide = Ride & {
  customerProfile: { id: string; userId: string };
  driverProfile: { id: string; userId: string | null } | null;
};

interface CompletedBy {
  actor: RideTransitionActor;
  source: 'DRIVER_APP' | 'ADMIN_API';
  reason: string;
  correlationId?: string;
  endLocation?: Prisma.InputJsonValue;
  /** Present only when an approved exceptional termination completes the ride (ADR-015). */
  exceptional?: { approvalId: string; requestedByUserId: string | null };
  /**
   * Fallback route fetched before the transaction opened. When absent (the approval executor
   * cannot prefetch), `allowInTransaction` lets the final fare call the routing provider itself.
   */
  routing?: FinalFareRouting;
}

/** The completion itself. Everything in it commits with the caller's transaction. */
export const completeRideInTx = async (
  tx: TransactionClient,
  ride: CompletionRide,
  hints: CompletionHints,
  by: CompletedBy,
) => {
  const driverProfileId = ride.driverProfile!.id;
  const driverUserId = userIdOfDriver(ride.driverProfile!);

  // 1) Part 13 validates and performs the authorized status transition.
  const transition = await transitionRide({
    tx,
    ride,
    action: 'COMPLETE',
    actor: by.actor,
    source: by.source,
    reason: by.reason,
    metadata: by.exceptional ? { ...by.exceptional, exceptional: true } : by.endLocation,
    exceptional: by.exceptional !== undefined,
    correlationId: by.correlationId,
    data: {
      ratingEligible: true,
    },
  });

  // 2) Part 16 is the single authority for the final fare, snapshot and fare event.
  const finalFare = await PricingFinalFareService.calculateFinalFareInTx(
    tx,
    transition.ride,
    hints,
    {
      actorType: by.source === 'ADMIN_API' ? 'ADMIN' : 'DRIVER',
      actorId: by.actor.id,
      correlationId: by.correlationId ?? null,
      routing: by.routing,
    },
  );
  const fareBreakdown = finalFare.breakdown;

  await closeActiveRideAssignment(tx, ride.id, 'Ride completed');

  await tx.driverProfile.update({
    where: { id: driverProfileId },
    data: { totalRides: { increment: 1 } },
  });
  const standing = await EligibilityService.resumeAvailabilityAfterRide(
    tx,
    driverUserId,
    driverProfileId,
  );
  await tx.customerProfile.update({
    where: { id: ride.customerProfile.id },
    data: { totalRides: { increment: 1 } },
  });

  const completedRide = await tx.ride.findUniqueOrThrow({ where: { id: ride.id } });
  // An exceptional completion pays no referral reward: its financial treatment is undecided.
  const qualifiedReferralIds = by.exceptional
    ? []
    : await ReferralService.qualifyWithoutBlocking(tx, {
        rideId: ride.id,
        customerUserId: ride.customerProfile.userId,
        driverUserId,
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
      currency: finalFare.rideFare.currency,
      distanceKm: fareBreakdown.distanceKm,
      durationMinutes: fareBreakdown.estimatedDurationMinutes,
      completedAt: completedRide.completedAt?.toISOString() ?? new Date().toISOString(),
      paymentStatus: 'PENDING',
      earningsTrigger: true,
      terminationType: by.exceptional ? 'EXCEPTIONAL' : 'NORMAL',
    },
  });

  return { ride: completedRide, standing, qualifiedReferralIds, fareBreakdown };
};

/** Referral payout, receipt, real-time and notification work after a committed completion. */
export const afterRideCompleted = async (
  ride: CompletionRide,
  completed: Awaited<ReturnType<typeof completeRideInTx>>,
  correlationId: string | undefined,
  actor: RideTransitionActor,
): Promise<void> => {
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
  emitRideStatus(completed.ride, actor.role === 'DRIVER' ? 'DRIVER' : 'ADMIN');
  notifyCustomer(
    ride.customerProfile.userId,
    'Trip completed',
    actor.role === 'DRIVER'
      ? 'You have reached your destination. Thanks for riding with Deligo!'
      : 'Your trip was closed by support.',
    { rideId: ride.id, status: 'COMPLETED' },
    'ride-completed',
  );

  await flushRideEvents(ride.id);

  logRide('info', {
    operation: 'complete',
    rideId: ride.id,
    rideReference: ride.rideReference,
    correlationId,
    actorId: actor.id,
    actorRole: actor.role,
    previousStatus: ride.status,
    newStatus: 'COMPLETED',
  });
};

export const completeRide = async (input: CompleteRideInput): Promise<CompleteRideResult> => {
  // An already-running ride must be completable even if the Driver's account was suspended in the
  // meantime: the platform finishes the trip and closes it, it does not strand the customer.
  const { ride, driverProfileId } = await assignedRide(input.driverUserId, input.rideId);
  const status = canonicalRideStatus(ride.status);

  // Part 16 §22.2 — look up an existing idempotent result BEFORE resolving fresh inputs.
  const existingFare = await prisma.rideFare.findUnique({ where: { rideId: ride.id } });
  if (existingFare) {
    return {
      ride,
      fareBreakdown: existingFare.fareBreakdown as unknown as FareBreakdown,
      alreadyCompleted: status === 'COMPLETED',
    };
  }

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

  await validateCompletionTelemetry(ride, input);
  const actor: RideTransitionActor = { id: input.driverUserId, role: 'DRIVER' };

  let completed: Awaited<ReturnType<typeof completeRideInTx>>;
  // Any routing-provider call happens here, before the transaction takes row locks.
  const route = await PricingFinalFareService.prefetchFallbackRoute(ride);
  try {
    const own = { ...ride, driverProfile: { id: driverProfileId, userId: input.driverUserId } };
    completed = await prisma.$transaction((tx) =>
      completeRideInTx(tx, own, input, {
        actor,
        source: 'DRIVER_APP',
        routing: { route },
        reason: 'Driver completed the ride at the destination',
        correlationId: input.correlationId,
        endLocation: input.endLocation
          ? {
              endLocation: {
                lat: input.endLocation.lat ?? null,
                lng: input.endLocation.lng ?? null,
              },
            }
          : undefined,
      }),
    );
  } catch (err) {
    RideMetrics.increment('completionFailures');
    await PricingFinalFareService.recordFinalFareFailure(ride.id, err).catch(() => undefined);
    throw err;
  }

  await afterRideCompleted(ride, completed, input.correlationId, actor);

  return { ride: completed.ride, fareBreakdown: completed.fareBreakdown, alreadyCompleted: false };
};
