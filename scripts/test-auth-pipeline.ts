import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type Router } from 'express';
import jwt from 'jsonwebtoken';
import type { User as UserRow, UserRole, UserStatus } from '@prisma/client';
import prisma from '../src/config/db';
import redis from '../src/utils/redis-client';
import { config } from '../src/config';
import { createApp } from '../src/app';
import { moduleRoutes } from '../src/routes';
import { verifyAccessToken } from '../src/middlewares/auth';
import { errorHandler } from '../src/middlewares/errorHandler';
import { requestContext } from '../src/middlewares/requestContext';
import { protect } from '../src/middlewares/protect';
import { requireAdminPermission } from '../src/middlewares/adminPermission';
import { StepUpService } from '../src/utils/step-up';
import { grantAdminPermissions } from './helpers/admin-permissions';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/**
 * M4 - the four-layer authorization pipeline and the Admin permission codes on the Admin routes.
 * Needs a throwaway local database with every migration applied and a local Redis.
 */

const RUN = crypto.randomBytes(4).toString('hex');
let counter = 0;
let passed = 0;
const userIds: string[] = [];
const operatorIds: string[] = [];

const test = async (name: string, body: () => Promise<void> | void): Promise<void> => {
  await redis.flushdb();
  await body();
  passed += 1;
  console.log(`✓ ${name}`);
};

const makeUser = async (role: UserRole, status: UserStatus = 'ACTIVE'): Promise<User> => {
  counter += 1;
  const user = await prisma.user.create({
    data: {
      email: `m4-${RUN}-${counter}@deligo.test`,
      role,
      status,
      isEmailVerified: true,
      referralCode: `M4${RUN}${counter}`.toUpperCase(),
    },
  });
  userIds.push(user.id);
  if (role === 'DRIVER') {
    await prisma.driverProfile.create({
      data: { userId: user.id, kycStatus: 'NOT_SUBMITTED', isAvailable: false },
    });
  }
  return user;
};

const signIn = async (user: User): Promise<{ token: string; sessionId: string }> => {
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
      // An administrator's session is only accepted once its second factor has been checked.
      mfaVerifiedAt: new Date(),
    },
  });
  const token = jwt.sign(
    {
      sub: user.id,
      role: user.role,
      sessionId: session.id,
      jti: crypto.randomUUID(),
      iatMs: Date.now(),
    },
    config.jwt.accessSecret,
    { expiresIn: '1h' },
  );
  return { token, sessionId: session.id };
};

const account = async (role: UserRole, status?: UserStatus) => {
  const user = await makeUser(role, status);
  return { user, ...(await signIn(user)) };
};

interface Result {
  status: number;
  code?: string;
  headers: Headers;
}

