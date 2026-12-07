/**
 * Part 7 vehicle dispatch eligibility integration suite.
 *
 * This replaces the pre-Part-7 script that created vehicles through Driver routes. Vehicle
 * management is now Operator/Fleet Manager only, so this suite sets up approved Operators and
 * vehicles directly and verifies the authoritative dispatch behaviour:
 *
 *  - no vehicle assignment is ineligible;
 *  - PENDING_REVIEW, REJECTED, SUSPENDED, DEACTIVATED and EXPIRED vehicles are ineligible;
 *  - an approved, verified, unexpired vehicle of the Driver's Operator is eligible;
 *  - rejected, pending and expired current documents block dispatch;
 *  - the removed Driver vehicle mutation routes are gone;
 *  - assignment history is preserved when a Driver changes vehicle.
 *
 * Needs a LOCAL database and Redis, NODE_ENV=development and `npm run seed:dev` (for pricing/rules).
 * Run `npm run test:vehicle-eligibility`.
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
import { EligibilityService } from '../src/modules/driver/eligibility.service';

interface Res {
  status: number;
  body: { message?: string; data?: any };
}

interface VehicleSpec {
  status?: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'SUSPENDED' | 'DEACTIVATED';
  documentStatus?: 'VERIFIED' | 'SUBMITTED' | 'UNDER_REVIEW' | 'REJECTED' | 'EXPIRED';
  documentExpiry?: Date;
}

const RUN = crypto.randomBytes(3).toString('hex');
const PASSWORD = 'Test@12345';
const STRICT = config.dispatch.requireApprovedOperator;
const DOC_URL = 'http://localhost:9001/deligo-ride-sharing/vehicle-documents/doc.pdf';
const FUTURE = new Date(Date.now() + 365 * 86_400_000);
const PAST = new Date(Date.now() - 86_400_000);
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

  const userIds: string[] = [];
  const profileIds: string[] = [];
  const operatorIds: string[] = [];
  const vehicleIds: string[] = [];
  const plates: string[] = [];

  const newUser = async (role: 'DRIVER' | 'TVDE_OPERATOR', tag: string) => {
    const email = `veh7.${RUN}.${tag}@deligo.test`;
    const user = await prisma.user.create({
      data: {
        email,
        role,
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `V7${RUN}${tag}`.toUpperCase().slice(0, 14),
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
    userIds.push(user.id);
    return { id: user.id, email };
  };

  const newOperator = async (tag: string) => {
    const owner = await newUser('TVDE_OPERATOR', `op-${tag}`);
    const operator = await prisma.tvdeOperator.create({
      data: {
        userId: owner.id,
        tradingName: `Vehicle Eligibility ${tag} ${RUN}`,
        imtLicenceNumber: `VE7-IMT-${RUN}-${tag}`,
        licenceExpiresAt: FUTURE,
        status: 'APPROVED',
        submittedAt: new Date(),
      },
    });
    operatorIds.push(operator.id);
    return operator;
  };

  const login = async (path: string, email: string): Promise<string> =>
    ok(await call('POST', path, undefined, { email, password: PASSWORD }), 'login').tokens
      .accessToken;

  const newDriver = async (tag: string, operatorId: string, withAssociation = true) => {
    const user = await newUser('DRIVER', tag);
    const profile = await prisma.driverProfile.create({
      data: {
        userId: user.id,
        kycStatus: 'APPROVED',
        licenseNumber: `VE7-DL-${RUN}-${tag}`,
        licenseExpiresAt: FUTURE,
        isAvailable: true,
      },
    });
    profileIds.push(profile.id);
    await prisma.driverDocument.create({
      data: {
        driverProfileId: profile.id,
        verificationStatus: 'APPROVED',
        drivingLicenseUrl: DOC_URL,
        drivingLicenseExpiresAt: FUTURE,
        nationalIdUrl: DOC_URL,
        nationalIdExpiresAt: FUTURE,
        driverSelfieUrl: DOC_URL,
        proofOfAddressUrl: DOC_URL,
        proofOfAddressExpiresAt: FUTURE,
        taxIdUrl: DOC_URL,
        taxIdExpiresAt: FUTURE,
      },
    });

    if (withAssociation) {
      await prisma.driverOperatorAssociation.create({
        data: {
          driverProfileId: profile.id,
          tvdeOperatorId: operatorId,
          status: 'ACTIVE',
          initiatedBy: 'OPERATOR',
          driverConsentAt: new Date(),
          operatorApprovedAt: new Date(),
          activatedAt: new Date(),
        },
      });
    }

    const token = await login('/auth/driver/login', user.email);
    ok(await call('PATCH', '/rides/location', token, PICKUP), 'location');
    return { ...user, profileId: profile.id, token };
  };

  const newVehicle = async (
    driver: { id: string; profileId: string },
    operatorId: string | null,
    spec: VehicleSpec = {},
  ) => {
    const tag = `${vehicleIds.length + 1}`;
    const plate = `VE7-${RUN}-${tag}`.toUpperCase();
    plates.push(plate);
    const documentStatus = spec.documentStatus ?? 'VERIFIED';
    const documentExpiry = spec.documentExpiry ?? FUTURE;

    const vehicle = await prisma.vehicle.create({
      data: {
        tvdeOperatorId: operatorId,
        vehicleClass: 'ECONOMY',
        vehicleType: 'Hatchback',
        brand: 'VW',
        model: 'Polo',
        year: 2021,
        color: 'Red',
        licensePlate: plate,
        capacity: 4,
        approvalStatus: spec.status ?? 'APPROVED',
        registrationNumber: `REG-${RUN}-${tag}`,
        registrationAuthority: 'IMT',
        registrationDate: new Date(),
        registrationDocumentUrl: DOC_URL,
        registrationExpiryDate: FUTURE,
        insuranceProvider: 'Eligibility Seguros',
        insurancePolicyNumber: `POL-${RUN}-${tag}`,
        insuranceStartDate: new Date(),
        insuranceDocumentUrl: DOC_URL,
        insuranceExpiryDate: FUTURE,
        inspectionType: 'PERIODIC',
        inspectionDate: new Date(),
        inspectionDocumentUrl: DOC_URL,
        inspectionExpiryDate: FUTURE,
        approvedAt: spec.status === 'APPROVED' ? new Date() : null,
      },
    });
    vehicleIds.push(vehicle.id);

    const categories = [
      'VEHICLE_REGISTRATION_CERTIFICATE',
      'INSURANCE_CERTIFICATE',
      'PERIODIC_INSPECTION_CERTIFICATE',
    ] as const;

    for (const category of categories) {
      await prisma.vehicleDocument.create({
        data: {
          vehicleId: vehicle.id,
          category,
          fileUrl: DOC_URL,
          expiresAt: documentExpiry,
          version: 1,
          isCurrent: true,
          status: documentStatus,
          uploadedById: driver.id,
        },
      });
    }

    await prisma.driverVehicleAssignment.create({
      data: {
        driverProfileId: driver.profileId,
        vehicleId: vehicle.id,
        status: 'ACTIVE',
        activatedAt: new Date(),
      },
    });

    return vehicle;
  };

  const reasonCodes = async (driverUserId: string): Promise<string[]> =>
    (await EligibilityService.evaluateOne(prisma, driverUserId)).reasons.map(
      (entry) => entry.code,
    );

  const probe = async (driver: { id: string; token: string }) => {
    const email = `veh7.${RUN}.c${crypto.randomBytes(3).toString('hex')}@deligo.test`;
    await redis.del(`otp:cooldown:${email}`, `otp:hourly:${email}`);
    const session = ok(
      await call('POST', '/auth/customer/request-otp', undefined, { email }),
      'otp',
    );
    const customerToken = ok(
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
      await call('POST', '/rides/estimate', customerToken, {
        ...route,
        vehicleType: 'Hatchback',
      }),
      'estimate',
    );
    const { ride, dispatchedDriverIds } = ok(
      await call('POST', '/rides/request', customerToken, {
        ...route,
        pickupAddress: 'A',
        dropoffAddress: 'B',
        vehicleType: 'Hatchback',
        estimatedFare: quote.grandTotal,
      }),
      'request',
    );
    const found = ok(
      await call('POST', '/rides/search', customerToken, {
        pickupLat: PICKUP.lat,
        pickupLng: PICKUP.lng,
      }),
      'search',
    ) as { userId: string }[];
    const accept = await call('PATCH', `/rides/${ride.id}/accept`, driver.token);
    await call('POST', `/rides/${ride.id}/cancel`, customerToken, { reason: 'eligibility probe' });
    await prisma.driverProfile.updateMany({
      where: { userId: driver.id },
      data: { isAvailable: true },
    });
    return {
      dispatched: (dispatchedDriverIds as string[]).includes(driver.id),
      searchable: found.some((entry) => entry.userId === driver.id),
      acceptStatus: accept.status,
    };
  };

  const expectIneligible = (result: Awaited<ReturnType<typeof probe>>, why: string): void => {
    assert.equal(result.dispatched, false, `${why}: must not be dispatched`);
    assert.equal(result.searchable, false, `${why}: must not be found by search`);
    assert.equal(result.acceptStatus, 403, `${why}: accept must be refused`);
  };
  const expectEligible = (result: Awaited<ReturnType<typeof probe>>, why: string): void => {
    assert.equal(result.dispatched, true, `${why}: must be dispatched`);
    assert.equal(result.searchable, true, `${why}: must be found by search`);
    assert.equal(result.acceptStatus, 200, `${why}: accept must work`);
  };
  const hasReason = (codes: string[], code: string): void =>
    assert.ok(codes.includes(code), `Expected ${code}; got ${codes.join(', ')}`);

  try {
    const operator = await newOperator('a');
    const driver = await newDriver('d1', operator.id);

    await test('a Driver without a vehicle assignment is ineligible', async () => {
      hasReason(await reasonCodes(driver.id), 'VEHICLE_ASSIGNMENT_MISSING');
      expectIneligible(await probe(driver), 'no vehicle');
    });

    let vehicle = await newVehicle(driver, operator.id, { status: 'PENDING_REVIEW' });
    await test('a PENDING_REVIEW vehicle is not dispatchable', async () => {
      hasReason(await reasonCodes(driver.id), 'VEHICLE_NOT_APPROVED');
      expectIneligible(await probe(driver), 'pending review');
    });

    vehicle = await prisma.vehicle.update({
      where: { id: vehicle.id },
      data: { approvalStatus: 'APPROVED', approvedAt: new Date() },
    });
    await test('an approved vehicle with verified documents is dispatchable', async () => {
      const codes = await reasonCodes(driver.id);
      assert.equal(codes.length, 0, codes.join(', '));
      expectEligible(await probe(driver), 'approved vehicle');
    });

    await test('SUSPENDED, DEACTIVATED and EXPIRED vehicles are not dispatchable', async () => {
      for (const status of ['SUSPENDED', 'DEACTIVATED', 'EXPIRED'] as const) {
        await prisma.vehicle.update({ where: { id: vehicle.id }, data: { approvalStatus: status } });
        expectIneligible(await probe(driver), status);
      }
      await prisma.vehicle.update({
        where: { id: vehicle.id },
        data: { approvalStatus: 'APPROVED' },
      });
      expectEligible(await probe(driver), 'restored approved');
    });

    await test('a rejected current document blocks dispatch', async () => {
      const document = await prisma.vehicleDocument.findFirstOrThrow({
        where: { vehicleId: vehicle.id, category: 'INSURANCE_CERTIFICATE', isCurrent: true },
      });
      await prisma.vehicleDocument.update({
        where: { id: document.id },
        data: { status: 'REJECTED' },
      });
      hasReason(await reasonCodes(driver.id), 'VEHICLE_DOCUMENT_REJECTED');
      expectIneligible(await probe(driver), 'rejected document');
      await prisma.vehicleDocument.update({
        where: { id: document.id },
        data: { status: 'VERIFIED' },
      });
    });

    await test('a submitted current document blocks dispatch', async () => {
      const document = await prisma.vehicleDocument.findFirstOrThrow({
        where: { vehicleId: vehicle.id, category: 'INSURANCE_CERTIFICATE', isCurrent: true },
      });
      await prisma.vehicleDocument.update({
        where: { id: document.id },
        data: { status: 'SUBMITTED' },
      });
      hasReason(await reasonCodes(driver.id), 'VEHICLE_DOCUMENT_PENDING');
      expectIneligible(await probe(driver), 'document pending');
      await prisma.vehicleDocument.update({
        where: { id: document.id },
        data: { status: 'VERIFIED' },
      });
    });

    await test('an expired current document blocks dispatch', async () => {
      const document = await prisma.vehicleDocument.findFirstOrThrow({
        where: { vehicleId: vehicle.id, category: 'INSURANCE_CERTIFICATE', isCurrent: true },
      });
      await prisma.vehicleDocument.update({
        where: { id: document.id },
        data: { expiresAt: PAST },
      });
      hasReason(await reasonCodes(driver.id), 'VEHICLE_DOCUMENT_EXPIRED');
      expectIneligible(await probe(driver), 'document expired');
      await prisma.vehicleDocument.update({
        where: { id: document.id },
        data: { expiresAt: FUTURE },
      });
    });

    await test('the removed Driver vehicle mutation routes are not available', async () => {
      assert.equal((await call('POST', '/vehicles', driver.token, {})).status, 404);
      assert.equal((await call('PATCH', '/vehicles', driver.token, { color: 'Black' })).status, 404);
      assert.equal((await call('POST', '/vehicles/photos', driver.token, { photos: [] })).status, 404);
    });

    await test('assignment history is preserved when a Driver changes vehicle', async () => {
      const oldAssignment = await prisma.driverVehicleAssignment.findFirstOrThrow({
        where: { driverProfileId: driver.profileId, status: 'ACTIVE' },
      });
      await prisma.driverVehicleAssignment.update({
        where: { id: oldAssignment.id },
        data: {
          status: 'TERMINATED',
          terminatedAt: new Date(),
          terminationReason: 'vehicle swap',
        },
      });
      expectIneligible(await probe(driver), 'terminated assignment');

      const replacement = await newVehicle(driver, operator.id);
      const history = await prisma.driverVehicleAssignment.findMany({
        where: { driverProfileId: driver.profileId },
        orderBy: { createdAt: 'asc' },
      });
      assert.deepEqual(
        history.map((entry) => [entry.status, entry.vehicleId]),
        [
          ['TERMINATED', vehicle.id],
          ['ACTIVE', replacement.id],
        ],
      );
      assert.ok(await prisma.vehicle.findUnique({ where: { id: vehicle.id } }));
      expectEligible(await probe(driver), 'replacement vehicle');
    });

    assert.equal(network.blockedPosts, 0);
    console.log(
      `\n${passed} vehicle eligibility tests passed (${STRICT ? 'strict' : 'lenient'} mode)`,
    );
  } finally {
    await prisma.ride.deleteMany({
      where: { customerProfile: { userId: { in: userIds } } },
    });
    await prisma.driverVehicleAssignment.deleteMany({
      where: { driverProfileId: { in: profileIds } },
    });
    if (vehicleIds.length > 0) {
      await prisma.vehicleDocument.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
      await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
    }
    await prisma.driverOperatorAssociation.deleteMany({
      where: { driverProfileId: { in: profileIds } },
    });
    if (profileIds.length > 0) {
      await prisma.driverDocument.deleteMany({ where: { driverProfileId: { in: profileIds } } });
      await prisma.driverProfile.deleteMany({ where: { id: { in: profileIds } } });
    }
    if (operatorIds.length > 0) {
      await prisma.tvdeOperatorDocument.deleteMany({
        where: { operatorId: { in: operatorIds } },
      });
      await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
    }
    if (userIds.length > 0) {
      await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }

    server.close();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(0);
  }
}

run().catch((err) => {
  console.error('❌ Vehicle eligibility tests failed:', err);
  process.exit(1);
});
