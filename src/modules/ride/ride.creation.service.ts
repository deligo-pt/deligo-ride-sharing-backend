import { createHash } from 'crypto';
import { Prisma, type Ride, type VehicleType } from '@prisma/client';
import prisma from '../../config/db';
import { rideRuntimeConfig } from './ride.config';
import { redis } from '../../utils/redis';
import { findDispatchCandidateUserIds } from '../dispatch/dispatch.redis';
import { getMultiStopRouteData } from '../../utils/map.service';
import { isPointInPolygon, parsePolygon } from '../../utils/geo.utils';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../utils/errors';
import { addScheduledRideJob } from '../../queues/ride.queue';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { PromotionService } from '../promotion/promotion.service';
import { PricingService } from './pricing.service';
import { DispatchEligibilityService } from '../dispatch/dispatch.service';
import { EligibilityService } from '../driver/eligibility.service';
import type { FareBreakdown } from './pricing.interface';
import type { CreateRideDto } from './ride.validation';
import {
  FARE_MATCH_TOLERANCE,
  FLOAT_COMPARISON_EPSILON,
  MIN_TRIP_DISTANCE_METERS,
  NEARBY_DRIVER_RADIUS_KM,
  RIDE_IDEMPOTENCY_RETENTION_HOURS,
} from './ride.constant';
import { generateRideReference } from './ride.reference';
import { RideErrors } from './ride.errors';
import { enqueueRideEvent, flushRideEvents } from './ride.events';
import { recordRideCreated, transitionRide } from './ride.lifecycle.service';
import { RideMetrics, logRide } from './ride.observability';

export interface CreateRideResult {
  ride: Ride;
  dispatchedDriverIds: string[];
  scheduled: boolean;
  replayed: boolean;
}

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

/** True when the Prisma unique-violation target names the given columns/constraint. */
const violationMentions = (err: unknown, fragment: string): boolean => {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return false;
  return JSON.stringify(err.meta ?? {})
    .toLowerCase()
    .includes(fragment.toLowerCase());
};

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Deterministic JSON so the same logical payload always hashes the same. */
const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
};

const payloadHashFor = (customerProfileId: string, dto: CreateRideDto): string =>
  createHash('sha256')
    .update(stableStringify({ customerProfileId, ...dto, idempotencyKey: undefined }))
    .digest('hex');

const idempotencyLockKey = (customerProfileId: string, key: string): string =>
  `ride-idempotency:${customerProfileId}:${key}`;

const fareMismatch = (message: string): BadRequestError =>
  new BadRequestError(message, undefined, 'ESTIMATED_FARE_MISMATCH');

interface ResolvedCustomer {
  customerProfileId: string;
  customerUserId: string;
}

const resolveActiveCustomer = async (userId: string): Promise<ResolvedCustomer> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      role: true,
      status: true,
      isDeleted: true,
      customerProfile: { select: { id: true } },
    },
  });

  if (!user || !user.customerProfile) {
    throw new NotFoundError('Customer profile', {
      message: 'Customer profile not found for this user. Create a customer profile first.',
    });
  }
  if (user.isDeleted || user.role !== 'CUSTOMER') {
    throw new ForbiddenError('Only an active customer account can request a ride.');
  }
  if (user.status !== 'ACTIVE') {
    throw new ForbiddenError('Your customer account is not active.');
  }

  return { customerProfileId: user.customerProfile.id, customerUserId: user.id };
};

const assertLocationBounds = (dto: CreateRideDto): void => {
  if (
    !Number.isFinite(dto.pickupLat) ||
    !Number.isFinite(dto.pickupLng) ||
    dto.pickupLat < -90 ||
    dto.pickupLat > 90 ||
    dto.pickupLng < -180 ||
    dto.pickupLng > 180 ||
    dto.pickupAddress.trim().length === 0
  ) {
    throw RideErrors.invalidPickup('Pickup coordinates or address are invalid.');
  }

  if (
    !Number.isFinite(dto.dropoffLat) ||
    !Number.isFinite(dto.dropoffLng) ||
    dto.dropoffLat < -90 ||
    dto.dropoffLat > 90 ||
    dto.dropoffLng < -180 ||
    dto.dropoffLng > 180 ||
    dto.dropoffAddress.trim().length === 0
  ) {
    throw RideErrors.invalidDestination('Destination coordinates or address are invalid.');
  }
};

