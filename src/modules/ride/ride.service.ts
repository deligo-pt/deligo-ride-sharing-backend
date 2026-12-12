import { Prisma, RideStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import prisma from '../../config/db';
import { LocationService, redis } from '../../utils/redis';
import { PricingService } from './pricing.service';
import { PromotionService } from '../promotion/promotion.service';
import { getMultiStopRouteData } from '../../utils/map.service';
import { addScheduledRideJob } from '../../queues/ride.queue';
import type {
  UpdateLocationDto,
  SearchRideDto,
  EstimateFareDto,
  RequestRideDto,
  UpdateRideStatusDto,
  CancelRideDto,
  ListRidesQuery,
  AdminCancelRideInput,
} from './ride.validation';
import { ReceiptService } from './receipt.service';
import { generateRideReference } from './ride.reference';
import {
  activeAssignmentArgs,
  flattenCurrentVehicle,
  withCurrentVehicle,
} from '../vehicle/vehicle.util';
import { DriverNotEligibleError, EligibilityService } from '../driver/eligibility.service';
import { DispatchEligibilityService } from '../dispatch/dispatch.service';
import { isAdminRole } from '../../utils/roles';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { ReferralService } from '../referral/referral.service';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors';
import { buildPaginationMeta } from '../../types/api.types';
import type { RequestRideResult, RideChange, RideViewer } from './ride.interface';
import type { FareBreakdown } from './pricing.interface';
import {
  ACTIVE_CUSTOMER_RIDE_STATUSES,
  FARE_MATCH_TOLERANCE,
  FLOAT_COMPARISON_EPSILON,
  NEARBY_DRIVER_RADIUS_KM,
  RIDE_STATUS_NOTICES,
  RIDE_TRANSITIONS,
  STATUS_TIMESTAMP_MAP,
  TRACKING_BASE_URL,
  TRACKING_TOKEN_TTL_SECONDS,
} from './ride.constant';

/** A partial unique index (one active ride per driver / customer) rejected the write. */
const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

const announceRideChange = async (change: RideChange): Promise<void> => {
  NotificationService.emitRideStatus({
    rideId: change.rideId,
    status: change.status,
    updatedBy: change.updatedBy,
    reason: change.reason ?? null,
  });

  const ride = await prisma.ride.findUnique({
    where: { id: change.rideId },
    select: {
      customerProfile: { select: { userId: true } },
      driverProfile: { select: { userId: true } },
    },
  });
  const recipientId =
    change.notify === 'CUSTOMER' ? ride?.customerProfile.userId : ride?.driverProfile?.userId;
  if (!recipientId) return;

  await NotificationService.dispatch(
    {
      userId: recipientId,
      type: change.type,
      title: change.title,
      message: change.message,
      data: { rideId: change.rideId, status: change.status, ...change.data },
    },
    ['IN_APP', 'WEBSOCKET', 'PUSH'],
  );
};

const notifyRideStatus = (rideId: string, status: RideStatus): void => {
  const notice = RIDE_STATUS_NOTICES[status];
  if (!notice) return;
  void announceRideChange({
    rideId,
    status,
    updatedBy: 'DRIVER',
    notify: 'CUSTOMER',
    type: 'RIDE_UPDATE',
    ...notice,
  }).catch(logNotificationFailure(`ride-${status.toLowerCase()}`));
};

const updateDriverLocation = async (driverId: string, dto: UpdateLocationDto): Promise<void> => {
  await LocationService.updateDriverLocation(driverId, dto.lng, dto.lat);

  await prisma.driverProfile.update({
    where: { userId: driverId },
    data: {
      currentLatitude: dto.lat,
      currentLongitude: dto.lng,
    },
  });
};

/**
 * Everything a CUSTOMER may learn about a nearby Driver. This is an allow-list: a column added to
 * the Driver, User or Vehicle models is not returned until it is named here. Never widen it with
 * `include`, which would send identity, compliance and insurance data to the customer.
 */
const publicNearbyDriverSelect = {
  userId: true,
  averageRating: true,
  currentLatitude: true,
  currentLongitude: true,
  user: { select: { firstName: true, lastName: true } },
  vehicleAssignments: {
    ...activeAssignmentArgs,
    select: {
      vehicle: {
        select: {
          brand: true,
          model: true,
          color: true,
          licensePlate: true,
          vehicleType: true,
          vehicleClass: true,
        },
      },
    },
  },
} as const satisfies Prisma.DriverProfileSelect;

const findNearbyDrivers = async (dto: SearchRideDto) => {
  const candidateIds = await LocationService.findNearbyDrivers(
    dto.pickupLng,
    dto.pickupLat,
    NEARBY_DRIVER_RADIUS_KM,
  );

  if (candidateIds.length === 0) {
    return [];
  }

  // Redis only proposed these; the database decides who is online and eligible.
  const eligibleIds = await EligibilityService.filterEligible(candidateIds, 'DISPATCH_DISCOVERY');
  if (eligibleIds.length === 0) {
    return [];
  }

  // Part 10 — Dispatch Integration: idempotently remove stale Redis records for candidates that
  // were proposed by Redis but excluded by the eligibility filter, so a stale entry never lingers.
  await DispatchEligibilityService.reconcileRedis(candidateIds, eligibleIds);

  const drivers = await prisma.driverProfile.findMany({
    where: { userId: { in: eligibleIds } },
    select: publicNearbyDriverSelect,
  });

  return drivers.map((driver) => ({
    ...withCurrentVehicle(driver),
    distanceKm:
      driver.currentLatitude === null || driver.currentLongitude === null
        ? null
        : Math.round(
            PricingService.haversineKm(
              dto.pickupLat,
              dto.pickupLng,
              driver.currentLatitude,
              driver.currentLongitude,
            ) * 100,
          ) / 100,
  }));
};

const estimateFare = async (userId: string, dto: EstimateFareDto) => {
  const estimates = await PricingService.calculateEstimate(
    dto.pickupLat,
    dto.pickupLng,
    dto.dropoffLat,
    dto.dropoffLng,
    dto.vehicleType,
    dto.promoCode,
    1.0,
    dto.stops,
    userId,
  );

  await redis.set(`fare_estimate:${userId}`, JSON.stringify(estimates), 'EX', 300);

  return estimates;
};

const fareMismatch = (message: string) =>
  new BadRequestError(message, undefined, 'ESTIMATED_FARE_MISMATCH');

/**
 * Validates the requested promo (including the per-user limit) and checks that it is the one the
 * estimate applied, so the quote the customer accepted is the one that gets billed.
 */
const resolveRidePromo = async (
  userId: string,
  requestedCode: string | undefined,
  estimate: FareBreakdown,
) => {
  const totalBeforeDiscount =
    Math.round((estimate.grandTotal + estimate.discountAmount) * 100) / 100;

  const validated = requestedCode
    ? await PromotionService.validatePromoCode(userId, {
        code: requestedCode,
        estimatedFare: totalBeforeDiscount,
      })
    : null;

  if ((requestedCode ?? null) !== estimate.promoCode) {
    throw fareMismatch(
      'The promo code does not match the latest estimate. Send the same promoCode used for the estimate, or request a new estimate.',
    );
  }

  if (!validated) return null;

  const { maxGlobalUses } = await prisma.promoCode.findUniqueOrThrow({
    where: { id: validated.promoCodeId },
    select: { maxGlobalUses: true },
  });

  return {
    promoCodeId: validated.promoCodeId,
    discountAmount: validated.discountAmount,
    maxGlobalUses,
  };
};

const requestRide = async (userId: string, dto: RequestRideDto): Promise<RequestRideResult> => {
  const customerProfile = await prisma.customerProfile.findUnique({
    where: { userId },
    select: { id: true },
  });

  if (!customerProfile) {
    throw new NotFoundError('Customer profile', {
      message: 'Customer profile not found for this user. Create a customer profile first.',
    });
  }

  const activeRide = await prisma.ride.findFirst({
    where: {
      customerId: customerProfile.id,
      status: { in: [...ACTIVE_CUSTOMER_RIDE_STATUSES] },
    },
  });

  if (activeRide) {
    throw new ConflictError('You already have an active ride.');
  }

  const estimateKey = `fare_estimate:${userId}`;

  const estimateCache = await redis.get(estimateKey);

  const cachedEstimates = JSON.parse(estimateCache ?? 'null') as FareBreakdown[] | null;
  const matchingEstimate = cachedEstimates?.find(
    (estimate) => estimate.vehicleType === dto.vehicleType,
  );

  if (
    !matchingEstimate ||
    Math.abs(dto.estimatedFare - matchingEstimate.grandTotal) >
      FARE_MATCH_TOLERANCE + FLOAT_COMPARISON_EPSILON
  ) {
    throw fareMismatch(
      'Estimated fare does not match the latest estimate. Please request a new fare estimate.',
    );
  }

  // The cache does not record the route, so surcharges are confirmed against the requested points.
  const routeZoneSurcharges = await PricingService.findZoneSurcharges(
    { lat: dto.pickupLat, lng: dto.pickupLng },
    { lat: dto.dropoffLat, lng: dto.dropoffLng },
  );

  if (
    PricingService.sumZoneSurcharges(routeZoneSurcharges) !== matchingEstimate.zoneSurchargeTotal
  ) {
    throw fareMismatch(
      'Zone surcharges for this route differ from the latest estimate. Please request a new fare estimate.',
    );
  }

  const promo = await resolveRidePromo(userId, dto.promoCode, matchingEstimate);

  const intermediateStops = dto.stops ?? [];
  const coordinates = [
    { lat: dto.pickupLat, lng: dto.pickupLng },
    ...intermediateStops.map((s) => ({ lat: s.lat, lng: s.lng })),
    { lat: dto.dropoffLat, lng: dto.dropoffLng },
  ];

  const routeData = await getMultiStopRouteData(coordinates);
  const estimatedDistance = Math.round((routeData.distanceMeters / 1_000) * 100) / 100;
  const estimatedDuration = Math.ceil(routeData.durationSeconds / 60);

  const isScheduled = dto.scheduledAt !== undefined;

  const ride = await prisma
    .$transaction(async (tx) => {
      const created = await tx.ride.create({
        data: {
          rideReference: generateRideReference(),
          customerId: customerProfile.id,
          pickupAddress: dto.pickupAddress,
          pickupLatitude: dto.pickupLat,
          pickupLongitude: dto.pickupLng,
          dropoffAddress: dto.dropoffAddress,
          dropoffLatitude: dto.dropoffLat,
          dropoffLongitude: dto.dropoffLng,
          vehicleType: dto.vehicleType,
          estimatedFare: dto.estimatedFare,
          // Plain objects, so Prisma accepts them as JSON.
          zoneSurcharges: matchingEstimate.zoneSurcharges.map(({ zoneId, zoneName, amount }) => ({
            zoneId,
            zoneName,
            amount,
          })),
          promoCodeId: promo?.promoCodeId ?? null,
          promoDiscount: promo?.discountAmount ?? 0,
          estimatedDistance,
          estimatedDuration,
          status: isScheduled ? 'SCHEDULED' : 'REQUESTED',
          scheduledAt: dto.scheduledAt ?? null,
          ...(intermediateStops.length > 0 && {
            stops: {
              create: intermediateStops.map((elm, idx) => ({
                address: elm.address,
                lat: elm.lat,
                lng: elm.lng,
                sequence: idx + 1,
                status: 'PENDING' as const,
              })),
            },
          }),
        },
        include: {
          customerProfile: { select: { userId: true } },
          stops: true,
        },
      });

      if (promo) {
        await PromotionService.redeemPromoForRide(tx, { ...promo, userId, rideId: created.id });
      }

      return created;
    })
    .catch((err: unknown) => {
      // rides_customerId_active_key: a concurrent request got in between the check above and here.
      if (isUniqueViolation(err)) throw new ConflictError('You already have an active ride.');
      throw err;
    });

  if (dto.scheduledAt) {
    await addScheduledRideJob(ride.id, dto.scheduledAt);
    return { ride, dispatchedDriverIds: [], scheduled: true };
  }

  const candidateUserIds = await LocationService.findNearbyDrivers(
    dto.pickupLng,
    dto.pickupLat,
    NEARBY_DRIVER_RADIUS_KM,
  );

  // Redis proposes candidates; eligibility for THIS ride (incl. vehicle type) is the database's call.
  const discoveredDriverIds = await EligibilityService.filterEligible(
    candidateUserIds,
    'DISPATCH_DISCOVERY',
    { vehicleType: dto.vehicleType },
  );

  // Part 10 — Dispatch Integration: final live eligibility validation immediately before the ride
  // request is sent. Any candidate that is no longer ELIGIBLE is removed from Redis, audited and
  // skipped, and dispatch continues to the next eligible candidate.
  const { eligibleUserIds } = await DispatchEligibilityService.gateCandidates(discoveredDriverIds, {
    vehicleType: dto.vehicleType,
    rideId: ride.id,
  });

  await DispatchEligibilityService.recordOffers(ride.id, eligibleUserIds);

  if (eligibleUserIds.length > 0) {
    void NotificationService.sendToUsers(eligibleUserIds, {
      type: 'RIDE_REQUEST',
      title: 'New ride request',
      message: `Pickup: ${ride.pickupAddress}`,
      data: { rideId: ride.id, vehicleType: dto.vehicleType, pickupAddress: ride.pickupAddress },
    }).catch(logNotificationFailure('ride-request'));
  }

  return { ride, dispatchedDriverIds: eligibleUserIds, scheduled: false };
};

const canTransitionRide = (from: RideStatus, to: RideStatus): boolean => {
  return RIDE_TRANSITIONS[from].includes(to);
};

const assertRideTransition = (from: RideStatus, to: RideStatus): void => {
  if (!canTransitionRide(from, to)) {
    throw new BadRequestError(`Invalid ride status transition: ${from} → ${to}.`);
  }
};

const rideStateConflict = () =>
  new ConflictError('The ride was modified by another request. Please refresh and try again.');

const acceptRide = async (driverUserId: string, rideId: string) => {
  const acceptedRide = await prisma
    .$transaction(async (tx) => {
      const driverProfile = await tx.driverProfile.findUnique({
        where: { userId: driverUserId },
        select: { id: true },
      });

      if (!driverProfile) {
        throw new NotFoundError('Driver profile', {
          message: 'Driver profile not found for this user. Complete driver onboarding first.',
        });
      }

      const ride = await tx.ride.findUnique({
        where: { id: rideId },
        select: { id: true, vehicleType: true },
      });
      if (!ride) throw new NotFoundError('Ride');

      // THE authoritative check, against the database and for this ride's vehicle type. Whatever
      // Redis or the "online" switch said earlier does not matter here.
      await EligibilityService.assertEligible(tx, driverUserId, { vehicleType: ride.vehicleType });

      // Being eligible is not enough: dispatch must have offered this ride to this Driver.
      const offer = await tx.rideOffer.findUnique({
        where: { rideId_driverProfileId: { rideId, driverProfileId: driverProfile.id } },
        select: { id: true },
      });
      if (!offer) throw new ForbiddenError('This ride was not offered to you.');

      // Taking the driver offline in one guarded write also serialises concurrent accepts by the
      // same driver: the second waits on this row, then finds it is no longer available.
      const driverLock = await tx.driverProfile.updateMany({
        where: { id: driverProfile.id, isAvailable: true },
        // Remember that the driver was online, so the end of the ride can put them back.
        data: { isAvailable: false, resumeOnlineAfterRide: true },
      });

      if (driverLock.count === 0) {
        throw new BadRequestError('You are not available to accept rides.');
      }

      const claim = await tx.ride.updateMany({
        where: { id: rideId, status: 'REQUESTED', driverProfileId: null, isDeleted: false },
        data: {
          status: 'ACCEPTED',
          driverProfileId: driverProfile.id,
          acceptedAt: new Date(),
        },
      });

      if (claim.count === 0) {
        throw new BadRequestError('Ride is no longer available for acceptance.');
      }

      return tx.ride.findUniqueOrThrow({ where: { id: rideId } });
    })
    .catch(async (err: unknown) => {
      // The transaction rolled back, so the denial is recorded (and a driver who is no longer
      // qualified is switched offline) here, outside it.
      if (err instanceof DriverNotEligibleError) {
        await EligibilityService.observe([err.result], 'RIDE_ACCEPTANCE');
      }
      // rides_driverProfileId_active_key: the database refused a second active ride for this driver.
      if (isUniqueViolation(err)) throw new ConflictError('You already have an active ride.');
      throw err;
    });

  void announceRideChange({
    rideId,
    status: 'ACCEPTED',
    updatedBy: 'DRIVER',
    notify: 'CUSTOMER',
    type: 'RIDE_ACCEPTED',
    title: 'Driver found',
    message: 'A driver accepted your ride and is on the way to the pickup location.',
  }).catch(logNotificationFailure('ride-accepted'));

  return acceptedRide;
};

const updateRideStatus = async (driverUserId: string, rideId: string, dto: UpdateRideStatusDto) => {
  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    include: { customerProfile: { select: { id: true, userId: true } }, promoCode: true },
  });

  if (!ride || ride.isDeleted) {
    throw new NotFoundError('Ride');
  }

  const driverProfile = await prisma.driverProfile.findUnique({
    where: { userId: driverUserId },
    select: { id: true },
  });

  if (!driverProfile || ride.driverProfileId !== driverProfile.id) {
    throw new ForbiddenError('You are not the assigned driver for this ride.');
  }

  assertRideTransition(ride.status, dto.status);

  const timestampField = STATUS_TIMESTAMP_MAP[dto.status];

  const rideUpdateData: Prisma.RideUpdateManyMutationInput = {
    status: dto.status,
    [timestampField]: new Date(),
    ...(dto.finalDistanceKm !== undefined && { distanceKm: dto.finalDistanceKm }),
    ...(dto.finalDurationMinutes !== undefined && { durationMinutes: dto.finalDurationMinutes }),
  };

  const guard = { id: rideId, status: ride.status, driverProfileId: driverProfile.id };

  if (dto.status !== 'COMPLETED') {
    const updatedRide = await prisma.$transaction(async (tx) => {
      const result = await tx.ride.updateMany({ where: guard, data: rideUpdateData });
      if (result.count === 0) throw rideStateConflict();
      return tx.ride.findUniqueOrThrow({ where: { id: rideId } });
    });
    notifyRideStatus(rideId, dto.status);
    return { ride: updatedRide, fareBreakdown: null };
  }

  const actualDistKm = dto.actualDistanceKm ?? dto.finalDistanceKm ?? 1;
  const actualDurMin = dto.actualDurationMinutes ?? dto.finalDurationMinutes ?? 10;

  const fareBreakdown = await PricingService.calculateFinalFare(
    ride.vehicleType,
    actualDistKm,
    actualDurMin,
    {
      tolls: dto.tolls,
      waitingTimeMinutes: dto.waitingTimeMinutes,
      zoneSurcharges: PricingService.parseZoneSurcharges(ride.zoneSurcharges),
      // `promoCodeId` is only set together with a redemption, in requestRide.
      redeemedPromo: ride.promoCode,
    },
  );

  rideUpdateData.finalFare = fareBreakdown.grandTotal;
  rideUpdateData.promoDiscount = fareBreakdown.discountAmount;
  rideUpdateData.distanceKm = fareBreakdown.distanceKm;
  rideUpdateData.durationMinutes = fareBreakdown.estimatedDurationMinutes;

  const completed = await prisma.$transaction(async (tx) => {
    const result = await tx.ride.updateMany({ where: guard, data: rideUpdateData });
    if (result.count === 0) throw rideStateConflict();

    if (ride.promoCodeId) {
      await tx.promoUsage.updateMany({
        where: { rideId },
        data: { discountApplied: fareBreakdown.discountAmount },
      });
    }

    await tx.driverProfile.update({
      where: { id: driverProfile.id },
      data: { totalRides: { increment: 1 } },
    });
    // Back online only if still eligible: a revocation during the ride lets the ride finish, then
    // the driver stays offline.
    const standing = await EligibilityService.resumeAvailabilityAfterRide(
      tx,
      driverUserId,
      driverProfile.id,
    );
    await tx.customerProfile.update({
      where: { id: ride.customerProfile.id },
      data: { totalRides: { increment: 1 } },
    });

    const completedRide = await tx.ride.findUniqueOrThrow({ where: { id: rideId } });
    // Records which referrals this ride qualified (nothing is paid here), in this transaction so a
    // ride qualifies a referral if and only if its completion committed. Never blocks the completion.
    const qualifiedReferralIds = await ReferralService.qualifyWithoutBlocking(tx, {
      rideId,
      customerUserId: ride.customerProfile.userId,
      driverUserId,
      finalFare: completedRide.finalFare,
    });

    return { ride: completedRide, standing, qualifiedReferralIds };
  });
  await EligibilityService.observe([completed.standing], 'RIDE_CLOSED');
  // Pay after the commit. A failure is logged, and the scheduled sweep pays it later.
  if (completed.qualifiedReferralIds.length > 0) {
    await ReferralService.rewardMany(completed.qualifiedReferralIds);
  }

  void ReceiptService.generateAndSendReceipt(rideId);
  notifyRideStatus(rideId, 'COMPLETED');

  return { ride: completed.ride, fareBreakdown };
};

