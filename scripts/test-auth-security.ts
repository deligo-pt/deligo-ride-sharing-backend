/**
 * Security regression tests for customer authentication (audit findings C1-C3, H1-H6, M3 and M5-M8)
 * and for verified contact linking and profile preferences (section D), plus logout, OTP error,
 * send-limit and password reset regressions.
 *
 * Needs a LOCAL database and Redis, NODE_ENV=development and `pnpm run seed:dev`.
 * Run with `pnpm run test:auth-security`. No email, SMS or identity provider is contacted, and the
 * users and rides it creates are removed afterwards. It clears rate-limit counters in that Redis.
 */
import { network } from './helpers/local-only-env';
import {
  requestedKeySetUrls,
  signAppleToken,
  APPLE_TEST_AUDIENCE,
} from './helpers/fake-identity-providers';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import axios from 'axios';
import jwt from 'jsonwebtoken';
import { Client } from 'pg';
import { createApp } from '../src/app';
import { config } from '../src/config';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { AuthService, googleAuthClient } from '../src/modules/auth/auth.service';
import { verifyAccessToken } from '../src/middlewares/auth';
import { ContactService } from '../src/modules/profile/contact.service';
import { RideService } from '../src/modules/ride/ride.service';
import { OperatorService } from '../src/modules/operator/operator.service';
import { sendBulkGateSms } from '../src/utils/bulkgate';
import { sendEmail, emailService } from '../src/utils/email.service';

const RUN = crypto.randomBytes(4).toString('hex');
const EMAIL_PREFIX = `sec.${RUN}.`;
const GOOD_OTP = '123456';
const BAD_OTP = '000000';
// Written out rather than imported: it is part of the API contract.
const REPLACE_MESSAGE = 'Verified contact cannot be replaced directly';
const CLIENT = { userAgent: 'auth-security-test', ipAddress: '127.0.0.1' };

const createdUserIds = new Set<string>();
let emailCounter = 0;
const newEmail = (tag: string): string => `${EMAIL_PREFIX}${tag}.${++emailCounter}@deligo.test`;
const sha256 = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');

// ---------------------------------------------------------------------------- HTTP helpers

interface ApiResult {
  status: number;
  body: {
    code?: string;
    message?: string;
    data?: any;
    meta?: { attemptsRemaining?: number };
  };
  setCookies: string[];
}

let baseUrl = '';

const clearRateLimits = async (): Promise<void> => {
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
};

const call = async (
  method: string,
  route: string,
  options: {
    token?: string;
    body?: unknown;
    keepRateLimits?: boolean;
    /** The x-client-platform header; `null` sends none, as a browser would. */
    platform?: string | null;
    headers?: Record<string, string>;
  } = {},
): Promise<ApiResult> => {
  const platform = options.platform === undefined ? 'mobile' : options.platform;

  if (!options.keepRateLimits) await clearRateLimits();

  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(platform ? { 'x-client-platform': platform } : {}),
      ...options.headers,
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  return {
    status: response.status,
    body: (await response.json()) as ApiResult['body'],
    setCookies: response.headers.getSetCookie(),
  };
};

const post = (route: string, body: unknown): Promise<ApiResult> => call('POST', route, { body });

const ok = (result: ApiResult, label: string): any => {
  assert.ok(result.status < 300, `${label}: HTTP ${result.status} ${result.body.message}`);
  return result.body.data;
};

const expectStatus = (result: ApiResult, status: number, label: string): void => {
  assert.equal(result.status, status, `${label}: HTTP ${result.status} ${result.body.message}`);
};

// ---------------------------------------------------------------------------- fixtures

const resetOtpLimits = (contact: string): Promise<number> =>
  redis.del(`otp:cooldown:${contact}`, `otp:hourly:${contact}`);

type Contact = { email: string } | { contactNumber: string };

const requestOtp = async (contact: Contact): Promise<string> => {
  await resetOtpLimits('email' in contact ? contact.email : contact.contactNumber);
  return ok(await post('/auth/customer/request-otp', contact), 'request-otp').authSessionId;
};

const verifyOtp = (authSessionId: string, contact: Contact, otp = GOOD_OTP): Promise<ApiResult> =>
  post('/auth/customer/verify-otp', { authSessionId, otp, ...contact });

const signIn = async (contact: Contact): Promise<any> => {
  const data = ok(await verifyOtp(await requestOtp(contact), contact), 'verify-otp');
  createdUserIds.add(data.user.id);
  return data;
};

/** Driver and operator codes are random, so replace the stored hash with a known one. */
const startSignup = async (
  kind: 'driver' | 'operator',
  email: string,
): Promise<{ authSessionId: string; email: string }> => {
  const data = ok(
    await post(`/auth/${kind}/signup`, { email, password: 'Test@12345' }),
    `${kind} signup`,
  );
  const key = `auth:session:${data.authSessionId}`;
  const session = JSON.parse((await redis.get(key))!) as { otp: { codeHash: string } };
  session.otp.codeHash = sha256(GOOD_OTP);
  await redis.set(key, JSON.stringify(session), 'KEEPTTL');
  return { authSessionId: data.authSessionId, email };
};

const verifySignup = (
  kind: 'driver' | 'operator',
  session: { authSessionId: string; email: string },
  otp = GOOD_OTP,
): Promise<ApiResult> => post(`/auth/${kind}/verify-otp`, { ...session, otp });

const freeReservedPhone = async (): Promise<string> => {
  const candidates = [3, 4, 5, 6, 7, 8, 9].map((n) => `+35191000000${n}`);
  const taken = await prisma.user.findMany({
    where: { phone: { in: candidates } },
    select: { phone: true },
  });
  const free = candidates.find((phone) => !taken.some((user) => user.phone === phone));
  assert.ok(free, 'No free reserved test phone (+351910000003 to +351910000009)');
  await resetOtpLimits(free);
  return free;
};

const hasCustomerRecords = async (userId: string): Promise<boolean> =>
  (await prisma.customerProfile.count({ where: { userId } })) === 1 &&
  (await prisma.wallet.count({ where: { userId } })) === 1;

const removeCustomerRecords = async (userId: string): Promise<void> => {
  await prisma.customerProfile.deleteMany({ where: { userId } });
  await prisma.wallet.deleteMany({ where: { userId } });
};

const liveSessions = (userId: string): Promise<number> =>
  prisma.session.count({ where: { userId, isRevoked: false } });

/** Counts how many guesses were actually compared against the stored code. */
const countComparisons = async <T>(work: () => Promise<T>): Promise<[T, number]> => {
  const original = crypto.timingSafeEqual;
  let comparisons = 0;
  crypto.timingSafeEqual = (a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => {
    comparisons += 1;
    return original(a, b);
  };
  try {
    return [await work(), comparisons];
  } finally {
    crypto.timingSafeEqual = original;
  }
};

const messagesOf = (results: PromiseSettledResult<unknown>[]): string[] =>
  results.map((r) => (r.status === 'fulfilled' ? 'SUCCESS' : (r.reason as Error).message));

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
    const reason = (err instanceof Error ? err.message : String(err)).split('\n')[0];
    process.stdout.write(`❌ ${name}\n   ${reason}\n`);
  }
};

// ---------------------------------------------------------------------------- sessions and races

const refresh = (refreshToken: string): Promise<ApiResult> =>
  call('POST', '/auth/refresh-token', { body: { refreshToken }, keepRateLimits: true });

const sessionIdOf = (token: string): string =>
  (jwt.decode(token) as { sessionId: string }).sessionId;

const profileStatus = async (token: string): Promise<number> =>
  (await call('GET', '/profile/me', { token })).status;

const revocationReason = async (refreshToken: string): Promise<string | null> =>
  (await prisma.session.findUniqueOrThrow({ where: { tokenHash: sha256(refreshToken) } }))
    .revokedReason;

/**
 * Holds a row lock while `work` starts requests, so their order is decided by the test instead of by
 * timing. `queued(n)` resolves once n database sessions are waiting; they proceed in that order.
 */
const whileLocked = async <T>(
  lockSql: string,
  id: string,
  work: (queued: (count: number) => Promise<void>, db: Client) => Promise<T>,
): Promise<T> => {
  const blocker = new Client({ connectionString: config.database.url });
  await blocker.connect();
  const queued = async (count: number): Promise<void> => {
    let waiting = 0;
    for (let i = 0; i < 100 && waiting < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      // Asked outside the blocking transaction, which would only see cached statistics.
      const [row] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND datname = current_database()`;
      waiting = row.n;
    }
    assert.equal(waiting, count, `expected ${count} request(s) to be waiting on the lock`);
  };

  try {
    await blocker.query('BEGIN');
    await blocker.query(lockSql, [id]);
    const result = await work(queued, blocker);
    await blocker.query('COMMIT');
    return result;
  } finally {
    await blocker.end();
  }
};

const LOCK_USER = 'SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE';
const LOCK_SESSION = 'SELECT id FROM sessions WHERE id = $1 FOR UPDATE';

// ---------------------------------------------------------------------------- fake providers

/** Identity the stubbed Google and Facebook verifiers report on the next sign-in. */
const social = { sub: '', email: '' };

const providers: Record<'google' | 'facebook' | 'apple', () => Promise<ApiResult>> = {
  google: () => post('/auth/google', { idToken: 'stubbed' }),
  facebook: () => post('/auth/facebook', { accessToken: 'stubbed' }),
  apple: () =>
    post('/auth/apple', { idToken: signAppleToken({ sub: social.sub, email: social.email }) }),
};

/** An Apple sign-in whose token says the email has NOT been verified. */
const unverifiedAppleLogin = (): Promise<ApiResult> =>
  post('/auth/apple', {
    idToken: signAppleToken({ sub: social.sub, email: social.email, emailVerified: false }),
  });

/** Replaces only the calls to Google and Facebook. Returns a function that restores them. */
const installFakeProviders = (): (() => void) => {
  const originalVerifyIdToken = googleAuthClient.verifyIdToken.bind(googleAuthClient);
  const originalFetch = globalThis.fetch;

  googleAuthClient.verifyIdToken = (async () => ({
    getPayload: () => ({ sub: social.sub, email: social.email, email_verified: true }),
  })) as unknown as typeof googleAuthClient.verifyIdToken;

  globalThis.fetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith('https://graph.facebook.com/')) return originalFetch(input, init);
    const body = url.includes('/debug_token')
      ? { data: { is_valid: true, app_id: config.facebook.appId, user_id: social.sub } }
      : { id: social.sub, email: social.email };
    return new Response(JSON.stringify(body), { status: 200 });
  };

  return () => {
    googleAuthClient.verifyIdToken = originalVerifyIdToken;
    globalThis.fetch = originalFetch;
  };
};

// ---------------------------------------------------------------------------- H2

interface PreRegistration {
  email: string;
  userId: string;
  /** An old refresh token that has already been rotated once. */
  rotatedToken: string;
  tokens: { accessToken: string; refreshToken: string };
  signInAgain: () => Promise<ApiResult>;
}

/** Someone creates an account with another person's email through an unverified social login. */
const preRegister = async (via: 'facebook' | 'apple'): Promise<PreRegistration> => {
  const email = newEmail(`prereg-${via}`);
  const identity = { sub: `prereg-${via}-${RUN}-${emailCounter}`, email };
  const signInAgain = (): Promise<ApiResult> => {
    Object.assign(social, identity);
    return via === 'facebook' ? providers.facebook() : unverifiedAppleLogin();
  };

  const data = ok(await signInAgain(), 'pre-registration');
  createdUserIds.add(data.user.id);
  const rotated = ok(await refresh(data.tokens.refreshToken), 'first rotation').tokens;
  // A phone nobody proved and a push FID: both would keep reaching this person.
  await prisma.user.update({
    where: { id: data.user.id },
    data: {
      phone: `+1555${crypto.randomInt(1_000_000, 9_999_999)}`,
      fid: `their-device-${crypto.randomInt(1_000_000_000)}`,
    },
  });

  return {
    email,
    userId: data.user.id,
    rotatedToken: data.tokens.refreshToken,
    tokens: rotated,
    signInAgain,
  };
};

const assertPreRegistrantLockedOut = async (
  squatter: PreRegistration,
  owner: any,
): Promise<void> => {
  assert.equal(owner.user.id, squatter.userId, 'the owner should receive the existing account');
  const stored = await prisma.user.findUniqueOrThrow({
    where: { id: squatter.userId },
    omit: { fid: false },
  });
  assert.equal(stored.isEmailVerified, true);
  assert.equal(stored.phone, null, 'unproven phone number was kept');
  assert.equal(stored.fid, null, 'push FID was kept');

  assert.equal(await profileStatus(squatter.tokens.accessToken), 401, 'old access token');
  expectStatus(await refresh(squatter.tokens.refreshToken), 401, 'old refresh token');
  expectStatus(await refresh(squatter.rotatedToken), 401, 'old rotated token');
  const retry = await squatter.signInAgain();
  assert.ok(retry.status >= 400, `old social login still works: HTTP ${retry.status}`);

  // None of those attempts may sign the owner out.
  assert.equal(await profileStatus(owner.tokens.accessToken), 200, "owner's access token");
  expectStatus(await refresh(owner.tokens.refreshToken), 200, "owner's refresh token");
};

const activeProviders = async (userId: string): Promise<string[]> =>
  (await prisma.account.findMany({ where: { userId, isDeleted: false } }))
    .map((account) => account.provider)
    .sort();

async function preRegistrationTests(): Promise<void> {
  section('H2: whoever pre-registered an email loses access once its owner proves it');

  for (const via of ['facebook', 'apple'] as const) {
    await test(`unverified ${via} account, then the owner's email code`, async () => {
      const squatter = await preRegister(via);
      const owner = await signIn({ email: squatter.email });
      await assertPreRegistrantLockedOut(squatter, owner);
      assert.deepEqual(await activeProviders(squatter.userId), []);
    });
  }

  for (const prover of ['google', 'apple'] as const) {
    await test(`unverified facebook account: a verified ${prover} login is not linked, the email code recovers it`, async () => {
      const squatter = await preRegister('facebook');
      Object.assign(social, { sub: `owner-${prover}-${RUN}`, email: squatter.email });
      const refused = await providers[prover]();
      expectStatus(refused, 409, `${prover} login`);
      assert.equal(refused.body.code, 'AUTH_SOCIAL_LINK_REQUIRED');
      assert.deepEqual(await activeProviders(squatter.userId), ['FACEBOOK']);

      const owner = await signIn({ email: squatter.email });
      await assertPreRegistrantLockedOut(squatter, owner);
      assert.deepEqual(await activeProviders(squatter.userId), []);
    });
  }

  await test('an Apple link that later reports the email verified evicts earlier sessions', async () => {
    const squatter = await preRegister('apple');
    // Same Apple identity as before; only now does Apple say the email is verified.
    const owner = ok(await providers.apple(), 'verified apple login');
    assert.equal(owner.user.id, squatter.userId);
    assert.deepEqual(await activeProviders(squatter.userId), ['APPLE']);
    assert.equal(await profileStatus(squatter.tokens.accessToken), 401);
    expectStatus(await refresh(squatter.tokens.refreshToken), 401, 'old refresh token');
    assert.equal(await profileStatus(owner.tokens.accessToken), 200);
  });

  for (const [name, login] of [
    ['Apple (email_verified=false)', unverifiedAppleLogin],
    ['Facebook', providers.facebook],
  ] as const) {
    await test(`${name} cannot reach an account that already uses the email`, async () => {
      const email = newEmail('unverified-vs-owner');
      const owner = await signIn({ email });
      Object.assign(social, { sub: `intruder-${RUN}-${emailCounter}`, email });
      expectStatus(await login(), 409, name);
      assert.deepEqual(await activeProviders(owner.user.id), ['CREDENTIALS']);
      assert.equal(await profileStatus(owner.tokens.accessToken), 200);
    });
  }

  await test('a verified account is not auto-linked, and keeps its sessions', async () => {
    const email = newEmail('verified');
    const first = await signIn({ email });
    await signIn({ email });
    Object.assign(social, { sub: `verified-google-${RUN}`, email });
    const refused = await providers.google();
    expectStatus(refused, 409, 'google');
    assert.equal(refused.body.code, 'AUTH_SOCIAL_LINK_REQUIRED');
    assert.equal(await liveSessions(first.user.id), 2);
    assert.equal(await profileStatus(first.tokens.accessToken), 200);
    assert.deepEqual(await activeProviders(first.user.id), ['CREDENTIALS']);
  });

  await test('the lock-out holds even if the Redis revocation marker is lost', async () => {
    const squatter = await preRegister('facebook');
    await signIn({ email: squatter.email });
    await redis.del(`revoked:user:${squatter.userId}`);
    assert.equal(await profileStatus(squatter.tokens.accessToken), 401);
  });

  await test('a refresh already in progress cannot survive the claim', async () => {
    const squatter = await preRegister('facebook');
    const authSessionId = await requestOtp({ email: squatter.email });
    await clearRateLimits();
    const [theirRefresh, ownerLogin] = await whileLocked(
      LOCK_USER,
      squatter.userId,
      async (queued) => {
        const first = refresh(squatter.tokens.refreshToken);
        await queued(1);
        const second = call('POST', '/auth/customer/verify-otp', {
          body: { authSessionId, email: squatter.email, otp: GOOD_OTP },
          keepRateLimits: true,
        });
        await queued(2);
        return [first, second] as const;
      },
    ).then((pending) => Promise.all(pending));

    const owner = ok(ownerLogin, 'owner login');
    if (theirRefresh.status === 200) {
      const { accessToken, refreshToken } = theirRefresh.body.data.tokens;
      assert.equal(await profileStatus(accessToken), 401, 'rotated access token survived');
      expectStatus(await refresh(refreshToken), 401, 'rotated refresh token survived');
    }
    assert.equal(await liveSessions(squatter.userId), 1);
    assert.equal(await profileStatus(owner.tokens.accessToken), 200);
  });

  await test('a social sign-in already in progress cannot survive the claim', async () => {
    const squatter = await preRegister('facebook');
    const authSessionId = await requestOtp({ email: squatter.email });
    const [ownerLogin, theirLogin] = await whileLocked(
      LOCK_USER,
      squatter.userId,
      async (queued) => {
        const first = call('POST', '/auth/customer/verify-otp', {
          body: { authSessionId, email: squatter.email, otp: GOOD_OTP },
          keepRateLimits: true,
        });
        await queued(1);
        // Starts while their link still exists; it is removed before their session is created.
        const second = squatter.signInAgain();
        await queued(2);
        return [first, second] as const;
      },
    ).then((pending) => Promise.all(pending));

    ok(ownerLogin, 'owner login');
    expectStatus(theirLogin, 401, 'in-flight social sign-in');
    assert.equal(await liveSessions(squatter.userId), 1);
  });
}

