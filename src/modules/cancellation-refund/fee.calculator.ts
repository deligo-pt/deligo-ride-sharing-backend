import type {
  CancellationFeeType,
  CancellationPolicy,
  Prisma,
  Ride,
  RideFare,
} from '@prisma/client';
import { HUNDRED, ZERO, clampZero, multiply, roundMoney, toFixedMoney } from '../../utils/money';

/**
 * §7. The fee comes from the policy version and stored Part 16 figures only: no fare is calculated
 * here. A missing input never blocks the cancellation, it leaves the fee at zero for a person.
 */

export interface FeeResult {
  amount: Prisma.Decimal;
  breakdown: Prisma.InputJsonObject;
  missingInput: string | null;
}

export interface FeeInput {
  policy: Pick<
    CancellationPolicy,
    'feeCalculationType' | 'feeAmount' | 'waitingPeriodSeconds' | 'currency'
  >;
  ride: Pick<
    Ride,
    'estimatedFare' | 'estimatedDistance' | 'fareQuoteId' | 'arrivedAt' | 'currency'
  >;
  fare: Pick<RideFare, 'id' | 'finalPayableAmount'> | null;
  at: Date;
}

interface Basis {
  quantity: Prisma.Decimal;
  inputs: Prisma.InputJsonObject;
}

/** Whole seconds after the free waiting period, from the server-side arrival time. */
const chargeableSeconds = (arrivedAt: Date, waitingPeriodSeconds: number | null, at: Date) =>
  Math.max(
    0,
    Math.floor((at.getTime() - arrivedAt.getTime()) / 1_000) - (waitingPeriodSeconds ?? 0),
  );

const BASIS: Record<
  Exclude<CancellationFeeType, 'NO_FEE'>,
  (input: FeeInput) => Basis | { missing: string }
> = {
  FIXED_AMOUNT: () => ({ quantity: ZERO.plus(1), inputs: {} }),
  PERCENTAGE_OF_ESTIMATED_FARE: ({ ride }) => ({
    quantity: ride.estimatedFare.div(HUNDRED),
    inputs: { estimatedFare: toFixedMoney(ride.estimatedFare), fareQuoteId: ride.fareQuoteId },
  }),
  PERCENTAGE_OF_FINAL_FARE: ({ fare }) =>
    fare
      ? {
          quantity: fare.finalPayableAmount.div(HUNDRED),
          inputs: { finalFare: toFixedMoney(fare.finalPayableAmount), rideFareId: fare.id },
        }
      : { missing: 'FINAL_FARE' },
  TIME_BASED: ({ ride, policy, at }) => {
    if (!ride.arrivedAt) return { missing: 'DRIVER_ARRIVAL' };
    const seconds = chargeableSeconds(ride.arrivedAt, policy.waitingPeriodSeconds, at);
    return {
      quantity: ZERO.plus(seconds).div(60),
      inputs: { arrivedAt: ride.arrivedAt.toISOString(), chargeableSeconds: seconds },
    };
  },
  DISTANCE_BASED: ({ ride }) =>
    ride.estimatedDistance === null
      ? { missing: 'ESTIMATED_DISTANCE' }
      : {
          quantity: ZERO.plus(ride.estimatedDistance),
          inputs: { estimatedDistanceKm: ride.estimatedDistance, fareQuoteId: ride.fareQuoteId },
        },
};

export const calculateCancellationFee = (input: FeeInput): FeeResult => {
  const { policy, ride, at } = input;
  const common = {
    calculationType: policy.feeCalculationType,
    rate: policy.feeAmount?.toString() ?? null,
    waitingPeriodSeconds: policy.waitingPeriodSeconds,
    cancelledAt: at.toISOString(),
    currency: policy.currency,
  };
  if (policy.feeCalculationType === 'NO_FEE' || !policy.feeAmount) {
    return {
      amount: ZERO,
      breakdown: { ...common, inputs: {}, amount: toFixedMoney(ZERO) },
      missingInput: null,
    };
  }
  const basis =
    ride.currency === policy.currency
      ? BASIS[policy.feeCalculationType](input)
      : { missing: 'CURRENCY' };
  if ('missing' in basis) {
    return {
      amount: ZERO,
      breakdown: { ...common, inputs: {}, missingInput: basis.missing, amount: toFixedMoney(ZERO) },
      missingInput: basis.missing,
    };
  }
  const amount = roundMoney(clampZero(multiply(policy.feeAmount, basis.quantity)));
  return {
    amount,
    breakdown: { ...common, inputs: basis.inputs, amount: toFixedMoney(amount) },
    missingInput: null,
  };
};