const assertRideParticipant = (
  ride: { customerProfile: { userId: string }; driverProfile: { userId: string } | null },
  userId: string,
): void => {
  const isCustomer = ride.customerProfile.userId === userId;
  const isAssignedDriver = ride.driverProfile?.userId === userId;

  if (!isCustomer && !isAssignedDriver) {
    throw new ForbiddenError('You are not a participant in this ride.');
  }
};

const cancelRide = async (userId: string, rideId: string, dto: CancelRideDto) => {
  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    select: {
      id: true,
      status: true,
      driverProfileId: true,
      isDeleted: true,
      customerProfile: { select: { userId: true } },
      driverProfile: { select: { userId: true } },
    },
  });

  if (!ride || ride.isDeleted) {
    throw new NotFoundError('Ride');
  }

  assertRideParticipant(ride, userId);

  if (ride.status === 'COMPLETED' || ride.status === 'CANCELLED') {
    throw new BadRequestError('Ride is already completed or cancelled.');
  }

  assertRideTransition(ride.status, 'CANCELLED');

  const cancelled = await prisma.$transaction(async (tx) => {
    const result = await tx.ride.updateMany({
      where: { id: rideId, status: ride.status, driverProfileId: ride.driverProfileId },
      data: {
        status: 'CANCELLED',
        cancelledAt: new Date(),
        cancellationReason: dto.reason,
        promoDiscount: 0,
      },
    });

    if (result.count === 0) throw rideStateConflict();

    await PromotionService.releaseRidePromo(tx, rideId);

    // The driver goes back online only if still eligible (see resumeAvailabilityAfterRide).
    const standing =
      ride.driverProfileId && ride.driverProfile
        ? await EligibilityService.resumeAvailabilityAfterRide(
            tx,
            ride.driverProfile.userId,
            ride.driverProfileId,
          )
        : null;

    return { ride: await tx.ride.findUniqueOrThrow({ where: { id: rideId } }), standing };
  });
  if (cancelled.standing) await EligibilityService.observe([cancelled.standing], 'RIDE_CLOSED');
  const cancelledRide = cancelled.ride;

  const cancelledByCustomer = ride.customerProfile.userId === userId;
  void announceRideChange({
    rideId,
    status: 'CANCELLED',
    updatedBy: cancelledByCustomer ? 'CUSTOMER' : 'DRIVER',
    notify: cancelledByCustomer ? 'DRIVER' : 'CUSTOMER',
    type: 'RIDE_CANCELLED',
    title: 'Ride cancelled',
    message: `The ${cancelledByCustomer ? 'customer' : 'driver'} cancelled this ride. Reason: ${dto.reason}`,
    reason: dto.reason,
  }).catch(logNotificationFailure('ride-cancelled'));

  return cancelledRide;
};

