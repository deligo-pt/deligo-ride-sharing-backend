import { calculatePromoDiscount } from '../promotion/promotion.util';
import {
  D,
  ONE,
  ZERO,
  add,
  clampZero,
  minDecimal,
  multiply,
  roundMoney,
  toDecimal,
  toMoneyNumber,
  subtract,
} from '../../utils/money';
import { CALCULATION_VERSION } from './pricing.constants';
import type {
  AdditionalChargeLine,
  DiscountLine,
  FareBreakdown,
  FareCalculationInput,
  FareChargeType,
  FareComponent,
  FareComponentType,
  PricingConfigSnapshot,
  TaxPolicy,
  TaxSnapshot,
  ZoneSurcharge,
} from './pricing.interface';

const METERED_TYPES: FareComponentType[] = ['BASE_FARE', 'DISTANCE_FARE', 'TIME_FARE'];
const DEFAULT_SURGE_COMPONENTS = [...METERED_TYPES];

const parseTaxPolicy = (value: unknown): TaxPolicy | null => {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const mode =
    record.mode === 'INCLUSIVE' ? 'INCLUSIVE' : record.mode === 'EXCLUSIVE' ? 'EXCLUSIVE' : null;
  const rate = toDecimal(record.rate, ZERO);
  if (!mode || !rate.isFinite() || rate.isNegative()) return null;
  const taxableComponents = Array.isArray(record.taxableComponents)
    ? record.taxableComponents.filter((item): item is string => typeof item === 'string')
    : undefined;
  return {
    mode,
    rate: rate.toString(),
    label: typeof record.label === 'string' ? record.label : undefined,
    taxableComponents,
  };
};

const componentTaxTreatment = (
  policy: TaxPolicy | null,
  componentType: FareComponentType,
  chargeType: FareChargeType | undefined,
  taxableSet: Set<string>,
): { taxable: boolean; taxTreatment: string | null } => {
  if (!policy || toDecimal(policy.rate, ZERO).lte(0)) {
    return { taxable: false, taxTreatment: 'NOT_TAXED' };
  }
  if (componentType === 'TAX' || componentType === 'DISCOUNT') {
    return { taxable: false, taxTreatment: null };
  }
  const taxable =
    taxableSet.has('ALL') ||
    taxableSet.has(componentType) ||
    (chargeType !== undefined && taxableSet.has(chargeType));
  return { taxable, taxTreatment: taxable ? 'TAXABLE' : 'NOT_TAXED' };
};

const additionalChargeMethod = (line: AdditionalChargeLine): FareComponent['calculationMethod'] =>
  line.calculationMethod ?? 'FLAT';

const buildConfigSnapshot = (input: FareCalculationInput): PricingConfigSnapshot => {
  const now = input.now ?? new Date();
  const policy = parseTaxPolicy(input.config.taxPolicy);
  return {
    calculationVersion: CALCULATION_VERSION,
    pricingConfigId: input.config.id,
    pricingConfigVersion: input.config.version,
    name: input.config.name,
    serviceType: input.config.serviceType,
    vehicleCategory: input.config.vehicleCategory,
    serviceAreaId: input.config.serviceAreaId,
    baseFare: toMoneyNumber(input.config.baseFare),
    pricePerKm: toDecimal(input.config.pricePerKm).toNumber(),
    pricePerMinute: toDecimal(input.config.pricePerMinute).toNumber(),
    minimumFare: toMoneyNumber(input.config.minimumFare),
    waitingChargePerMinute: toDecimal(input.config.waitingChargePerMinute).toNumber(),
    freeWaitingMinutes: input.config.freeWaitingMinutes,
    bookingFee: toMoneyNumber(input.config.bookingFee),
    surgeMultiplier: toDecimal(input.config.surgeMultiplier, ONE).toNumber(),
    surgeEnabled: input.config.surgeEnabled,
    surgeEligibleComponents: [...input.config.surgeEligibleComponents],
    currency: input.config.currency,
    taxPolicy: policy,
    additionalCharges: (input.config.additionalCharges ?? []).map((charge) => ({
      id: charge.id,
      chargeType: charge.chargeType as FareChargeType,
      description: charge.description,
      amount: toDecimal(charge.amount).toNumber(),
      calculationMethod: charge.calculationMethod as FareComponent['calculationMethod'],
      applicability: charge.applicability,
      effectiveFrom: charge.effectiveFrom ? charge.effectiveFrom.toISOString() : null,
      effectiveUntil: charge.effectiveUntil ? charge.effectiveUntil.toISOString() : null,
      currency: charge.currency,
      taxTreatment: charge.taxTreatment,
      evidenceRequired: charge.evidenceRequired,
    })),
    effectiveFrom: input.config.effectiveFrom.toISOString(),
    effectiveUntil: input.config.effectiveUntil ? input.config.effectiveUntil.toISOString() : null,
    capturedAt: now.toISOString(),
  };
};

