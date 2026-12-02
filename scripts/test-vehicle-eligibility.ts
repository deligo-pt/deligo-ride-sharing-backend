/**
 * Which vehicles may be used for dispatch. (The rules themselves live in
 * src/modules/driver/eligibility.service.ts; test:driver-eligibility covers them one by one.)
 *
 *  - A vehicle that is not APPROVED is never dispatchable (search, request dispatch, accept).
 *  - A driver's self-registered vehicle has no Operator. It does not grant ride eligibility in
 *    production: the vehicle must also belong to an APPROVED Operator
 *    (config.dispatch.requireApprovedOperator).
 *  - Operator-less legacy vehicles stay in the database and stay readable.
 *  - A vehicle can only be added to an APPROVED Operator, and a driver cannot edit a vehicle that
 *    an Operator manages.
 *  - Assignment history is kept.
 *
 * Needs a LOCAL database and Redis, NODE_ENV=development and `pnpm run seed:dev`.
 * Run `LOCAL_TEST_BYPASS_OPERATOR_RULES=true npm run test:vehicle-eligibility` (lenient, local only) and
 * `npm run test:vehicle-eligibility` (strict, the default and what production runs).
 * It removes what it creates.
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

interface Res {
  status: number;
  body: { message?: string; data?: any };
}

const RUN = crypto.randomBytes(3).toString('hex');
const PASSWORD = 'Test@12345';
const STRICT = config.dispatch.requireApprovedOperator;
const DOC_URL = 'https://files.example.test/doc.pdf';
const PICKUP = { lat: 38.7742, lng: -9.1342 };
const DROPOFF = { lat: 38.7678, lng: -9.099 };
let passed = 0;

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`✅ ${name}`);
};

async function run(): Promise<void> {
  console.log(
    `Mode: ${STRICT ? 'STRICT (approved Operator required)' : 'lenient (LOCAL_TEST_BYPASS_OPERATOR_RULES)'}\n`,
  );

  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  const call = async (
    method: string,
    path: string,
    token?: string,
    body?: unknown,
  ): Promise<Res> => {
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
    const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: (await response.json()) as Res['body'] };
  };
  const ok = (r: Res, label: string): any => {
    assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${r.body.message}`);
    return r.body.data;
  };

  const emails: string[] = [];
  const newUser = async (role: 'DRIVER' | 'ADMIN', tag: string) => {
    const email = `veh.${RUN}.${tag}@deligo.test`;
    emails.push(email);
    const user = await prisma.user.create({
      data: {
        email,
        role,
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `VE${RUN}${tag}`.toUpperCase().slice(0, 14),
      },
    });
    await prisma.account.create({
      data: {
        userId: user.id,
        provider: 'CREDENTIALS',
        providerAccountId: user.id,
        email,
        passwordHash: await bcrypt.hash(PASSWORD, 10),
      },
    });
    return { id: user.id, email };
  };
  const login = async (path: string, email: string): Promise<string> =>
    ok(await call('POST', path, undefined, { email, password: PASSWORD }), 'login').tokens
      .accessToken;

  /** A driver that is fully approved except for its vehicle, standing at the pickup point. */
  const newDriver = async (tag: string) => {
    const user = await newUser('DRIVER', tag);
    const profile = await prisma.driverProfile.create({
      data: { userId: user.id, kycStatus: 'APPROVED', isAvailable: true },
    });
    await prisma.driverDocument.create({
      data: {
        driverProfileId: profile.id,
        verificationStatus: 'APPROVED',
        drivingLicenseUrl: DOC_URL,
        // the driving licence must carry an expiry date to count (mandatory-expiry document)
        drivingLicenseExpiresAt: new Date(Date.now() + 365 * 24 * 3600 * 1000),
        nationalIdUrl: DOC_URL,
        driverSelfieUrl: DOC_URL,
        proofOfAddressUrl: DOC_URL,
        taxIdUrl: DOC_URL,
      },
    });
    const token = await login('/auth/driver/login', user.email);
    ok(await call('PATCH', '/rides/location', token, PICKUP), 'location');
    return { ...user, profileId: profile.id, token };
  };

  const admin = await newUser('ADMIN', 'adm');
  const adminToken = await login('/auth/admin/login', admin.email);

  const vehicleBody = (plate: string) => ({
    vehicleClass: 'ECONOMY',
    vehicleType: 'Hatchback',
    brand: 'VW',
    model: 'Polo',
    year: 2021,
    color: 'Red',
    licensePlate: plate,
  });
  const plates: string[] = [];
  const plate = (tag: string): string => {
    const p = `VE-${RUN}-${tag}`.toUpperCase();
    plates.push(p);
    return p;
  };

  const approve = (vehicleId: string): Promise<Res> =>
    call('PATCH', `/vehicles/${vehicleId}/review`, adminToken, { approvalStatus: 'APPROVED' });

  const customers: string[] = [];
  /** Requests a Hatchback ride and reports whether this driver was dispatched and whether accepting works. */
  const probe = async (driver: { id: string; token: string }) => {
    const email = `veh.${RUN}.c${customers.length}@deligo.test`;
    customers.push(email);
    await redis.del(`otp:cooldown:${email}`, `otp:hourly:${email}`);
    const session = ok(
      await call('POST', '/auth/customer/request-otp', undefined, { email }),
      'otp',
    );
    const token = ok(
      await call('POST', '/auth/customer/verify-otp', undefined, {
        authSessionId: session.authSessionId,
        email,
        otp: '123456',
      }),
      'verify',
    ).tokens.accessToken as string;
    const route = {
      pickupLat: PICKUP.lat,
      pickupLng: PICKUP.lng,
      dropoffLat: DROPOFF.lat,
      dropoffLng: DROPOFF.lng,
    };
    const [quote] = ok(
      await call('POST', '/rides/estimate', token, { ...route, vehicleType: 'Hatchback' }),
      'estimate',
    );
    const { ride, dispatchedDriverIds } = ok(
      await call('POST', '/rides/request', token, {
        ...route,
        pickupAddress: 'A',
        dropoffAddress: 'B',
        vehicleType: 'Hatchback',
        estimatedFare: quote.grandTotal,
      }),
      'request',
    );
    const found = ok(
      await call('POST', '/rides/search', token, { pickupLat: PICKUP.lat, pickupLng: PICKUP.lng }),
      'search',
    ) as { userId: string }[];
    const accept = await call('PATCH', `/rides/${ride.id}/accept`, driver.token);
    // leave nothing behind: cancel whatever this probe left open
    await call('POST', `/rides/${ride.id}/cancel`, token, { reason: 'eligibility probe' });
    await prisma.driverProfile.updateMany({
      where: { userId: driver.id },
      data: { isAvailable: true },
    });
    return {
      dispatched: (dispatchedDriverIds as string[]).includes(driver.id),
      searchable: found.some((d) => d.userId === driver.id),
      acceptStatus: accept.status,
    };
  };

  const expectIneligible = (r: Awaited<ReturnType<typeof probe>>, why: string): void => {
    assert.equal(r.dispatched, false, `${why}: must not be dispatched`);
    assert.equal(r.searchable, false, `${why}: must not be found by search`);
    assert.equal(r.acceptStatus, 403, `${why}: accept must be refused`);
  };
  const expectEligible = (r: Awaited<ReturnType<typeof probe>>, why: string): void => {
    assert.equal(r.dispatched, true, `${why}: must be dispatched`);
    assert.equal(r.searchable, true, `${why}: must be found by search`);
    assert.equal(r.acceptStatus, 200, `${why}: accept must work`);
  };

  // ----------------------------------------------------------------------------- unapproved
  const d1 = await newDriver('d1');

  await test('a driver with no vehicle at all cannot be dispatched or accept a ride', async () => {
    expectIneligible(await probe(d1), 'no vehicle');
  });

  let v1 = '';
  await test('self-registration creates an unaffiliated PENDING_REVIEW vehicle that grants no eligibility', async () => {
    const vehicle = ok(
      await call('POST', '/vehicles', d1.token, vehicleBody(plate('v1'))),
      'register',
    );
    v1 = vehicle.id;
    assert.equal(vehicle.approvalStatus, 'PENDING_REVIEW');
    assert.equal(vehicle.tvdeOperatorId, null);
    expectIneligible(await probe(d1), 'self-registered, unapproved');
  });

  await test('REJECTED and SUSPENDED vehicles are not dispatchable', async () => {
    for (const approvalStatus of ['REJECTED', 'SUSPENDED']) {
      await prisma.vehicle.update({
        where: { id: v1 },
        data: { approvalStatus: approvalStatus as 'REJECTED' },
      });
      expectIneligible(await probe(d1), approvalStatus);
    }
    await prisma.vehicle.update({ where: { id: v1 }, data: { approvalStatus: 'PENDING_REVIEW' } });
  });

  // ----------------------------------------------------------------------------- operator-less
  await test(
    STRICT
      ? 'STRICT: an APPROVED but operator-less vehicle is still not dispatchable (no production eligibility)'
      : 'lenient (explicit local-test bypass): an APPROVED operator-less vehicle is dispatchable',
    async () => {
      ok(await approve(v1), 'approve');
      const result = await probe(d1);
      if (STRICT) expectIneligible(result, 'approved but operator-less');
      else expectEligible(result, 'approved operator-less (bypass)');
    },
  );

  await test('operator-less legacy vehicles stay readable and listed', async () => {
    const mine = ok(await call('GET', '/vehicles/me', d1.token), 'me');
    assert.equal(mine.tvdeOperatorId, null);
    const all = ok(await call('GET', '/vehicles', adminToken), 'list') as { id: string }[];
    assert.ok(all.some((v) => v.id === v1));
    assert.equal(await prisma.vehicle.count({ where: { id: v1, tvdeOperatorId: null } }), 1);
  });

  // ----------------------------------------------------------------------------- operators
  const opUser = await newUser('DRIVER', 'opowner'); // any user row works as the Operator's owner here
  const operator = await prisma.tvdeOperator.create({
    data: { userId: opUser.id, status: 'APPROVED', tradingName: 'Ok Operator' },
  });

  await test('attaching the vehicle to an APPROVED Operator makes the driver eligible in every mode', async () => {
    await prisma.vehicle.update({ where: { id: v1 }, data: { tvdeOperatorId: operator.id } });
    // Since Sprint 2 the driver must also be associated with that Operator (central eligibility
    // service); the association itself is covered by test:driver-eligibility.
    await prisma.driverOperatorAssociation.create({
      data: {
        driverProfileId: d1.profileId,
        tvdeOperatorId: operator.id,
        status: 'ACTIVE',
        initiatedBy: 'DRIVER',
        driverConsentAt: new Date(),
        operatorApprovedAt: new Date(),
        activatedAt: new Date(),
      },
    });
    expectEligible(await probe(d1), 'approved vehicle of an approved Operator');
  });

  await test('a suspended Operator takes its vehicles out of dispatch (strict mode)', async () => {
    await prisma.tvdeOperator.update({ where: { id: operator.id }, data: { status: 'SUSPENDED' } });
    const result = await probe(d1);
    if (STRICT) expectIneligible(result, 'suspended Operator');
    else expectEligible(result, 'the bypass ignores the Operator');
    await prisma.tvdeOperator.update({ where: { id: operator.id }, data: { status: 'APPROVED' } });
  });

  await test('a driver cannot edit a vehicle that an Operator manages', async () => {
    assert.equal((await call('PATCH', '/vehicles', d1.token, { color: 'Black' })).status, 403);
    assert.equal((await call('POST', '/vehicles/photos', d1.token, { photos: [] })).status, 422);
    expectEligible(await probe(d1), 'still approved after the refused edit');
  });

  await test('editing an unaffiliated vehicle sends it back to review, so it stops being dispatchable', async () => {
    const d2 = await newDriver('d2');
    const vehicle = ok(
      await call('POST', '/vehicles', d2.token, vehicleBody(plate('v2'))),
      'register',
    );
    ok(await approve(vehicle.id), 'approve');
    await prisma.vehicle.update({
      where: { id: vehicle.id },
      data: { tvdeOperatorId: operator.id },
    });
    await prisma.vehicle.update({ where: { id: vehicle.id }, data: { tvdeOperatorId: null } });
    ok(await call('PATCH', '/vehicles', d2.token, { color: 'Green' }), 'edit');
    expectIneligible(await probe(d2), 'edited, back in review');
  });

  // ----------------------------------------------------------------------------- creation rules
  await test('a vehicle can only be created under an APPROVED Operator', async () => {
    const d3 = await newDriver('d3');
    const pending = await prisma.tvdeOperator.create({
      data: {
        userId: (await newUser('DRIVER', 'op2owner')).id,
        status: 'DRAFT',
        tradingName: 'Draft',
      },
    });
    await prisma.driverOperatorAssociation.create({
      data: {
        driverProfileId: d3.profileId,
        tvdeOperatorId: pending.id,
        status: 'ACTIVE',
        initiatedBy: 'DRIVER',
        driverConsentAt: new Date(),
        operatorApprovedAt: new Date(),
        activatedAt: new Date(),
      },
    });
    assert.equal((await call('POST', '/vehicles', d3.token, vehicleBody(plate('v3')))).status, 403);
    assert.equal(await prisma.vehicle.count({ where: { licensePlate: plate('v3-none') } }), 0);

    await prisma.tvdeOperator.update({ where: { id: pending.id }, data: { status: 'APPROVED' } });
    const vehicle = ok(
      await call('POST', '/vehicles', d3.token, vehicleBody(plate('v3b'))),
      'register',
    );
    assert.equal(vehicle.tvdeOperatorId, pending.id);
    assert.equal(
      vehicle.approvalStatus,
      'PENDING_REVIEW',
      'even under an approved Operator it starts unapproved',
    );
    expectIneligible(await probe(d3), 'new Operator vehicle before approval');
    ok(await approve(vehicle.id), 'approve');
    expectEligible(await probe(d3), 'approved vehicle of an approved Operator');
  });

  // ----------------------------------------------------------------------------- history
  await test('assignment history is preserved when a driver changes vehicle', async () => {
    const before = await prisma.driverVehicleAssignment.findMany({
      where: { driverProfileId: d1.profileId },
    });
    assert.equal(before.length, 1);
    await prisma.driverVehicleAssignment.update({
      where: { id: before[0].id },
      data: { status: 'TERMINATED', terminatedAt: new Date(), terminationReason: 'vehicle swap' },
    });
    expectIneligible(await probe(d1), 'terminated assignment');

    const second = ok(
      await call('POST', '/vehicles', d1.token, vehicleBody(plate('v1b'))),
      'register another',
    );
    const after = await prisma.driverVehicleAssignment.findMany({
      where: { driverProfileId: d1.profileId },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      after.map((a) => [a.status, a.vehicleId]),
      [
        ['TERMINATED', v1],
        ['ACTIVE', second.id],
      ],
    );
    assert.ok(
      await prisma.vehicle.findUnique({ where: { id: v1 } }),
      'the old vehicle still exists',
    );
    assert.equal(after[0].terminationReason, 'vehicle swap');
  });

  assert.equal(network.blockedPosts, 0);
  console.log(
    `\n${passed} vehicle eligibility tests passed (${STRICT ? 'strict' : 'lenient'} mode)`,
  );

  // cleanup
  const users = await prisma.user.findMany({
    where: { email: { contains: `veh.${RUN}.` } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  await prisma.ride.deleteMany({ where: { customerProfile: { userId: { in: ids } } } });
  await prisma.driverOperatorAssociation.deleteMany({
    where: { driverProfile: { userId: { in: ids } } },
  });
  await prisma.driverVehicleAssignment.deleteMany({
    where: { driverProfile: { userId: { in: ids } } },
  });
  await prisma.vehicle.deleteMany({ where: { licensePlate: { in: plates } } });
  await prisma.tvdeOperatorDocument.deleteMany({ where: { operator: { userId: { in: ids } } } });
  await prisma.tvdeOperator.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  server.close();
  await prisma.$disconnect();
  redis.disconnect();
  // The BullMQ queue opened by the app keeps Node alive, so end the run explicitly.
  process.exit(0);
}

run().catch((err) => {
  console.error('❌ Vehicle eligibility tests failed:', err);
  process.exit(1);
});
