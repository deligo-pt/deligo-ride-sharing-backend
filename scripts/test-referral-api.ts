/**
 * Referral and wallet APIs (Step 4), over real HTTP with real sign-ins: a user's own referrals and
 * wallet, the admin list / detail / void, the program settings, and custom (vanity) referral codes,
 * including using one at sign-up.
 *
 * Needs a LOCAL database (name starting with "throwaway") and Redis and NODE_ENV=development.
 * Run with `pnpm run test:referral-api`. It removes what it creates and restores the program config.
 */
import './helpers/isolated-redis-db';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import http from 'node:http';
import { Prisma, type ReferralStatus, type UserRole, type UserStatus } from '@prisma/client';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { AuthService } from '../src/modules/auth/auth.service';
import { ReferralService } from '../src/modules/referral/referral.service';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { withAdminMfa } from './helpers/admin-mfa';
import { purgeWalletData } from './helpers/purge-wallet-ledger';

const RUN = crypto.randomBytes(3).toString('hex').toUpperCase();
const EMAIL_PREFIX = `ra.${RUN.toLowerCase()}.`;
const PASSWORD = 'Str0ng!Passw0rd';
const DEV_OTP = '123456';
const DAY_MS = 24 * 60 * 60 * 1000;

const createdUserIds = new Set<string>();
let counter = 0;
const newEmail = (tag: string): string => `${EMAIL_PREFIX}${tag}.${++counter}@deligo.test`;
const uniqueCode = (): string => `RA${RUN.slice(0, 3)}${(++counter).toString(36).toUpperCase()}`;
/** A custom code no other run or test uses. */
const vanity = (tag: string): string => `V${RUN}${tag}`.slice(0, 20);

// ---------------------------------------------------------------------------- HTTP

interface Res {
  status: number;
  body: { message?: string; code?: string; data?: any; meta?: any };
}
let baseUrl = '';

const call = async (method: string, path: string, token?: string, body?: unknown): Promise<Res> => {
  const limiterKeys = await redis.keys('rl:*');
  if (limiterKeys.length > 0) await redis.del(...limiterKeys);
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: Res['body'] = {};
  try {
    parsed = text ? (JSON.parse(text) as Res['body']) : {};
  } catch {
    /* not JSON */
  }
  return { status: response.status, body: parsed };
};
const status = (res: Res, expected: number, label: string): Res => {
  assert.equal(
    res.status,
    expected,
    `${label}: HTTP ${res.status} ${res.body.code} ${res.body.message}`,
  );
  return res;
};

// ---------------------------------------------------------------------------- people

interface Person {
  id: string;
  email: string;
  token: string;
  referralCode: string;
}

/** A customer who signs up through the real OTP flow, optionally with someone's code. */
const signupCustomer = async (referralCode?: string, name?: [string, string]): Promise<Person> => {
  const email = newEmail('cust');
  await redis.del(`otp:cooldown:${email}`, `otp:hourly:${email}`);
  const request = status(
    await call('POST', '/auth/customer/request-otp', undefined, {
      email,
      ...(referralCode === undefined ? {} : { referralCode }),
    }),
    200,
    'request-otp',
  );
  const verify = status(
    await call('POST', '/auth/customer/verify-otp', undefined, {
      authSessionId: request.body.data.authSessionId,
      otp: DEV_OTP,
      email,
    }),
    201,
    'verify-otp',
  );
  const id = verify.body.data.user.id as string;
  createdUserIds.add(id);
  if (name)
    await prisma.user.update({ where: { id }, data: { firstName: name[0], lastName: name[1] } });
  return {
    id,
    email,
    token: verify.body.data.tokens.accessToken as string,
    referralCode: verify.body.data.user.referralCode as string,
  };
};

/** An account with a password (admin, driver), signed in through its portal. */
const passwordUser = async (role: UserRole, loginPath: string): Promise<Person> => {
  const email = newEmail(role.toLowerCase());
  const user = await prisma.user.create({
    data: {
      email,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: uniqueCode(),
    },
  });
  createdUserIds.add(user.id);
  await prisma.account.create({
    data: {
      userId: user.id,
      provider: 'CREDENTIALS',
      providerAccountId: user.id,
      email,
      passwordHash: await bcrypt.hash(PASSWORD, 10),
    },
  });
  const login = status(
    await withAdminMfa(
      email,
      () => call('POST', loginPath, undefined, { email, password: PASSWORD }),
      (result) => result.body?.data,
      (body) => call('POST', '/auth/login/mfa', undefined, body),
    ),
    200,
    `${role} login`,
  );
  return {
    id: user.id,
    email,
    token: login.body.data.tokens.accessToken,
    referralCode: user.referralCode,
  };
};

const mkUser = async (
  role: UserRole = 'CUSTOMER',
  userStatus: UserStatus = 'ACTIVE',
): Promise<{ id: string; referralCode: string }> => {
  const referralCode = uniqueCode();
  const user = await prisma.user.create({
    data: { email: newEmail('db'), role, status: userStatus, isEmailVerified: true, referralCode },
  });
  createdUserIds.add(user.id);
  return { id: user.id, referralCode };
};

const mkReferral = (
  referrerId: string,
  refereeId: string,
  options: { status?: ReferralStatus; role?: UserRole; codeUsed?: string; createdAt?: Date } = {},
) =>
  prisma.referral.create({
    data: {
      referrerId,
      refereeId,
      codeUsed: options.codeUsed ?? 'RATESTCODE',
      refereeRole: options.role ?? 'CUSTOMER',
      status: options.status ?? 'PENDING',
      ...(options.createdAt && { createdAt: options.createdAt }),
      expiresAt: new Date(Date.now() + 30 * DAY_MS),
      ...(options.status === 'VOIDED' && { voidReason: 'REFERRER_CAP_REACHED' }),
    },
  });

const mkQualified = (referrerId: string, refereeId: string, referrer = '5.00', referee = '0.00') =>
  prisma.referral.create({
    data: {
      referrerId,
      refereeId,
      codeUsed: 'RATESTCODE',
      refereeRole: 'CUSTOMER',
      status: 'QUALIFIED',
      expiresAt: new Date(Date.now() + 30 * DAY_MS),
      qualifiedAt: new Date(),
      referrerRewardAmount: referrer,
      refereeRewardAmount: referee,
      rewardCurrency: 'EUR',
    },
  });

// ---------------------------------------------------------------------------- config helpers

