import { createHash } from 'crypto';
import { Prisma, type Ride, type VehicleType } from '@prisma/client';
import prisma from '../../config/db';
import { loadRideConfig, type RideRuntimeConfig } from './ride.config';
import { redis } from '../../utils/redis';
import { roundMoney } from '../../utils/money';
import { getMultiStopRouteData } from '../../utils/map.service';
import { isPointInPolygon, parsePolygon } from '../../utils/geo.utils';
import { AppError, BadRequestError, ForbiddenError, NotFoundError } from '../../utils/errors';
import { addScheduledRideJob } from '../../queues/ride.queue';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { PromotionService } from '../promotion/promotion.service';
import { PricingService } from './pricing.service';
import { PricingQuoteService } from '../pricing/pricing.quote.service';
import { startDispatchForRide } from '../dispatch/dispatch.orchestrator.service';
import type { FareBreakdown } from './pricing.interface';
import type { CreateRideDto } from './ride.validation';
import {
  FARE_MATCH_TOLERANCE,
  FLOAT_COMPARISON_EPSILON,
  MIN_TRIP_DISTANCE_METERS,
} from './ride.constant';
import { generateRideReference } from './ride.reference';
import { RideErrors } from './ride.errors';
import { enqueueRideEvent, flushRideEvents } from './ride.events';
import { recordRideCreated, transitionRide } from './ride.lifecycle.service';
import { RideMetrics, logRide } from './ride.observability';
import { CustomerValidationService } from '../customer/customer.validation-service';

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
      customerProfile: { select: { id: true, accountStatus: true } },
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
  // Checked again, under a lock, in the transaction that creates the ride.
  await CustomerValidationService.assertAllowed({
    customerId: user.customerProfile.id,
    operation: 'REQUEST_RIDE',
  });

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

