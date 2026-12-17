import { Prisma, VehicleType } from '@prisma/client';
import prisma from '../../config/db';
import { getMultiStopRouteData, type Coordinate } from '../../utils/map.service';
import { isPointInPolygon, parsePolygon, haversineKm } from '../../utils/geo.utils';
import { NotFoundError } from '../../utils/errors';
import { PromotionService } from '../promotion/promotion.service';
import { getPromoUnavailableReason } from '../promotion/promotion.util';
import type { UpdatePricingRuleInput } from './pricing.validation';
import { calculateFare } from './pricing.calculator';
import {
  listActiveConfigs,
  resolveApplicablePricingConfig,
  toCalculatorConfig,
} from './pricing.config.resolver';
import {
  configAdditionalChargeLines,
  tollChargeLine,
  zoneChargeLines,
} from './pricing.additional-charge.service';
import type {
  AdditionalChargeLine,
  FareBreakdown,
  PromoDiscountTerms,
  ZoneSurcharge,
} from './pricing.interface';

export type { FareBreakdown, PromoDiscountTerms, ZoneSurcharge };
export {
  zoneChargeLines,
  tollChargeLine,
  configAdditionalChargeLines,
} from './pricing.additional-charge.service';

/** The promo an estimate may quote: available to everyone and not yet used by this customer. */
export const resolveEstimatePromo = async (
  code: string | undefined,
  customerUserId: string | undefined,
): Promise<PromoDiscountTerms | null> => {
  if (!code) return null;

  const promo = await prisma.promoCode.findUnique({
    where: { code: code.toUpperCase().trim() },
  });

  if (!promo || getPromoUnavailableReason(promo)) return null;

  if (customerUserId && (await PromotionService.hasUserRedeemed(customerUserId, promo.id))) {
    return null;
  }

  return promo;
};

/** Reads the surcharge list stored on a ride, ignoring anything that is not one. */
export const parseZoneSurcharges = (stored: unknown): ZoneSurcharge[] => {
  if (!Array.isArray(stored)) return [];
  return stored.filter(
    (item): item is ZoneSurcharge =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as ZoneSurcharge).amount === 'number',
  );
};

export const sumZoneSurcharges = (surcharges: ZoneSurcharge[]): number => {
  const total = surcharges.reduce(
    (acc, zone) => acc.plus(String(zone.amount)),
    new Prisma.Decimal(0),
  );
  return total.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();
};

/** Active surcharge zones containing the pickup or the dropoff point, each counted once. */
export const findZoneSurcharges = async (
  pickup: Coordinate,
  dropoff: Coordinate,
): Promise<ZoneSurcharge[]> => {
  const activeZones = await prisma.zone.findMany({
    where: { isActive: true, type: 'SURCHARGE' },
    orderBy: { name: 'asc' },
  });

  return activeZones
    .filter((zone) => {
      const polygon = parsePolygon(zone.polygon);
      return (
        polygon.length >= 3 &&
        (isPointInPolygon(pickup.lat, pickup.lng, polygon) ||
          isPointInPolygon(dropoff.lat, dropoff.lng, polygon))
      );
    })
    .map((zone) => ({ zoneId: zone.id, zoneName: zone.name, amount: zone.surchargeAmount }));
};

const buildRouteCoordinates = (
  pickupLat: number,
  pickupLng: number,
  dropoffLat: number,
  dropoffLng: number,
  stops: Coordinate[],
): Coordinate[] => [
  { lat: pickupLat, lng: pickupLng },
  ...stops,
  { lat: dropoffLat, lng: dropoffLng },
];

/**
 * Legacy-compatible estimate calculation (Part 16 §13.2). New code uses the persisted FareQuote
 * workflow; this method keeps the existing `PricingService.calculateEstimate` contract working
 * through the single authoritative calculator.
 */
