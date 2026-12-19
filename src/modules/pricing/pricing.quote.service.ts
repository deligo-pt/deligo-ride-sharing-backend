import { Prisma, type FareQuote, type VehicleType } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { BadRequestError, NotFoundError } from '../../utils/errors';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { getMultiStopRouteData, type Coordinate } from '../../utils/map.service';
import { roundQuantity } from '../../utils/money';
import { CustomerService } from '../customer/customer.validation-service';
import { PromotionService } from '../promotion/promotion.service';
import { calculateFare } from './pricing.calculator';
import {
  assertKnownServiceType,
  findServiceAreaIdsForPoint,
  resolveApplicablePricingConfig,
  resolveEstimateConfigs,
  toCalculatorConfig,
} from './pricing.config.resolver';
import { loadPricingConfig } from './pricing.config';
import { PricingErrors } from './pricing.errors';
import { PRICING_EVENT_NAMES } from './pricing.constants';
import { CALCULATION_VERSION } from './pricing.constants';
import { PricingMetrics, logPricing } from './pricing.observability';
import { configAdditionalChargeLines, zoneChargeLines } from './pricing.additional-charge.service';
import { findZoneSurcharges, vehicleClassOf } from './pricing.service';
import type {
  AdditionalChargeLine,
  FareBreakdown,
  FareQuoteView,
  PromoDiscountTerms,
  ZoneSurcharge,
} from './pricing.interface';

export interface EstimateStopInput {
  address?: string;
  lat: number;
  lng: number;
}

export interface EstimateInput {
  pickupLat: number;
  pickupLng: number;
  pickupAddress?: string;
  dropoffLat: number;
  dropoffLng: number;
  dropoffAddress?: string;
  vehicleType?: VehicleType;
  serviceType?: string | null;
  /**
   * Optional client claim. It never selects a configuration: the service area is derived from the
   * pickup point, and a claim that the pickup is not inside is rejected.
   */
  serviceAreaId?: string | null;
  promoCode?: string;
  stops?: EstimateStopInput[];
}

const jsonValue = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

const assertLocation = (label: string, lat: number, lng: number): void => {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    throw PricingErrors.quoteInvalidLocation(`${label} coordinates are invalid.`);
  }
};

const assertDistinctLocations = (input: EstimateInput): void => {
  assertLocation('Pickup', input.pickupLat, input.pickupLng);
  assertLocation('Destination', input.dropoffLat, input.dropoffLng);
  if (input.pickupLat === input.dropoffLat && input.pickupLng === input.dropoffLng) {
    throw PricingErrors.quoteInvalidLocation('Pickup and destination cannot be the same location.');
  }
  for (const [index, stop] of (input.stops ?? []).entries()) {
    assertLocation(`Stop ${index + 1}`, stop.lat, stop.lng);
  }
};

const resolveCustomerForPricing = async (userId: string) => {
  const customer = await CustomerService.resolveByUserId(userId);
  if (!customer) throw new NotFoundError('Customer profile');
  return customer;
};

interface PreparedPromo {
  terms: PromoDiscountTerms;
  promoCodeId: string;
  discountAmount: number;
}

const resolveValidatedPromo = async (
  userId: string,
  promoCode: string | undefined,
  preDiscountSubtotal: number,
): Promise<PreparedPromo | null> => {
  if (!promoCode) return null;
  const code = promoCode.toUpperCase().trim();
  try {
    const validated = await PromotionService.validatePromoCode(userId, {
      code,
      estimatedFare: preDiscountSubtotal,
    });
    const promo = await prisma.promoCode.findUnique({ where: { id: validated.promoCodeId } });
    if (!promo) return null;
    return {
      terms: {
        code: promo.code,
        discountType: promo.discountType,
        discountValue: promo.discountValue,
        maxDiscountCap: promo.maxDiscountCap,
        minRideValue: promo.minRideValue,
      },
      promoCodeId: validated.promoCodeId,
      discountAmount: validated.discountAmount,
    };
  } catch (err) {
    if (err instanceof BadRequestError) return null;
    throw err;
  }
};

