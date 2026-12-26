import type { DriverEarningPolicy, Prisma, RideFare } from '@prisma/client';
import {
  ZERO,
  clampZero,
  minDecimal,
  multiply,
  roundMoney,
  toDecimal,
  toFixedMoney,
} from '../../utils/money';
import type { FareBreakdown, FareComponent } from '../pricing/pricing.interface';
import { EarningGenerationError } from './earning.errors';

/** Pure earning arithmetic over the authoritative Part 16 fare. It never recalculates the fare. */

export interface EarningCalculation {
  gross: Prisma.Decimal;
  commission: Prisma.Decimal;
  deductions: Prisma.Decimal;
  net: Prisma.Decimal;
  breakdown: Prisma.InputJsonObject;
}

type PolicyTerms = Pick<
  DriverEarningPolicy,
  | 'earningType'
  | 'fixedAmount'
  | 'percentageRate'
  | 'perKmRate'
  | 'perMinuteRate'
  | 'commissionType'
  | 'commissionValue'
  | 'fixedDeduction'
  | 'eligibleFareComponents'
  | 'excludeIncludedTax'
>;

export const percentOf = (amount: Prisma.Decimal, percent: unknown): Prisma.Decimal =>
  roundMoney(multiply(amount, percent).div(100));

const isEligible = (component: FareComponent, eligible: ReadonlySet<string>): boolean =>
  eligible.has(component.componentType) ||
  (component.chargeType !== undefined && eligible.has(component.chargeType));

/** The part of the final fare an allocation may be based on. Shared with Part 20. */
export const eligibleBase = (
  fare: RideFare,
  policy: Pick<PolicyTerms, 'eligibleFareComponents' | 'excludeIncludedTax'>,
): { base: Prisma.Decimal; components: Prisma.InputJsonObject[] } => {
  const breakdown = fare.fareBreakdown as unknown as Partial<FareBreakdown> | null;
  if (!breakdown || !Array.isArray(breakdown.components)) {
    throw new EarningGenerationError(
      'FINAL_FARE_INVALID',
      'The final fare has no component breakdown to calculate an earning base from.',
    );
  }
  const tax = breakdown.taxSnapshot;
  const includedTaxRate =
    policy.excludeIncludedTax && tax?.applied && tax.mode === 'INCLUSIVE'
      ? toDecimal(tax.rate)
      : ZERO;
  const eligible = new Set(policy.eligibleFareComponents);

  let base = ZERO;
  const components: Prisma.InputJsonObject[] = [];
  for (const component of breakdown.components) {
    if (!isEligible(component, eligible)) continue;
    let amount = toDecimal(component.amount).abs();
    if (component.taxable) amount = amount.div(includedTaxRate.plus(1));
    amount = roundMoney(amount);
    if (component.direction === 'DEDUCTION') amount = amount.negated();
    base = base.plus(amount);
    components.push({
      componentType: component.componentType,
      chargeType: component.chargeType ?? null,
      amount: toFixedMoney(amount),
    });
  }
  return { base: clampZero(base), components };
};

export const calculateEarning = (fare: RideFare, policy: PolicyTerms): EarningCalculation => {
  const uses = (...types: Array<DriverEarningPolicy['earningType']>): boolean =>
    types.includes(policy.earningType);

  const fixed = uses('FIXED', 'HYBRID') ? roundMoney(policy.fixedAmount) : ZERO;
  const share =
    uses('PERCENTAGE') || (uses('HYBRID') && policy.percentageRate)
      ? eligibleBase(fare, policy)
      : null;
  const percentage = share ? percentOf(share.base, policy.percentageRate) : ZERO;
  const distance = uses('DISTANCE_BASED', 'HYBRID')
    ? roundMoney(multiply(fare.distance, policy.perKmRate))
    : ZERO;
  const time = uses('TIME_BASED', 'HYBRID')
    ? roundMoney(multiply(fare.duration, policy.perMinuteRate))
    : ZERO;

  const gross = fixed.plus(percentage).plus(distance).plus(time);
  const fullCommission =
    policy.commissionType === 'PERCENTAGE'
      ? percentOf(gross, policy.commissionValue)
      : policy.commissionType === 'FIXED'
        ? roundMoney(policy.commissionValue)
        : ZERO;
  const commission = minDecimal(fullCommission, gross);
  const deductions = minDecimal(roundMoney(policy.fixedDeduction), gross.minus(commission));
  const net = gross.minus(commission).minus(deductions);

  return {
    gross,
    commission,
    deductions,
    net,
    breakdown: {
      finalPayableAmount: toFixedMoney(fare.finalPayableAmount),
      distanceKm: fare.distance.toFixed(2),
      durationMinutes: fare.duration,
      eligibleBase: share ? toFixedMoney(share.base) : null,
      eligibleComponents: share?.components ?? [],
      fixedEarning: toFixedMoney(fixed),
      percentageEarning: toFixedMoney(percentage),
      distanceEarning: toFixedMoney(distance),
      timeEarning: toFixedMoney(time),
      grossEligibleAmount: toFixedMoney(gross),
      platformCommission: toFixedMoney(commission),
      deductions: toFixedMoney(deductions),
      /** Set when the configured commission or deduction was larger than the earning itself. */
      cappedAtZero: fullCommission.plus(roundMoney(policy.fixedDeduction)).greaterThan(gross),
      netEarningAmount: toFixedMoney(net),
    },
  };
};