const assertCanRaiseEmergency = async (
  requester: { id: string; role: string },
  rideId: string,
): Promise<{ id: string; status: RideStatus }> => {
  const ride = await prisma.ride.findFirst({
    where: { id: rideId, isDeleted: false },
    select: {
      id: true,
      status: true,
      customerProfile: { select: { userId: true } },
      driverProfile: { select: { userId: true } },
    },
  });

  if (!ride) {
    throw new NotFoundError('Ride');
  }

  const isParticipant =
    ride.customerProfile.userId === requester.id || ride.driverProfile?.userId === requester.id;

  if (!isParticipant && !isAdminRole(requester.role)) {
    throw new ForbiddenError('You can only raise an emergency on your own ride.');
  }

  return { id: ride.id, status: ride.status };
};

const escalateRideToEmergency = async (ride: {
  id: string;
  status: RideStatus;
}): Promise<boolean> => {
  if (!canTransitionRide(ride.status, 'EMERGENCY')) return false;

  const result = await prisma.ride.updateMany({
    where: { id: ride.id, status: ride.status },
    data: { status: 'EMERGENCY' },
  });
  return result.count > 0;
};

const shareRide = async (
  userId: string,
  rideId: string,
): Promise<{ trackingToken: string; trackingUrl: string }> => {
  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    select: {
      id: true,
      status: true,
      isDeleted: true,
      customerProfile: { select: { userId: true } },
      driverProfile: { select: { userId: true } },
    },
  });

  if (!ride || ride.isDeleted) {
    throw new NotFoundError('Ride');
  }

  assertRideParticipant(ride, userId);

  if (ride.status === 'COMPLETED' || ride.status === 'CANCELLED') {
    throw new BadRequestError('Ride is already completed or cancelled.');
  }

  const trackingToken = randomUUID();
  const redisKey = `tracking_token:${trackingToken}`;
  await redis.setex(redisKey, TRACKING_TOKEN_TTL_SECONDS, rideId);

  return {
    trackingToken,
    trackingUrl: `${TRACKING_BASE_URL}/${trackingToken}`,
  };
};