const calculateEstimate = async (
  pickupLat: number,
  pickupLng: number,
  dropoffLat: number,
  dropoffLng: number,
  vehicleType?: VehicleType,
  promoCode?: string,
  surgeMultiplier: number = 1.0,
  stops: Coordinate[] = [],
  customerUserId?: string,
): Promise<FareBreakdown[]> => {
  const coordinates = buildRouteCoordinates(pickupLat, pickupLng, dropoffLat, dropoffLng, stops);
  const routeData = await getMultiStopRouteData(coordinates);
  const distanceKm = routeData.distanceMeters / 1_000;
  const durationMinutes = routeData.durationSeconds / 60;

  const pickup = { lat: pickupLat, lng: pickupLng };
  const dropoff = { lat: dropoffLat, lng: dropoffLng };
  const matchedZones = await findZoneSurcharges(pickup, dropoff);
  const promo = await resolveEstimatePromo(promoCode, customerUserId);
  const zoneIds = matchedZones.map((zone) => zone.zoneId);

  let configs: Awaited<ReturnType<typeof toCalculatorConfig>>[];
  if (vehicleType) {
    const resolved = await resolveApplicablePricingConfig({ vehicleType });
    configs = [toCalculatorConfig(resolved)];
  } else {
    const active = await listActiveConfigs();
    const byCategory = new Map<string, (typeof active)[number]>();
    for (const config of active) {
      if (config.vehicleCategory && !byCategory.has(config.vehicleCategory)) {
        byCategory.set(config.vehicleCategory, config);
      }
    }
    configs = [...byCategory.values()].map(toCalculatorConfig);
  }

  const roundedDuration = Math.ceil(durationMinutes);
  return configs.map((config) => {
    const category = config.vehicleCategory ?? vehicleType ?? 'Hatchback';
    const zoneLines = zoneChargeLines(matchedZones, config.currency);
    const extraLines = configAdditionalChargeLines(config, {
      vehicleType: category,
      zoneIds,
      stops: stops.length,
    });
    const breakdown = calculateFare({
      config,
      vehicleType: category,
      vehicleClass: vehicleClassOf(category),
      distanceKm,
      durationMinutes: roundedDuration,
      additionalCharges: [...zoneLines, ...extraLines],
      surgeMultiplier,
      promo,
    });
    breakdown.zoneSurcharges = matchedZones;
    breakdown.zoneSurchargeTotal = sumZoneSurcharges(matchedZones);
    breakdown.distanceSource = routeData.source;
    breakdown.durationSource = routeData.source;
    return breakdown;
  });
};

const VEHICLE_CLASS_MAP: Record<string, string> = {
  Hatchback: 'ECONOMY',
  Micro: 'ECONOMY',
  Motorcycle: 'ECONOMY',
  Sedan: 'COMFORT',
  PickupTruck: 'COMFORT',
  SUV: 'PREMIUM',
};

export const vehicleClassOf = (vehicleType: string): string =>
  VEHICLE_CLASS_MAP[vehicleType] ?? 'ECONOMY';

/**
 * Legacy-compatible final calculation. Part 16's persisted final fare service uses the same
 * calculator; this method remains for existing callers and tests.
 */
const calculateFinalFare = async (
  vehicleType: VehicleType,
  actualDistanceKm: number,
  actualDurationMinutes: number,
  options: {
    tolls?: number;
    waitingTimeMinutes?: number;
    surgeMultiplier?: number;
    redeemedPromo?: PromoDiscountTerms | null;
    zoneSurcharges?: ZoneSurcharge[];
  } = {},
): Promise<FareBreakdown> => {
  const {
    tolls = 0,
    waitingTimeMinutes = 0,
    surgeMultiplier = 1.0,
    redeemedPromo = null,
    zoneSurcharges = [],
  } = options;
  const resolved = await resolveApplicablePricingConfig({ vehicleType });
  const config = toCalculatorConfig(resolved);
  const zoneIds = zoneSurcharges.map((zone) => zone.zoneId);
  const lines: AdditionalChargeLine[] = [
    ...zoneChargeLines(zoneSurcharges, config.currency),
    ...tollChargeLine(tolls, config.currency),
    ...configAdditionalChargeLines(config, { vehicleType, zoneIds }),
  ];
  const breakdown = calculateFare({
    config,
    vehicleType,
    vehicleClass: vehicleClassOf(vehicleType),
    distanceKm: actualDistanceKm,
    durationMinutes: actualDurationMinutes,
    waitingMinutes: waitingTimeMinutes,
    additionalCharges: lines,
    surgeMultiplier,
    promo: redeemedPromo,
  });
  breakdown.zoneSurcharges = zoneSurcharges;
  breakdown.zoneSurchargeTotal = sumZoneSurcharges(zoneSurcharges);
  return breakdown;
};

/** Legacy PricingRule admin CRUD retained until the 16B versioned config API replaces it. */
const listPricingRules = async () => {
  return prisma.pricingRule.findMany({
    orderBy: { vehicleType: 'asc' },
  });
};

const updatePricingRule = async (vehicleType: VehicleType, payload: UpdatePricingRuleInput) => {
  const rule = await prisma.pricingRule.findUnique({
    where: { vehicleType },
  });

  if (!rule) {
    throw new NotFoundError('PricingRule');
  }

  return prisma.pricingRule.update({
    where: { vehicleType },
    data: payload,
  });
};

export const PricingRuleService = {
  listPricingRules,
  updatePricingRule,
};

export const PricingService = {
  calculateEstimate,
  calculateFinalFare,
  findZoneSurcharges,
  parseZoneSurcharges,
  sumZoneSurcharges,
  haversineKm,
  calculateFare,
  resolveApplicablePricingConfig,
  toCalculatorConfig,
};