const PAYING = {
  isEnabled: true,
  referrerRewardAmount: '5.00',
  refereeRewardAmount: '0.00',
  minQualifyingFare: '0.00',
  qualificationWindowDays: 30,
  maxRewardsPerReferrer: 20,
  rewardCapWindowDays: 30,
};
let originalConfig: Record<string, unknown> | null = null;
const resetConfig = async (data: Record<string, unknown> = {}): Promise<void> => {
  assert.ok(originalConfig);
  await prisma.referralProgramConfig.update({
    where: { id: 'default' },
    data: { ...originalConfig, ...data },
  });
};

const errorText = (err: unknown): string => {
  const base = err instanceof Error ? err.message : String(err);
  const meta = (err as { meta?: unknown; cause?: unknown }) ?? {};
  return `${base} ${JSON.stringify(meta.meta ?? {})} ${String((meta.cause as Error | undefined)?.message ?? '')}`;
};

// ---------------------------------------------------------------------------- runner

const failures: string[] = [];
let passed = 0;
const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn();
    passed += 1;
    process.stdout.write(`✅ ${name}\n`);
  } catch (err) {
    failures.push(name);
    process.stdout.write(`❌ ${name}\n   ${errorText(err).slice(0, 700)}\n`);
  }
};

let admin: Person;
let admin2: Person;
let driver: Person;

// ============================================================================ access

async function accessTests(): Promise<void> {
  process.stdout.write('\n— Who may call what\n');
  const customer = await signupCustomer();

  await test('every endpoint needs a sign-in', async () => {
    for (const [method, path] of [
      ['GET', '/referrals/me'],
      ['GET', '/referrals/me/list'],
      ['GET', '/wallet/me'],
      ['GET', '/wallet/me/transactions'],
      ['GET', '/admin/referrals'],
      ['GET', '/admin/referrals/config'],
      ['PATCH', '/admin/referrals/config'],
      ['GET', '/admin/referrals/some-id'],
      ['PATCH', '/admin/referrals/some-id/void'],
      ['PATCH', '/admin/users/some-id/referral-code'],
    ]) {
      assert.equal((await call(method, path)).status, 401, `${method} ${path}`);
    }
  });

  await test('admin routes refuse customers and drivers; user routes refuse admins', async () => {
    for (const person of [customer, driver]) {
      for (const [method, path, body] of [
        ['GET', '/admin/referrals', undefined],
        ['GET', '/admin/referrals/config', undefined],
        ['PATCH', '/admin/referrals/config', { isEnabled: false }],
        ['GET', '/admin/referrals/x', undefined],
        ['PATCH', '/admin/referrals/x/void', { reason: 'nope nope' }],
        ['PATCH', `/admin/users/${customer.id}/referral-code`, { code: null }],
      ] as const) {
        assert.equal(
          (await call(method, path, person.token, body)).status,
          403,
          `${method} ${path}`,
        );
      }
    }
    for (const path of [
      '/referrals/me',
      '/referrals/me/list',
      '/wallet/me',
      '/wallet/me/transactions',
    ]) {
      assert.equal((await call('GET', path, admin.token)).status, 403, path);
    }
  });

  await test('customers and drivers can use the user routes', async () => {
    for (const person of [customer, driver]) {
      for (const path of [
        '/referrals/me',
        '/referrals/me/list',
        '/wallet/me',
        '/wallet/me/transactions',
      ]) {
        status(await call('GET', path, person.token), 200, path);
      }
    }
  });
}

// ============================================================================ user: referrals