const buildQuoteForConfig = async (params: {
  customerUserId: string;
  customerId: string;
  input: EstimateInput;
  distanceKm: number;
  durationMinutes: number;
  distanceSource: string;
  durationSource: string;
  zoneSurcharges: ZoneSurcharge[];
  serviceAreaIds: string[];
  serviceType: string | null;
  config: Awaited<ReturnType<typeof toCalculatorConfig>>;
  runtime: Awaited<ReturnType<typeof loadPricingConfig>>;
}): Promise<Prisma.FareQuoteUncheckedCreateInput> => {
  const {
    customerUserId,
    customerId,
    input,
    distanceKm,
    durationMinutes,
    zoneSurcharges,
    serviceAreaIds,
    serviceType,
    config,
    runtime,
  } = params;
  const category = config.vehicleCategory ?? input.vehicleType ?? 'Hatchback';
  const zoneIds = zoneSurcharges.map((zone) => zone.zoneId);

  const additionalLines: AdditionalChargeLine[] = [
    ...zoneChargeLines(zoneSurcharges, config.currency),
    ...configAdditionalChargeLines(config, {
      vehicleType: category,
      serviceAreaIds,
      zoneIds,
      stops: input.stops?.length ?? 0,
      distanceKm,
      durationMinutes,
    }),
  ];

  const surgeAllowed = runtime.surgeEnabled && config.surgeEnabled;
  const surgeMultiplier = surgeAllowed
    ? Math.min(Math.max(config.surgeMultiplier.toNumber(), 1), runtime.surgeMaxMultiplier)
    : 1;

  const baseInput = {
    config,
    vehicleType: category,
    vehicleClass: vehicleClassOf(category),
    distanceKm,
    durationMinutes,
    additionalCharges: additionalLines,
    surgeMultiplier,
    promo: null,
  };
  const firstPass = calculateFare(baseInput);
  const preDiscountSubtotal = firstPass.preDiscountSubtotal ?? firstPass.grandTotal;
  const preparedPromo = await resolveValidatedPromo(
    customerUserId,
    input.promoCode,
    preDiscountSubtotal,
  );
  const breakdown = preparedPromo
    ? calculateFare({ ...baseInput, promo: preparedPromo.terms })
    : firstPass;

  if (preparedPromo) {
    breakdown.discounts = (breakdown.discounts ?? []).map((line) => ({
      ...line,
      promoCodeId: preparedPromo.promoCodeId,
      discountId: null,
    }));
  }
  breakdown.zoneSurcharges = zoneSurcharges;
  breakdown.zoneSurchargeTotal = zoneSurcharges.reduce((acc, zone) => acc + zone.amount, 0);
  breakdown.distanceSource = params.distanceSource;
  breakdown.durationSource = params.durationSource;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + runtime.quoteExpiryMinutes * 60_000);
  const discountSnapshot = breakdown.discounts?.length ? breakdown.discounts : null;

  const quoteData: Prisma.FareQuoteUncheckedCreateInput = {
    customerId,
    pricingConfigId: config.id,
    pricingConfigVersion: config.version,
    serviceType,
    vehicleType: category,
    vehicleClass: vehicleClassOf(category) as FareQuote['vehicleClass'],
    pickup: jsonValue({
      lat: input.pickupLat,
      lng: input.pickupLng,
      address: input.pickupAddress ?? null,
    }),
    destination: jsonValue({
      lat: input.dropoffLat,
      lng: input.dropoffLng,
      address: input.dropoffAddress ?? null,
    }),
    stopsSnapshot: input.stops?.length ? jsonValue(input.stops) : Prisma.DbNull,
    estimatedDistance: new Prisma.Decimal(distanceKm.toFixed(2)),
    estimatedDuration: durationMinutes,
    distanceSource: params.distanceSource,
    durationSource: params.durationSource,
    fareBreakdown: jsonValue(breakdown),
    pricingSnapshot: jsonValue({
      configuration: breakdown.pricingSnapshot,
      inputs: {
        distanceKm,
        durationMinutes,
        distanceSource: params.distanceSource,
        durationSource: params.durationSource,
        stops: input.stops ?? [],
        serviceType,
        serviceAreaIds,
      },
      calculationVersion: CALCULATION_VERSION,
      capturedAt: now.toISOString(),
    }),
    estimatedFare: new Prisma.Decimal(breakdown.grandTotal.toFixed(2)),
    currency: config.currency,
    surgeMultiplier: new Prisma.Decimal(breakdown.surgeMultiplier.toString()),
    discountSnapshot: discountSnapshot ? jsonValue(discountSnapshot) : Prisma.DbNull,
    taxSnapshot: breakdown.taxSnapshot ? jsonValue(breakdown.taxSnapshot) : Prisma.DbNull,
    status: 'ACTIVE',
    expiresAt,
  };
  return quoteData;
};

