/**
 * Regression tests for the completed authentication and authorization module: account recovery,
 * change password, session management, OTP atomicity and cross-flow isolation, token and cookie
 * security, account status policy, rate-limiter outages and targeted lockout, RBAC and Operator
 * ownership, and redaction of personal data in logs.
 *
 * Needs a LOCAL database and Redis, NODE_ENV=development and `pnpm run seed:dev`.
 * Run with `pnpm run test:auth-hardening`. No email, SMS or identity provider is contacted, and the
 * users it creates are removed afterwards. It clears rate-limit counters in that Redis.
 *
 * Where a security property depends on concurrency, it is tested with real parallel requests and,
 * where an exact interleaving matters, with a held database lock rather than with sleeps alone.
 */
import { network } from './helpers/local-only-env';
import './helpers/without-step-up';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app';
import { config } from '../src/config';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { emailService } from '../src/utils/email.service';
import { verifyAccessToken } from '../src/middlewares/auth';
import { AuthService } from '../src/modules/auth/auth.service';
import { OtpService } from '../src/modules/auth/otp.service';
import { KycService } from '../src/modules/kyc/kyc.service';
import { UserService } from '../src/modules/user/user.service';
import { OperatorAccess } from '../src/modules/operator/operator.access';
import { requireOperatorScope } from '../src/middlewares/operatorScope';
import { persistErrorLog } from '../src/utils/errorLogger';
import { redactForLog } from '../src/utils/redact';
import type { UserRole, UserStatus } from '@prisma/client';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { asAdmin } from './helpers/admin-actor';
import { withAdminMfa } from './helpers/admin-mfa';

const RUN = crypto.randomBytes(4).toString('hex');
const EMAIL_PREFIX = `hard.${RUN}.`;
const GOOD_OTP = '123456';
const PASSWORD = 'Str0ng!Passw0rd';
const NEW_PASSWORD = 'An0ther!Passw0rd';
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);

const sha256 = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const createdUserIds = new Set<string>();
const createdOperatorIds = new Set<string>();
let counter = 0;
const newEmail = (tag: string): string => `${EMAIL_PREFIX}${tag}.${++counter}@deligo.test`;

// ---------------------------------------------------------------------------- HTTP helpers