async function userReferralTests(): Promise<void> {
  process.stdout.write('\n— GET /referrals/me and /referrals/me/list\n');

  await test('the summary: code, program in force, empty stats, zero wallet', async () => {
    const me = await signupCustomer();
    const res = status(await call('GET', '/referrals/me', me.token), 200, 'summary');
    const data = res.body.data;
    assert.equal(data.referralCode, me.referralCode);
    assert.equal(data.generatedCode, me.referralCode);
    assert.equal(data.customCode, null);
    assert.equal(data.program.isActive, false, 'the program is off by default');
    assert.equal(data.program.currency, 'EUR');
    assert.equal(data.program.referrerRewardAmount, '0.00');
    assert.equal(data.program.qualificationWindowDays, 30);
    assert.deepEqual(data.stats, {
      total: 0,
      pending: 0,
      qualified: 0,
      rewarded: 0,
      expired: 0,
      voided: 0,
      noReward: 0,
      totalEarned: '0.00',
      currency: 'EUR',
    });
    assert.deepEqual(data.wallet, { balance: '0.00', currency: 'EUR' });
  });

  await test('the program block follows the settings, as strings with two decimals', async () => {
    const me = await signupCustomer();
    await resetConfig({
      ...PAYING,
      referrerRewardAmount: '5.5',
      refereeRewardAmount: '2',
      minQualifyingFare: '8',
    });
    try {
      const data = status(await call('GET', '/referrals/me', me.token), 200, 'summary').body.data;
      assert.equal(data.program.isActive, true);
      assert.equal(data.program.referrerRewardAmount, '5.50');
      assert.equal(data.program.refereeRewardAmount, '2.00');
      assert.equal(data.program.minQualifyingFare, '8.00');
      assert.deepEqual(data.program.limit, { maxRewards: 20, windowDays: 30, used: 0 });
    } finally {
      await resetConfig();
    }
  });

  await test('stats count each status, and the earnings come from the ledger', async () => {
    const me = await signupCustomer();
    const make = async (statusValue: ReferralStatus) =>
      mkReferral(me.id, (await mkUser()).id, { status: statusValue });
    await make('PENDING');
    await make('PENDING');
    await make('EXPIRED');
    await make('VOIDED');
    await make('LEGACY_NO_REWARD');
    const qualified = await mkQualified(me.id, (await mkUser()).id);
    const paid = await mkQualified(me.id, (await mkUser()).id, '5.00', '0.00');
    await resetConfig(PAYING);
    try {
      assert.equal((await ReferralService.reward(paid.id)).outcome, 'REWARDED');
    } finally {
      await resetConfig();
    }
    void qualified;
    const data = status(await call('GET', '/referrals/me', me.token), 200, 'summary').body.data;
    assert.deepEqual(data.stats, {
      total: 7,
      pending: 2,
      qualified: 1,
      rewarded: 1,
      expired: 1,
      voided: 1,
      noReward: 1,
      totalEarned: '5.00',
      currency: 'EUR',
    });
    assert.deepEqual(data.wallet, { balance: '5.00', currency: 'EUR' });
    assert.equal(data.program.limit.used, 1);
  });

  await test('the list shows only what is safe: a first name and an initial, no contact or ids', async () => {
    const me = await signupCustomer();
    const named = await signupCustomer(me.referralCode, ['Maria', 'Santos']);
    const firstOnly = await mkUser();
    await prisma.user.update({ where: { id: firstOnly.id }, data: { firstName: 'Joao' } });
    await mkReferral(me.id, firstOnly.id);
    const unnamed = await mkUser();
    await mkReferral(me.id, unnamed.id);
    const gone = await mkUser();
    await prisma.user.update({
      where: { id: gone.id },
      data: { isDeleted: true, firstName: 'Secret' },
    });
    await mkReferral(me.id, gone.id);

    const res = status(await call('GET', '/referrals/me/list?limit=50', me.token), 200, 'list');
    const names = res.body.data.referrals.map((r: { displayName: string }) => r.displayName).sort();
    assert.deepEqual(names, ['Former user', 'Joao', 'Maria S.', 'New user']);

    const text = JSON.stringify(res.body);
    for (const secret of [
      named.email,
      named.id,
      firstOnly.id,
      'Santos',
      'Secret',
      '@deligo.test',
    ]) {
      assert.ok(!text.includes(secret), `the response leaks ${secret}`);
    }
    for (const row of res.body.data.referrals) {
      assert.deepEqual(
        Object.keys(row).sort(),
        [
          'currency',
          'displayName',
          'expiresAt',
          'id',
          'joinedAt',
          'qualifiedAt',
          'rewardAmount',
          'rewardedAt',
          'role',
          'status',
          'statusReason',
        ].sort(),
      );
    }
  });

  await test('one user never sees another user’s referrals', async () => {
    const a = await signupCustomer();
    const b = await signupCustomer();
    await mkReferral(a.id, (await mkUser()).id);
    await mkReferral(a.id, (await mkUser()).id);
    assert.equal(
      status(await call('GET', '/referrals/me/list', b.token), 200, 'b').body.meta.total,
      0,
    );
    assert.equal(
      status(await call('GET', '/referrals/me/list', a.token), 200, 'a').body.meta.total,
      2,
    );
  });

  await test('paging, newest first, status filter, and bad queries are refused', async () => {
    const me = await signupCustomer();
    for (let i = 0; i < 5; i += 1) {
      await mkReferral(me.id, (await mkUser()).id, {
        status: i < 3 ? 'PENDING' : 'EXPIRED',
        createdAt: new Date(Date.now() - (5 - i) * 60_000),
      });
    }
    const page1 = status(
      await call('GET', '/referrals/me/list?limit=2&page=1', me.token),
      200,
      'p1',
    ).body;
    assert.deepEqual(page1.meta, { page: 1, limit: 2, total: 5, totalPage: 3 });
    const page3 = status(
      await call('GET', '/referrals/me/list?limit=2&page=3', me.token),
      200,
      'p3',
    ).body;
    assert.equal(page3.data.referrals.length, 1);
    const all = status(await call('GET', '/referrals/me/list?limit=10', me.token), 200, 'all').body
      .data.referrals;
    const times = all.map((r: { joinedAt: string }) => new Date(r.joinedAt).getTime());
    assert.deepEqual(
      [...times].sort((x, y) => y - x),
      times,
      'newest first',
    );
    const expired = status(
      await call('GET', '/referrals/me/list?status=EXPIRED', me.token),
      200,
      'f',
    ).body;
    assert.equal(expired.meta.total, 2);
    for (const bad of ['status=NOPE', 'limit=0', 'limit=101', 'page=0', 'page=abc']) {
      assert.equal((await call('GET', `/referrals/me/list?${bad}`, me.token)).status, 422, bad);
    }
  });

  await test('the reward shows once it is known; an expiry date only while it can still qualify', async () => {
    const me = await signupCustomer();
    const pending = await mkReferral(me.id, (await mkUser()).id);
    const qualified = await mkQualified(me.id, (await mkUser()).id, '5.00', '1.00');
    const rows = status(await call('GET', '/referrals/me/list?limit=10', me.token), 200, 'list')
      .body.data.referrals;
    const byId = Object.fromEntries(rows.map((r: { id: string }) => [r.id, r]));
    assert.equal(byId[pending.id].rewardAmount, null);
    assert.ok(byId[pending.id].expiresAt);
    assert.equal(byId[qualified.id].rewardAmount, '5.00', 'the referrer’s side only');
    assert.equal(byId[qualified.id].expiresAt, null);
  });

  await test('a limit-reached void is explained; any other void reason is never shown', async () => {
    const me = await signupCustomer();
    const cap = await mkReferral(me.id, (await mkUser()).id, { status: 'VOIDED' }); // REFERRER_CAP_REACHED
    const other = await mkReferral(me.id, (await mkUser()).id, { status: 'PENDING' });
    await prisma.referral.update({
      where: { id: other.id },
      data: { status: 'VOIDED', voidReason: 'ADMIN_VOIDED' },
    });
    const rows = status(await call('GET', '/referrals/me/list', me.token), 200, 'list').body.data
      .referrals;
    const byId = Object.fromEntries(rows.map((r: { id: string }) => [r.id, r]));
    assert.equal(byId[cap.id].statusReason, 'LIMIT_REACHED');
    assert.equal(byId[other.id].statusReason, null);
    assert.ok(!JSON.stringify(rows).includes('ADMIN_VOIDED'));
  });
}

// ============================================================================ user: wallet

