/**
 * The shared authentication endpoints: POST /auth/login, /auth/verify-otp, /auth/forgot-password,
 * /auth/reset-password and /auth/refresh, for all six roles.
 *
 * What it proves: the role is always the one in the database (never the request), the portal
 * header can only narrow who a route serves, OTP purposes stay isolated, cookies stay per portal,
 * and the per-role routes (kept for compatibility) still behave the same.
 *
 * Needs a LOCAL database and Redis, NODE_ENV=development and `pnpm run seed:dev`.
 * Run with `pnpm run test:auth-shared`. No email, SMS or identity provider is contacted, and the
 * users it creates are removed afterwards. It clears rate-limit counters in that Redis.
 */
import { network } from './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcrypt';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { withAdminMfa } from './helpers/admin-mfa';
import type { UserRole } from '@prisma/client';

const RUN = crypto.randomBytes(4).toString('hex');
const EMAIL_PREFIX = `shared.${RUN}.`;
const GOOD_OTP = '123456';
const PASSWORD = 'Str0ng!Passw0rd';
const NEW_PASSWORD = 'An0ther!Passw0rd';
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);

const sha256 = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');
const createdUserIds = new Set<string>();
let counter = 0;
const newEmail = (tag: string): string => `${EMAIL_PREFIX}${tag}.${++counter}@deligo.test`;

// ---------------------------------------------------------------------------- HTTP helpers

interface ApiResult {
  status: number;
  body: { code?: string; message?: string; data?: any };
  setCookies: string[];
}

let baseUrl = '';

const clearRateLimits = async (): Promise<void> => {
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
};

const call = async (
  route: string,
  body: unknown,
  options: { portal?: string; headers?: Record<string, string>; keepRateLimits?: boolean } = {},
): Promise<ApiResult> => {
  if (!options.keepRateLimits) await clearRateLimits();
  const response = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-client-platform': 'mobile',
      ...(options.portal ? { 'x-auth-portal': options.portal } : {}),
      ...options.headers,
    },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    body: (await response.json()) as ApiResult['body'],
    setCookies: response.headers.getSetCookie(),
  };
};

/** A password sign-in, completing the second factor when an administrator is asked for it. */
const signIn = (
  route: string,
  body: { email: string; password: string },
  options: Parameters<typeof call>[2] = {},
): Promise<ApiResult> =>
  withAdminMfa(
    body.email,
    () => call(route, body, options),
    (result) => result.body.data,
    (mfa) => call('/auth/login/mfa', mfa, options),
  );

const ok = (result: ApiResult, label: string): any => {
  assert.ok(result.status < 300, `${label}: HTTP ${result.status} ${result.body.message}`);
  return result.body.data;
};

const expectStatus = (result: ApiResult, status: number, label: string): void => {
  assert.equal(result.status, status, `${label}: HTTP ${result.status} ${result.body.message}`);
};

const cookieNames = (result: ApiResult): string[] =>
  result.setCookies
    .filter((c) => !/=;|Expires=Thu, 01 Jan 1970/.test(c))
    .map((c) => c.split('=')[0]);

// ---------------------------------------------------------------------------- fixtures

interface TestUser {
  id: string;
  email: string;
  role: UserRole;
}

const PORTAL_OF: Record<string, string> = {
  CUSTOMER: 'customer',
  DRIVER: 'driver',
  TVDE_OPERATOR: 'operator',
  FLEET_MANAGER: 'operator',
  ADMIN: 'admin',
  SUPER_ADMIN: 'admin',
};

const PASSWORD_ROLES: UserRole[] = [
  'DRIVER',
  'TVDE_OPERATOR',
  'FLEET_MANAGER',
  'ADMIN',
  'SUPER_ADMIN',
];

