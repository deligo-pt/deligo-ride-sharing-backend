import type { Ride, UserRole } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { CancellationRecorder } from '../cancellation-refund/cancellation.recorder';
import { EligibilityService } from '../driver/eligibility.service';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { DriverNotEligibleError } from '../driver/eligibility.service';
import { AppError, NotFoundError } from '../../utils/errors';
import { isAdminRole } from '../../utils/roles';
import type { RideTransitionActor } from './ride.lifecycle.service';
import { transitionRide } from './ride.lifecycle.service';
import { assertRidePrepaid } from './ride.prepayment';
import { RideErrors } from './ride.errors';
import { enqueueRideEvent, flushRideEvents, rideEventKey } from './ride.events';
import { RideMetrics, logRide } from './ride.observability';
import { recordRideAudit } from './ride.audit';
import { driverUserId } from '../driver/driver.identity';
import { lockDriverAccount } from '../driver/driver-account.reader';

/**
 * Part 13 §6 — Driver assignment and reassignment.
 *
 * Dispatch decides *who* to offer a ride to (Part 14). This service decides whether the final
 * assignment is legal and writes it exactly once. It never trusts Redis: centralized
 * DriverEligibility is re-evaluated inside the transaction, and the database's partial unique
 * indexes are the final safeguard against a ride or a driver having two live assignments.
 */

export interface AssignDriverInput {
  rideId: string;
  driverUserId: string;
  actor: RideTransitionActor;
  source: 'DISPATCH' | 'ADMIN_API' | 'SYSTEM' | 'DRIVER_APP';
  reason?: string;
  /** Accepting a dispatch offer: the driver must be online and must have been offered the ride. */
  requireOffer?: boolean;
  /** Operational reassignment: the new driver must be online at the moment of assignment. */
  requireAvailable?: boolean;
  correlationId?: string;
  /** Runs inside the assignment transaction when an assignment was made, for an audit entry. */
  onAssigned?: (
    tx: TransactionClient,
    change: { previousDriverProfileId: string | null; driverProfileId: string },
  ) => Promise<void>;
}

export interface AssignDriverResult {
  ride: Ride;
  assignmentId: string;
  reassigned: boolean;
  previousDriverProfileId: string | null;
}

/**
 * Part 13 §6.4: reassigning a Ride that already has an active Driver is an explicitly authorised
 * operational action. Offer acceptance must never reassign, so `requireOffer` always excludes it.
 */
const isAuthorizedReassignment = (input: AssignDriverInput): boolean => {
  if (input.requireOffer) return false;
  if (input.source === 'ADMIN_API') return isAdminRole(input.actor.role);
  if (input.source === 'DISPATCH') {
    return input.actor.role === 'DISPATCH' || input.actor.role === 'SYSTEM';
  }
  return input.source === 'SYSTEM' && input.actor.role === 'SYSTEM';
};

/** Closes the Ride's live assignment row when the Ride reaches a terminal state. */
export const closeActiveRideAssignment = async (
  tx: TransactionClient,
  rideId: string,
  reason: string,
): Promise<void> => {
  await tx.rideAssignment.updateMany({
    where: { rideId, status: { in: ['OFFERED', 'ACCEPTED', 'ACTIVE'] } },
    data: { status: 'RELEASED', endedAt: new Date(), endReason: reason },
  });
};

const activeAssignmentSelect = {
  id: true,
  driverProfileId: true,
  vehicleId: true,
  operatorId: true,
} as const;

