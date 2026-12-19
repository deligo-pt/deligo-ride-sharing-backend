import { Prisma, type FareQuote, type Ride, type RideFare } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AppError } from '../../utils/errors';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { getMultiStopRouteData, type Coordinate, type RouteData } from '../../utils/map.service';
import { roundQuantity, toMoneyNumber } from '../../utils/money';
import {
  LocationTripDataService,
  type VerifiedTripData,
} from '../location/location.trip-data.service';
import { isAdminRole } from '../../utils/roles';
import { assertOperatorCanViewRide, resolveRideOperator } from '../ride/ride.access';
import { calculateFare } from './pricing.calculator';
import { loadPricingConfig, type PricingRuntimeConfig } from './pricing.config';
import {
  findServiceAreaIdsForPoint,
  resolveApplicablePricingConfig,
  resolvePricingConfigById,
  toCalculatorConfig,
} from './pricing.config.resolver';
import { PricingErrors } from './pricing.errors';
import { CALCULATION_VERSION, PRICING_EVENT_NAMES } from './pricing.constants';
import { PricingMetrics, logPricing } from './pricing.observability';
import {
  configAdditionalChargeLines,
  tollChargeLine,
  zoneChargeLines,
} from './pricing.additional-charge.service';
import { parseZoneSurcharges, sumZoneSurcharges, vehicleClassOf } from './pricing.service';
import type { FareBreakdown, PromoDiscountTerms, ZoneSurcharge } from './pricing.interface';

export interface FinalFareHints {
  finalDistanceKm?: number;
  finalDurationMinutes?: number;
  actualDistanceKm?: number;
  actualDurationMinutes?: number;
  tolls?: number;
  waitingTimeMinutes?: number;
}

export interface FinalFareCalculationResult {
  rideFare: RideFare;
  breakdown: FareBreakdown;
  existing: boolean;
}

const jsonValue = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;

const resolveHintDistance = (hints: FinalFareHints): number | undefined =>
  hints.actualDistanceKm ?? hints.finalDistanceKm;

const resolveHintDuration = (hints: FinalFareHints): number | undefined =>
  hints.actualDurationMinutes ?? hints.finalDurationMinutes;

/**
 * Validates driver-submitted completion telemetry as non-authoritative hints (Part 16 §7.6, §8.4,
 * §29.4). The values are bounded, must be finite/positive and must stay within deviation limits from
 * the accepted estimate. Authoritative distance/duration resolution happens separately.
 */
export const validateCompletionHints = async (
  ride: Pick<Ride, 'estimatedDistance' | 'estimatedDuration'>,
  hints: FinalFareHints,
): Promise<void> => {
  const runtime = await loadPricingConfig();
  const submittedDistance = resolveHintDistance(hints);
  const submittedDuration = resolveHintDuration(hints);

  if (submittedDistance !== undefined) {
    if (!Number.isFinite(submittedDistance) || submittedDistance <= 0) {
      PricingMetrics.increment('invalidDistanceInputs');
      throw PricingErrors.distanceInvalid('The final distance must be a positive number.');
    }
    if (submittedDistance > runtime.maxBillableDistanceKm) {
      PricingMetrics.increment('invalidDistanceInputs');
      throw PricingErrors.distanceExcessive(
        `The final distance cannot exceed ${runtime.maxBillableDistanceKm} km for a single ride.`,
        { distanceKm: submittedDistance, maxDistanceKm: runtime.maxBillableDistanceKm },
      );
    }
    if (ride.estimatedDistance !== null && ride.estimatedDistance > 0) {
      const maxDistance = Math.max(
        ride.estimatedDistance * runtime.distanceDeviationFactor,
        ride.estimatedDistance + runtime.distanceDeviationGraceKm,
      );
      if (submittedDistance > maxDistance) {
        PricingMetrics.increment('invalidDistanceInputs');
        throw PricingErrors.distanceDeviation(
          'The final distance deviates unreasonably from the estimated route and was rejected.',
          {
            distanceKm: submittedDistance,
            estimatedDistanceKm: ride.estimatedDistance,
            maxDistanceKm: Math.round(maxDistance * 100) / 100,
          },
        );
      }
    }
  }

  if (submittedDuration !== undefined) {
    if (!Number.isFinite(submittedDuration) || submittedDuration <= 0) {
      PricingMetrics.increment('invalidDurationInputs');
      throw PricingErrors.durationInvalid('The final duration must be a positive number.');
    }
    if (submittedDuration > runtime.maxBillableDurationMinutes) {
      PricingMetrics.increment('invalidDurationInputs');
      throw PricingErrors.durationExcessive(
        `The final duration cannot exceed ${runtime.maxBillableDurationMinutes} minutes for a single ride.`,
        {
          durationMinutes: submittedDuration,
          maxDurationMinutes: runtime.maxBillableDurationMinutes,
        },
      );
    }
    if (ride.estimatedDuration !== null && ride.estimatedDuration > 0) {
      const maxDuration = Math.max(
        ride.estimatedDuration * runtime.durationDeviationFactor,
        ride.estimatedDuration + runtime.durationDeviationGraceMinutes,
      );
      if (submittedDuration > maxDuration) {
        PricingMetrics.increment('invalidDurationInputs');
        throw PricingErrors.durationDeviation(
          'The final duration deviates unreasonably from the estimated route and was rejected.',
          {
            durationMinutes: submittedDuration,
            estimatedDurationMinutes: ride.estimatedDuration,
            maxDurationMinutes: maxDuration,
          },
        );
      }
    }
  }

  if (hints.tolls !== undefined) {
    if (!Number.isFinite(hints.tolls) || hints.tolls < 0 || hints.tolls > runtime.maxTolls) {
      PricingMetrics.increment('invalidTollsInputs');
      throw PricingErrors.tollsInvalid(`Tolls must be between 0 and ${runtime.maxTolls}.`);
    }
  }
  if (hints.waitingTimeMinutes !== undefined) {
    if (
      !Number.isFinite(hints.waitingTimeMinutes) ||
      hints.waitingTimeMinutes < 0 ||
      hints.waitingTimeMinutes > runtime.maxWaitingMinutes
    ) {
      PricingMetrics.increment('invalidWaitingInputs');
      throw PricingErrors.waitingInvalid(
        `Waiting time must be between 0 and ${runtime.maxWaitingMinutes} minutes.`,
      );
    }
  }
};