const mkUser = async (role: UserRole): Promise<TestUser> => {
  const email = newEmail(role.toLowerCase().replace(/_/g, '-'));
  const user = await prisma.user.create({
    data: {
      email,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `S${RUN}${++counter}`.toUpperCase(),
      account: {
        create: {
          provider: 'CREDENTIALS',
          providerAccountId: crypto.randomUUID(),
          email,
          passwordHash: PASSWORD_HASH,
        },
      },
    },
  });
  createdUserIds.add(user.id);
  if (role === 'FLEET_MANAGER') {
    // A Fleet Manager signs in only with an ACTIVE membership of an Operator.
    const owner = await prisma.user.create({
      data: {
        email: newEmail('fm-owner'),
        role: 'TVDE_OPERATOR',
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `S${RUN}${++counter}`.toUpperCase(),
      },
    });
    createdUserIds.add(owner.id);
    const operator = await prisma.tvdeOperator.create({
      data: { userId: owner.id, status: 'APPROVED' },
    });
    await prisma.operatorMember.create({
      data: { userId: user.id, tvdeOperatorId: operator.id, status: 'ACTIVE' },
    });
  }
  return { id: user.id, email, role };
};

const resetOtpLimits = (contact: string): Promise<number> =>
  redis.del(`otp:cooldown:${contact}`, `otp:hourly:${contact}`);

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

const useKnownSignInCode = async (authSessionId: string): Promise<void> => {
  const key = `auth:session:${authSessionId}`;
  const session = JSON.parse((await redis.get(key))!) as { otp: { codeHash: string } };
  session.otp.codeHash = sha256(GOOD_OTP);
  await redis.set(key, JSON.stringify(session), 'KEEPTTL');
};

const liveSessions = (userId: string): Promise<number> =>
  prisma.session.count({ where: { userId, isRevoked: false } });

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

// ============================================================================ 1. login

async function loginTests(): Promise<void> {
  section('POST /auth/login: every password role, role from the database, portal narrows only');

  for (const role of PASSWORD_ROLES) {
    await test(`${role}: signs in through the shared login on its own portal`, async () => {
      const user = await mkUser(role);
      const result = await signIn(
        '/auth/login',
        { email: user.email, password: PASSWORD },
        { portal: PORTAL_OF[role] },
      );
      const data = ok(result, 'login');
      assert.equal(data.user.role, role, 'the role is the database role');
      assert.ok(data.tokens.accessToken && data.tokens.refreshToken);
      assert.deepEqual(cookieNames(result), [`rt_${PORTAL_OF[role]}`], 'one cookie, own portal');
    });
  }

  await test('a browser client gets the portal cookie and no refresh token in the body', async () => {
    const user = await mkUser('ADMIN');
    const result = await signIn(
      '/auth/login',
      { email: user.email, password: PASSWORD },
      { portal: 'admin', headers: { 'x-client-platform': 'web' } },
    );
    const data = ok(result, 'login');
    assert.equal(data.tokens.refreshToken, undefined);
    assert.deepEqual(cookieNames(result), ['rt_admin']);
  });

  await test('every role is refused on a portal that is not its own (403, no session)', async () => {
    for (const role of PASSWORD_ROLES) {
      const user = await mkUser(role);
      for (const portal of ['driver', 'operator', 'admin']) {
        if (portal === PORTAL_OF[role]) continue;
        const result = await call(
          '/auth/login',
          { email: user.email, password: PASSWORD },
          { portal },
        );
        expectStatus(result, 403, `${role} on ${portal}`);
        assert.equal(result.setCookies.length, 0, 'no cookie');
      }
      assert.equal(await liveSessions(user.id), 0, `${role}: no session was created`);
    }
  });

  await test('the portal header is required, and an unknown portal is refused', async () => {
    const user = await mkUser('DRIVER');
    const body = { email: user.email, password: PASSWORD };
    const missing = await call('/auth/login', body);
    expectStatus(missing, 400, 'no header');
    assert.equal(missing.body.code, 'AUTH_PORTAL_REQUIRED');
    expectStatus(await call('/auth/login', body, { portal: 'root' }), 400, 'unknown portal');
  });

  await test('the customer portal is refused: customers have no password', async () => {
    const user = await mkUser('DRIVER');
    const result = await call(
      '/auth/login',
      { email: user.email, password: PASSWORD },
      { portal: 'customer' },
    );
    expectStatus(result, 400, 'customer portal');
    assert.equal(result.body.code, 'AUTH_PORTAL_NO_PASSWORD');
  });

  await test('a client-supplied role changes nothing: the database role decides', async () => {
    const driver = await mkUser('DRIVER');
    const forged = await call(
      '/auth/login',
      { email: driver.email, password: PASSWORD, role: 'ADMIN', portal: 'admin' },
      { portal: 'admin' },
    );
    expectStatus(forged, 403, 'a driver cannot claim admin');
    const real = await call(
      '/auth/login',
      { email: driver.email, password: PASSWORD, role: 'ADMIN' },
      { portal: 'driver' },
    );
    assert.equal(ok(real, 'login').user.role, 'DRIVER');
  });

  await test('wrong password and unknown account answer identically (no enumeration)', async () => {
    const user = await mkUser('DRIVER');
    const wrong = await call(
      '/auth/login',
      { email: user.email, password: 'Wr0ng!Passw0rd' },
      { portal: 'driver' },
    );
    const unknown = await call(
      '/auth/login',
      { email: newEmail('nobody'), password: PASSWORD },
      { portal: 'driver' },
    );
    expectStatus(wrong, 401, 'wrong');
    expectStatus(unknown, 401, 'unknown');
    assert.equal(wrong.body.message, unknown.body.message);
  });

  await test('suspended accounts cannot sign in through the shared route', async () => {
    const user = await mkUser('ADMIN');
    await prisma.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });
    expectStatus(
      await call('/auth/login', { email: user.email, password: PASSWORD }, { portal: 'admin' }),
      403,
      'suspended',
    );
  });

  await test('the per-role login routes still work and behave the same', async () => {
    const cases: Array<[UserRole, string]> = [
      ['DRIVER', '/auth/driver/login'],
      ['TVDE_OPERATOR', '/auth/operator/login'],
      ['FLEET_MANAGER', '/auth/fleet-manager/login'],
      ['ADMIN', '/auth/admin/login'],
      ['SUPER_ADMIN', '/auth/admin/login'],
    ];
    for (const [role, route] of cases) {
      const user = await mkUser(role);
      const data = ok(await signIn(route, { email: user.email, password: PASSWORD }), route);
      assert.equal(data.user.role, role);
    }
  });

  await test('the shared and per-role login routes spend one guessing budget per account', async () => {
    const user = await mkUser('DRIVER');
    await clearRateLimits();
    const body = { email: user.email, password: 'Wr0ng!Passw0rd' };
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const route = i % 2 === 0 ? '/auth/login' : '/auth/driver/login';
      statuses.push((await call(route, body, { portal: 'driver', keepRateLimits: true })).status);
    }
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401), 'ten wrong guesses are answered');
    assert.deepEqual(statuses.slice(10), [429, 429], 'the next ones, on either route, are limited');
  });
}

