import { AdminAuditService } from '../admin/admin-audit.service';
import { adminAuditContext, type AdminActionContext } from '../admin/admin-actor';
import { Prisma, RideStatus, type UserRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import prisma from '../../config/db';
import { LocationService, redis } from '../../utils/redis';
import { PricingService } from './pricing.service';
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
import { createRide } from './ride.creation.service';
import {
  completeRide,
  markDriverArrived,
  markDriverArriving,
  startRide,
} from './ride.operation.service';
import { assignDriver } from './ride.assignment.service';
import { acceptDispatchOffer } from '../dispatch/dispatch.offer.service';
import { ConfigProvider } from '../settings/config.provider';
import { reassignRideWithNewDispatch } from '../dispatch/dispatch.reassignment.service';
import { DispatchMetrics } from '../dispatch/dispatch.observability';
import { getDispatchEventBacklog } from '../dispatch/dispatch.events';
import { getRideHistory, transitionRide } from './ride.lifecycle.service';
import { lockRideRow } from './ride.emergency.service';
import { cancelRide as cancelRideCoordinated } from './ride.cancellation.service';
import { operatorRideScope, resolveRideOperator } from './ride.access';
import { RideErrors } from './ride.errors';
import { RideMetrics } from './ride.observability';
import {
  activeAssignmentArgs,
  flattenCurrentVehicle,
  withCurrentVehicle,
} from '../vehicle/vehicle.util';
import { EligibilityService } from '../driver/eligibility.service';
import { DispatchEligibilityService } from '../dispatch/dispatch.service';
import { findDispatchCandidateUserIds } from '../dispatch/dispatch.redis';
import { asDriverId } from '../../types/identity';
import { isAdminRole } from '../../utils/roles';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../utils/errors';
import { buildPaginationMeta } from '../../types/api.types';
import type { RequestRideResult, RideViewer } from './ride.interface';
import {
  NEARBY_DRIVER_RADIUS_KM,
  RIDE_TRANSITIONS,
  TRACKING_BASE_URL,
  TRACKING_TOKEN_TTL_SECONDS,
} from './ride.constant';
import { driverUser } from '../driver/driver.identity';

const updateDriverLocation = async (
  driverUserId: string,
  dto: UpdateLocationDto,
): Promise<void> => {
  // The database row is written first: it proves the account has a Driver profile and yields the
  // `DriverId` Redis is keyed by (ADR-002). A missing profile fails before Redis is touched.
  const profile = await prisma.driverProfile.update({
    where: { userId: driverUserId },
    data: {
      currentLatitude: dto.lat,
      currentLongitude: dto.lng,
    },
    select: { id: true },
  });

  await LocationService.updateDriverLocation(asDriverId(profile.id), dto.lng, dto.lat);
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
  const candidateIds = await findDispatchCandidateUserIds(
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

/**
 * Part 13 Ride creation lives in ride.creation.service.ts. This wrapper keeps the pre-Part-13
 * `POST /rides/request` contract (and its callers) working unchanged.
 */
const requestRide = async (
  userId: string,
  dto: RequestRideDto,
  options: { idempotencyKey?: string } = {},
): Promise<RequestRideResult> => {
  const result = await createRide(userId, dto, options);
  return {
    ride: result.ride,
    dispatchedDriverIds: result.dispatchedDriverIds,
    scheduled: result.scheduled,
    replayed: result.replayed,
  };
};

const canTransitionRide = (from: RideStatus, to: RideStatus): boolean => {
  return RIDE_TRANSITIONS[from].includes(to);
};

const assertRideTransition = (from: RideStatus, to: RideStatus): void => {
  if (!canTransitionRide(from, to)) {
    throw new BadRequestError(`Invalid ride status transition: ${from} → ${to}.`);
  }
};

/**
 * Dispatch offer acceptance compatibility adapter. Part 14 owns the offer lifecycle; this route
 * delegates to the single Part 14 accept flow (which in turn calls Part 13's authoritative atomic
 * assignment operation). There is no second acceptance implementation.
 */
const acceptRide = async (driverUserId: string, rideId: string) => {
  const result = await acceptDispatchOffer({ driverUserId, rideId });
  return result.ride;
};

/**
 * Pre-Part-13 generic status endpoint. It maps the client action onto the centralized lifecycle
 * operations, so an old client cannot bypass the transition matrix, history or idempotency rules.
 */
const updateRideStatus = async (driverUserId: string, rideId: string, dto: UpdateRideStatusDto) => {
  if (dto.status === 'DRIVER_ARRIVED') {
    const ride = await markDriverArrived({ driverUserId, rideId });
    return { ride, fareBreakdown: null };
  }

  if (dto.status === 'IN_PROGRESS') {
    const result = await startRide({ driverUserId, rideId });
    return { ride: result.ride, fareBreakdown: null };
  }

  const result = await completeRide({
    driverUserId,
    rideId,
    finalDistanceKm: dto.finalDistanceKm,
    finalDurationMinutes: dto.finalDurationMinutes,
    actualDistanceKm: dto.actualDistanceKm,
    actualDurationMinutes: dto.actualDurationMinutes,
    tolls: dto.tolls,
    waitingTimeMinutes: dto.waitingTimeMinutes,
  });
  return { ride: result.ride, fareBreakdown: result.fareBreakdown };
};

const assertRideParticipant = (
  ride: { customerProfile: { userId: string }; driverProfile: { userId: string | null } | null },
  userId: string,
): void => {
  const isCustomer = ride.customerProfile.userId === userId;
  const isAssignedDriver = ride.driverProfile?.userId === userId;

  if (!isCustomer && !isAssignedDriver) {
    throw new ForbiddenError('You are not a participant in this ride.');
  }
};

const cancelRide = async (
  userId: string,
  rideId: string,
  dto: CancelRideDto,
  request?: { ipAddress?: string; userAgent?: string },
) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });
  const actorType = isAdminRole(user?.role ?? '')
    ? 'ADMIN'
    : user?.role === 'DRIVER'
      ? 'DRIVER'
      : 'CUSTOMER';

  // Part 14 §9 — configurable automatic reassignment on Driver cancellation before pickup. Default
  // policy (empty DISPATCH_AUTO_REASSIGN_CASES) keeps the Part 13 cancellation workflow unchanged.
  if (
    actorType === 'DRIVER' &&
    (await ConfigProvider.getJson<string[]>('dispatch.reassignment.auto_cases')).includes(
      'DRIVER_CANCELLATION',
    )
  ) {
    const current = await prisma.ride.findFirst({
      where: { id: rideId, isDeleted: false },
      select: { status: true },
    });
    if (
      current &&
      ['DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'ACCEPTED'].includes(current.status)
    ) {
      await reassignRideWithNewDispatch({
        rideId,
        actor: { id: userId, role: 'DRIVER' },
        reason: `Driver cancellation: ${dto.reason}`,
      });
      // The cancelling Driver is no longer the assignee; return the safe public Ride projection
      // showing that the search restarted instead of a driver-only assigned-ride query (404).
      return prisma.ride.findUniqueOrThrow({
        where: { id: rideId },
        select: {
          id: true,
          rideReference: true,
          status: true,
          vehicleType: true,
          vehicleClass: true,
          pickupAddress: true,
          pickupLatitude: true,
          pickupLongitude: true,
          dropoffAddress: true,
          dropoffLatitude: true,
          dropoffLongitude: true,
          estimatedFare: true,
          currency: true,
          requestedAt: true,
          searchStartedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      });
    }
  }

  await cancelRideCoordinated({
    rideId,
    actor: { id: userId, role: user?.role ?? 'CUSTOMER' },
    actorType,
    reason: dto.reason,
    note: dto.note,
    cancellationFeeReference: dto.cancellationFeeReference,
    ipAddress: request?.ipAddress,
    userAgent: request?.userAgent,
  });

  // Read the response back through the role projection instead of returning the raw Ride model:
  // the raw row contains the Admin cancellation note and actor id, which must stay Admin-only.
  return getRide({ id: userId, role: user?.role ?? 'CUSTOMER' }, rideId);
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

const escalateRideToEmergency = async (
  ride: { id: string; status: RideStatus },
  actor: { id: string; role: string } = { id: '', role: 'SYSTEM' },
): Promise<boolean> => {
  try {
    const result = await prisma.$transaction(async (tx) => {
      // Waits for an alert being closed on this ride, then judges the status it left behind.
      await lockRideRow(tx, ride.id);
      const current = await tx.ride.findUnique({
        where: { id: ride.id },
        select: { id: true, status: true, version: true, isDeleted: true },
      });
      if (!current || current.isDeleted || current.status === 'EMERGENCY') return false;
      if (!canTransitionRide(current.status, 'EMERGENCY')) return false;

      await transitionRide({
        tx,
        ride: current,
        action: 'ESCALATE_EMERGENCY',
        actor: { id: actor.id || null, role: actor.role as UserRole },
        source: actor.role === 'ADMIN' || actor.role === 'SUPER_ADMIN' ? 'ADMIN_API' : 'API',
        reason: 'SOS emergency escalated the ride',
        metadata: { initiatedBy: actor.id || null },
        idempotent: true,
      });
      return true;
    });
    return result;
  } catch {
    // A ride that moved on (completed/cancelled) simply does not escalate; SOS still succeeds.
    return false;
  }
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

/**
 * Customer / Driver / Operator projection. Internal cancellation metadata (the Admin actor id and
 * the free-text Admin note) is deliberately not selected: it is only available through the Admin
 * projection below, so it cannot leak through a read, a list or a serializer.
 */
const ridePublicSelect = {
  id: true,
  status: true,
  vehicleClass: true,
  vehicleType: true,
  pickupAddress: true,
  pickupLatitude: true,
  pickupLongitude: true,
  pickupPlaceReference: true,
  pickupMetadata: true,
  dropoffAddress: true,
  dropoffLatitude: true,
  dropoffLongitude: true,
  dropoffPlaceReference: true,
  dropoffMetadata: true,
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
  rideReference: true,
  rideType: true,
  passengerCount: true,
  customerInstructions: true,
  currency: true,
  paymentMethod: true,
  assignedAt: true,
  driverArrivingAt: true,
  noDriverFoundAt: true,
  expiredAt: true,
  cancelledByRole: true,
  cancellationFeeReference: true,
  ratingEligible: true,
  version: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.RideSelect;

const participantUserSelect = { select: { firstName: true, lastName: true } } as const;
const adminUserSelect = {
  select: { id: true, firstName: true, lastName: true, email: true, phone: true },
} as const;

const operatorRideSelect = {
  ...ridePublicSelect,
  customerProfile: { select: { user: participantUserSelect } },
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

const rideSelectFor = (role: string) => {
  if (isAdminRole(role)) {
    return {
      ...ridePublicSelect,
      paymentMethodReference: true,
      // Admin-only cancellation/audit details.
      cancelledById: true,
      cancellationNote: true,
      customerProfile: { select: { id: true, user: adminUserSelect } },
      driverProfile: { select: { id: true, user: adminUserSelect } },
    } satisfies Prisma.RideSelect;
  }
  if (role === 'TVDE_OPERATOR' || role === 'FLEET_MANAGER') {
    return operatorRideSelect;
  }
  if (role === 'DRIVER') {
    return {
      ...ridePublicSelect,
      customerProfile: { select: { averageRating: true, user: participantUserSelect } },
    } satisfies Prisma.RideSelect;
  }
  return {
    ...ridePublicSelect,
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

const rideScopeFor = async (viewer: RideViewer): Promise<Prisma.RideWhereInput> => {
  switch (viewer.role) {
    case 'CUSTOMER':
      return { customerProfile: { userId: viewer.id } };
    case 'DRIVER':
      return { driverProfile: { userId: viewer.id } };
    case 'TVDE_OPERATOR':
    case 'FLEET_MANAGER': {
      const { operatorId } = await resolveRideOperator(viewer);
      return operatorRideScope(operatorId);
    }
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

interface OperatorRideUser {
  firstName?: string | null;
  lastName?: string | null;
}

interface OperatorRideShape {
  pickupLatitude?: number | null;
  pickupLongitude?: number | null;
  dropoffLatitude?: number | null;
  dropoffLongitude?: number | null;
  customerProfile?: { user?: OperatorRideUser | null } | null;
  driverProfile?: object | null;
  [key: string]: unknown;
}

/** Operator/Fleet Manager views: no contact details and only coarse coordinates (privacy). */
const presentRideForOperator = (ride: OperatorRideShape): Record<string, unknown> => {
  const maskName = (user?: OperatorRideUser | null): OperatorRideUser | null | undefined =>
    user
      ? {
          firstName: user.firstName ?? null,
          lastName: user.lastName ? `${user.lastName.charAt(0)}.` : null,
        }
      : user;
  const coord = (value?: number | null): number | null | undefined =>
    typeof value === 'number' ? Math.round(value * 1_000) / 1_000 : value;

  // Client instructions and arbitrary location metadata can contain private data; Operators and
  // Fleet Managers only need the operational ride fields.
  const { pickupMetadata, dropoffMetadata, customerInstructions, ...safe } = ride;
  void pickupMetadata;
  void dropoffMetadata;
  void customerInstructions;

  return {
    ...safe,
    pickupLatitude: coord(ride.pickupLatitude),
    pickupLongitude: coord(ride.pickupLongitude),
    dropoffLatitude: coord(ride.dropoffLatitude),
    dropoffLongitude: coord(ride.dropoffLongitude),
    ...(ride.customerProfile && {
      customerProfile: {
        ...ride.customerProfile,
        user: maskName(ride.customerProfile.user),
      },
    }),
    driverProfile: ride.driverProfile
      ? flattenCurrentVehicle(ride.driverProfile)
      : ride.driverProfile,
    piiMasked: true,
  };
};

const presentRideFor = (ride: object, role: string) =>
  role === 'TVDE_OPERATOR' || role === 'FLEET_MANAGER'
    ? presentRideForOperator(ride as unknown as OperatorRideShape)
    : presentRide(ride);

const listRides = async (viewer: RideViewer, query: ListRidesQuery) => {
  const {
    page,
    limit,
    status,
    userId,
    rideReference,
    customerId,
    driverId,
    operatorId,
    fromDate,
    toDate,
    search,
  } = query;

  const and: Prisma.RideWhereInput[] = [];
  if (isAdminRole(viewer.role) && userId) {
    and.push({ OR: [{ customerProfile: { userId } }, { driverProfile: { userId } }] });
  }
  if (search) {
    and.push({
      OR: [
        { rideReference: { contains: search, mode: 'insensitive' } },
        { pickupAddress: { contains: search, mode: 'insensitive' } },
        { dropoffAddress: { contains: search, mode: 'insensitive' } },
      ],
    });
  }

  const where: Prisma.RideWhereInput = {
    isDeleted: false,
    ...(await rideScopeFor(viewer)),
    ...(status && { status }),
    ...(rideReference && { rideReference: { contains: rideReference, mode: 'insensitive' } }),
    ...(customerId && { customerId }),
    ...(driverId && { driverProfileId: driverId }),
    ...(isAdminRole(viewer.role) && operatorId && { operatorId }),
    ...((fromDate || toDate) && {
      createdAt: {
        ...(fromDate && { gte: new Date(fromDate) }),
        ...(toDate && { lte: new Date(toDate) }),
      },
    }),
    ...(and.length > 0 && { AND: and }),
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

  return {
    rides: rides.map((ride) => presentRideFor(ride, viewer.role)),
    meta: buildPaginationMeta(total, page, limit),
  };
};

const getCurrentDriverRide = async (driverUserId: string) => {
  const driverProfile = await prisma.driverProfile.findUnique({
    where: { userId: driverUserId },
    select: { id: true },
  });
  if (!driverProfile) return null;

  const ride = await prisma.ride.findFirst({
    where: {
      driverProfileId: driverProfile.id,
      isDeleted: false,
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
    select: {
      ...rideSelectFor('DRIVER'),
      stops: {
        orderBy: { sequence: 'asc' },
        select: { id: true, address: true, lat: true, lng: true, sequence: true, status: true },
      },
    },
    orderBy: { updatedAt: 'desc' },
  });

  return ride ? presentRideFor(ride, 'DRIVER') : null;
};

const getRideTracking = async (customerUserId: string, rideId: string) => {
  const ride = await prisma.ride.findFirst({
    where: {
      id: rideId,
      isDeleted: false,
      customerProfile: { userId: customerUserId },
    },
    select: {
      id: true,
      rideReference: true,
      status: true,
      pickupLatitude: true,
      pickupLongitude: true,
      dropoffLatitude: true,
      dropoffLongitude: true,
      driverProfile: {
        select: {
          id: true,
          currentLatitude: true,
          currentLongitude: true,
          averageRating: true,
          user: { select: { firstName: true, lastName: true } },
        },
      },
    },
  });
  if (!ride) throw RideErrors.notFound();

  if (
    !ride.driverProfile ||
    ride.driverProfile.currentLatitude === null ||
    ride.driverProfile.currentLongitude === null ||
    ['COMPLETED', 'CANCELLED', 'NO_DRIVER_FOUND', 'EXPIRED'].includes(ride.status)
  ) {
    return {
      rideId: ride.id,
      rideReference: ride.rideReference,
      status: ride.status,
      available: false,
      driver: null,
      location: null,
    };
  }

  return {
    rideId: ride.id,
    rideReference: ride.rideReference,
    status: ride.status,
    available: true,
    driver: {
      id: ride.driverProfile.id,
      firstName: driverUser(ride.driverProfile).firstName,
      lastName: driverUser(ride.driverProfile).lastName,
      averageRating: ride.driverProfile.averageRating,
    },
    location: {
      lat: ride.driverProfile.currentLatitude,
      lng: ride.driverProfile.currentLongitude,
    },
  };
};

const driverArriving = async (
  driverUserId: string,
  rideId: string,
  location: { lat?: number; lng?: number },
) => markDriverArriving({ driverUserId, rideId, location });

const driverArrived = async (
  driverUserId: string,
  rideId: string,
  location: { lat?: number; lng?: number },
) => markDriverArrived({ driverUserId, rideId, location });

const driverStartRide = async (
  driverUserId: string,
  rideId: string,
  location: { lat?: number; lng?: number },
) => startRide({ driverUserId, rideId, location });

const driverCompleteRide = async (
  driverUserId: string,
  rideId: string,
  input: {
    finalDistanceKm?: number;
    finalDurationMinutes?: number;
    actualDistanceKm?: number;
    actualDurationMinutes?: number;
    tolls?: number;
    waitingTimeMinutes?: number;
    endLocation?: { lat?: number; lng?: number };
  },
) => completeRide({ driverUserId, rideId, ...input });

const getRide = async (viewer: RideViewer, rideId: string) => {
  const ride = await prisma.ride.findFirst({
    where: { id: rideId, isDeleted: false, ...(await rideScopeFor(viewer)) },
    select: {
      ...rideSelectFor(viewer.role),
      stops: {
        orderBy: { sequence: 'asc' },
        select: { id: true, address: true, lat: true, lng: true, sequence: true, status: true },
      },
    },
  });

  if (!ride) {
    // Operators/Fleet Managers get an explicit denial when the ride exists but belongs to another
    // Operator; Customers/Drivers keep the non-enumerable 404.
    if (viewer.role === 'TVDE_OPERATOR' || viewer.role === 'FLEET_MANAGER') {
      const exists = await prisma.ride.findFirst({
        where: { id: rideId, isDeleted: false },
        select: { id: true },
      });
      if (exists) throw RideErrors.accessDenied('This ride does not belong to your Operator.');
    }
    throw RideErrors.notFound();
  }

  return presentRideFor(ride, viewer.role);
};

const cancelRideByAdmin = async (
  rideId: string,
  payload: AdminCancelRideInput,
  actor: { id: string; role: string },
  request?: { ipAddress?: string; userAgent?: string },
) => {
  const result = await cancelRideCoordinated({
    rideId,
    actor: { id: actor.id, role: actor.role as UserRole },
    actorType: 'ADMIN',
    reason: payload.reason,
    note: payload.note,
    cancellationFeeReference: payload.cancellationFeeReference,
    ipAddress: request?.ipAddress,
    userAgent: request?.userAgent,
  });
  return result.ride;
};

const reassignRideByAdmin = async (
  rideId: string,
  payload: { driverId: string; reason: string },
  actor: AdminActionContext,
) => {
  // ADR-002: `driverId` is DriverProfile.id. A User id is not accepted.
  const driver = await prisma.driverProfile.findUnique({
    where: { id: payload.driverId },
    select: { userId: true, isDeleted: true, user: { select: { role: true } } },
  });
  if (!driver?.userId || driver.isDeleted || driver.user?.role !== 'DRIVER') {
    throw RideErrors.driverNotEligible([
      { code: 'USER_NOT_DRIVER', message: 'The supplied driverId is not a Driver profile.' },
    ]);
  }
  const driverAccountUserId = driver.userId;

  const result = await assignDriver({
    rideId,
    driverUserId: driverAccountUserId,
    actor: { id: actor.userId, role: actor.role },
    source: 'ADMIN_API',
    requireAvailable: true,
    reason: payload.reason,
    onAssigned: async (tx, change) => {
      await AdminAuditService.record(tx, {
        ...adminAuditContext(actor),
        module: 'dispatch',
        eventType: 'dispatch.ride.reassigned',
        action: 'OVERRIDE',
        resourceType: 'RIDE',
        resourceId: rideId,
        targetUserId: driverAccountUserId,
        permissionCode: 'admin:dispatch:reassign',
        reason: payload.reason,
        before: { driverProfileId: change.previousDriverProfileId },
        after: { driverProfileId: change.driverProfileId },
      });
    },
  });

  return { ride: result.ride, reassigned: result.reassigned };
};

const getRideMetrics = async () => {
  const [searchingNow, activeNow, dispatchOutboxBacklog] = await Promise.all([
    prisma.ride.count({ where: { status: 'SEARCHING', isDeleted: false } }),
    prisma.ride.count({
      where: {
        isDeleted: false,
        status: { in: ['DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS'] },
      },
    }),
    getDispatchEventBacklog(),
  ]);
  return {
    ...RideMetrics.snapshot(),
    searchingNow,
    activeNow,
    dispatch: DispatchMetrics.snapshot(dispatchOutboxBacklog),
  };
};

export const RideService = {
  cancelRideByAdmin,
  listRides,
  getRide,
  getCurrentDriverRide,
  driverArriving,
  driverArrived,
  driverStartRide,
  driverCompleteRide,
  getRideHistory,
  getRideTracking,
  reassignRideByAdmin,
  getRideMetrics,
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