interface ResolvedDistance {
  distanceKm: number;
  distanceSource: string;
  method: string;
  tripData: VerifiedTripData;
}

/**
 * How the explicitly approved routing fallback gets its route. The route is fetched BEFORE the
 * database transaction opens (see `prefetchFallbackRoute`) so a slow routing provider can never
 * hold row locks. Only callers that cannot prefetch (the approval executor) may opt in to calling
 * the provider inside their transaction.
 */
export interface FinalFareRouting {
  route?: RouteData | null;
  allowInTransaction?: boolean;
}

/**
 * Fetches the fallback route outside any transaction, and only when the fallback is going to be
 * needed (ROUTING strategy and tracking that cannot be verified). Never throws: a missing route
 * is reported when the fare is calculated.
 */
export const prefetchFallbackRoute = async (
  ride: Pick<
    Ride,
    'id' | 'pickupLatitude' | 'pickupLongitude' | 'dropoffLatitude' | 'dropoffLongitude'
  > & {
    completedAt?: Date | null;
  },
): Promise<RouteData | null> => {
  try {
    const runtime = await loadPricingConfig();
    if (runtime.distanceFallbackStrategy !== 'ROUTING') return null;
    const tripData = await LocationTripDataService.getVerifiedTripData(ride.id, prisma, {
      assumedCompletedAt: ride.completedAt ?? new Date(),
    });
    if (tripData.verified && tripData.distanceKm !== null && tripData.distanceKm > 0) return null;
    return await getMultiStopRouteData(await fallbackCoordinates(prisma, ride));
  } catch {
    return null;
  }
};

const fallbackCoordinates = async (
  db: Pick<TransactionClient, 'rideStop'>,
  ride: Pick<
    Ride,
    'id' | 'pickupLatitude' | 'pickupLongitude' | 'dropoffLatitude' | 'dropoffLongitude'
  >,
): Promise<Coordinate[]> => {
  const stops = await db.rideStop.findMany({
    where: { rideId: ride.id },
    orderBy: { sequence: 'asc' },
    select: { lat: true, lng: true },
  });
  return [
    { lat: ride.pickupLatitude, lng: ride.pickupLongitude },
    ...stops.map((stop) => ({ lat: stop.lat, lng: stop.lng })),
    { lat: ride.dropoffLatitude, lng: ride.dropoffLongitude },
  ];
};

