/**
 * Regression tests for the findings of the final authentication security review:
 *
 *   H1  CORS allows the X-Auth-Portal header (browser portals can call the shared routes).
 *   M1  The per-IP route counter is shared by every alias of a flow (login, forgot-password,
 *       verify-otp), so aliases cannot multiply what one address may try.
 *   M2  A Fleet Manager signs in (and refreshes) only with an ACTIVE membership.
 *   M3  Authentication requests with a body must be JSON; form posts are refused before anything
 *       is read, counted or authenticated.
 *   M4  POST /auth/admin/resend-invite answers the same for every address.
 *
 * Needs a LOCAL database and Redis, NODE_ENV=development and `pnpm run seed:dev`.
 * Run with `pnpm run test:auth-review-fixes`. No email, SMS or identity provider is contacted, and
 * the users it creates are removed afterwards. It clears rate-limit counters in that Redis.
 */
import { network } from './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcrypt';
import { createApp } from '../src/app';
import { config } from '../src/config';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { OperatorAccess } from '../src/modules/operator/operator.access';
import type { OperatorMemberStatus, UserRole } from '@prisma/client';

const RUN = crypto.randomBytes(4).toString('hex');
const EMAIL_PREFIX = `fixes.${RUN}.`;
const PASSWORD = 'Str0ng!Passw0rd';
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);
const TEST_ORIGIN = 'http://localhost:3999';

const createdUserIds = new Set<string>();
const createdInviteKeys = new Set<string>();
let counter = 0;
const newEmail = (tag: string): string => `${EMAIL_PREFIX}${tag}.${++counter}@deligo.test`;

// ---------------------------------------------------------------------------- HTTP helpers

interface ApiResult {
  status: number;
  body: { code?: string; message?: string; data?: any; success?: boolean };
  setCookies: string[];
  headers: Headers;
}

let baseUrl = '';

const clearRateLimits = async (): Promise<void> => {
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
};

const send = async (
  method: string,
  route: string,
  options: {
    body?: string;
    contentType?: string;
    headers?: Record<string, string>;
    keepRateLimits?: boolean;
  } = {},
): Promise<ApiResult> => {
  if (!options.keepRateLimits) await clearRateLimits();
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(options.contentType ? { 'content-type': options.contentType } : {}),
      ...options.headers,
    },
    body: options.body,
  });
  const text = await response.text();
  const parse = (): ApiResult['body'] => {
    try {
      return text ? (JSON.parse(text) as ApiResult['body']) : {};
    } catch {
      return {};
    }
  };
  const body = parse();
  return {
    status: response.status,
    body,
    setCookies: response.headers.getSetCookie(),
    headers: response.headers,
  };
};

const post = (
  route: string,
  body: unknown,
  options: { portal?: string; headers?: Record<string, string>; keepRateLimits?: boolean } = {},
): Promise<ApiResult> =>
  send('POST', route, {
    body: JSON.stringify(body),
    contentType: 'application/json',
    keepRateLimits: options.keepRateLimits,
    headers: { ...(options.portal ? { 'x-auth-portal': options.portal } : {}), ...options.headers },
  });

const expectStatus = (result: ApiResult, status: number, label: string): void => {
  assert.equal(result.status, status, `${label}: HTTP ${result.status} ${result.body.message}`);
};

const sessionCookies = (result: ApiResult): string[] =>
  result.setCookies.filter((c) => /^rt_/.test(c) && !/=;|Expires=Thu, 01 Jan 1970/.test(c));

// ---------------------------------------------------------------------------- fixtures

interface TestUser {
  id: string;
  email: string;
  role: UserRole;
}