async function walletTests(): Promise<void> {
  process.stdout.write('\n— GET /wallet/me and /wallet/me/transactions\n');

  await test('a user who never earned anything has a zero wallet, and reading creates nothing', async () => {
    const me = await signupCustomer();
    await prisma.wallet.deleteMany({ where: { userId: me.id } });
    const res = status(await call('GET', '/wallet/me', me.token), 200, 'wallet');
    assert.equal(res.body.data.balance, '0.00');
    assert.equal(res.body.data.currency, 'EUR');
    assert.equal(await prisma.wallet.count({ where: { userId: me.id } }), 0);
    const list = status(await call('GET', '/wallet/me/transactions', me.token), 200, 'tx');
    assert.deepEqual(list.body.data.transactions, []);
    assert.equal(list.body.meta.total, 0);
  });

  await test('rewards show up as exact strings, newest first, linked to their referral, with no ride reference', async () => {
    const referrer = await signupCustomer();
    await resetConfig(PAYING);
    const rewarded: string[] = [];
    try {
      for (let i = 0; i < 3; i += 1) {
        const referral = await mkQualified(referrer.id, (await mkUser()).id, '5.10');
        assert.equal((await ReferralService.reward(referral.id)).outcome, 'REWARDED');
        rewarded.push(referral.id);
        await new Promise((r) => setTimeout(r, 15));
      }
    } finally {
      await resetConfig();
    }
    await prisma.walletTransaction.updateMany({
      where: { wallet: { userId: referrer.id } },
      data: { reference: 'ride-id-of-somebody-else' },
    });

    const wallet = status(await call('GET', '/wallet/me', referrer.token), 200, 'wallet').body.data;
    assert.equal(wallet.balance, '15.30');

    const res = status(await call('GET', '/wallet/me/transactions', referrer.token), 200, 'tx');
    const rows = res.body.data.transactions;
    assert.equal(rows.length, 3);
    assert.deepEqual(
      rows.map((r: { balanceAfter: string }) => r.balanceAfter),
      ['15.30', '10.20', '5.10'],
    );
    assert.deepEqual(
      rows.map((r: { referralId: string }) => r.referralId),
      [...rewarded].reverse(),
    );
    for (const row of rows) {
      assert.equal(row.type, 'REFERRAL_REWARD');
      assert.equal(row.amount, '5.10');
      assert.equal(row.currency, 'EUR');
      assert.deepEqual(Object.keys(row).sort(), [
        'amount',
        'balanceAfter',
        'createdAt',
        'currency',
        'description',
        'id',
        'referralId',
        'type',
      ]);
    }
    assert.ok(!JSON.stringify(res.body).includes('ride-id-of-somebody-else'));
    assert.ok(!JSON.stringify(res.body).includes('idempotencyKey'));
  });

  await test('transactions: paging, the type filter, bad queries, and nobody else’s entries', async () => {
    const me = await signupCustomer();
    const other = await signupCustomer();
    const wallet = await prisma.wallet.upsert({
      where: { userId: me.id },
      update: {},
      create: { userId: me.id },
    });
    const otherWallet = await prisma.wallet.upsert({
      where: { userId: other.id },
      update: {},
      create: { userId: other.id },
    });
    for (let i = 0; i < 5; i += 1) {
      await prisma.walletTransaction.create({
        data: {
          walletId: wallet.id,
          amount: new Prisma.Decimal('1.00'),
          type: 'ADJUSTMENT',
          currency: 'EUR',
          description: `adj ${i}`,
        },
      });
    }
    await prisma.walletTransaction.create({
      data: {
        walletId: otherWallet.id,
        amount: new Prisma.Decimal('9.00'),
        type: 'ADJUSTMENT',
        currency: 'EUR',
        description: 'not mine',
      },
    });
    const page = status(
      await call('GET', '/wallet/me/transactions?limit=2&page=3', me.token),
      200,
      'page',
    ).body;
    assert.deepEqual(page.meta, { page: 3, limit: 2, total: 5, totalPage: 3 });
    assert.equal(page.data.transactions.length, 1);
    assert.ok(!JSON.stringify(page).includes('not mine'));
    assert.equal(
      status(await call('GET', '/wallet/me/transactions?type=REFERRAL_REWARD', me.token), 200, 'f')
        .body.meta.total,
      0,
    );
    assert.equal(
      status(await call('GET', '/wallet/me/transactions?type=ADJUSTMENT', me.token), 200, 'f').body
        .meta.total,
      5,
    );
    for (const bad of ['type=TOPUP', 'limit=0', 'limit=500', 'page=0']) {
      assert.equal(
        (await call('GET', `/wallet/me/transactions?${bad}`, me.token)).status,
        422,
        bad,
      );
    }
  });
}

// ============================================================================ admin: referrals