// ============================================================================ 2. verify-otp

async function verifyOtpTests(): Promise<void> {
  section('POST /auth/verify-otp: flow read from the OTP session, purposes isolated');

  const startSignup = async (kind: 'driver' | 'operator') => {
    const email = newEmail(`signup-${kind}`);
    await resetOtpLimits(email);
    const data = ok(await call(`/auth/${kind}/signup`, { email, password: PASSWORD }), 'signup');
    await useKnownSignInCode(data.authSessionId as string);
    return { authSessionId: data.authSessionId as string, email };
  };

  await test('CUSTOMER: sign-in code verified through the shared route', async () => {
    const email = newEmail('customer');
    await resetOtpLimits(email);
    const { authSessionId } = ok(await call('/auth/customer/request-otp', { email }), 'request');
    const result = await call('/auth/verify-otp', { authSessionId, email, otp: GOOD_OTP });
    const data = ok(result, 'verify');
    createdUserIds.add(data.user.id);
    assert.equal(result.status, 201, 'a new customer is created');
    assert.equal(data.user.role, 'CUSTOMER');
    assert.equal(data.isNewUser, true);
    assert.deepEqual(cookieNames(result), ['rt_customer']);

    // The same customer signing in again: 200, not new.
    await resetOtpLimits(email);
    const again = ok(await call('/auth/customer/request-otp', { email }), 'request again');
    const second = await call('/auth/verify-otp', {
      authSessionId: again.authSessionId,
      email,
      otp: GOOD_OTP,
    });
    expectStatus(second, 200, 'returning customer');
    assert.equal(ok(second, 'verify').isNewUser, false);
  });

  for (const kind of ['driver', 'operator'] as const) {
    await test(`${kind.toUpperCase()}: signup code verified through the shared route`, async () => {
      const { authSessionId, email } = await startSignup(kind);
      const result = await call('/auth/verify-otp', { authSessionId, email, otp: GOOD_OTP });
      const data = ok(result, 'verify');
      createdUserIds.add(data.user.id);
      assert.equal(result.status, 201);
      assert.equal(data.user.role, kind === 'driver' ? 'DRIVER' : 'TVDE_OPERATOR');
      assert.deepEqual(cookieNames(result), [`rt_${kind}`]);
    });
  }

  await test('the role cannot be chosen by the caller: a driver code never makes an operator', async () => {
    const { authSessionId, email } = await startSignup('driver');
    const result = await call('/auth/verify-otp', {
      authSessionId,
      email,
      otp: GOOD_OTP,
      role: 'SUPER_ADMIN',
    });
    const data = ok(result, 'verify');
    createdUserIds.add(data.user.id);
    assert.equal(data.user.role, 'DRIVER');
  });

  await test('a portal hint that disagrees with the session is refused and the code is kept', async () => {
    const { authSessionId, email } = await startSignup('driver');
    const wrong = await call(
      '/auth/verify-otp',
      { authSessionId, email, otp: GOOD_OTP },
      { portal: 'admin' },
    );
    expectStatus(wrong, 403, 'wrong portal');
    assert.ok(await redis.get(`auth:session:${authSessionId}`), 'the session was not consumed');
    const right = await call(
      '/auth/verify-otp',
      { authSessionId, email, otp: GOOD_OTP },
      { portal: 'driver' },
    );
    createdUserIds.add(ok(right, 'verify').user.id);
  });

  await test('a wrong code is counted and the session is single use', async () => {
    const { authSessionId, email } = await startSignup('driver');
    expectStatus(
      await call('/auth/verify-otp', { authSessionId, email, otp: '000000' }),
      400,
      'wrong code',
    );
    const ok1 = await call('/auth/verify-otp', { authSessionId, email, otp: GOOD_OTP });
    createdUserIds.add(ok(ok1, 'verify').user.id);
    const replay = await call('/auth/verify-otp', { authSessionId, email, otp: GOOD_OTP });
    assert.ok([400, 404].includes(replay.status), `replay: HTTP ${replay.status}`);
  });

  await test('the contact must match the session', async () => {
    const { authSessionId } = await startSignup('driver');
    expectStatus(
      await call('/auth/verify-otp', { authSessionId, email: newEmail('other'), otp: GOOD_OTP }),
      400,
      'other email',
    );
  });

  await test('a driver/operator session needs an email', async () => {
    const { authSessionId } = await startSignup('operator');
    expectStatus(
      await call('/auth/verify-otp', {
        authSessionId,
        contactNumber: '+351912345678',
        otp: GOOD_OTP,
      }),
      400,
      'phone for an email flow',
    );
  });

  await test('PASSWORD_RESET codes cannot be used as a login or signup code', async () => {
    const user = await mkUser('DRIVER');
    await resetOtpLimits(user.email);
    const started = ok(
      await call('/auth/forgot-password', { email: user.email }, { portal: 'driver' }),
      'forgot',
    ).result;
    await useKnownResetCode(started.resetSessionId);
    const result = await call('/auth/verify-otp', {
      authSessionId: started.resetSessionId,
      email: user.email,
      otp: GOOD_OTP,
    });
    assert.ok([400, 404].includes(result.status), `HTTP ${result.status}`);
    assert.equal(result.body.data?.tokens, undefined, 'no tokens');
    // The reset session is untouched and still works for what it was issued for.
    assert.ok(await redis.get(`pwd_reset:session:${started.resetSessionId}`));
  });

  await test('a sign-in code cannot be used to reset a password', async () => {
    const { authSessionId } = await startSignup('driver');
    const result = await call(
      '/auth/reset-password',
      { resetSessionId: authSessionId, otp: GOOD_OTP, password: NEW_PASSWORD },
      { portal: 'driver' },
    );
    expectStatus(result, 400, 'cross-purpose');
  });

  await test('an unknown session id answers like an expired one', async () => {
    const result = await call('/auth/verify-otp', {
      authSessionId: crypto.randomUUID(),
      email: newEmail('ghost'),
      otp: GOOD_OTP,
    });
    assert.ok([400, 404].includes(result.status), `HTTP ${result.status}`);
  });

  await test('the per-role verify routes still work, and honour sessions of the same flow only', async () => {
    const { authSessionId, email } = await startSignup('driver');
    // An operator route cannot finish a driver session...
    const cross = await call('/auth/operator/verify-otp', { authSessionId, email, otp: GOOD_OTP });
    expectStatus(cross, 400, 'cross-flow');
    assert.equal(cross.body.code, 'OTP_FLOW_MISMATCH');
    // ...the driver route can.
    const own = await call('/auth/driver/verify-otp', { authSessionId, email, otp: GOOD_OTP });
    createdUserIds.add(ok(own, 'verify').user.id);
  });
}