export interface EstimateResult {
  quotes: FareQuote[];
  breakdowns: FareBreakdown[];
}

/**
 * Part 16 §13 — estimated fare calculation and FareQuote persistence.
 * Same input + same pricing configuration = deterministic result; every quote stores its snapshot.
 */
const estimate = async (userId: string, input: EstimateInput): Promise<EstimateResult> => {
  const startedAt = Date.now();
  assertDistinctLocations(input);
  const customer = await resolveCustomerForPricing(userId);
  const runtime = await loadPricingConfig();
  // Part 16 §5.3 — pricing scope is decided by the server: the service area comes from the pickup
  // point and the service type must be a real one. Nothing the client sends can dodge a scoped
  // configuration.
  const serviceType = await assertKnownServiceType(input.serviceType);
  const serviceAreaIds = await findServiceAreaIdsForPoint({
    lat: input.pickupLat,
    lng: input.pickupLng,
  });
  const claimedArea = input.serviceAreaId?.trim();
  if (claimedArea && !serviceAreaIds.includes(claimedArea)) {
    throw PricingErrors.serviceAreaMismatch(claimedArea);
  }
  const stops = input.stops ?? [];
  const coordinates: Coordinate[] = [
    { lat: input.pickupLat, lng: input.pickupLng },
    ...stops.map((stop) => ({ lat: stop.lat, lng: stop.lng })),
    { lat: input.dropoffLat, lng: input.dropoffLng },
  ];

  let routeData: Awaited<ReturnType<typeof getMultiStopRouteData>>;
  try {
    routeData = await getMultiStopRouteData(coordinates);
  } catch {
    PricingMetrics.increment('estimateRouteFailures');
    throw PricingErrors.quoteRouteUnavailable();
  }
  const distanceKm = roundQuantity(routeData.distanceMeters / 1_000, 2).toNumber();
  const durationMinutes = Math.max(0, Math.ceil(routeData.durationSeconds / 60));
  if (!Number.isFinite(distanceKm) || distanceKm < 0) {
    throw PricingErrors.distanceInvalid('Estimated distance is invalid.');
  }
  if (!Number.isFinite(durationMinutes) || durationMinutes < 0) {
    throw PricingErrors.durationInvalid('Estimated duration is invalid.');
  }

  const zoneSurcharges = await findZoneSurcharges(
    { lat: input.pickupLat, lng: input.pickupLng },
    { lat: input.dropoffLat, lng: input.dropoffLng },
  );

  const pickup = { lat: input.pickupLat, lng: input.pickupLng };
  const configs = (
    await resolveEstimateConfigs({
      vehicleType: input.vehicleType,
      serviceType,
      pickup,
    })
  ).map(toCalculatorConfig);
  if (configs.length === 0) {
    throw PricingErrors.configNotApplicable({ vehicleType: input.vehicleType ?? null });
  }

  const prepared = await Promise.all(
    configs.map((config) =>
      buildQuoteForConfig({
        customerUserId: userId,
        customerId: customer.customerId,
        input,
        distanceKm,
        durationMinutes,
        distanceSource: routeData.source,
        durationSource: routeData.source,
        zoneSurcharges,
        serviceAreaIds,
        serviceType,
        config,
        runtime,
      }),
    ),
  );

  const created = await prisma.$transaction(async (tx) => {
    const rows: FareQuote[] = [];
    for (const quote of prepared) {
      const row = await tx.fareQuote.create({ data: quote });
      rows.push(row);
      await enqueueOutboxEvent(tx, {
        eventName: PRICING_EVENT_NAMES.QUOTE_CREATED,
        aggregateType: 'FARE_QUOTE',
        aggregateId: row.id,
        actorType: 'CUSTOMER',
        actorId: customer.userId,
        payload: {
          quoteId: row.id,
          customerId: row.customerId,
          pricingConfigId: row.pricingConfigId,
          pricingConfigVersion: row.pricingConfigVersion,
          vehicleType: row.vehicleType,
          serviceType: row.serviceType,
          estimatedDistanceKm: Number(row.estimatedDistance),
          estimatedDurationMinutes: row.estimatedDuration,
          estimatedFare: Number(row.estimatedFare),
          currency: row.currency,
          surgeMultiplier: Number(row.surgeMultiplier),
          expiresAt: row.expiresAt.toISOString(),
        },
      });
    }
    return rows;
  });

  PricingMetrics.increment('quotesCreated', created.length);
  PricingMetrics.observeLatency(Date.now() - startedAt);
  return {
    quotes: created,
    breakdowns: created.map((quote) => quote.fareBreakdown as unknown as FareBreakdown),
  };
};

