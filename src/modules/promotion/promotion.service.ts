import prisma, { type TransactionClient } from '../../config/db';
import type {
  CreatePromoCodeDto,
  ValidatePromoCodeDto,
  ListPromotionsQuery,
  DeactivatePromotionInput,
} from './promotion.validation';
import { BadRequestError, NotFoundError } from '../../utils/errors';
import { buildPaginationMeta } from '../../types/api.types';
import type { RedeemPromoParams, ValidatePromoResult } from './promotion.interface';
import { PROMO_ALREADY_USED_MESSAGE } from './promotion.constant';
import { calculatePromoDiscount, getPromoUnavailableReason } from './promotion.util';

const createPromoCode = async (dto: CreatePromoCodeDto) => {
  return prisma.promoCode.create({
    data: {
      code: dto.code,
      discountType: dto.discountType,
      discountValue: dto.discountValue,
      maxDiscountCap: dto.maxDiscountCap ?? null,
      minRideValue: dto.minRideValue,
      maxGlobalUses: dto.maxGlobalUses,
      validFrom: dto.validFrom,
      validUntil: dto.validUntil,
      isActive: dto.isActive,
    },
  });
};

const hasUserRedeemed = async (userId: string, promoCodeId: string): Promise<boolean> => {
  const usage = await prisma.promoUsage.findFirst({
    where: { promoCodeId, userId },
    select: { id: true },
  });
  return usage !== null;
};

/**
 * Records one redemption inside the caller's transaction.
 *
 * Order matters: the conditional increment row-locks the promo until commit, so concurrent
 * redemptions of the same code run one at a time and the per-user check that follows cannot race.
 */
const redeemPromoForRide = async (
  tx: TransactionClient,
  { promoCodeId, maxGlobalUses, userId, rideId, discountAmount }: RedeemPromoParams,
): Promise<void> => {
  const claimed = await tx.promoCode.updateMany({
    where: { id: promoCodeId, isActive: true, currentUses: { lt: maxGlobalUses } },
    data: { currentUses: { increment: 1 } },
  });

  if (claimed.count === 0) {
    throw new BadRequestError('This promo code is no longer available');
  }

  const usage = await tx.promoUsage.findFirst({
    where: { promoCodeId, userId },
    select: { id: true },
  });

  if (usage) {
    throw new BadRequestError(PROMO_ALREADY_USED_MESSAGE);
  }

  await tx.promoUsage.create({
    data: { promoCodeId, userId, rideId, discountApplied: discountAmount },
  });
};

/** Gives a redemption back when its ride is cancelled. Does nothing if the ride had none. */
const releaseRidePromo = async (tx: TransactionClient, rideId: string): Promise<void> => {
  const usage = await tx.promoUsage.findFirst({
    where: { rideId },
    select: { id: true, promoCodeId: true },
  });

  if (!usage) return;

  const removed = await tx.promoUsage.deleteMany({ where: { id: usage.id } });

  if (removed.count > 0) {
    await tx.promoCode.updateMany({
      where: { id: usage.promoCodeId, currentUses: { gt: 0 } },
      data: { currentUses: { decrement: 1 } },
    });
  }
};

const validatePromoCode = async (
  userId: string,
  dto: ValidatePromoCodeDto,
): Promise<ValidatePromoResult> => {
  const promo = await prisma.promoCode.findUnique({
    where: { code: dto.code },
  });

  const unavailableReason = getPromoUnavailableReason(promo);
  if (!promo || unavailableReason) {
    throw new BadRequestError(unavailableReason ?? 'Invalid or inactive promo code');
  }

  if (dto.estimatedFare < promo.minRideValue) {
    throw new BadRequestError(
      'Your estimated fare does not meet the minimum required for this promo code',
    );
  }

  if (await hasUserRedeemed(userId, promo.id)) {
    throw new BadRequestError(PROMO_ALREADY_USED_MESSAGE);
  }

  const discountAmount = calculatePromoDiscount(promo, dto.estimatedFare);

  const finalEstimatedFare = parseFloat((dto.estimatedFare - discountAmount).toFixed(2));

  return {
    discountAmount,
    finalEstimatedFare,
    promoCodeId: promo.id,
  };
};

const listPromotions = async (query: ListPromotionsQuery) => {
  const { page, limit } = query;
  const skip = (page - 1) * limit;

  const [promotions, total] = await prisma.$transaction([
    prisma.promoCode.findMany({
      skip,
      take: limit,
      orderBy: { createdAt: 'desc' },
    }),
    prisma.promoCode.count(),
  ]);

  return { promotions, meta: buildPaginationMeta(total, page, limit) };
};

const updatePromotionStatus = async (id: string, payload: DeactivatePromotionInput) => {
  const promo = await prisma.promoCode.findUnique({ where: { id } });

  if (!promo) {
    throw new NotFoundError('PromoCode');
  }

  return prisma.promoCode.update({
    where: { id },
    data: { isActive: payload.isActive },
  });
};

export const PromotionService = {
  createPromoCode,
  validatePromoCode,
  hasUserRedeemed,
  redeemPromoForRide,
  releaseRidePromo,
  listPromotions,
  updatePromotionStatus,
};
