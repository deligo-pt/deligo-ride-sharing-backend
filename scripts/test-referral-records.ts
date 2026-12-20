import './helpers/isolated-redis-db';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { UserRole, UserStatus } from '@prisma/client';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { AuthService } from '../src/modules/auth/auth.service';
import { ReferralService } from '../src/modules/referral/referral.service';
import { WalletService } from '../src/modules/wallet/wallet.service';
import { purgeWalletData } from './helpers/purge-wallet-ledger';

const RUN = crypto.randomBytes(3).toString('hex').toUpperCase();
const EMAIL_PREFIX = `rr.${RUN.toLowerCase()}.`;
const PASSWORD = 'Str0ng!Passw0rd';
const DEV_OTP = '123456';
const DAY_MS = 24 * 60 * 60 * 1000;

const createdUserIds = new Set<string>();
let counter = 0;
let codeCounter = 0;
const newEmail = (tag: string): string => `${EMAIL_PREFIX}${tag}.${++counter}@deligo.test`;
const uniqueCode = (): string =>
  `DL${RUN.slice(0, 3)}${(++codeCounter).toString(36).toUpperCase().padStart(3, '0')}`;

// ---------------------------------------------------------------------------- HTTP helpers

interface ApiResult {
  status: number;
  body: { message?: string; data?: any };
}
let baseUrl = '';

const clearRateLimits = async (): Promise<void> => {
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
};
const post = async (route: string, body: unknown): Promise<ApiResult> => {
  await clearRateLimits();
  const response = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: ApiResult['body'] = {};
  try {
    parsed = text ? (JSON.parse(text) as ApiResult['body']) : {};
  } catch {
    /* not JSON */
  }
  return { status: response.status, body: parsed };
};
const expectStatus = (result: ApiResult, status: number, label: string): void =>
  assert.equal(result.status, status, `${label}: HTTP ${result.status} ${result.body.message}`);

const resetOtpLimits = (contact: string): Promise<number> =>
  redis.del(`otp:cooldown:${contact}`, `otp:hourly:${contact}`);

const customerSignup = async (email: string, referralCode?: string): Promise<string> => {
  await resetOtpLimits(email);
  const request = await post('/auth/customer/request-otp', {
    email,
    ...(referralCode === undefined ? {} : { referralCode }),
  });
  expectStatus(request, 200, 'request-otp');
  const verify = await post('/auth/customer/verify-otp', {
    authSessionId: request.body.data.authSessionId,
    otp: DEV_OTP,
    email,
  });
  expectStatus(verify, 201, 'verify-otp');
  const id = verify.body.data.user.id as string;
  createdUserIds.add(id);
  return id;
};

/** driver / operator sign-up (email + password, then the code). */
const roleSignup = async (
  kind: 'driver' | 'operator',
  referralCode: string,
  beforeVerify?: () => Promise<void>,
): Promise<string> => {
  const email = newEmail(kind);
  await resetOtpLimits(email);
  const started = await post(`/auth/${kind}/signup`, { email, password: PASSWORD, referralCode });
  expectStatus(started, 200, `${kind} signup`);
  if (beforeVerify) await beforeVerify();
  const verify = await post(`/auth/${kind}/verify-otp`, {
    authSessionId: started.body.data.authSessionId,
    otp: DEV_OTP,
    email,
  });
  expectStatus(verify, 201, `${kind} verify-otp`);
  const id = verify.body.data.user.id as string;
  createdUserIds.add(id);
  return id;
};

// ---------------------------------------------------------------------------- fixtures

const mkUser = async (
  role: UserRole = 'CUSTOMER',
  status: UserStatus = 'ACTIVE',
): Promise<{ id: string; referralCode: string }> => {
  const referralCode = uniqueCode();
  const user = await prisma.user.create({
    data: {
      email: newEmail(role.toLowerCase().replace(/_/g, '-')),
      role,
      status,
      isEmailVerified: true,
      referralCode,
    },
  });
  createdUserIds.add(user.id);
  await prisma.wallet.create({ data: { userId: user.id } });
  return { id: user.id, referralCode };
};

const mkReferral = async (referrerId: string, refereeId: string) =>
  prisma.referral.create({
    data: {
      referrerId,
      refereeId,
      codeUsed: 'DLTESTCODE',
      refereeRole: 'CUSTOMER',
      expiresAt: new Date(Date.now() + 30 * DAY_MS),
    },
  });