// ============================================================================ 3. recovery

async function recoveryTests(): Promise<void> {
  section('POST /auth/forgot-password and /auth/reset-password: every password role');

  for (const role of PASSWORD_ROLES) {
    await test(`${role}: forgot → reset through the shared routes, sessions revoked`, async () => {
      const user = await mkUser(role);
      const portal = PORTAL_OF[role];
      const login = ok(
        await signIn('/auth/login', { email: user.email, password: PASSWORD }, { portal }),
        'login',
      );
      assert.ok(login.tokens.accessToken);
      assert.equal(await liveSessions(user.id), 1);

      await resetOtpLimits(user.email);
      const started = await call('/auth/forgot-password', { email: user.email }, { portal });
      const info = ok(started, 'forgot').result;
      assert.equal(info.channel, 'EMAIL');
      assert.ok(await useKnownResetCode(info.resetSessionId), 'a real reset session exists');

      const done = await call(
        '/auth/reset-password',
        { resetSessionId: info.resetSessionId, otp: GOOD_OTP, password: NEW_PASSWORD },
        { portal },
      );
      ok(done, 'reset');
      assert.equal(await liveSessions(user.id), 0, 'every session was revoked');
      expectStatus(
        await call('/auth/login', { email: user.email, password: PASSWORD }, { portal }),
        401,
        'old password',
      );
      ok(
        await signIn('/auth/login', { email: user.email, password: NEW_PASSWORD }, { portal }),
        'new password',
      );
    });
  }

  await test('every answer has the same shape: existing, unknown, wrong portal, customer', async () => {
    const driver = await mkUser('DRIVER');
    const admin = await mkUser('ADMIN');
    const customer = await prisma.user.create({
      data: {
        email: newEmail('customer-pw'),
        role: 'CUSTOMER',
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `C${RUN}${++counter}`.toUpperCase(),
      },
    });
    createdUserIds.add(customer.id);

    const asks: Array<[string, string, string]> = [
      ['existing', driver.email, 'driver'],
      ['unknown', newEmail('nobody'), 'driver'],
      ['admin on the driver portal', admin.email, 'driver'],
      ['customer', customer.email ?? '', 'driver'],
    ];
    const shapes: string[] = [];
    const sessions: Record<string, boolean> = {};
    for (const [label, email, portal] of asks) {
      await resetOtpLimits(email);
      const result = await call('/auth/forgot-password', { email }, { portal });
      expectStatus(result, 200, label);
      const info = result.body.data.result;
      shapes.push(Object.keys(info).sort().join(','));
      assert.equal(info.message, result.body.data.result.message);
      sessions[label] = Boolean(await redis.get(`pwd_reset:session:${info.resetSessionId}`));
    }
    assert.equal(new Set(shapes).size, 1, 'same fields every time');
    assert.deepEqual(sessions, {
      existing: true,
      unknown: false,
      'admin on the driver portal': false,
      customer: false,
    });
  });

  await test('forgot and reset need a portal', async () => {
    const user = await mkUser('DRIVER');
    expectStatus(await call('/auth/forgot-password', { email: user.email }), 400, 'forgot');
    expectStatus(
      await call('/auth/reset-password', {
        resetSessionId: crypto.randomUUID(),
        otp: GOOD_OTP,
        password: NEW_PASSWORD,
      }),
      400,
      'reset',
    );
  });

  await test('a reset session cannot be finished from another portal', async () => {
    const admin = await mkUser('ADMIN');
    await resetOtpLimits(admin.email);
    const info = ok(
      await call('/auth/forgot-password', { email: admin.email }, { portal: 'admin' }),
      'forgot',
    ).result;
    await useKnownResetCode(info.resetSessionId);
    for (const portal of ['driver', 'operator']) {
      const result = await call(
        '/auth/reset-password',
        { resetSessionId: info.resetSessionId, otp: GOOD_OTP, password: NEW_PASSWORD },
        { portal },
      );
      expectStatus(result, 400, `finished from ${portal}`);
    }
    // The admin portal still can: the foreign attempts did not consume the session.
    const own = await call(
      '/auth/reset-password',
      { resetSessionId: info.resetSessionId, otp: GOOD_OTP, password: NEW_PASSWORD },
      { portal: 'admin' },
    );
    ok(own, 'reset');
  });

  await test('the operator portal serves both Operators and Fleet Managers', async () => {
    for (const role of ['TVDE_OPERATOR', 'FLEET_MANAGER'] as const) {
      const user = await mkUser(role);
      await resetOtpLimits(user.email);
      const info = ok(
        await call('/auth/forgot-password', { email: user.email }, { portal: 'operator' }),
        'forgot',
      ).result;
      assert.ok(await useKnownResetCode(info.resetSessionId), `${role} got a real session`);
    }
  });

  await test('per-role and shared recovery routes interoperate within one scope', async () => {
    const driver = await mkUser('DRIVER');
    await resetOtpLimits(driver.email);
    const viaLegacy = ok(
      await call('/auth/driver/forget-password', { email: driver.email }),
      'forgot',
    ).result;
    await useKnownResetCode(viaLegacy.resetSessionId);
    ok(
      await call(
        '/auth/reset-password',
        { resetSessionId: viaLegacy.resetSessionId, otp: GOOD_OTP, password: NEW_PASSWORD },
        { portal: 'driver' },
      ),
      'shared reset of a legacy session',
    );

    const admin = await mkUser('SUPER_ADMIN');
    await resetOtpLimits(admin.email);
    const viaShared = ok(
      await call('/auth/forgot-password', { email: admin.email }, { portal: 'admin' }),
      'forgot',
    ).result;
    await useKnownResetCode(viaShared.resetSessionId);
    ok(
      await call('/auth/admin/reset-password', {
        resetSessionId: viaShared.resetSessionId,
        otp: GOOD_OTP,
        password: NEW_PASSWORD,
      }),
      'legacy reset of a shared session',
    );
  });

  await test('a wrong code is counted and a finished reset cannot be replayed', async () => {
    const user = await mkUser('DRIVER');
    await resetOtpLimits(user.email);
    const info = ok(
      await call('/auth/forgot-password', { email: user.email }, { portal: 'driver' }),
      'forgot',
    ).result;
    await useKnownResetCode(info.resetSessionId);
    const body = { resetSessionId: info.resetSessionId, password: NEW_PASSWORD };
    expectStatus(
      await call('/auth/reset-password', { ...body, otp: '000000' }, { portal: 'driver' }),
      400,
      'wrong code',
    );
    ok(
      await call('/auth/reset-password', { ...body, otp: GOOD_OTP }, { portal: 'driver' }),
      'reset',
    );
    expectStatus(
      await call('/auth/reset-password', { ...body, otp: GOOD_OTP }, { portal: 'driver' }),
      400,
      'replay',
    );
  });

  await test('a role change between request and reset voids the session', async () => {
    const user = await mkUser('DRIVER');
    await resetOtpLimits(user.email);
    const info = ok(
      await call('/auth/forgot-password', { email: user.email }, { portal: 'driver' }),
      'forgot',
    ).result;
    await useKnownResetCode(info.resetSessionId);
    // Not ADMIN: the database forbids combining ADMIN with a live DRIVER role binding.
    await prisma.user.update({ where: { id: user.id }, data: { role: 'CUSTOMER' } });
    expectStatus(
      await call(
        '/auth/reset-password',
        { resetSessionId: info.resetSessionId, otp: GOOD_OTP, password: NEW_PASSWORD },
        { portal: 'driver' },
      ),
      400,
      'role changed',
    );
  });
}

