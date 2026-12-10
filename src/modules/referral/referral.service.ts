import { Prisma, type Referral } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { InternalError } from '../../utils/errors';
import { WalletService } from '../wallet/wallet.service';
import { WALLET_CURRENCY } from '../wallet/wallet.constant';
import {
  DAY_MS,
  REFERRAL_CONFIG_FALLBACK,
  REFERRAL_CONFIG_ID,
  SWEEP_BATCH_SIZE,
  VOID_REASON,
} from './referral.constant';
import type {
  CreateReferralInput,
  QualifyRideInput,
  ReferralProgramSettings,
  RewardOutcome,
  SweepResult,
} from './referral.interface';

/** The program's settings. Read inside the caller's transaction so one signup sees one config. */
const getSettings = async (db: TransactionClient): Promise<ReferralProgramSettings> => {
  const row = await db.referralProgramConfig.findUnique({ where: { id: REFERRAL_CONFIG_ID } });
  if (row) return row;
  return {
    ...REFERRAL_CONFIG_FALLBACK,
    referrerRewardAmount: new Prisma.Decimal(REFERRAL_CONFIG_FALLBACK.referrerRewardAmount),
    refereeRewardAmount: new Prisma.Decimal(REFERRAL_CONFIG_FALLBACK.refereeRewardAmount),
    minQualifyingFare: new Prisma.Decimal(REFERRAL_CONFIG_FALLBACK.minQualifyingFare),
  };
};

/** On, and paying somebody something. An enabled program with 0.00 on both sides pays nothing. */
const isPaying = (settings: ReferralProgramSettings): boolean =>
  settings.isEnabled &&
  (settings.referrerRewardAmount.greaterThan(0) || settings.refereeRewardAmount.greaterThan(0));

const toDecimal = (value: unknown): Prisma.Decimal => new Prisma.Decimal(String(value));

/**
 * Records that a new user signed up with someone's code. Call it in the same transaction that
 * creates the user (so the user, `referrerId` and this row exist together or not at all).
 *
 * It is recorded whether or not rewards are switched on: a person who signed up before launch can
 * still qualify later, until the window below runs out.
 */
const createForNewUser = async (
  tx: TransactionClient,
  input: CreateReferralInput,
): Promise<Referral> => {
  const settings = await getSettings(tx);
  return tx.referral.create({
    data: {
      referrerId: input.referrerId,
      refereeId: input.refereeId,
      refereeRole: input.refereeRole,
      codeUsed: input.codeUsed,
      status: 'PENDING',
      expiresAt: new Date(Date.now() + settings.qualificationWindowDays * DAY_MS),
    },
  });
};

/**
 * Stage 1, inside the ride-completion transaction: moves the referral of each new rider (and each
 * new driver) on this ride from PENDING to QUALIFIED. It only records the fact and the amounts in
 * force; no money moves here (see `reward`).
 *
 * A referral qualifies on the first ride, completed while the program is on and before it expires,
 * that:
 *   - has a final fare above zero and at least the configured minimum, and
 *   - does not have the referrer on the other side of it (a referrer driving their own referee).
 * A ride that does not qualify leaves the referral PENDING for the next one.
 *
 * Exactly once: the update is guarded on `status = PENDING`, so two rides of the same person
 * completing at the same time cannot both qualify it (the second waits for the row lock, then
 * finds it already QUALIFIED). Ride completion itself is exactly-once, so this runs once per ride.
 *
 * Returns the ids it qualified, to pass to `rewardMany` once the transaction has committed.
 */
const qualifyOnRideCompleted = async (
  tx: TransactionClient,
  input: QualifyRideInput,
): Promise<string[]> => {
  const settings = await getSettings(tx);
  if (!isPaying(settings)) return [];

  const fare = input.finalFare;
  if (fare === null || !fare.greaterThan(0) || fare.lessThan(settings.minQualifyingFare)) return [];

  const now = input.now ?? new Date();
  const candidates = await tx.referral.findMany({
    where: {
      status: 'PENDING',
      expiresAt: { gt: now },
      OR: [
        // The rider's side, unless the referrer is the driver.
        {
          refereeId: input.customerUserId,
          refereeRole: 'CUSTOMER',
          referrerId: { not: input.driverUserId },
        },
        // The driver's side, unless the referrer is the rider.
        {
          refereeId: input.driverUserId,
          refereeRole: 'DRIVER',
          referrerId: { not: input.customerUserId },
        },
      ],
    },
    select: { id: true },
  });

  const qualified: string[] = [];
  for (const { id } of candidates) {
    const result = await tx.referral.updateMany({
      where: { id, status: 'PENDING', expiresAt: { gt: now } },
      data: {
        status: 'QUALIFIED',
        qualifyingRideId: input.rideId,
        qualifiedAt: now,
        referrerRewardAmount: settings.referrerRewardAmount,
        refereeRewardAmount: settings.refereeRewardAmount,
        rewardCurrency: WALLET_CURRENCY,
      },
    });
    if (result.count === 1) qualified.push(id);
  }
  return qualified;
};