const referralOf = (refereeId: string) => prisma.referral.findUnique({ where: { refereeId } });

const errorText = (err: unknown): string => {
  const base = err instanceof Error ? err.message : String(err);
  const meta = (err as { meta?: unknown; cause?: unknown }) ?? {};
  return `${base} ${JSON.stringify(meta.meta ?? {})} ${String((meta.cause as Error | undefined)?.message ?? '')}`;
};
const rejects = async (
  fn: () => Promise<unknown>,
  pattern: RegExp,
  label: string,
): Promise<void> => {
  try {
    await fn();
  } catch (err) {
    assert.match(errorText(err), pattern, `${label}: wrong error: ${errorText(err).slice(0, 300)}`);
    return;
  }
  assert.fail(`${label}: expected a failure, but it succeeded`);
};

/** Runs `body` with the program config changed, and puts the original row back afterwards. */
const withConfig = async (
  data: Record<string, unknown>,
  body: () => Promise<void>,
): Promise<void> => {
  const original = await prisma.referralProgramConfig.findUniqueOrThrow({
    where: { id: 'default' },
  });
  await prisma.referralProgramConfig.update({ where: { id: 'default' }, data });
  try {
    await body();
  } finally {
    const { id, updatedAt, ...restore } = original;
    void id;
    void updatedAt;
    await prisma.referralProgramConfig.upsert({
      where: { id: 'default' },
      update: restore,
      create: { id: 'default', ...restore },
    });
  }
};

// ---------------------------------------------------------------------------- runner

const failures: string[] = [];
let passed = 0;
const section = (title: string): void => {
  process.stdout.write(`\n── ${title}\n`);
};
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  try {
    await body();
    passed += 1;
    process.stdout.write(`✅ ${name}\n`);
  } catch (err) {
    failures.push(name);
    const reason = (err instanceof Error ? err.message : String(err))
      .split('\n')
      .filter(Boolean)
      .slice(0, 3)
      .join(' | ');
    process.stdout.write(`❌ ${name}\n   ${reason}\n`);
  }
};

// ============================================================================ config

async function configTests(): Promise<void> {
  section('Program config');

  await test('the migration leaves the program off, both rewards at 0.00 (referrer-only start)', async () => {
    const row = await prisma.referralProgramConfig.findUniqueOrThrow({ where: { id: 'default' } });
    assert.equal(row.isEnabled, false);
    assert.equal(row.referrerRewardAmount.toFixed(2), '0.00');
    assert.equal(row.refereeRewardAmount.toFixed(2), '0.00');
    assert.equal(row.minQualifyingFare.toFixed(2), '0.00');
    assert.equal(row.qualificationWindowDays, 30);
    assert.equal(row.maxRewardsPerReferrer, 20);
    assert.equal(row.rewardCapWindowDays, 30);
    assert.equal(await prisma.referralProgramConfig.count(), 1);
  });

  await test('both-sided rewards are only a setting: no migration is needed to turn them on', async () => {
    await withConfig(
      { isEnabled: true, referrerRewardAmount: '5.00', refereeRewardAmount: '2.50' },
      async () => {
        const settings = await prisma.$transaction((tx) => ReferralService.getSettings(tx));
        assert.equal(settings.isEnabled, true);
        assert.equal(settings.referrerRewardAmount.toFixed(2), '5.00');
        assert.equal(settings.refereeRewardAmount.toFixed(2), '2.50');
      },
    );
    const back = await prisma.referralProgramConfig.findUniqueOrThrow({ where: { id: 'default' } });
    assert.equal(back.isEnabled, false);
    assert.equal(back.refereeRewardAmount.toFixed(2), '0.00');
  });

  await test('the config is a single row: a second one, or a bad value, is refused by the database', async () => {
    await rejects(
      () => prisma.referralProgramConfig.create({ data: { id: 'second' } }),
      /referral_program_config_singleton|check constraint/i,
      'second row',
    );
    for (const bad of [
      { referrerRewardAmount: '-0.01' },
      { refereeRewardAmount: '-1' },
      { minQualifyingFare: '-1' },
      { qualificationWindowDays: 0 },
      { rewardCapWindowDays: 0 },
      { maxRewardsPerReferrer: 0 },
    ]) {
      await rejects(
        () => prisma.referralProgramConfig.update({ where: { id: 'default' }, data: bad }),
        /referral_program_config_|check constraint/i,
        JSON.stringify(bad),
      );
    }
  });
}