/**
 * Pure, deterministic fare calculation (Part 16 §13.2 / §14.2 order).
 * No database access and no floating-point arithmetic for monetary totals.
 */
export const calculateFare = (input: FareCalculationInput): FareBreakdown => {
  const now = input.now ?? new Date();
  const config = input.config;
  const currency = config.currency;
  const policy = parseTaxPolicy(config.taxPolicy);

  const distanceKm = clampZero(toDecimal(input.distanceKm));
  const durationMinutes = Math.max(0, Math.round(input.durationMinutes));
  const waitingMinutes = Math.max(0, Math.round(input.waitingMinutes ?? 0));

  const baseFare = roundMoney(config.baseFare);
  const distanceFare = roundMoney(multiply(distanceKm, config.pricePerKm));
  const timeFare = roundMoney(multiply(durationMinutes, config.pricePerMinute));
  const meteredSubtotal = roundMoney(add(baseFare, distanceFare, timeFare));

  const minimumFare = roundMoney(config.minimumFare);
  const minimumFareApplied = minimumFare.greaterThan(meteredSubtotal);
  const minimumFareAdjustment = minimumFareApplied
    ? roundMoney(subtract(minimumFare, meteredSubtotal))
    : ZERO;
  const subtotal = roundMoney(add(meteredSubtotal, minimumFareAdjustment));

  const freeWaitingMinutes = Math.max(0, config.freeWaitingMinutes);
  const billableWaitingMinutes = Math.max(0, waitingMinutes - freeWaitingMinutes);
  const waitingRate = toDecimal(config.waitingChargePerMinute);
  const waitingCharge = roundMoney(multiply(billableWaitingMinutes, waitingRate));

  const bookingFee = roundMoney(config.bookingFee);
  const suppliedCharges = input.additionalCharges ?? [];
  const zoneSurcharges: ZoneSurcharge[] = input.zoneSurcharges ?? [];
  const zoneSurchargeTotal = roundMoney(
    zoneSurcharges.reduce((acc, zone) => acc.plus(toDecimal(zone.amount)), ZERO),
  );
  const tolls = roundMoney(input.tolls ?? 0);

  // Additional charge lines: booking fee + configured/applicable charges + zone surcharges + tolls.
  // Zone surcharges and tolls are passed as explicit lines by the service so they are never
  // double-counted here.
  const additionalChargeLines: AdditionalChargeLine[] = [];
  if (bookingFee.gt(0)) {
    additionalChargeLines.push({
      chargeType: 'BOOKING_FEE',
      description: 'Booking fee',
      amount: bookingFee.toNumber(),
      currency,
      source: `PRICING_CONFIG:${config.id}`,
      taxTreatment: 'CONFIG',
      calculationMethod: 'FLAT',
      inputQuantity: 1,
      appliedRate: bookingFee.toNumber(),
    });
  }
  for (const line of suppliedCharges) {
    if (!line || !line.chargeType) continue;
    additionalChargeLines.push({
      ...line,
      amount: roundMoney(line.amount).toNumber(),
      currency: line.currency || currency,
    });
  }
  const additionalChargesTotal = roundMoney(
    additionalChargeLines.reduce((acc, line) => acc.plus(toDecimal(line.amount)), ZERO),
  );

  // Surge is optional and disabled unless the configuration explicitly enables it.
  const requestedMultiplier =
    input.surgeMultiplier !== undefined
      ? toDecimal(input.surgeMultiplier, ONE)
      : toDecimal(config.surgeMultiplier, ONE);
  const surgeMultiplier =
    config.surgeEnabled && requestedMultiplier.gt(1) ? requestedMultiplier : ONE;

  const components: FareComponent[] = [
    {
      componentType: 'BASE_FARE',
      description: 'Base fare',
      calculationMethod: 'FLAT',
      inputQuantity: 1,
      appliedRate: baseFare.toNumber(),
      amount: baseFare.toNumber(),
      currency,
      taxTreatment: null,
      taxable: false,
      source: `PRICING_CONFIG:${config.id}`,
      reference: null,
      direction: 'ADDITION',
    },
    {
      componentType: 'DISTANCE_FARE',
      description: 'Distance fare',
      calculationMethod: 'PER_KM',
      inputQuantity: distanceKm.toNumber(),
      appliedRate: toDecimal(config.pricePerKm).toNumber(),
      amount: distanceFare.toNumber(),
      currency,
      taxTreatment: null,
      taxable: false,
      source: `PRICING_CONFIG:${config.id}`,
      reference: null,
      direction: 'ADDITION',
    },
    {
      componentType: 'TIME_FARE',
      description: 'Time fare',
      calculationMethod: 'PER_MINUTE',
      inputQuantity: durationMinutes,
      appliedRate: toDecimal(config.pricePerMinute).toNumber(),
      amount: timeFare.toNumber(),
      currency,
      taxTreatment: null,
      taxable: false,
      source: `PRICING_CONFIG:${config.id}`,
      reference: null,
      direction: 'ADDITION',
    },
  ];

  if (minimumFareAdjustment.gt(0)) {
    components.push({
      componentType: 'MINIMUM_FARE_ADJUSTMENT',
      description: 'Minimum fare adjustment',
      calculationMethod: 'FLAT',
      inputQuantity: 1,
      appliedRate: minimumFare.toNumber(),
      amount: minimumFareAdjustment.toNumber(),
      currency,
      taxTreatment: null,
      taxable: false,
      source: `PRICING_CONFIG:${config.id}`,
      reference: null,
      direction: 'ADDITION',
    });
  }

  if (waitingCharge.gt(0)) {
    components.push({
      componentType: 'WAITING_CHARGE',
      description: 'Waiting charge',
      calculationMethod: 'PER_MINUTE',
      inputQuantity: billableWaitingMinutes,
      appliedRate: waitingRate.toNumber(),
      amount: waitingCharge.toNumber(),
      currency,
      taxTreatment: null,
      taxable: false,
      source: `PRICING_CONFIG:${config.id}`,
      reference: null,
      direction: 'ADDITION',
    });
  }

  for (const line of additionalChargeLines) {
    components.push({
      componentType: 'ADDITIONAL_CHARGE',
      chargeType: line.chargeType,
      description: line.description,
      calculationMethod: additionalChargeMethod(line),
      inputQuantity: line.inputQuantity ?? 1,
      appliedRate: line.appliedRate ?? roundMoney(line.amount).toNumber(),
      amount: roundMoney(line.amount).toNumber(),
      currency: line.currency,
      taxTreatment: line.taxTreatment ?? null,
      taxable: false,
      source: line.source,
      reference: line.reference ?? null,
      direction: 'ADDITION',
    });
  }

  // Surge applies only to the configured eligible components (§12.2).
  const eligibleNames = (
    config.surgeEligibleComponents.length > 0
      ? config.surgeEligibleComponents
      : DEFAULT_SURGE_COMPONENTS
  ).map((name) => name.toUpperCase());
  const surgeEligibleAmount = components
    .filter((component) => {
      if (component.direction !== 'ADDITION') return false;
      if (eligibleNames.includes(component.componentType)) return true;
      if (component.chargeType && eligibleNames.includes(component.chargeType)) return true;
      if (
        component.componentType === 'ADDITIONAL_CHARGE' &&
        eligibleNames.includes('ADDITIONAL_CHARGE')
      ) {
        return true;
      }
      if (
        component.componentType === 'ADDITIONAL_CHARGE' &&
        component.chargeType === 'BOOKING_FEE' &&
        eligibleNames.includes('BOOKING_FEE')
      ) {
        return true;
      }
      return false;
    })
    .reduce((acc, component) => acc.plus(toDecimal(component.amount)), ZERO);
  const surgeAmount = surgeMultiplier.gt(1)
    ? roundMoney(multiply(surgeEligibleAmount, surgeMultiplier.minus(1)))
    : ZERO;
  if (surgeAmount.gt(0)) {
    components.push({
      componentType: 'SURGE_ADJUSTMENT',
      description: 'Surge adjustment',
      calculationMethod: 'MULTIPLIER',
      inputQuantity: 1,
      appliedRate: surgeMultiplier.toNumber(),
      amount: surgeAmount.toNumber(),
      currency,
      taxTreatment: null,
      taxable: false,
      source: `PRICING_CONFIG:${config.id}`,
      reference: null,
      direction: 'ADDITION',
    });
  }

  const preDiscountSubtotal = roundMoney(
    components
      .filter((component) => component.direction === 'ADDITION')
      .reduce((acc, component) => acc.plus(toDecimal(component.amount)), ZERO),
  );

  // Discounts (§16): eligibility/validation is owned by Promo Code & Offer Management; the pricing
  // calculator applies the already-validated terms and stores the resulting discount snapshot.
  let discountAmount = ZERO;
  let appliedPromoCode: string | null = null;
  const discounts: DiscountLine[] = [];
  if (input.promo) {
    const promo = input.promo;
    const minRideValue = toDecimal(promo.minRideValue ?? 0, ZERO);
    if (preDiscountSubtotal.gte(minRideValue)) {
      const candidate = toDecimal(
        calculatePromoDiscount(
          {
            discountType: promo.discountType,
            discountValue: promo.discountValue,
            maxDiscountCap: promo.maxDiscountCap,
          },
          preDiscountSubtotal.toNumber(),
        ),
        ZERO,
      );
      discountAmount = roundMoney(minDecimal(clampZero(candidate), preDiscountSubtotal));
      if (discountAmount.gt(0)) {
        appliedPromoCode = promo.code;
        discounts.push({
          discountId: null,
          promoCodeId: null,
          code: promo.code,
          discountType: promo.discountType,
          value: promo.discountValue,
          discountAmount: discountAmount.toNumber(),
          applicableComponents: ['PRE_TAX_SUBTOTAL'],
          calculationOrder: 1,
          appliedAt: now.toISOString(),
        });
        components.push({
          componentType: 'DISCOUNT',
          description: `Discount (${promo.code})`,
          calculationMethod: promo.discountType === 'FLAT' ? 'FLAT' : 'PERCENTAGE',
          inputQuantity: 1,
          appliedRate: promo.discountValue,
          amount: discountAmount.toNumber(),
          currency,
          taxTreatment: null,
          taxable: false,
          source: `PROMO:${promo.code}`,
          reference: promo.code,
          direction: 'DEDUCTION',
        });
      }
    }
  }
  const afterDiscount = roundMoney(subtract(preDiscountSubtotal, discountAmount));

  // Taxes (§14.2 step 18): only when an explicit approved tax policy is configured.
  let taxAmount = ZERO;
  let taxSnapshot: TaxSnapshot | null = null;
  if (policy && toDecimal(policy.rate, ZERO).gt(0)) {
    const taxableSet = new Set(
      (policy.taxableComponents && policy.taxableComponents.length > 0
        ? policy.taxableComponents
        : ['ALL']
      ).map((value) => value.toUpperCase()),
    );
    for (const component of components) {
      const treatment = componentTaxTreatment(
        policy,
        component.componentType,
        component.chargeType,
        taxableSet,
      );
      component.taxable = treatment.taxable;
      component.taxTreatment = treatment.taxTreatment;
    }
    const taxableComponents = components.filter(
      (component) => component.direction === 'ADDITION' && component.taxable,
    );
    const taxableAmount = roundMoney(
      taxableComponents.reduce((acc, component) => acc.plus(toDecimal(component.amount)), ZERO),
    );
    const rate = toDecimal(policy.rate, ZERO);
    if (policy.mode === 'INCLUSIVE') {
      const divisor = ONE.plus(rate);
      taxAmount = roundMoney(taxableAmount.minus(taxableAmount.div(divisor)));
    } else {
      taxAmount = roundMoney(multiply(taxableAmount, rate));
    }
    if (taxAmount.gt(0)) {
      components.push({
        componentType: 'TAX',
        description: policy.label ? `Tax (${policy.label})` : 'Tax',
        calculationMethod: 'PERCENTAGE',
        inputQuantity: 1,
        appliedRate: rate.toNumber(),
        amount: taxAmount.toNumber(),
        currency,
        taxTreatment: policy.mode,
        taxable: false,
        source: `PRICING_CONFIG:${config.id}`,
        reference: policy.label ?? null,
        direction: 'ADDITION',
      });
    }
    taxSnapshot = {
      applied: taxAmount.gt(0),
      mode: policy.mode,
      rate: rate.toNumber(),
      taxableAmount: taxableAmount.toNumber(),
      taxAmount: taxAmount.toNumber(),
      currency,
      label: policy.label,
      taxableComponents: [...taxableSet],
    };
  }

  const finalPayableAmount =
    policy?.mode === 'INCLUSIVE' ? afterDiscount : roundMoney(add(afterDiscount, taxAmount));

  const pricingSnapshot = buildConfigSnapshot(input);

  return {
    vehicleType: input.vehicleType,
    vehicleClass: input.vehicleClass,
    distanceKm: distanceKm.toDecimalPlaces(2, D.ROUND_HALF_UP).toNumber(),
    estimatedDurationMinutes: durationMinutes,
    surgeMultiplier: surgeMultiplier.toNumber(),
    baseFare: baseFare.toNumber(),
    distanceFare: distanceFare.toNumber(),
    timeFare: timeFare.toNumber(),
    subtotal: subtotal.toNumber(),
    surgeAmount: surgeAmount.toNumber(),
    serviceFee: bookingFee.toNumber(),
    taxAmount: taxAmount.toNumber(),
    zoneSurcharges,
    zoneSurchargeTotal: zoneSurchargeTotal.toNumber(),
    promoCode: appliedPromoCode,
    discountAmount: discountAmount.toNumber(),
    grandTotal: finalPayableAmount.toNumber(),

    finalPayableAmount: finalPayableAmount.toNumber(),
    currency,
    calculationVersion: CALCULATION_VERSION,
    pricingConfigId: config.id,
    pricingConfigVersion: config.version,
    minimumFare: minimumFare.toNumber(),
    minimumFareApplied,
    minimumFareAdjustment: minimumFareAdjustment.toNumber(),
    waitingMinutes,
    freeWaitingMinutes,
    billableWaitingMinutes,
    waitingCharge: waitingCharge.toNumber(),
    bookingFee: bookingFee.toNumber(),
    tolls: tolls.toNumber(),
    additionalChargesTotal: additionalChargesTotal.toNumber(),
    additionalCharges: additionalChargeLines,
    preDiscountSubtotal: preDiscountSubtotal.toNumber(),
    discounts,
    taxSnapshot,
    components,
    pricingSnapshot,
    distanceSource: undefined,
    durationSource: undefined,
    calculatedAt: now.toISOString(),
  };
};

export const roundMoneyValue = (value: unknown): number => toMoneyNumber(value);
