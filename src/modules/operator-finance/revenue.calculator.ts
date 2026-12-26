import type { DriverEarning, OperatorCommercialAgreement, Prisma, RideFare } from '@prisma/client';
import { ZERO, roundMoney, toFixedMoney } from '../../utils/money';
import { eligibleBase, percentOf } from '../earning/earning.calculator';
import { EarningGenerationError } from '../earning/earning.errors';
import { RevenueCalculationError } from './operator-finance.errors';

/**
 * Splits the final Part 16 fare according to one agreement. Exact decimals only; it never recalculates
 * the fare, a Driver earning or a tax, and an allocation that does not add up is refused, not capped.
 */

export interface RevenueCalculation {
  grossEligibleAmount: Prisma.Decimal;
  driverEarningAmount: Prisma.Decimal | null;
  platformCommission: Prisma.Decimal;
  deductions: Prisma.Decimal;
  operatorRevenue: Prisma.Decimal;
  breakdown: Prisma.InputJsonObject;
}

type Terms = Pick<
  OperatorCommercialAgreement,
  | 'revenueModel'
  | 'platformCommissionType'
  | 'platformCommissionValue'
  | 'operatorShareType'
  | 'operatorShareValue'
  | 'fixedServiceFee'
  | 'eligibleFareComponents'
  | 'excludeIncludedTax'
>;

export const needsDriverEarning = (agreement: Pick<Terms, 'revenueModel'>): boolean =>
  agreement.revenueModel === 'ELIGIBLE_FARE_LESS_DRIVER_EARNING';

const grossOf = (
  fare: RideFare,
  agreement: Terms,
): { base: Prisma.Decimal; components: Prisma.InputJsonObject[] } => {
  try {
    return eligibleBase(fare, agreement);
  } catch (err) {
    if (err instanceof EarningGenerationError) {
      throw new RevenueCalculationError('FINAL_FARE_INVALID', err.message);
    }
    throw err;
  }
};

export const calculateRevenue = (
  fare: RideFare,
  agreement: Terms,
  earning: Pick<DriverEarning, 'netEarningAmount'> | null,
): RevenueCalculation => {
  const { base: gross, components } = grossOf(fare, agreement);
  const driverEarningAmount = earning?.netEarningAmount ?? null;
  if (needsDriverEarning(agreement) && !driverEarningAmount) {
    throw new RevenueCalculationError(
      'DRIVER_EARNING_MISSING',
      'The agreement needs the Driver earning of this Ride, which does not exist yet.',
    );
  }
  const driverShare = needsDriverEarning(agreement) ? (driverEarningAmount ?? ZERO) : ZERO;
  const shareBase = gross.minus(driverShare);

  const { platformCommissionType, platformCommissionValue } = agreement;
  const commission =
    platformCommissionType === 'PERCENTAGE'
      ? percentOf(gross, platformCommissionValue)
      : platformCommissionType === 'FIXED'
        ? roundMoney(platformCommissionValue)
        : ZERO;
  const share =
    agreement.operatorShareType === 'PERCENTAGE'
      ? percentOf(shareBase, agreement.operatorShareValue)
      : agreement.operatorShareType === 'FIXED'
        ? roundMoney(agreement.operatorShareValue)
        : shareBase.minus(commission);
  const deductions = roundMoney(agreement.fixedServiceFee);
  const operatorRevenue = share.minus(deductions);

  if (
    shareBase.isNegative() ||
    operatorRevenue.isNegative() ||
    driverShare.plus(commission).plus(share).greaterThan(gross)
  ) {
    throw new RevenueCalculationError(
      'ALLOCATION_INVALID',
      'The agreement allocates more than the eligible revenue of this Ride.',
    );
  }

  return {
    grossEligibleAmount: gross,
    driverEarningAmount,
    platformCommission: commission,
    deductions,
    operatorRevenue,
    breakdown: {
      finalPayableAmount: toFixedMoney(fare.finalPayableAmount),
      eligibleComponents: components,
      grossEligibleAmount: toFixedMoney(gross),
      revenueModel: agreement.revenueModel,
      driverEarningDeducted: toFixedMoney(driverShare),
      shareBase: toFixedMoney(shareBase),
      platformCommission: toFixedMoney(commission),
      operatorShare: toFixedMoney(share),
      fixedServiceFee: toFixedMoney(deductions),
      operatorRevenue: toFixedMoney(operatorRevenue),
    },
  };
};