const resolveAuthoritativeDistance = async (
  tx: TransactionClient,
  ride: Ride,
  runtime: PricingRuntimeConfig,
  routing: FinalFareRouting,
): Promise<ResolvedDistance> => {
  const tripData = await LocationTripDataService.getVerifiedTripData(ride.id, tx);

  if (
    tripData.verified &&
    tripData.distanceKm !== null &&
    Number.isFinite(tripData.distanceKm) &&
    tripData.distanceKm > 0
  ) {
    if (tripData.distanceKm > runtime.maxBillableDistanceKm) {
      throw PricingErrors.distanceExcessive(
        `The verified final distance exceeds ${runtime.maxBillableDistanceKm} km and requires review.`,
        { distanceKm: tripData.distanceKm, maxDistanceKm: runtime.maxBillableDistanceKm },
      );
    }
    return {
      distanceKm: tripData.distanceKm,
      distanceSource: 'VERIFIED_TRACKING',
      method: tripData.distanceCalculationMethod,
      tripData,
    };
  }

  if (runtime.distanceFallbackStrategy === 'MANUAL_REVIEW') {
    throw PricingErrors.reviewRequired(
      'The final distance could not be verified from tracking data and requires manual review.',
      { tripData: summarizeTripData(tripData) },
    );
  }

  // Explicitly approved fallback: recompute the route distance on the backend. Driver-submitted
  // values are never used as the authoritative distance.
  let routeData: RouteData;
  if (routing.route) {
    routeData = routing.route;
  } else if (routing.allowInTransaction) {
    try {
      routeData = await getMultiStopRouteData(await fallbackCoordinates(tx, ride));
    } catch {
      throw PricingErrors.distanceUnverified(
        'The final distance could not be verified and the routing fallback is unavailable.',
        { tripData: summarizeTripData(tripData) },
      );
    }
  } else {
    // No route was prefetched and network calls are not allowed inside this transaction. This is
    // only reachable when tracking data changed between the look-ahead and the calculation, so
    // asking the caller to retry is safe.
    throw PricingErrors.distanceUnverified(
      'The final distance could not be verified yet. Please retry the completion.',
      { tripData: summarizeTripData(tripData) },
    );
  }
  const distanceKm = roundQuantity(routeData.distanceMeters / 1_000, 2).toNumber();
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) {
    throw PricingErrors.distanceUnverified(
      'The final distance could not be verified from an approved source.',
      { tripData: summarizeTripData(tripData) },
    );
  }
  if (distanceKm > runtime.maxBillableDistanceKm) {
    throw PricingErrors.distanceExcessive(
      `The final distance exceeds ${runtime.maxBillableDistanceKm} km and requires review.`,
      { distanceKm, maxDistanceKm: runtime.maxBillableDistanceKm },
    );
  }
  return {
    distanceKm,
    distanceSource: 'ROUTING_FALLBACK',
    method: `ROUTING_FALLBACK:${routeData.source}`,
    tripData,
  };
};

const summarizeTripData = (tripData: VerifiedTripData) => ({
  verified: tripData.verified,
  trackingQuality: tripData.trackingQuality,
  completenessStatus: tripData.completenessStatus,
  distanceCalculationMethod: tripData.distanceCalculationMethod,
  locationHistoryReference: tripData.locationHistoryReference,
  dataCompleteness: tripData.dataCompleteness,
});

const resolveDurationMinutes = (
  ride: Ride,
  runtime: PricingRuntimeConfig,
): { durationMinutes: number; durationSource: string } => {
  if (!ride.startedAt || !ride.completedAt) {
    PricingMetrics.increment('invalidDurationInputs');
    throw PricingErrors.durationInvalid('The Ride has no valid start and completion timestamps.');
  }
  const diffMs = ride.completedAt.getTime() - ride.startedAt.getTime();
  if (diffMs <= 0) {
    PricingMetrics.increment('invalidDurationInputs');
    throw PricingErrors.durationInvalid(
      'The completion timestamp must be after the start timestamp.',
    );
  }
  const durationMinutes = Math.ceil(diffMs / 60_000);
  if (!Number.isFinite(durationMinutes) || durationMinutes < 0) {
    PricingMetrics.increment('invalidDurationInputs');
    throw PricingErrors.durationInvalid('The final duration is invalid.');
  }
  if (durationMinutes > runtime.maxBillableDurationMinutes) {
    PricingMetrics.increment('invalidDurationInputs');
    throw PricingErrors.durationExcessive(
      `The final duration exceeds ${runtime.maxBillableDurationMinutes} minutes and requires review.`,
      { durationMinutes, maxDurationMinutes: runtime.maxBillableDurationMinutes },
    );
  }
  if (ride.estimatedDuration !== null && ride.estimatedDuration > 0) {
    const maxDuration = Math.max(
      ride.estimatedDuration * runtime.durationDeviationFactor,
      ride.estimatedDuration + runtime.durationDeviationGraceMinutes,
    );
    if (durationMinutes > maxDuration) {
      PricingMetrics.increment('invalidDurationInputs');
      throw PricingErrors.durationDeviation(
        'The final duration deviates unreasonably from the estimated route and was rejected.',
        {
          durationMinutes,
          estimatedDurationMinutes: ride.estimatedDuration,
          maxDurationMinutes: maxDuration,
        },
      );
    }
  }
  return { durationMinutes, durationSource: 'RIDE_TIMESTAMPS' };
};

const resolvePromoTerms = async (
  tx: TransactionClient,
  ride: Ride,
  quote: FareQuote | null,
): Promise<{ terms: PromoDiscountTerms; promoCodeId: string } | null> => {
  const discountSnapshot = quote?.discountSnapshot;
  const snapshotLines = Array.isArray(discountSnapshot)
    ? (discountSnapshot as Array<Record<string, unknown>>)
    : [];
  const promoCodeIdFromQuote =
    typeof snapshotLines[0]?.promoCodeId === 'string' ? snapshotLines[0].promoCodeId : null;
  const promoCodeId = promoCodeIdFromQuote ?? ride.promoCodeId ?? null;
  if (!promoCodeId) return null;
  const promo = await tx.promoCode.findUnique({ where: { id: promoCodeId } });
  if (!promo) return null;
  return {
    promoCodeId,
    terms: {
      code: promo.code,
      discountType: promo.discountType,
      discountValue: promo.discountValue,
      maxDiscountCap: promo.maxDiscountCap,
      minRideValue: promo.minRideValue,
    },
  };
};