// ---------------------------------------------------------------------------- H3, H4

/** The refresh cookie of one portal. The pre-portal `refreshToken` cookie is only ever cleared. */
const cookieValue = (result: ApiResult, portal = 'customer'): string => {
  const name = `rt_${portal}=`;
  const cookie = result.setCookies.find((c) => c.startsWith(name));
  assert.ok(cookie, `no ${name} cookie was set`);
  for (const attribute of [/;\s*HttpOnly/i, /;\s*Path=\/api\/v1\/auth/i, /;\s*SameSite=Lax/i]) {
    assert.match(cookie, attribute);
  }
  return decodeURIComponent(cookie.slice(name.length).split(';')[0]);
};

async function cookieTests(): Promise<void> {
  section('H3 and H4: web clients receive the refresh token only as an HttpOnly cookie');

  const verifyAs = async (
    email: string,
    platform: string | null,
    extra: Record<string, unknown> = {},
  ): Promise<ApiResult> => {
    const authSessionId = await requestOtp({ email });
    const result = await call('POST', '/auth/customer/verify-otp', {
      body: { authSessionId, email, otp: GOOD_OTP, ...extra },
      platform,
    });
    if (result.body.data?.user) createdUserIds.add(result.body.data.user.id);
    return result;
  };

  for (const [label, platform] of [
    ['a browser (no platform header)', null],
    ['x-client-platform: web', 'web'],
  ] as const) {
    await test(`customer verify-otp for ${label}: cookie only, new and returning`, async () => {
      const email = newEmail('web-login');
      for (const expected of [201, 200]) {
        const result = await verifyAs(email, platform);
        expectStatus(result, expected, 'verify');
        assert.ok(result.body.data.tokens.accessToken);
        assert.ok(!('refreshToken' in result.body.data.tokens), 'refresh token in JSON');
        const token = cookieValue(result);
        assert.ok(!JSON.stringify(result.body).includes(token));
        assert.match(result.setCookies.join(), /Max-Age=86400/i);
      }
    });
  }

  await test('customer verify-otp for mobile: token in JSON, cookie also set', async () => {
    const result = await verifyAs(newEmail('mobile-login'), 'mobile');
    assert.equal(result.body.data.tokens.refreshToken, cookieValue(result));
  });

  await test('a cookie session never gets its new refresh token in JSON', async () => {
    let cookie = cookieValue(await verifyAs(newEmail('cookie-refresh'), null));
    const attempts: [string, Parameters<typeof call>[2]][] = [
      ['plain', { body: {}, platform: null }],
      ['includeRefreshToken', { body: { includeRefreshToken: true }, platform: null }],
      ['mobile header', { body: {}, platform: 'mobile' }],
      ['x-platform header', { body: {}, platform: null, headers: { 'x-platform': 'ios' } }],
      ['app user agent', { body: {}, platform: null, headers: { 'user-agent': 'okhttp/4' } }],
      ['empty body token', { body: { refreshToken: '', includeRefreshToken: true } }],
    ];
    for (const [label, options] of attempts) {
      const result = await call('POST', '/auth/refresh-token', {
        ...options,
        headers: { ...options?.headers, cookie: `rt_customer=${cookie}` },
      });
      expectStatus(result, 200, label);
      assert.ok(!('refreshToken' in result.body.data.tokens), `${label}: token in JSON`);
      const next = cookieValue(result);
      assert.notEqual(next, cookie, `${label}: cookie not rotated`);
      assert.ok(!JSON.stringify(result.body).includes(next), label);
      cookie = next;
    }
  });

  await test('a mobile client that sends its token in the body still receives the new one', async () => {
    const login = await verifyAs(newEmail('body-refresh'), 'mobile');
    const result = await refresh(login.body.data.tokens.refreshToken);
    assert.equal(result.body.data.tokens.refreshToken, cookieValue(result));
  });

  await test('CORS allows the platform headers from an allowed web origin', async () => {
    const origin = config.cors.allowedOrigins[0];
    const preflight = await fetch(`${baseUrl}/auth/refresh-token`, {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type,x-client-platform',
      },
    });
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
    assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /x-client-platform/i);
  });
}

// ---------------------------------------------------------------------------- M3

async function revocationReasonTests(): Promise<void> {
  section('M3: only reuse of a rotated token signs the user out everywhere');

  const devices = async (): Promise<{ userId: string; a: any; b: any }> => {
    const email = newEmail('m3');
    const a = await signIn({ email });
    const b = await signIn({ email });
    return { userId: a.user.id, a: a.tokens, b: b.tokens };
  };

  const assertOtherDeviceAlive = async (userId: string, device: any): Promise<void> => {
    assert.equal(await redis.exists(`revoked:user:${userId}`), 0, 'a global revocation ran');
    assert.equal(await profileStatus(device.accessToken), 200, 'other device access token');
    expectStatus(await refresh(device.refreshToken), 200, 'other device refresh');
  };

  for (const [label, withBearer] of [
    ['with the access token', true],
    ['with only the refresh token', false],
  ] as const) {
    await test(`replaying a token after logout (${label}) is just refused`, async () => {
      const { userId, a, b } = await devices();
      ok(
        await call('POST', '/auth/logout', {
          token: withBearer ? a.accessToken : undefined,
          body: { refreshToken: a.refreshToken },
        }),
        'logout',
      );
      assert.equal(await revocationReason(a.refreshToken), 'LOGGED_OUT');
      for (let i = 0; i < 2; i++) {
        const replay = await refresh(a.refreshToken);
        expectStatus(replay, 401, 'replay');
        assert.match(replay.body.message ?? '', /logged out/);
      }
      await assertOtherDeviceAlive(userId, b);
    });
  }

  await test('rotation is recorded, and logout cannot relabel a rotated token', async () => {
    const { userId, a, b } = await devices();
    const next = ok(await refresh(a.refreshToken), 'rotation').tokens;
    assert.equal(await revocationReason(a.refreshToken), 'ROTATED');
    // Logging out with the old token must not turn later reuse into a harmless replay.
    ok(await post('/auth/logout', { refreshToken: a.refreshToken }), 'logout');
    assert.equal(await revocationReason(a.refreshToken), 'ROTATED');
    expectStatus(await refresh(a.refreshToken), 401, 'reuse');
    assert.equal(await liveSessions(userId), 0);
    expectStatus(await refresh(next.refreshToken), 401, 'descendant');
    expectStatus(await refresh(b.refreshToken), 401, 'other device');
  });

  // The client refreshed but still holds the access token from before: the two credentials now name
  // different sessions.
  for (const transport of ['body', 'cookie'] as const) {
    await test(`logout with a stale access token ends the current session (refresh token in ${transport})`, async () => {
      const { userId, a, b } = await devices();
      const next = ok(await refresh(a.refreshToken), 'rotation').tokens;
      assert.equal(await profileStatus(a.accessToken), 200, 'stale access token still accepted');

      const result = await call('POST', '/auth/logout', {
        token: a.accessToken,
        ...(transport === 'body'
          ? { body: { refreshToken: next.refreshToken } }
          : {
              body: {},
              platform: null,
              headers: { cookie: `rt_customer=${next.refreshToken}` },
            }),
      });
      ok(result, 'logout');

      assert.equal(await revocationReason(next.refreshToken), 'LOGGED_OUT');
      // Kept as ROTATED, so that replaying it is still treated as theft.
      assert.equal(await revocationReason(a.refreshToken), 'ROTATED');
      for (const token of [a.accessToken, next.accessToken]) {
        assert.equal(await redis.exists(`revoked:session:${sessionIdOf(token)}`), 1, 'no marker');
        assert.equal(await profileStatus(token), 401, 'access token still works');
      }
      const replay = await refresh(next.refreshToken);
      expectStatus(replay, 401, 'current refresh token');
      assert.match(replay.body.message ?? '', /logged out/);
      await assertOtherDeviceAlive(userId, b);
    });
  }

  await test('logout ends both sessions when the two tokens belong to different ones', async () => {
    const email = newEmail('m3-two');
    const a = (await signIn({ email })).tokens;
    const b = (await signIn({ email })).tokens;
    const third = await signIn({ email });
    ok(
      await call('POST', '/auth/logout', {
        token: a.accessToken,
        body: { refreshToken: b.refreshToken },
      }),
      'logout',
    );
    for (const device of [a, b]) {
      assert.equal(await revocationReason(device.refreshToken), 'LOGGED_OUT');
      assert.equal(await profileStatus(device.accessToken), 401, 'access token still works');
      expectStatus(await refresh(device.refreshToken), 401, 'refresh still works');
    }
    await assertOtherDeviceAlive(third.user.id, third.tokens);
  });

  await test('logout accepts an expired refresh token, but not one signed by someone else', async () => {
    const { a, b } = await devices();
    const claims = (token: string): { sub: string; sessionId: string } => {
      const { sub, sessionId } = jwt.decode(token) as { sub: string; sessionId: string };
      return { sub, sessionId };
    };
    // Stored as the session's own token, so only the signature can tell this one apart.
    const storeAs = async (current: string, replacement: string): Promise<void> => {
      await prisma.session.update({
        where: { tokenHash: sha256(current) },
        data: { tokenHash: sha256(replacement) },
      });
    };

    const forged = jwt.sign(claims(a.refreshToken), 'x'.repeat(48), { expiresIn: 60 });
    await storeAs(a.refreshToken, forged);
    ok(await post('/auth/logout', { refreshToken: forged }), 'forged logout');
    assert.equal(await revocationReason(forged), null);
    assert.equal(await profileStatus(a.accessToken), 200);

    const expired = jwt.sign(claims(b.refreshToken), config.jwt.refreshSecret, { expiresIn: -60 });
    await storeAs(b.refreshToken, expired);
    ok(await post('/auth/logout', { refreshToken: expired }), 'expired logout');
    assert.equal(await revocationReason(expired), 'LOGGED_OUT');
    assert.equal(await profileStatus(b.accessToken), 401);
  });

  await test('a logout that overtakes a refresh does not sign out other devices', async () => {
    const { userId, a, b } = await devices();
    const session = await prisma.session.findUniqueOrThrow({
      where: { tokenHash: sha256(a.refreshToken) },
    });
    await clearRateLimits();
    const pending = await whileLocked(LOCK_SESSION, session.id, async (queued, db) => {
      const request = refresh(a.refreshToken);
      await queued(1);
      await db.query(
        `UPDATE sessions SET "isRevoked" = true, "revokedReason" = 'LOGGED_OUT' WHERE id = $1`,
        [session.id],
      );
      return { request };
    });
    const result = await pending.request;
    expectStatus(result, 401, 'overtaken refresh');
    assert.match(result.body.message ?? '', /logged out/);
    await assertOtherDeviceAlive(userId, b);
  });

  await test('after a global revocation, old tokens cannot sign the user out again', async () => {
    const email = newEmail('m3-replay');
    const old = await signIn({ email });
    const rotated = ok(await refresh(old.tokens.refreshToken), 'rotation').tokens;
    await AuthService.revokeAllUserSessions(old.user.id);

    // Signing in straight away must work, even within the same second as the revocation.
    const fresh = await signIn({ email });
    assert.equal(await profileStatus(fresh.tokens.accessToken), 200, 'new access token');
    await redis.del(`revoked:user:${old.user.id}`);

    expectStatus(await refresh(old.tokens.refreshToken), 401, 'old rotated token');
    expectStatus(await refresh(rotated.refreshToken), 401, 'old current token');
    await assertOtherDeviceAlive(old.user.id, fresh.tokens);
  });
}