const assertDistinctLocations = (dto: CreateRideDto): void => {
  assertLocationBounds(dto);
  if (dto.pickupLat === dto.dropoffLat && dto.pickupLng === dto.dropoffLng) {
    throw RideErrors.invalidDestination('Pickup and destination cannot be the same location.');
  }

  const metres =
    PricingService.haversineKm(dto.pickupLat, dto.pickupLng, dto.dropoffLat, dto.dropoffLng) *
    1_000;

  if (metres < MIN_TRIP_DISTANCE_METERS) {
    throw RideErrors.invalidDestination(
      'Pickup and destination are too close to form a valid trip.',
    );
  }
};

const assertServiceArea = async (dto: CreateRideDto): Promise<void> => {
  if (
    dto.serviceArea &&
    rideRuntimeConfig.supportedServiceAreas.length > 0 &&
    !rideRuntimeConfig.supportedServiceAreas.some(
      (area) => area.toLowerCase() === dto.serviceArea!.toLowerCase(),
    )
  ) {
    throw RideErrors.serviceAreaUnavailable(
      `Service area "${dto.serviceArea}" is not available on this platform.`,
    );
  }

  if (!rideRuntimeConfig.serviceAreaEnforced) return;

  const zones = await prisma.zone.findMany({
    where: { isActive: true },
    select: { polygon: true },
  });
  if (zones.length === 0) {
    throw RideErrors.serviceUnavailable('Ride service areas are not configured.');
  }

  const covered = zones.some((zone) => {
    const polygon = parsePolygon(zone.polygon);
    return polygon.length >= 3 && isPointInPolygon(dto.pickupLat, dto.pickupLng, polygon);
  });

  if (!covered) {
    throw RideErrors.serviceAreaUnavailable(
      'Ride service is not available at this pickup location.',
    );
  }
};

const assertPaymentReady = async (
  customerUserId: string,
  dto: CreateRideDto,
  estimatedFare: number,
): Promise<void> => {
  const method = dto.paymentMethod ?? (dto.paymentMethodReference ? 'CARD' : 'CASH');

  if (method === 'CARD' && !dto.paymentMethodReference) {
    throw RideErrors.paymentMethodRequired();
  }
  if (rideRuntimeConfig.requirePaymentMethod && !dto.paymentMethod && !dto.paymentMethodReference) {
    throw RideErrors.paymentMethodRequired();
  }

  if (method === 'WALLET') {
    const wallet = await prisma.wallet.findUnique({
      where: { userId: customerUserId },
      select: { balance: true, currency: true },
    });
    const balance = wallet ? Number(wallet.balance) : 0;
    if (wallet && wallet.currency !== 'EUR') {
      throw RideErrors.paymentNotReady('Your wallet currency is not supported for this ride.');
    }
    if (balance + FLOAT_COMPARISON_EPSILON < estimatedFare) {
      throw RideErrors.paymentNotReady(
        'Your wallet balance does not cover the estimated fare for this ride.',
      );
    }
  }
};

const cachedEstimateFor = async (
  customerUserId: string,
  vehicleType: VehicleType,
): Promise<FareBreakdown> => {
  const cached = JSON.parse((await redis.get(`fare_estimate:${customerUserId}`)) ?? 'null') as
    | FareBreakdown[]
    | null;
  const matching = cached?.find((estimate) => estimate.vehicleType === vehicleType);
  if (!matching) {
    throw fareMismatch(
      'Estimated fare does not match the latest estimate. Please request a new fare estimate.',
    );
  }
  return matching;
};

const computeEstimate = async (
  customerUserId: string,
  dto: CreateRideDto,
): Promise<FareBreakdown> => {
  let estimates: FareBreakdown[];
  try {
    estimates = await PricingService.calculateEstimate(
      dto.pickupLat,
      dto.pickupLng,
      dto.dropoffLat,
      dto.dropoffLng,
      dto.vehicleType,
      dto.promoCode,
      1.0,
      dto.stops,
      customerUserId,
    );
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
    logRide('error', {
      operation: 'estimate',
      actorId: customerUserId,
      code: 'RIDE_SERVICE_UNAVAILABLE',
    });
    throw RideErrors.serviceUnavailable('Fare estimation is temporarily unavailable.');
  }

  const matching = estimates.find((estimate) => estimate.vehicleType === dto.vehicleType);
  if (!matching) {
    throw RideErrors.serviceUnavailable(
      'No fare estimate is available for the requested vehicle type.',
    );
  }
  return matching;
};