async function adminReferralTests(): Promise<void> {
  process.stdout.write('\n— Admin: list, detail, void\n');

  const referrer = await signupCustomer();
  const referrerCode = uniqueCode();
  const refereeA = await mkUser();
  const refereeB = await mkUser('DRIVER');
  const a = await mkReferral(referrer.id, refereeA.id, { codeUsed: referrerCode });
  const b = await mkReferral(referrer.id, refereeB.id, {
    role: 'DRIVER',
    status: 'EXPIRED',
    codeUsed: referrerCode,
  });

  await test('the list filters by status, role, referrer, referee, code, email and date', async () => {
    const q = async (query: string) =>
      status(
        await call('GET', `/admin/referrals?${query}`, admin.token),
        200,
        query,
      ).body.data.referrals.map((r: { id: string }) => r.id);
    assert.deepEqual((await q(`referrerId=${referrer.id}`)).sort(), [a.id, b.id].sort());
    assert.deepEqual(await q(`referrerId=${referrer.id}&status=EXPIRED`), [b.id]);
    assert.deepEqual(await q(`referrerId=${referrer.id}&refereeRole=DRIVER`), [b.id]);
    assert.deepEqual(await q(`refereeId=${refereeA.id}`), [a.id]);
    assert.deepEqual((await q(`search=${referrerCode.toLowerCase()}`)).sort(), [a.id, b.id].sort());
    assert.deepEqual(
      (await q(`search=${encodeURIComponent(referrer.email)}`)).sort(),
      [a.id, b.id].sort(),
    );
    const from = encodeURIComponent(new Date(Date.now() + DAY_MS).toISOString());
    assert.deepEqual(await q(`referrerId=${referrer.id}&createdFrom=${from}`), []);
    const to = encodeURIComponent(new Date(Date.now() - DAY_MS).toISOString());
    assert.deepEqual(await q(`referrerId=${referrer.id}&createdTo=${to}`), []);
  });

  await test('the list shows both people (an admin may see contact details), amounts as strings, paging', async () => {
    const res = status(
      await call('GET', `/admin/referrals?referrerId=${referrer.id}&limit=1`, admin.token),
      200,
      'list',
    );
    assert.deepEqual(res.body.meta, { page: 1, limit: 1, total: 2, totalPage: 2 });
    const row = res.body.data.referrals[0];
    assert.equal(row.referrer.email, referrer.email);
    assert.ok(row.referee.id && row.referee.role);
    assert.equal(row.referrerRewardAmount, null);
  });

  await test('bad list queries are refused', async () => {
    for (const bad of [
      'status=NOPE',
      'refereeRole=ADMIN',
      'limit=101',
      'page=0',
      'search=a',
      'createdFrom=yesterday',
      `createdFrom=${encodeURIComponent('2030-02-01T00:00:00Z')}&createdTo=${encodeURIComponent('2030-01-01T00:00:00Z')}`,
    ]) {
      assert.equal((await call('GET', `/admin/referrals?${bad}`, admin.token)).status, 422, bad);
    }
  });

  await test('detail shows the ledger entries and the admin actions; an unknown id is 404', async () => {
    const referee = await mkUser();
    const qualified = await mkQualified(referrer.id, referee.id, '5.00', '2.50');
    await resetConfig(PAYING);
    try {
      await ReferralService.reward(qualified.id);
    } finally {
      await resetConfig();
    }
    const res = status(
      await call('GET', `/admin/referrals/${qualified.id}`, admin.token),
      200,
      'detail',
    );
    const referral = res.body.data.referral;
    assert.equal(referral.status, 'REWARDED');
    assert.equal(referral.walletTransactions.length, 2);
    assert.deepEqual(
      referral.walletTransactions.map((t: { userId: string }) => t.userId).sort(),
      [referrer.id, referee.id].sort(),
    );
    assert.ok(
      referral.walletTransactions.every((t: { idempotencyKey: string }) =>
        t.idempotencyKey.startsWith(`referral:${qualified.id}:`),
      ),
    );
    assert.deepEqual(referral.adminEvents, []);
    assert.equal((await call('GET', '/admin/referrals/no-such-id', admin.token)).status, 404);
  });

  await test('voiding a pending referral: it ends VOIDED, the reason and the admin are on record', async () => {
    const referral = await mkReferral(referrer.id, (await mkUser()).id);
    const res = status(
      await call('PATCH', `/admin/referrals/${referral.id}/void`, admin.token, {
        reason: '  Self-referral ring  ',
      }),
      200,
      'void',
    );
    assert.deepEqual(res.body.data, {
      id: referral.id,
      status: 'VOIDED',
      previousStatus: 'PENDING',
    });
    const row = await prisma.referral.findUniqueOrThrow({ where: { id: referral.id } });
    assert.equal(row.status, 'VOIDED');
    assert.equal(row.voidReason, 'ADMIN_VOIDED');
    const events = await prisma.referralAdminEvent.findMany({ where: { referralId: referral.id } });
    assert.equal(events.length, 1);
    assert.equal(events[0].action, 'REFERRAL_VOIDED');
    assert.equal(events[0].actorId, admin.id);
    assert.deepEqual(events[0].details, {
      reason: 'Self-referral ring',
      previousStatus: 'PENDING',
    });
    const detail = status(
      await call('GET', `/admin/referrals/${referral.id}`, admin.token),
      200,
      'detail',
    ).body.data.referral;
    assert.equal(detail.adminEvents.length, 1);
  });

  await test('a void is final: voiding again, or voiding a paid, expired or legacy referral, is 409', async () => {
    const voided = await mkReferral(referrer.id, (await mkUser()).id);
    status(
      await call('PATCH', `/admin/referrals/${voided.id}/void`, admin.token, {
        reason: 'first void',
      }),
      200,
      'void',
    );
    const rewarded = await mkQualified(referrer.id, (await mkUser()).id);
    await resetConfig(PAYING);
    try {
      await ReferralService.reward(rewarded.id);
    } finally {
      await resetConfig();
    }
    const expired = await mkReferral(referrer.id, (await mkUser()).id, { status: 'EXPIRED' });
    const legacy = await mkReferral(referrer.id, (await mkUser()).id, {
      status: 'LEGACY_NO_REWARD',
    });
    for (const id of [voided.id, rewarded.id, expired.id, legacy.id]) {
      const res = await call('PATCH', `/admin/referrals/${id}/void`, admin.token, {
        reason: 'try again',
      });
      assert.equal(res.status, 409, id);
      assert.equal(res.body.code, 'REFERRAL_NOT_VOIDABLE');
    }
    assert.equal(
      (await prisma.referral.findUniqueOrThrow({ where: { id: rewarded.id } })).status,
      'REWARDED',
    );
    assert.equal(
      (await call('PATCH', '/admin/referrals/no-such-id/void', admin.token, { reason: 'unknown' }))
        .status,
      404,
    );
  });

  await test('a reason is required (3 to 500 characters)', async () => {
    const referral = await mkReferral(referrer.id, (await mkUser()).id);
    for (const body of [
      {},
      { reason: '' },
      { reason: 'ab' },
      { reason: 'x'.repeat(501) },
      { reason: 5 },
    ]) {
      assert.equal(
        (await call('PATCH', `/admin/referrals/${referral.id}/void`, admin.token, body)).status,
        422,
        JSON.stringify(body).slice(0, 30),
      );
    }
    assert.equal(
      (await prisma.referral.findUniqueOrThrow({ where: { id: referral.id } })).status,
      'PENDING',
    );
  });

  await test('a voided QUALIFIED referral is never paid, by a payout or by the sweep', async () => {
    const referee = await mkUser();
    const referral = await mkQualified(referrer.id, referee.id);
    status(
      await call('PATCH', `/admin/referrals/${referral.id}/void`, admin.token, {
        reason: 'fraud review',
      }),
      200,
      'void',
    );
    await resetConfig(PAYING);
    try {
      assert.deepEqual(await ReferralService.reward(referral.id), { outcome: 'NOT_QUALIFIED' });
      await ReferralService.sweep();
    } finally {
      await resetConfig();
    }
    assert.equal(await prisma.walletTransaction.count({ where: { referralId: referral.id } }), 0);
  });

  await test('a void and a payout racing for one referral: exactly one wins, never both', async () => {
    await resetConfig(PAYING);
    try {
      for (let i = 0; i < 6; i += 1) {
        const owner = await mkUser();
        const referral = await mkQualified(owner.id, (await mkUser()).id);
        const [voidRes, reward] = await Promise.all([
          call('PATCH', `/admin/referrals/${referral.id}/void`, admin.token, {
            reason: 'race test',
          }),
          ReferralService.reward(referral.id),
        ]);
        const row = await prisma.referral.findUniqueOrThrow({ where: { id: referral.id } });
        const entries = await prisma.walletTransaction.count({
          where: { referralId: referral.id },
        });
        if (voidRes.status === 200) {
          assert.equal(row.status, 'VOIDED');
          assert.equal(reward.outcome, 'NOT_QUALIFIED');
          assert.equal(entries, 0, 'a voided referral must not have been paid');
        } else {
          assert.equal(voidRes.status, 409);
          assert.equal(row.status, 'REWARDED');
          assert.equal(entries, 1);
        }
      }
    } finally {
      await resetConfig();
    }
  });
}

// ============================================================================ admin: config