// ---------------------------------------------------------------------------- M5

async function accountStatusTests(): Promise<void> {
  section('M5: account status is enforced on every request');

  const setUser = (id: string, data: Record<string, unknown>): Promise<unknown> =>
    prisma.user.update({ where: { id }, data });

  const statuses = async (token: string): Promise<number[]> =>
    Promise.all(
      ['/profile/me', '/rides'].map(async (route) => (await call('GET', route, { token })).status),
    );

  for (const [label, change] of [
    ['SUSPENDED', { status: 'SUSPENDED' }],
    ['DEACTIVATED', { status: 'DEACTIVATED' }],
    ['PENDING_VERIFICATION (customer)', { status: 'PENDING_VERIFICATION' }],
    ['soft-deleted', { isDeleted: true, deletedAt: new Date() }],
  ] as const) {
    await test(`${label} in the database: the existing access token stops working`, async () => {
      const user = await signIn({ email: newEmail('m5') });
      const { accessToken } = user.tokens;
      assert.deepEqual(await statuses(accessToken), [200, 200]);
      await setUser(user.user.id, change);
      assert.deepEqual(await statuses(accessToken), [401, 401]);
      // Sockets authenticate through the same function.
      await assert.rejects(verifyAccessToken(accessToken), /not active/);
      assert.ok((await refresh(user.tokens.refreshToken)).status >= 400);
    });
  }

  await test('a removed account is refused, and a reactivated one works again', async () => {
    const user = await signIn({ email: newEmail('m5-back') });
    await setUser(user.user.id, { status: 'SUSPENDED' });
    assert.equal(await profileStatus(user.tokens.accessToken), 401);
    await setUser(user.user.id, { status: 'ACTIVE' });
    assert.equal(await profileStatus(user.tokens.accessToken), 200);
    await prisma.user.delete({ where: { id: user.user.id } });
    assert.equal(await profileStatus(user.tokens.accessToken), 401);
  });

  for (const [kind, route] of [
    ['driver', '/kyc/status'],
    ['operator', '/operator/onboarding/status'],
  ] as const) {
    await test(`a pending ${kind} can still onboard, until suspended`, async () => {
      const data = ok(
        await verifySignup(kind, await startSignup(kind, newEmail(`m5-${kind}`))),
        'signup',
      );
      assert.equal(data.user.status, 'PENDING_VERIFICATION');
      const get = async (): Promise<number> =>
        (await call('GET', route, { token: data.tokens.accessToken })).status;
      assert.equal(await get(), 200);
      await setUser(data.user.id, { status: 'SUSPENDED' });
      assert.equal(await get(), 401);
    });
  }

  await test('a session revoked only in the database is refused without a Redis marker', async () => {
    const user = await signIn({ email: newEmail('m5-marker') });
    const hash = sha256(user.tokens.refreshToken);
    const mark = (revokedReason: 'ROTATED' | 'REVOKED'): Promise<unknown> =>
      prisma.session.update({
        where: { tokenHash: hash },
        data: { isRevoked: true, revokedReason },
      });
    await mark('ROTATED');
    assert.equal(await profileStatus(user.tokens.accessToken), 200, 'in-flight after rotation');
    await mark('REVOKED');
    assert.equal(await profileStatus(user.tokens.accessToken), 401);
  });
}

// ---------------------------------------------------------------------------- M6, M7

/** Runs `work` and returns everything it wrote to the console. */
const captureLogs = async (work: () => Promise<unknown>): Promise<string> => {
  const methods = ['log', 'info', 'warn', 'error'] as const;
  const originals = methods.map((method) => console[method].bind(console));
  const lines: string[] = [];
  for (const method of methods) {
    console[method] = (...args: unknown[]) => {
      lines.push(
        args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '),
      );
    };
  }
  try {
    await work();
  } finally {
    methods.forEach((method, i) => (console[method] = originals[i]));
  }
  return lines.join('\n');
};

/** Answers BulkGate calls locally. Nothing reaches the network. */
const withBulkGate = async <T>(
  respond: (payload: { number: string; text: string }) => unknown,
  work: () => Promise<T>,
): Promise<T> => {
  const blocked = axios.post.bind(axios);
  axios.post = (async (_url: string, payload: { number: string; text: string }) => ({
    data: respond(payload),
  })) as typeof axios.post;
  try {
    return await work();
  } finally {
    axios.post = blocked;
  }
};

const ACCEPTED = { data: { status: 'accepted', sms_id: 'test-1' } };
const randomPhone = (): string => `+35191${crypto.randomInt(2_000_000, 9_999_999)}`;
const isDeliveryError = { code: 'SMS_DELIVERY_FAILED', statusCode: 502 };

async function deliveryTests(): Promise<void> {
  section('M6: a failed SMS is reported as a failure');

  await test("BulkGate's documented success responses are accepted", async () => {
    const sent: string[] = [];
    for (const status of ['accepted', 'scheduled']) {
      await withBulkGate(
        (payload) => {
          sent.push(payload.number);
          return { data: { status, sms_id: 'test-1' } };
        },
        () => sendBulkGateSms('+351912000001', 'hello'),
      );
    }
    assert.deepEqual(sent, ['351912000001', '351912000001']);
  });

  await test('rejected and unrecognised responses throw', async () => {
    for (const body of [
      { data: { status: 'error' } },
      { data: { status: 'blacklisted' } },
      { data: { status: 'invalid_number' } },
      { type: 'unknown_identity', code: 401, error: 'Unknown identity', detail: null },
      {},
      '<html>maintenance</html>',
      undefined,
    ]) {
      await assert.rejects(
        withBulkGate(
          () => body,
          () => sendBulkGateSms('+351912000001', 'hello'),
        ),
        isDeliveryError,
        JSON.stringify(body),
      );
    }
  });

  await test('network and HTTP failures throw', async () => {
    await assert.rejects(
      withBulkGate(
        () => {
          throw new Error('socket hang up');
        },
        () => sendBulkGateSms('+351912000001', 'hello'),
      ),
      isDeliveryError,
    );
  });

  await test('reserved development numbers are skipped without calling BulkGate', async () => {
    let calls = 0;
    await withBulkGate(
      () => (calls += 1),
      () => sendBulkGateSms('+351910000009', 'hello'),
    );
    assert.equal(calls, 0);
  });

  await test('OTP request and resend return 502 when the SMS fails', async () => {
    const contactNumber = randomPhone();
    await resetOtpLimits(contactNumber);
    const before = (await redis.keys('auth:session:*')).length;
    const failed = await withBulkGate(
      () => ({ data: { status: 'error' } }),
      () => post('/auth/customer/request-otp', { contactNumber }),
    );
    expectStatus(failed, 502, 'request-otp');
    assert.equal(failed.body.code, 'SMS_DELIVERY_FAILED');
    assert.equal((await redis.keys('auth:session:*')).length, before, 'session left behind');
    assert.equal(await redis.exists(`otp:cooldown:${contactNumber}`), 0, 'cooldown not released');

    const started = await withBulkGate(
      () => ACCEPTED,
      () => post('/auth/customer/request-otp', { contactNumber }),
    );
    const { authSessionId } = ok(started, 'request-otp');
    const key = `auth:session:${authSessionId}`;
    const stored = JSON.parse((await redis.get(key))!) as { lastSentAt: number };
    stored.lastSentAt = 0;
    await redis.set(key, JSON.stringify(stored), 'KEEPTTL');
    const resent = await withBulkGate(
      () => ({ data: { status: 'error' } }),
      () => post('/auth/customer/resend-otp', { authSessionId }),
    );
    expectStatus(resent, 502, 'resend-otp');
    await redis.del(key);
    await resetOtpLimits(contactNumber);
  });

  await test('an SOS reports only the messages that were actually accepted', async () => {
    const user = await signIn({ email: newEmail('sos') });
    await prisma.emergencyContact.createMany({
      data: ['+351912000011', '+351912000012'].map((phoneNumber) => ({
        userId: user.user.id,
        name: 'Contact',
        phoneNumber,
        relation: 'friend',
      })),
    });
    const result = await withBulkGate(
      (payload) => (payload.number.endsWith('11') ? ACCEPTED : { data: { status: 'error' } }),
      () =>
        call('POST', '/safety/sos', {
          token: user.tokens.accessToken,
          body: { lat: 38.72, lng: -9.14 },
        }),
    );
    assert.equal(ok(result, 'sos').smsSentTo, 1);
  });

  section('M7: sign-in codes and invite links stay out of logs outside development');

  const SECRET_CODE = '918273';
  const INVITE_URL = `https://admin.example/set-password?token=${RUN}secret`;

  /** What a production or staging server sees. */
  const asDeployedServer = async (work: () => Promise<void>): Promise<void> => {
    const mutable = config as unknown as {
      isExplicitDevelopment: boolean;
      bulkgate: { applicationId?: string; applicationToken?: string };
    };
    const saved = { dev: mutable.isExplicitDevelopment, ...mutable.bulkgate };
    mutable.isExplicitDevelopment = false;
    try {
      await work();
    } finally {
      mutable.isExplicitDevelopment = saved.dev;
      mutable.bulkgate.applicationId = saved.applicationId;
      mutable.bulkgate.applicationToken = saved.applicationToken;
    }
  };

  await test('unconfigured SMS and email fail without printing their content', async () => {
    await asDeployedServer(async () => {
      Object.assign(config.bulkgate, { applicationId: undefined, applicationToken: undefined });
      let emailSucceeded = true;
      const logs = await captureLogs(async () => {
        await assert.rejects(
          sendBulkGateSms('+351912000001', `Your code is ${SECRET_CODE}`),
          isDeliveryError,
        );
        for (const [template, data] of [
          ['otp-verification', { otpCode: SECRET_CODE, expiryMinutes: 5, preferredLanguage: 'EN' }],
          ['admin-invite', { name: 'A', inviteUrl: INVITE_URL, role: 'ADMIN', expiresInHours: 24 }],
        ] as const) {
          const result = await sendEmail({
            to: 'someone@example.com',
            subject: 's',
            template,
            data,
          });
          emailSucceeded = result.success;
          assert.equal(emailSucceeded, false, `${template} reported success`);
        }
      });
      assert.ok(!logs.includes(SECRET_CODE) && !logs.includes(INVITE_URL), logs);
    });
  });

  await test('provider errors that echo the message or token are not logged', async () => {
    const logs = await captureLogs(() =>
      assert.rejects(
        withBulkGate(
          (payload) => ({ error: `bad text: ${payload.text}`, data: { status: payload.text } }),
          () => sendBulkGateSms('+351912000001', `Your code is ${SECRET_CODE}`),
        ),
        isDeliveryError,
      ),
    );
    assert.ok(!logs.includes(SECRET_CODE), logs);
    assert.ok(!logs.includes('local-test-placeholder'), 'application token logged');
  });
}

// ---------------------------------------------------------------------------- M8

async function safeDefaultTests(): Promise<void> {
  section('M8: production unless development is asked for');

  await test('docker-compose defaults every service to production', async () => {
    const compose = fs.readFileSync(path.join(__dirname, '..', 'docker-compose.yml'), 'utf8');
    const lines = compose.split('\n').filter((line) => line.trim().startsWith('NODE_ENV:'));
    assert.equal(lines.length, 3);
    lines.forEach((line) => assert.equal(line.trim(), 'NODE_ENV: ${NODE_ENV:-production}'));
  });

  /** Loads src/config in a separate process that sees only these variables. */
  const bootConfig = (extra: Record<string, string>): { ok: boolean; output: string } => {
    const base = {
      PATH: process.env.PATH ?? '',
      DOTENV_CONFIG_PATH: '/dev/null',
      TS_NODE_TRANSPILE_ONLY: 'true',
      DATABASE_URL: 'postgresql://x:x@127.0.0.1:1/x',
      JWT_SECRET: crypto.randomBytes(32).toString('hex'),
      JWT_ACCESS_SECRET: crypto.randomBytes(32).toString('hex'),
      JWT_REFRESH_SECRET: crypto.randomBytes(32).toString('hex'),
      RUSTFS_ENDPOINT: 'http://127.0.0.1:1',
      RUSTFS_ACCESS_KEY: 'a',
      RUSTFS_SECRET_KEY: 'b',
      RUSTFS_BUCKET: 'c',
      ADMIN_FRONTEND_URL: 'https://admin.example.com',
      DATA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
      // Production requires an explicit payment provider; these are throwaway values, never sent anywhere.
      PAYMENT_DEFAULT_PROVIDER: 'STRIPE',
      STRIPE_SECRET_KEY: `sk_test_${crypto.randomBytes(16).toString('hex')}`,
      STRIPE_WEBHOOK_SECRET: `whsec_${crypto.randomBytes(16).toString('hex')}`,
      PAYMENT_RETURN_URL: 'https://app.example.com/payments/return',
      PAYMENT_CANCEL_URL: 'https://app.example.com/payments/cancel',
    };
    const script =
      "const { config } = require('./src/config'); " +
      'console.info(config.env, config.isDevelopment, config.isExplicitDevelopment)';
    try {
      const output = execFileSync(process.execPath, ['-r', 'ts-node/register', '-e', script], {
        env: { ...base, ...extra },
        cwd: path.join(__dirname, '..'),
        stdio: 'pipe',
      }).toString();
      return { ok: true, output };
    } catch (err) {
      const failed = err as { stdout: Buffer; stderr: Buffer };
      return { ok: false, output: `${String(failed.stdout)}${String(failed.stderr)}` };
    }
  };

  const delivery = {
    SMTP_USER: 'u',
    SMTP_PASS: 'p',
    BULKGATE_APPLICATION_ID: 'i',
    BULKGATE_APPLICATION_TOKEN: 't',
  };

  await test('an unset NODE_ENV runs as production', async () => {
    const result = bootConfig(delivery);
    assert.ok(result.ok, result.output);
    assert.match(result.output, /production false false/);
  });

  await test('production refuses to start without SMS and email credentials', async () => {
    const result = bootConfig({ NODE_ENV: 'production' });
    assert.equal(result.ok, false, 'started without credentials');
    for (const name of Object.keys(delivery)) assert.match(result.output, new RegExp(name));
  });

  await test('development still works when asked for; "staging" is rejected', async () => {
    assert.match(bootConfig({ NODE_ENV: 'development' }).output, /development true true/);
    assert.equal(bootConfig({ ...delivery, NODE_ENV: 'staging' }).ok, false);
  });
}

// ---------------------------------------------------------------------------- C1