const presentQuote = (quote: FareQuote): FareQuoteView & Record<string, unknown> => ({
  id: quote.id,
  customerId: quote.customerId,
  pricingConfigId: quote.pricingConfigId,
  pricingConfigVersion: quote.pricingConfigVersion,
  serviceType: quote.serviceType,
  vehicleType: quote.vehicleType,
  vehicleClass: quote.vehicleClass,
  pickup: quote.pickup,
  destination: quote.destination,
  stopsSnapshot: quote.stopsSnapshot,
  estimatedDistance: Number(quote.estimatedDistance),
  estimatedDuration: quote.estimatedDuration,
  distanceSource: quote.distanceSource,
  durationSource: quote.durationSource,
  fareBreakdown: quote.fareBreakdown,
  pricingSnapshot: quote.pricingSnapshot,
  estimatedFare: Number(quote.estimatedFare),
  currency: quote.currency,
  surgeMultiplier: Number(quote.surgeMultiplier),
  discountSnapshot: quote.discountSnapshot,
  taxSnapshot: quote.taxSnapshot,
  status: quote.status,
  expiresAt: quote.expiresAt.toISOString(),
  acceptedAt: quote.acceptedAt ? quote.acceptedAt.toISOString() : null,
  consumedAt: quote.consumedAt ? quote.consumedAt.toISOString() : null,
  createdAt: quote.createdAt.toISOString(),
  updatedAt: quote.updatedAt.toISOString(),
});

const getQuoteForCustomer = async (userId: string, quoteId: string) => {
  const customer = await resolveCustomerForPricing(userId);
  const quote = await prisma.fareQuote.findUnique({ where: { id: quoteId } });
  if (!quote || quote.customerId !== customer.customerId) {
    throw PricingErrors.quoteNotFound();
  }
  let current = quote;
  if (
    !current.consumedAt &&
    (current.status === 'ACTIVE' || current.status === 'ACCEPTED') &&
    current.expiresAt.getTime() <= Date.now()
  ) {
    await prisma.fareQuote.updateMany({
      where: { id: current.id, consumedAt: null, status: { in: ['ACTIVE', 'ACCEPTED'] } },
      data: { status: 'EXPIRED' },
    });
    current = { ...current, status: 'EXPIRED' };
  }
  return presentQuote(current);
};