const mkUser = async (
  role: UserRole,
  options: { status?: 'ACTIVE' | 'PENDING_VERIFICATION'; password?: boolean } = {},
): Promise<TestUser> => {
  const email = newEmail(role.toLowerCase().replace(/_/g, '-'));
  const user = await prisma.user.create({
    data: {
      email,
      role,
      status: options.status ?? 'ACTIVE',
      isEmailVerified: true,
      referralCode: `X${RUN}${++counter}`.toUpperCase(),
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
  return { id: user.id, email, role };
};

const mkOperator = async (): Promise<{ id: string }> => {
  const owner = await mkUser('TVDE_OPERATOR');
  return prisma.tvdeOperator.create({ data: { userId: owner.id, status: 'APPROVED' } });
};

const mkManager = async (status: OperatorMemberStatus | null): Promise<TestUser> => {
  const manager = await mkUser('FLEET_MANAGER');
  if (status) {
    const operator = await mkOperator();
    await prisma.operatorMember.create({
      data: { userId: manager.id, tvdeOperatorId: operator.id, status },
    });
  }
  return manager;
};

const liveSessions = (userId: string): Promise<number> =>
  prisma.session.count({ where: { userId, isRevoked: false } });
const anySessions = (userId: string): Promise<number> =>
  prisma.session.count({ where: { userId } });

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

// ============================================================================ H1. CORS

async function corsTests(): Promise<void> {
  section('H1: CORS preflight allows X-Auth-Portal');

  const preflight = (requestHeaders: string, origin = TEST_ORIGIN): Promise<ApiResult> =>
    send('OPTIONS', '/auth/login', {
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': requestHeaders,
      },
    });

  const allowed = (result: ApiResult): string[] =>
    (result.headers.get('access-control-allow-headers') ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase());

  await test('a preflight asking for x-auth-portal is answered and allows it', async () => {
    const res = await preflight('content-type,x-auth-portal');
    expectStatus(res, 204, 'preflight');
    assert.equal(res.headers.get('access-control-allow-origin'), TEST_ORIGIN);
    assert.ok(allowed(res).includes('x-auth-portal'), `allowed: ${allowed(res).join(',')}`);
  });

  await test('the headers that were allowed before still are', async () => {
    const res = await preflight('content-type,authorization,x-client-platform,x-platform');
    for (const header of ['content-type', 'authorization', 'x-client-platform', 'x-platform']) {
      assert.ok(allowed(res).includes(header), `${header} missing: ${allowed(res).join(',')}`);
    }
  });

  await test('credentials stay allowed and no wildcard was introduced', async () => {
    const res = await preflight('x-auth-portal');
    assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
    assert.ok(!allowed(res).includes('*'));
    assert.ok(!allowed(res).includes('x-forwarded-for'));
  });

  await test('an origin that is not allowed still gets no CORS headers', async () => {
    const res = await preflight('x-auth-portal', 'https://evil.example');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.equal(res.headers.get('access-control-allow-headers'), null);
  });
}

// ============================================================================ M1. per-IP budget

const PER_IP_ROUTE_LIMIT = 20;

/** Sends one request per entry, each for a DIFFERENT account, and counts how many the limiter let by. */
const sprayUntilBlocked = async (
  targets: Array<{ route: string; headers?: Record<string, string> }>,
  bodyFor: (index: number) => Record<string, unknown>,
  maxRequests = 60,
): Promise<{ allowed: number; blockedAt: number }> => {
  await clearRateLimits();
  let allowed = 0;
  for (let i = 0; i < maxRequests; i++) {
    const target = targets[i % targets.length];
    const res = await post(target.route, bodyFor(i), {
      headers: target.headers,
      keepRateLimits: true,
    });
    if (res.status === 429) return { allowed, blockedAt: i + 1 };
    assert.notEqual(res.body.message, 'Route not found', `${target.route} is not routed`);
    allowed += 1;
  }
  return { allowed, blockedAt: -1 };
};

async function rateLimitTests(): Promise<void> {
  section('M1: one per-IP budget for every alias of a flow');

  const loginAliases = [
    { route: '/auth/login', headers: { 'x-auth-portal': 'driver' } },
    { route: '/auth/driver/login' },
    { route: '/auth/operator/login' },
    { route: '/auth/fleet-manager/login' },
    { route: '/auth/admin/login' },
    { route: '/auth/LOGIN/', headers: { 'x-auth-portal': 'admin' } },
    { route: '/auth/Driver/Login?utm=1' },
  ];

  await test('login: different accounts spread over every alias stop at the one per-IP limit', async () => {
    const { allowed, blockedAt } = await sprayUntilBlocked(loginAliases, (i) => ({
      email: `spray.${RUN}.${i}@deligo.test`,
      password: 'Wr0ng!Passw0rdx',
    }));
    assert.equal(
      allowed,
      PER_IP_ROUTE_LIMIT,
      `allowed ${allowed}, blocked at request ${blockedAt}`,
    );
  });

  await test('login: the same limit applies to each alias on its own', async () => {
    for (const alias of loginAliases.slice(0, 5)) {
      const { allowed } = await sprayUntilBlocked([alias], (i) => ({
        email: `solo.${RUN}.${i}@deligo.test`,
        password: 'Wr0ng!Passw0rdx',
      }));
      assert.equal(allowed, PER_IP_ROUTE_LIMIT, alias.route);
    }
  });

  const recoveryAliases = [
    { route: '/auth/forgot-password', headers: { 'x-auth-portal': 'driver' } },
    { route: '/auth/driver/forget-password' },
    { route: '/auth/operator/forget-password' },
    { route: '/auth/fleet-manager/forget-password' },
    { route: '/auth/admin/forget-password' },
    { route: '/auth/FORGOT-PASSWORD/', headers: { 'x-auth-portal': 'operator' } },
  ];

  await test('forgot-password: different accounts spread over every alias stop at the one per-IP limit', async () => {
    const { allowed, blockedAt } = await sprayUntilBlocked(recoveryAliases, (i) => ({
      email: `recover.${RUN}.${i}@deligo.test`,
    }));
    assert.equal(
      allowed,
      PER_IP_ROUTE_LIMIT,
      `allowed ${allowed}, blocked at request ${blockedAt}`,
    );
  });

  await test('verify-otp: the shared route and the per-role routes share one per-IP budget', async () => {
    const aliases = [
      { route: '/auth/verify-otp' },
      { route: '/auth/customer/verify-otp' },
      { route: '/auth/driver/verify-otp' },
      { route: '/auth/operator/verify-otp' },
      { route: '/auth/fleet-manager/verify-otp' },
    ];
    const { allowed } = await sprayUntilBlocked(aliases, (i) => ({
      authSessionId: crypto.randomUUID(),
      email: `verify.${RUN}.${i}@deligo.test`,
      otp: '000000',
    }));
    assert.equal(allowed, PER_IP_ROUTE_LIMIT);
  });

  await test('login and recovery are separate flows: spending one does not block the other', async () => {
    await sprayUntilBlocked(loginAliases, (i) => ({
      email: `indep.${RUN}.${i}@deligo.test`,
      password: 'Wr0ng!Passw0rdx',
    }));
    const forgot = await post(
      '/auth/forgot-password',
      { email: newEmail('indep') },
      { portal: 'driver', keepRateLimits: true },
    );
    expectStatus(forgot, 200, 'forgot after the login budget was spent');
  });

  await test('per-account limits are unchanged: one account over every alias stops at 10', async () => {
    await clearRateLimits();
    const victim = newEmail('victim');
    let allowed = 0;
    for (let i = 0; i < 40; i++) {
      const alias = loginAliases[i % loginAliases.length];
      const res = await post(
        alias.route,
        { email: i % 2 ? victim.toUpperCase() : ` ${victim} `, password: 'Wr0ng!Passw0rdx' },
        { headers: alias.headers, keepRateLimits: true },
      );
      if (res.status === 429) break;
      allowed += 1;
    }
    assert.equal(allowed, 10);
  });
}

// ============================================================================ M2. membership

const MEMBERSHIP_REFUSAL = 'This account is not authorized to sign in to this app.';

async function membershipTests(): Promise<void> {
  section('M2: a Fleet Manager needs an ACTIVE membership to use the operator portal');

  const loginRoutes: Array<[string, string | undefined]> = [
    ['/auth/login', 'operator'],
    ['/auth/fleet-manager/login', undefined],
  ];

  await test('ACTIVE membership: signs in on the shared and the legacy route, with the operator cookie', async () => {
    const manager = await mkManager('ACTIVE');
    for (const [route, portal] of loginRoutes) {
      const res = await post(route, { email: manager.email, password: PASSWORD }, { portal });
      expectStatus(res, 200, route);
      assert.equal(res.body.data.user.role, 'FLEET_MANAGER');
      assert.ok(sessionCookies(res).some((c) => c.startsWith('rt_operator=')));
    }
  });

  for (const [label, status] of [
    ['no membership at all', null],
    ['PENDING', 'PENDING'],
    ['SUSPENDED', 'SUSPENDED'],
    ['REMOVED', 'REMOVED'],
  ] as const) {
    await test(`${label}: refused on every login route, no session and no cookie`, async () => {
      const manager = await mkManager(status);
      for (const [route, portal] of loginRoutes) {
        const res = await post(route, { email: manager.email, password: PASSWORD }, { portal });
        expectStatus(res, 403, route);
        assert.equal(res.body.message, MEMBERSHIP_REFUSAL);
        assert.equal(sessionCookies(res).length, 0);
        assert.equal(res.body.data?.tokens, undefined);
      }
      assert.equal(await anySessions(manager.id), 0, 'a session row was created');
    });
  }

  await test('the refusal reveals nothing about memberships', async () => {
    const suspended = await mkManager('SUSPENDED');
    const none = await mkManager(null);
    const driver = await mkUser('DRIVER');
    const answers = [
      await post(
        '/auth/login',
        { email: suspended.email, password: PASSWORD },
        { portal: 'operator' },
      ),
      await post('/auth/login', { email: none.email, password: PASSWORD }, { portal: 'operator' }),
      // Any other account that may not use this app gets exactly the same answer.
      await post(
        '/auth/login',
        { email: driver.email, password: PASSWORD },
        { portal: 'operator' },
      ),
    ];
    const shape = (r: ApiResult): string =>
      JSON.stringify({ s: r.status, m: r.body.message, c: r.body.code });
    assert.equal(new Set(answers.map(shape)).size, 1, answers.map(shape).join(' / '));
    assert.ok(!/member|operator|suspend|remov|pending/i.test(answers[0].body.message ?? ''));
  });

  await test('a wrong password is still 401: membership is never disclosed without the password', async () => {
    const suspended = await mkManager('SUSPENDED');
    const res = await post(
      '/auth/login',
      { email: suspended.email, password: 'Wr0ng!Passw0rdx' },
      { portal: 'operator' },
    );
    expectStatus(res, 401, 'wrong password');
  });

  await test('an Operator (no membership concept) is not affected', async () => {
    const operator = await mkUser('TVDE_OPERATOR');
    expectStatus(
      await post(
        '/auth/login',
        { email: operator.email, password: PASSWORD },
        { portal: 'operator' },
      ),
      200,
      'operator login',
    );
  });

  await test('membership ending after sign-in stops the refresh token, and a new one allows it again', async () => {
    const operator = await mkOperator();
    const manager = await mkUser('FLEET_MANAGER');
    const member = await prisma.operatorMember.create({
      data: { userId: manager.id, tvdeOperatorId: operator.id, status: 'ACTIVE' },
    });
    const login = await post(
      '/auth/login',
      { email: manager.email, password: PASSWORD },
      { portal: 'operator', headers: { 'x-client-platform': 'mobile' } },
    );
    expectStatus(login, 200, 'login');
    const first = login.body.data.tokens.refreshToken as string;

    // ACTIVE: refresh works and rotates.
    const rotated = await post('/auth/refresh', { refreshToken: first });
    expectStatus(rotated, 200, 'refresh while ACTIVE');
    const second = rotated.body.data.tokens.refreshToken as string;

    await prisma.operatorMember.update({ where: { id: member.id }, data: { status: 'SUSPENDED' } });
    const refused = await post('/auth/refresh', { refreshToken: second });
    expectStatus(refused, 401, 'refresh while SUSPENDED');
    assert.ok(!/member|suspend/i.test(refused.body.message ?? ''));
    assert.equal(sessionCookies(refused).length, 0);

    await prisma.operatorMember.update({ where: { id: member.id }, data: { status: 'ACTIVE' } });
    expectStatus(
      await post(
        '/auth/login',
        { email: manager.email, password: PASSWORD },
        { portal: 'operator' },
      ),
      200,
      'login after reactivation',
    );
  });

  await test('resource-level ownership is unchanged: an ACTIVE manager still reaches only their own Operator', async () => {
    const own = await mkOperator();
    const other = await mkOperator();
    const manager = await mkUser('FLEET_MANAGER');
    await prisma.operatorMember.create({
      data: { userId: manager.id, tvdeOperatorId: own.id, status: 'ACTIVE' },
    });
    const actor = { id: manager.id, role: 'FLEET_MANAGER' };
    await OperatorAccess.assertCanAccessOperator(actor, own.id);
    await assert.rejects(OperatorAccess.assertCanAccessOperator(actor, other.id), /not found/i);
  });

  await test('password recovery still works for a manager without a membership (it grants no access)', async () => {
    const manager = await mkManager(null);
    const started = await post(
      '/auth/forgot-password',
      { email: manager.email },
      { portal: 'operator' },
    );
    expectStatus(started, 200, 'forgot');
    assert.ok(await redis.exists(`pwd_reset:session:${started.body.data.result.resetSessionId}`));
    assert.equal(await liveSessions(manager.id), 0);
  });
}

// ============================================================================ M3. JSON only

async function contentTypeTests(): Promise<void> {
  section('M3: authentication requests with a body must be JSON');

  const credentials = (email: string): Record<string, string> => ({ email, password: PASSWORD });
  const form = (fields: Record<string, string>): string => new URLSearchParams(fields).toString();

  await test('a form-encoded login is refused with 415 before authentication, on every login route', async () => {
    const driver = await mkUser('DRIVER');
    const operator = await mkUser('TVDE_OPERATOR');
    const admin = await mkUser('ADMIN');
    const cases: Array<[string, TestUser, Record<string, string>]> = [
      ['/auth/driver/login', driver, {}],
      ['/auth/operator/login', operator, {}],
      ['/auth/fleet-manager/login', operator, {}],
      ['/auth/admin/login', admin, {}],
      ['/auth/login', driver, { 'x-auth-portal': 'driver' }],
    ];
    for (const [route, user, headers] of cases) {
      const res = await send('POST', route, {
        body: form(credentials(user.email)),
        contentType: 'application/x-www-form-urlencoded',
        headers,
      });
      expectStatus(res, 415, route);
      assert.equal(res.body.code, 'UNSUPPORTED_MEDIA_TYPE');
      assert.equal(res.setCookies.length, 0, `${route} set a cookie`);
      assert.equal(await anySessions(user.id), 0, `${route} created a session`);
    }
  });

  await test('multipart and text/plain bodies are refused too', async () => {
    const driver = await mkUser('DRIVER');
    const boundary = '----fixes';
    const multipart =
      `--${boundary}\r\nContent-Disposition: form-data; name="email"\r\n\r\n${driver.email}\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="password"\r\n\r\n${PASSWORD}\r\n--${boundary}--\r\n`;
    expectStatus(
      await send('POST', '/auth/driver/login', {
        body: multipart,
        contentType: `multipart/form-data; boundary=${boundary}`,
      }),
      415,
      'multipart',
    );
    expectStatus(
      await send('POST', '/auth/driver/login', {
        body: JSON.stringify(credentials(driver.email)),
        contentType: 'text/plain',
      }),
      415,
      'text/plain carrying JSON',
    );
    expectStatus(
      await send('POST', '/auth/driver/login', { body: JSON.stringify(credentials(driver.email)) }),
      415,
      'a body with no content type',
    );
    assert.equal(await anySessions(driver.id), 0);
  });

  await test('the refusal comes first: nothing is counted by the rate limiter and no credential is checked', async () => {
    const driver = await mkUser('DRIVER');
    await clearRateLimits();
    const res = await send('POST', '/auth/driver/login', {
      body: form(credentials(driver.email)),
      contentType: 'application/x-www-form-urlencoded',
      keepRateLimits: true,
    });
    expectStatus(res, 415, 'form login');
    assert.equal((await redis.keys('rl:auth:*')).length, 0, 'the limiter saw the request');
    // A wrong password in a form is also 415, not 401: the credentials are never read.
    const wrong = await send('POST', '/auth/driver/login', {
      body: form({ email: driver.email, password: 'Wr0ng!Passw0rdx' }),
      contentType: 'application/x-www-form-urlencoded',
    });
    expectStatus(wrong, 415, 'form login, wrong password');
  });

  await test('every other auth POST with a body is covered, not only login', async () => {
    const routes = [
      '/auth/customer/request-otp',
      '/auth/customer/verify-otp',
      '/auth/verify-otp',
      '/auth/driver/signup',
      '/auth/forgot-password',
      '/auth/reset-password',
      '/auth/driver/reset-password',
      '/auth/refresh',
      '/auth/refresh-token',
      '/auth/logout',
      '/auth/change-password',
      '/auth/google',
      '/auth/admin/resend-invite',
      '/auth/admin/set-password',
    ];
    for (const route of routes) {
      const res = await send('POST', route, {
        body: 'a=b',
        contentType: 'application/x-www-form-urlencoded',
      });
      expectStatus(res, 415, route);
    }
  });

  await test('valid JSON still works, including a charset parameter and any letter case', async () => {
    const driver = await mkUser('DRIVER');
    for (const contentType of [
      'application/json',
      'application/json; charset=utf-8',
      'Application/JSON',
    ]) {
      const res = await send('POST', '/auth/driver/login', {
        body: JSON.stringify(credentials(driver.email)),
        contentType,
      });
      expectStatus(res, 200, contentType);
    }
    const shared = await send('POST', '/auth/login', {
      body: JSON.stringify(credentials(driver.email)),
      contentType: 'application/json',
      headers: { 'x-auth-portal': 'driver' },
    });
    expectStatus(shared, 200, 'shared login');
  });

  await test('requests with no body keep working (logout-all, logout, refresh by cookie)', async () => {
    const driver = await mkUser('DRIVER');
    const login = await post('/auth/login', credentials(driver.email), { portal: 'driver' });
    expectStatus(login, 200, 'login');
    const token = login.body.data.tokens.accessToken as string;
    const cookie = sessionCookies(login)[0].split(';')[0];

    const refreshed = await send('POST', '/auth/refresh', {
      headers: { cookie, 'x-auth-portal': 'driver' },
    });
    expectStatus(refreshed, 200, 'refresh with an empty body');

    const again = await post('/auth/login', credentials(driver.email), { portal: 'driver' });
    const authorization = `Bearer ${again.body.data.tokens.accessToken as string}`;
    expectStatus(
      await send('POST', '/auth/logout', { headers: { authorization } }),
      200,
      'logout with an empty body',
    );
    void token;

    const third = await post('/auth/login', credentials(driver.email), { portal: 'driver' });
    expectStatus(
      await send('POST', '/auth/logout-all', {
        headers: { authorization: `Bearer ${third.body.data.tokens.accessToken as string}` },
      }),
      200,
      'logout-all with an empty body',
    );
  });

  await test('a GET and a preflight on the auth routes are not affected', async () => {
    const driver = await mkUser('DRIVER');
    const login = await post('/auth/login', credentials(driver.email), { portal: 'driver' });
    expectStatus(
      await send('GET', '/auth/sessions', {
        headers: { authorization: `Bearer ${login.body.data.tokens.accessToken as string}` },
      }),
      200,
      'GET /auth/sessions',
    );
    expectStatus(
      await send('OPTIONS', '/auth/login', {
        headers: {
          origin: TEST_ORIGIN,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      }),
      204,
      'preflight',
    );
  });

  await test('unrelated API routes are not affected by the check', async () => {
    // Not an auth route: it is refused for lack of a token (401), not for its content type.
    const res = await send('POST', '/rides/search', {
      body: 'a=b',
      contentType: 'application/x-www-form-urlencoded',
    });
    assert.notEqual(res.status, 415);
    assert.equal(res.status, 401);
  });
}

// ============================================================================ M4. resend-invite

const INVITE_MESSAGE =
  'If a pending administrator account exists for this email, an invitation has been sent.';

const inviteKeys = (): Promise<string[]> => redis.keys('admin:invite:*');

async function inviteTests(): Promise<void> {
  section('M4: /auth/admin/resend-invite answers the same for every address');

  const resetInviteLimits = async (email: string): Promise<void> => {
    await redis.del(`otp:cooldown:admin-invite:${email}`, `otp:hourly:admin-invite:${email}`);
  };

  const askFor = async (email: string): Promise<{ res: ApiResult; created: string[] }> => {
    await resetInviteLimits(email);
    const before = new Set(await inviteKeys());
    const res = await post('/auth/admin/resend-invite', { email });
    const created = (await inviteKeys()).filter((k) => !before.has(k));
    created.forEach((k) => createdInviteKeys.add(k));
    return { res, created };
  };

  const pending = async (role: UserRole): Promise<TestUser> => {
    const user = await mkUser(role, { status: 'PENDING_VERIFICATION', password: false });
    await prisma.account.create({
      data: {
        userId: user.id,
        provider: 'CREDENTIALS',
        providerAccountId: crypto.randomUUID(),
        email: user.email,
        passwordHash: null,
      },
    });
    return user;
  };

  await test('unknown, non-admin, active admin, active super admin and eligible admin get the identical answer', async () => {
    const unknown = newEmail('ghost');
    const driver = await mkUser('DRIVER');
    const customer = await mkUser('CUSTOMER', { password: false });
    const active = await mkUser('ADMIN');
    const activeSuper = await mkUser('SUPER_ADMIN');
    const hasPasswordButPending = await mkUser('ADMIN', { status: 'PENDING_VERIFICATION' });
    const eligible = await pending('ADMIN');
    const eligibleSuper = await pending('SUPER_ADMIN');

    const targets: Array<[string, string, boolean]> = [
      ['unknown', unknown, false],
      ['driver', driver.email, false],
      ['customer', customer.email, false],
      ['active admin', active.email, false],
      ['active super admin', activeSuper.email, false],
      ['pending admin that already has a password', hasPasswordButPending.email, false],
      ['eligible admin', eligible.email, true],
      ['eligible super admin', eligibleSuper.email, true],
    ];

    const shapes = new Set<string>();
    for (const [label, email, shouldInvite] of targets) {
      const { res, created } = await askFor(email);
      expectStatus(res, 200, label);
      assert.equal(res.body.message, INVITE_MESSAGE, label);
      shapes.add(
        JSON.stringify({
          s: res.status,
          success: res.body.success,
          m: res.body.message,
          d: res.body.data,
        }),
      );
      assert.equal(created.length, shouldInvite ? 1 : 0, `${label}: invitations created`);
    }
    assert.equal(shapes.size, 1, [...shapes].join(' / '));
  });

  await test('the invitation for an eligible admin is what the set-password flow expects', async () => {
    const eligible = await pending('ADMIN');
    const { created } = await askFor(eligible.email);
    assert.equal(created.length, 1);
    const stored = JSON.parse((await redis.get(created[0]))!) as {
      userId: string;
      email: string;
      role: string;
    };
    assert.deepEqual(stored, { userId: eligible.id, email: eligible.email, role: 'ADMIN' });
    const ttl = await redis.ttl(created[0]);
    assert.ok(ttl > 0 && ttl <= 86400, `ttl ${ttl}`);
  });

  await test('no duplicate invitation: a second request inside the cooldown sends nothing, for every address alike', async () => {
    const eligible = await pending('ADMIN');
    const unknown = newEmail('ghost2');
    await resetInviteLimits(eligible.email);
    await resetInviteLimits(unknown);
    const first = await post('/auth/admin/resend-invite', { email: eligible.email });
    expectStatus(first, 200, 'first');
    const before = (await inviteKeys()).length;
    const second = await post('/auth/admin/resend-invite', { email: eligible.email });
    const secondUnknown1 = await post('/auth/admin/resend-invite', { email: unknown });
    const secondUnknown2 = await post('/auth/admin/resend-invite', { email: unknown });
    assert.equal((await inviteKeys()).length, before, 'a second invitation was created');
    // Same refusal whether the address exists or not.
    expectStatus(second, 429, 'second, existing');
    expectStatus(secondUnknown1, 200, 'first, unknown');
    expectStatus(secondUnknown2, 429, 'second, unknown');
    assert.equal(second.body.message, secondUnknown2.body.message);
    for (const k of await inviteKeys()) createdInviteKeys.add(k);
  });

  await test('the hourly cap holds and is the same for every address', async () => {
    const eligible = await pending('ADMIN');
    const unknown = newEmail('ghost3');
    const run = async (email: string): Promise<number[]> => {
      await resetInviteLimits(email);
      const statuses: number[] = [];
      for (let i = 0; i < 7; i++) {
        await redis.del(`otp:cooldown:admin-invite:${email}`);
        statuses.push((await post('/auth/admin/resend-invite', { email })).status);
      }
      return statuses;
    };
    const a = await run(eligible.email);
    const b = await run(unknown);
    assert.deepEqual(a, b);
    assert.equal(a.filter((s) => s === 200).length, 5);
    for (const k of await inviteKeys()) createdInviteKeys.add(k);
  });

  await test('an e-mail written in other letter case or with spaces is the same address', async () => {
    const eligible = await pending('ADMIN');
    await resetInviteLimits(eligible.email);
    const before = new Set(await inviteKeys());
    const res = await post('/auth/admin/resend-invite', {
      email: `  ${eligible.email.toUpperCase()} `,
    });
    expectStatus(res, 200, 'resend');
    const created = (await inviteKeys()).filter((k) => !before.has(k));
    created.forEach((k) => createdInviteKeys.add(k));
    assert.equal(created.length, 1);
  });

  await test('an invalid e-mail is a plain validation error and reveals nothing', async () => {
    expectStatus(
      await post('/auth/admin/resend-invite', { email: 'not-an-email' }),
      422,
      'invalid',
    );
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
  const keys = [
    ...(await redis.keys('rl:*')),
    ...(await redis.keys('otp:*admin-invite:*')),
    ...createdInviteKeys,
  ];
  if (keys.length > 0) await redis.del(...keys);
}

async function run(): Promise<void> {
  // The CORS test needs an allowed origin; the app reads this list when it is created.
  if (!config.cors.allowedOrigins.includes(TEST_ORIGIN))
    config.cors.allowedOrigins.push(TEST_ORIGIN);

  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api/v1`;

  try {
    await corsTests();
    await rateLimitTests();
    await membershipTests();
    await contentTypeTests();
    await inviteTests();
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
    console.error('\n❌ Review-fix tests could not run:', err);
    process.exit(1);
  });
