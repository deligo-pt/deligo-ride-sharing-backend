// Local-only guard first: a throwaway local database and a local Redis (DB 14). Run it with
// `npm run test:operator-multiplicity`.
import './helpers/isolated-redis-db';
import './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Router } from 'express';
import jwt from 'jsonwebtoken';
import type { FleetManagerPermission, User as UserRow, UserRole } from '@prisma/client';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { config } from '../src/config';
import { moduleRoutes } from '../src/routes';
import { canAccessRideRoom } from '../src/modules/ride/ride.access';
import { fleetManagerRideRouter } from '../src/modules/ride/fleet-manager-ride.route';
import { operatorAssociationRouter } from '../src/modules/association/association.route';
import { operatorAssignmentRouter } from '../src/modules/assignment/assignment.route';
import { operatorVehicleRouter } from '../src/modules/vehicle/vehicle.route';
import { operatorEligibilityRouter } from '../src/modules/eligibility/eligibility.route';
import { runner } from './helpers/kyc-fixtures';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/** M7 - a Fleet Manager of several Operators (ADR-014), and the one-live-link invariants. */

const { section, test: run, finish } = runner();
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  await run(name, body);
};

const RUN = crypto.randomBytes(4).toString('hex');
let counter = 0;
let base = '';

const makeUser = async (role: UserRole): Promise<User> => {
  counter += 1;
  return prisma.user.create({
    data: {
      email: `m7-${RUN}-${counter}@deligo.test`,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `M7${RUN}${counter}`.toUpperCase(),
    },
  });
};

const tokenFor = async (user: User): Promise<string> => {
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
      // An administrator's session is only accepted once its second factor has been checked.
      mfaVerifiedAt: new Date(),
    },
  });
  return jwt.sign(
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
};

const call = async (
  method: string,
  path: string,
  token: string,
  operatorId?: string,
): Promise<{ status: number; code?: string; data: any; text: string }> => {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(operatorId ? { 'x-operator-id': operatorId } : {}),
      ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
    },
    body: method === 'GET' ? undefined : '{}',
  });
  const text = await res.text();
  const json = (text ? JSON.parse(text) : {}) as { code?: string; data?: unknown };
  return { status: res.status, code: json.code, data: json.data, text };
};

const mustBe = (
  res: { status: number; code?: string; text: string },
  status: number,
  code?: string,
): void => {
  assert.equal(res.status, status, res.text.slice(0, 400));
  if (code) assert.equal(res.code, code, res.text.slice(0, 400));
};

const makeOperator = async () => {
  const owner = await makeUser('TVDE_OPERATOR');
  const operator = await prisma.tvdeOperator.create({
    data: { userId: owner.id, status: 'APPROVED' },
  });
  return { owner, id: operator.id };
};

const join = (userId: string, tvdeOperatorId: string, permissions: FleetManagerPermission[] = []) =>
  prisma.operatorMember.create({
    data: { userId, tvdeOperatorId, status: 'ACTIVE', activatedAt: new Date(), permissions },
  });

const makeVehicle = (tvdeOperatorId: string) =>
  prisma.vehicle.create({
    data: {
      tvdeOperatorId,
      vehicleClass: 'ECONOMY',
      vehicleType: 'Sedan',
      brand: 'Renault',
      model: 'Zoe',
      year: 2024,
      color: 'White',
      licensePlate: `M7${crypto.randomBytes(3).toString('hex')}`.toUpperCase(),
    },
  });

const makeDriver = async () => {
  const user = await makeUser('DRIVER');
  return prisma.driverProfile.create({ data: { userId: user.id } });
};

const makeRide = async (operatorId: string) => {
  const user = await makeUser('CUSTOMER');
  const customer =
    (await prisma.customerProfile.findUnique({ where: { userId: user.id } })) ??
    (await prisma.customerProfile.create({ data: { userId: user.id } }));
  return prisma.ride.create({
    data: {
      rideReference: `RIDE-M7-${crypto.randomBytes(6).toString('hex')}`,
      customerId: customer.id,
      operatorId,
      status: 'COMPLETED',
      pickupAddress: 'Praça do Comércio',
      pickupLatitude: 38.7075,
      pickupLongitude: -9.1364,
      dropoffAddress: 'Parque das Nações',
      dropoffLatitude: 38.7633,
      dropoffLongitude: -9.095,
      estimatedFare: 12,
    },
  });
};

const uniqueViolation = (err: { code?: string }): boolean => err.code === 'P2002';