// ============================================================================ 4. refresh, logout

async function sessionTests(): Promise<void> {
  section('POST /auth/refresh and /auth/logout: portal cookies and X-Auth-Portal');

  const cookieOf = (result: ApiResult, name: string): string => {
    const raw = result.setCookies.find((c) => c.startsWith(`${name}=`));
    assert.ok(raw, `${name} cookie was set`);
    return raw.split(';')[0];
  };

  await test('/auth/refresh and /auth/refresh-token behave the same, by body token', async () => {
    for (const route of ['/auth/refresh', '/auth/refresh-token']) {
      const user = await mkUser('DRIVER');
      const login = ok(
        await call('/auth/login', { email: user.email, password: PASSWORD }, { portal: 'driver' }),
        'login',
      );
      const result = await call(route, { refreshToken: login.tokens.refreshToken });
      const data = ok(result, route);
      assert.ok(data.tokens.accessToken);
      assert.notEqual(data.tokens.refreshToken, login.tokens.refreshToken, 'rotated');
      assert.deepEqual(cookieNames(result), ['rt_driver']);
    }
  });

  await test('two portals in one browser: X-Auth-Portal picks the cookie, and each stays its own', async () => {
    const driver = await mkUser('DRIVER');
    const admin = await mkUser('ADMIN');
    const web = { 'x-client-platform': 'web' };
    const dLogin = await call(
      '/auth/login',
      { email: driver.email, password: PASSWORD },
      { portal: 'driver', headers: web },
    );
    const aLogin = await signIn(
      '/auth/login',
      { email: admin.email, password: PASSWORD },
      { portal: 'admin', headers: web },
    );
    const cookies = `${cookieOf(dLogin, 'rt_driver')}; ${cookieOf(aLogin, 'rt_admin')}`;

    const ambiguous = await call('/auth/refresh', {}, { headers: { ...web, cookie: cookies } });
    expectStatus(ambiguous, 400, 'two cookies, no hint');
    assert.equal(ambiguous.body.code, 'AMBIGUOUS_PORTAL');

    const viaAdmin = await call(
      '/auth/refresh',
      {},
      { portal: 'admin', headers: { ...web, cookie: cookies } },
    );
    ok(viaAdmin, 'admin refresh');
    assert.deepEqual(cookieNames(viaAdmin), ['rt_admin'], 'only the admin cookie was rotated');
  });

  await test('a portal cookie cannot be replayed on another portal', async () => {
    const driver = await mkUser('DRIVER');
    const web = { 'x-client-platform': 'web' };
    const login = await call(
      '/auth/login',
      { email: driver.email, password: PASSWORD },
      { portal: 'driver', headers: web },
    );
    const driverToken = cookieOf(login, 'rt_driver').split('=')[1];
    // The driver's token placed in the admin cookie slot is refused.
    const result = await call(
      '/auth/refresh',
      {},
      { portal: 'admin', headers: { ...web, cookie: `rt_admin=${driverToken}` } },
    );
    assert.ok(result.status === 401 || result.status === 403, `HTTP ${result.status}`);
  });

  await test('/auth/logout clears the portal cookie of the session that signed out', async () => {
    const user = await mkUser('ADMIN');
    const web = { 'x-client-platform': 'web' };
    const login = await signIn(
      '/auth/login',
      { email: user.email, password: PASSWORD },
      { portal: 'admin', headers: web },
    );
    const logout = await call(
      '/auth/logout',
      {},
      { portal: 'admin', headers: { ...web, cookie: cookieOf(login, 'rt_admin') } },
    );
    ok(logout, 'logout');
    assert.ok(
      logout.setCookies.some(
        (c) => c.startsWith('rt_admin=') && /Expires=Thu, 01 Jan 1970/.test(c),
      ),
      'rt_admin was cleared',
    );
    assert.equal(await liveSessions(user.id), 0);
  });
}

// ============================================================================ run

async function cleanup(): Promise<void> {
  const users = await prisma.user.findMany({
    where: { OR: [{ email: { startsWith: EMAIL_PREFIX } }, { id: { in: [...createdUserIds] } }] },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  await prisma.operatorMember.deleteMany({ where: { userId: { in: ids } } });
  await prisma.tvdeOperator.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
}

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api/v1`;

  try {
    await loginTests();
    await verifyOtpTests();
    await recoveryTests();
    await sessionTests();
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
    console.error('\n❌ Shared auth tests could not run:', err);
    process.exit(1);
  });