// ============================================================================ signup

async function signupTests(): Promise<void> {
  section('Signup writes the Referral row');

  await test('a customer who signs up with a code (any case, padded) gets a PENDING referral', async () => {
    const referrer = await mkUser('CUSTOMER');
    const before = Date.now();
    const id = await customerSignup(newEmail('cust'), `  ${referrer.referralCode.toLowerCase()} `);
    const referral = await referralOf(id);
    assert.ok(referral, 'a Referral row');
    assert.equal(referral.referrerId, referrer.id);
    assert.equal(referral.codeUsed, referrer.referralCode);
    assert.equal(referral.refereeRole, 'CUSTOMER');
    assert.equal(referral.status, 'PENDING');
    assert.equal(referral.qualifyingRideId, null);
    assert.equal(referral.qualifiedAt, null);
    assert.equal(referral.rewardedAt, null);
    assert.equal(referral.referrerRewardAmount, null);
    assert.equal(referral.refereeRewardAmount, null);
    const expected = before + 30 * DAY_MS;
    assert.ok(Math.abs(referral.expiresAt.getTime() - expected) < 60_000, 'expires in ~30 days');
    const user = await prisma.user.findUniqueOrThrow({ where: { id } });
    assert.equal(user.referrerId, referrer.id, 'User.referrerId agrees');
  });

  await test('no code, an empty code and a blank code leave no Referral row', async () => {
    for (const code of [undefined, '', '   ']) {
      const id = await customerSignup(newEmail('none'), code);
      assert.equal(await referralOf(id), null);
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id } })).referrerId, null);
    }
  });

  await test('a driver and an operator are recorded with their own role', async () => {
    const referrer = await mkUser('CUSTOMER');
    const driverId = await roleSignup('driver', referrer.referralCode);
    const operatorId = await roleSignup('operator', referrer.referralCode.toLowerCase());
    assert.equal((await referralOf(driverId))?.refereeRole, 'DRIVER');
    assert.equal((await referralOf(driverId))?.referrerId, referrer.id);
    assert.equal((await referralOf(operatorId))?.refereeRole, 'TVDE_OPERATOR');
    assert.equal((await referralOf(operatorId))?.status, 'PENDING');
  });

  await test('a social sign-up is recorded; a refused code leaves no user and no referral', async () => {
    const referrer = await mkUser('CUSTOMER');
    const clientInfo = { userAgent: 'referral-records-test', ipAddress: '127.0.0.1' };
    const profile = (tag: string) => ({
      provider: 'GOOGLE' as const,
      providerAccountId: `google-${RUN}-${tag}`,
      email: newEmail(`social-${tag}`),
      isEmailVerified: true,
      firstName: 'Social',
      lastName: tag,
      profilePicture: null,
    });
    const ok = await AuthService.handleSocialAuth(
      profile('ok'),
      { referralCode: referrer.referralCode.toLowerCase() },
      clientInfo,
    );
    createdUserIds.add(ok.user.id);
    const referral = await referralOf(ok.user.id);
    assert.equal(referral?.referrerId, referrer.id);
    assert.equal(referral?.status, 'PENDING');

    const bad = profile('bad');
    await rejects(
      () => AuthService.handleSocialAuth(bad, { referralCode: 'DLNOSUCH' }, clientInfo),
      /Invalid referral code/,
      'unknown code',
    );
    assert.equal(await prisma.user.count({ where: { email: bad.email } }), 0);
    assert.equal(await prisma.referral.count({ where: { codeUsed: 'DLNOSUCH' } }), 0);
  });

  await test('a referrer who became ineligible before verify: the account exists, with no referral', async () => {
    const referrer = await mkUser('CUSTOMER');
    const email = newEmail('stale');
    await resetOtpLimits(email);
    const request = await post('/auth/customer/request-otp', {
      email,
      referralCode: referrer.referralCode,
    });
    expectStatus(request, 200, 'request-otp');
    await prisma.user.update({ where: { id: referrer.id }, data: { status: 'SUSPENDED' } });
    const verify = await post('/auth/customer/verify-otp', {
      authSessionId: request.body.data.authSessionId,
      otp: DEV_OTP,
      email,
    });
    expectStatus(verify, 201, 'verify-otp');
    const id = verify.body.data.user.id as string;
    createdUserIds.add(id);
    assert.equal(await referralOf(id), null);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id } })).referrerId, null);
  });

  await test('the qualification window comes from the config', async () => {
    const referrer = await mkUser('CUSTOMER');
    await withConfig({ qualificationWindowDays: 7 }, async () => {
      const before = Date.now();
      const id = await customerSignup(newEmail('window'), referrer.referralCode);
      const referral = await referralOf(id);
      assert.ok(referral);
      assert.ok(Math.abs(referral.expiresAt.getTime() - (before + 7 * DAY_MS)) < 60_000);
    });
  });

  await test('referrals are recorded while rewards are off, and with the config row missing', async () => {
    const referrer = await mkUser('CUSTOMER');
    // Off (the default): the row is still written, so launch day does not lose earlier sign-ups.
    const offId = await customerSignup(newEmail('off'), referrer.referralCode);
    assert.equal((await referralOf(offId))?.status, 'PENDING');

    const original = await prisma.referralProgramConfig.findUniqueOrThrow({
      where: { id: 'default' },
    });
    await prisma.referralProgramConfig.delete({ where: { id: 'default' } });
    try {
      const before = Date.now();
      const id = await customerSignup(newEmail('noconfig'), referrer.referralCode);
      const referral = await referralOf(id);
      assert.ok(referral, 'signup still works');
      assert.ok(Math.abs(referral.expiresAt.getTime() - (before + 30 * DAY_MS)) < 60_000);
    } finally {
      const { id, updatedAt, ...restore } = original;
      void id;
      void updatedAt;
      await prisma.referralProgramConfig.create({ data: { id: 'default', ...restore } });
    }
  });

  await test('if the referral cannot be written, the whole signup rolls back (one transaction)', async () => {
    const referrer = await mkUser('CUSTOMER');
    const email = newEmail('rollback');
    await resetOtpLimits(email);
    const request = await post('/auth/customer/request-otp', {
      email,
      referralCode: referrer.referralCode,
    });
    expectStatus(request, 200, 'request-otp');

    const original = ReferralService.createForNewUser;
    ReferralService.createForNewUser = () => Promise.reject(new Error('referral insert failed'));
    let verify: ApiResult;
    try {
      verify = await post('/auth/customer/verify-otp', {
        authSessionId: request.body.data.authSessionId,
        otp: DEV_OTP,
        email,
      });
    } finally {
      ReferralService.createForNewUser = original;
    }
    assert.ok(verify.status >= 500, `expected a server error, got ${verify.status}`);
    assert.equal(await prisma.user.count({ where: { email } }), 0, 'no user was left behind');
    assert.equal(await prisma.referral.count({ where: { referrerId: referrer.id } }), 0);
  });
}

