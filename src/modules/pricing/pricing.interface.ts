import type { Prisma, PromoCode } from '@prisma/client';

export type PromoDiscountTerms = Pick<
  PromoCode,
  'code' | 'discountType' | 'discountValue' | 'maxDiscountCap' | 'minRideValue'
>;

export interface ZoneSurcharge {
  zoneId: string;
  zoneName: string;
  amount: number;
}

export type FareComponentType =
  | 'BASE_FARE'
  | 'DISTANCE_FARE'
  | 'TIME_FARE'
  | 'MINIMUM_FARE_ADJUSTMENT'
  | 'WAITING_CHARGE'
  | 'ADDITIONAL_CHARGE'
  | 'SURGE_ADJUSTMENT'
  | 'DISCOUNT'
  | 'TAX';

export type FareDirection = 'ADDITION' | 'DEDUCTION';

export type FareChargeType =
  | 'BOOKING_FEE'
  | 'AIRPORT_SURCHARGE'
  | 'SPECIAL_SERVICE_FEE'
  | 'ADDITIONAL_STOP'
  | 'TOLL'
  | 'ZONE_SURCHARGE'
  | 'OTHER';

export type FareCalculationMethod =
  | 'FLAT'
  | 'PER_KM'
  | 'PER_MINUTE'
  | 'PER_STOP'
  | 'PERCENTAGE'
  | 'PASS_THROUGH'
  | 'MULTIPLIER';

export interface FareComponent {
  componentType: FareComponentType;
  /** e.g. BOOKING_FEE / ZONE_SURCHARGE / TOLL when componentType is ADDITIONAL_CHARGE. */
  chargeType?: FareChargeType;
  description: string;
  calculationMethod: FareCalculationMethod;
  inputQuantity: number | null;
  appliedRate: number | null;
  amount: number;
  currency: string;
  taxTreatment: string | null;
  taxable: boolean;
  source: string;
  reference: string | null;
  direction: FareDirection;
}

export interface AdditionalChargeLine {
  chargeType: FareChargeType;
  description: string;
  amount: number;
  currency: string;
  source: string;
  reference?: string | null;
  taxTreatment?: string | null;
  calculationMethod?: FareCalculationMethod;
  inputQuantity?: number | null;
  appliedRate?: number | null;
}

export interface DiscountLine {
  discountId?: string | null;
  promoCodeId?: string | null;
  code: string;
  discountType: 'FLAT' | 'PERCENTAGE';
  value: number;
  discountAmount: number;
  applicableComponents: string[];
  calculationOrder: number;
  appliedAt: string;
}

export interface TaxPolicy {
  mode: 'EXCLUSIVE' | 'INCLUSIVE';
  rate: string | number;
  label?: string;
  taxableComponents?: string[];
}

export interface TaxSnapshot {
  applied: boolean;
  mode: 'EXCLUSIVE' | 'INCLUSIVE';
  rate: number;
  taxableAmount: number;
  taxAmount: number;
  currency: string;
  label?: string;
  taxableComponents: string[];
}

export interface PricingAdditionalChargeSnapshot {
  id: string;
  chargeType: FareChargeType;
  description: string;
  amount: number;
  calculationMethod: FareCalculationMethod;
  applicability: unknown;
  effectiveFrom: string | null;
  effectiveUntil: string | null;
  currency: string;
  taxTreatment: string | null;
  evidenceRequired: boolean;
}

export interface PricingConfigSnapshot {
  calculationVersion: string;
  pricingConfigId: string;
  pricingConfigVersion: number;
  name: string;
  serviceType: string | null;
  vehicleCategory: string | null;
  serviceAreaId: string | null;
  baseFare: number;
  pricePerKm: number;
  pricePerMinute: number;
  minimumFare: number;
  waitingChargePerMinute: number;
  freeWaitingMinutes: number;
  bookingFee: number;
  surgeMultiplier: number;
  surgeEnabled: boolean;
  surgeEligibleComponents: string[];
  currency: string;
  taxPolicy: TaxPolicy | null;
  additionalCharges: PricingAdditionalChargeSnapshot[];
  effectiveFrom: string;
  effectiveUntil: string | null;
  capturedAt: string;
}

/**
 * Transparent fare breakdown (Part 16 §15). The flat fields preserve the pre-Part-16 client
 * contract; `components` carries the full auditable per-component detail, and `grandTotal` always
 * equals `finalPayableAmount`.
 */