async function main(): Promise<void> {
  const server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const a = await makeOperator();
  const b = await makeOperator();
  const stranger = await makeOperator();
  const both = await makeUser('FLEET_MANAGER');
  const bothToken = await tokenFor(both);
  const everything: FleetManagerPermission[] = ['VEHICLE_VIEW', 'DRIVER_VIEW'];
  await join(both.id, a.id, everything);
  const membershipB = await join(both.id, b.id, everything);
  const vehicleA = await makeVehicle(a.id);
  const vehicleB = await makeVehicle(b.id);
  const rideA = await makeRide(a.id);
  const rideB = await makeRide(b.id);

  section('Memberships (ADR-014)');

  await test('one User manages several Operators, once each', async () => {
    assert.equal(await prisma.operatorMember.count({ where: { userId: both.id } }), 2);
    await assert.rejects(join(both.id, a.id), uniqueViolation);
    const other = await makeUser('FLEET_MANAGER');
    const first = await join(other.id, a.id);
    await prisma.operatorMember.update({ where: { id: first.id }, data: { status: 'REMOVED' } });
    await join(other.id, a.id);
  });

  await test('a Fleet Manager of one Operator need not name it', async () => {
    const one = await makeUser('FLEET_MANAGER');
    await join(one.id, a.id, everything);
    const token = await tokenFor(one);
    const list = await call('GET', '/operator/vehicles', token);
    mustBe(list, 200);
    assert.ok(list.text.includes(vehicleA.id) && !list.text.includes(vehicleB.id));
  });

  await test('a manager of two lists both Operators without naming one', async () => {
    const res = await call('GET', '/fleet-manager/memberships', bothToken);
    mustBe(res, 200);
    const items = res.data as {
      memberId: string;
      operatorId: string;
      status: string;
      permissions: string[];
      operator: { status: string };
    }[];
    assert.deepEqual(items.map((item) => item.operatorId).sort(), [a.id, b.id].sort());
    for (const item of items) {
      assert.equal(item.status, 'ACTIVE');
      assert.equal(item.operator.status, 'APPROVED');
      assert.deepEqual(item.permissions, everything);
      // Each listed id is one the scoped routes accept.
      mustBe(await call('GET', '/operator/vehicles', bothToken, item.operatorId), 200);
    }
    assert.equal(items.find((item) => item.operatorId === b.id)!.memberId, membershipB.id);
    // It is not scoped: a header, even a stale one, changes nothing.
    mustBe(await call('GET', '/fleet-manager/memberships', bothToken, stranger.id), 200);
  });

  await test('only a Fleet Manager reads the list, and only their own', async () => {
    mustBe(
      await call('GET', '/fleet-manager/memberships', await tokenFor(a.owner)),
      403,
      'RBAC_ROLE_FORBIDDEN',
    );
    mustBe(await call('GET', '/fleet-manager/memberships', 'not-a-token'), 401);
    const none = await call(
      'GET',
      '/fleet-manager/memberships',
      await tokenFor(await makeUser('FLEET_MANAGER')),
    );
    mustBe(none, 200);
    assert.deepEqual(none.data, []);
  });

  section('Explicit scope (Authentication spec 6.4)');

  const routers: Router[] = [
    operatorVehicleRouter,
    operatorAssignmentRouter,
    operatorEligibilityRouter,
    operatorAssociationRouter,
    fleetManagerRideRouter,
  ];

  await test('no Fleet Manager route picks an Operator for a manager of two', async () => {
    let scoped = 0;
    for (const router of routers) {
      const mount = moduleRoutes.find((entry) => entry.route === router)!;
      for (const layer of router.stack) {
        const route = layer.route as { path: string; methods: Record<string, boolean> } | undefined;
        if (!route) continue;
        for (const method of Object.keys(route.methods)) {
          const path: string = `${mount.path}${route.path === '/' ? '' : route.path}`.replace(
            /:\w+/g,
            () => crypto.randomUUID(),
          );
          const limits = await redis.keys('rl:*');
          if (limits.length > 0) await redis.del(...limits);
          const res = await call(method.toUpperCase(), path, bothToken);
          if (res.status === 403 && res.code === 'RBAC_ROLE_FORBIDDEN') continue;
          assert.equal(
            `${res.status} ${res.code}`,
            '400 RBAC_OPERATOR_SCOPE_REQUIRED',
            `${method.toUpperCase()} ${path}: ${res.text.slice(0, 200)}`,
          );
          scoped += 1;
        }
      }
    }
    assert.ok(scoped >= 35, `only ${scoped} Fleet Manager routes were checked`);
    console.log(`   ${scoped} routes require the Operator to be named`);
  });

  await test('the named Operator, and only it, is what the request sees', async () => {
    for (const [operator, own, other] of [
      [a, vehicleA, vehicleB],
      [b, vehicleB, vehicleA],
    ] as const) {
      const list = await call('GET', '/operator/vehicles', bothToken, operator.id);
      mustBe(list, 200);
      assert.ok(list.text.includes(own.id) && !list.text.includes(other.id), list.text);
      mustBe(await call('GET', `/operator/vehicles/${own.id}`, bothToken, operator.id), 200);
      mustBe(await call('GET', `/operator/vehicles/${other.id}`, bothToken, operator.id), 404);
    }
    const rides = await call('GET', '/fleet-manager/rides', bothToken, b.id);
    mustBe(rides, 200);
    assert.ok(rides.text.includes(rideB.id) && !rides.text.includes(rideA.id), rides.text);
    mustBe(await call('GET', `/fleet-manager/rides/${rideA.id}`, bothToken, a.id), 200);
    assert.notEqual(
      (await call('GET', `/fleet-manager/rides/${rideA.id}`, bothToken, b.id)).status,
      200,
    );
  });

  await test('naming an Operator one does not manage is refused', async () => {
    mustBe(
      await call('GET', '/operator/vehicles', bothToken, stranger.id),
      403,
      'RBAC_MEMBERSHIP_INACTIVE',
    );
    mustBe(
      await call('GET', `/operator/vehicles?operatorId=${b.id}`, bothToken, a.id),
      400,
      'RBAC_OPERATOR_SCOPE_CONFLICT',
    );
  });

  await test('permissions belong to the membership, not to the person', async () => {
    await prisma.operatorMember.update({
      where: { id: membershipB.id },
      data: { permissions: [] },
    });
    mustBe(await call('GET', '/operator/vehicles', bothToken, a.id), 200);
    mustBe(await call('GET', '/operator/vehicles', bothToken, b.id), 403);
    mustBe(await call('GET', '/fleet-manager/rides', bothToken, b.id), 403);
    await prisma.operatorMember.update({
      where: { id: membershipB.id },
      data: { permissions: everything },
    });
  });

  await test('a socket room follows the ride’s own Operator', async () => {
    const actor = { id: both.id, role: 'FLEET_MANAGER' };
    assert.equal(await canAccessRideRoom(actor, rideA.id), true);
    assert.equal(await canAccessRideRoom(actor, rideB.id), true);
    const foreign = await makeRide(stranger.id);
    assert.equal(await canAccessRideRoom(actor, foreign.id), false);
  });

  await test('a suspended membership leaves the other one working on its own', async () => {
    await prisma.operatorMember.update({
      where: { id: membershipB.id },
      data: { status: 'SUSPENDED' },
    });
    mustBe(await call('GET', '/operator/vehicles', bothToken), 200);
    const listed = await call('GET', '/fleet-manager/memberships', bothToken);
    assert.deepEqual(
      (listed.data as { operatorId: string }[]).map((item) => item.operatorId),
      [a.id],
    );
    mustBe(
      await call('GET', '/operator/vehicles', bothToken, b.id),
      403,
      'RBAC_MEMBERSHIP_INACTIVE',
    );
  });

  section('One live link per Driver and per Vehicle (ADR-014)');

  await test('a Driver has one live association', async () => {
    const driver = await makeDriver();
    const link = (tvdeOperatorId: string) =>
      prisma.driverOperatorAssociation.create({
        data: {
          driverProfileId: driver.id,
          tvdeOperatorId,
          status: 'ACTIVE',
          initiatedBy: 'OPERATOR',
          driverConsentAt: new Date(),
          operatorApprovedAt: new Date(),
        },
      });
    await link(a.id);
    await assert.rejects(link(b.id), uniqueViolation);
  });

  await test('a Driver has one live Vehicle, and a Vehicle one live Driver', async () => {
    const [first, second] = [await makeDriver(), await makeDriver()];
    const spare = await makeVehicle(a.id);
    const assign = (driverProfileId: string, vehicleId: string) =>
      prisma.driverVehicleAssignment.create({
        data: { driverProfileId, vehicleId, tvdeOperatorId: a.id, status: 'ACTIVE' },
      });
    await assign(first.id, vehicleA.id);
    await assert.rejects(assign(first.id, spare.id), uniqueViolation);
    await assert.rejects(assign(second.id, vehicleA.id), uniqueViolation);
    await assign(second.id, spare.id);
  });

  server.close();
  process.exit(finish());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