const resolveWaitingMinutes = (
  ride: Ride,
  hints: FinalFareHints,
  runtime: PricingRuntimeConfig,
): { waitingMinutes: number; derived: boolean } => {
  let derivedWaitingMinutes = 0;
  if (ride.arrivedAt && ride.startedAt && ride.startedAt >= ride.arrivedAt) {
    derivedWaitingMinutes = Math.ceil(
      (ride.startedAt.getTime() - ride.arrivedAt.getTime()) / 60_000,
    );
  }
  const hintWaiting = hints.waitingTimeMinutes ?? 0;
  const waitingMinutes = Math.min(
    runtime.maxWaitingMinutes,
    Math.max(derivedWaitingMinutes, Math.round(hintWaiting)),
  );
  return { waitingMinutes, derived: derivedWaitingMinutes >= waitingMinutes };
};

const recordWaitingCharge = async (
  tx: TransactionClient,
  params: {
    ride: Ride;
    rideFareId: string;
    waitingMinutes: number;
    breakdown: FareBreakdown;
    config: { id: string; freeWaitingMinutes: number; waitingChargePerMinute: Prisma.Decimal };
    derived: boolean;
  },
): Promise<void> => {
  if (params.waitingMinutes <= 0) return;
  const { ride, waitingMinutes, breakdown, config, derived } = params;
  const endBase = ride.startedAt ?? ride.completedAt ?? new Date();
  const startTimestamp =
    derived && ride.arrivedAt
      ? ride.arrivedAt
      : new Date(endBase.getTime() - waitingMinutes * 60_000);
  const endTimestamp = derived && ride.startedAt ? ride.startedAt : endBase;
  const safeStart =
    endTimestamp > startTimestamp ? startTimestamp : new Date(endTimestamp.getTime() - 60_000);
  const source = derived ? 'RIDE_ARRIVED_TO_STARTED' : 'COMPLETION_WAITING_EVIDENCE';
  await tx.fareWaitingCharge.createMany({
    data: [
      {
        rideId: ride.id,
        rideFareId: params.rideFareId,
        startTimestamp: safeStart,
        endTimestamp,
        billableDurationMinutes: breakdown.billableWaitingMinutes ?? 0,
        freeWaitingMinutes: config.freeWaitingMinutes,
        appliedRate: config.waitingChargePerMinute,
        calculatedAmount: breakdown.waitingCharge ?? 0,
        currency: breakdown.currency ?? 'EUR',
        source,
        verified: derived,
      },
    ],
    skipDuplicates: true,
  });
};

/**
 * Authoritative final fare workflow (Part 16 §14). Must be called inside the Ride completion
 * transaction or the recovery transaction. The existing RideFare is checked FIRST, so a repeated
 * request never recalculates with newer configuration or duplicates financial records.
 */