// ============================================================================ database rules

async function databaseRuleTests(): Promise<void> {
  section('Referral rules in the database');

  await test('a person is referred once: a second referral for the same referee is refused', async () => {
    const a = await mkUser();
    const b = await mkUser();
    const referee = await mkUser();
    await mkReferral(a.id, referee.id);
    await rejects(() => mkReferral(b.id, referee.id), /refereeId|unique/i, 'second referrer');
  });

  await test('nobody can refer themselves', async () => {
    const a = await mkUser();
    await rejects(() => mkReferral(a.id, a.id), /referrals_not_self|check constraint/i, 'self');
  });

  await test('an unknown status is refused', async () => {
    const a = await mkUser();
    const b = await mkUser();
    await rejects(
      () =>
        prisma.$executeRaw`INSERT INTO "referrals" ("id","referrerId","refereeId","codeUsed","refereeRole","status","expiresAt","updatedAt") VALUES (${crypto.randomUUID()}, ${a.id}, ${b.id}, 'X', 'CUSTOMER', 'DONE', now(), now())`,
      /ReferralStatus|enum|invalid input/i,
      'bad status',
    );
  });

  await test('deleting a referee deletes its referral; the referrer is untouched', async () => {
    const referrer = await mkUser();
    const referee = await mkUser();
    const referral = await mkReferral(referrer.id, referee.id);
    await prisma.wallet.deleteMany({ where: { userId: referee.id } });
    await prisma.user.delete({ where: { id: referee.id } });
    createdUserIds.delete(referee.id);
    assert.equal(await prisma.referral.count({ where: { id: referral.id } }), 0);
    assert.equal(await prisma.user.count({ where: { id: referrer.id } }), 1);
  });
}