/**
 * `qualifyOnRideCompleted` for the ride-completion transaction: a problem here must never stop a
 * driver from finishing a ride. The work runs under a savepoint, so a database error is undone on its
 * own, logged, and the completion carries on. The referral stays PENDING and a later ride can still
 * qualify it.
 */
const qualifyWithoutBlocking = async (
  tx: TransactionClient,
  input: QualifyRideInput,
): Promise<string[]> => {
  await tx.$executeRaw`SAVEPOINT referral_qualify`;
  try {
    const ids = await qualifyOnRideCompleted(tx, input);
    await tx.$executeRaw`RELEASE SAVEPOINT referral_qualify`;
    return ids;
  } catch (err) {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT referral_qualify`;
    console.error(`[REFERRAL] qualifying ride ${input.rideId} failed:`, err);
    return [];
  }
};

interface LockedReferral {
  id: string;
  status: string;
  referrerId: string;
  refereeId: string;
  referrerRewardAmount: unknown;
  refereeRewardAmount: unknown;
  qualifyingRideId: string | null;
}

interface AccountRow {
  id: string;
  status: string;
  isDeleted: boolean;
}

const isActive = (row: AccountRow | undefined): boolean =>
  row !== undefined && row.status === 'ACTIVE' && !row.isDeleted;

/**
 * Stage 2: pays a QUALIFIED referral through the ledger and marks it REWARDED, all in one
 * transaction, so the credits and the status change commit together or not at all.
 *
 * Safe to call any number of times, from any number of processes:
 *   - the referral row is locked, so concurrent calls take turns, and the second finds it REWARDED;
 *   - each credit carries its own key (`referral:<id>:referrer`, `referral:<id>:referee`), so even a
 *     credit that somehow outlived a failed attempt is never applied twice.
 *
 * The amounts are the ones snapshotted when the referral qualified, not today's config. What is
 * checked now, because it may have changed since: the program is still on (the off switch stops all
 * payouts; QUALIFIED referrals wait and are paid after it is switched back on), each paid side's
 * account is still ACTIVE, and the referrer is under the cap. The last two end in VOIDED, because a
 * wait would never help.
 *
 * Referrer-side rewards are serialised per referrer (a row lock on the referrer), which is what
 * makes the cap exact when several of their referrals are paid at the same moment.
 */
const reward = async (referralId: string, options: { now?: Date } = {}): Promise<RewardOutcome> => {
  const now = options.now ?? new Date();

  return prisma.$transaction(async (tx): Promise<RewardOutcome> => {
    const [referral] = await tx.$queryRaw<LockedReferral[]>`
      SELECT "id", "status"::text AS "status", "referrerId", "refereeId",
             "referrerRewardAmount", "refereeRewardAmount", "qualifyingRideId"
      FROM "referrals" WHERE "id" = ${referralId} FOR UPDATE`;
    if (!referral) return { outcome: 'NOT_QUALIFIED' };
    if (referral.status === 'REWARDED') return { outcome: 'ALREADY_REWARDED' };
    if (referral.status !== 'QUALIFIED') return { outcome: 'NOT_QUALIFIED' };

    const settings = await getSettings(tx);
    if (!settings.isEnabled) return { outcome: 'PROGRAM_DISABLED' };

    const referrerAmount = toDecimal(referral.referrerRewardAmount);
    const refereeAmount = toDecimal(referral.refereeRewardAmount);

    const voidReferral = async (reason: string): Promise<RewardOutcome> => {
      await tx.referral.update({
        where: { id: referral.id },
        data: { status: 'VOIDED', voidReason: reason },
      });
      return { outcome: 'VOIDED', reason };
    };

    if (!referrerAmount.greaterThan(0) && !refereeAmount.greaterThan(0)) {
      return voidReferral(VOID_REASON.NOTHING_TO_PAY);
    }

    // Serialises every payout for this referrer, so the cap count below cannot be raced. NO KEY
    // UPDATE does not block the inserts that merely reference the user (new referrals, wallets).
    const accounts = await tx.$queryRaw<AccountRow[]>`
      SELECT "id", "status"::text AS "status", "isDeleted" FROM "users"
      WHERE "id" IN (${referral.referrerId}, ${referral.refereeId})
      ORDER BY "id"
      FOR NO KEY UPDATE`;
    const referrer = accounts.find((row) => row.id === referral.referrerId);
    const referee = accounts.find((row) => row.id === referral.refereeId);

    if (referrerAmount.greaterThan(0) && !isActive(referrer)) {
      return voidReferral(VOID_REASON.REFERRER_NOT_ACTIVE);
    }
    if (refereeAmount.greaterThan(0) && !isActive(referee)) {
      return voidReferral(VOID_REASON.REFEREE_NOT_ACTIVE);
    }

    const since = new Date(now.getTime() - settings.rewardCapWindowDays * DAY_MS);
    const rewardedInWindow = await tx.referral.count({
      where: { referrerId: referral.referrerId, status: 'REWARDED', rewardedAt: { gte: since } },
    });
    if (rewardedInWindow >= settings.maxRewardsPerReferrer) {
      return voidReferral(VOID_REASON.REFERRER_CAP_REACHED);
    }

    // Wallets are locked in userId order, so two payouts that touch the same two wallets can never
    // wait on each other.
    const credits = [
      { userId: referral.referrerId, side: 'referrer', amount: referrerAmount },
      { userId: referral.refereeId, side: 'referee', amount: refereeAmount },
    ]
      .filter((credit) => credit.amount.greaterThan(0))
      .sort((a, b) => (a.userId < b.userId ? -1 : 1));

    const creditedUserIds: string[] = [];
    for (const credit of credits) {
      await WalletService.postEntry(tx, {
        userId: credit.userId,
        amount: credit.amount,
        type: 'REFERRAL_REWARD',
        idempotencyKey: `referral:${referral.id}:${credit.side}`,
        referralId: referral.id,
        reference: referral.qualifyingRideId ?? undefined,
        description:
          credit.side === 'referrer' ? 'Referral reward' : 'Welcome reward for joining with a code',
      });
      creditedUserIds.push(credit.userId);
    }

    const marked = await tx.referral.updateMany({
      where: { id: referral.id, status: 'QUALIFIED' },
      data: { status: 'REWARDED', rewardedAt: now },
    });
    if (marked.count !== 1) throw new InternalError('Referral changed state while it was paid');

    return { outcome: 'REWARDED', creditedUserIds };
  });
};

/**
 * Stage 2 for the referrals a ride just qualified, after that ride's transaction committed. A
 * failure is logged and swallowed: the ride is already complete, and the referral stays QUALIFIED
 * for the next sweep to pay. Returns what happened per referral, for tests and logs.
 */
const rewardMany = async (
  referralIds: string[],
): Promise<{ id: string; outcome?: RewardOutcome['outcome']; error?: unknown }[]> => {
  const results: { id: string; outcome?: RewardOutcome['outcome']; error?: unknown }[] = [];
  for (const id of referralIds) {
    try {
      results.push({ id, outcome: (await reward(id)).outcome });
    } catch (err) {
      console.error(`[REFERRAL] paying referral ${id} failed, the sweep will retry:`, err);
      results.push({ id, error: err });
    }
  }
  return results;
};

/**
 * The safety net, run on a schedule (and safe to run at any time, from any number of processes):
 *   1. PENDING referrals past their window become EXPIRED. Always, even with the program off.
 *   2. QUALIFIED referrals that were never paid (the process died between the ride and the payout,
 *      or the payout failed) are paid now. Not while the program is off.
 */
const sweep = async (options: { now?: Date; batchSize?: number } = {}): Promise<SweepResult> => {
  const now = options.now ?? new Date();
  const result: SweepResult = {
    expired: 0,
    rewarded: 0,
    voided: 0,
    failed: 0,
    paymentsPaused: false,
  };

  const expired = await prisma.referral.updateMany({
    where: { status: 'PENDING', expiresAt: { lte: now } },
    data: { status: 'EXPIRED' },
  });
  result.expired = expired.count;

  const settings = await getSettings(prisma);
  if (!settings.isEnabled) {
    result.paymentsPaused = true;
    return result;
  }

  const waiting = await prisma.referral.findMany({
    where: { status: 'QUALIFIED' },
    orderBy: { qualifiedAt: 'asc' },
    take: options.batchSize ?? SWEEP_BATCH_SIZE,
    select: { id: true },
  });
  for (const { id } of waiting) {
    try {
      const outcome = await reward(id, { now });
      if (outcome.outcome === 'REWARDED') result.rewarded += 1;
      else if (outcome.outcome === 'VOIDED') result.voided += 1;
    } catch (err) {
      result.failed += 1;
      console.error(`[REFERRAL] sweep could not pay referral ${id}:`, err);
    }
  }
  return result;
};

export const ReferralService = {
  getSettings,
  createForNewUser,
  qualifyOnRideCompleted,
  qualifyWithoutBlocking,
  reward,
  rewardMany,
  sweep,
};