async function appleTests(): Promise<void> {
  section('C1: Apple sign-in accepts only genuine Apple tokens');

  await test('demo_apple_token_<email> cannot sign in as an existing customer', async () => {
    const email = newEmail('apple-victim');
    const victim = await signIn({ email });
    const before = await prisma.session.count({ where: { userId: victim.user.id } });

    for (const idToken of [
      `demo_apple_token_${email}`,
      'demo_apple_token_',
      `demo_apple_token_noemail_${RUN}`,
      `demo_apple_token_${RUN}`,
    ]) {
      const result = await post('/auth/apple', { idToken });
      if (result.body.data?.user) createdUserIds.add(result.body.data.user.id);
      expectStatus(result, 401, idToken.slice(0, 30));
    }
    assert.equal(await prisma.session.count({ where: { userId: victim.user.id } }), before);
    assert.ok(!('demoMode' in config.apple), 'config.apple.demoMode still exists');
  });

  await test('a correctly signed token with the right issuer and audience still works', async () => {
    const email = newEmail('apple-real');
    const result = await post('/auth/apple', {
      idToken: signAppleToken({ sub: `apple-${RUN}-real`, email }),
    });
    const data = ok(result, 'apple login');
    createdUserIds.add(data.user.id);
    assert.equal(data.user.email, email);
    assert.deepEqual(requestedKeySetUrls, ['https://appleid.apple.com/auth/keys']);
  });

  await test('bad signature, audience, issuer, expiry and unsigned tokens are rejected', async () => {
    const sub = `apple-${RUN}-forged`;
    const email = newEmail('apple-forged');
    const unsigned = jwt.sign(
      { sub, email, email_verified: true, iss: 'https://appleid.apple.com' },
      null,
      { algorithm: 'none', audience: APPLE_TEST_AUDIENCE },
    );
    const forged: Record<string, string> = {
      'wrong signing key': signAppleToken({ sub, email, signWithAttackerKey: true }),
      'wrong audience': signAppleToken({ sub, email, audience: 'com.attacker.app' }),
      'wrong issuer': signAppleToken({ sub, email, issuer: 'https://attacker.example' }),
      expired: signAppleToken({ sub, email, expiresInSeconds: -60 }),
      unsigned,
    };
    for (const [label, idToken] of Object.entries(forged)) {
      expectStatus(await post('/auth/apple', { idToken }), 401, label);
    }
    assert.equal(await prisma.user.count({ where: { email } }), 0);
  });
}

// ---------------------------------------------------------------------------- C2

async function phoneTests(): Promise<void> {
  section('C2: an unverified phone number cannot capture an SMS sign-in');

  await test('PATCH /profile/me rejects phone for customers and changes nothing', async () => {
    const attacker = await signIn({ email: newEmail('patch') });
    const phone = await freeReservedPhone();
    const result = await call('PATCH', '/profile/me', {
      token: attacker.tokens.accessToken,
      body: { firstName: 'Changed', phone },
    });
    assert.ok(result.status >= 400 && result.status < 500, `HTTP ${result.status}`);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: attacker.user.id } });
    assert.equal(stored.phone, null);
    assert.equal(stored.firstName, null);
  });

  await test('PATCH /profile/me rejects phone for drivers too', async () => {
    const driver = ok(
      await post('/auth/driver/login', {
        email: 'driver.ready@deligo.test',
        password: 'Driver@123',
      }),
      'driver login',
    );
    const before = await prisma.user.findUniqueOrThrow({ where: { id: driver.user.id } });
    const result = await call('PATCH', '/profile/me', {
      token: driver.tokens.accessToken,
      body: { phone: await freeReservedPhone() },
    });
    assert.ok(result.status >= 400 && result.status < 500, `HTTP ${result.status}`);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: driver.user.id } });
    assert.equal(after.phone, before.phone);
  });

  await test('other profile fields can still be updated', async () => {
    const user = await signIn({ email: newEmail('profile') });
    ok(
      await call('PATCH', '/profile/me', {
        token: user.tokens.accessToken,
        body: {
          firstName: 'Jane',
          homeAddress: { formattedAddress: 'Rua Augusta 1', latitude: 38.7103, longitude: -9.1366 },
        },
      }),
      'profile update',
    );
    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: user.user.id },
      include: { customerProfile: { include: { addresses: true } } },
    });
    assert.equal(stored.firstName, 'Jane');
    assert.equal(stored.customerProfile?.homeAddress, null, 'the old column is no longer written');
    assert.equal(stored.customerProfile?.addresses[0]?.formattedAddress, 'Rua Augusta 1');
  });

  await test("an unverified claim on a number never receives the owner's SMS sign-in", async () => {
    // Written straight to the database: this is the row the old profile update could create.
    const attackerEmail = newEmail('squatter');
    const attacker = await signIn({ email: attackerEmail });
    const contactNumber = await freeReservedPhone();
    await prisma.user.update({
      where: { id: attacker.user.id },
      data: { phone: contactNumber, isPhoneVerified: false },
    });

    const owner = await signIn({ contactNumber });
    assert.notEqual(owner.user.id, attacker.user.id, 'signed in to the other account');
    assert.equal(owner.isNewUser, true);
    assert.equal(owner.user.isPhoneVerified, true);
    const squatter = await prisma.user.findUniqueOrThrow({ where: { id: attacker.user.id } });
    assert.equal(squatter.phone, null);
    assert.equal((await signIn({ email: attackerEmail })).user.id, attacker.user.id);

    // The verified owner now signs in to that same account every time.
    const again = await signIn({ contactNumber });
    assert.equal(again.user.id, owner.user.id);
    assert.equal(again.isNewUser, false);
    await prisma.user.update({ where: { id: owner.user.id }, data: { phone: null } });
  });

  await test('a code is refused if the account stops owning the verified number', async () => {
    const contactNumber = await freeReservedPhone();
    const owner = await signIn({ contactNumber });
    const authSessionId = await requestOtp({ contactNumber });
    await prisma.user.update({ where: { id: owner.user.id }, data: { isPhoneVerified: false } });
    expectStatus(await verifyOtp(authSessionId, { contactNumber }), 403, 'verify');
    await prisma.user.update({ where: { id: owner.user.id }, data: { phone: null } });
  });
}

// ---------------------------------------------------------------------------- C3

async function composeTests(): Promise<void> {
  section('C3: no committed JWT secrets');
  const read = (file: string): string => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

  await test('docker-compose requires all JWT secrets in both api and worker', async () => {
    const compose = read('docker-compose.yml');
    for (const name of ['JWT_SECRET', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) {
      const lines = compose.split('\n').filter((line) => line.trim().startsWith(`${name}:`));
      assert.equal(lines.length, 2, `${name} should be set for api and worker`);
      for (const line of lines) {
        assert.equal(line.trim(), `${name}: \${${name}:?${name} must be set}`);
      }
    }
  });

  await test('.env.example ships no usable JWT secret and no Apple demo settings', async () => {
    const example = read('.env.example');
    for (const name of ['JWT_SECRET', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) {
      assert.match(example, new RegExp(`^${name}=$`, 'm'));
    }
    assert.doesNotMatch(example, /APPLE_DEMO_MODE|\.demo\b/);
  });
}

// ---------------------------------------------------------------------------- H1

async function otpAttemptTests(): Promise<void> {
  section('H1: the five-guess OTP limit holds under parallel requests');

  const newSession = async (): Promise<{ authSessionId: string; email: string }> => {
    const email = newEmail('otp');
    return { authSessionId: await requestOtp({ email }), email };
  };

  await test('sequential: the 5th wrong code ends the session, the 6th try is refused', async () => {
    const { authSessionId, email } = await newSession();
    for (let attempt = 1; attempt <= 4; attempt++) {
      expectStatus(await verifyOtp(authSessionId, { email }, BAD_OTP), 400, `guess ${attempt}`);
    }
    expectStatus(await verifyOtp(authSessionId, { email }, BAD_OTP), 429, 'guess 5');
    expectStatus(await verifyOtp(authSessionId, { email }, GOOD_OTP), 429, 'guess 6');
    assert.equal(await redis.exists(`auth:session:${authSessionId}`), 0);
    assert.equal(await prisma.user.count({ where: { email } }), 0);
  });

  // These call the service directly so that the HTTP rate limiter cannot hide a broken counter.
  const burst = (
    session: { authSessionId: string; email: string },
    codes: string[],
  ): Promise<PromiseSettledResult<unknown>[]> =>
    Promise.allSettled(
      codes.map((otp) => AuthService.verifyCustomerAuthOtp({ ...session, otp }, CLIENT)),
    );

  await test('100 parallel wrong codes: no more than 5 are ever compared', async () => {
    const session = await newSession();
    const [results, comparisons] = await countComparisons(() =>
      burst(session, Array<string>(100).fill(BAD_OTP)),
    );
    assert.ok(comparisons <= 5, `${comparisons} codes were compared`);
    const invalid = messagesOf(results).filter((m) => m === 'Invalid verification code').length;
    assert.ok(invalid <= 4, `${invalid} guesses were answered as merely wrong`);
    assert.ok(!messagesOf(results).includes('SUCCESS'));
    assert.equal(await redis.exists(`auth:session:${session.authSessionId}`), 0);
  });

  await test('the correct code hidden at position 80 of 100 does not sign in', async () => {
    const session = await newSession();
    const codes = Array<string>(100).fill(BAD_OTP);
    codes[79] = GOOD_OTP;
    const results = await burst(session, codes);
    assert.ok(!messagesOf(results).includes('SUCCESS'), 'the late correct guess signed in');
    assert.equal(await prisma.user.count({ where: { email: session.email } }), 0);
  });

  await test('5 parallel correct codes: exactly one sign-in, one user, one session', async () => {
    const session = await newSession();
    const results = await burst(session, Array<string>(5).fill(GOOD_OTP));
    assert.equal(messagesOf(results).filter((m) => m === 'SUCCESS').length, 1);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: session.email } });
    assert.equal(await prisma.session.count({ where: { userId: user.id } }), 1);
  });

  await test('an existing account: parallel correct codes create exactly one session', async () => {
    const email = newEmail('otp-existing');
    const user = await signIn({ email });
    const authSessionId = await requestOtp({ email });
    await burst({ authSessionId, email }, Array<string>(5).fill(GOOD_OTP));
    assert.equal(await prisma.session.count({ where: { userId: user.user.id } }), 2);
  });

  for (const [kind, flow] of [
    ['driver', 'DRIVER'],
    ['operator', 'OPERATOR'],
  ] as const) {
    const signupBurst = async (
      codes: string[],
    ): Promise<{ email: string; results: PromiseSettledResult<unknown>[] }> => {
      const session = await startSignup(kind, newEmail(`otp-${kind}`));
      const results = await Promise.allSettled(
        codes.map((otp) => AuthService.verifySignupOtp({ ...session, otp }, CLIENT, flow)),
      );
      return { email: session.email, results };
    };

    await test(`${kind}: 100 parallel wrong codes compare at most 5`, async () => {
      const [, comparisons] = await countComparisons(() =>
        signupBurst(Array<string>(100).fill(BAD_OTP)),
      );
      assert.ok(comparisons <= 5, `${comparisons} codes were compared`);
    });

    await test(`${kind}: 5 parallel correct codes create exactly one account`, async () => {
      const { email, results } = await signupBurst(Array<string>(5).fill(GOOD_OTP));
      const messages = messagesOf(results);
      assert.equal(messages.filter((m) => m === 'SUCCESS').length, 1);
      assert.ok(
        messages.filter((m) => m !== 'SUCCESS').every((m) => !m.includes('already exists')),
        'more than one request got as far as creating the account',
      );
      assert.equal(await prisma.user.count({ where: { email } }), 1);
    });
  }

  const skipResendCooldown = async (authSessionId: string): Promise<void> => {
    const key = `auth:session:${authSessionId}`;
    const stored = JSON.parse((await redis.get(key))!) as { lastSentAt: number };
    stored.lastSentAt = 0;
    await redis.set(key, JSON.stringify(stored), 'KEEPTTL');
  };

  await test('resending a code does not grant new guesses', async () => {
    const { authSessionId, email } = await newSession();
    for (let attempt = 1; attempt <= 4; attempt++) {
      await verifyOtp(authSessionId, { email }, BAD_OTP);
    }
    await skipResendCooldown(authSessionId);
    await resetOtpLimits(email);
    ok(await post('/auth/customer/resend-otp', { authSessionId, email }), 'resend');
    expectStatus(await verifyOtp(authSessionId, { email }, BAD_OTP), 429, 'guess 5');
  });

  await test('resend cannot bring back a session that has ended', async () => {
    const { authSessionId } = await newSession();
    await skipResendCooldown(authSessionId);
    // The cooldown, the resend count and the write are one atomic step in Redis, so the session
    // cannot vanish half-way through; one that is already gone stays gone.
    await redis.del(`auth:session:${authSessionId}`);
    expectStatus(await post('/auth/customer/resend-otp', { authSessionId }), 404, 'resend');
    assert.equal(await redis.exists(`auth:session:${authSessionId}`), 0);
  });

  const limiterBlocked = (result: ApiResult): boolean =>
    result.status === 429 && /Too many attempts\. Please try again/.test(result.body.message ?? '');

  await test('"ext." spellings of one phone number share one rate limit', async () => {
    const contactNumber = await freeReservedPhone();
    await clearRateLimits();
    const results: ApiResult[] = [];
    for (let i = 1; i <= 12; i++) {
      results.push(
        await call('POST', '/auth/customer/request-otp', {
          body: { contactNumber: `${contactNumber} ext. ${i}` },
          keepRateLimits: true,
        }),
      );
    }
    assert.equal(results.slice(0, 10).filter(limiterBlocked).length, 0);
    assert.ok(results.slice(10).every(limiterBlocked), 'each spelling got its own allowance');
    await clearRateLimits();
  });

  await test('resend without a contact is still limited per session', async () => {
    const { authSessionId } = await newSession();
    await clearRateLimits();
    const results: ApiResult[] = [];
    for (let i = 1; i <= 11; i++) {
      results.push(
        await call('POST', '/auth/customer/resend-otp', {
          body: { authSessionId },
          keepRateLimits: true,
        }),
      );
    }
    assert.ok(limiterBlocked(results[10]), `11th request: ${results[10].body.message}`);
    await clearRateLimits();
  });
}

// ---------------------------------------------------------------------------- H5