let base = '';
let requests = 0;
const call = async (
  method: string,
  path: string,
  options: { token?: string; body?: unknown; headers?: Record<string, string>; root?: string } = {},
): Promise<Result> => {
  requests += 1;
  const res = await fetch(`${options.root ?? `${base}/api/v1`}${path}`, {
    method,
    headers: {
      // A fresh client address each time keeps the per-IP limiter out of the way.
      'x-forwarded-for': `10.${(requests >> 8) % 250}.${requests % 250}.7`,
      ...(options.token && { authorization: `Bearer ${options.token}` }),
      ...(options.body !== undefined && { 'content-type': 'application/json' }),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const json = (await res.json().catch(() => ({}))) as { code?: string };
  return { status: res.status, code: json.code, headers: res.headers };
};

const listen = async (app: express.Application): Promise<{ url: string; server: http.Server }> => {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
};

const expectDenied = (result: Result, status: number, code: string, what: string): void => {
  assert.equal(`${result.status} ${result.code}`, `${status} ${code}`, what);
};

interface Route {
  method: string;
  path: string;
}

/** Every route of every mounted module, with placeholder ids. */
const allRoutes = (): Route[] => {
  type Layer = { route?: { path: string; methods: Record<string, boolean> } };
  const routes: Route[] = [];
  for (const { path, route } of moduleRoutes) {
    for (const layer of (route as Router & { stack: Layer[] }).stack) {
      if (!layer.route) continue;
      for (const method of Object.keys(layer.route.methods)) {
        const sub = layer.route.path === '/' ? '' : layer.route.path;
        routes.push({ method: method.toUpperCase(), path: `${path}${sub}` });
      }
    }
  }
  return routes;
};

const concrete = (path: string): string => path.replace(/:[A-Za-z]+/g, () => crypto.randomUUID());

/**
 * Routes where an ADMIN with no permission at all is NOT refused with 403. Each is either public or
 * acts only on the caller's own account. A new Admin route that forgets its permission guard shows
 * up here and fails the test.
 */
const OPEN_TO_UNGRANTED_ADMIN = new Set<string>([
  'GET /config/public',
  'GET /kyc/requirements',
  'GET /users/permissions/catalogue',
  'PATCH /users/fid',
  'GET /profile/me',
  'PATCH /profile/me',
  'GET /reviews/me',
  'POST /reviews',
  'POST /support/emergency-contacts',
  'GET /support/emergency-contacts',
  'POST /support/tickets',
  'GET /notifications',
  'PATCH /notifications/read-all',
  'PATCH /notifications/:id/read',
  'POST /upload',
  'POST /upload/multiple',
  'POST /webhooks/payments/:provider',
  'POST /webhooks/payouts/:provider',
  'POST /webhooks/operator-settlements/status',
  // Every administrator sets up their own authenticator, whatever they are permitted to do.
  'POST /security/mfa/setup',
  'POST /security/mfa/verify',
  // Public: the single-use invitation token in the body is the credential.
  'POST /driver-invitations/accept',
  'POST /fleet-manager-invitations/accept',
  'POST /fleet-manager-invitations/reject',
  // Retired: answers 410 to everyone and does nothing.
  'POST /kyc/documents',
]);

async function main(): Promise<void> {
  const { url, server } = await listen(createApp());
  base = url;

  // Test routes that exercise the composer directly.
  const probe = express();
  probe.use(express.json(), requestContext);
  const owned = new Set<string>();
  const context: express.RequestHandler = (req, res) => {
    res.json({ operatorId: req.operatorId, code: 'OK' });
  };
  probe.get(
    '/fleet',
    ...protect({
      roles: ['FLEET_MANAGER', 'TVDE_OPERATOR'],
      operator: { permission: 'VEHICLE_VIEW' },
      ownership: 'NONE',
    }),
    context,
  );
  probe.get(
    '/things/:id',
    ...protect({
      roles: ['CUSTOMER', 'ADMIN'],
      permission: 'admin:user:view',
      ownership: (ctx, req) => Promise.resolve(owned.has(`${ctx.userId}:${String(req.params.id)}`)),
    }),
    context,
  );
  probe.get(
    '/hidden/:id',
    ...protect({
      roles: ['CUSTOMER'],
      ownership: () => Promise.resolve(false),
      ownershipOptions: { hideExistence: true },
    }),
    context,
  );
  probe.use(errorHandler);
  const probeServer = await listen(probe);

  try {
    // ── Layer 1 ────────────────────────────────────────────────────────────────
    await test('layer 1: a pending Driver reaches verification endpoints only', async () => {
      const pending = await account('DRIVER', 'PENDING_VERIFICATION');
      for (const path of ['/profile/me', '/kyc/status', '/notifications', '/drivers/me']) {
        const result = await call('GET', path, { token: pending.token });
        assert.notEqual(result.status, 401, path);
        assert.notEqual(result.status, 403, path);
      }
      for (const path of ['/driver/dispatch/status', '/driver/rides/current', '/wallet/me']) {
        expectDenied(
          await call('GET', path, { token: pending.token }),
          403,
          'AUTH_ACCOUNT_PENDING_VERIFICATION',
          path,
        );
      }
      await assert.rejects(verifyAccessToken(pending.token), /not active yet/);
    });

    await test('layer 1: a suspended account is refused everywhere, a missing token too', async () => {
      const driver = await account('DRIVER');
      await prisma.user.update({ where: { id: driver.user.id }, data: { status: 'SUSPENDED' } });
      assert.equal((await call('GET', '/profile/me', { token: driver.token })).status, 401);
      assert.equal((await call('GET', '/wallet/me', { token: driver.token })).status, 401);
      assert.equal((await call('GET', '/wallet/me')).status, 401);
    });

    await test('request and correlation ids are returned, and unsafe ones replaced', async () => {
      const kept = await call('GET', '/config/public', {
        headers: { 'x-correlation-id': 'corr-12345678' },
      });
      assert.equal(kept.headers.get('x-correlation-id'), 'corr-12345678');
      assert.ok(kept.headers.get('x-request-id'));
      const replaced = await call('GET', '/config/public', {
        headers: { 'x-request-id': 'a b c d e f g h' },
      });
      assert.notEqual(replaced.headers.get('x-request-id'), 'a b c d e f g h');
    });

    // ── Layer 2 ────────────────────────────────────────────────────────────────
    await test('layer 2: the ADMIN role alone grants nothing; a revocation holds at once', async () => {
      const admin = await account('ADMIN');
      const get = () => call('GET', '/analytics/dashboard', { token: admin.token });
      expectDenied(await get(), 403, 'RBAC_PERMISSION_DENIED', 'no grant');
      await grantAdminPermissions(admin.user.id, ['admin:dashboard:view']);
      assert.equal((await get()).status, 200);
      await prisma.userPermission.updateMany({
        where: { userId: admin.user.id },
        data: { revokedAt: new Date() },
      });
      expectDenied(await get(), 403, 'RBAC_PERMISSION_DENIED', 'revoked');
    });

    await test('layer 2: SUPER_ADMIN passes, other roles are refused', async () => {
      const root = await account('SUPER_ADMIN');
      assert.equal((await call('GET', '/analytics/dashboard', { token: root.token })).status, 200);
      const customer = await account('CUSTOMER');
      expectDenied(
        await call('GET', '/analytics/dashboard', { token: customer.token }),
        403,
        'RBAC_ROLE_FORBIDDEN',
        'customer',
      );
    });

    await test('layer 2: a revoked role binding stops the role', async () => {
      const customer = await account('CUSTOMER');
      const path = '/rides/recurring';
      assert.equal((await call('GET', path, { token: customer.token })).status, 200);
      await prisma.userRoleBinding.updateMany({
        where: { userId: customer.user.id },
        data: { revokedAt: new Date() },
      });
      expectDenied(
        await call('GET', path, { token: customer.token }),
        403,
        'RBAC_ROLE_FORBIDDEN',
        'revoked binding',
      );
    });

    await test('every Admin route refuses an ADMIN who holds no permission', async () => {
      const admin = await account('ADMIN');
      const open: string[] = [];
      const routes = allRoutes().filter(
        // Sign-in and session routes; `/auth/admin/create` is the one Admin action among them.
        (r) => !r.path.startsWith('/auth/') || r.path === '/auth/admin/create',
      );
      assert.ok(routes.length > 150, `only ${routes.length} routes found`);
      for (const route of routes) {
        const result = await call(route.method, concrete(route.path), {
          token: admin.token,
          body: route.method === 'GET' || route.method === 'DELETE' ? undefined : {},
        });
        if (result.status !== 403) open.push(`${route.method} ${route.path}`);
      }
      assert.deepEqual(
        open.filter((entry) => !OPEN_TO_UNGRANTED_ADMIN.has(entry)),
        [],
      );
    });

    await test('codes reserved to SUPER_ADMIN stay closed to a fully granted ADMIN', async () => {
      const admin = await account('ADMIN');
      await grantAdminPermissions(admin.user.id);
      const root = await account('SUPER_ADMIN');
      const id = crypto.randomUUID();
      const reserved: Array<[string, string]> = [
        ['POST', '/auth/admin/create'],
        ['POST', `/admin/driver-eligibility/${id}/overrides`],
        ['PUT', `/users/${id}/permissions`],
      ];
      for (const [method, path] of reserved) {
        const refused = await call(method, path, { token: admin.token, body: {} });
        assert.equal(refused.status, 403, `ADMIN ${method} ${path}`);
        const allowed = await call(method, path, { token: root.token, body: {} });
        assert.notEqual(allowed.status, 403, `SUPER_ADMIN ${method} ${path}`);
      }
    });

    await test('the status route takes the code of the target role', async () => {
      const admin = await account('ADMIN');
      const driver = await makeUser('DRIVER');
      const suspend = () =>
        call('PATCH', `/users/${driver.id}/status`, {
          token: admin.token,
          body: { status: 'SUSPENDED', reason: 'test' },
        });
      await grantAdminPermissions(admin.user.id, ['admin:user:suspend']);
      expectDenied(await suspend(), 403, 'RBAC_PERMISSION_DENIED', 'generic code only');
      await grantAdminPermissions(admin.user.id, ['admin:driver:suspend']);
      assert.equal((await suspend()).status, 200);
    });

    await test('a shared route asks the code of administrators only', async () => {
      const customer = await account('CUSTOMER');
      const admin = await account('ADMIN');
      assert.equal((await call('GET', '/rides', { token: customer.token })).status, 200);
      expectDenied(
        await call('GET', '/rides', { token: admin.token }),
        403,
        'RBAC_PERMISSION_DENIED',
        'ungranted admin',
      );
      await grantAdminPermissions(admin.user.id, ['admin:ride:view']);
      assert.equal((await call('GET', '/rides', { token: admin.token })).status, 200);
    });

    await test('only SUPER_ADMIN grants permissions, and never Tier 3 without approval', async () => {
      const root = await account('SUPER_ADMIN');
      const admin = await account('ADMIN');
      const path = `/users/${admin.user.id}/permissions`;
      const put = (token: string, permissionCodes: string[]) =>
        call('PUT', path, { token, body: { permissionCodes, reason: 'M4 pipeline test' } });

      await grantAdminPermissions(admin.user.id, ['admin:user:view']);
      expectDenied(
        await put(admin.token, ['admin:dashboard:view']),
        403,
        'RBAC_PERMISSION_DENIED',
        'admin cannot grant',
      );
      assert.equal((await put(root.token, ['admin:dashboard:view'])).status, 200);
      assert.equal(
        (await call('GET', '/analytics/dashboard', { token: admin.token })).status,
        200,
      );
      expectDenied(
        await call('GET', path, { token: admin.token }),
        403,
        'RBAC_PERMISSION_DENIED',
        'user:view was replaced',
      );
      // A Tier 3 code waits for a second SUPER_ADMIN.
      await account('SUPER_ADMIN');
      assert.equal((await put(root.token, ['admin:pricing-config:manage'])).status, 202, 'tier 3');
      assert.equal(
        await prisma.userPermission.count({
          where: {
            userId: admin.user.id,
            revokedAt: null,
            permission: { code: 'admin:pricing-config:manage' },
          },
        }),
        0,
        'nothing is granted before the approval',
      );
      assert.equal((await call('GET', path, { token: root.token })).status, 200);
      const catalogue = await call('GET', '/users/permissions/catalogue', { token: root.token });
      assert.equal(catalogue.status, 200);
    });

    await test('step-up: enforced codes need a proof of the right scope and session', async () => {
      const security = config.security as { adminStepUpEnforced: boolean };
      security.adminStepUpEnforced = true;
      try {
        const root = await account('SUPER_ADMIN');
        const path = `/users/${crypto.randomUUID()}/permissions`;
        const put = (stepUp?: string) =>
          call('PUT', path, {
            token: root.token,
            body: { permissionCodes: [], reason: 'M4 pipeline test' },
            headers: stepUp ? { 'x-step-up-token': stepUp } : {},
          });
        const issue = (sessionId: string, scope: 'ADMIN_PERMISSION_CHANGE' | 'AUDIT_LOG_EXPORT') =>
          StepUpService.issue({ userId: root.user.id, sessionId, scope });

        expectDenied(await put(), 403, 'AUTH_STEP_UP_REQUIRED', 'no token');
        expectDenied(
          await put(await issue(root.sessionId, 'AUDIT_LOG_EXPORT')),
          403,
          'AUTH_STEP_UP_INVALID',
          'wrong scope',
        );
        const other = await signIn(root.user);
        expectDenied(
          await put(await issue(other.sessionId, 'ADMIN_PERMISSION_CHANGE')),
          403,
          'AUTH_STEP_UP_INVALID',
          'other session',
        );
        // Past the guard: the target does not exist.
        assert.equal((await put(await issue(root.sessionId, 'ADMIN_PERMISSION_CHANGE'))).status, 404);
        // A Tier 1 code needs no proof.
        assert.equal((await call('GET', '/analytics/dashboard', { token: root.token })).status, 200);
      } finally {
        security.adminStepUpEnforced = false;
      }
    });

    // ── Layer 3 ────────────────────────────────────────────────────────────────
    await test('layer 3: a Fleet Manager acts only for their own, approved Operator', async () => {
      const owner = await account('TVDE_OPERATOR');
      const operator = await prisma.tvdeOperator.create({
        data: { userId: owner.user.id, status: 'APPROVED' },
      });
      const otherOwner = await makeUser('TVDE_OPERATOR');
      const other = await prisma.tvdeOperator.create({
        data: { userId: otherOwner.id, status: 'APPROVED' },
      });
      operatorIds.push(operator.id, other.id);
      const manager = await account('FLEET_MANAGER');
      const membership = await prisma.operatorMember.create({
        data: {
          userId: manager.user.id,
          tvdeOperatorId: operator.id,
          status: 'ACTIVE',
          permissions: ['VEHICLE_VIEW'],
        },
      });
      const root = probeServer.url;
      const fleet = (token: string, headers?: Record<string, string>, query = '') =>
        call('GET', `/fleet${query}`, { root, token, headers });

      assert.equal((await fleet(manager.token)).status, 200);
      assert.equal((await fleet(manager.token, { 'x-operator-id': operator.id })).status, 200);
      assert.equal((await fleet(owner.token)).status, 200);
      expectDenied(
        await fleet(manager.token, { 'x-operator-id': other.id }),
        403,
        'RBAC_MEMBERSHIP_INACTIVE',
        'another Operator',
      );
      expectDenied(
        await fleet(owner.token, { 'x-operator-id': other.id }),
        403,
        'RBAC_RESOURCE_FORBIDDEN',
        'owner naming another Operator',
      );
      expectDenied(
        await fleet(manager.token, { 'x-operator-id': operator.id }, `?operatorId=${other.id}`),
        400,
        'RBAC_OPERATOR_SCOPE_CONFLICT',
        'two names',
      );

      const update = (data: object) =>
        prisma.operatorMember.update({ where: { id: membership.id }, data });
      await update({ permissions: [] });
      expectDenied(await fleet(manager.token), 403, 'RBAC_PERMISSION_DENIED', 'no permission');
      await update({ permissions: ['VEHICLE_VIEW'], status: 'SUSPENDED' });
      expectDenied(await fleet(manager.token), 403, 'RBAC_MEMBERSHIP_INACTIVE', 'suspended');
      await update({ status: 'ACTIVE' });
      await prisma.tvdeOperator.update({
        where: { id: operator.id },
        data: { status: 'SUSPENDED' },
      });
      expectDenied(await fleet(manager.token), 403, 'RBAC_OPERATOR_INACTIVE', 'operator');
    });

    // ── Layer 4 ────────────────────────────────────────────────────────────────
    await test('layer 4: the resolver decides for users, the permission for staff', async () => {
      const root = probeServer.url;
      const customer = await account('CUSTOMER');
      const get = (token: string, path: string) => call('GET', path, { root, token });
      expectDenied(await get(customer.token, '/things/a'), 403, 'RBAC_RESOURCE_FORBIDDEN', 'not mine');
      owned.add(`${customer.user.id}:a`);
      assert.equal((await get(customer.token, '/things/a')).status, 200);
      expectDenied(await get(customer.token, '/hidden/a'), 404, 'NOT_FOUND', 'hidden');
      const admin = await account('ADMIN');
      expectDenied(await get(admin.token, '/things/a'), 403, 'RBAC_PERMISSION_DENIED', 'admin');
      await grantAdminPermissions(admin.user.id, ['admin:user:view']);
      assert.equal((await get(admin.token, '/things/a')).status, 200);
    });

    await test('a wrong route declaration stops the start-up', () => {
      assert.throws(() => protect({ roles: ['CUSTOMER'] } as never), /ownership/);
      assert.throws(() => protect({ roles: ['ADMIN'], ownership: 'NONE' }), /permission code/);
      assert.throws(
        () => protect({ roles: ['CUSTOMER'], permission: 'admin:user:view', ownership: 'NONE' }),
        /no administrator/,
      );
      assert.throws(() => protect({ roles: [], ownership: 'NONE' }), /role/);
      assert.throws(() => requireAdminPermission('admin:typo:view'));
    });

    console.log(`\n${passed} passed`);
  } finally {
    server.close();
    probeServer.server.close();
    await prisma.operatorMember.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
    await prisma.userPermission.deleteMany({ where: { userId: { in: userIds } } });
  }
}

main()
  .then(async () => {
    await prisma.$disconnect();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect();
    process.exit(1);
  });