interface ResolvedQuote {
  estimate: FareBreakdown;
  promo: { promoCodeId: string; discountAmount: number; maxGlobalUses: number } | null;
}

/**
 * Resolves the quote the customer is accepting. When the client supplies `estimatedFare`, the
 * pre-Part-13 integrity rules are kept (it must match the cached estimate, its zone surcharges and
 * its promo). When it does not, the backend asks Part 16 for a fresh estimate.
 */
const resolveQuote = async (customerUserId: string, dto: CreateRideDto): Promise<ResolvedQuote> => {
  const estimate =
    dto.estimatedFare !== undefined
      ? await cachedEstimateFor(customerUserId, dto.vehicleType)
      : await computeEstimate(customerUserId, dto);

  if (
    dto.estimatedFare !== undefined &&
    Math.abs(dto.estimatedFare - estimate.grandTotal) >
      FARE_MATCH_TOLERANCE + FLOAT_COMPARISON_EPSILON
  ) {
    throw fareMismatch(
      'Estimated fare does not match the latest estimate. Please request a new fare estimate.',
    );
  }

  const routeZoneSurcharges = await PricingService.findZoneSurcharges(
    { lat: dto.pickupLat, lng: dto.pickupLng },
    { lat: dto.dropoffLat, lng: dto.dropoffLng },
  );
  if (PricingService.sumZoneSurcharges(routeZoneSurcharges) !== estimate.zoneSurchargeTotal) {
    throw fareMismatch(
      'Zone surcharges for this route differ from the latest estimate. Please request a new fare estimate.',
    );
  }

  const totalBeforeDiscount = round2(estimate.grandTotal + estimate.discountAmount);
  const validated = dto.promoCode
    ? await PromotionService.validatePromoCode(customerUserId, {
        code: dto.promoCode,
        estimatedFare: totalBeforeDiscount,
      })
    : null;

  if ((dto.promoCode ?? null) !== estimate.promoCode) {
    throw fareMismatch(
      'The promo code does not match the latest estimate. Send the same promoCode used for the estimate, or request a new estimate.',
    );
  }

  if (!validated) return { estimate, promo: null };

  const { maxGlobalUses } = await prisma.promoCode.findUniqueOrThrow({
    where: { id: validated.promoCodeId },
    select: { maxGlobalUses: true },
  });

  return {
    estimate,
    promo: {
      promoCodeId: validated.promoCodeId,
      discountAmount: validated.discountAmount,
      maxGlobalUses,
    },
  };
};

const replayExistingRide = async (
  customerProfileId: string,
  idempotencyKey: string,
  payloadHash: string,
): Promise<Ride> => {
  const record = await prisma.rideIdempotencyRecord.findUnique({
    where: { customerId_idempotencyKey: { customerId: customerProfileId, idempotencyKey } },
    select: { payloadHash: true, rideId: true, ride: true },
  });

  if (!record) throw RideErrors.conflict('The ride request could not be replayed. Try again.');
  if (record.payloadHash !== payloadHash) {
    throw RideErrors.duplicateRequest(
      'This idempotency key was already used with a different request payload.',
    );
  }
  return record.ride;
};

/**
 * Part 13 §4 — Ride creation.
 *
 * Concurrency: a Postgres transaction-scoped advisory lock serialises two requests that carry the
 * same (customer, key), and the `ride_idempotency_records(customerId, idempotencyKey)` unique index
 * is the final safeguard if the lock is bypassed. The partial unique index on active customer rides
 * prevents a second simultaneous live ride even without an idempotency key.
 */