async function refreshTests(): Promise<void> {
  section('H5: reusing a refresh token revokes every session, including under parallel use');

  const twoDevices = async (): Promise<{ userId: string; deviceA: any; deviceB: any }> => {
    const email = newEmail('refresh');
    const deviceA = await signIn({ email });
    const deviceB = await signIn({ email });
    return { userId: deviceA.user.id, deviceA: deviceA.tokens, deviceB: deviceB.tokens };
  };

  const assertEverythingRevoked = async (
    userId: string,
    winners: ApiResult[],
    otherDevice: { accessToken: string; refreshToken: string },
  ): Promise<void> => {
    assert.equal(await liveSessions(userId), 0, 'sessions are still live in the database');
    assert.equal(await redis.exists(`revoked:user:${userId}`), 1, 'no revoked:user marker');
    assert.equal(await profileStatus(otherDevice.accessToken), 401, 'other device access token');
    assert.notEqual((await refresh(otherDevice.refreshToken)).status, 200);
    for (const winner of winners) {
      const { accessToken, refreshToken } = winner.body.data.tokens;
      assert.equal(await profileStatus(accessToken), 401, "winner's access token");
      assert.notEqual((await refresh(refreshToken)).status, 200, "winner's refresh token");
    }
  };

  await test('normal rotation works and leaves other devices signed in', async () => {
    const { userId, deviceA, deviceB } = await twoDevices();
    const first = ok(await refresh(deviceA.refreshToken), 'rotation 1').tokens;
    ok(await refresh(first.refreshToken), 'rotation 2');
    assert.equal(await liveSessions(userId), 2);
    assert.equal(await profileStatus(deviceB.accessToken), 200);
  });

  await test('sequential reuse of a rotated token revokes everything', async () => {
    const { userId, deviceA, deviceB } = await twoDevices();
    const winner = await refresh(deviceA.refreshToken);
    expectStatus(winner, 200, 'rotation');
    expectStatus(await refresh(deviceA.refreshToken), 401, 'reuse');
    await assertEverythingRevoked(userId, [winner], deviceB);
  });

  await test('two requests inside the rotation at once: the revocation is committed', async () => {
    const { userId, deviceA, deviceB } = await twoDevices();
    const session = await prisma.session.findUniqueOrThrow({
      where: { tokenHash: sha256(deviceA.refreshToken) },
    });

    // Lock the row so both requests read it as unused, then queue up on the same update. That
    // forces the concurrent-reuse branch, which used to roll back its own revocation.
    await clearRateLimits();
    const pending = await whileLocked(LOCK_SESSION, session.id, async (queued) => {
      const both = Promise.all([refresh(deviceA.refreshToken), refresh(deviceA.refreshToken)]);
      await queued(2);
      return { both };
    });

    const results = await pending.both;
    const winners = results.filter((r) => r.status === 200);
    const losers = results.filter((r) => r.status === 401);
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.match(losers[0].body.message ?? '', /concurrent token reuse/);
    await assertEverythingRevoked(userId, winners, deviceB);
  });

  await test('a burst of 8 refreshes with one token leaves no live session', async () => {
    const { userId, deviceA, deviceB } = await twoDevices();
    await clearRateLimits();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => refresh(deviceA.refreshToken)),
    );
    const winners = results.filter((r) => r.status === 200);
    assert.ok(winners.length <= 1, `${winners.length} requests succeeded`);
    assert.ok(results.every((r) => r.status === 200 || r.status === 401));
    await assertEverythingRevoked(userId, winners, deviceB);
  });
}

// ---------------------------------------------------------------------------- H6

async function flowTests(): Promise<void> {
  section('H6: OTP sessions stay in their own flow');

  const mismatch = (result: ApiResult, label: string): void => {
    expectStatus(result, 400, label);
    assert.equal(result.body.code, 'OTP_FLOW_MISMATCH', label);
  };

  await test('a customer session is refused by driver and operator verification', async () => {
    const email = newEmail('flow-customer');
    const session = { authSessionId: await requestOtp({ email }), email };
    mismatch(await verifySignup('driver', session), 'driver verify');
    mismatch(await verifySignup('operator', session), 'operator verify');
    assert.equal(await prisma.user.count({ where: { email } }), 0);

    const data = ok(await verifyOtp(session.authSessionId, { email }), 'customer verify');
    createdUserIds.add(data.user.id);
    assert.equal(data.user.role, 'CUSTOMER');
    assert.equal(data.user.status, 'ACTIVE');
    assert.ok(await hasCustomerRecords(data.user.id));
  });

  for (const [kind, other, role] of [
    ['driver', 'operator', 'DRIVER'],
    ['operator', 'driver', 'TVDE_OPERATOR'],
  ] as const) {
    await test(`a ${kind} session is refused by customer and ${other} verification`, async () => {
      const session = await startSignup(kind, newEmail(`flow-${kind}`));
      mismatch(await verifyOtp(session.authSessionId, { email: session.email }), 'customer verify');
      mismatch(await verifySignup(other, session), `${other} verify`);
      assert.equal(await prisma.user.count({ where: { email: session.email } }), 0);

      const data = ok(await verifySignup(kind, session), `${kind} verify`);
      assert.equal(data.user.role, role);
      const profiles =
        role === 'DRIVER'
          ? await prisma.driverProfile.count({ where: { userId: data.user.id } })
          : await prisma.tvdeOperator.count({ where: { userId: data.user.id } });
      assert.equal(profiles, 1);
    });
  }

  await test('resend is refused across flows', async () => {
    const email = newEmail('flow-resend');
    const customerSession = await requestOtp({ email });
    const driverSession = await startSignup('driver', newEmail('flow-resend-driver'));
    mismatch(
      await post('/auth/driver/resend-otp', { authSessionId: customerSession }),
      'customer on driver',
    );
    mismatch(
      await post('/auth/customer/resend-otp', { authSessionId: driverSession.authSessionId }),
      'driver on customer',
    );
    mismatch(
      await post('/auth/operator/resend-otp', { authSessionId: driverSession.authSessionId }),
      'driver on operator',
    );
  });

  await test('a session without a flow type is refused', async () => {
    const email = newEmail('flow-missing');
    const authSessionId = await requestOtp({ email });
    const key = `auth:session:${authSessionId}`;
    const stored = JSON.parse((await redis.get(key))!) as { flowType?: string };
    delete stored.flowType;
    await redis.set(key, JSON.stringify(stored), 'KEEPTTL');
    mismatch(await verifyOtp(authSessionId, { email }), 'verify');
  });
}

async function profileGuaranteeTests(): Promise<void> {
  section('H6: every customer sign-in path ensures a CustomerProfile and Wallet');

  await test('OTP sign-in repairs a missing profile, and the ride request then works', async () => {
    const email = newEmail('repair-otp');
    const first = await signIn({ email });
    await removeCustomerRecords(first.user.id);

    const { tokens } = await signIn({ email });
    assert.ok(await hasCustomerRecords(first.user.id));

    const route = {
      pickupLat: 38.7742,
      pickupLng: -9.1342,
      dropoffLat: 38.7678,
      dropoffLng: -9.099,
    };
    const [quote] = ok(
      await call('POST', '/rides/estimate', {
        token: tokens.accessToken,
        body: { ...route, vehicleType: 'Sedan' },
      }),
      'estimate',
    );
    ok(
      await call('POST', '/rides/request', {
        token: tokens.accessToken,
        body: {
          ...route,
          pickupAddress: 'Aeroporto de Lisboa',
          dropoffAddress: 'Gare do Oriente',
          vehicleType: 'Sedan',
          estimatedFare: quote.grandTotal,
        },
      }),
      'ride request',
    );
  });

  await test('token refresh repairs a missing profile', async () => {
    const user = await signIn({ email: newEmail('repair-refresh') });
    await removeCustomerRecords(user.user.id);
    ok(await post('/auth/refresh-token', { refreshToken: user.tokens.refreshToken }), 'refresh');
    assert.ok(await hasCustomerRecords(user.user.id));
  });

  for (const [name, login] of Object.entries(providers)) {
    await test(`${name}: new account gets them, and a later sign-in repairs them`, async () => {
      social.sub = `${name}-${RUN}`;
      social.email = newEmail(`repair-${name}`);
      const created = ok(await login(), 'first sign-in').user.id as string;
      createdUserIds.add(created);
      assert.ok(await hasCustomerRecords(created));

      await removeCustomerRecords(created);
      assert.equal(ok(await login(), 'second sign-in').user.id, created);
      assert.ok(await hasCustomerRecords(created));
    });
  }

  for (const name of ['google', 'apple'] as const) {
    await test(`${name}: an existing email is not linked; the email code still repairs the account`, async () => {
      const email = newEmail(`link-${name}`);
      const existing = await signIn({ email });
      await removeCustomerRecords(existing.user.id);
      social.sub = `${name}-link-${RUN}`;
      social.email = email;
      expectStatus(await providers[name](), 409, 'linking');
      assert.equal((await signIn({ email })).user.id, existing.user.id);
      assert.ok(await hasCustomerRecords(existing.user.id));
    });
  }

  await test('parallel sign-ins on a profile-less account all succeed', async () => {
    social.sub = `google-parallel-${RUN}`;
    social.email = newEmail('parallel');
    const userId = ok(await providers.google(), 'first sign-in').user.id as string;
    createdUserIds.add(userId);
    await removeCustomerRecords(userId);
    await clearRateLimits();
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        call('POST', '/auth/google', { body: { idToken: 'stubbed' }, keepRateLimits: true }),
      ),
    );
    results.forEach((result) => expectStatus(result, 200, 'parallel sign-in'));
    assert.ok(await hasCustomerRecords(userId));
  });
}

// ---------------------------------------------------------------------------- OTP errors and limits

const otpCounters = async (contact: string): Promise<{ cooldown: number; hourly: number }> => ({
  cooldown: await redis.exists(`otp:cooldown:${contact}`),
  hourly: Number((await redis.get(`otp:hourly:${contact}`)) ?? 0),
});

const expectAttempts = (result: ApiResult, status: number, remaining: number): void => {
  expectStatus(result, status, `${remaining} tries left`);
  assert.deepEqual(result.body.meta, { attemptsRemaining: remaining });
};

async function otpErrorTests(): Promise<void> {
  section('OTP errors report the tries left, read cleanly, and typos cost nothing');

  await test('wrong sign-in codes report attemptsRemaining, down to 0', async () => {
    const email = newEmail('meta');
    const authSessionId = await requestOtp({ email });
    const guess = (): Promise<ApiResult> => verifyOtp(authSessionId, { email }, BAD_OTP);
    for (const remaining of [4, 3, 2, 1]) expectAttempts(await guess(), 400, remaining);
    expectAttempts(await guess(), 429, 0);
    expectAttempts(await guess(), 429, 0);
  });

  await test('driver signup, contact and password reset codes report it too', async () => {
    const signup = await startSignup('driver', newEmail('meta-driver'));
    expectAttempts(await verifySignup('driver', signup, BAD_OTP), 400, 4);

    const customer = await newContactlessCustomer('meta-contact');
    const authSessionId = await startEmailAdd(customer, newEmail('meta-contact-target'));
    expectAttempts(await verifyContact(customer.token, authSessionId, BAD_OTP), 400, 4);

    const resetSessionId = crypto.randomUUID();
    await redis.set(
      `pwd_reset:session:${resetSessionId}`,
      JSON.stringify({ userId: customer.id, otpHash: sha256(GOOD_OTP), scope: 'ADMIN' }),
      'EX',
      60,
    );
    const reset = (): Promise<ApiResult> =>
      post('/auth/admin/reset-password', { resetSessionId, otp: BAD_OTP, password: 'Test@12345' });
    for (const remaining of [4, 3, 2, 1]) expectAttempts(await reset(), 400, remaining);
    expectAttempts(await reset(), 429, 0);
  });

  await test('other errors carry no meta', async () => {
    const result = await post('/auth/customer/request-otp', {});
    expectStatus(result, 422, 'validation');
    assert.equal('meta' in result.body, false);
  });

  await test('a missing or expired code session is described cleanly', async () => {
    const authSessionId = crypto.randomUUID();
    const email = newEmail('missing');
    const verifyMessage = 'Verification session expired or not found. Please request a new OTP.';
    const signupMessage = 'Signup session expired or not found. Please restart signup.';
    for (const [label, result, message] of [
      ['customer verify', await verifyOtp(authSessionId, { email }), verifyMessage],
      ['resend', await post('/auth/customer/resend-otp', { authSessionId }), signupMessage],
      ['driver verify', await verifySignup('driver', { authSessionId, email }), signupMessage],
    ] as const) {
      expectStatus(result, 404, label);
      assert.equal(result.body.message, message, label);
      assert.equal(result.body.code, 'NOT_FOUND', label);
    }
  });

  await test('an invalid referral code starts no cooldown and counts toward no limit', async () => {
    const email = newEmail('referral');
    await resetOtpLimits(email);
    for (let i = 0; i < 6; i++) {
      const typo = await post('/auth/customer/request-otp', { email, referralCode: 'NOPE' });
      expectStatus(typo, 400, `typo ${i + 1}`);
      assert.equal(typo.body.message, 'Invalid referral code provided');
    }
    assert.deepEqual(await otpCounters(email), { cooldown: 0, hourly: 0 });

    ok(
      await post('/auth/customer/request-otp', { email, referralCode: 'dev-custmr' }),
      'corrected code, straight away',
    );
    assert.deepEqual(await otpCounters(email), { cooldown: 1, hourly: 1 });
  });

  // Through the service, so that the HTTP rate limiter cannot be what stops the extra requests.
  await test('simultaneous sign-in requests for one contact send a single code', async () => {
    const email = newEmail('double-tap');
    await resetOtpLimits(email);
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => AuthService.requestCustomerAuthOtp({ email })),
    );
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.deepEqual(await otpCounters(email), { cooldown: 1, hourly: 1 });
  });
}

// ---------------------------------------------------------------------------- password reset codes

const NEW_PASSWORD = 'Reset@12345';
const RESET_ROUTE = '/auth/admin/reset-password';
const LIMITED = /^Too many attempts\. Please try again/;
const TERMINATED = /Password reset session terminated/;

type StaffRole = 'ADMIN' | 'DRIVER' | 'FLEET_MANAGER';

/** Each role resets on its own route family; a reset session only works on the family that made it. */
const RESET_SCOPE: Record<StaffRole, 'ADMIN' | 'DRIVER' | 'FLEET_MANAGER'> = {
  ADMIN: 'ADMIN',
  DRIVER: 'DRIVER',
  FLEET_MANAGER: 'FLEET_MANAGER',
};
const RESET_ROUTES: Record<StaffRole, string> = {
  ADMIN: '/auth/admin/reset-password',
  DRIVER: '/auth/driver/reset-password',
  FLEET_MANAGER: '/auth/fleet-manager/reset-password',
};
const scopeByEmail = new Map<string, StaffRole>();
const scopeBySession = new Map<string, StaffRole>();
const INITIAL_PASSWORD_HASH = '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/LewdBPj4J/HS.iK8.';

const newStaff = async (
  role: StaffRole,
): Promise<{ id: string; email: string; role: StaffRole }> => {
  const email = newEmail(`reset-${role.toLowerCase()}`);
  const user = await prisma.user.create({
    data: {
      email,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `T${RUN}${++emailCounter}`,
      // A reset replaces an existing password: an account without one has nothing to recover.
      account: {
        create: {
          provider: 'CREDENTIALS',
          providerAccountId: crypto.randomUUID(),
          email,
          passwordHash: INITIAL_PASSWORD_HASH,
        },
      },
    },
  });
  createdUserIds.add(user.id);
  scopeByEmail.set(email, role);
  return { id: user.id, email, role };
};