export const calculateFinalFareInTx = async (
  tx: TransactionClient,
  rideInput: Pick<Ride, 'id'>,
  hints: FinalFareHints = {},
  options: {
    actorType?: string;
    actorId?: string | null;
    correlationId?: string | null;
    routing?: FinalFareRouting;
  } = {},
): Promise<FinalFareCalculationResult> => {
  const startedAt = Date.now();
  const existing = await tx.rideFare.findUnique({
    where: { rideId: rideInput.id },
    include: { adjustments: true },
  });
  if (existing) {
    PricingMetrics.increment('finalFareReplays');
    PricingMetrics.increment('duplicateCalculationRequests');
    return {
      rideFare: existing,
      breakdown: existing.fareBreakdown as unknown as FareBreakdown,
      existing: true,
    };
  }

  const ride = await tx.ride.findUniqueOrThrow({ where: { id: rideInput.id } });
  if (ride.status !== 'COMPLETED' && ride.status !== 'EMERGENCY') {
    throw new AppError(
      'Final fare can only be calculated for a completed Ride.',
      409,
      'FARE_FINAL_RIDE_NOT_COMPLETED',
    );
  }
  const runtime = await loadPricingConfig();
  await validateCompletionHints(ride, hints);

  const quote = ride.fareQuoteId
    ? await tx.fareQuote.findUnique({ where: { id: ride.fareQuoteId } })
    : null;
  const configRecord = quote
    ? await resolvePricingConfigById(quote.pricingConfigId, tx)
    : await resolveApplicablePricingConfig({
        vehicleType: ride.vehicleType,
        pickup: { lat: ride.pickupLatitude, lng: ride.pickupLongitude },
        now: ride.completedAt ?? new Date(),
        db: tx,
      });
  if (quote && configRecord.version !== quote.pricingConfigVersion) {
    throw PricingErrors.configConflict();
  }
  const config = toCalculatorConfig(configRecord);
  const category = config.vehicleCategory ?? ride.vehicleType;

  const resolvedDistance = await resolveAuthoritativeDistance(
    tx,
    ride,
    runtime,
    options.routing ?? {},
  );
  const { durationMinutes, durationSource } = resolveDurationMinutes(ride, runtime);
  if (ride.startedAt && ride.completedAt) {
    const elapsedMs = ride.completedAt.getTime() - ride.startedAt.getTime();
    if (elapsedMs >= 60_000) {
      const elapsedHours = elapsedMs / 3_600_000;
      const averageSpeedKmh = resolvedDistance.distanceKm / elapsedHours;
      if (averageSpeedKmh > runtime.maxAverageSpeedKmh) {
        PricingMetrics.increment('invalidDistanceInputs');
        throw PricingErrors.distanceDeviation(
          'The final distance is implausible for the recorded Ride duration and was rejected.',
          {
            distanceKm: resolvedDistance.distanceKm,
            durationMinutes,
            averageSpeedKmh: Math.round(averageSpeedKmh * 100) / 100,
            maxAverageSpeedKmh: runtime.maxAverageSpeedKmh,
          },
        );
      }
    }
  }
  const { waitingMinutes, derived } = resolveWaitingMinutes(ride, hints, runtime);
  const tolls = hints.tolls ?? 0;
  const zoneSurcharges: ZoneSurcharge[] = parseZoneSurcharges(ride.zoneSurcharges);
  const zoneIds = zoneSurcharges.map((zone) => zone.zoneId);
  const serviceAreaIds = await findServiceAreaIdsForPoint(
    { lat: ride.pickupLatitude, lng: ride.pickupLongitude },
    tx,
  );
  const stopCount = await tx.rideStop.count({ where: { rideId: ride.id } });
  const additionalLines = [
    ...zoneChargeLines(zoneSurcharges, config.currency),
    ...tollChargeLine(tolls, config.currency),
    ...configAdditionalChargeLines(config, {
      vehicleType: category,
      serviceAreaIds,
      zoneIds,
      stops: stopCount,
      distanceKm: resolvedDistance.distanceKm,
      durationMinutes,
    }),
  ];
  const resolvedPromo = await resolvePromoTerms(tx, ride, quote);
  // An accepted quote's disclosed surge value is used; no undisclosed surge is applied later.
  const surgeMultiplier = quote ? Number(quote.surgeMultiplier) : 1;

  const breakdown = calculateFare({
    config,
    vehicleType: category,
    vehicleClass: vehicleClassOf(category),
    distanceKm: resolvedDistance.distanceKm,
    durationMinutes,
    waitingMinutes,
    additionalCharges: additionalLines,
    surgeMultiplier,
    promo: resolvedPromo?.terms ?? null,
    now: ride.completedAt ?? new Date(),
  });
  if (resolvedPromo) {
    breakdown.discounts = (breakdown.discounts ?? []).map((line) => ({
      ...line,
      discountId: null,
      promoCodeId: resolvedPromo.promoCodeId,
    }));
  }
  breakdown.zoneSurcharges = zoneSurcharges;
  breakdown.zoneSurchargeTotal = sumZoneSurcharges(zoneSurcharges);
  breakdown.distanceSource = resolvedDistance.distanceSource;
  breakdown.durationSource = durationSource;

  const calculatedAt = new Date();
  const pricingSnapshot = {
    calculationVersion: CALCULATION_VERSION,
    pricingConfigId: config.id,
    pricingConfigVersion: config.version,
    configuration: breakdown.pricingSnapshot,
    inputs: {
      distanceKm: resolvedDistance.distanceKm,
      durationMinutes,
      waitingMinutes,
      distanceSource: resolvedDistance.distanceSource,
      durationSource,
      distanceCalculationMethod: resolvedDistance.method,
      tripData: summarizeTripData(resolvedDistance.tripData),
      tolls,
    },
    applied: {
      minimumFareApplied: breakdown.minimumFareApplied ?? false,
      minimumFareAdjustment: breakdown.minimumFareAdjustment ?? 0,
      waitingCharge: breakdown.waitingCharge ?? 0,
      additionalCharges: breakdown.additionalCharges ?? [],
      surgeMultiplier: breakdown.surgeMultiplier,
      surgeAmount: breakdown.surgeAmount,
      discountAmount: breakdown.discountAmount,
      discounts: breakdown.discounts ?? [],
      taxSnapshot: breakdown.taxSnapshot ?? null,
    },
    calculationTimestamp: calculatedAt.toISOString(),
    finalPayableAmount: breakdown.grandTotal,
    currency: config.currency,
    fareBreakdown: breakdown,
  };

  const rideFare = await tx.rideFare.create({
    data: {
      rideId: ride.id,
      quoteId: quote?.id ?? null,
      customerId: ride.customerId,
      driverId: ride.driverProfileId,
      operatorId: ride.operatorId,
      pricingConfigId: config.id,
      pricingConfigVersion: config.version,
      distance: new Prisma.Decimal(resolvedDistance.distanceKm.toFixed(2)),
      duration: durationMinutes,
      waitingDuration: waitingMinutes,
      distanceSource: resolvedDistance.distanceSource,
      durationSource,
      fareBreakdown: jsonValue(breakdown),
      pricingSnapshot: jsonValue(pricingSnapshot),
      subtotal: new Prisma.Decimal(
        (breakdown.preDiscountSubtotal ?? breakdown.subtotal).toFixed(2),
      ),
      discountAmount: new Prisma.Decimal(breakdown.discountAmount.toFixed(2)),
      taxAmount: new Prisma.Decimal(breakdown.taxAmount.toFixed(2)),
      finalPayableAmount: new Prisma.Decimal(breakdown.grandTotal.toFixed(2)),
      currency: config.currency,
      calculationVersion: CALCULATION_VERSION,
      calculatedAt,
    },
    include: { adjustments: true },
  });

  await recordWaitingCharge(tx, {
    ride,
    rideFareId: rideFare.id,
    waitingMinutes,
    breakdown,
    config: {
      id: config.id,
      freeWaitingMinutes: config.freeWaitingMinutes,
      waitingChargePerMinute: new Prisma.Decimal(config.waitingChargePerMinute.toString()),
    },
    derived,
  });

  // Compatibility projection on Ride (Part 13 columns) — Part 16 never changes Ride status.
  await tx.ride.update({
    where: { id: ride.id },
    data: {
      finalFare: rideFare.finalPayableAmount,
      finalFareBreakdown: jsonValue(breakdown),
      promoDiscount: rideFare.discountAmount,
      distanceKm: resolvedDistance.distanceKm,
      durationMinutes,
    },
  });

  // Discount redemption is already recorded at booking; this is an idempotent amount projection.
  if (ride.promoCodeId) {
    await tx.promoUsage.updateMany({
      where: { rideId: ride.id },
      data: { discountApplied: breakdown.discountAmount },
    });
  }

  await enqueueOutboxEvent(tx, {
    eventName: PRICING_EVENT_NAMES.FINAL_CALCULATED,
    aggregateType: 'RIDE',
    aggregateId: ride.id,
    actorType: options.actorType,
    actorId: options.actorId ?? null,
    correlationId: options.correlationId ?? null,
    payload: {
      rideId: ride.id,
      rideFareId: rideFare.id,
      fareCalculationReference: rideFare.id,
      customerId: ride.customerId,
      driverId: ride.driverProfileId,
      operatorId: ride.operatorId,
      pricingConfigId: rideFare.pricingConfigId,
      pricingConfigVersion: rideFare.pricingConfigVersion,
      pricingSnapshotReference: rideFare.id,
      breakdownReference: rideFare.id,
      paymentIdempotencyReference: `fare.final:${ride.id}`,
      distanceKm: resolvedDistance.distanceKm,
      durationMinutes,
      waitingDurationMinutes: waitingMinutes,
      subtotal: breakdown.preDiscountSubtotal ?? breakdown.subtotal,
      discountAmount: breakdown.discountAmount,
      taxAmount: breakdown.taxAmount,
      finalPayableAmount: breakdown.grandTotal,
      currency: rideFare.currency,
      calculationVersion: CALCULATION_VERSION,
      calculatedAt: calculatedAt.toISOString(),
    },
  });

  await tx.fareCalculationIssue.updateMany({
    where: { rideId: ride.id, status: { in: ['PENDING', 'FAILED', 'NEEDS_REVIEW'] } },
    data: { status: 'RESOLVED', resolvedAt: new Date() },
  });

  PricingMetrics.increment('finalFaresCalculated');
  PricingMetrics.increment('finalFareTotal', breakdown.grandTotal);
  PricingMetrics.observeLatency(Date.now() - startedAt);
  return { rideFare, breakdown, existing: false };
};