const assertServiceArea = async (
  dto: CreateRideDto,
  rideConfig: RideRuntimeConfig,
): Promise<void> => {
  if (
    dto.serviceArea &&
    rideConfig.supportedServiceAreas.length > 0 &&
    !rideConfig.supportedServiceAreas.some(
      (area) => area.toLowerCase() === dto.serviceArea!.toLowerCase(),
    )
  ) {
    throw RideErrors.serviceAreaUnavailable(
      `Service area "${dto.serviceArea}" is not available on this platform.`,
    );
  }

  if (!rideConfig.serviceAreaEnforced) return;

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
  rideConfig: RideRuntimeConfig,
): Promise<void> => {
  const method = dto.paymentMethod ?? (dto.paymentMethodReference ? 'CARD' : 'CASH');

  if (method === 'CARD' && !dto.paymentMethodReference) {
    throw RideErrors.paymentMethodRequired();
  }
  if (rideConfig.requirePaymentMethod && !dto.paymentMethod && !dto.paymentMethodReference) {
    throw RideErrors.paymentMethodRequired();
  }

  if (method === 'WALLET') {
    const wallet = await prisma.wallet.findUnique({
      where: { userId: customerUserId },
      select: { balance: true, reservedBalance: true, currency: true, status: true },
    });
    if (wallet && wallet.currency !== 'EUR') {
      throw RideErrors.paymentNotReady('Your wallet currency is not supported for this ride.');
    }
    if (wallet && wallet.status !== 'ACTIVE') {
      throw RideErrors.paymentNotReady('Your wallet cannot be used for this ride right now.');
    }
    const available = wallet ? wallet.balance.minus(wallet.reservedBalance) : new Prisma.Decimal(0);
    if (available.lessThan(roundMoney(estimatedFare))) {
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

const estimateInputFromDto = (dto: CreateRideDto) => ({
  pickupLat: dto.pickupLat,
  pickupLng: dto.pickupLng,
  pickupAddress: dto.pickupAddress,
  dropoffLat: dto.dropoffLat,
  dropoffLng: dto.dropoffLng,
  dropoffAddress: dto.dropoffAddress,
  vehicleType: dto.vehicleType,
  promoCode: dto.promoCode,
  stops: (dto.stops ?? []).map((stop) => ({
    address: stop.address,
    lat: stop.lat,
    lng: stop.lng,
  })),
});

const normalizePromoCode = (code: string | undefined): string | null =>
  code ? code.toUpperCase().trim() : null;

const computeEstimate = async (
  customerUserId: string,
  dto: CreateRideDto,
): Promise<{ estimate: FareBreakdown; quoteId: string }> => {
  try {
    const result = await PricingQuoteService.estimate(customerUserId, {
      pickupLat: dto.pickupLat,
      pickupLng: dto.pickupLng,
      pickupAddress: dto.pickupAddress,
      dropoffLat: dto.dropoffLat,
      dropoffLng: dto.dropoffLng,
      dropoffAddress: dto.dropoffAddress,
      vehicleType: dto.vehicleType,
      promoCode: dto.promoCode,
      stops: dto.stops?.map((stop) => ({
        address: stop.address,
        lat: stop.lat,
        lng: stop.lng,
      })),
    });
    const index = result.quotes.findIndex((quote) => quote.vehicleType === dto.vehicleType);
    if (index < 0) {
      throw RideErrors.serviceUnavailable(
        'No fare estimate is available for the requested vehicle type.',
      );
    }
    const quote = result.quotes[index];
    return {
      estimate: { ...result.breakdowns[index], quoteId: quote.id },
      quoteId: quote.id,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    logRide('error', {
      operation: 'estimate',
      actorId: customerUserId,
      code: 'RIDE_SERVICE_UNAVAILABLE',
    });
    throw RideErrors.serviceUnavailable('Fare estimation is temporarily unavailable.');
  }
};

interface ResolvedQuote {
  estimate: FareBreakdown;
  promo: { promoCodeId: string; discountAmount: number; maxGlobalUses: number } | null;
  quoteId: string;
}

/**
 * Resolves the quote the customer is accepting. Supports an explicit Part 16 `quoteId`, the legacy
 * cached `estimatedFare` flow and server-side recomputation. Every resolved quote is a persisted
 * FareQuote (ADR-010) and is consumed atomically in the Ride creation transaction.
 */
const resolveQuote = async (
  customerUserId: string,
  customerProfileId: string,
  dto: CreateRideDto,
): Promise<ResolvedQuote> => {
  const routeInput = estimateInputFromDto(dto);
  let estimate: FareBreakdown;
  let quoteId: string;

  if (dto.quoteId) {
    const quote = await PricingQuoteService.getConsumableQuote(customerProfileId, {
      quoteId: dto.quoteId,
      vehicleType: dto.vehicleType,
      route: routeInput,
    });
    estimate = quote.fareBreakdown as unknown as FareBreakdown;
    quoteId = quote.id;
    if (dto.estimatedFare !== undefined) {
      if (
        Math.abs(dto.estimatedFare - Number(quote.estimatedFare)) >
        FARE_MATCH_TOLERANCE + FLOAT_COMPARISON_EPSILON
      ) {
        throw fareMismatch(
          'Estimated fare does not match the latest estimate. Please request a new fare estimate.',
        );
      }
    }
    const requestedPromo = normalizePromoCode(dto.promoCode);
    if (requestedPromo !== null && requestedPromo !== (estimate.promoCode ?? null)) {
      throw fareMismatch(
        'The promo code does not match the latest estimate. Send the same promoCode used for the estimate, or request a new estimate.',
      );
    }
  } else if (dto.estimatedFare !== undefined) {
    const cached = await cachedEstimateFor(customerUserId, dto.vehicleType);
    estimate = cached;
    if (
      Math.abs(dto.estimatedFare - estimate.grandTotal) >
      FARE_MATCH_TOLERANCE + FLOAT_COMPARISON_EPSILON
    ) {
      throw fareMismatch(
        'Estimated fare does not match the latest estimate. Please request a new fare estimate.',
      );
    }
    if (cached.quoteId) {
      const quote = await PricingQuoteService.getConsumableQuote(customerProfileId, {
        quoteId: cached.quoteId,
        vehicleType: dto.vehicleType,
        route: routeInput,
      });
      quoteId = quote.id;
    } else {
      const quote = await PricingQuoteService.persistLegacyBreakdownQuote({
        customerId: customerProfileId,
        userId: customerUserId,
        input: routeInput,
        breakdown: estimate,
      });
      quoteId = quote.id;
    }
  } else {
    const computed = await computeEstimate(customerUserId, dto);
    estimate = computed.estimate;
    quoteId = computed.quoteId;
  }

  const routeZoneSurcharges = await PricingService.findZoneSurcharges(
    { lat: dto.pickupLat, lng: dto.pickupLng },
    { lat: dto.dropoffLat, lng: dto.dropoffLng },
  );
  if (
    PricingService.sumZoneSurcharges(routeZoneSurcharges) !== (estimate.zoneSurchargeTotal ?? 0)
  ) {
    throw fareMismatch(
      'Zone surcharges for this route differ from the latest estimate. Please request a new fare estimate.',
    );
  }

  const requestedPromo = normalizePromoCode(dto.promoCode);
  const effectivePromo = dto.quoteId
    ? (requestedPromo ?? estimate.promoCode ?? null)
    : requestedPromo;
  const preDiscountSubtotal =
    estimate.preDiscountSubtotal ?? round2(estimate.grandTotal + estimate.discountAmount);
  // Reuse the Coupon & Offer validation first so an ineligible/used code keeps its own error.
  const validated = effectivePromo
    ? await PromotionService.validatePromoCode(customerUserId, {
        code: effectivePromo,
        estimatedFare: preDiscountSubtotal,
      })
    : null;
  if (!dto.quoteId && requestedPromo !== (estimate.promoCode ?? null)) {
    throw fareMismatch(
      'The promo code does not match the latest estimate. Send the same promoCode used for the estimate, or request a new estimate.',
    );
  }

  if (!validated) return { estimate, promo: null, quoteId };

  const { maxGlobalUses } = await prisma.promoCode.findUniqueOrThrow({
    where: { id: validated.promoCodeId },
    select: { maxGlobalUses: true },
  });

  return {
    estimate,
    quoteId,
    promo: {
      promoCodeId: validated.promoCodeId,
      discountAmount:
        estimate.discountAmount > 0 ? estimate.discountAmount : validated.discountAmount,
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
  const rideConfig = await loadRideConfig();
  await assertServiceArea(dto, rideConfig);

  const { estimate, promo, quoteId } = await resolveQuote(customerUserId, customerProfileId, dto);
  await assertPaymentReady(customerUserId, dto, estimate.grandTotal, rideConfig);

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

      await CustomerValidationService.validateForBooking(tx, customerProfileId);

      await PricingQuoteService.consumeQuoteInTx(tx, {
        quoteId,
        customerId: customerProfileId,
        vehicleType: dto.vehicleType,
        route: estimateInputFromDto(dto),
      });

      const created = await tx.ride.create({
        data: {
          rideReference: generateRideReference(),
          customerId: customerProfileId,
          fareQuoteId: quoteId,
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
          currency: estimate.currency ?? 'EUR',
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
            expiresAt: new Date(
              Date.now() + rideConfig.idempotencyRetentionHours * 60 * 60 * 1_000,
            ),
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
    // Durable Part 14 dispatch start: the Ride is already committed in SEARCHING and the
    // RIDE_SEARCH_STARTED outbox row is committed with it. If this call crashes, the dispatch
    // recovery worker consumes the outbox event/scan and starts/resumes the search idempotently.
    const started = await startDispatchForRide(ride.id, {
      correlationId: options.correlationId ?? null,
    });
    dispatchedDriverIds = started.offeredDriverUserIds;
  } catch (err) {
    // The ride is already committed and SEARCHING. A dispatch outage must not turn a successful
    // booking into a 500; durable recovery will resume/expire the dispatch session.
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