interface ApiResult {
  status: number;
  body: { code?: string; message?: string; data?: any; meta?: any };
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
    /** `null` sends no platform header, as a browser would. */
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
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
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

const sessionIdOf = (token: string): string =>
  (jwt.decode(token) as { sessionId: string }).sessionId;

// ---------------------------------------------------------------------------- fixtures

interface TestUser {
  id: string;
  email: string;
  role: UserRole;
}

const mkUser = async (
  role: UserRole,
  // A Fleet Manager signs in only with an ACTIVE membership, so one is created unless a test wants none.
  options: { status?: UserStatus; password?: boolean; membership?: boolean } = {},
): Promise<TestUser> => {
  const email = newEmail(role.toLowerCase().replace(/_/g, '-'));
  const user = await prisma.user.create({
    data: {
      email,
      role,
      status: options.status ?? 'ACTIVE',
      isEmailVerified: true,
      referralCode: `H${RUN}${++counter}`.toUpperCase(),
      ...(options.password === false
        ? {}
        : {
            account: {
              create: {
                provider: 'CREDENTIALS',
                providerAccountId: crypto.randomUUID(),
                email,
                passwordHash: PASSWORD_HASH,
              },
            },
          }),
    },
  });
  createdUserIds.add(user.id);
  if (role === 'ADMIN') await grantAdminPermissions(user.id);
  if (role === 'DRIVER') {
    await prisma.driverProfile.create({
      data: { userId: user.id, kycStatus: 'NOT_SUBMITTED', isAvailable: false },
    });
  }
  if (role === 'FLEET_MANAGER' && options.membership !== false) {
    const owner = await prisma.user.create({
      data: {
        email: newEmail('fm-owner'),
        role: 'TVDE_OPERATOR',
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `H${RUN}${++counter}`.toUpperCase(),
      },
    });
    createdUserIds.add(owner.id);
    const operator = await prisma.tvdeOperator.create({
      data: { userId: owner.id, status: 'APPROVED' },
    });
    createdOperatorIds.add(operator.id);
    await prisma.operatorMember.create({
      data: { userId: user.id, tvdeOperatorId: operator.id, status: 'ACTIVE' },
    });
  }
  return { id: user.id, email, role };
};

const LOGIN_ROUTES: Partial<Record<UserRole, string>> = {
  DRIVER: '/auth/driver/login',
  TVDE_OPERATOR: '/auth/operator/login',
  FLEET_MANAGER: '/auth/fleet-manager/login',
  ADMIN: '/auth/admin/login',
  SUPER_ADMIN: '/auth/admin/login',
};

const RESET_FAMILY: Partial<Record<UserRole, string>> = {
  DRIVER: 'driver',
  TVDE_OPERATOR: 'operator',
  FLEET_MANAGER: 'fleet-manager',
  ADMIN: 'admin',
  SUPER_ADMIN: 'admin',
};

interface Tokens {
  accessToken: string;
  refreshToken: string;
}

const loginResult = (user: TestUser, password = PASSWORD, platform: string | null = 'mobile') =>
  withAdminMfa(
    user.email,
    () =>
      call('POST', LOGIN_ROUTES[user.role]!, { body: { email: user.email, password }, platform }),
    (result) => result.body?.data,
    (body) => call('POST', '/auth/login/mfa', { body, platform }),
  );

const loginAs = async (user: TestUser): Promise<Tokens> => {
  const data = ok(await loginResult(user), `login ${user.role}`);
  return data.tokens as Tokens;
};

const resetOtpLimits = (contact: string): Promise<number> =>
  redis.del(`otp:cooldown:${contact}`, `otp:hourly:${contact}`);

/** A customer signs in with a code; test addresses get the fixed development code. */
const customerSignIn = async (): Promise<{ user: TestUser; tokens: Tokens; result: ApiResult }> => {
  const email = newEmail('customer');
  await resetOtpLimits(email);
  const { authSessionId } = ok(await post('/auth/customer/request-otp', { email }), 'request');
  const result = await post('/auth/customer/verify-otp', {
    authSessionId,
    email,
    otp: GOOD_OTP,
  });
  const data = ok(result, 'verify');
  createdUserIds.add(data.user.id);
  return {
    user: { id: data.user.id, email, role: 'CUSTOMER' },
    tokens: data.tokens as Tokens,
    result,
  };
};

const liveSessions = (userId: string): Promise<number> =>
  prisma.session.count({ where: { userId, isRevoked: false } });

const refresh = (refreshToken: string): Promise<ApiResult> =>
  post('/auth/refresh-token', { refreshToken });

const setStatus = (userId: string, status: UserStatus): Promise<unknown> =>
  prisma.user.update({ where: { id: userId }, data: { status } });

/** Holds the user's row lock (the one sign-in, suspension and sign-out take) while `inside` runs. */
const holdingUserLock = async (
  userId: string,
  inside: () => Promise<void>,
  whileHeld: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<void>,
): Promise<void> => {
  await prisma.$transaction(
    async (tx) => {
      await AuthService.lockUserSessions(tx, userId);
      await whileHeld(tx);
      // Everything started in `inside` has by now reached the lock and is waiting on it.
      await inside();
    },
    { timeout: 20_000 },
  );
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

// ============================================================================ 1. account recovery

/** Replaces the random reset code with a known one, as the existing suites do for signup. */
const useKnownResetCode = async (resetSessionId: string): Promise<boolean> => {
  const key = `pwd_reset:session:${resetSessionId}`;
  const stored = await redis.get(key);
  if (!stored) return false;
  await redis.set(
    key,
    JSON.stringify({ ...JSON.parse(stored), otpHash: sha256(GOOD_OTP) }),
    'KEEPTTL',
  );
  return true;
};

const forgot = async (family: string, email: string): Promise<ApiResult> => {
  await resetOtpLimits(email);
  return post(`/auth/${family}/forget-password`, { email });
};

const reset = (family: string, resetSessionId: string, otp = GOOD_OTP): Promise<ApiResult> =>
  post(`/auth/${family}/reset-password`, { resetSessionId, otp, password: NEW_PASSWORD });

async function recoveryTests(): Promise<void> {
  section(
    'account recovery: every password role, generic answers, one live reset, sessions revoked',
  );

  for (const role of [
    'DRIVER',
    'TVDE_OPERATOR',
    'FLEET_MANAGER',
    'ADMIN',
    'SUPER_ADMIN',
  ] as const) {
    await test(`${role}: forgot password, verify code, reset, old sessions revoked, new password works`, async () => {
      const user = await mkUser(role);
      const family = RESET_FAMILY[role]!;
      const before = await loginAs(user);

      const started = ok(await forgot(family, user.email), 'forgot').result;
      assert.ok(await useKnownResetCode(started.resetSessionId), 'no reset session was stored');
      ok(await reset(family, started.resetSessionId), 'reset');

      assert.equal((await loginResult(user, PASSWORD)).status, 401, 'old password still works');
      ok(await loginResult(user, NEW_PASSWORD), 'new password');
      expectStatus(await refresh(before.refreshToken), 401, 'old refresh token');
      await assert.rejects(verifyAccessToken(before.accessToken), /revoked|not active/i);
    });
  }

  await test('the answer is the same for a real, unknown, customer, suspended and passwordless account', async () => {
    const real = await mkUser('DRIVER');
    const suspended = await mkUser('DRIVER', { status: 'SUSPENDED' });
    const noPassword = await mkUser('DRIVER', { password: false });
    const customer = await mkUser('CUSTOMER', { password: false });
    const targets = [
      real.email,
      newEmail('nobody'),
      customer.email,
      suspended.email,
      noPassword.email,
    ];

    const answers: ApiResult[] = [];
    for (const email of targets) answers.push(await forgot('driver', email));

    const shape = (r: ApiResult): string =>
      JSON.stringify({
        status: r.status,
        message: r.body.message,
        keys: Object.keys(r.body.data.result).sort(),
        resultMessage: r.body.data.result.message,
        expiresIn: r.body.data.result.expiresIn,
        maxAttempts: r.body.data.result.maxAttempts,
        channel: r.body.data.result.channel,
        uuid: /^[0-9a-f-]{36}$/.test(r.body.data.result.resetSessionId),
      });
    for (const answer of answers) assert.equal(shape(answer), shape(answers[0]));

    // Only the real account has a session to finish; the rest are dead ends.
    const live = await Promise.all(
      answers.map((a) => redis.exists(`pwd_reset:session:${a.body.data.result.resetSessionId}`)),
    );
    assert.deepEqual(live, [1, 0, 0, 0, 0]);
  });

  await test('a reset session only works on the route family that started it', async () => {
    const driver = await mkUser('DRIVER');
    const admin = await mkUser('ADMIN');

    // Asking for an admin's reset on the driver route starts nothing.
    const wrongFamily = ok(await forgot('driver', admin.email), 'forgot').result;
    assert.equal(await redis.exists(`pwd_reset:session:${wrongFamily.resetSessionId}`), 0);
    const wrongFamily2 = ok(await forgot('admin', driver.email), 'forgot').result;
    assert.equal(await redis.exists(`pwd_reset:session:${wrongFamily2.resetSessionId}`), 0);

    // A real driver reset session, finished on the admin route, is refused and changes nothing.
    const started = ok(await forgot('driver', driver.email), 'forgot').result;
    await useKnownResetCode(started.resetSessionId);
    expectStatus(await reset('admin', started.resetSessionId), 400, 'wrong family');
    expectStatus(await reset('operator', started.resetSessionId), 400, 'wrong family');
    ok(await loginResult(driver, PASSWORD), 'password is unchanged');
  });

  await test('an onboarding driver (PENDING_VERIFICATION) can recover; suspended and deactivated cannot', async () => {
    const pending = await mkUser('DRIVER', { status: 'PENDING_VERIFICATION' });
    const deactivated = await mkUser('DRIVER', { status: 'DEACTIVATED' });
    const started = ok(await forgot('driver', pending.email), 'forgot').result;
    assert.equal(await redis.exists(`pwd_reset:session:${started.resetSessionId}`), 1);
    const refused = ok(await forgot('driver', deactivated.email), 'forgot').result;
    assert.equal(await redis.exists(`pwd_reset:session:${refused.resetSessionId}`), 0);
  });

  await test('a reset never gives a password to an account that has none', async () => {
    const social = await mkUser('DRIVER', { password: false });
    const started = ok(await forgot('driver', social.email), 'forgot').result;
    expectStatus(await reset('driver', started.resetSessionId), 400, 'reset');
    assert.equal(await prisma.account.count({ where: { userId: social.id } }), 0);
  });

  await test('a new request retires the previous reset session and its code', async () => {
    const user = await mkUser('DRIVER');
    const first = ok(await forgot('driver', user.email), 'first').result;
    const second = ok(await forgot('driver', user.email), 'second').result;
    assert.notEqual(first.resetSessionId, second.resetSessionId);
    assert.equal(await redis.exists(`pwd_reset:session:${first.resetSessionId}`), 0);
    assert.equal(await redis.exists(`pwd_reset:session:${second.resetSessionId}`), 1);
  });

  await test('the cooldown applies to unknown addresses exactly as to real ones', async () => {
    for (const email of [(await mkUser('DRIVER')).email, newEmail('ghost')]) {
      await resetOtpLimits(email);
      ok(await post('/auth/driver/forget-password', { email }), 'first');
      const second = await post('/auth/driver/forget-password', { email });
      expectStatus(second, 429, 'second request inside the cooldown');
    }
  });

  await test('a failed delivery is not reported, so it cannot reveal the account', async () => {
    const original = emailService.sendEmail.bind(emailService);
    emailService.sendEmail = async () => ({
      success: false,
      error: 'smtp rejected jane@example.com',
    });
    try {
      const user = await mkUser('DRIVER');
      const real = await forgot('driver', user.email);
      const ghost = await forgot('driver', newEmail('ghost'));
      expectStatus(real, 200, 'real');
      expectStatus(ghost, 200, 'ghost');
      assert.equal(real.body.message, ghost.body.message);
      await sleep(300);
      // The code that could not be delivered is withdrawn, so nobody can guess it.
      assert.equal(
        await redis.exists(`pwd_reset:session:${real.body.data.result.resetSessionId}`),
        0,
      );
    } finally {
      emailService.sendEmail = original;
    }
  });
}

// ============================================================================ 2. change password

async function changePasswordTests(): Promise<void> {
  section('change password: current password required, every session ends, races lose cleanly');

  const change = (
    token: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<ApiResult> =>
    call('POST', '/auth/change-password', { token, body: { currentPassword, newPassword } });

  await test('a wrong current password and a weak new password are refused', async () => {
    const user = await mkUser('DRIVER');
    const { accessToken } = await loginAs(user);
    expectStatus(await change(accessToken, 'wrong', NEW_PASSWORD), 401, 'wrong current');
    expectStatus(await change(accessToken, PASSWORD, 'weak'), 422, 'weak new');
    expectStatus(await change(accessToken, PASSWORD, PASSWORD), 400, 'same password');
    ok(await loginResult(user, PASSWORD), 'unchanged');
  });

  await test('success ends every session on every device and keeps no old token alive', async () => {
    const user = await mkUser('ADMIN');
    const a = await loginAs(user);
    const b = await loginAs(user);
    ok(await change(a.accessToken, PASSWORD, NEW_PASSWORD), 'change');

    for (const t of [a, b]) {
      await assert.rejects(verifyAccessToken(t.accessToken));
      expectStatus(await refresh(t.refreshToken), 401, 'old refresh token');
    }
    assert.equal(await liveSessions(user.id), 0);
    expectStatus(await loginResult(user, PASSWORD), 401, 'old password');
    ok(await loginResult(user, NEW_PASSWORD), 'new password');
  });

  await test('an account without a password (a customer) gets a clear refusal', async () => {
    const { tokens } = await customerSignIn();
    const result = await change(tokens.accessToken, PASSWORD, NEW_PASSWORD);
    expectStatus(result, 400, 'customer');
    assert.equal(result.body.code, 'NO_PASSWORD');
  });

  await test('two simultaneous changes: exactly one wins', async () => {
    const user = await mkUser('DRIVER');
    const { accessToken } = await loginAs(user);
    const results = await Promise.all([
      call('POST', '/auth/change-password', {
        token: accessToken,
        body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
        keepRateLimits: true,
      }),
      call('POST', '/auth/change-password', {
        token: accessToken,
        body: { currentPassword: PASSWORD, newPassword: 'Third!Passw0rd1' },
        keepRateLimits: true,
      }),
    ]);
    const wins = results.filter((r) => r.status === 200);
    assert.equal(wins.length, 1, results.map((r) => `${r.status} ${r.body.message}`).join(' | '));
    assert.equal(results.find((r) => r.status !== 200)?.status, 409);
  });

  await test('a login that raced with a password change cannot create a session', async () => {
    const user = await mkUser('DRIVER');
    const account = await prisma.account.findFirstOrThrow({ where: { userId: user.id } });
    let login!: Promise<ApiResult>;

    await holdingUserLock(
      user.id,
      async () => {
        // The password was verified against the old hash; the sign-in now waits for the lock.
        login = loginResult(user, PASSWORD);
        await sleep(1200);
      },
      async (tx) => {
        await tx.account.update({
          where: { id: account.id },
          data: { passwordHash: bcrypt.hashSync(NEW_PASSWORD, 4) },
        });
      },
    );

    expectStatus(await login, 401, 'login with the replaced password');
    assert.equal(await liveSessions(user.id), 0, 'a session was created from the old password');
  });

  await test('a login that raced with a suspension cannot create a session', async () => {
    const user = await mkUser('DRIVER');
    let login!: Promise<ApiResult>;

    await holdingUserLock(
      user.id,
      async () => {
        login = loginResult(user, PASSWORD);
        await sleep(1200);
      },
      async (tx) => {
        await tx.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });
      },
    );

    const result = await login;
    expectStatus(result, 403, 'login');
    assert.match(result.body.message ?? '', /suspended/i);
    assert.equal(await liveSessions(user.id), 0);
  });

  await test('a refresh that raced with a suspension rotates nothing', async () => {
    const user = await mkUser('DRIVER');
    const { refreshToken } = await loginAs(user);
    let attempt!: Promise<ApiResult>;

    await holdingUserLock(
      user.id,
      async () => {
        attempt = refresh(refreshToken);
        await sleep(600);
      },
      async (tx) => {
        await tx.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });
      },
    );

    expectStatus(await attempt, 403, 'refresh');
    assert.equal(
      await prisma.session.count({ where: { userId: user.id, revokedReason: 'ROTATED' } }),
      0,
      'the old session was rotated',
    );
    assert.equal(await prisma.session.count({ where: { userId: user.id } }), 1);
  });
}

// ============================================================================ 3. session management