const recordIssue = async (rideId: string, error: unknown): Promise<void> => {
  const code = error instanceof AppError ? error.code : 'FARE_CALCULATION_FAILED';
  const message = error instanceof Error ? error.message : 'Final fare calculation failed';
  const needsReview =
    error instanceof AppError &&
    [
      'FARE_CALCULATION_REVIEW_REQUIRED',
      'FARE_DISTANCE_UNVERIFIED',
      'FARE_DISTANCE_EXCESSIVE',
      'FARE_DISTANCE_DEVIATION',
      'FARE_DURATION_EXCESSIVE',
      'FARE_DURATION_DEVIATION',
      'FARE_DURATION_INVALID',
      'FARE_DISTANCE_INVALID',
    ].includes(error.code);
  const status = needsReview ? 'NEEDS_REVIEW' : 'FAILED';
  await prisma.fareCalculationIssue.upsert({
    where: { rideId },
    create: {
      rideId,
      status,
      errorCode: code,
      errorMessage: message.slice(0, 2000),
      attempts: 1,
      lastAttemptAt: new Date(),
    },
    update: {
      status,
      errorCode: code,
      errorMessage: message.slice(0, 2000),
      attempts: { increment: 1 },
      lastAttemptAt: new Date(),
      resolvedAt: null,
    },
  });
  PricingMetrics.increment('finalFareFailures');
  if (needsReview) PricingMetrics.increment('unverifiedTrackingInputs');
  logPricing('error', {
    operation: 'final:calculate',
    rideId,
    code,
    metadata: { needsReview },
  });
};

