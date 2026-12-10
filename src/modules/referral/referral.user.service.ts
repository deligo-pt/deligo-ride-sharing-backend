import type { Prisma, ReferralStatus } from '@prisma/client';
import prisma from '../../config/db';
import { NotFoundError } from '../../utils/errors';
import { buildPaginationMeta } from '../../types/api.types';
import { WALLET_CURRENCY } from '../wallet/wallet.constant';
import { DAY_MS, VOID_REASON } from './referral.constant';
import { ReferralService } from './referral.service';
import type { MyReferralList, MyReferralSummary } from './referral.interface';
import type { MyReferralListQuery } from './referral.validation';

const money = (value: Prisma.Decimal): string => value.toFixed(2);

const ALL_STATUSES: ReferralStatus[] = [
  'PENDING',
  'QUALIFIED',
  'REWARDED',
  'EXPIRED',
  'VOIDED',
  'LEGACY_NO_REWARD',
];

/**
 * What the referrer may see of the person they referred: a first name and the initial of the last
 * one. Never an email, a phone number, an id, or anything about their rides.
 */
const displayName = (
  referee: { firstName: string | null; lastName: string | null; isDeleted: boolean } | null,
): string => {
  if (!referee || referee.isDeleted) return 'Former user';
  const first = referee.firstName?.trim();
  if (!first) return 'New user';
  const last = referee.lastName?.trim();
  return last ? `${first} ${last.charAt(0).toUpperCase()}.` : first;
};

/**
 * Why a referral ended without a reward, in words a referrer may be told. Everything else (an admin
 * decision, an account that was not active) is shown as no reason at all, on purpose.
 */
const publicVoidReason = (voidReason: string | null): 'LIMIT_REACHED' | null =>
  voidReason === VOID_REASON.REFERRER_CAP_REACHED ? 'LIMIT_REACHED' : null;

/** The code to share, the program in force, and how the caller's referrals are going. */
const getMySummary = async (userId: string): Promise<MyReferralSummary> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { referralCode: true, customReferralCode: true },
  });
  if (!user) throw new NotFoundError('User');

  const settings = await ReferralService.getSettings(prisma);
  const capSince = new Date(Date.now() - settings.rewardCapWindowDays * DAY_MS);

  const [groups, earned, wallet, rewardedInWindow] = await Promise.all([
    prisma.referral.groupBy({
      by: ['status'],
      where: { referrerId: userId },
      _count: { _all: true },
    }),
    prisma.walletTransaction.aggregate({
      where: { wallet: { userId }, type: 'REFERRAL_REWARD' },
      _sum: { amount: true },
    }),
    prisma.wallet.findUnique({ where: { userId }, select: { balance: true, currency: true } }),
    prisma.referral.count({
      where: { referrerId: userId, status: 'REWARDED', rewardedAt: { gte: capSince } },
    }),
  ]);

  const counts = Object.fromEntries(ALL_STATUSES.map((status) => [status, 0])) as Record<
    ReferralStatus,
    number
  >;
  for (const group of groups) counts[group.status] = group._count._all;

  return {
    // What to show and share: the custom code if an admin assigned one, otherwise the generated one.
    referralCode: user.customReferralCode ?? user.referralCode,
    generatedCode: user.referralCode,
    customCode: user.customReferralCode,
    program: {
      isActive:
        settings.isEnabled &&
        (settings.referrerRewardAmount.greaterThan(0) ||
          settings.refereeRewardAmount.greaterThan(0)),
      currency: WALLET_CURRENCY,
      referrerRewardAmount: money(settings.referrerRewardAmount),
      refereeRewardAmount: money(settings.refereeRewardAmount),
      minQualifyingFare: money(settings.minQualifyingFare),
      qualificationWindowDays: settings.qualificationWindowDays,
      limit: {
        maxRewards: settings.maxRewardsPerReferrer,
        windowDays: settings.rewardCapWindowDays,
        used: rewardedInWindow,
      },
    },
    stats: {
      total: groups.reduce((sum, group) => sum + group._count._all, 0),
      pending: counts.PENDING,
      qualified: counts.QUALIFIED,
      rewarded: counts.REWARDED,
      expired: counts.EXPIRED,
      voided: counts.VOIDED,
      noReward: counts.LEGACY_NO_REWARD,
      totalEarned: earned._sum.amount ? money(earned._sum.amount) : '0.00',
      currency: WALLET_CURRENCY,
    },
    wallet: {
      balance: wallet ? money(wallet.balance) : '0.00',
      currency: wallet?.currency ?? WALLET_CURRENCY,
    },
  };
};

/** The people the caller referred, newest first, with only what is safe to show about them. */
const listMyReferrals = async (
  userId: string,
  query: MyReferralListQuery,
): Promise<MyReferralList> => {
  const where: Prisma.ReferralWhereInput = {
    referrerId: userId,
    ...(query.status && { status: query.status }),
  };
  const [total, rows] = await Promise.all([
    prisma.referral.count({ where }),
    prisma.referral.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: {
        id: true,
        status: true,
        refereeRole: true,
        voidReason: true,
        referrerRewardAmount: true,
        rewardCurrency: true,
        expiresAt: true,
        qualifiedAt: true,
        rewardedAt: true,
        createdAt: true,
        referee: { select: { firstName: true, lastName: true, isDeleted: true } },
      },
    }),
  ]);

  return {
    referrals: rows.map((row) => ({
      id: row.id,
      displayName: displayName(row.referee),
      role: row.refereeRole,
      status: row.status,
      statusReason: row.status === 'VOIDED' ? publicVoidReason(row.voidReason) : null,
      // What this referral earns (or earned) the referrer: known once it has qualified.
      rewardAmount:
        row.status === 'QUALIFIED' || row.status === 'REWARDED'
          ? row.referrerRewardAmount === null
            ? null
            : money(row.referrerRewardAmount)
          : null,
      currency: row.rewardCurrency ?? WALLET_CURRENCY,
      joinedAt: row.createdAt,
      // Only while it can still qualify.
      expiresAt: row.status === 'PENDING' ? row.expiresAt : null,
      qualifiedAt: row.qualifiedAt,
      rewardedAt: row.rewardedAt,
    })),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

export const ReferralUserService = { getMySummary, listMyReferrals };