/** The real request, with the random code's hash then replaced by a known one. */
const startReset = async (email: string): Promise<string> => {
  await resetOtpLimits(email);
  const role = scopeByEmail.get(email) ?? 'ADMIN';
  const { resetSessionId } = await AuthService.requestPasswordResetOtp(
    { email },
    RESET_SCOPE[role],
  );
  scopeBySession.set(resetSessionId, role);
  const key = `pwd_reset:session:${resetSessionId}`;
  const stored = await redis.get(key);
  assert.ok(stored, 'no reset session was created');
  await redis.set(
    key,
    JSON.stringify({ ...JSON.parse(stored), otpHash: sha256(GOOD_OTP) }),
    'KEEPTTL',
  );
  return resetSessionId;
};

const passwordHashOf = async (userId: string): Promise<string | null> =>
  (await prisma.account.findFirst({ where: { userId, provider: 'CREDENTIALS' } }))?.passwordHash ??
  null;

/** Through the service, so that no HTTP rate limiter can hide a broken counter. */
const resetBurst = (
  resetSessionId: string,
  codes: string[],
): Promise<PromiseSettledResult<unknown>[]> =>
  Promise.allSettled(
    codes.map((otp) =>
      AuthService.resetPassword(
        { resetSessionId, otp, password: NEW_PASSWORD },
        RESET_SCOPE[scopeBySession.get(resetSessionId) ?? 'ADMIN'],
      ),
    ),
  );

/** One reset attempt over HTTP from a chosen address, keeping the rate limit counters. */
const resetFrom = (ip: string, resetSessionId: string, otp = BAD_OTP): Promise<ApiResult> =>
  call('POST', RESET_ROUTES[scopeBySession.get(resetSessionId) ?? 'ADMIN'], {
    body: { resetSessionId, otp, password: NEW_PASSWORD },
    keepRateLimits: true,
    platform: null,
    headers: { 'x-forwarded-for': ip },
  });

async function passwordResetTests(): Promise<void> {
  section('password reset codes: five guesses, used once, limited per session and account');

  for (const role of ['ADMIN', 'DRIVER', 'FLEET_MANAGER'] as const) {
    await test(`${role}: 100 parallel wrong reset codes compare at most 5`, async () => {
      const staff = await newStaff(role);
      const resetSessionId = await startReset(staff.email);
      const [results, comparisons] = await countComparisons(() =>
        resetBurst(resetSessionId, Array<string>(100).fill(BAD_OTP)),
      );
      assert.ok(comparisons <= 5, `${comparisons} codes were compared`);
      const invalid = messagesOf(results).filter((m) => m === 'Invalid verification code').length;
      assert.ok(invalid <= 4, `${invalid} guesses were answered as merely wrong`);
      assert.ok(!messagesOf(results).includes('SUCCESS'));
      assert.equal(await redis.exists(`pwd_reset:session:${resetSessionId}`), 0);

      // The right code, once the guesses are used up.
      const [late] = await resetBurst(resetSessionId, [GOOD_OTP]);
      assert.match(messagesOf([late])[0], TERMINATED);
      assert.equal(
        await passwordHashOf(staff.id),
        INITIAL_PASSWORD_HASH,
        'the password was changed',
      );
    });
  }

  await test('the correct reset code at position 80 of 100 changes nothing', async () => {
    const staff = await newStaff('ADMIN');
    const resetSessionId = await startReset(staff.email);
    const codes = Array<string>(100).fill(BAD_OTP);
    codes[79] = GOOD_OTP;
    const results = await resetBurst(resetSessionId, codes);
    assert.ok(!messagesOf(results).includes('SUCCESS'), 'the late correct guess was accepted');
    assert.equal(await passwordHashOf(staff.id), INITIAL_PASSWORD_HASH);
  });

  await test('5 parallel correct reset codes: the code is used exactly once', async () => {
    const staff = await newStaff('DRIVER');
    const resetSessionId = await startReset(staff.email);
    const results = await resetBurst(resetSessionId, Array<string>(5).fill(GOOD_OTP));
    assert.equal(
      messagesOf(results).filter((m) => m === 'SUCCESS').length,
      1,
      messagesOf(results).join(' | '),
    );

    // The one that won did a complete reset, and the code is now dead.
    const signedIn = await post('/auth/driver/login', {
      email: staff.email,
      password: NEW_PASSWORD,
    });
    ok(signedIn, 'sign-in with the new password');
    const hash = await passwordHashOf(staff.id);
    const [replay] = await resetBurst(resetSessionId, [GOOD_OTP]);
    assert.equal(replay.status, 'rejected');
    assert.equal(await passwordHashOf(staff.id), hash);
  });

  await test('a parallel attack from 100 addresses on one reset session is cut off', async () => {
    const staff = await newStaff('FLEET_MANAGER');
    const resetSessionId = await startReset(staff.email);
    await clearRateLimits();
    const [results, comparisons] = await countComparisons(() =>
      Promise.all(
        Array.from({ length: 100 }, (_, i) => resetFrom(`198.51.100.${i + 1}`, resetSessionId)),
      ),
    );
    assert.ok(comparisons <= 5, `${comparisons} codes were compared`);
    const limited = results.filter((r) => LIMITED.test(r.body.message ?? '')).length;
    assert.equal(limited, 90, 'the per-session limit should let only 10 through');
    assert.ok(results.every((r) => r.status === 400 || r.status === 429));
    assert.equal(await passwordHashOf(staff.id), INITIAL_PASSWORD_HASH);
  });

  await test('one reset session is limited to 10 requests, whatever the address', async () => {
    const resetSessionId = crypto.randomUUID();
    await clearRateLimits();
    for (let i = 1; i <= 10; i++) {
      const result = await resetFrom(`198.51.100.${i}`, resetSessionId);
      assert.doesNotMatch(result.body.message ?? '', LIMITED, `request ${i}`);
    }
    // Upper case must not count as a different session.
    const blocked = await resetFrom('198.51.100.11', resetSessionId.toUpperCase());
    expectStatus(blocked, 429, 'request 11');
    assert.match(blocked.body.message ?? '', LIMITED);
  });

  await test('one address gets 10 reset attempts per account, and cannot lock the owner out', async () => {
    const victim = await newStaff('ADMIN');
    const bystander = await newStaff('ADMIN');
    await clearRateLimits();
    const attacker = '203.0.113.9';

    // Ten requests from one address, spread over sessions so that no session limit is reached.
    let resetSessionId = '';
    for (const guesses of [4, 4, 2]) {
      resetSessionId = await startReset(victim.email);
      for (let i = 0; i < guesses; i++) {
        expectStatus(await resetFrom(attacker, resetSessionId), 400, 'guess');
      }
    }

    const blocked = await resetFrom(attacker, resetSessionId, GOOD_OTP);
    expectStatus(blocked, 429, '11th request from this address for this account');
    assert.match(blocked.body.message ?? '', LIMITED);
    const fresh = await resetFrom(attacker, await startReset(victim.email), GOOD_OTP);
    assert.match(fresh.body.message ?? '', LIMITED, 'a new session got this address through');
    assert.equal(await passwordHashOf(victim.id), INITIAL_PASSWORD_HASH);

    // The attacker spent only their own allowance: the owner, elsewhere, can still reset.
    const owner = await resetFrom('198.51.100.77', await startReset(victim.email), GOOD_OTP);
    expectStatus(owner, 200, 'the account owner from another address');
    assert.notEqual(await passwordHashOf(victim.id), INITIAL_PASSWORD_HASH);

    expectStatus(
      await resetFrom(attacker, await startReset(bystander.email)),
      400,
      'another account from the same address',
    );
  });

  await test('one address is limited to 20 reset requests across sessions', async () => {
    await clearRateLimits();
    for (let i = 1; i <= 20; i++) {
      expectStatus(await resetFrom('192.0.2.7', crypto.randomUUID()), 400, `request ${i}`);
    }
    const blocked = await resetFrom('192.0.2.7', crypto.randomUUID());
    expectStatus(blocked, 429, 'request 21');
    assert.match(blocked.body.message ?? '', LIMITED);
  });

  await test('a reset session ID must be a UUID', async () => {
    expectStatus(
      await post(RESET_ROUTE, {
        resetSessionId: 'x'.repeat(200),
        otp: BAD_OTP,
        password: NEW_PASSWORD,
      }),
      422,
      'not a UUID',
    );
  });

  await test('missing-record errors read cleanly', async () => {
    // The invitation resend answers the same for every address, so it is not a missing-record case.
    const invite = await post('/auth/admin/resend-invite', { email: newEmail('no-such-admin') });
    expectStatus(invite, 200, 'resend invite');
    assert.equal(
      invite.body.message,
      'If a pending administrator account exists for this email, an invitation has been sent.',
    );

    const nobody = crypto.randomUUID();
    for (const [work, message] of [
      [
        () => RideService.requestRide(nobody, {} as never),
        'Customer profile not found for this user. Create a customer profile first.',
      ],
      [
        () => RideService.acceptRide(nobody, nobody),
        'Driver profile not found for this user. Complete driver onboarding first.',
      ],
      [() => OperatorService.getOnboardingStatus(nobody), 'Operator profile not found'],
      [() => OperatorService.updateBankDetails(nobody, {} as never), 'Operator profile not found'],
    ] as const) {
      await assert.rejects(work, { message, statusCode: 404 });
    }
  });
}

// ---------------------------------------------------------------------------- D: contact linking

/** A signed-in test customer. */
interface Customer {
  id: string;
  token: string;
  refreshToken: string;
}

const asCustomer = (data: any): Customer => ({
  id: data.user.id,
  token: data.tokens.accessToken,
  refreshToken: data.tokens.refreshToken,
});

const newCustomer = async (tag: string): Promise<Customer & { email: string }> => {
  const email = newEmail(tag);
  return { ...asCustomer(await signIn({ email })), email };
};

/** A customer with neither an email nor a phone: Apple sign-in that shares no address. */
const newContactlessCustomer = async (tag: string): Promise<Customer> => {
  const result = await post('/auth/apple', {
    idToken: signAppleToken({ sub: `contactless-${tag}-${RUN}-${++emailCounter}` }),
  });
  const data = ok(result, 'apple sign-in without an email');
  createdUserIds.add(data.user.id);
  return asCustomer(data);
};

/** Runs `work` with BulkGate answered locally and returns the code in the message it "sent". */
const withSmsCode = async <T>(work: () => Promise<T>): Promise<{ result: T; code: string }> => {
  let code = '';
  const result = await withBulkGate((payload) => {
    code = /\d{6}/.exec(payload.text)?.[0] ?? '';
    return ACCEPTED;
  }, work);
  return { result, code };
};

const signInByPhone = async (contactNumber: string): Promise<any> => {
  await resetOtpLimits(contactNumber);
  const { result, code } = await withSmsCode(() =>
    post('/auth/customer/request-otp', { contactNumber }),
  );
  const { authSessionId } = ok(result, 'request-otp');
  const data = ok(await verifyOtp(authSessionId, { contactNumber }, code), 'verify-otp');
  createdUserIds.add(data.user.id);
  return data;
};

const resetContactLimits = async (userId: string, contact: string): Promise<void> => {
  await resetOtpLimits(contact);
  await redis.del(`otp:hourly:contact-user:${userId}`);
};

const requestContact = (token: string | undefined, body: unknown): Promise<ApiResult> =>
  call('POST', '/profile/me/contact/request-otp', { token, body });

const verifyContact = (
  token: string | undefined,
  authSessionId: string,
  otp = GOOD_OTP,
): Promise<ApiResult> =>
  call('POST', '/profile/me/contact/verify-otp', { token, body: { authSessionId, otp } });

/** Requests a code for a reserved test address, so the code is the development one. */
const startEmailAdd = async (customer: Customer, email: string): Promise<string> => {
  await resetContactLimits(customer.id, email);
  return ok(await requestContact(customer.token, { type: 'EMAIL', email }), 'contact request')
    .authSessionId;
};

const startPhoneAdd = async (
  customer: Customer,
  phone: string,
): Promise<{ authSessionId: string; code: string }> => {
  await resetContactLimits(customer.id, phone);
  const { result, code } = await withSmsCode(() =>
    requestContact(customer.token, { type: 'PHONE', phone }),
  );
  return { authSessionId: ok(result, 'contact request').authSessionId, code };
};

const storedUser = (id: string): ReturnType<typeof prisma.user.findUniqueOrThrow> =>
  prisma.user.findUniqueOrThrow({ where: { id } });

const claimsOn = async (data: { email?: string; phone?: string }): Promise<number> =>
  prisma.user.count({ where: data });