async function configTests(): Promise<void> {
  process.stdout.write('\n— Admin: program settings\n');
  const events = (actorId: string) =>
    prisma.referralAdminEvent.findMany({
      where: { action: 'CONFIG_UPDATED', actorId },
      orderBy: { createdAt: 'asc' },
    });
  const patch = (token: string, body: unknown) =>
    call('PATCH', '/admin/referrals/config', token, body);

  await test('GET returns the settings', async () => {
    const config = status(await call('GET', '/admin/referrals/config', admin.token), 200, 'get')
      .body.data.config;
    assert.equal(config.isEnabled, false);
    assert.equal(config.referrerRewardAmount, '0.00');
    assert.equal(config.refereeRewardAmount, '0.00');
    assert.equal(config.currency, 'EUR');
    assert.equal(typeof config.qualificationWindowDays, 'number');
  });

  await test('PATCH changes only what is sent, normalises amounts, and records old and new values', async () => {
    const res = status(
      await patch(admin.token, {
        referrerRewardAmount: 5.5,
        refereeRewardAmount: '2',
        minQualifyingFare: '10.5',
        maxRewardsPerReferrer: 3,
      }),
      200,
      'patch',
    );
    const config = res.body.data.config;
    assert.equal(config.referrerRewardAmount, '5.50');
    assert.equal(config.refereeRewardAmount, '2.00');
    assert.equal(config.minQualifyingFare, '10.50');
    assert.equal(config.maxRewardsPerReferrer, 3);
    assert.equal(config.isEnabled, false, 'untouched settings stay as they were');
    assert.equal(config.qualificationWindowDays, 30);
    const [event] = await events(admin.id);
    assert.deepEqual((event.details as { changes: Record<string, unknown> }).changes, {
      referrerRewardAmount: { from: '0.00', to: '5.50' },
      refereeRewardAmount: { from: '0.00', to: '2.00' },
      minQualifyingFare: { from: '0.00', to: '10.50' },
      maxRewardsPerReferrer: { from: 20, to: 3 },
    });
    await resetConfig();
  });

  await test('sending the values already in force changes nothing and records nothing', async () => {
    await resetConfig({ referrerRewardAmount: '4.00' });
    const before = (await events(admin.id)).length;
    status(
      await patch(admin.token, { referrerRewardAmount: '4.00', isEnabled: false }),
      200,
      'same',
    );
    assert.equal((await events(admin.id)).length, before);
    await resetConfig();
  });

  await test('switching on needs a reward; and a live program cannot be set to pay nothing', async () => {
    await resetConfig();
    let res = await patch(admin.token, { isEnabled: true });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'REFERRAL_NOTHING_TO_PAY');
    assert.equal(
      (await prisma.referralProgramConfig.findUniqueOrThrow({ where: { id: 'default' } }))
        .isEnabled,
      false,
    );

    status(
      await patch(admin.token, { isEnabled: true, refereeRewardAmount: '1.00' }),
      200,
      'referee-only on',
    );
    res = await patch(admin.token, { refereeRewardAmount: '0' });
    assert.equal(res.status, 400, 'zeroing the only reward while on');
    status(
      await patch(admin.token, { refereeRewardAmount: '0', isEnabled: false }),
      200,
      'off and zero together',
    );
    await resetConfig();
  });

  await test('bad settings are refused: decimals, negatives, a typo-sized reward, ranges, unknown fields', async () => {
    const bad: unknown[] = [
      {},
      { referrerRewardAmount: '5.123' },
      { referrerRewardAmount: -1 },
      { referrerRewardAmount: 'abc' },
      { referrerRewardAmount: 500.01 },
      { referrerRewardAmount: '1e2' },
      { refereeRewardAmount: null },
      { minQualifyingFare: 10000.01 },
      { qualificationWindowDays: 0 },
      { qualificationWindowDays: 366 },
      { qualificationWindowDays: 1.5 },
      { maxRewardsPerReferrer: 0 },
      { rewardCapWindowDays: -3 },
      { isEnabled: 'yes' },
      { currency: 'USD' },
      { isEnabled: true, surprise: 1 },
    ];
    for (const body of bad)
      assert.equal((await patch(admin.token, body)).status, 422, JSON.stringify(body));
    status(
      await patch(admin.token, { referrerRewardAmount: '500.00' }),
      200,
      'the maximum is allowed',
    );
    await resetConfig();
  });

  await test('two admins changing different settings at once: both changes survive', async () => {
    await resetConfig();
    const [r1, r2] = await Promise.all([
      patch(admin.token, { referrerRewardAmount: '6.00' }),
      patch(admin2.token, { qualificationWindowDays: 45 }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const row = await prisma.referralProgramConfig.findUniqueOrThrow({ where: { id: 'default' } });
    assert.equal(row.referrerRewardAmount.toFixed(2), '6.00');
    assert.equal(row.qualificationWindowDays, 45);
    await resetConfig();
  });

  await test('a change applies to what happens next: sign-ups get the new window, qualified ones keep their amounts', async () => {
    const referrer = await signupCustomer();
    const referee = await mkUser();
    const qualified = await mkQualified(referrer.id, referee.id, '5.00', '0.00');
    status(
      await patch(admin.token, {
        isEnabled: true,
        referrerRewardAmount: '9.00',
        qualificationWindowDays: 7,
      }),
      200,
      'patch',
    );
    try {
      const before = Date.now();
      const newcomer = await signupCustomer(referrer.referralCode);
      const referral = await prisma.referral.findUniqueOrThrow({
        where: { refereeId: newcomer.id },
      });
      assert.ok(Math.abs(referral.expiresAt.getTime() - (before + 7 * DAY_MS)) < 60_000);
      await ReferralService.reward(qualified.id);
      const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: referrer.id } });
      assert.equal(wallet.balance.toFixed(2), '5.00');
    } finally {
      await resetConfig();
    }
  });
}

// ============================================================================ admin: custom codes