export interface FareBreakdown {
  vehicleType: string;
  vehicleClass: string;
  distanceKm: number;
  estimatedDurationMinutes: number;
  surgeMultiplier: number;
  baseFare: number;
  distanceFare: number;
  timeFare: number;
  subtotal: number;
  surgeAmount: number;
  serviceFee: number;
  taxAmount: number;
  zoneSurcharges: ZoneSurcharge[];
  zoneSurchargeTotal: number;
  promoCode: string | null;
  discountAmount: number;
  grandTotal: number;

  // Part 16 additive fields.
  finalPayableAmount?: number;
  currency?: string;
  calculationVersion?: string;
  pricingConfigId?: string;
  pricingConfigVersion?: number;
  minimumFare?: number;
  minimumFareApplied?: boolean;
  minimumFareAdjustment?: number;
  waitingMinutes?: number;
  freeWaitingMinutes?: number;
  billableWaitingMinutes?: number;
  waitingCharge?: number;
  bookingFee?: number;
  tolls?: number;
  additionalChargesTotal?: number;
  additionalCharges?: AdditionalChargeLine[];
  preDiscountSubtotal?: number;
  discounts?: DiscountLine[];
  taxSnapshot?: TaxSnapshot | null;
  components?: FareComponent[];
  pricingSnapshot?: PricingConfigSnapshot;
  distanceSource?: string;
  durationSource?: string;
  calculatedAt?: string;
  quoteId?: string;
}

export interface FareCalculationInput {
  config: {
    id: string;
    name: string;
    version: number;
    serviceType: string | null;
    vehicleCategory: string | null;
    serviceAreaId: string | null;
    baseFare: unknown;
    pricePerKm: unknown;
    pricePerMinute: unknown;
    minimumFare: unknown;
    waitingChargePerMinute: unknown;
    freeWaitingMinutes: number;
    bookingFee: unknown;
    surgeMultiplier: unknown;
    surgeEnabled: boolean;
    surgeEligibleComponents: string[];
    currency: string;
    taxPolicy: unknown;
    effectiveFrom: Date;
    effectiveUntil: Date | null;
    additionalCharges?: Array<{
      id: string;
      chargeType: string;
      description: string;
      amount: unknown;
      calculationMethod: string;
      applicability: unknown;
      effectiveFrom: Date | null;
      effectiveUntil: Date | null;
      currency: string;
      taxTreatment: string | null;
      evidenceRequired: boolean;
    }>;
  };
  vehicleType: string;
  vehicleClass: string;
  distanceKm: number | string;
  durationMinutes: number;
  waitingMinutes?: number;
  zoneSurcharges?: ZoneSurcharge[];
  additionalCharges?: AdditionalChargeLine[];
  tolls?: number;
  surgeMultiplier?: number;
  promo?: PromoDiscountTerms | null;
  discountSnapshot?: DiscountLine | null;
  now?: Date;
}

export interface FinalFareCalculationInput {
  rideId: string;
  customerId: string;
  driverId: string | null;
  operatorId: string | null;
  ride: {
    id: string;
    vehicleType: string;
    vehicleClass: string;
    currency: string;
    pickupLatitude: number;
    pickupLongitude: number;
    dropoffLatitude: number;
    dropoffLongitude: number;
    pickupAddress?: string;
    dropoffAddress?: string;
    estimatedDistance: number | null;
    estimatedDuration: number | null;
    distanceKm: number | null;
    durationMinutes: number | null;
    startedAt: Date | null;
    completedAt: Date | null;
    arrivedAt?: Date | null;
    promoCodeId?: string | null;
    riderZoneSurcharges?: ZoneSurcharge[];
  };
  acceptedQuote?: {
    id: string;
    pricingConfigId: string;
    pricingConfigVersion: number;
    pricingSnapshot: unknown;
    discountSnapshot: unknown;
    estimatedFare: unknown;
  } | null;
  driverHints?: {
    distanceKm?: number;
    durationMinutes?: number;
    waitingTimeMinutes?: number;
    tolls?: number;
  };
}

export interface FareQuoteView {
  id: string;
  customerId: string;
  pricingConfigId: string;
  pricingConfigVersion: number;
  pickup: unknown;
  destination: unknown;
  estimatedDistance: number;
  estimatedDuration: number;
  distanceSource: string;
  durationSource: string;
  fareBreakdown: FareBreakdown | Prisma.JsonValue;
  estimatedFare: number;
  currency: string;
  surgeMultiplier: number;
  discountSnapshot: unknown;
  taxSnapshot: unknown;
  status: string;
  expiresAt: string;
  acceptedAt: string | null;
  consumedAt: string | null;
  createdAt: string;
}