async function contactLinkingTests(): Promise<void> {
  section('D: signed-in customers add a missing email or phone by OTP');

  await test('an email customer adds a phone, then signs in with it to the same account', async () => {
    const customer = await newCustomer('d-add-phone');
    const phone = randomPhone();
    const national = phone.slice(4).replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');
    await resetContactLimits(customer.id, phone);
    const { result, code } = await withSmsCode(() =>
      requestContact(customer.token, { type: 'PHONE', phone: national }),
    );
    const sent = ok(result, 'contact request');
    assert.equal(sent.channel, 'PHONE');
    assert.ok(!sent.maskedTarget.includes(phone));
    assert.equal((await storedUser(customer.id)).phone, null, 'saved before verification');

    const profile = ok(await verifyContact(customer.token, sent.authSessionId, code), 'verify');
    assert.equal(profile.phone, phone, 'not stored in E.164 form');
    assert.equal(profile.isPhoneVerified, true);
    assert.equal(profile.email, customer.email);
    const credentials = await prisma.account.findFirstOrThrow({
      where: { userId: customer.id, provider: 'CREDENTIALS' },
    });
    assert.equal(credentials.phone, phone);

    const bySms = await signInByPhone(phone);
    assert.equal(bySms.user.id, customer.id);
    assert.equal(bySms.isNewUser, false);
  });

  await test('a phone customer adds an email, then signs in with it to the same account', async () => {
    const phone = randomPhone();
    const customer = asCustomer(await signInByPhone(phone));
    const email = newEmail('d-add-email');
    const authSessionId = await startEmailAdd(customer, email);

    const profile = ok(await verifyContact(customer.token, authSessionId), 'verify');
    assert.equal(profile.email, email);
    assert.equal(profile.isEmailVerified, true);
    assert.equal(profile.phone, phone);

    const byEmail = await signIn({ email });
    assert.equal(byEmail.user.id, customer.id);
    assert.equal(byEmail.isNewUser, false);
    // Adding a contact signs nobody out.
    assert.equal(await profileStatus(customer.token), 200);
  });

  /** The refusal must happen before anything is looked up, counted, stored or sent. */
  const assertReplacementRefused = async (
    customer: Customer,
    body: { type: 'EMAIL'; email: string } | { type: 'PHONE'; phone: string },
  ): Promise<void> => {
    const target = (body.type === 'EMAIL' ? body.email : body.phone).trim().toLowerCase();
    await resetContactLimits(customer.id, target);
    const sessionsBefore = (await redis.keys('auth:session:*')).length;
    const before = await storedUser(customer.id);
    let messagesSent = 0;
    const result = await withBulkGate(
      () => {
        messagesSent += 1;
        return ACCEPTED;
      },
      () => requestContact(customer.token, body),
    );
    expectStatus(result, 409, target);
    assert.equal(result.body.message, REPLACE_MESSAGE);
    assert.equal(messagesSent, 0, 'a message was sent');
    assert.equal((await redis.keys('auth:session:*')).length, sessionsBefore);
    assert.equal(
      await redis.exists(`otp:cooldown:${target}`, `otp:hourly:contact-user:${customer.id}`),
      0,
      'a send limit was used up',
    );
    assert.deepEqual(await storedUser(customer.id), before);
  };

  await test('a verified email cannot be replaced', async () => {
    const customer = await newCustomer('d-keep-email');
    const someoneElse = await newCustomer('d-keep-email-other');
    for (const email of [
      newEmail('d-replacement'),
      customer.email,
      ` ${customer.email.toUpperCase()} `,
      // Same answer as for an unused address, so it reveals nothing about this one.
      someoneElse.email,
    ]) {
      await assertReplacementRefused(customer, { type: 'EMAIL', email });
    }
  });

  await test('a verified phone cannot be replaced', async () => {
    const phone = randomPhone();
    const customer = asCustomer(await signInByPhone(phone));
    for (const target of [randomPhone(), phone]) {
      await assertReplacementRefused(customer, { type: 'PHONE', phone: target });
    }
  });

  await test('an unverified email or phone can still be replaced by a verified one', async () => {
    const squatter = await preRegister('facebook'); // unverified email and unverified phone
    const customer: Customer = {
      id: squatter.userId,
      token: squatter.tokens.accessToken,
      refreshToken: squatter.tokens.refreshToken,
    };
    const email = newEmail('d-over-unverified');
    ok(await verifyContact(customer.token, await startEmailAdd(customer, email)), 'email');
    const phone = randomPhone();
    const added = await startPhoneAdd(customer, phone);
    const profile = ok(
      await verifyContact(customer.token, added.authSessionId, added.code),
      'phone',
    );
    assert.deepEqual(
      [profile.email, profile.isEmailVerified, profile.phone, profile.isPhoneVerified],
      [email, true, phone, true],
    );
    await assertReplacementRefused(customer, { type: 'EMAIL', email: newEmail('d-again') });
  });

  await test('a second code requested earlier cannot replace what the first one added', async () => {
    const customer = await newContactlessCustomer('d-two-codes');
    const [first, second] = [newEmail('d-first'), newEmail('d-second')];
    const sessions = [await startEmailAdd(customer, first), await startEmailAdd(customer, second)];

    ok(await verifyContact(customer.token, sessions[0]), 'first');
    const late = await verifyContact(customer.token, sessions[1]);
    expectStatus(late, 409, 'second');
    assert.equal(late.body.message, REPLACE_MESSAGE);
    assert.equal((await storedUser(customer.id)).email, first);
    assert.equal(await claimsOn({ email: second }), 0);
    expectStatus(await verifyContact(customer.token, sessions[1]), 404, 'reuse');
  });

  await test('two codes verified at the same moment add only one contact', async () => {
    const customer = await newContactlessCustomer('d-same-moment');
    const emails = [newEmail('d-moment-a'), newEmail('d-moment-b')];
    const sessions: string[] = [];
    for (const email of emails) sessions.push(await startEmailAdd(customer, email));

    // Both pass every earlier check, then wait for the same lock.
    await clearRateLimits();
    const pending = await whileLocked(LOCK_USER, customer.id, async (queued) => {
      const both = Promise.all(sessions.map((id) => verifyContact(customer.token, id)));
      await queued(2);
      return { both };
    });
    const results = await pending.both;

    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal(results.find((r) => r.status === 409)?.body.message, REPLACE_MESSAGE);
    assert.equal(
      (await claimsOn({ email: emails[0] })) + (await claimsOn({ email: emails[1] })),
      1,
    );
  });

  await test('a refused verify leaves other accounts and the contact untouched', async () => {
    const customer = await newContactlessCustomer('d-verified-meanwhile');
    const holder = await newCustomer('d-meanwhile-holder');
    const wanted = randomPhone();
    await prisma.user.update({
      where: { id: holder.id },
      data: { phone: wanted, isPhoneVerified: false },
    });
    const { authSessionId, code } = await startPhoneAdd(customer, wanted);
    // Verified through some other route while the code was on its way.
    const kept = randomPhone();
    await prisma.user.update({
      where: { id: customer.id },
      data: { phone: kept, isPhoneVerified: true },
    });

    const result = await verifyContact(customer.token, authSessionId, code);
    expectStatus(result, 409, 'verify');
    assert.equal(result.body.message, REPLACE_MESSAGE);
    assert.equal((await storedUser(customer.id)).phone, kept);
    assert.equal((await storedUser(holder.id)).phone, wanted, "the holder's claim was removed");
  });

  await test('reserved test phones get the development code and no SMS', async () => {
    const customer = await newCustomer('d-dev-phone');
    const phone = await freeReservedPhone();
    await resetContactLimits(customer.id, phone);
    const sent = ok(await requestContact(customer.token, { type: 'PHONE', phone }), 'request');
    ok(await verifyContact(customer.token, sent.authSessionId), 'verify');
    await prisma.user.update({ where: { id: customer.id }, data: { phone: null } });
  });

  await test('other addresses get a random code, even in development', async () => {
    const customer = await newCustomer('d-random');
    const phone = randomPhone();
    const { authSessionId, code } = await startPhoneAdd(customer, phone);
    assert.match(code, /^\d{6}$/, 'no SMS was sent');
    const key = `auth:session:${authSessionId}`;
    const session = JSON.parse((await redis.get(key))!) as Record<string, any>;
    assert.equal(session.flowType, 'CONTACT_VERIFY');
    assert.equal(session.userId, customer.id);
    assert.ok(!JSON.stringify(session).includes(code), 'plain code stored');
    await redis.del(key);
  });

  await test("another account's verified email or phone is refused with 409", async () => {
    const owner = await newCustomer('d-owner');
    const phone = randomPhone();
    const phoneOwner = asCustomer(await signInByPhone(phone));
    const intruder = await newContactlessCustomer('d-intruder');
    await resetOtpLimits(owner.email);
    await resetOtpLimits(phone);
    const sessionsBefore = (await redis.keys('auth:session:*')).length;

    for (const body of [
      { type: 'EMAIL', email: owner.email },
      { type: 'EMAIL', email: ` ${owner.email.toUpperCase()} ` },
      { type: 'PHONE', phone },
      { type: 'PHONE', phone: `${phone} ext. 5` },
    ]) {
      const result = await requestContact(intruder.token, body);
      expectStatus(result, 409, JSON.stringify(body));
      assert.match(result.body.message ?? '', /already in use/);
    }
    assert.equal((await redis.keys('auth:session:*')).length, sessionsBefore);
    // A refused request must not use up the real owner's sign-in allowance.
    assert.equal(await redis.exists(`otp:cooldown:${owner.email}`, `otp:cooldown:${phone}`), 0);
    assert.equal((await storedUser(owner.id)).email, owner.email);
    assert.equal((await storedUser(phoneOwner.id)).phone, phone);
  });

  await test('soft-deleted holders and unverified staff emails are refused with 409', async () => {
    const customer = await newContactlessCustomer('d-blocked');
    const deleted = await newCustomer('d-deleted');
    await prisma.user.update({
      where: { id: deleted.id },
      data: { isDeleted: true, deletedAt: new Date() },
    });
    const staffEmail = newEmail('d-invited-admin');
    await prisma.user.create({
      data: {
        email: staffEmail,
        role: 'ADMIN',
        status: 'PENDING_VERIFICATION',
        referralCode: `D${crypto.randomBytes(5).toString('hex')}`,
      },
    });
    for (const email of [deleted.email, staffEmail]) {
      const result = await requestContact(customer.token, { type: 'EMAIL', email });
      expectStatus(result, 409, email);
      assert.match(result.body.message ?? '', /already in use/);
    }
    assert.equal(await claimsOn({ email: staffEmail }), 1);
  });

  await test('a contact verified elsewhere after the request is refused with 409 at verify', async () => {
    const customer = await newContactlessCustomer('d-recheck');
    const email = newEmail('d-recheck-target');
    const authSessionId = await startEmailAdd(customer, email);
    const rival = await signIn({ email });

    const result = await verifyContact(customer.token, authSessionId);
    expectStatus(result, 409, 'verify');
    assert.match(result.body.message ?? '', /already in use/);
    assert.equal((await storedUser(customer.id)).email, null);
    assert.equal((await storedUser(rival.user.id)).email, email);
    expectStatus(await verifyContact(customer.token, authSessionId), 404, 'reuse');
  });

  await test('two accounts verifying one address at once: exactly one gets it', async () => {
    const email = newEmail('d-race-target');
    const rivals = [
      await newContactlessCustomer('d-race-a'),
      await newContactlessCustomer('d-race-b'),
    ];
    const sessions: string[] = [];
    for (const rival of rivals) sessions.push(await startEmailAdd(rival, email));
    const results = await Promise.all(
      rivals.map((rival, i) => verifyContact(rival.token, sessions[i])),
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal(await claimsOn({ email }), 1);
  });

  await test('verifying a phone removes an unverified claim on it', async () => {
    const holder = await newCustomer('d-phone-holder');
    const phone = randomPhone();
    await prisma.user.update({
      where: { id: holder.id },
      data: { phone, isPhoneVerified: false },
    });
    const owner = await newCustomer('d-phone-owner');
    const { authSessionId, code } = await startPhoneAdd(owner, phone);
    assert.equal((await storedUser(holder.id)).phone, phone, 'removed before proof');

    ok(await verifyContact(owner.token, authSessionId, code), 'verify');
    assert.equal((await storedUser(holder.id)).phone, null);
    assert.equal((await storedUser(owner.id)).phone, phone);
    assert.equal(await profileStatus(holder.token), 200);
  });

  await test('verifying an email removes an unverified social claim on it', async () => {
    const squatter = await preRegister('facebook');
    const owner = await newContactlessCustomer('d-email-owner');
    const authSessionId = await startEmailAdd(owner, squatter.email);
    ok(await verifyContact(owner.token, authSessionId), 'verify');
    assert.equal((await storedUser(squatter.userId)).email, null);
    assert.equal((await storedUser(owner.id)).email, squatter.email);

    // A verified login for that address reaches neither account: the address is the owner's now,
    // and a social login is never linked to an existing account by email.
    Object.assign(social, { sub: `d-owner-google-${RUN}`, email: squatter.email });
    const refused = await providers.google();
    expectStatus(refused, 409, 'google');
    assert.equal(refused.body.code, 'AUTH_SOCIAL_LINK_REQUIRED');
  });

  await test("another user cannot consume someone's session, or use up their guesses", async () => {
    const owner = await newContactlessCustomer('d-mine');
    const other = await newCustomer('d-theirs');
    const email = newEmail('d-mine-target');
    const authSessionId = await startEmailAdd(owner, email);

    for (let i = 0; i < 7; i++) {
      expectStatus(await verifyContact(other.token, authSessionId), 404, `attempt ${i + 1}`);
    }
    assert.equal((await storedUser(other.id)).email, other.email);
    assert.equal(await claimsOn({ email }), 0);
    ok(await verifyContact(owner.token, authSessionId), 'owner verify');
    assert.equal((await storedUser(owner.id)).email, email);
  });

  await test('contact sessions and sign-in sessions cannot be used for each other', async () => {
    const customer = await newContactlessCustomer('d-flows');
    const email = newEmail('d-flows-target');
    const contactSession = await startEmailAdd(customer, email);
    const mismatched: [string, ApiResult][] = [
      ['customer verify', await verifyOtp(contactSession, { email })],
      ['driver verify', await verifySignup('driver', { authSessionId: contactSession, email })],
      [
        'customer resend',
        await post('/auth/customer/resend-otp', { authSessionId: contactSession }),
      ],
    ];
    await resetOtpLimits(email);
    const signInSession = await requestOtp({ email });
    mismatched.push(['contact verify', await verifyContact(customer.token, signInSession)]);
    for (const [label, result] of mismatched) {
      expectStatus(result, 400, label);
      assert.equal(result.body.code, 'OTP_FLOW_MISMATCH', label);
    }
    assert.equal(await claimsOn({ email }), 0);
  });

  await test('the 5th wrong code ends the session and nothing changes', async () => {
    const customer = await newContactlessCustomer('d-attempts');
    const email = newEmail('d-attempts-target');
    const authSessionId = await startEmailAdd(customer, email);
    for (let i = 1; i <= 4; i++) {
      expectStatus(await verifyContact(customer.token, authSessionId, BAD_OTP), 400, `guess ${i}`);
    }
    expectStatus(await verifyContact(customer.token, authSessionId, BAD_OTP), 429, 'guess 5');
    // 404 rather than sign-in's 429: ownership is checked before a guess is counted, and the
    // session no longer exists. Even the correct code is refused.
    expectStatus(await verifyContact(customer.token, authSessionId), 404, 'guess 6');
    assert.equal(await redis.exists(`auth:session:${authSessionId}`), 0);
    assert.equal(await claimsOn({ email }), 0);
  });

  // Through the service, so that the rate limiter cannot hide a broken counter.
  const contactBurst = async (
    codes: string[],
  ): Promise<{ email: string; results: PromiseSettledResult<unknown>[] }> => {
    const customer = await newContactlessCustomer('d-burst');
    const email = newEmail('d-burst-target');
    const authSessionId = await startEmailAdd(customer, email);
    const { sessionId } = jwt.decode(customer.token) as { sessionId: string };
    const results = await Promise.allSettled(
      codes.map((otp) =>
        ContactService.verifyContactOtp({ userId: customer.id, sessionId }, { authSessionId, otp }),
      ),
    );
    return { email, results };
  };

  await test('100 parallel wrong codes: no more than 5 are compared', async () => {
    const [{ email }, comparisons] = await countComparisons(() =>
      contactBurst(Array<string>(100).fill(BAD_OTP)),
    );
    assert.ok(comparisons <= 5, `${comparisons} codes were compared`);
    assert.equal(await claimsOn({ email }), 0);
  });

  await test('5 parallel correct codes: the session is used exactly once', async () => {
    const { results } = await contactBurst(Array<string>(5).fill(GOOD_OTP));
    assert.equal(messagesOf(results).filter((m) => m === 'SUCCESS').length, 1);
  });

  await test('a session revoked while verify is running cannot change the account', async () => {
    const customer = await newContactlessCustomer('d-revoked');
    const email = newEmail('d-revoked-target');
    const authSessionId = await startEmailAdd(customer, email);
    const pending = await whileLocked(LOCK_USER, customer.id, async (queued, db) => {
      // Passes authentication, then waits for the lock that a revocation holds.
      const request = verifyContact(customer.token, authSessionId);
      await queued(1);
      await db.query(
        `UPDATE sessions SET "isRevoked" = true, "revokedReason" = 'REVOKED' WHERE "userId" = $1`,
        [customer.id],
      );
      return { request };
    });
    expectStatus(await pending.request, 401, 'in-flight verify');
    assert.equal((await storedUser(customer.id)).email, null);
    assert.equal(await claimsOn({ email }), 0);
  });

  await test('a driver can add only a phone number through the contact endpoints', async () => {
    const body = { type: 'EMAIL', email: newEmail('d-auth') };
    expectStatus(await requestContact(undefined, body), 401, 'anonymous');
    const driver = ok(
      await post('/auth/driver/login', {
        email: 'driver.ready@deligo.test',
        password: 'Driver@123',
      }),
      'driver login',
    );
    expectStatus(await requestContact(driver.tokens.accessToken, body), 403, 'driver');
    // The route admits drivers for their phone; a session that is not theirs is still not found.
    expectStatus(
      await verifyContact(driver.tokens.accessToken, crypto.randomUUID()),
      404,
      'driver verify',
    );
  });

  await test('invalid contact requests are rejected', async () => {
    const customer = await newCustomer('d-invalid');
    for (const body of [
      {},
      { type: 'FAX', email: 'a@b.com' },
      { type: 'EMAIL' },
      { type: 'EMAIL', email: 'not-an-email' },
      { type: 'EMAIL', email: 'a@b.com', phone: '+351912000001' },
      { type: 'PHONE' },
      { type: 'PHONE', phone: 'not-a-phone' },
      { type: 'PHONE', phone: '+447911123456' },
      { type: 'PHONE', email: 'a@b.com' },
    ]) {
      expectStatus(await requestContact(customer.token, body), 422, JSON.stringify(body));
    }
  });

  const accountCount = async (userId: string): Promise<number> =>
    Number((await redis.get(`otp:hourly:contact-user:${userId}`)) ?? 0);

  await test('contact requests refused by the cooldown do not count toward the hourly limit', async () => {
    const customer = await newContactlessCustomer('d-limits');
    await redis.del(`otp:hourly:contact-user:${customer.id}`);
    const send = (email: string): Promise<ApiResult> =>
      requestContact(customer.token, { type: 'EMAIL', email });

    const first = newEmail('d-limits-target');
    ok(await send(first), 'first');
    for (let i = 0; i < 8; i++) {
      const again = await send(first);
      expectStatus(again, 429, `repeat ${i + 1}`);
      assert.match(again.body.message ?? '', /Please wait/);
    }
    assert.equal(await accountCount(customer.id), 1);
    assert.equal((await otpCounters(first)).hourly, 1);

    // The whole allowance of five is still there: four more targets, then the cap.
    for (let i = 0; i < 4; i++) ok(await send(newEmail('d-limits-target')), `target ${i + 2}`);
    const cappedTarget = newEmail('d-limits-target');
    const capped = await send(cappedTarget);
    expectStatus(capped, 429, 'hourly cap');
    assert.match(capped.body.message ?? '', /after an hour/);
    // Nothing was sent, so no cooldown stays behind and the contact's own count is untouched.
    assert.deepEqual(await otpCounters(cappedTarget), { cooldown: 0, hourly: 0 });
  });

  await test('simultaneous contact requests send one code and count once', async () => {
    const customer = await newContactlessCustomer('d-double-tap');
    const email = newEmail('d-double-tap-target');
    await resetContactLimits(customer.id, email);
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        ContactService.requestContactOtp({ userId: customer.id }, { type: 'EMAIL', email }),
      ),
    );
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(await accountCount(customer.id), 1);
    assert.deepEqual(await otpCounters(email), { cooldown: 1, hourly: 1 });
  });

  const SIGNUP_WORDING = /regist|cadastr|sign(ing)?[ -]?up|criar conta|account/i;

  const setLanguage = async (token: string, preferredLanguage: 'en' | 'pt'): Promise<void> => {
    ok(await call('PATCH', '/profile/me', { token, body: { preferredLanguage } }), 'language');
  };

  for (const [language, expected] of [
    ['en', /to verify your contact/],
    ['pt', /para verificar o seu contacto/],
  ] as const) {
    await test(`contact SMS (${language}) says to verify the contact`, async () => {
      const customer = await newContactlessCustomer(`d-sms-${language}`);
      await setLanguage(customer.token, language);
      const phone = randomPhone();
      await resetContactLimits(customer.id, phone);
      let text = '';
      const result = await withBulkGate(
        (payload) => {
          text = payload.text;
          return ACCEPTED;
        },
        () => requestContact(customer.token, { type: 'PHONE', phone }),
      );
      const { authSessionId } = ok(result, 'request');
      assert.match(text, expected);
      assert.doesNotMatch(text, SIGNUP_WORDING);
      // Plain ASCII is inside the standard SMS alphabet, and the text fits one segment.
      assert.match(text, /^[\x20-\x7E]+$/);
      assert.ok(text.length <= 160, `${text.length} characters`);
      ok(await verifyContact(customer.token, authSessionId, /\d{6}/.exec(text)![0]), 'verify');
    });
  }

  /** Renders and "sends" real emails through the mailer, without any network. */
  const captureEmail = async (
    to: string,
    work: () => Promise<ApiResult>,
  ): Promise<{ result: ApiResult; subject: string; html: string }> => {
    const mailer = emailService as unknown as {
      transporter: { sendMail: (mail: { to: string; subject: string; html: string }) => unknown };
    };
    const originalSend = mailer.transporter.sendMail.bind(mailer.transporter);
    const smtp = config.smtp as { user: string; pass: string };
    const saved = { user: smtp.user, pass: smtp.pass };
    let sent: { subject: string; html: string } = { subject: '', html: '' };
    Object.assign(smtp, { user: 'test', pass: 'test' });
    mailer.transporter.sendMail = async (mail) => {
      if (mail.to === to) sent = { subject: mail.subject, html: mail.html };
      return { messageId: 'test' };
    };
    try {
      return { result: await work(), ...sent };
    } finally {
      mailer.transporter.sendMail = originalSend;
      Object.assign(smtp, saved);
    }
  };

  for (const [language, title, tag, footer] of [
    ['en', 'Verify your contact', 'en', 'All rights reserved.'],
    ['pt', 'Verifique o seu contacto', 'pt-PT', 'Todos os direitos reservados.'],
  ] as const) {
    await test(`contact email (${language}) says to verify the contact`, async () => {
      const customer = await newContactlessCustomer(`d-mail-${language}`);
      await setLanguage(customer.token, language);
      // Not a reserved test address, so a real message is built.
      const email = `${EMAIL_PREFIX}mail-${language}@example.com`;
      await resetContactLimits(customer.id, email);
      const { result, subject, html } = await captureEmail(email, () =>
        requestContact(customer.token, { type: 'EMAIL', email }),
      );
      const { authSessionId } = ok(result, 'request');
      assert.equal(subject, `${title} - Deligo`);
      assert.ok(html.includes(title), 'heading missing');
      assert.ok(html.includes(`<html lang="${tag}">`), 'language tag');
      assert.ok(html.includes(footer), 'footer language');
      if (language === 'pt') assert.doesNotMatch(html, /All rights reserved|Verify your|Hello/);
      assert.doesNotMatch(html.replace(/<style>[\s\S]*?<\/style>/, ''), SIGNUP_WORDING);
      const code = />(\d{6})<\/span>/.exec(html)?.[1];
      assert.ok(code, 'code missing');
      ok(await verifyContact(customer.token, authSessionId, code), 'verify');
    });
  }

  await test('the sign-in SMS keeps its own wording', async () => {
    const contactNumber = randomPhone();
    await resetOtpLimits(contactNumber);
    let text = '';
    const result = await withBulkGate(
      (payload) => {
        text = payload.text;
        return ACCEPTED;
      },
      () => post('/auth/customer/request-otp', { contactNumber }),
    );
    const { authSessionId } = ok(result, 'request-otp');
    assert.match(text, /^Your Deligo verification code is: \d{6}\. Valid for \d+ minutes\.$/);
    await redis.del(`auth:session:${authSessionId}`);
  });

  await test('a failed delivery returns 502 and leaves nothing behind', async () => {
    const customer = await newCustomer('d-delivery');
    const phone = randomPhone();
    await resetContactLimits(customer.id, phone);
    const before = (await redis.keys('auth:session:*')).length;
    const result = await withBulkGate(
      () => ({ data: { status: 'error' } }),
      () => requestContact(customer.token, { type: 'PHONE', phone }),
    );
    expectStatus(result, 502, 'request');
    assert.equal((await redis.keys('auth:session:*')).length, before);
    assert.equal(await redis.exists(`otp:cooldown:${phone}`), 0);
  });
}