const acceptQuoteForCustomer = async (userId: string, quoteId: string) => {
  const customer = await resolveCustomerForPricing(userId);
  const updated = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM "fare_quotes" WHERE "id" = ${quoteId} FOR UPDATE`;
    const quote = await tx.fareQuote.findUnique({ where: { id: quoteId } });
    if (!quote || quote.customerId !== customer.customerId) {
      throw PricingErrors.quoteNotFound();
    }
    if (quote.status === 'CANCELLED') throw PricingErrors.quoteNotActive(quote.status);
    if (quote.consumedAt) throw PricingErrors.quoteAlreadyConsumed();
    if (quote.status === 'EXPIRED' || quote.expiresAt.getTime() <= Date.now()) {
      if (quote.status === 'ACTIVE' || quote.status === 'ACCEPTED') {
        await tx.fareQuote.updateMany({
          where: { id: quote.id, consumedAt: null, status: { in: ['ACTIVE', 'ACCEPTED'] } },
          data: { status: 'EXPIRED' },
        });
      }
      throw PricingErrors.quoteExpired();
    }
    if (quote.status === 'ACCEPTED') return quote;
    if (quote.status !== 'ACTIVE') throw PricingErrors.quoteNotActive(quote.status);
    const accepted = await tx.fareQuote.updateMany({
      where: { id: quote.id, status: 'ACTIVE', consumedAt: null },
      data: { status: 'ACCEPTED', acceptedAt: new Date() },
    });
    if (accepted.count === 0) {
      const latest = await tx.fareQuote.findUniqueOrThrow({ where: { id: quote.id } });
      if (latest.status === 'ACCEPTED' && !latest.consumedAt) return latest;
      if (latest.consumedAt) throw PricingErrors.quoteAlreadyConsumed();
      throw PricingErrors.quoteNotActive(latest.status);
    }
    return tx.fareQuote.findUniqueOrThrow({ where: { id: quote.id } });
  });
  return presentQuote(updated);
};

const COORDINATE_TOLERANCE = 1e-4;

const sameCoordinate = (
  stored: { lat?: unknown; lng?: unknown } | null | undefined,
  lat: number,
  lng: number,
): boolean =>
  !!stored &&
  typeof stored.lat === 'number' &&
  typeof stored.lng === 'number' &&
  Math.abs(stored.lat - lat) <= COORDINATE_TOLERANCE &&
  Math.abs(stored.lng - lng) <= COORDINATE_TOLERANCE;

/**
 * A quote only prices the route it was made for: same pickup, destination AND the same ordered
 * intermediate stops. A quote without stops can never be reused for a multi-stop Ride.
 */
const routeMatches = (quote: FareQuote, input: EstimateInput): boolean => {
  const pickup = quote.pickup as { lat?: number; lng?: number };
  const destination = quote.destination as { lat?: number; lng?: number };
  if (
    !sameCoordinate(pickup, input.pickupLat, input.pickupLng) ||
    !sameCoordinate(destination, input.dropoffLat, input.dropoffLng)
  ) {
    return false;
  }
  const quotedStops = Array.isArray(quote.stopsSnapshot)
    ? (quote.stopsSnapshot as Array<{ lat?: unknown; lng?: unknown }>)
    : [];
  const requestedStops = input.stops ?? [];
  if (quotedStops.length !== requestedStops.length) return false;
  return requestedStops.every((stop, index) =>
    sameCoordinate(quotedStops[index], stop.lat, stop.lng),
  );
};

const getConsumableQuote = async (
  customerId: string,
  params: { quoteId: string; vehicleType?: string; route: EstimateInput },
): Promise<FareQuote> => {
  const quote = await prisma.fareQuote.findUnique({ where: { id: params.quoteId } });
  if (!quote || quote.customerId !== customerId) throw PricingErrors.quoteNotFound();
  if (quote.consumedAt) throw PricingErrors.quoteAlreadyConsumed();
  if (quote.status === 'CANCELLED') throw PricingErrors.quoteNotActive(quote.status);
  if (quote.status === 'EXPIRED' || quote.expiresAt.getTime() <= Date.now()) {
    if (quote.status === 'ACTIVE') {
      await prisma.fareQuote.updateMany({
        where: { id: quote.id, status: 'ACTIVE' },
        data: { status: 'EXPIRED' },
      });
    }
    throw PricingErrors.quoteExpired();
  }
  if (quote.status !== 'ACTIVE' && quote.status !== 'ACCEPTED') {
    throw PricingErrors.quoteNotActive(quote.status);
  }
  if (params.vehicleType && quote.vehicleType && quote.vehicleType !== params.vehicleType) {
    throw PricingErrors.quoteRouteMismatch(
      'The fare quote does not match the requested vehicle type.',
    );
  }
  if (!routeMatches(quote, params.route)) {
    throw PricingErrors.quoteRouteMismatch('The fare quote does not match the requested route.');
  }
  return quote;
};

/**
 * Creates a persisted FareQuote from a legacy cached breakdown so every Ride still has an
 * identifiable quote (ADR-010) without recalculating the amount the client accepted.
 */
const persistLegacyBreakdownQuote = async (params: {
  customerId: string;
  userId: string;
  input: EstimateInput;
  breakdown: FareBreakdown;
}): Promise<FareQuote> => {
  const configRecord = await resolveApplicablePricingConfig({
    vehicleType: params.input.vehicleType ?? params.breakdown.vehicleType,
    serviceType: await assertKnownServiceType(params.input.serviceType),
    pickup: { lat: params.input.pickupLat, lng: params.input.pickupLng },
  });
  const config = toCalculatorConfig(configRecord);
  const snapshot = params.breakdown.pricingSnapshot;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 5 * 60_000);
  const quote = await prisma.$transaction(async (tx) => {
    const row = await tx.fareQuote.create({
      data: {
        customerId: params.customerId,
        pricingConfigId: config.id,
        pricingConfigVersion: config.version,
        serviceType: params.input.serviceType?.trim() || null,
        vehicleType: (params.breakdown.vehicleType as VehicleType) ?? null,
        vehicleClass: (params.breakdown.vehicleClass as FareQuote['vehicleClass']) ?? null,
        pickup: jsonValue({
          lat: params.input.pickupLat,
          lng: params.input.pickupLng,
          address: params.input.pickupAddress ?? null,
        }),
        destination: jsonValue({
          lat: params.input.dropoffLat,
          lng: params.input.dropoffLng,
          address: params.input.dropoffAddress ?? null,
        }),
        stopsSnapshot: params.input.stops?.length ? jsonValue(params.input.stops) : Prisma.DbNull,
        estimatedDistance: new Prisma.Decimal(
          (params.breakdown.distanceKm ?? params.breakdown.distanceKm ?? 0).toFixed(2),
        ),
        estimatedDuration: Math.max(0, Math.round(params.breakdown.estimatedDurationMinutes ?? 0)),
        distanceSource: params.breakdown.distanceSource ?? 'LEGACY_CACHE',
        durationSource: params.breakdown.durationSource ?? 'LEGACY_CACHE',
        fareBreakdown: jsonValue(params.breakdown),
        pricingSnapshot: jsonValue({
          configuration: snapshot ?? null,
          inputs: {
            distanceKm: params.breakdown.distanceKm,
            durationMinutes: params.breakdown.estimatedDurationMinutes,
            distanceSource: params.breakdown.distanceSource ?? 'LEGACY_CACHE',
            durationSource: params.breakdown.durationSource ?? 'LEGACY_CACHE',
          },
          calculationVersion: params.breakdown.calculationVersion ?? CALCULATION_VERSION,
          capturedAt: now.toISOString(),
        }),
        estimatedFare: new Prisma.Decimal((params.breakdown.grandTotal ?? 0).toFixed(2)),
        currency: params.breakdown.currency ?? config.currency,
        surgeMultiplier: new Prisma.Decimal((params.breakdown.surgeMultiplier ?? 1).toString()),
        discountSnapshot: params.breakdown.discounts?.length
          ? jsonValue(params.breakdown.discounts)
          : Prisma.DbNull,
        taxSnapshot: params.breakdown.taxSnapshot
          ? jsonValue(params.breakdown.taxSnapshot)
          : Prisma.DbNull,
        status: 'ACTIVE',
        expiresAt,
      },
    });
    await enqueueOutboxEvent(tx, {
      eventName: PRICING_EVENT_NAMES.QUOTE_CREATED,
      aggregateType: 'FARE_QUOTE',
      aggregateId: row.id,
      actorType: 'CUSTOMER',
      actorId: params.userId,
      payload: {
        quoteId: row.id,
        customerId: row.customerId,
        pricingConfigId: row.pricingConfigId,
        pricingConfigVersion: row.pricingConfigVersion,
        vehicleType: row.vehicleType,
        serviceType: row.serviceType,
        estimatedDistanceKm: Number(row.estimatedDistance),
        estimatedDurationMinutes: row.estimatedDuration,
        estimatedFare: Number(row.estimatedFare),
        currency: row.currency,
        surgeMultiplier: Number(row.surgeMultiplier),
        expiresAt: row.expiresAt.toISOString(),
      },
    });
    return row;
  });
  return quote;
};

/**
 * Consumes a quote inside the Ride creation transaction (Part 16 §13.7).
 * Owner, status, expiration and single-consumption are validated under a row lock.
 */
const consumeQuoteInTx = async (
  tx: TransactionClient,
  params: {
    quoteId: string;
    customerId: string;
    vehicleType?: string;
    route: EstimateInput;
  },
): Promise<FareQuote> => {
  await tx.$executeRaw`SELECT 1 FROM "fare_quotes" WHERE "id" = ${params.quoteId} FOR UPDATE`;
  const quote = await tx.fareQuote.findUnique({ where: { id: params.quoteId } });
  if (!quote || quote.customerId !== params.customerId) throw PricingErrors.quoteNotFound();
  if (quote.consumedAt || quote.status === 'ACCEPTED') {
    if (quote.consumedAt) throw PricingErrors.quoteAlreadyConsumed();
  }
  if (quote.status === 'CANCELLED') throw PricingErrors.quoteNotActive(quote.status);
  if (quote.status === 'EXPIRED' || quote.expiresAt.getTime() <= Date.now()) {
    if (quote.status === 'ACTIVE' || quote.status === 'ACCEPTED') {
      await tx.fareQuote.updateMany({
        where: { id: quote.id, consumedAt: null },
        data: { status: 'EXPIRED' },
      });
    }
    throw PricingErrors.quoteExpired();
  }
  if (quote.status !== 'ACTIVE' && quote.status !== 'ACCEPTED') {
    throw PricingErrors.quoteNotActive(quote.status);
  }
  if (params.vehicleType && quote.vehicleType && quote.vehicleType !== params.vehicleType) {
    throw PricingErrors.quoteRouteMismatch(
      'The fare quote does not match the requested vehicle type.',
    );
  }
  if (!routeMatches(quote, params.route)) {
    throw PricingErrors.quoteRouteMismatch('The fare quote does not match the requested route.');
  }
  const updated = await tx.fareQuote.updateMany({
    where: {
      id: quote.id,
      consumedAt: null,
      status: { in: ['ACTIVE', 'ACCEPTED'] },
    },
    data: {
      status: 'ACCEPTED',
      acceptedAt: quote.acceptedAt ?? new Date(),
      consumedAt: new Date(),
    },
  });
  if (updated.count === 0) throw PricingErrors.quoteAlreadyConsumed();
  const latest = await tx.fareQuote.findUniqueOrThrow({ where: { id: quote.id } });
  return latest;
};

const expireActiveQuotes = async (now = new Date()): Promise<number> => {
  const result = await prisma.fareQuote.updateMany({
    where: {
      status: { in: ['ACTIVE', 'ACCEPTED'] },
      consumedAt: null,
      expiresAt: { lte: now },
    },
    data: { status: 'EXPIRED' },
  });
  if (result.count > 0) {
    PricingMetrics.increment('quotesExpired', result.count);
    logPricing('info', {
      operation: 'quote:expire',
      metadata: { expired: result.count },
    });
  }
  return result.count;
};

const cancelQuoteForCustomer = async (userId: string, quoteId: string) => {
  const customer = await resolveCustomerForPricing(userId);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM "fare_quotes" WHERE "id" = ${quoteId} FOR UPDATE`;
    const quote = await tx.fareQuote.findUnique({ where: { id: quoteId } });
    if (!quote || quote.customerId !== customer.customerId) {
      throw PricingErrors.quoteNotFound();
    }
    if (quote.consumedAt) throw PricingErrors.quoteAlreadyConsumed();
    if (quote.status !== 'ACTIVE' && quote.status !== 'ACCEPTED') {
      throw PricingErrors.quoteNotActive(quote.status);
    }
    const updated = await tx.fareQuote.update({
      where: { id: quote.id },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
    });
    return presentQuote(updated);
  });
};

export const PricingQuoteService = {
  estimate,
  presentQuote,
  getQuoteForCustomer,
  acceptQuoteForCustomer,
  consumeQuoteInTx,
  getConsumableQuote,
  persistLegacyBreakdownQuote,
  expireActiveQuotes,
  cancelQuoteForCustomer,
  resolveCustomerForPricing,
};