//

//

const rideBaseSelect = {
  id: true,
  status: true,
  vehicleClass: true,
  vehicleType: true,
  pickupAddress: true,
  pickupLatitude: true,
  pickupLongitude: true,
  dropoffAddress: true,
  dropoffLatitude: true,
  dropoffLongitude: true,
  estimatedFare: true,
  finalFare: true,
  estimatedDistance: true,
  estimatedDuration: true,
  distanceKm: true,
  durationMinutes: true,
  scheduledAt: true,
  requestedAt: true,
  acceptedAt: true,
  arrivedAt: true,
  startedAt: true,
  completedAt: true,
  cancelledAt: true,
  cancellationReason: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.RideSelect;

const participantUserSelect = { select: { firstName: true, lastName: true } } as const;
const adminUserSelect = {
  select: { id: true, firstName: true, lastName: true, email: true, phone: true },
} as const;

const rideSelectFor = (role: string) => {
  if (isAdminRole(role)) {
    return {
      ...rideBaseSelect,
      customerProfile: { select: { id: true, user: adminUserSelect } },
      driverProfile: { select: { id: true, user: adminUserSelect } },
    } satisfies Prisma.RideSelect;
  }
  if (role === 'DRIVER') {
    return {
      ...rideBaseSelect,
      customerProfile: { select: { averageRating: true, user: participantUserSelect } },
    } satisfies Prisma.RideSelect;
  }
  return {
    ...rideBaseSelect,
    driverProfile: {
      select: {
        averageRating: true,
        user: participantUserSelect,
        vehicleAssignments: {
          ...activeAssignmentArgs,
          select: {
            vehicle: {
              select: {
                vehicleType: true,
                brand: true,
                model: true,
                color: true,
                licensePlate: true,
              },
            },
          },
        },
      },
    },
  } satisfies Prisma.RideSelect;
};

const rideScopeFor = (viewer: RideViewer): Prisma.RideWhereInput => {
  switch (viewer.role) {
    case 'CUSTOMER':
      return { customerProfile: { userId: viewer.id } };
    case 'DRIVER':
      return { driverProfile: { userId: viewer.id } };
    case 'ADMIN':
    case 'SUPER_ADMIN':
      return {};
    default:
      throw new ForbiddenError('Your role cannot view rides.');
  }
};

/** Customers see their driver's vehicle as `driverProfile.vehicle`, the shape clients expect. */
const presentRide = <R extends object>(ride: R): R | (R & { driverProfile: object }) =>
  'driverProfile' in ride && ride.driverProfile && typeof ride.driverProfile === 'object'
    ? { ...ride, driverProfile: flattenCurrentVehicle(ride.driverProfile) }
    : ride;

const listRides = async (viewer: RideViewer, query: ListRidesQuery) => {
  const { page, limit, status, userId } = query;

  const where: Prisma.RideWhereInput = {
    isDeleted: false,
    ...rideScopeFor(viewer),
    ...(status && { status }),

    ...(isAdminRole(viewer.role) &&
      userId && {
        OR: [{ customerProfile: { userId } }, { driverProfile: { userId } }],
      }),
  };

  const [rides, total] = await prisma.$transaction([
    prisma.ride.findMany({
      where,
      select: rideSelectFor(viewer.role),
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.ride.count({ where }),
  ]);

  return { rides: rides.map(presentRide), meta: buildPaginationMeta(total, page, limit) };
};

const getRide = async (viewer: RideViewer, rideId: string) => {
  const ride = await prisma.ride.findFirst({
    where: { id: rideId, isDeleted: false, ...rideScopeFor(viewer) },
    select: {
      ...rideSelectFor(viewer.role),
      stops: {
        orderBy: { sequence: 'asc' },
        select: { id: true, address: true, lat: true, lng: true, sequence: true, status: true },
      },
    },
  });

  if (!ride) {
    throw new NotFoundError('Ride');
  }

  return presentRide(ride);
};

const cancelRideByAdmin = async (rideId: string, payload: AdminCancelRideInput) => {
  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    include: { customerProfile: true, driverProfile: true },
  });

  if (!ride) {
    throw new NotFoundError('Ride');
  }

  if (ride.status === 'COMPLETED' || ride.status === 'CANCELLED') {
    throw new ConflictError(`Ride is already ${ride.status} and cannot be cancelled.`);
  }

  const cancelledByAdmin = await prisma.$transaction(async (tx) => {
    const result = await tx.ride.updateMany({
      where: { id: rideId, status: ride.status },
      data: {
        status: 'CANCELLED',
        cancellationReason: `ADMIN_CANCELLED: ${payload.reason}`,
        cancelledAt: new Date(),
        promoDiscount: 0,
      },
    });

    if (result.count === 0) {
      throw new ConflictError(
        'The ride was modified by another request. Please refresh and try again.',
      );
    }

    await PromotionService.releaseRidePromo(tx, rideId);

    const standing = ride.driverProfile
      ? await EligibilityService.resumeAvailabilityAfterRide(
          tx,
          ride.driverProfile.userId,
          ride.driverProfile.id,
        )
      : null;

    return { ride: await tx.ride.findUniqueOrThrow({ where: { id: rideId } }), standing };
  });
  if (cancelledByAdmin.standing) {
    await EligibilityService.observe([cancelledByAdmin.standing], 'RIDE_CLOSED');
  }
  const updatedRide = cancelledByAdmin.ride;

  NotificationService.emitRideStatus({
    rideId,
    status: 'CANCELLED',
    updatedBy: 'ADMIN',
    reason: payload.reason,
  });

  void NotificationService.dispatch({
    userId: ride.customerProfile.userId,
    type: 'RIDE_CANCELLED',
    title: 'Ride Cancelled by Support',
    message: `Your ride was cancelled by an admin. Reason: ${payload.reason}`,
    data: { rideId },
  }).catch(logNotificationFailure('admin-cancel-customer'));

  if (ride.driverProfile) {
    void NotificationService.dispatch({
      userId: ride.driverProfile.userId,
      type: 'RIDE_CANCELLED',
      title: 'Ride Cancelled by Support',
      message: `The current ride was cancelled by an admin. Reason: ${payload.reason}`,
      data: { rideId },
    }).catch(logNotificationFailure('admin-cancel-driver'));
  }

  return updatedRide;
};

export const RideService = {
  cancelRideByAdmin,
  listRides,
  getRide,
  updateDriverLocation,
  findNearbyDrivers,
  estimateFare,
  requestRide,
  canTransitionRide,
  assertRideTransition,
  acceptRide,
  updateRideStatus,
  cancelRide,
  assertCanRaiseEmergency,
  escalateRideToEmergency,
  shareRide,
};