// ---------------------------------------------------------------------------- D: preferences

async function preferenceTests(): Promise<void> {
  section('D: language, country, name and avatar through PATCH /profile/me');

  const patch = (token: string, body: unknown): Promise<ApiResult> =>
    call('PATCH', '/profile/me', { token, body });
  const read = async (token: string): Promise<any> =>
    ok(await call('GET', '/profile/me', { token }), 'profile');
  const storageBase = (
    config.rustfs.publicUrl ??
    `${config.rustfs.endpoint.replace(/\/+$/, '')}/${config.rustfs.bucket}`
  ).replace(/\/+$/, '');

  await test("preferredLanguage defaults to 'en' and switches between 'pt' and 'en'", async () => {
    const customer = await newCustomer('d-language');
    assert.equal((await read(customer.token)).preferredLanguage, 'en');
    for (const [sent, expected, stored] of [
      ['pt', 'pt', 'PT'],
      ['en', 'en', 'EN'],
      ['PT', 'pt', 'PT'],
    ] as const) {
      const result = ok(await patch(customer.token, { preferredLanguage: sent }), sent);
      assert.equal(result.preferredLanguage, expected);
      assert.equal((await storedUser(customer.id)).preferredLanguage, stored);
    }
    for (const bad of ['fr', 'pt-PT', '', null, 1]) {
      expectStatus(await patch(customer.token, { preferredLanguage: bad }), 422, String(bad));
    }
    assert.equal((await read(customer.token)).preferredLanguage, 'pt');
  });

  await test('name and country code can be updated; invalid codes are rejected', async () => {
    const customer = await newCustomer('d-country');
    assert.equal((await read(customer.token)).countryCode, null);
    const profile = ok(
      await patch(customer.token, { firstName: 'Ana', lastName: 'Silva', countryCode: 'pt' }),
      'update',
    );
    assert.deepEqual(
      [profile.firstName, profile.lastName, profile.countryCode],
      ['Ana', 'Silva', 'PT'],
    );
    for (const bad of ['ZZ', 'PRT', '+351', '']) {
      expectStatus(await patch(customer.token, { countryCode: bad }), 422, bad);
    }
    assert.equal((await read(customer.token)).countryCode, 'PT');
  });

  await test("avatar accepts only files in our storage's avatars folder", async () => {
    const customer = await newCustomer('d-avatar');
    const avatar = `${storageBase}/avatars/1700000000000-test.png`;
    assert.equal(ok(await patch(customer.token, { avatar }), 'avatar').avatar, avatar);
    assert.equal((await storedUser(customer.id)).profilePicture, avatar);

    for (const bad of [
      `${storageBase}/kyc-documents/1-id.png`,
      `${storageBase}/avatars/../kyc-documents/1-id.png`,
      `${avatar}?signature=1`,
      'https://attacker.example/avatars/x.png',
      'javascript:alert(1)',
      'not-a-url',
    ]) {
      expectStatus(await patch(customer.token, { avatar: bad }), 422, bad);
    }
    assert.equal((await read(customer.token)).avatar, avatar);
  });

  await test('PATCH still cannot change sign-in contacts or verification flags', async () => {
    const customer = await newCustomer('d-patch');
    const phoneResult = await patch(customer.token, { phone: randomPhone() });
    expectStatus(phoneResult, 422, 'phone');
    ok(
      await patch(customer.token, {
        email: newEmail('d-patched'),
        isEmailVerified: false,
        isPhoneVerified: true,
        role: 'ADMIN',
        profilePicture: 'https://attacker.example/x.png',
      }),
      'unknown fields are ignored',
    );
    const stored = await storedUser(customer.id);
    assert.deepEqual(
      [stored.email, stored.isEmailVerified, stored.isPhoneVerified, stored.role],
      [customer.email, true, false, 'CUSTOMER'],
    );
    assert.equal(stored.profilePicture, null);
  });
}

// ---------------------------------------------------------------------------- main

async function cleanup(): Promise<void> {
  // Only accounts this run created: its unique email prefix, or an id it received on sign-up.
  const mine = {
    OR: [{ email: { startsWith: EMAIL_PREFIX } }, { id: { in: [...createdUserIds] } }],
  };
  // Soft-deleted rows are only returned when asked for, so they need their own query.
  const users = (
    await Promise.all(
      [false, true].map((isDeleted) =>
        prisma.user.findMany({ where: { ...mine, isDeleted }, include: { customerProfile: true } }),
      ),
    )
  ).flat();
  for (const user of users) {
    if (user.customerProfile) {
      await prisma.ride.deleteMany({ where: { customerId: user.customerProfile.id } });
    }
    await prisma.emergencyAlert.deleteMany({ where: { initiatorId: user.id } });
    // An Operator restricts deletion of its user (it owns vehicles), so it goes first.
    await prisma.tvdeOperatorDocument.deleteMany({ where: { operator: { userId: user.id } } });
    await prisma.tvdeOperator.deleteMany({ where: { userId: user.id } });
    if (user.customerProfile) {
      const customer = { customerId: user.customerProfile.id };
      await prisma.customerAddress.deleteMany({ where: customer });
      await prisma.emergencyContact.deleteMany({ where: customer });
    }
    await prisma.user.delete({ where: { id: user.id } });
  }
  await clearRateLimits();
}

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}/api/v1`;

  try {
    assert.ok(
      await prisma.user.findUnique({ where: { email: 'driver.ready@deligo.test' } }),
      'Seed data missing: run pnpm run seed:dev',
    );
    await appleTests();
    await phoneTests();
    await composeTests();
    await otpAttemptTests();
    await refreshTests();
    await flowTests();
    const restoreProviders = installFakeProviders();
    try {
      await profileGuaranteeTests();
      await preRegistrationTests();
      await contactLinkingTests();
      await otpErrorTests();
      await passwordResetTests();
    } finally {
      restoreProviders();
    }
    await cookieTests();
    await revocationReasonTests();
    await accountStatusTests();
    await deliveryTests();
    await safeDefaultTests();
    await preferenceTests();
    await test('no SMS provider call was attempted', async () => {
      assert.equal(network.blockedPosts, 0);
    });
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
    console.error('\n❌ Auth security tests could not run:', err);
    process.exit(1);
  });
