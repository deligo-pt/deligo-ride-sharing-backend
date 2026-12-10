import { Prisma, type ReferralProgramConfig, type UserRole } from '@prisma/client';
import prisma from '../../config/db';
import { AppError, BadRequestError, NotFoundError } from '../../utils/errors';
import { isAdminRole } from '../../utils/roles';
import { buildPaginationMeta } from '../../types/api.types';
import { ADMIN_VOID_REASON, REFERRAL_CONFIG_ID } from './referral.constant';
import type {
  AdminReferralDetail,
  AdminReferralList,
  AdminReferralView,
  CustomCodeView,
  ReferralConfigView,
  VoidReferralResult,
} from './referral.interface';
import type {
  AdminReferralListQuery,
  SetCustomCodeInput,
  UpdateReferralConfigInput,
  VoidReferralInput,
} from './referral.validation';

const money = (value: Prisma.Decimal | null): string | null =>
  value === null ? null : value.toFixed(2);

const PERSON = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  role: true,
  status: true,
} as const;

// ------------------------------------------------------------------ referrals: list, detail, void

const toAdminReferral = (
  row: Prisma.ReferralGetPayload<{
    include: { referrer: { select: typeof PERSON }; referee: { select: typeof PERSON } };
  }>,
): AdminReferralView => ({
  id: row.id,
  status: row.status,
  voidReason: row.voidReason,
  codeUsed: row.codeUsed,
  refereeRole: row.refereeRole,
  referrer: row.referrer,
  referee: row.referee,
  qualifyingRideId: row.qualifyingRideId,
  referrerRewardAmount: money(row.referrerRewardAmount),
  refereeRewardAmount: money(row.refereeRewardAmount),
  rewardCurrency: row.rewardCurrency,
  expiresAt: row.expiresAt,
  qualifiedAt: row.qualifiedAt,
  rewardedAt: row.rewardedAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const listReferrals = async (query: AdminReferralListQuery): Promise<AdminReferralList> => {
  const where: Prisma.ReferralWhereInput = {
    ...(query.status && { status: query.status }),
    ...(query.refereeRole && { refereeRole: query.refereeRole }),
    ...(query.referrerId && { referrerId: query.referrerId }),
    ...(query.refereeId && { refereeId: query.refereeId }),
    ...((query.createdFrom || query.createdTo) && {
      createdAt: {
        ...(query.createdFrom && { gte: query.createdFrom }),
        ...(query.createdTo && { lte: query.createdTo }),
      },
    }),
    ...(query.search && {
      OR: [
        { codeUsed: query.search.toUpperCase() },
        { referrer: { email: { contains: query.search, mode: 'insensitive' } } },
        { referee: { email: { contains: query.search, mode: 'insensitive' } } },
      ],
    }),
  };

  const [total, rows] = await Promise.all([
    prisma.referral.count({ where }),
    prisma.referral.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      include: { referrer: { select: PERSON }, referee: { select: PERSON } },
    }),
  ]);

  return {
    referrals: rows.map(toAdminReferral),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

/** One referral with the ledger entries it produced and the admin actions taken on it. */
const getReferral = async (id: string): Promise<AdminReferralDetail> => {
  const row = await prisma.referral.findUnique({
    where: { id },
    include: {
      referrer: { select: PERSON },
      referee: { select: PERSON },
      walletTransactions: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          type: true,
          amount: true,
          currency: true,
          balanceAfter: true,
          idempotencyKey: true,
          createdAt: true,
          wallet: { select: { userId: true } },
        },
      },
    },
  });
  if (!row) throw new NotFoundError('Referral');

  const events = await prisma.referralAdminEvent.findMany({
    where: { referralId: id },
    orderBy: { createdAt: 'asc' },
    select: { id: true, action: true, actorId: true, details: true, createdAt: true },
  });

  const { walletTransactions, ...referral } = row;
  return {
    ...toAdminReferral(referral),
    walletTransactions: walletTransactions.map((entry) => ({
      id: entry.id,
      userId: entry.wallet.userId,
      type: entry.type,
      amount: entry.amount.toFixed(2),
      currency: entry.currency,
      balanceAfter: money(entry.balanceAfter),
      idempotencyKey: entry.idempotencyKey,
      createdAt: entry.createdAt,
    })),
    adminEvents: events,
  };
};

/**
 * Cancels a referral that has not been paid. Only PENDING and QUALIFIED referrals can be voided:
 * a paid reward is a ledger entry, and taking money back is a separate, deliberate adjustment.
 *
 * The row is locked first, the same lock the payout takes, so a void and a payout of the same
 * referral cannot both win: whichever comes second sees the other's result.
 */
const voidReferral = async (
  actorId: string,
  id: string,
  input: VoidReferralInput,
): Promise<VoidReferralResult> =>
  prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ id: string; status: string }[]>`
      SELECT "id", "status"::text AS "status" FROM "referrals" WHERE "id" = ${id} FOR UPDATE`;
    if (!row) throw new NotFoundError('Referral');
    if (row.status !== 'PENDING' && row.status !== 'QUALIFIED') {
      throw new AppError(
        `Only a pending or qualified referral can be voided (this one is ${row.status}).`,
        409,
        'REFERRAL_NOT_VOIDABLE',
      );
    }

    await tx.referral.update({
      where: { id },
      data: { status: 'VOIDED', voidReason: ADMIN_VOID_REASON },
    });
    await tx.referralAdminEvent.create({
      data: {
        action: 'REFERRAL_VOIDED',
        actorId,
        referralId: id,
        details: { reason: input.reason, previousStatus: row.status },
      },
    });
    return { id, status: 'VOIDED' as const, previousStatus: row.status };
  });