// ============================================================================ ledger link

async function ledgerLinkTests(): Promise<void> {
  section('Ledger entries linked to a referral');

  const post_ = (input: Parameters<typeof WalletService.postEntry>[1]) =>
    prisma.$transaction((tx) => WalletService.postEntry(tx, input));
  const key = (name: string): string => `${RUN}:rr:${name}`;

  await test('a REFERRAL_REWARD entry carries its referralId, and a retry returns it unchanged', async () => {
    const referrer = await mkUser();
    const referee = await mkUser();
    const referral = await mkReferral(referrer.id, referee.id);
    const input = {
      userId: referrer.id,
      amount: '5.00',
      type: 'REFERRAL_REWARD' as const,
      idempotencyKey: key('reward'),
      referralId: referral.id,
    };
    const first = await post_(input);
    assert.equal(first.applied, true);
    const again = await post_(input);
    assert.equal(again.applied, false);
    assert.equal(again.transactionId, first.transactionId);

    const row = await prisma.walletTransaction.findUniqueOrThrow({
      where: { id: first.transactionId },
    });
    assert.equal(row.referralId, referral.id);
    assert.equal(row.type, 'REFERRAL_REWARD');
    assert.equal(
      (await prisma.wallet.findUniqueOrThrow({ where: { userId: referrer.id } })).balance.toFixed(
        2,
      ),
      '5.00',
    );
  });

  await test('a referral reward without a referralId is refused by the service and by the database', async () => {
    const user = await mkUser();
    await rejects(
      () =>
        post_({
          userId: user.id,
          amount: '1.00',
          type: 'REFERRAL_REWARD',
          idempotencyKey: key('no-referral'),
        }),
      /needs the referralId/,
      'service',
    );
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: user.id } });
    await rejects(
      () =>
        prisma.$executeRaw`INSERT INTO "wallet_transactions" ("id","walletId","amount","type") VALUES (${crypto.randomUUID()}, ${wallet.id}, 1, 'REFERRAL_REWARD')`,
      /wallet_transactions_reward_has_referral|check constraint/i,
      'database',
    );
    assert.equal(await prisma.walletTransaction.count({ where: { walletId: wallet.id } }), 0);
  });

  await test('the same key for another referral or another type is a bug and is refused', async () => {
    const referrer = await mkUser();
    const r1 = await mkReferral(referrer.id, (await mkUser()).id);
    const r2 = await mkReferral(referrer.id, (await mkUser()).id);
    const base = {
      userId: referrer.id,
      amount: '3.00',
      idempotencyKey: key('mismatch'),
    };
    await post_({ ...base, type: 'REFERRAL_REWARD', referralId: r1.id });
    await rejects(
      () => post_({ ...base, type: 'REFERRAL_REWARD', referralId: r2.id }),
      /different entry/,
      'other referral',
    );
    await rejects(() => post_({ ...base, type: 'ADJUSTMENT' }), /different entry/, 'other type');
    await rejects(
      () => post_({ ...base, type: 'ADJUSTMENT', referralId: r1.id }),
      /different entry/,
      'other type, same referral',
    );
  });

  await test('a referralId that does not exist is refused', async () => {
    const user = await mkUser();
    await rejects(
      () =>
        post_({
          userId: user.id,
          amount: '1.00',
          type: 'REFERRAL_REWARD',
          idempotencyKey: key('ghost'),
          referralId: crypto.randomUUID(),
        }),
      /wallet_transactions_referralId_fkey|foreign key/i,
      'unknown referral',
    );
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: user.id } });
    assert.equal(wallet.balance.toFixed(2), '0.00', 'the failed entry moved nothing');
  });

  await test('a referral that has been paid cannot be deleted', async () => {
    const referrer = await mkUser();
    const referee = await mkUser();
    const referral = await mkReferral(referrer.id, referee.id);
    await post_({
      userId: referrer.id,
      amount: '2.00',
      type: 'REFERRAL_REWARD',
      idempotencyKey: key('paid'),
      referralId: referral.id,
    });
    await rejects(
      () => prisma.referral.delete({ where: { id: referral.id } }),
      /./,
      'delete referral',
    );
    await rejects(() => prisma.user.delete({ where: { id: referee.id } }), /./, 'delete referee');
    assert.equal(await prisma.referral.count({ where: { id: referral.id } }), 1);
  });

  await test('an adjustment may point at a referral too (a later clawback), and balances still reconcile', async () => {
    const referrer = await mkUser();
    const referral = await mkReferral(referrer.id, (await mkUser()).id);
    await post_({
      userId: referrer.id,
      amount: '4.00',
      type: 'REFERRAL_REWARD',
      idempotencyKey: key('claw-1'),
      referralId: referral.id,
    });
    await post_({
      userId: referrer.id,
      amount: '-4.00',
      type: 'ADJUSTMENT',
      idempotencyKey: key('claw-2'),
      referralId: referral.id,
    });
    assert.equal(await prisma.walletTransaction.count({ where: { referralId: referral.id } }), 2);
    const mismatches = await WalletService.findLedgerMismatches(prisma);
    assert.deepEqual(
      mismatches.filter((m) => createdUserIds.has(m.userId)),
      [],
    );
  });
}