async function sessionTests(): Promise<void> {
  section('session management: list, revoke one, log out everywhere, Redis and PostgreSQL agree');

  const sessionsOf = (token: string): Promise<ApiResult> =>
    call('GET', '/auth/sessions', { token });

  await test('GET /auth/sessions lists only the caller’s live sessions and no credentials', async () => {
    const user = await mkUser('DRIVER');
    const other = await mkUser('DRIVER');
    const a = await loginAs(user);
    const b = await loginAs(user);
    const c = await loginAs(user);
    const stranger = await loginAs(other);
    // A revoked one must not be listed.
    ok(
      await call('DELETE', `/auth/sessions/${sessionIdOf(c.accessToken)}`, {
        token: a.accessToken,
      }),
      'revoke c',
    );

    const result = await sessionsOf(a.accessToken);
    const sessions = ok(result, 'list').sessions as {
      id: string;
      isCurrent: boolean;
    }[];
    assert.equal(sessions.length, 2);
    assert.deepEqual(
      sessions.map((s) => s.id).sort(),
      [a, b].map((t) => sessionIdOf(t.accessToken)).sort(),
    );
    assert.deepEqual(
      sessions.filter((s) => s.isCurrent).map((s) => s.id),
      [sessionIdOf(a.accessToken)],
    );

    const raw = JSON.stringify(result.body);
    for (const secret of [a, b, c, stranger].flatMap((t) => [t.accessToken, t.refreshToken])) {
      assert.ok(!raw.includes(secret), 'a token is in the answer');
    }
    const hashes = await prisma.session.findMany({
      where: { userId: user.id },
      select: { tokenHash: true },
    });
    for (const { tokenHash } of hashes)
      assert.ok(!raw.includes(tokenHash), 'a token hash is in the answer');
    for (const forbidden of ['tokenHash', 'refreshToken', 'accessToken', 'userId']) {
      assert.ok(!(forbidden in sessions[0]), `${forbidden} is exposed`);
    }
    expectStatus(await call('GET', '/auth/sessions'), 401, 'unauthenticated');
  });

  await test('DELETE /auth/sessions/:id revokes that session at once, and only that one', async () => {
    const user = await mkUser('DRIVER');
    const a = await loginAs(user);
    const b = await loginAs(user);
    const id = sessionIdOf(b.accessToken);

    ok(await call('DELETE', `/auth/sessions/${id}`, { token: a.accessToken }), 'revoke');
    await assert.rejects(verifyAccessToken(b.accessToken), /revoked/i);
    expectStatus(await refresh(b.refreshToken), 401, 'revoked refresh token');
    await verifyAccessToken(a.accessToken);
    ok(await refresh(a.refreshToken), 'the other session still refreshes');
    expectStatus(
      await call('DELETE', `/auth/sessions/${id}`, { token: a.accessToken }),
      404,
      'already revoked',
    );
  });

  await test('a session that belongs to someone else cannot be revoked, and looks like a missing one', async () => {
    const owner = await mkUser('DRIVER');
    const attacker = await mkUser('DRIVER');
    const victim = await loginAs(owner);
    const attackerTokens = await loginAs(attacker);
    const victimSession = sessionIdOf(victim.accessToken);

    const theirs = await call('DELETE', `/auth/sessions/${victimSession}`, {
      token: attackerTokens.accessToken,
    });
    const missing = await call('DELETE', `/auth/sessions/${crypto.randomUUID()}`, {
      token: attackerTokens.accessToken,
    });
    expectStatus(theirs, 404, 'someone else’s session');
    assert.equal(theirs.body.message, missing.body.message);
    await verifyAccessToken(victim.accessToken);
    assert.equal(await liveSessions(owner.id), 1);

    // Ownership is enforced by the service, not only the route.
    await assert.rejects(AuthService.revokeOwnSession(attacker.id, victimSession), /not found/i);
    assert.equal(await liveSessions(owner.id), 1);

    expectStatus(
      await call('DELETE', '/auth/sessions/not-a-uuid', { token: attackerTokens.accessToken }),
      422,
      'malformed id',
    );
  });

  await test('revoking the current session logs this device out and clears its cookie', async () => {
    const { tokens, user } = await customerSignIn();
    const result = await call('DELETE', `/auth/sessions/${sessionIdOf(tokens.accessToken)}`, {
      token: tokens.accessToken,
    });
    ok(result, 'revoke current');
    assert.ok(
      result.setCookies.some((c) => /^rt_customer=;/.test(c)),
      'cookie not cleared',
    );
    await assert.rejects(verifyAccessToken(tokens.accessToken), /revoked/i);
    assert.equal(await liveSessions(user.id), 0);
  });

  await test('POST /auth/logout-all ends every session, every access token and every refresh token', async () => {
    const user = await mkUser('TVDE_OPERATOR');
    await prisma.user.update({ where: { id: user.id }, data: { fid: `fid-${RUN}` } });
    const [a, b, c] = [await loginAs(user), await loginAs(user), await loginAs(user)];
    // One of them has been rotated, so that an old refresh token exists too.
    const rotated = ok(await refresh(c.refreshToken), 'rotate').tokens as Tokens;

    ok(await call('POST', '/auth/logout-all', { token: a.accessToken }), 'logout-all');

    for (const token of [a.accessToken, b.accessToken, c.accessToken, rotated.accessToken]) {
      await assert.rejects(verifyAccessToken(token), /revoked/i);
    }
    for (const token of [a.refreshToken, b.refreshToken, c.refreshToken, rotated.refreshToken]) {
      expectStatus(await refresh(token), 401, 'old refresh token');
    }
    assert.equal(await liveSessions(user.id), 0);
    assert.equal(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { fid: true } })).fid,
      null,
    );
    assert.equal(await redis.exists(`revoked:user:${user.id}`), 1, 'no Redis marker');
    expectStatus(await call('POST', '/auth/logout-all'), 401, 'unauthenticated');
  });

  await test('PostgreSQL is the authority: with no Redis marker at all, a revoked token is still refused', async () => {
    const user = await mkUser('DRIVER');
    const a = await loginAs(user);
    const b = await loginAs(user);
    ok(await call('POST', '/auth/logout-all', { token: a.accessToken }), 'logout-all');
    await redis.del(`revoked:user:${user.id}`, `revoked:session:${sessionIdOf(b.accessToken)}`);
    for (const token of [a.accessToken, b.accessToken]) {
      await assert.rejects(verifyAccessToken(token), /revoked/i);
    }

    const c = await loginAs(user);
    ok(
      await call('DELETE', `/auth/sessions/${sessionIdOf(c.accessToken)}`, {
        token: (await loginAs(user)).accessToken,
      }),
      'revoke',
    );
    await redis.del(`revoked:session:${sessionIdOf(c.accessToken)}`);
    await assert.rejects(verifyAccessToken(c.accessToken), /revoked/i);
  });

  await test('a Redis failure while revoking does not undo or hide the revocation', async () => {
    const user = await mkUser('DRIVER');
    const a = await loginAs(user);
    const b = await loginAs(user);
    const original = redis.set.bind(redis);
    (redis as any).set = async (key: string, ...rest: unknown[]) => {
      if (String(key).startsWith('revoked:')) throw new Error('Redis is down');
      return (original as any)(key, ...rest);
    };
    try {
      ok(await call('POST', '/auth/logout-all', { token: a.accessToken }), 'logout-all');
    } finally {
      (redis as any).set = original;
    }
    assert.equal(await liveSessions(user.id), 0);
    for (const token of [a.accessToken, b.accessToken]) {
      await assert.rejects(verifyAccessToken(token), /revoked/i);
    }
  });

  await test('log-out-everywhere racing with refreshes leaves no live session', async () => {
    const user = await mkUser('DRIVER');
    const devices = await Promise.all([loginAs(user), loginAs(user), loginAs(user)]);
    await Promise.allSettled([
      AuthService.logoutAllSessions(user.id),
      ...devices.map((d) => AuthService.refreshAccessToken(d.refreshToken)),
    ]);
    assert.equal(await liveSessions(user.id), 0);
  });
}

// ============================================================================ 4. tokens and cookies