async function customCodeTests(): Promise<void> {
  process.stdout.write('\n— Admin: custom referral codes\n');
  const set = (token: string, userId: string, code: unknown) =>
    call('PATCH', `/admin/users/${userId}/referral-code`, token, { code });

  await test('assigning a code: trimmed and upper-cased, shown to its owner, the generated code kept', async () => {
    const owner = await signupCustomer();
    const code = vanity('A');
    const res = status(await set(admin.token, owner.id, ` ${code.toLowerCase()} `), 200, 'set');
    assert.deepEqual(res.body.data, {
      userId: owner.id,
      referralCode: owner.referralCode,
      customReferralCode: code,
      shareableCode: code,
    });
    const summary = status(await call('GET', '/referrals/me', owner.token), 200, 'summary').body
      .data;
    assert.equal(summary.referralCode, code);
    assert.equal(summary.generatedCode, owner.referralCode);
    assert.equal(summary.customCode, code);
    const events = await prisma.referralAdminEvent.findMany({ where: { targetUserId: owner.id } });
    assert.equal(events.length, 1);
    assert.equal(events[0].action, 'CUSTOM_CODE_SET');
    assert.equal(events[0].actorId, admin.id);
    assert.deepEqual(events[0].details, { previous: null, next: code });
  });

  await test('a new user can sign up with the custom code (any case), and the referral records it', async () => {
    const owner = await signupCustomer();
    const code = vanity('B');
    status(await set(admin.token, owner.id, code), 200, 'set');
    const viaLower = await signupCustomer(code.toLowerCase());
    const referral = await prisma.referral.findUniqueOrThrow({ where: { refereeId: viaLower.id } });
    assert.equal(referral.referrerId, owner.id);
    assert.equal(referral.codeUsed, code);
    assert.equal(
      (await prisma.user.findUniqueOrThrow({ where: { id: viaLower.id } })).referrerId,
      owner.id,
    );
  });

  await test('the generated code still works after a custom code is assigned', async () => {
    const owner = await signupCustomer();
    status(await set(admin.token, owner.id, vanity('C')), 200, 'set');
    const joined = await signupCustomer(owner.referralCode);
    assert.equal(
      (await prisma.referral.findUniqueOrThrow({ where: { refereeId: joined.id } })).referrerId,
      owner.id,
    );
  });

  await test('resolveReferrer accepts the custom code, and still refuses unknown and admin codes', async () => {
    const owner = await mkUser();
    const code = vanity('D');
    await prisma.user.update({ where: { id: owner.id }, data: { customReferralCode: code } });
    assert.equal(await AuthService.resolveReferrer(code), owner.id);
    assert.equal(await AuthService.resolveReferrer(code.toLowerCase()), owner.id);
    assert.equal(await AuthService.resolveReferrer(vanity('NOPE')), null);
    const adminOwner = await mkUser('ADMIN');
    const adminCode = vanity('E');
    await prisma.user.update({
      where: { id: adminOwner.id },
      data: { customReferralCode: adminCode },
    });
    assert.equal(
      await AuthService.resolveReferrer(adminCode),
      null,
      'an admin account is never a referrer',
    );
  });

  await test('a custom code of a suspended or deleted account is refused at sign-up, like a generated one', async () => {
    for (const change of [{ status: 'SUSPENDED' as const }, { isDeleted: true }]) {
      const owner = await mkUser();
      const code = vanity(`F${counter}`);
      await prisma.user.update({
        where: { id: owner.id },
        data: { customReferralCode: code, ...change },
      });
      assert.equal(await AuthService.resolveReferrer(code), null, JSON.stringify(change));
      const res = await call('POST', '/auth/customer/request-otp', undefined, {
        email: newEmail('x'),
        referralCode: code,
      });
      assert.equal(res.status, 400);
    }
  });

  await test('a code that is already taken is 409, by another user or in another case', async () => {
    const a = await signupCustomer();
    const b = await signupCustomer();
    const code = vanity('G');
    status(await set(admin.token, a.id, code), 200, 'a');
    for (const attempt of [code, code.toLowerCase()]) {
      const res = await set(admin.token, b.id, attempt);
      assert.equal(res.status, 409);
      assert.equal(res.body.code, 'REFERRAL_CODE_TAKEN');
    }
    assert.equal(
      (await prisma.user.findUniqueOrThrow({ where: { id: b.id } })).customReferralCode,
      null,
    );
  });

  await test('assigning the code a user already has is a no-op: 200, nothing recorded', async () => {
    const owner = await signupCustomer();
    const code = vanity('H');
    status(await set(admin.token, owner.id, code), 200, 'first');
    status(await set(admin.token, owner.id, code), 200, 'again');
    assert.equal(await prisma.referralAdminEvent.count({ where: { targetUserId: owner.id } }), 1);
  });

  await test('two admins racing for one code: one wins, the other gets 409', async () => {
    const a = await mkUser();
    const b = await mkUser();
    const code = vanity('I');
    const [r1, r2] = await Promise.all([
      set(admin.token, a.id, code),
      set(admin2.token, b.id, code),
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
    assert.equal(await prisma.user.count({ where: { customReferralCode: code } }), 1);
  });

  await test('the format is enforced: length, characters, hyphen placement, reserved prefixes', async () => {
    const owner = await mkUser();
    const bad: [string, unknown][] = [
      ['too short', 'ABC'],
      ['too long', 'A'.repeat(21)],
      ['underscore', 'AB_CD'],
      ['space inside', 'AB CD'],
      ['accent', 'ÁBCD'],
      ['leading hyphen', '-ABCD'],
      ['trailing hyphen', 'ABCD-'],
      ['empty', ''],
      ['blank', '   '],
      ['a number', 1234],
      ['an object', {}],
      ['DL space', 'DLABCDEF'],
      ['DL short', 'DLX1'],
      ['DEV prefix', 'DEV-PARTNER'],
      ['lower dev', 'dev-1234'],
      ['TEST prefix', 'TEST-1234'],
      ['ADMIN prefix', 'ADMIN2026'],
      ['SUPPORT prefix', 'SUPPORT1'],
    ];
    for (const [label, code] of bad) {
      assert.equal((await set(admin.token, owner.id, code)).status, 422, label);
    }
    assert.equal(
      (await call('PATCH', `/admin/users/${owner.id}/referral-code`, admin.token, {})).status,
      422,
      'no code key',
    );
    assert.equal(
      (
        await call('PATCH', `/admin/users/${owner.id}/referral-code`, admin.token, {
          code: 'ABCD',
          extra: 1,
        })
      ).status,
      422,
      'extra key',
    );
    for (const good of [
      'ABCD',
      'A'.repeat(20),
      'DELIGO2026',
      'AB-CD',
      'A-B-C-D-1',
      'LUIS-FIGO-1',
    ]) {
      assert.equal((await set(admin.token, owner.id, good)).status, 200, good);
    }
    await prisma.user.update({ where: { id: owner.id }, data: { customReferralCode: null } });
  });

  await test('the database enforces the shape too, even for a direct write', async () => {
    const owner = await mkUser();
    for (const code of [
      'dlabcdef',
      'DLABCDEF',
      'DEV-ABCD',
      'AB',
      '-ABCD',
      'ab_cd',
      'A'.repeat(21),
    ]) {
      try {
        await prisma.user.update({ where: { id: owner.id }, data: { customReferralCode: code } });
      } catch (err) {
        assert.match(errorText(err), /users_custom_referral_code_format|check constraint/i, code);
        continue;
      }
      assert.fail(`the database accepted ${code}`);
    }
  });

  await test('removing a code (null) frees it, and it stops working at sign-up', async () => {
    const owner = await signupCustomer();
    const code = vanity('J');
    status(await set(admin.token, owner.id, code), 200, 'set');
    const res = status(await set(admin.token, owner.id, null), 200, 'clear');
    assert.equal(res.body.data.customReferralCode, null);
    assert.equal(res.body.data.shareableCode, owner.referralCode);
    assert.equal(await AuthService.resolveReferrer(code), null);
    const events = await prisma.referralAdminEvent.findMany({
      where: { targetUserId: owner.id },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      events.map((e) => e.action),
      ['CUSTOM_CODE_SET', 'CUSTOM_CODE_CLEARED'],
    );
    // Clearing again changes nothing.
    status(await set(admin.token, owner.id, null), 200, 'clear again');
    assert.equal(await prisma.referralAdminEvent.count({ where: { targetUserId: owner.id } }), 2);
    // The code is free for someone else.
    const other = await mkUser();
    status(await set(admin.token, other.id, code), 200, 'reused');
  });

  await test('referrals made with a code keep working after the code is replaced or removed', async () => {
    const owner = await signupCustomer();
    const code = vanity('K');
    status(await set(admin.token, owner.id, code), 200, 'set');
    const joined = await signupCustomer(code);
    status(await set(admin.token, owner.id, null), 200, 'clear');
    const referral = await prisma.referral.findUniqueOrThrow({ where: { refereeId: joined.id } });
    assert.equal(referral.referrerId, owner.id);
    assert.equal(referral.codeUsed, code);
    const list = status(await call('GET', '/referrals/me/list', owner.token), 200, 'list').body;
    assert.equal(list.meta.total, 1);
  });

  await test('who can hold one: not admins, not unknown users; a deleted account can only be cleared', async () => {
    const adminTarget = await mkUser('SUPER_ADMIN');
    const res = await set(admin.token, adminTarget.id, vanity('L'));
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'REFERRAL_CODE_NOT_ALLOWED_FOR_ROLE');
    assert.equal((await set(admin.token, 'no-such-user', vanity('M'))).status, 404);

    const gone = await mkUser();
    const code = vanity('N');
    await prisma.user.update({
      where: { id: gone.id },
      data: { customReferralCode: code, isDeleted: true, deletedAt: new Date() },
    });
    assert.equal(
      (await set(admin.token, gone.id, vanity('O'))).status,
      404,
      'cannot assign to a deleted account',
    );
    status(await set(admin.token, gone.id, null), 200, 'but can free its code');
    assert.equal(
      (await prisma.user.findFirst({ where: { id: gone.id, isDeleted: true } }))
        ?.customReferralCode,
      null,
    );
  });

  await test('an existing referral program still works with the custom code: qualify and pay through it', async () => {
    const owner = await signupCustomer();
    const code = vanity('P');
    status(await set(admin.token, owner.id, code), 200, 'set');
    const joined = await signupCustomer(code);
    const referral = await prisma.referral.findUniqueOrThrow({ where: { refereeId: joined.id } });
    await prisma.referral.update({
      where: { id: referral.id },
      data: {
        status: 'QUALIFIED',
        qualifiedAt: new Date(),
        referrerRewardAmount: '5.00',
        refereeRewardAmount: '0.00',
        rewardCurrency: 'EUR',
      },
    });
    await resetConfig(PAYING);
    try {
      assert.equal((await ReferralService.reward(referral.id)).outcome, 'REWARDED');
    } finally {
      await resetConfig();
    }
    assert.equal(
      status(await call('GET', '/wallet/me', owner.token), 200, 'wallet').body.data.balance,
      '5.00',
    );
  });
}

// ============================================================================ run

async function cleanup(): Promise<void> {
  const users = await prisma.user.findMany({
    where: { OR: [{ email: { startsWith: EMAIL_PREFIX } }, { id: { in: [...createdUserIds] } }] },
    select: { id: true },
  });
  const all = [...new Set([...users.map((u) => u.id), ...createdUserIds])];
  const referralIds = (
    await prisma.referral.findMany({
      where: { OR: [{ referrerId: { in: all } }, { refereeId: { in: all } }] },
      select: { id: true },
    })
  ).map((r) => r.id);
  await prisma.referralAdminEvent.deleteMany({
    where: {
      OR: [
        { actorId: { in: all } },
        { targetUserId: { in: all } },
        { referralId: { in: referralIds } },
      ],
    },
  });
  await purgeWalletData(prisma, all);
  await prisma.walletTransaction.deleteMany({ where: { referralId: { in: referralIds } } });
  await prisma.referral.deleteMany({ where: { id: { in: referralIds } } });
  await prisma.user.updateMany({ where: { id: { in: all } }, data: { referrerId: null } });
  await prisma.user.deleteMany({ where: { id: { in: all } } });
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
}

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api/v1`;

  // Whatever state the program was left in (a Postman run leaves rewards set), the tests start from the
  // shipped defaults and put the real settings back at the end.
  const { id, updatedAt, ...real } = await prisma.referralProgramConfig.findUniqueOrThrow({
    where: { id: 'default' },
  });
  void id;
  void updatedAt;
  const shipped = {
    isEnabled: false,
    referrerRewardAmount: '0.00',
    refereeRewardAmount: '0.00',
    minQualifyingFare: '0.00',
    qualificationWindowDays: 30,
    maxRewardsPerReferrer: 20,
    rewardCapWindowDays: 30,
  };
  originalConfig = shipped;
  await resetConfig();

  try {
    admin = await passwordUser('ADMIN', '/auth/admin/login');
    await grantAdminPermissions(admin.id);
    admin2 = await passwordUser('ADMIN', '/auth/admin/login');
    await grantAdminPermissions(admin2.id);
    driver = await passwordUser('DRIVER', '/auth/driver/login');
    await accessTests();
    await userReferralTests();
    await walletTests();
    await adminReferralTests();
    await configTests();
    await customCodeTests();
  } finally {
    await prisma.referralProgramConfig
      .update({ where: { id: 'default' }, data: real })
      .catch(() => undefined);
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
    console.error('\n❌ Referral API tests could not run:', err);
    process.exit(1);
  });
