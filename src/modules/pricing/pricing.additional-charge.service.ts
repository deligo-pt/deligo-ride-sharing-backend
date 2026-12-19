import { Prisma } from '@prisma/client';
import { roundMoney, toDecimal } from '../../utils/money';
import { PricingErrors } from './pricing.errors';
import type {
  AdditionalChargeLine,
  FareCalculationMethod,
  ZoneSurcharge,
} from './pricing.interface';

type CalculatorConfig = {
  id: string;
  currency: string;
  additionalCharges: Array<{
    id: string;
    chargeType: string;
    description: string;
    amount: Prisma.Decimal | number | string;
    calculationMethod: FareCalculationMethod;
    applicability: unknown;
    currency: string;
    taxTreatment: string | null;
  }>;
};

export const zoneChargeLines = (
  surcharges: ZoneSurcharge[],
  currency = 'EUR',
): AdditionalChargeLine[] =>
  surcharges.map((zone) => ({
    chargeType: 'ZONE_SURCHARGE',
    description: `Zone surcharge: ${zone.zoneName}`,
    amount: zone.amount,
    currency,
    source: `ZONE:${zone.zoneId}`,
    reference: zone.zoneId,
    taxTreatment: null,
    calculationMethod: 'FLAT',
    inputQuantity: 1,
    appliedRate: zone.amount,
  }));

export const tollChargeLine = (tolls: number, currency: string): AdditionalChargeLine[] =>
  tolls > 0
    ? [
        {
          chargeType: 'TOLL',
          description: 'Toll pass-through',
          amount: tolls,
          currency,
          source: 'RIDE_TOLLS',
          reference: null,
          taxTreatment: null,
          calculationMethod: 'PASS_THROUGH',
          inputQuantity: 1,
          appliedRate: tolls,
        },
      ]
    : [];

export const applicabilityMatches = (
  applicability: unknown,
  context: {
    vehicleType: string;
    /** Service areas derived server-side from the pickup point. */
    serviceAreaIds?: string[];
    zoneIds: string[];
    stops?: number;
  },
): boolean => {
  if (!applicability || typeof applicability !== 'object') return true;
  const rules = applicability as Record<string, unknown>;
  const vehicles = rules.vehicleTypes ?? rules.vehicleCategories;
  if (
    Array.isArray(vehicles) &&
    vehicles.length > 0 &&
    !vehicles.map(String).includes(context.vehicleType)
  ) {
    return false;
  }
  if (
    typeof rules.serviceAreaId === 'string' &&
    !(context.serviceAreaIds ?? []).includes(rules.serviceAreaId)
  ) {
    return false;
  }
  if (Array.isArray(rules.zoneIds) && rules.zoneIds.length > 0) {
    const matches = rules.zoneIds.some((zoneId) => context.zoneIds.includes(String(zoneId)));
    if (!matches) return false;
  }
  if (typeof rules.minStops === 'number' && (context.stops ?? 0) < rules.minStops) {
    return false;
  }
  return true;
};

export const configAdditionalChargeLines = (
  config: CalculatorConfig,
  context: {
    vehicleType: string;
    serviceAreaIds?: string[];
    zoneIds: string[];
    stops?: number;
    distanceKm?: number;
    durationMinutes?: number;
  },
): AdditionalChargeLine[] => {
  const lines: AdditionalChargeLine[] = [];
  for (const charge of config.additionalCharges) {
    if (
      charge.chargeType === 'BOOKING_FEE' ||
      charge.chargeType === 'ZONE_SURCHARGE' ||
      charge.chargeType === 'TOLL'
    ) {
      // Booking fee is read from the dedicated bookingFee field; zones and tolls come from their
      // authoritative runtime sources. Skip duplicates here.
      continue;
    }
    if (!applicabilityMatches(charge.applicability, context)) continue;
    const rate = toDecimal(charge.amount);
    const method = charge.calculationMethod;
    let inputQuantity = 1;
    let amount = roundMoney(rate);

    switch (method) {
      case 'FLAT':
      case 'PASS_THROUGH':
        break;
      case 'PER_STOP':
        inputQuantity = Math.max(0, context.stops ?? 0);
        amount = roundMoney(rate.times(inputQuantity));
        break;
      case 'PER_KM':
        inputQuantity = Math.max(0, context.distanceKm ?? 0);
        amount = roundMoney(rate.times(inputQuantity));
        break;
      case 'PER_MINUTE':
        inputQuantity = Math.max(0, context.durationMinutes ?? 0);
        amount = roundMoney(rate.times(inputQuantity));
        break;
      default:
        throw PricingErrors.configInvalid(
          `Additional charge "${charge.description}" uses unsupported calculation method ${method}.`,
        );
    }
    if (amount.lte(0)) continue;
    lines.push({
      chargeType: charge.chargeType as AdditionalChargeLine['chargeType'],
      description: charge.description,
      amount: amount.toNumber(),
      currency: charge.currency,
      source: `PRICING_CONFIG_ADDITIONAL_CHARGE:${charge.id}`,
      reference: charge.id,
      taxTreatment: charge.taxTreatment,
      calculationMethod: method,
      inputQuantity,
      appliedRate: rate.toNumber(),
    });
  }
  return lines;
};