/** Records a failed final-fare attempt outside a rolled-back completion transaction. */
export const recordFinalFareFailure = async (rideId: string, error: unknown): Promise<void> => {
  await recordIssue(rideId, error);
};

/**
 * Idempotent recovery/event trigger (Part 16 §22, §24.3). Re-reads the Ride, returns an existing
 * RideFare when present, and records failures for review without creating duplicates.
 */
export const recoverFinalFareForRide = async (
  rideId: string,
): Promise<FinalFareCalculationResult | null> => {
  const ride = await prisma.ride.findUnique({ where: { id: rideId } });
  if (!ride) return null;
  if (ride.status !== 'COMPLETED' && ride.status !== 'EMERGENCY') return null;
  const existing = await prisma.rideFare.findUnique({
    where: { rideId },
    include: { adjustments: true },
  });
  if (existing) {
    PricingMetrics.increment('finalFareReplays');
    PricingMetrics.increment('duplicateCalculationRequests');
    return {
      rideFare: existing,
      breakdown: existing.fareBreakdown as unknown as FareBreakdown,
      existing: true,
    };
  }
  try {
    const route = await prefetchFallbackRoute(ride);
    return await prisma.$transaction(
      (tx) => calculateFinalFareInTx(tx, ride, {}, { actorType: 'SYSTEM', routing: { route } }),
      { timeout: 20_000 },
    );
  } catch (error) {
    await recordIssue(rideId, error);
    return null;
  }
};

export const handleRideCompletedEvent = async (rideId: string): Promise<void> => {
  await recoverFinalFareForRide(rideId);
};

const presentRideFare = (rideFare: RideFare & { adjustments?: Array<Record<string, unknown>> }) => {
  const adjustments: Array<Record<string, unknown>> = (rideFare.adjustments ?? []).map(
    (adjustment) => ({
      ...adjustment,
      originalAmount: toMoneyNumber(adjustment.originalAmount),
      adjustmentAmount: toMoneyNumber(adjustment.adjustmentAmount),
      adjustedAmount: toMoneyNumber(adjustment.adjustedAmount),
      createdAt:
        adjustment.createdAt instanceof Date
          ? adjustment.createdAt.toISOString()
          : adjustment.createdAt,
      updatedAt:
        adjustment.updatedAt instanceof Date
          ? adjustment.updatedAt.toISOString()
          : adjustment.updatedAt,
    }),
  );
  const approvedAdjustments = adjustments.filter(
    (adjustment) => adjustment.approvalStatus === 'APPROVED',
  );
  const adjustedPayableAmount =
    approvedAdjustments.length > 0
      ? toMoneyNumber(approvedAdjustments[approvedAdjustments.length - 1].adjustedAmount)
      : toMoneyNumber(rideFare.finalPayableAmount);
  return {
    id: rideFare.id,
    rideId: rideFare.rideId,
    quoteId: rideFare.quoteId,
    customerId: rideFare.customerId,
    driverId: rideFare.driverId,
    operatorId: rideFare.operatorId,
    pricingConfigId: rideFare.pricingConfigId,
    pricingConfigVersion: rideFare.pricingConfigVersion,
    distance: Number(rideFare.distance),
    duration: rideFare.duration,
    waitingDuration: rideFare.waitingDuration,
    distanceSource: rideFare.distanceSource,
    durationSource: rideFare.durationSource,
    fareBreakdown: rideFare.fareBreakdown,
    pricingSnapshot: rideFare.pricingSnapshot,
    subtotal: toMoneyNumber(rideFare.subtotal),
    discountAmount: toMoneyNumber(rideFare.discountAmount),
    taxAmount: toMoneyNumber(rideFare.taxAmount),
    finalPayableAmount: toMoneyNumber(rideFare.finalPayableAmount),
    adjustedPayableAmount,
    currency: rideFare.currency,
    calculationVersion: rideFare.calculationVersion,
    calculatedAt: rideFare.calculatedAt.toISOString(),
    createdAt: rideFare.createdAt.toISOString(),
    adjustments,
  };
};