const driverAssignmentContext = async (tx: TransactionClient, driverUserId: string) => {
  const driver = await tx.user.findUnique({
    where: { id: driverUserId },
    select: {
      id: true,
      role: true,
      status: true,
      isDeleted: true,
      firstName: true,
      lastName: true,
      driverProfile: {
        select: {
          id: true,
          isAvailable: true,
          isDeleted: true,
          averageRating: true,
          totalRides: true,
        },
      },
    },
  });

  if (!driver || driver.isDeleted || driver.role !== 'DRIVER') {
    throw RideErrors.driverNotEligible([
      { code: 'USER_NOT_DRIVER', message: 'The user is not an active driver.' },
    ]);
  }
  if (driver.status !== 'ACTIVE') {
    throw RideErrors.driverNotEligible([
      { code: 'USER_NOT_ACTIVE', message: 'The driver account is not active.' },
    ]);
  }
  if (!driver.driverProfile || driver.driverProfile.isDeleted) {
    throw RideErrors.driverNotEligible([
      { code: 'DRIVER_PROFILE_MISSING', message: 'The driver profile is missing.' },
    ]);
  }

  const association = await tx.driverOperatorAssociation.findFirst({
    where: {
      driverProfileId: driver.driverProfile.id,
      status: 'ACTIVE',
    },
    select: {
      id: true,
      tvdeOperatorId: true,
      tvdeOperator: {
        select: {
          id: true,
          status: true,
          imtLicenceNumber: true,
          licenceExpiresAt: true,
        },
      },
    },
  });

  if (!association) {
    throw RideErrors.driverNotEligible([
      {
        code: 'OPERATOR_ASSOCIATION_MISSING',
        message: 'The driver has no active Operator association.',
      },
    ]);
  }

  const operator = association.tvdeOperator;
  if (operator.status !== 'APPROVED') {
    throw RideErrors.driverNotEligible([
      { code: 'OPERATOR_NOT_APPROVED', message: 'The Operator is not approved.' },
    ]);
  }
  if (!operator.imtLicenceNumber) {
    throw RideErrors.driverNotEligible([
      { code: 'OPERATOR_LICENCE_MISSING', message: 'The Operator has no IMT licence.' },
    ]);
  }
  if (operator.licenceExpiresAt && operator.licenceExpiresAt.getTime() <= Date.now()) {
    throw RideErrors.driverNotEligible([
      { code: 'OPERATOR_LICENCE_EXPIRED', message: 'The Operator licence has expired.' },
    ]);
  }

  const vehicleAssignment = await tx.driverVehicleAssignment.findFirst({
    where: { driverProfileId: driver.driverProfile.id, status: 'ACTIVE' },
    select: {
      id: true,
      vehicleId: true,
      tvdeOperatorId: true,
      vehicle: {
        select: {
          id: true,
          vehicleType: true,
          capacity: true,
          approvalStatus: true,
          tvdeOperatorId: true,
        },
      },
    },
  });

  if (!vehicleAssignment) {
    throw RideErrors.driverNotEligible([
      {
        code: 'VEHICLE_ASSIGNMENT_MISSING',
        message: 'The driver has no active Vehicle assignment.',
      },
    ]);
  }
  // Legacy assignments may predate the Operator column on the assignment row: the Vehicle's
  // Operator is then the authoritative link. When the assignment does name an Operator, all three
  // must agree.
  const assignmentOperatorId =
    vehicleAssignment.tvdeOperatorId ?? vehicleAssignment.vehicle.tvdeOperatorId;
  if (
    assignmentOperatorId !== association.tvdeOperatorId ||
    vehicleAssignment.vehicle.tvdeOperatorId !== association.tvdeOperatorId
  ) {
    throw RideErrors.driverNotEligible([
      {
        code: 'VEHICLE_OPERATOR_MISMATCH',
        message: 'The Driver, Vehicle and Operator do not belong to the same active relationship.',
      },
    ]);
  }
  if (vehicleAssignment.vehicle.approvalStatus !== 'APPROVED') {
    throw RideErrors.driverNotEligible([
      { code: 'VEHICLE_NOT_APPROVED', message: 'The Vehicle is not approved.' },
    ]);
  }

  return {
    driver,
    driverProfileId: driver.driverProfile.id,
    isAvailable: driver.driverProfile.isAvailable,
    vehicleId: vehicleAssignment.vehicleId,
    vehicleType: vehicleAssignment.vehicle.vehicleType,
    vehicleCapacity: vehicleAssignment.vehicle.capacity,
    operatorId: association.tvdeOperatorId,
  };
};

/**
 * Assigns (or reassigns) the final Driver for a Ride. The guarded Ride UPDATE (status + version),
 * the partial unique indexes and the assignment row are what prevent a double assignment; Redis
 * and a prior read are only hints.
 */
