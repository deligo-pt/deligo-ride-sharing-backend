import type { PromoCode } from '@prisma/client';

type PromoDiscountRule = Pick<PromoCode, 'discountType' | 'discountValue' | 'maxDiscountCap'>;

type PromoAvailability = Pick<
  PromoCode,
  'isActive' | 'validFrom' | 'validUntil' | 'currentUses' | 'maxGlobalUses'
>;

/** Why nobody can redeem this code right now, or `null` if it is available. */
export const getPromoUnavailableReason = (
  promo: PromoAvailability | null,
  now: Date = new Date(),
): string | null => {
  if (!promo || !promo.isActive) return 'Invalid or inactive promo code';
  if (now < promo.validFrom || now > promo.validUntil) return 'This promo code has expired';
  if (promo.currentUses >= promo.maxGlobalUses)
    return 'This promo code has reached its usage limit';
  return null;
};

const uncappedDiscount = (promo: PromoDiscountRule, fare: number): number => {
  if (promo.discountType === 'FLAT') {
    return promo.discountValue;
  }

  const percentageDiscount = fare * (promo.discountValue / 100);

  return Math.min(percentageDiscount, promo.maxDiscountCap ?? percentageDiscount);
};

/**
 * Discount a promo gives on `fare`, rounded to cents and never more than the fare itself.
 * Shared by `/promotions/validate`, ride fare estimates and final fares so that the formula and
 * the rounding stay identical. It does not check eligibility (availability, per-user limit,
 * minimum ride value).
 */
export const calculatePromoDiscount = (promo: PromoDiscountRule, fare: number): number => {
  return Math.round(Math.min(uncappedDiscount(promo, fare), fare) * 100) / 100;
};