export const createRide = async (
  customerUserId: string,
  dto: CreateRideDto,
  options: { idempotencyKey?: string; correlationId?: string } = {},
): Promise<CreateRideResult> => {
  const startedAt = Date.now();
  const { customerProfileId } = await resolveActiveCustomer(customerUserId);
  const idempotencyKey = options.idempotencyKey ?? dto.idempotencyKey;
  const payloadHash = payloadHashFor(customerProfileId, dto);

  // Part 13 §4.5: replay is decided before any quote is resolved. A duplicate must not depend on
  // the Redis fare-estimate cache still being present, and key reuse must be rejected even after it
  // expired. The transaction below repeats both checks as the race-condition safeguard.
  if (idempotencyKey) {
    const existing = await prisma.rideIdempotencyRecord.findUnique({
      where: {
        customerId_idempotencyKey: { customerId: customerProfileId, idempotencyKey },
      },
      select: { payloadHash: true, expiresAt: true, rideId: true },
    });

    if (existing && existing.expiresAt.getTime() > Date.now()) {
      if (existing.payloadHash !== payloadHash) {
        throw RideErrors.duplicateRequest(
          'This idempotency key was already used with a different request payload.',
        );
      }
      const ride = await prisma.ride.findFirst({
        where: { id: existing.rideId, isDeleted: false },
      });
      if (ride) {
        logRide('info', {
          operation: 'create:replay',
          rideId: ride.id,
          rideReference: ride.rideReference,
          correlationId: options.correlationId,
          actorId: customerUserId,
          actorRole: 'CUSTOMER',
        });
        return { ride, dispatchedDriverIds: [], scheduled: false, replayed: true };
      }
    }
  }

  assertDistinctLocations(dto);
  await assertServiceArea(dto);

  const { estimate, promo } = await resolveQuote(customerUserId, dto);
  await assertPaymentReady(customerUserId, dto, estimate.grandTotal);

  const intermediateStops = dto.stops ?? [];
  const coordinates = [
    { lat: dto.pickupLat, lng: dto.pickupLng },
    ...intermediateStops.map((stop) => ({ lat: stop.lat, lng: stop.lng })),
    { lat: dto.dropoffLat, lng: dto.dropoffLng },
  ];

  let routeData: Awaited<ReturnType<typeof getMultiStopRouteData>>;
  try {
    routeData = await getMultiStopRouteData(coordinates);
  } catch {
    throw RideErrors.serviceUnavailable('Route information is temporarily unavailable.');
  }
  const estimatedDistance = Math.round((routeData.distanceMeters / 1_000) * 100) / 100;
  const estimatedDuration = Math.ceil(routeData.durationSeconds / 60);

  const scheduledAt = dto.scheduledPickupAt ?? null;
  const isScheduled = scheduledAt !== null;

  const outcome = await prisma
    .$transaction(async (tx) => {
      // Serialise concurrent requests carrying the same key. Transaction-scoped: released on
      // commit/rollback, so it can never deadlock a later request.
      if (idempotencyKey) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${idempotencyLockKey(customerProfileId, idempotencyKey)}))`;
      }

      if (idempotencyKey) {
        const existing = await tx.rideIdempotencyRecord.findUnique({
          where: {
            customerId_idempotencyKey: { customerId: customerProfileId, idempotencyKey },
          },
          select: { payloadHash: true, expiresAt: true, ride: true },
        });

        if (existing && existing.expiresAt.getTime() > Date.now()) {
          if (existing.payloadHash !== payloadHash) {
            throw RideErrors.duplicateRequest(
              'This idempotency key was already used with a different request payload.',
            );
          }
          return { kind: 'replay' as const, ride: existing.ride };
        }
        if (existing) {
          await tx.rideIdempotencyRecord.delete({
            where: {
              customerId_idempotencyKey: { customerId: customerProfileId, idempotencyKey },
            },
          });
        }
      }

      const created = await tx.ride.create({
        data: {
          rideReference: generateRideReference(),
          customerId: customerProfileId,
          pickupAddress: dto.pickupAddress,
          pickupLatitude: dto.pickupLat,
          pickupLongitude: dto.pickupLng,
          pickupPlaceReference: dto.pickupPlaceReference,
          pickupMetadata: dto.pickupMetadata
            ? (JSON.parse(JSON.stringify(dto.pickupMetadata)) as Prisma.InputJsonValue)
            : undefined,
          dropoffAddress: dto.dropoffAddress,
          dropoffLatitude: dto.dropoffLat,
          dropoffLongitude: dto.dropoffLng,
          dropoffPlaceReference: dto.dropoffPlaceReference,
          dropoffMetadata: dto.dropoffMetadata
            ? (JSON.parse(JSON.stringify(dto.dropoffMetadata)) as Prisma.InputJsonValue)
            : undefined,
          vehicleType: dto.vehicleType,
          vehicleClass: dto.vehicleCategory ?? 'ECONOMY',
          rideType: dto.rideType ?? 'STANDARD',
          passengerCount: dto.passengerCount,
          customerInstructions: dto.customerInstructions,
          paymentMethod: dto.paymentMethod ?? (dto.paymentMethodReference ? 'CARD' : 'CASH'),
          paymentMethodReference: dto.paymentMethodReference,
          estimatedFare: estimate.grandTotal,
          estimatedDistance,
          estimatedDuration,
          currency: 'EUR',
          zoneSurcharges: estimate.zoneSurcharges.map(({ zoneId, zoneName, amount }) => ({
            zoneId,
            zoneName,
            amount,
          })),
          promoCodeId: promo?.promoCodeId ?? null,
          promoDiscount: promo?.discountAmount ?? 0,
          status: isScheduled ? 'SCHEDULED' : 'REQUESTED',
          scheduledAt,
          ...(intermediateStops.length > 0 && {
            stops: {
              create: intermediateStops.map((stop, index) => ({
                address: stop.address,
                lat: stop.lat,
                lng: stop.lng,
                sequence: index + 1,
                status: 'PENDING' as const,
              })),
            },
          }),
        },
      });

      if (promo) {
        await PromotionService.redeemPromoForRide(tx, {
          ...promo,
          userId: customerUserId,
          rideId: created.id,
        });
      }

      await recordRideCreated(
        tx,
        created,
        { id: customerUserId, role: 'CUSTOMER' },
        'CUSTOMER_APP',
        { passengerCount: dto.passengerCount, scheduled: isScheduled },
      );

      let ride = created;
      if (!isScheduled) {
        const started = await transitionRide({
          tx,
          ride: created,
          action: 'START_SEARCH',
          actor: { id: null, role: 'SYSTEM' },
          source: 'SYSTEM',
          reason: 'Ride created; driver search started',
          metadata: { vehicleType: dto.vehicleType, passengerCount: dto.passengerCount },
          correlationId: options.correlationId,
        });
        ride = started.ride;
      }

      await enqueueRideEvent(tx, {
        rideId: created.id,
        eventType: 'RIDE_REQUESTED',
        payload: {
          rideId: created.id,
          rideReference: created.rideReference,
          customerProfileId,
          vehicleType: dto.vehicleType,
          pickup: { lat: dto.pickupLat, lng: dto.pickupLng },
          dropoff: { lat: dto.dropoffLat, lng: dto.dropoffLng },
          scheduledAt: scheduledAt?.toISOString() ?? null,
        },
      });

      if (!isScheduled) {
        await enqueueRideEvent(tx, {
          rideId: created.id,
          eventType: 'RIDE_SEARCH_STARTED',
          payload: {
            rideId: created.id,
            rideReference: created.rideReference,
            vehicleType: dto.vehicleType,
            pickup: { lat: dto.pickupLat, lng: dto.pickupLng },
          },
        });
      }

      if (idempotencyKey) {
        await tx.rideIdempotencyRecord.create({
          data: {
            customerId: customerProfileId,
            idempotencyKey,
            payloadHash,
            rideId: created.id,
            responseSnapshot: {
              rideId: created.id,
              rideReference: created.rideReference,
              status: ride.status,
            },
            expiresAt: new Date(Date.now() + RIDE_IDEMPOTENCY_RETENTION_HOURS * 60 * 60 * 1_000),
          },
        });
      }

      return { kind: 'created' as const, ride };
    })
    .catch(async (err: unknown) => {
      if (isUniqueViolation(err) && idempotencyKey) {
        // A concurrent request with the same key won. Replay it when the payload matches.
        if (
          violationMentions(err, 'idempotencyKey') ||
          violationMentions(err, 'customerId_idempotencyKey')
        ) {
          const ride = await replayExistingRide(customerProfileId, idempotencyKey, payloadHash);
          return { kind: 'replay' as const, ride };
        }
      }
      if (isUniqueViolation(err) && violationMentions(err, 'rides_customerId_active_key')) {
        throw RideErrors.duplicateRequest('You already have an active ride.');
      }
      if (isUniqueViolation(err)) {
        // Ride reference collision (astronomically rare) or another constrained write.
        throw RideErrors.conflict('The ride could not be created. Please try again.');
      }
      throw err;
    });

  if (outcome.kind === 'replay') {
    return { ride: outcome.ride, dispatchedDriverIds: [], scheduled: false, replayed: true };
  }

  const ride = outcome.ride;

  if (scheduledAt) {
    await addScheduledRideJob(ride.id, scheduledAt);
    void NotificationService.dispatch(
      {
        userId: customerUserId,
        type: 'RIDE_UPDATE',
        title: 'Ride scheduled',
        message: `Your ride is scheduled for ${scheduledAt.toISOString()}.`,
        data: { rideId: ride.id, status: ride.status },
      },
      ['IN_APP', 'WEBSOCKET', 'PUSH'],
    ).catch(logNotificationFailure('ride-scheduled'));
    await flushRideEvents(ride.id);
    return { ride, dispatchedDriverIds: [], scheduled: true, replayed: false };
  }

  let dispatchedDriverIds: string[] = [];
  try {
    dispatchedDriverIds = await dispatchToEligibleDrivers({
      rideId: ride.id,
      pickupLat: dto.pickupLat,
      pickupLng: dto.pickupLng,
      pickupAddress: dto.pickupAddress,
      vehicleType: dto.vehicleType,
    });
  } catch (err) {
    // The ride is already committed and SEARCHING. A dispatch outage must not turn a successful
    // booking into a 500; the maintenance sweep will expire the ride if nobody can be found.
    RideMetrics.increment('dispatchIntegrationFailures');
    logRide('error', {
      operation: 'dispatch',
      rideId: ride.id,
      rideReference: ride.rideReference,
      correlationId: options.correlationId,
      code: 'DISPATCH_INTEGRATION_FAILED',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  void NotificationService.dispatch(
    {
      userId: customerUserId,
      type: 'RIDE_UPDATE',
      title: 'Ride requested',
      message: 'We are looking for an available driver near your pickup location.',
      data: { rideId: ride.id, status: ride.status },
    },
    ['IN_APP', 'WEBSOCKET', 'PUSH'],
  ).catch(logNotificationFailure('ride-requested'));

  await flushRideEvents(ride.id);

  logRide('info', {
    operation: 'create',
    rideId: ride.id,
    rideReference: ride.rideReference,
    correlationId: options.correlationId,
    actorId: customerUserId,
    actorRole: 'CUSTOMER',
    previousStatus: null,
    newStatus: ride.status,
    durationMs: Date.now() - startedAt,
    metadata: { dispatchedDrivers: dispatchedDriverIds.length },
  });

  return { ride, dispatchedDriverIds, scheduled: false, replayed: false };
};

/** Part 10/14 dispatch discovery. The Ride module coordinates; eligibility remains authoritative. */
export const dispatchToEligibleDrivers = async (ride: {
  rideId: string;
  pickupLat: number;
  pickupLng: number;
  pickupAddress: string;
  vehicleType: VehicleType;
}): Promise<string[]> => {
  const candidateUserIds = await findDispatchCandidateUserIds(
    ride.pickupLng,
    ride.pickupLat,
    NEARBY_DRIVER_RADIUS_KM,
  );

  const discovered = await EligibilityService.filterEligible(
    candidateUserIds,
    'DISPATCH_DISCOVERY',
    { vehicleType: ride.vehicleType },
  );

  const { eligibleUserIds } = await DispatchEligibilityService.gateCandidates(discovered, {
    vehicleType: ride.vehicleType,
    rideId: ride.rideId,
  });

  await DispatchEligibilityService.recordOffers(ride.rideId, eligibleUserIds);

  if (eligibleUserIds.length > 0) {
    void NotificationService.sendToUsers(eligibleUserIds, {
      type: 'RIDE_REQUEST',
      title: 'New ride request',
      message: `Pickup: ${ride.pickupAddress}`,
      data: {
        rideId: ride.rideId,
        vehicleType: ride.vehicleType,
        pickupAddress: ride.pickupAddress,
      },
    }).catch(logNotificationFailure('ride-request'));
  }

  return eligibleUserIds;
};