export const assignDriver = async (input: AssignDriverInput): Promise<AssignDriverResult> => {
  // Missing onboarding is a 404 (the caller cannot know whether the account exists), while an
  // existing but ineligible Driver is a 403 with reasons.
  const driverProfileExists = await prisma.driverProfile.findUnique({
    where: { userId: input.driverUserId },
    select: { id: true },
  });
  if (!driverProfileExists) {
    throw new NotFoundError('Driver profile', {
      message: 'Driver profile not found for this user. Complete driver onboarding first.',
    });
  }

  const ride = await prisma.ride.findUnique({
    where: { id: input.rideId },
    include: { customerProfile: { select: { userId: true } } },
  });
  if (!ride || ride.isDeleted) throw RideErrors.notFound(input.rideId);

  if (ride.status === 'IN_PROGRESS' || ride.status === 'COMPLETED') {
    throw RideErrors.invalidStatus(ride.status, 'reassign');
  }
  if (
    ride.status === 'CANCELLED' ||
    ride.status === 'NO_DRIVER_FOUND' ||
    ride.status === 'EXPIRED'
  ) {
    throw RideErrors.invalidStatus(ride.status, 'assign a driver');
  }

  const result = await prisma
    .$transaction(async (tx) => {
      // Idempotent assignment event: if this Driver is already the final assignee, do nothing.
      // Checked before eligibility because an active ride is itself a context reason.
      const existingProfile = await tx.driverProfile.findUnique({
        where: { userId: input.driverUserId },
        select: { id: true },
      });
      if (!existingProfile) {
        throw new NotFoundError('Driver profile', {
          message: 'Driver profile not found for this user. Complete driver onboarding first.',
        });
      }
      if (
        existingProfile &&
        ride.driverProfileId === existingProfile.id &&
        ['DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'ACCEPTED'].includes(ride.status)
      ) {
        const live = await tx.rideAssignment.findFirst({
          where: {
            rideId: ride.id,
            driverProfileId: existingProfile.id,
            status: { in: ['OFFERED', 'ACCEPTED', 'ACTIVE'] },
          },
          select: { id: true },
        });
        if (live) {
          return {
            ride,
            assignmentId: live.id,
            reassigned: false,
            previousDriverProfileId: null,
            driver: null,
            unchanged: true as const,
          };
        }
      }

      // Part 13 §6.4 / §15.2 — a Ride has at most one final active Driver. Offer acceptance must
      // never replace that assignment; only the authorised Admin/Dispatch reassignment flows may.
      // This runs before eligibility and before any availability write, so a rejected takeover has
      // no side effects at all.
      const liveAssignment = await tx.rideAssignment.findFirst({
        where: { rideId: ride.id, status: { in: ['OFFERED', 'ACCEPTED', 'ACTIVE'] } },
        select: activeAssignmentSelect,
      });
      const currentDriverProfileId = liveAssignment?.driverProfileId ?? ride.driverProfileId;
      if (
        currentDriverProfileId !== null &&
        currentDriverProfileId !== existingProfile.id &&
        !isAuthorizedReassignment(input)
      ) {
        throw RideErrors.alreadyAssigned();
      }

      await assertRidePrepaid(tx, ride.id);

      // Serializes with a deactivation or suspension of this Driver (Part 4 addendum §4A.8).
      await lockDriverAccount(tx, existingProfile.id);

      // Round 1: authoritative eligibility (fail closed, reads the database) for this ride.
      try {
        await EligibilityService.assertEligible(tx, input.driverUserId, {
          vehicleType: ride.vehicleType,
        });
      } catch (err) {
        if (err instanceof DriverNotEligibleError) {
          throw err;
        }
        throw RideErrors.driverNotEligible();
      }

      const context = await driverAssignmentContext(tx, input.driverUserId);

      if (context.vehicleType !== ride.vehicleType) {
        throw RideErrors.driverNotEligible([
          {
            code: 'VEHICLE_TYPE_MISMATCH',
            message: `This ride requires a ${ride.vehicleType} but the Driver's Vehicle is a ${context.vehicleType}.`,
          },
        ]);
      }
      if (context.vehicleCapacity < ride.passengerCount) {
        throw RideErrors.invalidPassengerCount(
          `The Driver's Vehicle only seats ${context.vehicleCapacity} passengers.`,
        );
      }
      if (input.requireAvailable && !context.isAvailable) {
        throw RideErrors.driverNotAvailable();
      }

      if (input.requireOffer) {
        const offer = await tx.rideOffer.findFirst({
          where: {
            rideId: ride.id,
            driverProfileId: context.driverProfileId,
            status: 'SENT',
          },
          select: { id: true, expiresAt: true },
        });
        if (!offer) {
          throw RideErrors.accessDenied('This ride was not offered to you.');
        }
        if (offer.expiresAt === null || offer.expiresAt.getTime() <= Date.now()) {
          throw RideErrors.conflict('This dispatch offer has expired.');
        }
      }

      // A Driver already on another live Ride can never be the final assignee.
      const conflictingRide = await tx.ride.findFirst({
        where: {
          id: { not: ride.id },
          driverProfileId: context.driverProfileId,
          status: {
            in: [
              'DRIVER_ASSIGNED',
              'DRIVER_ARRIVING',
              'DRIVER_ARRIVED',
              'IN_PROGRESS',
              'ACCEPTED',
              'EMERGENCY',
            ],
          },
        },
        select: { id: true },
      });
      if (conflictingRide) {
        throw RideErrors.driverNotAvailable('The driver already has an active ride.');
      }

      const previousDriverProfileId = liveAssignment?.driverProfileId ?? ride.driverProfileId;
      const reassigned =
        previousDriverProfileId !== null && previousDriverProfileId !== context.driverProfileId;

      // A duplicate assignment event (a retried accept, or Dispatch publishing twice) is a no-op:
      // the same Driver is already the final assignee, so no second history/event/assignment row.
      if (
        liveAssignment &&
        liveAssignment.driverProfileId === context.driverProfileId &&
        ride.driverProfileId === context.driverProfileId &&
        ['DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED'].includes(ride.status)
      ) {
        return {
          ride,
          assignmentId: liveAssignment.id,
          reassigned: false,
          previousDriverProfileId: null,
          driver: context.driver,
          unchanged: true as const,
        };
      }

      // Taking the Driver offline in one guarded write serialises two accepts by the SAME driver:
      // the second waits on this row, then finds them no longer available.
      const takenOffline = await tx.driverProfile.updateMany({
        where: {
          id: context.driverProfileId,
          ...(input.requireAvailable || input.requireOffer ? { isAvailable: true } : {}),
        },
        data: { isAvailable: false, resumeOnlineAfterRide: true },
      });
      if (takenOffline.count === 0 && (input.requireAvailable || input.requireOffer)) {
        throw RideErrors.driverNotAvailable();
      }

      if (liveAssignment) {
        await tx.rideAssignment.update({
          where: { id: liveAssignment.id },
          data: {
            status: reassigned ? 'REASSIGNED' : 'RELEASED',
            endedAt: new Date(),
            endReason: reassigned
              ? (input.reason ?? 'Driver reassigned')
              : 'Assignment replaced by the same Driver',
          },
        });
      }

      if (reassigned && previousDriverProfileId) {
        const previous = await tx.driverProfile.findUnique({
          where: { id: previousDriverProfileId },
          select: { userId: true },
        });
        // Part 14 §3/§9: reconcile the previous Driver's availability through the centralized
        // eligibility lifecycle instead of forcing a permanent offline state. The active-ride flag
        // was set with resumeOnlineAfterRide=true when they accepted this ride.
        if (previous) {
          await EligibilityService.resumeAvailabilityAfterRide(
            tx,
            driverUserId(previous),
            previousDriverProfileId,
          );
          void NotificationService.dispatch({
            userId: driverUserId(previous),
            type: 'RIDE_UPDATE',
            title: 'Ride reassigned',
            message: 'This ride has been assigned to another driver.',
            data: { rideId: ride.id },
          }).catch(logNotificationFailure('ride-reassigned-previous-driver'));
        }
      }

      const assignment = await tx.rideAssignment.create({
        data: {
          rideId: ride.id,
          driverProfileId: context.driverProfileId,
          vehicleId: context.vehicleId,
          operatorId: context.operatorId,
          status: 'ACTIVE',
          assignedById: input.actor.id,
          acceptedAt: new Date(),
          previousAssignmentId: liveAssignment?.id ?? null,
          metadata: {
            source: input.source,
            reason: input.reason ?? null,
            correlationId: input.correlationId ?? null,
          },
        },
      });

      // The winning offer becomes ACCEPTED; every other outstanding offer is withdrawn. This is
      // what makes a stale offer unusable even if a client still displays it.
      const acceptedOffer = await tx.rideOffer.updateMany({
        where: {
          rideId: ride.id,
          driverProfileId: context.driverProfileId,
          ...(input.requireOffer ? { status: 'SENT' } : {}),
        },
        data: {
          status: 'ACCEPTED',
          withdrawnAt: null,
          respondedAt: new Date(),
          deliveryStatus: 'ACKNOWLEDGED',
          acknowledgedAt: new Date(),
        },
      });
      if (input.requireOffer && acceptedOffer.count === 0) {
        throw RideErrors.conflict('This dispatch offer is no longer acceptable.');
      }
      await tx.rideOffer.updateMany({
        where: {
          rideId: ride.id,
          status: { in: ['PENDING', 'SENT'] },
          driverProfileId: { not: context.driverProfileId },
        },
        data: { status: 'WITHDRAWN', withdrawnAt: new Date() },
      });

      // A scheduled ride activated without a search step is moved through SEARCHING first, so the
      // canonical lifecycle (REQUESTED -> SEARCHING -> DRIVER_ASSIGNED) is preserved in history.
      let current = { id: ride.id, status: ride.status, version: ride.version };
      if (current.status === 'REQUESTED') {
        const searching = await transitionRide({
          tx,
          ride: current,
          action: 'START_SEARCH',
          actor: { id: null, role: 'SYSTEM' },
          source: 'SYSTEM',
          reason: 'Driver assignment requires an active search',
          correlationId: input.correlationId,
        });
        current = searching.ride;
      }

      const assigned = await transitionRide({
        tx,
        ride: current,
        action: 'ASSIGN_DRIVER',
        actor: input.actor,
        source: input.source,
        reason: input.reason ?? 'Driver assigned',
        metadata: {
          assignmentId: assignment.id,
          vehicleId: context.vehicleId,
          operatorId: context.operatorId,
          reassigned,
        },
        correlationId: input.correlationId,
        data: {
          driverProfileId: context.driverProfileId,
          vehicleId: context.vehicleId,
          operatorId: context.operatorId,
          assignedAt: new Date(),
          acceptedAt: new Date(),
          // Part 14 §3/§9: a reassignment must not inherit stale arrival state from the previous
          // Driver. Clearing these fields here keeps the new assignment's lifecycle clean.
          ...(reassigned ? { driverArrivingAt: null, arrivedAt: null } : {}),
        },
      });

      await enqueueRideEvent(tx, {
        rideId: ride.id,
        eventType: reassigned ? 'RIDE_DRIVER_REASSIGNED' : 'RIDE_DRIVER_ASSIGNED',
        idempotencyKey: rideEventKey(
          reassigned ? 'RIDE_DRIVER_REASSIGNED' : 'RIDE_DRIVER_ASSIGNED',
          ride.id,
          assignment.id,
        ),
        payload: {
          rideId: ride.id,
          rideReference: ride.rideReference,
          assignmentId: assignment.id,
          driverProfileId: context.driverProfileId,
          driverUserId: context.driver.id,
          vehicleId: context.vehicleId,
          operatorId: context.operatorId,
          reassigned,
          previousDriverProfileId: reassigned ? previousDriverProfileId : null,
        },
      });

      await input.onAssigned?.(tx, {
        previousDriverProfileId: reassigned ? previousDriverProfileId : null,
        driverProfileId: context.driverProfileId,
      });

      return {
        ride: assigned.ride,
        assignmentId: assignment.id,
        reassigned,
        previousDriverProfileId: reassigned ? previousDriverProfileId : null,
        driver: context.driver,
        unchanged: false as const,
      };
    })
    .catch(async (err: unknown) => {
      if (err instanceof DriverNotEligibleError) {
        RideMetrics.increment('assignmentFailures');
        await EligibilityService.observe([err.result], 'RIDE_ACCEPTANCE');
        throw err;
      }
      if (
        err &&
        typeof err === 'object' &&
        'code' in err &&
        (err as { code?: string }).code === 'P2002'
      ) {
        const meta = JSON.stringify((err as { meta?: unknown }).meta ?? {}).toLowerCase();
        RideMetrics.increment('assignmentFailures');
        if (meta.includes('driver') || meta.includes('active_driver')) {
          throw RideErrors.driverNotAvailable('The driver already has an active ride.');
        }
        throw RideErrors.alreadyAssigned();
      }
      if (err instanceof AppError) throw err;
      // A generic/unexpected assignment failure is exposed with the standardized Part 13 code.
      logRide('error', {
        operation: 'assignment',
        rideId: ride.id,
        rideReference: ride.rideReference,
        correlationId: input.correlationId,
        code: 'RIDE_ASSIGNMENT_FAILED',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
      throw RideErrors.assignmentFailed();
    });

  if ('unchanged' in result && result.unchanged) {
    return {
      ride: result.ride,
      assignmentId: result.assignmentId,
      reassigned: false,
      previousDriverProfileId: null,
    };
  }

  if (!result.reassigned && result.ride.assignedAt) {
    const searchStartedAt = ride.searchStartedAt ?? ride.requestedAt;
    RideMetrics.observeAssignmentTime(result.ride.assignedAt.getTime() - searchStartedAt.getTime());
  }

  if (result.reassigned) {
    await recordRideAudit(prisma, {
      actorId: input.actor.id,
      actorRole: input.actor.role as UserRole | null,
      action: 'RIDE_REASSIGNED',
      resourceId: ride.id,
      rideId: ride.id,
      description: input.reason ?? 'Driver reassigned',
      before: { driverProfileId: result.previousDriverProfileId },
      after: { driverProfileId: result.ride.driverProfileId },
    });
  }

  NotificationService.emitRideStatus({
    rideId: ride.id,
    status: result.ride.status,
    updatedBy: 'SYSTEM',
  });

  void NotificationService.dispatch(
    {
      userId: ride.customerProfile.userId,
      type: 'RIDE_ACCEPTED',
      title: 'Driver found',
      message: 'A driver accepted your ride and is on the way to the pickup location.',
      data: {
        rideId: ride.id,
        status: result.ride.status,
        driverName: [result.driver.firstName, result.driver.lastName].filter(Boolean).join(' '),
        driverRating: result.driver.driverProfile?.averageRating ?? null,
      },
    },
    ['IN_APP', 'WEBSOCKET', 'PUSH'],
  ).catch(logNotificationFailure('ride-assigned'));

  await flushRideEvents(ride.id);

  logRide('info', {
    operation: result.reassigned ? 'reassign' : 'assign',
    rideId: ride.id,
    rideReference: ride.rideReference,
    correlationId: input.correlationId,
    actorId: input.actor.id,
    actorRole: input.actor.role,
    previousStatus: ride.status,
    newStatus: result.ride.status,
    metadata: { assignmentId: result.assignmentId, reassigned: result.reassigned },
  });

  return {
    ride: result.ride,
    assignmentId: result.assignmentId,
    reassigned: result.reassigned,
    previousDriverProfileId: result.previousDriverProfileId,
  };
};

export interface ReleaseRideAssignmentInput {
  rideId: string;
  actor: RideTransitionActor;
  reason: string;
  correlationId?: string;
}

export interface ReleaseRideAssignmentResult {
  ride: Ride;
  previousDriverProfileId: string;
  previousDriverUserId: string | null;
}

/**
 * Part 14 §9 — authorized reassignment release. Only an Admin/Dispatch/System actor may release a
 * pre-pickup assignment and return the Ride to SEARCHING for a new dispatch round. IN_PROGRESS and
 * terminal Rides are never released; the previous assignment history is preserved.
 */
export const releaseRideAssignmentForReassignment = async (
  input: ReleaseRideAssignmentInput,
): Promise<ReleaseRideAssignmentResult> => {
  const authorised =
    isAdminRole(input.actor.role) ||
    input.actor.role === 'DISPATCH' ||
    input.actor.role === 'SYSTEM' ||
    input.actor.role === 'DRIVER';
  if (!authorised) {
    throw RideErrors.accessDenied(
      'Only an authorized Admin/Dispatch/Driver cancellation actor can release an assignment.',
    );
  }

  const ride = await prisma.ride.findUnique({ where: { id: input.rideId } });
  if (!ride || ride.isDeleted) throw RideErrors.notFound(input.rideId);
  const status = ride.status;

  // A Driver releases only their own assignment. Checked before the status, so another Driver
  // learns nothing about the ride.
  const releasingDriver =
    input.actor.role === 'DRIVER'
      ? await prisma.driverProfile.findUnique({
          where: { userId: input.actor.id ?? '' },
          select: { id: true },
        })
      : null;
  if (input.actor.role === 'DRIVER' && releasingDriver?.id !== ride.driverProfileId) {
    throw RideErrors.driverNotAssigned();
  }

  if (!['DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'ACCEPTED'].includes(status)) {
    if (status === 'IN_PROGRESS' || status === 'COMPLETED') {
      throw RideErrors.invalidStatus(status, 'reassign');
    }
    throw RideErrors.invalidStatus(status, 'release the assigned driver');
  }

  const result = await prisma.$transaction(async (tx) => {
    const liveAssignment = await tx.rideAssignment.findFirst({
      where: { rideId: ride.id, status: { in: ['OFFERED', 'ACCEPTED', 'ACTIVE'] } },
      select: activeAssignmentSelect,
    });
    const previousDriverProfileId = liveAssignment?.driverProfileId ?? ride.driverProfileId;
    if (!previousDriverProfileId) {
      throw RideErrors.invalidStatus(status, 'release the assigned driver');
    }
    // Repeated inside the transaction: the ride may have been reassigned since it was read. The
    // guarded transition below then rejects any change made after this point.
    if (input.actor.role === 'DRIVER' && releasingDriver?.id !== previousDriverProfileId) {
      throw RideErrors.driverNotAssigned();
    }

    const previousProfile = await tx.driverProfile.findUnique({
      where: { id: previousDriverProfileId },
      select: { userId: true },
    });

    if (liveAssignment) {
      await tx.rideAssignment.update({
        where: { id: liveAssignment.id },
        data: {
          status: 'REASSIGNED',
          endedAt: new Date(),
          endReason: input.reason,
        },
      });
    }

    await tx.rideOffer.updateMany({
      where: { rideId: ride.id, status: { in: ['PENDING', 'SENT', 'ACCEPTED'] } },
      data: { status: 'WITHDRAWN', withdrawnAt: new Date(), respondedAt: new Date() },
    });

    const transitioned = await transitionRide({
      tx,
      ride,
      action: 'RELEASE_DRIVER',
      actor: input.actor,
      source:
        input.actor.role === 'SYSTEM' || input.actor.role === 'DISPATCH'
          ? 'DISPATCH'
          : input.actor.role === 'DRIVER'
            ? 'DRIVER_APP'
            : 'ADMIN_API',
      reason: input.reason,
      correlationId: input.correlationId,
      metadata: { previousDriverProfileId },
      data: {
        driverProfileId: null,
        vehicleId: null,
        operatorId: null,
        assignedAt: null,
        acceptedAt: null,
        driverArrivingAt: null,
        arrivedAt: null,
      },
    });

    if (previousProfile) {
      // Reconcile the released Driver's availability through the authoritative eligibility flow.
      await EligibilityService.resumeAvailabilityAfterRide(
        tx,
        driverUserId(previousProfile),
        previousDriverProfileId,
      );
    }

    await recordRideAudit(tx, {
      actorId: input.actor.id,
      actorRole:
        input.actor.role === 'SYSTEM' || input.actor.role === 'DISPATCH' ? null : input.actor.role,
      action: 'RIDE_ASSIGNMENT_RELEASED',
      resourceId: ride.id,
      rideId: ride.id,
      description: input.reason,
      before: { status: ride.status, driverProfileId: previousDriverProfileId },
      after: { status: 'SEARCHING', driverProfileId: null },
      metadata: { previousDriverProfileId, reason: input.reason },
    });

    return {
      ride: transitioned.ride,
      previousDriverProfileId,
      previousDriverUserId: previousProfile?.userId ?? null,
    };
  });

  NotificationService.emitRideStatus({
    rideId: ride.id,
    status: 'SEARCHING',
    updatedBy: 'SYSTEM',
    reason: input.reason,
  });

  return result;
};

/** Part 13 §5.4 / §6.3: the search ended with no eligible Driver. */
export const markNoDriverFound = async (input: {
  rideId: string;
  reason?: string;
  actor?: RideTransitionActor;
  correlationId?: string;
}): Promise<Ride> => {
  const ride = await prisma.ride.findUnique({ where: { id: input.rideId } });
  if (!ride || ride.isDeleted) throw RideErrors.notFound(input.rideId);
  if (ride.status !== 'SEARCHING') {
    throw RideErrors.invalidStatus(ride.status, 'mark as no driver found');
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await transitionRide({
      tx,
      ride,
      action: 'NO_DRIVER_FOUND',
      actor: input.actor ?? { id: null, role: 'SYSTEM' },
      source: 'DISPATCH',
      reason: input.reason ?? 'No eligible driver was available',
      correlationId: input.correlationId,
    });
    await enqueueRideEvent(tx, {
      rideId: ride.id,
      eventType: 'RIDE_NO_DRIVER_FOUND',
      payload: {
        rideId: ride.id,
        rideReference: ride.rideReference,
        reason: input.reason ?? null,
      },
    });
    await CancellationRecorder.recordSystemInTx(tx, {
      ride: result.ride,
      previousStatus: ride.status,
      reasonCode: 'NO_DRIVER_FOUND',
      description: input.reason,
      correlationId: input.correlationId,
    });
    return result.ride;
  });

  NotificationService.emitRideStatus({
    rideId: ride.id,
    status: 'NO_DRIVER_FOUND',
    updatedBy: 'SYSTEM',
  });
  const customer = await prisma.ride.findUnique({
    where: { id: ride.id },
    select: { customerProfile: { select: { userId: true } } },
  });
  if (customer) {
    void NotificationService.dispatch({
      userId: customer.customerProfile.userId,
      type: 'RIDE_CANCELLED',
      title: 'No driver found',
      message: 'We could not find an available driver for this ride.',
      data: { rideId: ride.id, status: 'NO_DRIVER_FOUND' },
    }).catch(logNotificationFailure('ride-no-driver'));
  }
  await flushRideEvents(ride.id);
  return updated;
};

/** The request expired without an assignment (scheduled/dispatch policy). */
export const markExpired = async (input: {
  rideId: string;
  reason?: string;
  actor?: RideTransitionActor;
  correlationId?: string;
}): Promise<Ride> => {
  const ride = await prisma.ride.findUnique({ where: { id: input.rideId } });
  if (!ride || ride.isDeleted) throw RideErrors.notFound(input.rideId);
  if (ride.status !== 'SEARCHING') {
    throw RideErrors.invalidStatus(ride.status, 'expire');
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await transitionRide({
      tx,
      ride,
      action: 'EXPIRE',
      actor: input.actor ?? { id: null, role: 'SYSTEM' },
      source: 'SCHEDULER',
      reason: input.reason ?? 'Ride request expired',
      correlationId: input.correlationId,
    });
    await enqueueRideEvent(tx, {
      rideId: ride.id,
      eventType: 'RIDE_EXPIRED',
      payload: { rideId: ride.id, rideReference: ride.rideReference, reason: input.reason ?? null },
    });
    await CancellationRecorder.recordSystemInTx(tx, {
      ride: result.ride,
      previousStatus: ride.status,
      reasonCode: 'REQUEST_EXPIRED',
      description: input.reason,
      correlationId: input.correlationId,
    });
    return result.ride;
  });

  NotificationService.emitRideStatus({
    rideId: ride.id,
    status: 'EXPIRED',
    updatedBy: 'SYSTEM',
  });
  const customer = await prisma.ride.findUnique({
    where: { id: ride.id },
    select: { customerProfile: { select: { userId: true } } },
  });
  if (customer) {
    void NotificationService.dispatch({
      userId: customer.customerProfile.userId,
      type: 'RIDE_CANCELLED',
      title: 'Ride request expired',
      message: 'Your ride request expired before a driver could be assigned.',
      data: { rideId: ride.id, status: 'EXPIRED' },
    }).catch(logNotificationFailure('ride-expired'));
  }
  await flushRideEvents(ride.id);
  return updated;
};