// ------------------------------------------------------------------ program config

const serializeConfig = (row: ReferralProgramConfig): ReferralConfigView => ({
  isEnabled: row.isEnabled,
  referrerRewardAmount: row.referrerRewardAmount.toFixed(2),
  refereeRewardAmount: row.refereeRewardAmount.toFixed(2),
  minQualifyingFare: row.minQualifyingFare.toFixed(2),
  qualificationWindowDays: row.qualificationWindowDays,
  maxRewardsPerReferrer: row.maxRewardsPerReferrer,
  rewardCapWindowDays: row.rewardCapWindowDays,
  currency: 'EUR',
  updatedAt: row.updatedAt,
});

const CONFIG_FIELDS = [
  'isEnabled',
  'referrerRewardAmount',
  'refereeRewardAmount',
  'minQualifyingFare',
  'qualificationWindowDays',
  'maxRewardsPerReferrer',
  'rewardCapWindowDays',
] as const;

const getConfig = async (): Promise<ReferralConfigView> => {
  const row = await prisma.referralProgramConfig.findUnique({ where: { id: REFERRAL_CONFIG_ID } });
  if (!row) throw new NotFoundError('Referral program config');
  return serializeConfig(row);
};

/**
 * Changes only the settings sent. It takes effect for what happens next: a referral that already
 * qualified is paid the amounts it qualified with, and the window applies to new sign-ups. The row
 * is locked, so two admins editing at once get one consistent result, and the combined settings are
 * what is validated.
 */
const updateConfig = async (
  actorId: string,
  input: UpdateReferralConfigInput,
): Promise<ReferralConfigView> =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO "referral_program_config" ("id", "updatedAt")
      VALUES (${REFERRAL_CONFIG_ID}, now()) ON CONFLICT ("id") DO NOTHING`;
    await tx.$queryRaw`
      SELECT "id" FROM "referral_program_config" WHERE "id" = ${REFERRAL_CONFIG_ID} FOR UPDATE`;
    const current = await tx.referralProgramConfig.findUniqueOrThrow({
      where: { id: REFERRAL_CONFIG_ID },
    });

    const next = { ...serializeConfig(current), ...stripUndefined(input) };
    if (
      next.isEnabled &&
      Number(next.referrerRewardAmount) === 0 &&
      Number(next.refereeRewardAmount) === 0
    ) {
      throw new BadRequestError(
        'A program that is switched on must pay something: set a reward above 0.00, or keep it switched off.',
        undefined,
        'REFERRAL_NOTHING_TO_PAY',
      );
    }

    const before = serializeConfig(current);
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const field of CONFIG_FIELDS) {
      if (input[field] !== undefined && input[field] !== before[field]) {
        changes[field] = { from: before[field], to: input[field] };
      }
    }
    if (Object.keys(changes).length === 0) return before;

    const updated = await tx.referralProgramConfig.update({
      where: { id: REFERRAL_CONFIG_ID },
      data: Object.fromEntries(Object.entries(changes).map(([field, { to }]) => [field, to])),
    });
    await tx.referralAdminEvent.create({
      data: { action: 'CONFIG_UPDATED', actorId, details: { changes } as Prisma.InputJsonValue },
    });
    return serializeConfig(updated);
  });

const stripUndefined = <T extends object>(value: T): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;

// ------------------------------------------------------------------ custom (vanity) codes

interface CodeHolderRow {
  id: string;
  role: UserRole;
  referralCode: string;
  customReferralCode: string | null;
  isDeleted: boolean;
}

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

/**
 * Gives a user a custom referral code, or removes it (`code: null`). Their generated code keeps
 * working either way, so a link that was already shared never breaks. The code is unique across
 * all users (the database enforces it, so two admins racing for one code get one winner and a 409).
 *
 * Removing a code is allowed even for a deleted account, so a code can be freed; setting one is not.
 */
const setCustomCode = async (
  actorId: string,
  userId: string,
  input: SetCustomCodeInput,
): Promise<CustomCodeView> => {
  try {
    return await prisma.$transaction(async (tx) => {
      const [user] = await tx.$queryRaw<CodeHolderRow[]>`
        SELECT "id", "role"::text AS "role", "referralCode", "customReferralCode", "isDeleted"
        FROM "users" WHERE "id" = ${userId} FOR UPDATE`;
      if (!user) throw new NotFoundError('User');

      const view = (custom: string | null): CustomCodeView => ({
        userId: user.id,
        referralCode: user.referralCode,
        customReferralCode: custom,
        shareableCode: custom ?? user.referralCode,
      });

      if (input.code === user.customReferralCode) return view(user.customReferralCode);

      if (input.code !== null) {
        if (user.isDeleted) throw new NotFoundError('User');
        if (isAdminRole(user.role)) {
          throw new BadRequestError(
            'Admin accounts cannot have a referral code.',
            undefined,
            'REFERRAL_CODE_NOT_ALLOWED_FOR_ROLE',
          );
        }
      }

      await tx.user.updateMany({
        where: { id: userId, isDeleted: user.isDeleted },
        data: { customReferralCode: input.code },
      });
      await tx.referralAdminEvent.create({
        data: {
          action: input.code === null ? 'CUSTOM_CODE_CLEARED' : 'CUSTOM_CODE_SET',
          actorId,
          targetUserId: userId,
          details: { previous: user.customReferralCode, next: input.code },
        },
      });
      return view(input.code);
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new AppError('That referral code is already taken.', 409, 'REFERRAL_CODE_TAKEN');
    }
    throw err;
  }
};

export const ReferralAdminService = {
  listReferrals,
  getReferral,
  voidReferral,
  getConfig,
  updateConfig,
  setCustomCode,
};