export interface FareViewer {
  id: string;
  role: string;
  operatorId?: string;
}

const assertCanViewRideFare = async (viewer: FareViewer, rideId: string): Promise<void> => {
  if (isAdminRole(viewer.role)) return;
  const ride = await prisma.ride.findFirst({
    where: { id: rideId, isDeleted: false },
    select: {
      id: true,
      customerProfile: { select: { userId: true } },
      driverProfile: { select: { userId: true } },
    },
  });
  if (!ride) throw PricingErrors.finalNotFound();
  if (viewer.role === 'CUSTOMER' && ride.customerProfile.userId === viewer.id) return;
  if (viewer.role === 'DRIVER' && ride.driverProfile?.userId === viewer.id) return;
  if (viewer.role === 'TVDE_OPERATOR' || viewer.role === 'FLEET_MANAGER') {
    const operator = await resolveRideOperator({
      id: viewer.id,
      role: viewer.role,
      operatorId: viewer.operatorId,
    });
    await assertOperatorCanViewRide(operator.operatorId, rideId);
    return;
  }
  throw PricingErrors.quoteAccessDenied();
};

type PresentedRideFare = ReturnType<typeof presentRideFare>;

/** Drops internal configuration references from a stored breakdown before a non-admin sees it. */
const publicBreakdown = (breakdown: unknown): unknown => {
  if (!breakdown || typeof breakdown !== 'object') return breakdown;
  const { pricingSnapshot: _snapshot, ...rest } = breakdown as Record<string, unknown>;
  void _snapshot;
  const discounts = Array.isArray(rest.discounts)
    ? (rest.discounts as Array<Record<string, unknown>>).map((line) => {
        const { promoCodeId: _promo, discountId: _discount, ...visible } = line;
        void _promo;
        void _discount;
        return visible;
      })
    : rest.discounts;
  return { ...rest, discounts };
};

/**
 * Role-scoped fare projection (Part 16 §21). Admins see the full record. Everyone else gets only
 * what they need to understand the charge: no pricing snapshot or configuration ids, no admin
 * actor / approval / idempotency / evidence / payment references, and no cross-party ids (a
 * Customer never sees the Driver's id, a Driver never sees the Customer's id; operators see their
 * own Driver but not the Customer).
 */
const projectFareForViewer = (fare: PresentedRideFare, role: string) => {
  const adjustments = fare.adjustments
    .filter((adjustment) => adjustment.approvalStatus === 'APPROVED')
    .map((adjustment) => ({
      id: adjustment.id,
      adjustmentType: adjustment.adjustmentType,
      adjustmentAmount: adjustment.adjustmentAmount,
      adjustedAmount: adjustment.adjustedAmount,
      currency: adjustment.currency,
      createdAt: adjustment.createdAt,
    }));
  const common = {
    id: fare.id,
    rideId: fare.rideId,
    quoteId: fare.quoteId,
    distance: fare.distance,
    duration: fare.duration,
    waitingDuration: fare.waitingDuration,
    distanceSource: fare.distanceSource,
    durationSource: fare.durationSource,
    fareBreakdown: publicBreakdown(fare.fareBreakdown),
    subtotal: fare.subtotal,
    discountAmount: fare.discountAmount,
    taxAmount: fare.taxAmount,
    finalPayableAmount: fare.finalPayableAmount,
    adjustedPayableAmount: fare.adjustedPayableAmount,
    currency: fare.currency,
    calculationVersion: fare.calculationVersion,
    calculatedAt: fare.calculatedAt,
    createdAt: fare.createdAt,
    adjustments,
  };
  if (role === 'CUSTOMER') return common;
  if (role === 'DRIVER') return common;
  // TVDE_OPERATOR and FLEET_MANAGER: scoped to their own Drivers.
  return { ...common, driverId: fare.driverId, operatorId: fare.operatorId };
};

export const getRideFareForViewer = async (viewer: FareViewer, rideId: string) => {
  const ride = await prisma.ride.findFirst({
    where: { id: rideId, isDeleted: false },
    select: { id: true },
  });
  if (!ride) throw PricingErrors.finalNotFound();
  await assertCanViewRideFare(viewer, rideId);
  const rideFare = await prisma.rideFare.findUnique({
    where: { rideId },
    include: { adjustments: { orderBy: { createdAt: 'asc' } } },
  });
  if (!rideFare) throw PricingErrors.finalNotFound();
  const presented = presentRideFare(rideFare);
  if (isAdminRole(viewer.role)) return presented;
  return projectFareForViewer(presented, viewer.role);
};

export const PricingFinalFareService = {
  validateCompletionHints,
  prefetchFallbackRoute,
  recordFinalFareFailure,
  calculateFinalFareInTx,
  recoverFinalFareForRide,
  handleRideCompletedEvent,
  getRideFareForViewer,
  presentRideFare,
  resolvePromoTerms,
};