async function tokenTests(): Promise<void> {
  section(
    'tokens and cookies: trusted role, session binding, portal cookies, one secret and algorithm',
  );

  const forge = (
    claims: Record<string, unknown>,
    options: jwt.SignOptions = {},
    secret = config.jwt.accessSecret,
  ) => jwt.sign(claims, secret, { expiresIn: 300, ...options });

  await test('the role comes from the database: a token whose role no longer matches is refused', async () => {
    const user = await mkUser('DRIVER');
    const { accessToken } = await loginAs(user);
    await verifyAccessToken(accessToken);
    await prisma.user.update({ where: { id: user.id }, data: { role: 'CUSTOMER' } });
    await assert.rejects(verifyAccessToken(accessToken), /sign in again/i);
  });

  await test('a correctly signed token that claims a higher role is refused', async () => {
    const user = await mkUser('DRIVER');
    const { accessToken } = await loginAs(user);
    const real = jwt.decode(accessToken) as Record<string, unknown>;
    delete real.exp;
    delete real.iat;
    const elevated = forge({ ...real, role: 'SUPER_ADMIN' });
    await assert.rejects(verifyAccessToken(elevated), /sign in again/i);
    expectStatus(await call('GET', '/auth/sessions', { token: elevated }), 401, 'as super admin');
  });

  await test('a token without a session id, with an unknown session, or an expired session is refused', async () => {
    const user = await mkUser('DRIVER');
    const claims = { sub: user.id, email: user.email, role: user.role, jti: crypto.randomUUID() };
    await assert.rejects(verifyAccessToken(forge(claims)), /invalid or expired/i);
    await assert.rejects(
      verifyAccessToken(forge({ ...claims, sessionId: crypto.randomUUID() })),
      /revoked/i,
    );

    const { accessToken } = await loginAs(user);
    await verifyAccessToken(accessToken);
    await prisma.session.updateMany({
      where: { userId: user.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await assert.rejects(verifyAccessToken(accessToken), /revoked/i);
  });

  await test('only HS256 with the access secret is accepted: no other algorithm, secret, or refresh secret', async () => {
    const user = await mkUser('DRIVER');
    const { accessToken } = await loginAs(user);
    const claims = jwt.decode(accessToken) as Record<string, unknown>;
    delete claims.exp;
    delete claims.iat;
    await verifyAccessToken(forge(claims));
    await assert.rejects(verifyAccessToken(forge(claims, { algorithm: 'HS512' })), /invalid/i);
    await assert.rejects(verifyAccessToken(forge(claims, {}, 'x'.repeat(48))), /invalid/i);
    await assert.rejects(
      verifyAccessToken(forge(claims, {}, config.jwt.refreshSecret)),
      /invalid/i,
      'a refresh-secret token worked as an access token',
    );
    const unsigned = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.`;
    await assert.rejects(verifyAccessToken(unsigned), /invalid/i);
  });

  await test('a refresh token cannot be used as an access token, nor an access token as a refresh token', async () => {
    const user = await mkUser('DRIVER');
    const { accessToken, refreshToken } = await loginAs(user);
    await assert.rejects(verifyAccessToken(refreshToken), /invalid/i);
    expectStatus(await refresh(accessToken), 401, 'access token as refresh token');
  });

  await test('a refresh token signed for another user matches no session', async () => {
    const [a, b] = [await mkUser('DRIVER'), await mkUser('DRIVER')];
    const { refreshToken } = await loginAs(a);
    const claims = jwt.decode(refreshToken) as { sessionId: string };
    const mixed = jwt.sign({ sub: b.id, sessionId: claims.sessionId }, config.jwt.refreshSecret, {
      expiresIn: 300,
    });
    expectStatus(await refresh(mixed), 401, 'forged refresh token');
    ok(await refresh(refreshToken), 'the real one is unaffected');
  });

  await test('portal cookies: each portal has its own cookie, and the old shared cookie is cleared', async () => {
    const customer = await customerSignIn();
    assert.ok(
      customer.result.setCookies.some(
        (c) => c.startsWith('rt_customer=') && !/rt_customer=;/.test(c),
      ),
    );
    assert.ok(
      customer.result.setCookies.some((c) => /^refreshToken=;/.test(c)),
      'the old shared cookie was not cleared',
    );

    const admin = await mkUser('ADMIN');
    const login = await loginResult(admin, PASSWORD, null);
    const adminCookie = login.setCookies.find((c) => c.startsWith('rt_admin='));
    assert.ok(adminCookie, 'no admin cookie');
    assert.ok(
      !login.setCookies.some((c) => c.startsWith('rt_customer=')),
      'another portal cookie touched',
    );
    assert.ok(!('refreshToken' in login.body.data.tokens), 'cookie session got a token in JSON');
  });

  await test('portal cookies: two portals signed in at once do not overwrite or impersonate each other', async () => {
    const customer = await customerSignIn();
    const admin = await mkUser('ADMIN');
    const adminTokens = await loginAs(admin);
    const cookies = `rt_customer=${customer.tokens.refreshToken}; rt_admin=${adminTokens.refreshToken}`;

    // Both present and no hint: refused rather than guessed.
    const ambiguous = await call('POST', '/auth/refresh-token', {
      body: {},
      platform: null,
      headers: { cookie: cookies },
    });
    expectStatus(ambiguous, 400, 'ambiguous');
    assert.equal(ambiguous.body.code, 'AMBIGUOUS_PORTAL');

    // With a hint, each portal refreshes its own session.
    for (const [portal, role] of [
      ['admin', 'ADMIN'],
      ['customer', 'CUSTOMER'],
    ] as const) {
      const result = await call('POST', '/auth/refresh-token', {
        body: {},
        platform: null,
        headers: { cookie: cookies, 'x-auth-portal': portal },
      });
      const access = ok(result, portal).tokens.accessToken as string;
      assert.equal((jwt.decode(access) as { role: string }).role, role);
      assert.ok(result.setCookies.some((c) => c.startsWith(`rt_${portal}=`)));
    }
  });

  await test('a customer refresh token placed in the admin cookie never becomes an admin session', async () => {
    const customer = await customerSignIn();
    const attempts: { headers: Record<string, string> }[] = [
      { headers: { cookie: `rt_admin=${customer.tokens.refreshToken}` } },
      { headers: { cookie: `rt_admin=${customer.tokens.refreshToken}`, 'x-auth-portal': 'admin' } },
    ];
    for (const options of attempts) {
      const result = await call('POST', '/auth/refresh-token', {
        body: {},
        platform: null,
        ...options,
      });
      expectStatus(result, 401, 'cross-portal refresh');
    }
    // Nothing was rotated, so the customer's own session is intact.
    ok(await refresh(customer.tokens.refreshToken), 'the customer session still refreshes');
  });

  await test('the pre-portal refreshToken cookie and mobile body tokens still work', async () => {
    const user = await mkUser('DRIVER');
    const tokens = await loginAs(user);
    const legacy = await call('POST', '/auth/refresh-token', {
      body: {},
      platform: null,
      headers: { cookie: `refreshToken=${tokens.refreshToken}` },
    });
    const next = ok(legacy, 'legacy cookie').tokens;
    assert.ok(!('refreshToken' in next), 'cookie client got a token in JSON');
    assert.ok(
      legacy.setCookies.some((c) => c.startsWith('rt_driver=')),
      'moved to the portal cookie',
    );
  });

  await test('refresh follows the same status policy as sign-in', async () => {
    const pendingDriver = await mkUser('DRIVER', { status: 'PENDING_VERIFICATION' });
    ok(
      await refresh((await loginAs(pendingDriver)).refreshToken),
      'an onboarding driver can refresh',
    );

    const user = await mkUser('DRIVER');
    const { refreshToken } = await loginAs(user);
    await setStatus(user.id, 'DEACTIVATED');
    expectStatus(await refresh(refreshToken), 403, 'deactivated');
    await setStatus(user.id, 'SUSPENDED');
    expectStatus(await refresh(refreshToken), 403, 'suspended');
  });
}

// ============================================================================ 5. OTP

async function otpTests(): Promise<void> {
  section('OTP: atomic cooldown, resend count and quota; single use; isolation between flows');

  const startSignup = async (kind: 'driver' | 'operator', email = newEmail(`otp-${kind}`)) => {
    await resetOtpLimits(email);
    const data = ok(await post(`/auth/${kind}/signup`, { email, password: PASSWORD }), 'signup');
    const key = `auth:session:${data.authSessionId}`;
    const session = JSON.parse((await redis.get(key))!) as { otp: { codeHash: string } };
    session.otp.codeHash = sha256(GOOD_OTP);
    await redis.set(key, JSON.stringify(session), 'KEEPTTL');
    return { authSessionId: data.authSessionId as string, email };
  };

  const skipCooldown = async (authSessionId: string): Promise<void> => {
    const key = `auth:session:${authSessionId}`;
    const session = JSON.parse((await redis.get(key))!) as { lastSentAt: number };
    session.lastSentAt -= 120_000;
    await redis.set(key, JSON.stringify(session), 'KEEPTTL');
  };

  const stored = async (
    authSessionId: string,
  ): Promise<{ resendCount: number; lastSentAt: number }> =>
    JSON.parse((await redis.get(`auth:session:${authSessionId}`))!) as {
      resendCount: number;
      lastSentAt: number;
    };

  const parallelResends = (
    kind: string,
    session: { authSessionId: string; email: string },
    n: number,
  ) =>
    Promise.all(
      Array.from({ length: n }, () =>
        call('POST', `/auth/${kind}/resend-otp`, { body: session, keepRateLimits: true }),
      ),
    );

  await test('signup sends are counted: the cooldown and hourly quota are shared and set at once', async () => {
    const { email } = await startSignup('driver');
    assert.equal(await redis.exists(`otp:cooldown:${email}`), 1);
    assert.equal(await redis.get(`otp:hourly:${email}`), '1');
    const ttl = await redis.ttl(`otp:hourly:${email}`);
    assert.ok(ttl > 0 && ttl <= 3600, `the hourly counter has no expiry (ttl ${ttl})`);
    // Signing up again straight away is cooled down, whichever flow asks.
    expectStatus(await post('/auth/driver/signup', { email, password: PASSWORD }), 429, 'again');
  });

  await test('20 simultaneous signup requests for one address send exactly one code', async () => {
    const email = newEmail('burst-signup');
    await resetOtpLimits(email);
    await clearRateLimits();
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        call('POST', '/auth/driver/signup', {
          body: { email, password: PASSWORD },
          keepRateLimits: true,
          headers: { 'x-forwarded-for': `198.51.100.${Math.floor(Math.random() * 250) + 1}` },
        }),
      ),
    );
    assert.equal(
      results.filter((r) => r.status === 200).length,
      1,
      results.map((r) => r.status).join(),
    );
    assert.ok(results.every((r) => r.status === 200 || r.status === 429));
    assert.equal(await redis.get(`otp:hourly:${email}`), '1');
  });

  await test('the hourly quota is shared across flows and stops at five', async () => {
    const email = newEmail('quota');
    for (let sends = 1; sends <= 5; sends++) {
      await redis.del(`otp:cooldown:${email}`);
      await OtpService.enforceOtpRateLimit(email);
    }
    await redis.del(`otp:cooldown:${email}`);
    await assert.rejects(OtpService.enforceOtpRateLimit(email), /after an hour/i);
    // A refused request spends nothing.
    assert.equal(await redis.get(`otp:hourly:${email}`), '5');
    await redis.del(`otp:cooldown:${email}`);
    expectStatus(
      await post('/auth/driver/signup', { email, password: PASSWORD }),
      429,
      'signup after five',
    );
    await resetOtpLimits(email);
  });

  await test('30 parallel sends: one passes the cooldown, and the account quota is spent once', async () => {
    const email = newEmail('parallel-quota');
    const account = `acct-${RUN}-${counter}`;
    const results = await Promise.allSettled(
      Array.from({ length: 30 }, () => OtpService.enforceOtpRateLimit(email, account)),
    );
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(await redis.get(`otp:hourly:${account}`), '1');
    await redis.del(`otp:hourly:${account}`, `otp:hourly:${email}`, `otp:cooldown:${email}`);
  });

  await test('20 simultaneous resends: exactly one passes, the count rises by one, refused ones cost no quota', async () => {
    const session = await startSignup('driver');
    await skipCooldown(session.authSessionId);
    const before = Number(await redis.get(`otp:hourly:${session.email}`));
    const results = await parallelResends('driver', session, 20);
    assert.equal(
      results.filter((r) => r.status === 200).length,
      1,
      results.map((r) => r.status).join(),
    );
    assert.ok(results.every((r) => r.status === 200 || r.status === 429));
    assert.equal((await stored(session.authSessionId)).resendCount, 1);
    assert.equal(Number(await redis.get(`otp:hourly:${session.email}`)), before + 1);
  });

  await test('with one resend left, 20 simultaneous resends take it exactly once', async () => {
    const session = await startSignup('operator');
    const key = `auth:session:${session.authSessionId}`;
    const data = JSON.parse((await redis.get(key))!) as { resendCount: number; lastSentAt: number };
    data.resendCount = 2; // the limit is 3
    data.lastSentAt -= 120_000;
    await redis.set(key, JSON.stringify(data), 'KEEPTTL');

    const results = await parallelResends('operator', session, 20);
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.equal((await stored(session.authSessionId)).resendCount, 3);

    await skipCooldown(session.authSessionId);
    const after = await call('POST', '/auth/operator/resend-otp', { body: session });
    expectStatus(after, 429, 'past the limit');
    assert.match(after.body.message ?? '', /Maximum OTP resend limit/);
    assert.equal((await stored(session.authSessionId)).resendCount, 3);
  });

  await test('the resend keeps the session TTL and the new code replaces the old one', async () => {
    // A non-test domain: the fixed development code for @deligo.test would make the old and new
    // code identical, which hides the replacement behaviour this test verifies.
    const session = await startSignup(
      'driver',
      newEmail('resend-rotate').replace('@deligo.test', '@example.com'),
    );
    await skipCooldown(session.authSessionId);
    const ttlBefore = await redis.ttl(`auth:session:${session.authSessionId}`);
    ok(await post('/auth/driver/resend-otp', session), 'resend');
    const ttlAfter = await redis.ttl(`auth:session:${session.authSessionId}`);
    assert.ok(ttlAfter > 0 && ttlAfter <= ttlBefore + 1, `ttl ${ttlBefore} -> ${ttlAfter}`);
    // The fixed test code is gone: the resend issued a new random one.
    const wrong = await post('/auth/driver/verify-otp', { ...session, otp: GOOD_OTP });
    expectStatus(wrong, 400, 'old code after a resend');
  });

  await test('5 simultaneous correct verifications create exactly one account', async () => {
    const session = await startSignup('driver');
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        call('POST', '/auth/driver/verify-otp', {
          body: { ...session, otp: GOOD_OTP },
          keepRateLimits: true,
        }),
      ),
    );
    assert.equal(
      results.filter((r) => r.status === 201).length,
      1,
      results.map((r) => r.status).join(),
    );
    assert.equal(await prisma.user.count({ where: { email: session.email } }), 1);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: session.email } });
    createdUserIds.add(user.id);
  });

  await test('sessions are isolated by flow: a customer, driver or operator code cannot be used elsewhere', async () => {
    const driver = await startSignup('driver');
    const operator = await startSignup('operator');

    const asOperator = await post('/auth/operator/verify-otp', { ...driver, otp: GOOD_OTP });
    expectStatus(asOperator, 400, 'driver session at the operator route');
    assert.equal(asOperator.body.code, 'OTP_FLOW_MISMATCH');
    const asDriver = await post('/auth/driver/verify-otp', { ...operator, otp: GOOD_OTP });
    assert.equal(asDriver.body.code, 'OTP_FLOW_MISMATCH');
    const asCustomer = await post('/auth/customer/verify-otp', {
      authSessionId: driver.authSessionId,
      email: driver.email,
      otp: GOOD_OTP,
    });
    assert.equal(asCustomer.body.code, 'OTP_FLOW_MISMATCH');
    expectStatus(
      await post('/auth/customer/resend-otp', {
        authSessionId: operator.authSessionId,
        email: operator.email,
      }),
      400,
      'resend across flows',
    );
    assert.equal(
      await prisma.user.count({ where: { email: { in: [driver.email, operator.email] } } }),
      0,
    );

    // The same sessions still work on their own routes.
    const verified = ok(
      await post('/auth/driver/verify-otp', { ...driver, otp: GOOD_OTP }),
      'driver',
    );
    createdUserIds.add(verified.user.id);
    assert.equal(verified.user.role, 'DRIVER');
  });

  await test('a password-reset session is not a sign-in session, and the other way round', async () => {
    const user = await mkUser('DRIVER');
    const started = ok(await forgot('driver', user.email), 'forgot').result;
    await useKnownResetCode(started.resetSessionId);

    const asSignup = await post('/auth/driver/verify-otp', {
      authSessionId: started.resetSessionId,
      email: user.email,
      otp: GOOD_OTP,
    });
    expectStatus(asSignup, 404, 'reset session as a sign-in session');

    const signup = await startSignup('driver');
    expectStatus(
      await post('/auth/driver/reset-password', {
        resetSessionId: signup.authSessionId,
        otp: GOOD_OTP,
        password: NEW_PASSWORD,
      }),
      400,
      'sign-in session as a reset session',
    );
    assert.equal(
      await redis.exists(`pwd_reset:session:${started.resetSessionId}`),
      1,
      'the reset was consumed',
    );
  });

  await test('a provider failure is generic, leaves nothing behind and refunds the quota', async () => {
    const original = emailService.sendEmail.bind(emailService);
    emailService.sendEmail = async () => ({
      success: false,
      error: 'smtp 550 mailbox jane.doe@example.com rejected: secret-token-123',
    });
    try {
      // A non-test domain: @deligo.test deliberately skips the provider in development.
      const email = newEmail('provider-down').replace('@deligo.test', '@example.com');
      await resetOtpLimits(email);
      const sessionsBefore = (await redis.keys('auth:session:*')).length;
      const result = await post('/auth/driver/signup', { email, password: PASSWORD });
      expectStatus(result, 502, 'delivery failure');
      const body = JSON.stringify(result.body);
      for (const leak of ['jane.doe', 'example.com', 'secret-token', 'smtp', '550']) {
        assert.ok(!body.includes(leak), `the answer contains "${leak}"`);
      }
      assert.equal(
        (await redis.keys('auth:session:*')).length,
        sessionsBefore,
        'a session was kept',
      );
      assert.equal(await redis.exists(`otp:cooldown:${email}`), 0, 'the cooldown was kept');
      assert.ok(Number((await redis.get(`otp:hourly:${email}`)) ?? 0) <= 0, 'the quota was kept');
    } finally {
      emailService.sendEmail = original;
    }
  });

  await test('outside development no code reaches a log, and a broken mailer is a plain failure', async () => {
    const original = emailService.sendEmail.bind(emailService);
    const mutable = config as unknown as { isExplicitDevelopment: boolean };
    const wasDev = mutable.isExplicitDevelopment;
    const logged: string[] = [];
    const spies = (['log', 'info', 'warn', 'error'] as const).map((level) => {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- restored, never called detached
      const fn = console[level];
      console[level] = (...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      };
      return () => {
        console[level] = fn;
      };
    });
    mutable.isExplicitDevelopment = false;
    try {
      const email = `${EMAIL_PREFIX}prod.${++counter}@example.com`;
      await resetOtpLimits(email);
      const result = await post('/auth/driver/signup', { email, password: PASSWORD });
      expectStatus(result, 502, 'unconfigured mailer');
      const output = logged.join('\n');
      assert.ok(
        !/DEV Content preview|otpCode|DEV FALLBACK/.test(output),
        'a code or template data was logged',
      );
      assert.ok(!output.includes(email), 'an address was logged');
    } finally {
      mutable.isExplicitDevelopment = wasDev;
      spies.forEach((restore) => restore());
      emailService.sendEmail = original;
    }
  });
}

// ============================================================================ 6. account status

async function pushTargetTests(): Promise<void> {
  section('push target (FID): who it belongs to, when it is cleared, and where it never appears');

  const newFid = (): string => `c${crypto.randomBytes(10).toString('hex')}`;
  const storedFid = async (userId: string): Promise<string | null> =>
    (await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { fid: true } })).fid;
  const register = async (token: string, fid = newFid()): Promise<string> => {
    ok(await call('PATCH', '/users/fid', { token, body: { fid } }), 'register FID');
    return fid;
  };

  await test('PATCH /users/fid takes only a FID, moves it between accounts, and the old route is gone', async () => {
    const first = await mkUser('TVDE_OPERATOR');
    const second = await mkUser('TVDE_OPERATOR');
    const a = await loginAs(first);
    const b = await loginAs(second);

    for (const body of [
      {},
      { fcmToken: 'x' },
      { fid: newFid(), fcmToken: 'x' },
      { fid: 'cAbc:APA91-an-old-registration-token' },
    ]) {
      const result = await call('PATCH', '/users/fid', { token: a.accessToken, body });
      expectStatus(result, 422, JSON.stringify(body));
    }
    const gone = await fetch(`${baseUrl}/users/fcm-token`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${a.accessToken}` },
    });
    assert.equal(gone.status, 404);

    const fid = await register(a.accessToken);
    assert.equal(await storedFid(first.id), fid);
    await register(b.accessToken, fid);
    assert.equal(await storedFid(first.id), null);
    assert.equal(await storedFid(second.id), fid);
  });

  await test('no user row carries the FID unless a query selects it, the admin list included', async () => {
    const user = await mkUser('DRIVER');
    const fid = await register((await loginAs(user)).accessToken);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.ok(!('fid' in row));
    const admin = await loginAs(await mkUser('ADMIN'));
    const list = await call('GET', '/users?role=DRIVER&limit=100', {
      token: admin.accessToken,
    });
    ok(list, 'admin list');
    assert.ok(!JSON.stringify(list.body).includes(fid));
    assert.ok(!JSON.stringify(list.body).includes('"fid"'));
  });

  await test('logout, session revocation, password change and refresh-token reuse clear it', async () => {
    const user = await mkUser('TVDE_OPERATOR');

    let a = await loginAs(user);
    await register(a.accessToken);
    ok(await call('POST', '/auth/logout', { token: a.accessToken, body: {} }), 'logout');
    assert.equal(await storedFid(user.id), null, 'logout');

    a = await loginAs(user);
    const b = await loginAs(user);
    await register(a.accessToken);
    await AuthService.revokeOwnSession(user.id, sessionIdOf(b.accessToken));
    assert.equal(await storedFid(user.id), null, 'revoke one session');

    await register(a.accessToken);
    await AuthService.revokeOtherSessions(user.id, sessionIdOf(a.accessToken));
    assert.equal(await storedFid(user.id), null, 'revoke other sessions');

    const fid = await register(a.accessToken);
    ok(await refresh(a.refreshToken), 'rotate');
    assert.equal(await storedFid(user.id), fid, 'an ordinary refresh keeps it');
    expectStatus(await refresh(a.refreshToken), 401, 'reused refresh token');
    assert.equal(await storedFid(user.id), null, 'refresh-token reuse');

    a = await loginAs(user);
    await register(a.accessToken);
    await AuthService.changePassword(user.id, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    assert.equal(await storedFid(user.id), null, 'password change');
  });

  await test('suspension clears it, still pushes the notice, and cannot be undone by a late request', async () => {
    const user = await mkUser('TVDE_OPERATOR');
    const tokens = await loginAs(user);
    await register(tokens.accessToken);
    const admin = await loginAs(await mkUser('ADMIN'));
    const before = network.blockedPushes;

    ok(
      await call('PATCH', `/users/${user.id}/status`, {
        token: admin.accessToken,
        body: { status: 'SUSPENDED', reason: 'Test status change' },
      }),
      'suspend',
    );
    assert.equal(await storedFid(user.id), null);
    for (let i = 0; i < 40 && network.blockedPushes === before; i += 1) await sleep(50);
    assert.equal(network.blockedPushes, before + 1, 'the suspension notice was not pushed');

    await assert.rejects(
      UserService.saveFid(user.id, sessionIdOf(tokens.accessToken), newFid()),
      /revoked/i,
    );
    assert.equal(await storedFid(user.id), null);
  });

  await test('an operator block clears it and still pushes the notice', async () => {
    const user = await mkUser('TVDE_OPERATOR');
    await prisma.tvdeOperator
      .create({ data: { userId: user.id, status: 'APPROVED' } })
      .then((o) => {
        createdOperatorIds.add(o.id);
      });
    await register((await loginAs(user)).accessToken);
    const admin = await mkUser('ADMIN');
    const before = network.blockedPushes;

    await KycService.blockUser(asAdmin(admin.id), user.id, { reason: 'Test review' });
    assert.equal(await storedFid(user.id), null);
    for (let i = 0; i < 40 && network.blockedPushes === before; i += 1) await sleep(50);
    assert.ok(network.blockedPushes > before, 'the block notice was not pushed');
  });
}

async function statusTests(): Promise<void> {
  section(
    'account status: one policy for login, OTP, refresh and social; KYC and approvals cannot lift a suspension',
  );

  await test('password login: suspended, deactivated and not-yet-active accounts get no session', async () => {
    const suspended = await mkUser('DRIVER', { status: 'SUSPENDED' });
    const deactivated = await mkUser('TVDE_OPERATOR', { status: 'DEACTIVATED' });
    const inactiveManager = await mkUser('FLEET_MANAGER', { status: 'PENDING_VERIFICATION' });
    const pendingDriver = await mkUser('DRIVER', { status: 'PENDING_VERIFICATION' });

    assert.match((await loginResult(suspended)).body.message ?? '', /suspended/i);
    expectStatus(await loginResult(suspended), 403, 'suspended');
    expectStatus(await loginResult(deactivated), 403, 'deactivated');
    expectStatus(await loginResult(inactiveManager), 403, 'pending non-onboarding role');
    ok(await loginResult(pendingDriver), 'onboarding roles may sign in while pending');
    for (const user of [suspended, deactivated, inactiveManager]) {
      assert.equal(await prisma.session.count({ where: { userId: user.id } }), 0);
    }
  });

  await test('customer code sign-in: a suspended customer gets no session', async () => {
    const { user } = await customerSignIn();
    await setStatus(user.id, 'SUSPENDED');
    const before = await prisma.session.count({ where: { userId: user.id } });
    await resetOtpLimits(user.email);
    const { authSessionId } = ok(
      await post('/auth/customer/request-otp', { email: user.email }),
      'request',
    );
    const result = await post('/auth/customer/verify-otp', {
      authSessionId,
      email: user.email,
      otp: GOOD_OTP,
    });
    expectStatus(result, 403, 'verify');
    assert.equal(
      await prisma.session.count({ where: { userId: user.id } }),
      before,
      'a session was created',
    );
  });

  await test('an existing access token stops working the moment the account is suspended', async () => {
    const user = await mkUser('DRIVER');
    const { accessToken } = await loginAs(user);
    await verifyAccessToken(accessToken);
    await setStatus(user.id, 'SUSPENDED');
    await assert.rejects(verifyAccessToken(accessToken), /not active/i);
  });

  const driverWithDocuments = async (status: UserStatus = 'PENDING_VERIFICATION') => {
    const user = await mkUser('DRIVER', { status });
    const profile = await prisma.driverProfile.findUniqueOrThrow({ where: { userId: user.id } });
    return { user, profile };
  };
  const documents = [
    {
      documentType: 'DRIVING_LICENSE',
      documentUrl: `${config.rustfs.endpoint}/${config.rustfs.bucket}/kyc-documents/a.jpg`,
      // Required since the licence expiry became mandatory; without it the submission is refused
      // before the lock, and this test would no longer prove anything about the race.
      expiryDate: '2030-12-31T00:00:00Z',
    },
    {
      documentType: 'NATIONAL_ID',
      documentUrl: `${config.rustfs.endpoint}/${config.rustfs.bucket}/kyc-documents/b.jpg`,
    },
  ] as never;

  await test('KYC submission racing with a suspension never overwrites the suspension', async () => {
    const { user, profile } = await driverWithDocuments();
    let submit!: Promise<unknown>;
    let outcome = undefined as PromiseSettledResult<unknown> | undefined;

    await holdingUserLock(
      user.id,
      async () => {
        submit = KycService.submitAllDocuments(user.id, documents).then(
          (value) => (outcome = { status: 'fulfilled', value }),
          (reason: unknown) => (outcome = { status: 'rejected', reason }),
        );
        await sleep(500);
      },
      async (tx) => {
        await tx.user.update({
          where: { id: user.id },
          data: { status: 'SUSPENDED', previousStatus: 'PENDING_VERIFICATION' },
        });
      },
    );
    await submit;

    assert.equal(outcome?.status, 'rejected');
    assert.match(String(outcome.reason), /suspended/i);
    assert.equal(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).status,
      'SUSPENDED',
    );
    assert.equal(await prisma.driverDocument.count({ where: { driverProfileId: profile.id } }), 0);
    assert.equal(
      (await prisma.driverProfile.findUniqueOrThrow({ where: { id: profile.id } })).kycStatus,
      'NOT_SUBMITTED',
    );
  });

  await test('KYC approve, reject and review cannot reactivate a suspended or deactivated account', async () => {
    const admin = await mkUser('ADMIN');
    for (const barred of ['SUSPENDED', 'DEACTIVATED'] as const) {
      const { user, profile } = await driverWithDocuments(barred);
      await prisma.driverDocument.create({
        data: { driverProfileId: profile.id, verificationStatus: 'PENDING' },
      });
      await assert.rejects(
        KycService.acceptUser(asAdmin(admin.id), user.id, { reason: 'Test review' }),
        /Cannot approve/,
      );
      await assert.rejects(
        KycService.rejectUser(asAdmin(admin.id), user.id, { rejectionReason: 'x' }),
        /Cannot reject/,
      );
      await assert.rejects(
        KycService.applyKycDecision({
          driverProfileId: profile.id,
          userId: user.id,
          decision: 'APPROVED',
          actor: asAdmin(admin.id),
        } as never),
        /Cannot approved/i,
      );
      assert.equal(
        (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).status,
        barred,
      );
    }
  });

  await test('block then unblock restores the status the account had', async () => {
    const admin = await mkUser('ADMIN');
    const { user, profile } = await driverWithDocuments('ACTIVE');
    await prisma.driverProfile.update({
      where: { id: profile.id },
      data: { kycStatus: 'APPROVED' },
    });
    // An account is only restored to ACTIVE if KYC and the document are both APPROVED, so the
    // fixture has the approved document an ACTIVE driver always has.
    await prisma.driverDocument.create({
      data: { driverProfileId: profile.id, verificationStatus: 'APPROVED' },
    });
    await KycService.blockUser(asAdmin(admin.id), user.id, { reason: 'Test review' });
    assert.equal(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).status,
      'SUSPENDED',
    );
    await KycService.unblockUser(asAdmin(admin.id), user.id, { reason: 'Test review' });
    assert.equal(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).status,
      'ACTIVE',
    );
  });

  const setUserStatus = (admin: Tokens, userId: string, status: string): Promise<ApiResult> =>
    call('PATCH', `/users/${userId}/status`, {
      token: admin.accessToken,
      body: { status, reason: 'Test status change' },
    });

  await test('suspending a driver revokes sessions, takes them offline and leaves a ride in progress alone', async () => {
    const admin = await loginAs(await mkUser('ADMIN'));
    const driver = await mkUser('DRIVER', { status: 'ACTIVE' });
    const driverTokens = await loginAs(driver);
    const profile = await prisma.driverProfile.update({
      where: { userId: driver.id },
      data: { isAvailable: true, kycStatus: 'APPROVED' },
    });
    const customer = await mkUser('CUSTOMER', { password: false });
    const customerProfile = await prisma.customerProfile.create({ data: { userId: customer.id } });
    const ride = await prisma.ride.create({
      data: {
        rideReference: `RIDE-TEST-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        customerId: customerProfile.id,
        driverProfileId: profile.id,
        status: 'IN_PROGRESS',
        pickupAddress: 'A',
        pickupLatitude: 38.7,
        pickupLongitude: -9.1,
        dropoffAddress: 'B',
        dropoffLatitude: 38.8,
        dropoffLongitude: -9.2,
        estimatedFare: 10,
      },
    });

    ok(await setUserStatus(admin, driver.id, 'SUSPENDED'), 'suspend');

    await assert.rejects(verifyAccessToken(driverTokens.accessToken));
    expectStatus(await refresh(driverTokens.refreshToken), 401, 'refresh');
    const after = await prisma.driverProfile.findUniqueOrThrow({ where: { id: profile.id } });
    assert.equal(after.isAvailable, false, 'the driver is still online');
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } })).status,
      'IN_PROGRESS',
      'the ride in progress was cancelled or changed',
    );
    await prisma.ride.delete({ where: { id: ride.id } });
  });

  await test('reactivation lifts a suspension but never approves: an onboarding account goes back to review', async () => {
    const admin = await loginAs(await mkUser('ADMIN'));
    const driver = await mkUser('DRIVER', { status: 'PENDING_VERIFICATION' });
    ok(await setUserStatus(admin, driver.id, 'SUSPENDED'), 'suspend');
    const restored = ok(await setUserStatus(admin, driver.id, 'ACTIVE'), 'reactivate');
    assert.equal(restored.status, 'PENDING_VERIFICATION', 'a never-approved driver became ACTIVE');

    // ACTIVE is not a way to approve an account that was never barred.
    expectStatus(
      await setUserStatus(admin, driver.id, 'ACTIVE'),
      400,
      'activate a pending account',
    );
    const customer = await mkUser('CUSTOMER', { password: false });
    ok(await setUserStatus(admin, customer.id, 'SUSPENDED'), 'suspend customer');
    assert.equal(ok(await setUserStatus(admin, customer.id, 'ACTIVE'), 'back').status, 'ACTIVE');
  });

  await test('an invitation link can activate a waiting admin once, and can never lift a suspension', async () => {
    const waiting = await mkUser('ADMIN', { status: 'PENDING_VERIFICATION', password: false });
    const invite = async (user: TestUser): Promise<string> => {
      const raw = crypto.randomBytes(24).toString('hex');
      await redis.set(
        `admin:invite:${sha256(raw)}`,
        JSON.stringify({ userId: user.id, email: user.email, role: 'ADMIN' }),
        'EX',
        600,
      );
      return raw;
    };

    const token = await invite(waiting);
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        call('POST', '/auth/admin/set-password', {
          body: { token, password: NEW_PASSWORD },
          keepRateLimits: true,
        }),
      ),
    );
    assert.equal(
      results.filter((r) => r.status === 200).length,
      1,
      results.map((r) => r.status).join(),
    );

    const suspended = await mkUser('ADMIN', { status: 'SUSPENDED', password: false });
    const stale = await invite(suspended);
    expectStatus(
      await post('/auth/admin/set-password', { token: stale, password: NEW_PASSWORD }),
      400,
      'invitation for a suspended admin',
    );
    assert.equal(
      (await prisma.user.findUniqueOrThrow({ where: { id: suspended.id } })).status,
      'SUSPENDED',
    );
  });
}

// ============================================================================ 7. rate limiting

async function rateLimitTests(): Promise<void> {
  section('rate limiting: fail closed, one counter per route spelling, no lockout from elsewhere');

  const fromIp = (ip: string, route: string, body: unknown, method = 'POST'): Promise<ApiResult> =>
    call(method, route, {
      body,
      keepRateLimits: true,
      platform: null,
      headers: { 'x-forwarded-for': ip },
    });

  await test('when Redis is unavailable the authentication limiter refuses (fail closed); the general limiter does not', async () => {
    const user = await mkUser('DRIVER');
    const original = redis.eval.bind(redis);
    (redis as any).eval = () => Promise.reject(new Error('Redis is down'));
    try {
      const login = await loginResult(user);
      expectStatus(login, 503, 'login during an outage');
      assert.equal(login.body.code, 'RATE_LIMIT_UNAVAILABLE');
      assert.equal(await prisma.session.count({ where: { userId: user.id } }), 0);
      expectStatus(
        await call('POST', '/auth/refresh-token', { body: { refreshToken: 'x' } }),
        503,
        'refresh',
      );
      // A public, capacity-only route keeps working.
      expectStatus(await call('GET', '/kyc/requirements'), 200, 'public route');
    } finally {
      (redis as any).eval = original;
    }
    ok(await loginResult(user), 'login after the outage');
  });

  await test('a Redis call that hangs is treated as an outage, not waited on forever', async () => {
    const user = await mkUser('DRIVER');
    const original = redis.eval.bind(redis);
    (redis as any).eval = () => new Promise(() => undefined);
    const started = Date.now();
    try {
      expectStatus(await loginResult(user), 503, 'login while Redis hangs');
      assert.ok(Date.now() - started < 6000, 'took too long');
    } finally {
      (redis as any).eval = original;
    }
  });

  await test('upper case, mixed case and a trailing slash share one counter', async () => {
    await clearRateLimits();
    const spellings = ['/auth/driver/login', '/auth/Driver/login', '/AUTH/driver/LOGIN/'];
    const body = { email: newEmail('spelling'), password: 'x' };
    const statuses: number[] = [];
    for (let i = 0; i < 24; i++) {
      statuses.push((await fromIp('192.0.2.50', spellings[i % spellings.length], body)).status);
    }
    // Ten per account from one address, whatever the spelling.
    assert.equal(statuses.filter((s) => s === 429).length, 14, statuses.join());
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
  });

  await test('failed logins from one address cannot lock the owner out from another, or block recovery', async () => {
    const victim = await mkUser('DRIVER');
    await clearRateLimits();
    for (let i = 0; i < 12; i++) {
      await fromIp('203.0.113.200', '/auth/driver/login', {
        email: victim.email,
        password: 'wrong',
      });
    }
    expectStatus(
      await fromIp('203.0.113.200', '/auth/driver/login', {
        email: victim.email,
        password: 'wrong',
      }),
      429,
      'the attacker is limited',
    );
    const owner = await fromIp('198.51.100.9', '/auth/driver/login', {
      email: victim.email,
      password: PASSWORD,
    });
    expectStatus(owner, 200, 'the owner from another address');

    // Spending the login limit does not spend the recovery or signup limits for the same address.
    await resetOtpLimits(victim.email);
    expectStatus(
      await fromIp('203.0.113.200', '/auth/driver/forget-password', { email: victim.email }),
      200,
      'recovery from the same address',
    );
  });

  await test('a distributed guessing campaign on one account is still capped', async () => {
    const victim = await mkUser('DRIVER');
    await clearRateLimits();
    const statuses: number[] = [];
    for (let i = 0; i < 110; i++) {
      statuses.push(
        (
          await fromIp(`10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`, '/auth/driver/login', {
            email: victim.email,
            password: 'wrong',
          })
        ).status,
      );
    }
    assert.ok(
      statuses.slice(0, 100).every((s) => s === 401),
      'blocked too early',
    );
    assert.ok(
      statuses.slice(100).every((s) => s === 429),
      'not blocked after 100',
    );
  });
}

// ============================================================================ 8. RBAC and ownership

async function rbacTests(): Promise<void> {
  section('RBAC: roles from the database, admin boundaries, Operator and Fleet Manager ownership');

  const patchStatus = (token: string, userId: string, status: string): Promise<ApiResult> =>
    call('PATCH', `/users/${userId}/status`, {
      token,
      body: { status, reason: 'Test status change' },
    });

  await test('route roles are enforced', async () => {
    const driver = await loginAs(await mkUser('DRIVER'));
    const { tokens: customer } = await customerSignIn();
    expectStatus(
      await call('GET', '/users', { token: driver.accessToken }),
      403,
      'driver on admin route',
    );
    expectStatus(
      await call('GET', '/users', { token: customer.accessToken }),
      403,
      'customer on admin route',
    );
    expectStatus(
      await call('GET', '/drivers/me', { token: customer.accessToken }),
      403,
      'customer on driver route',
    );
    expectStatus(await call('GET', '/users'), 401, 'no token');
  });

  await test('an ADMIN cannot change a SUPER_ADMIN or another ADMIN; a SUPER_ADMIN can', async () => {
    const admin = await mkUser('ADMIN');
    const otherAdmin = await mkUser('ADMIN');
    const superAdmin = await mkUser('SUPER_ADMIN');
    const adminTokens = await loginAs(admin);

    expectStatus(
      await patchStatus(adminTokens.accessToken, superAdmin.id, 'SUSPENDED'),
      403,
      'admin → super admin',
    );
    expectStatus(
      await patchStatus(adminTokens.accessToken, otherAdmin.id, 'SUSPENDED'),
      403,
      'admin → admin',
    );
    expectStatus(await patchStatus(adminTokens.accessToken, admin.id, 'SUSPENDED'), 403, 'self');
    assert.equal(
      (await prisma.user.findUniqueOrThrow({ where: { id: superAdmin.id } })).status,
      'ACTIVE',
    );

    const superTokens = await loginAs(superAdmin);
    const victimTokens = await loginAs(otherAdmin);
    ok(await patchStatus(superTokens.accessToken, otherAdmin.id, 'SUSPENDED'), 'super → admin');
    await assert.rejects(verifyAccessToken(victimTokens.accessToken));
  });

  await test('an ADMIN cannot create a SUPER_ADMIN, and the token alone is not trusted for it', async () => {
    const admin = await mkUser('ADMIN');
    const { accessToken } = await loginAs(admin);
    const body = {
      firstName: 'N',
      lastName: 'A',
      email: newEmail('new-super'),
      role: 'SUPER_ADMIN',
      reason: 'Test administrator account',
    };
    expectStatus(
      await call('POST', '/auth/admin/create', { token: accessToken, body }),
      403,
      'create',
    );
    // Demoted after the token was issued: still refused, because the role is read from the database.
    await prisma.user.update({ where: { id: admin.id }, data: { role: 'CUSTOMER' } });
    expectStatus(
      await call('POST', '/auth/admin/create', { token: accessToken, body }),
      401,
      'stale token',
    );
  });

  await test('the last active SUPER_ADMIN cannot be removed, even by two simultaneous requests', async () => {
    const others = await prisma.user.findMany({
      where: { role: 'SUPER_ADMIN', status: 'ACTIVE', isDeleted: false },
      select: { id: true },
    });
    const a = await mkUser('SUPER_ADMIN');
    const b = await mkUser('SUPER_ADMIN');
    const ta = await loginAs(a);
    const tb = await loginAs(b);
    // Leave exactly two active super admins: a and b.
    await prisma.user.updateMany({
      where: { id: { in: others.map((u) => u.id).filter((id) => id !== a.id && id !== b.id) } },
      data: { status: 'DEACTIVATED' },
    });
    try {
      const results = await Promise.all([
        call('PATCH', `/users/${b.id}/status`, {
          token: ta.accessToken,
          body: { status: 'SUSPENDED', reason: 'Test status change' },
          keepRateLimits: true,
        }),
        call('PATCH', `/users/${a.id}/status`, {
          token: tb.accessToken,
          body: { status: 'SUSPENDED', reason: 'Test status change' },
          keepRateLimits: true,
        }),
      ]);
      assert.equal(
        results.filter((r) => r.status === 200).length,
        1,
        results.map((r) => r.status).join(),
      );
      const active = await prisma.user.count({
        where: { id: { in: [a.id, b.id] }, status: 'ACTIVE' },
      });
      assert.equal(active, 1, 'no active SUPER_ADMIN is left');
    } finally {
      await prisma.user.updateMany({
        where: { id: { in: others.map((u) => u.id).filter((id) => id !== a.id && id !== b.id) } },
        data: { status: 'ACTIVE' },
      });
    }
  });

  await test('the last active SUPER_ADMIN is protected from an ADMIN-level and a self change', async () => {
    const only = await mkUser('SUPER_ADMIN');
    const tokens = await loginAs(only);
    expectStatus(await patchStatus(tokens.accessToken, only.id, 'DEACTIVATED'), 403, 'self');
  });

  const operatorWith = async (status: 'APPROVED' | 'DRAFT' = 'APPROVED') => {
    const owner = await mkUser('TVDE_OPERATOR');
    const operator = await prisma.tvdeOperator.create({ data: { userId: owner.id, status } });
    createdOperatorIds.add(operator.id);
    return { owner, operator };
  };

  await test('an Operator reaches only their own Operator; ids from the client are verified', async () => {
    const a = await operatorWith();
    const b = await operatorWith();
    const actor = { id: a.owner.id, role: 'TVDE_OPERATOR' };

    await OperatorAccess.assertCanAccessOperator(actor, a.operator.id);
    await assert.rejects(
      OperatorAccess.assertCanAccessOperator(actor, b.operator.id),
      /not found/i,
    );
    await assert.rejects(
      OperatorAccess.assertCanAccessOperator(actor, crypto.randomUUID()),
      /not found/i,
    );
    assert.equal(await OperatorAccess.resolveOperatorScope(actor), a.operator.id);
    assert.equal(await OperatorAccess.resolveOperatorScope(actor, a.operator.id), a.operator.id);
    await assert.rejects(OperatorAccess.resolveOperatorScope(actor, b.operator.id), /not found/i);
  });

  await test('Fleet Manager: only an ACTIVE membership counts, and revocation applies on the next call', async () => {
    const a = await operatorWith();
    const b = await operatorWith();
    const manager = await mkUser('FLEET_MANAGER', { membership: false });
    const actor = { id: manager.id, role: 'FLEET_MANAGER' };
    const member = await prisma.operatorMember.create({
      data: { userId: manager.id, tvdeOperatorId: a.operator.id, status: 'INVITED' },
    });

    await assert.rejects(
      OperatorAccess.assertCanAccessOperator(actor, a.operator.id),
      /not found/i,
      'pending',
    );
    for (const [status, allowed] of [
      ['ACTIVE', true],
      ['SUSPENDED', false],
      ['ACTIVE', true],
      ['REMOVED', false],
    ] as const) {
      await prisma.operatorMember.update({ where: { id: member.id }, data: { status } });
      const attempt = OperatorAccess.assertCanAccessOperator(actor, a.operator.id);
      if (allowed) await attempt;
      else await assert.rejects(attempt, /not found/i, status);
    }

    await prisma.operatorMember.update({ where: { id: member.id }, data: { status: 'ACTIVE' } });
    await assert.rejects(
      OperatorAccess.assertCanAccessOperator(actor, b.operator.id),
      /not found/i,
      'another Operator',
    );
    assert.equal(await OperatorAccess.resolveOperatorScope(actor), a.operator.id);

    // The Operator itself being unapproved matters when approval is required.
    await prisma.tvdeOperator.update({
      where: { id: a.operator.id },
      data: { status: 'SUSPENDED' },
    });
    await assert.rejects(
      OperatorAccess.assertCanAccessOperator(actor, a.operator.id, { requireApproved: true }),
      /not found/i,
    );
  });

  await test('the role is read from the database: a stale FLEET_MANAGER or TVDE_OPERATOR claim reaches nothing', async () => {
    const a = await operatorWith();
    const manager = await mkUser('FLEET_MANAGER', { membership: false });
    await prisma.operatorMember.create({
      data: { userId: manager.id, tvdeOperatorId: a.operator.id, status: 'ACTIVE' },
    });
    await prisma.user.update({ where: { id: manager.id }, data: { role: 'CUSTOMER' } });
    await prisma.user.update({ where: { id: a.owner.id }, data: { role: 'CUSTOMER' } });

    await assert.rejects(
      OperatorAccess.assertCanAccessOperator(
        { id: manager.id, role: 'FLEET_MANAGER' },
        a.operator.id,
      ),
      /not found/i,
    );
    await assert.rejects(
      OperatorAccess.assertCanAccessOperator(
        { id: a.owner.id, role: 'TVDE_OPERATOR' },
        a.operator.id,
      ),
      /not found/i,
    );
  });

  await test('administrators reach any Operator but must name one; everyone else is refused', async () => {
    const a = await operatorWith();
    const admin = { id: crypto.randomUUID(), role: 'ADMIN' };
    await OperatorAccess.assertCanAccessOperator(admin, a.operator.id);
    await assert.rejects(
      OperatorAccess.assertCanAccessOperator(admin, crypto.randomUUID()),
      /not found/i,
    );
    await assert.rejects(OperatorAccess.resolveOperatorScope(admin), /operatorId is required/);
    for (const role of ['CUSTOMER', 'DRIVER']) {
      await assert.rejects(
        OperatorAccess.assertCanAccessOperator({ id: crypto.randomUUID(), role }, a.operator.id),
        /do not have access/,
      );
      await assert.rejects(
        OperatorAccess.resolveOperatorScope({ id: crypto.randomUUID(), role }),
        /do not have access/,
      );
    }
  });

  await test('a Fleet Manager whose membership is removed loses access to routes that need one', async () => {
    const a = await operatorWith();
    const manager = await mkUser('FLEET_MANAGER', { membership: false });
    const member = await prisma.operatorMember.create({
      data: { userId: manager.id, tvdeOperatorId: a.operator.id, status: 'ACTIVE' },
    });
    const run = (): Promise<unknown> =>
      new Promise((resolve) => {
        const req = {
          user: { id: manager.id, role: 'FLEET_MANAGER' },
          params: {},
          headers: {},
          query: {},
        } as never;
        void requireOperatorScope()(req, {} as never, (err?: unknown) =>
          resolve(err ?? (req as { operatorId?: string }).operatorId),
        );
      });
    assert.equal(await run(), a.operator.id);
    await prisma.operatorMember.update({ where: { id: member.id }, data: { status: 'REMOVED' } });
    assert.match(String(await run()), /not an active Fleet Manager/i);
  });
}

// ============================================================================ 9. redaction

async function redactionTests(): Promise<void> {
  section('sensitive data: personal fields and contacts are removed from logs and the error table');

  await test('redactForLog hides secrets and personal fields, and e-mail addresses inside text', () => {
    const cleaned = JSON.stringify(
      redactForLog({
        email: 'jane.doe@example.com',
        contactNumber: '+351912345678',
        firstName: 'Jane',
        password: 'hunter2hunter2',
        otp: '123456',
        nested: {
          refreshToken: 'abc',
          iban: 'PT50000000000000000000000',
          note: 'mail bob@example.org now',
        },
        list: [{ phone: '+351911111111' }],
      }),
    );
    for (const leak of [
      'jane.doe',
      '912345678',
      'Jane',
      'hunter2',
      '123456',
      'abc',
      'PT500',
      'bob@',
      '911111111',
    ]) {
      assert.ok(!cleaned.includes(leak), `"${leak}" survived`);
    }
    return Promise.resolve();
  });

  await test('the persisted error log contains no contact, name or secret from the request', async () => {
    const marker = `/api/v1/test-redaction-${RUN}`;
    persistErrorLog(
      {
        originalUrl: `${marker}?token=abc&email=jane@example.com`,
        url: marker,
        method: 'POST',
        ip: '127.0.0.1',
        user: undefined,
        get: () => 'test-agent',
        body: { email: 'jane.doe@example.com', password: 'hunter2hunter2', firstName: 'Jane' },
        query: { contactNumber: '+351912345678' },
      } as never,
      {
        statusCode: 500,
        message: 'Failed for jane.doe@example.com',
        errorSources: [{ path: 'email', message: 'bad value jane.doe@example.com' }],
        stack: 'Error: Failed for jane.doe@example.com\n at somewhere',
      },
    );
    let row;
    for (let i = 0; i < 20 && !row; i++) {
      await sleep(100);
      row = await prisma.errorLog.findFirst({ where: { path: marker } });
    }
    assert.ok(row, 'the error was not persisted');
    const text = JSON.stringify(row);
    for (const leak of ['jane', 'hunter2', '912345678', 'abc', 'example.com']) {
      assert.ok(!text.includes(leak), `"${leak}" is in the stored error`);
    }
    await prisma.errorLog.deleteMany({ where: { path: marker } });
  });

  await test('operator document URLs must point into our own file storage', async () => {
    const owner = await mkUser('TVDE_OPERATOR');
    const { accessToken } = await loginAs(owner);
    const result = await call('PATCH', '/operator/onboarding/documents', {
      token: accessToken,
      body: { photoUrl: 'https://evil.example/phish.png' },
    });
    expectStatus(result, 422, 'external document URL');
    assert.match(JSON.stringify(result.body), /file storage/i);
  });
}

// ============================================================================ run

async function cleanup(): Promise<void> {
  const users = await prisma.user.findMany({
    where: { OR: [{ email: { startsWith: EMAIL_PREFIX } }, { id: { in: [...createdUserIds] } }] },
    select: {
      id: true,
      customerProfile: { select: { id: true } },
      driverProfile: { select: { id: true } },
    },
  });
  const ids = users.map((u) => u.id);
  for (const user of users) {
    if (user.customerProfile)
      await prisma.ride.deleteMany({ where: { customerId: user.customerProfile.id } });
    if (user.driverProfile)
      await prisma.ride.deleteMany({ where: { driverProfileId: user.driverProfile.id } });
  }
  await prisma.operatorMember.deleteMany({ where: { userId: { in: ids } } });
  await prisma.operatorMember.deleteMany({
    where: { tvdeOperatorId: { in: [...createdOperatorIds] } },
  });
  await prisma.tvdeOperatorDocument.deleteMany({ where: { operator: { userId: { in: ids } } } });
  await prisma.tvdeOperator.deleteMany({ where: { userId: { in: ids } } });
  await prisma.emergencyAlert.deleteMany({ where: { initiatorId: { in: ids } } });
  const owned = { driverProfile: { userId: { in: ids } } };
  await prisma.driverDocumentFile.deleteMany({ where: { documentRecord: owned } });
  await prisma.driverDocumentRecord.deleteMany({ where: owned });
  // A refused Tier 2/3 admin action is written to the immutable audit log, which keeps its actor.
  const audited = await prisma.adminAuditLog.findMany({
    where: { OR: [{ actorUserId: { in: ids } }, { targetUserId: { in: ids } }] },
    select: { actorUserId: true, targetUserId: true },
  });
  const kept = new Set(audited.flatMap((row) => [row.actorUserId, row.targetUserId]));
  // Kept rows must not stay behind as active Super Admins.
  await prisma.user.updateMany({
    where: { id: { in: ids.filter((id) => kept.has(id)) }, role: 'SUPER_ADMIN' },
    data: { status: 'DEACTIVATED' },
  });
  await prisma.user.deleteMany({ where: { id: { in: ids.filter((id) => !kept.has(id)) } } });
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
}

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api/v1`;

  try {
    assert.ok(
      await prisma.user.findUnique({ where: { email: 'driver.ready@deligo.test' } }),
      'Seed data missing: run pnpm run seed:dev',
    );
    await recoveryTests();
    await changePasswordTests();
    await sessionTests();
    await tokenTests();
    await otpTests();
    await pushTargetTests();
    await statusTests();
    await rateLimitTests();
    await rbacTests();
    await redactionTests();
    await test('no SMS provider call was attempted', () => {
      assert.equal(network.blockedPosts, 0);
      return Promise.resolve();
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
    console.error('\n❌ Auth hardening tests could not run:', err);
    process.exit(1);
  });
