import { VehicleType } from '@prisma/client';
import prisma from '../../config/db';
import { getMultiStopRouteData, type Coordinate } from '../../utils/map.service';
import { isPointInPolygon, parsePolygon } from '../../utils/geo.utils';
import { InternalError } from '../../utils/errors';
import { calculatePromoDiscount, getPromoUnavailableReason } from '../promotion/promotion.util';
import { PromotionService } from '../promotion/promotion.service';
import type { FareBreakdown, PromoDiscountTerms, ZoneSurcharge } from './pricing.interface';
import { SERVICE_FEE, TAX_RATE } from './pricing.constant';

const round2 = (n: number): number => {
  return Math.round(n * 100) / 100;
};

/** The promo an estimate may quote: available to everyone and not yet used by this customer. */
const resolveEstimatePromo = async (
  code: string | undefined,
  customerUserId: string | undefined,
): Promise<PromoDiscountTerms | null> => {
  if (!code) return null;

  const promo = await prisma.promoCode.findUnique({
    // Codes are stored upper-case; match the normalisation `/promotions/validate` applies.
    where: { code: code.toUpperCase().trim() },
  });

  if (!promo || getPromoUnavailableReason(promo)) return null;

  if (customerUserId && (await PromotionService.hasUserRedeemed(customerUserId, promo.id))) {
    return null;
  }

  return promo;
};

/** Reads the surcharge list stored on a ride, ignoring anything that is not one. */
const parseZoneSurcharges = (stored: unknown): ZoneSurcharge[] => {
  if (!Array.isArray(stored)) return [];

  return stored.filter(
    (item): item is ZoneSurcharge =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as ZoneSurcharge).amount === 'number',
  );
};

const sumZoneSurcharges = (surcharges: ZoneSurcharge[]): number => {
  return round2(surcharges.reduce((acc, z) => acc + z.amount, 0));
};

/** Active surcharge zones containing the pickup or the dropoff point, each counted once. */
const findZoneSurcharges = async (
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

const computeFare = async (
  vehicleType: VehicleType,
  distanceKm: number,
  durationMinutes: number,
  surgeMultiplier: number = 1.0,
  tolls: number = 0,
  promo: PromoDiscountTerms | null = null,
  zoneSurcharges: ZoneSurcharge[] = [],
): Promise<FareBreakdown> => {
  const rule = await prisma.pricingRule.findUnique({
    where: { vehicleType },
  });

  if (!rule) {
    throw new InternalError(
      `No pricing rule configured for vehicle type ${vehicleType}`,
      'PRICING_RULE_NOT_FOUND',
    );
  }

  const vehicleClassMap: Record<string, string> = {
    Hatchback: 'ECONOMY',
    Micro: 'ECONOMY',
    Motorcycle: 'ECONOMY',
    Sedan: 'COMFORT',
    PickupTruck: 'COMFORT',
    SUV: 'PREMIUM',
  };
  const vehicleClass = vehicleClassMap[vehicleType as string] || 'ECONOMY';

  const baseFare = round2(rule.baseFare);
  const distanceFare = round2(distanceKm * rule.perKmRate);
  const timeFare = round2(durationMinutes * rule.perMinRate);
  const subtotal = round2(baseFare + distanceFare + timeFare);
  const surgeAmount = round2(subtotal * (surgeMultiplier - 1));
  const zoneSurchargeTotal = sumZoneSurcharges(zoneSurcharges);
  const afterSurge = round2(subtotal + surgeAmount + tolls + zoneSurchargeTotal);
  const serviceFee = SERVICE_FEE;
  const taxAmount = round2((afterSurge + serviceFee) * TAX_RATE);
  const totalBeforeDiscount = round2(afterSurge + serviceFee + taxAmount);

  let discount = 0;
  let appliedCode: string | null = null;

  if (promo && totalBeforeDiscount >= promo.minRideValue) {
    appliedCode = promo.code;
    discount = calculatePromoDiscount(promo, totalBeforeDiscount);
  }

  const grandTotal = round2(Math.max(0, totalBeforeDiscount - discount));

  return {
    vehicleType,
    vehicleClass,
    distanceKm: round2(distanceKm),
    estimatedDurationMinutes: Math.ceil(durationMinutes),
    surgeMultiplier,
    baseFare,
    distanceFare,
    timeFare,
    subtotal,
    surgeAmount,
    serviceFee,
    taxAmount,
    zoneSurcharges,
    zoneSurchargeTotal,
    promoCode: appliedCode,
    discountAmount: discount,
    grandTotal,
  };
};

const haversineKm = (lat1: number, lng1: number, lat2: number, lng2: number): number => {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.asin(Math.sqrt(a));
};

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
  const coordinates: Coordinate[] = [
    { lat: pickupLat, lng: pickupLng },
    ...stops,
    { lat: dropoffLat, lng: dropoffLng },
  ];

  const routeData = await getMultiStopRouteData(coordinates);
  const distanceKm = routeData.distanceMeters / 1_000;
  const durationMinutes = routeData.durationSeconds / 60;

  const matchedZones = await findZoneSurcharges(
    { lat: pickupLat, lng: pickupLng },
    { lat: dropoffLat, lng: dropoffLng },
  );
  const promo = await resolveEstimatePromo(promoCode, customerUserId);

  let rules = await prisma.pricingRule.findMany();
  if (vehicleType) {
    rules = rules.filter((r) => r.vehicleType === vehicleType);
  }

  return Promise.all(
    rules.map((rule) =>
      computeFare(
        rule.vehicleType,
        distanceKm,
        durationMinutes,
        surgeMultiplier,
        0,
        promo,
        matchedZones,
      ),
    ),
  );
};

const calculateFinalFare = async (
  vehicleType: VehicleType,
  actualDistanceKm: number,
  actualDurationMinutes: number,
  options: {
    tolls?: number;
    waitingTimeMinutes?: number;
    surgeMultiplier?: number;
    /**
     * Terms of a promo already redeemed for this ride. Availability is deliberately not
     * re-checked (the redemption is already counted); minimum value and cap still apply.
     */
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

  const totalMinutes = actualDurationMinutes + waitingTimeMinutes;

  return computeFare(
    vehicleType,
    actualDistanceKm,
    totalMinutes,
    surgeMultiplier,
    tolls,
    redeemedPromo,
    zoneSurcharges,
  );
};

export const PricingService = {
  calculateEstimate,
  calculateFinalFare,
  findZoneSurcharges,
  parseZoneSurcharges,
  sumZoneSurcharges,
  haversineKm,
};