// ============================================================================ consistency

async function consistencyTests(): Promise<void> {
  section('Consistency');

  await test('every user this run signed up with a code has a matching referral, and vice versa', async () => {
    const ids = [...createdUserIds];
    const users = await prisma.user.findMany({
      where: { id: { in: ids }, referrerId: { not: null } },
      select: { id: true, referrerId: true },
    });
    assert.ok(users.length >= 5, 'the signup tests created attributed users');
    for (const user of users) {
      const referral = await referralOf(user.id);
      assert.ok(referral, `user ${user.id} has referrerId but no referral`);
      assert.equal(referral.referrerId, user.referrerId);
    }
    // Referrals written by mkReferral (code DLTESTCODE) have no signup behind them; the rest do.
    const signedUp = await prisma.referral.findMany({
      where: { refereeId: { in: ids }, codeUsed: { not: 'DLTESTCODE' } },
      include: { referee: { select: { referrerId: true } } },
    });
    for (const referral of signedUp) assert.equal(referral.referee.referrerId, referral.referrerId);
  });

  await test('no admin was ever recorded as a referee', async () => {
    const rows = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM "referrals" r JOIN "users" u ON u."id" = r."refereeId"
      WHERE u."role" IN ('ADMIN', 'SUPER_ADMIN')`;
    assert.equal(Number(rows[0].n), 0);
  });
}

// ============================================================================ run

async function cleanup(): Promise<void> {
  const users = await prisma.user.findMany({
    where: { OR: [{ email: { startsWith: EMAIL_PREFIX } }, { id: { in: [...createdUserIds] } }] },
    select: { id: true },
  });
  const all = [...new Set([...users.map((u) => u.id), ...createdUserIds])];
  // Ledger rows, then the referrals they point at, restrict deleting what they belong to.
  await purgeWalletData(prisma, all);
  await prisma.walletTransaction.deleteMany({
    where: { referral: { OR: [{ referrerId: { in: all } }, { refereeId: { in: all } }] } },
  });
  await prisma.user.updateMany({ where: { id: { in: all } }, data: { referrerId: null } });
  await prisma.driverProfile.deleteMany({ where: { userId: { in: all } } });
  await prisma.tvdeOperator.deleteMany({ where: { userId: { in: all } } });
  await prisma.user.deleteMany({ where: { id: { in: all } } });
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
}

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api/v1`;

  try {
    await configTests();
    await signupTests();
    await databaseRuleTests();
    await ledgerLinkTests();
    await consistencyTests();
  } finally {
    await cleanup();
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

run()
  .then(() => {
    process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
    process.exit(failures.length === 0 ? 0 : 1);
  })
  .catch((err: unknown) => {
    console.error('\n❌ Referral record tests could not run:', err);
    process.exit(1);
  });
