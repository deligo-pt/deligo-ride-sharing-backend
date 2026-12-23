/**
 * Runs the Part 15 Real-Time Location Tracking folder of the unified Postman collection with
 * Newman against an in-process API.
 *
 * - Local throwaway database and local Redis only (guard refuses anything else).
 * - Creates isolated Part 15 fixtures (Driver online, Customer, Admin with location permissions,
 *   a Ride in tracking state and a foreign Driver for cross-Operator checks).
 * - Runs Newman, prints assertion totals, removes temp reports and fixtures.
 *
 * Run: `npm run test:postman:part15`
 */
import './helpers/local-only-env';
import './helpers/without-step-up';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { User as UserRow } from '@prisma/client';
import prisma from '../src/config/db';
import { config } from '../src/config';
import { redis } from '../src/utils/redis';
import { createApp } from '../src/app';
import { asDriverId } from '../src/types/identity';
import { DriverAvailabilityService } from '../src/utils/redis';
import { createPart13Fixtures } from './helpers/part13-fixtures';
import { grantAdminPermissions } from './helpers/admin-permissions';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join('postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join('postman', 'DeliGo-TVDE-Local.postman_environment.json');
const FOLDER = '15 - Part 15 Real-Time Location Tracking';
const TEMP_DIR = path.join(ROOT, '.tmp-part15-postman');
const TEMP_ENVIRONMENT = path.join(TEMP_DIR, 'environment.json');
const REPORT_JSON = path.join(TEMP_DIR, 'part15-newman.json');
const RUN = crypto.randomBytes(4).toString('hex');

interface EnvValue {
  key: string;
  value: string;
  type?: string;
  enabled?: boolean;
}

const template = JSON.parse(fs.readFileSync(ENVIRONMENT, 'utf8')) as { values: EnvValue[] };
const values = template.values.map((entry) => ({ ...entry }));
const setEnv = (key: string, value: string): void => {
  const existing = values.find((item) => item.key === key);
  if (existing) existing.value = value;
  else values.push({ key, value, type: 'default', enabled: true });
};

const runNewman = (): Promise<number> =>
  new Promise((resolve) => {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
    const args = [
      '--yes',
      'newman',
      'run',
      COLLECTION,
      '-e',
      TEMP_ENVIRONMENT,
      '--folder',
      FOLDER,
      '--reporters',
      'cli,json',
      '--reporter-json-export',
      REPORT_JSON,
      '--color',
      'off',
      '--timeout-request',
      '30000',
    ];
    const child = spawn('npx', args.map((arg) => `"${arg}"`), {
      cwd: ROOT,
      shell: true,
      stdio: 'inherit',
    });
    child.on('close', (code) => resolve(code ?? 1));
  });

const createUser = async (
  role: User['role'],
  label: string,
  passwordCache: { hash: string },
): Promise<User> => {
  void passwordCache;
  return prisma.user.create({
    data: {
      email: `part15.${RUN}.${label}@deligo.test`,
      phone: `+3519${crypto.randomInt(10_000_000, 99_999_999)}`,
      firstName: 'Part15',
      lastName: label,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P15${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
    },
  });
};

const tokenFor = async (user: User): Promise<string> => {
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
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
    { algorithm: 'HS256', expiresIn: 600 },
  );
};

const cleanup = async (state: {
  fixtureProfileId?: string;
  customerUserIds: string[];
  otherOperatorId?: string;
  otherDriverProfileId?: string;
  otherUserIds: string[];
  rideIds: string[];
  geofenceIds: string[];
}): Promise<void> => {
  const profileIds = [state.fixtureProfileId, state.otherDriverProfileId].filter(
    (value): value is string => Boolean(value),
  );
  if (state.rideIds.length > 0) {
    await prisma.rideTrackingSession.deleteMany({ where: { rideId: { in: state.rideIds } } });
    await prisma.ride.deleteMany({ where: { id: { in: state.rideIds } } });
  }
  if (profileIds.length > 0) {
    await prisma.driverLocationHistory.deleteMany({
      where: { driverProfileId: { in: profileIds } },
    });
    await prisma.driverLocationState.deleteMany({
      where: { driverProfileId: { in: profileIds } },
    });
    await prisma.driverLocationPreference.deleteMany({
      where: { driverProfileId: { in: profileIds } },
    });
    await prisma.locationRiskSignal.deleteMany({
      where: { driverProfileId: { in: profileIds } },
    });
  }
  if (state.geofenceIds.length > 0) {
    await prisma.geofence.deleteMany({ where: { id: { in: state.geofenceIds } } });
  }
  await prisma.auditLog.deleteMany({
    where: {
      actorId: {
        in: [...state.customerUserIds, ...state.otherUserIds],
      },
    },
  });
  await prisma.outboxEvent.deleteMany({
    where: {
      OR: [
        ...(profileIds.length > 0
          ? [{ aggregateType: 'DRIVER' as const, aggregateId: { in: profileIds } }]
          : []),
        ...(state.rideIds.length > 0
          ? [{ aggregateType: 'RIDE' as const, aggregateId: { in: state.rideIds } }]
          : []),
      ],
    },
  });
  for (const userId of state.customerUserIds) {
    await prisma.notification.deleteMany({ where: { userId } });
    await prisma.session.deleteMany({ where: { userId } });
    await prisma.customerProfile.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
  if (state.otherDriverProfileId) {
    await prisma.driverOperatorAssociation.deleteMany({
      where: { driverProfileId: state.otherDriverProfileId },
    });
    await prisma.driverProfile.deleteMany({ where: { id: state.otherDriverProfileId } });
  }
  if (state.otherOperatorId) {
    await prisma.tvdeOperator.deleteMany({ where: { id: state.otherOperatorId } });
  }
  for (const userId of state.otherUserIds) {
    await prisma.session.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
};

async function main(): Promise<number> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  setEnv('baseUrl', baseUrl);
  setEnv('serverUrl', `http://127.0.0.1:${port}`);
  setEnv('runId', RUN);
  setEnv('part15Sequence', '0');
  setEnv('part15Timestamp', '');
  setEnv('part15GeofenceId', '');

  const state: {
    fixtureProfileId?: string;
    customerUserIds: string[];
    otherOperatorId?: string;
    otherDriverProfileId?: string;
    otherUserIds: string[];
    rideIds: string[];
    geofenceIds: string[];
  } = {
    customerUserIds: [],
    otherUserIds: [],
    rideIds: [],
    geofenceIds: [],
  };
  let fixtures: Awaited<ReturnType<typeof createPart13Fixtures>> | undefined;

  try {
    fixtures = await createPart13Fixtures(prisma);
    state.fixtureProfileId = fixtures.driverProfileId;
    await prisma.driverProfile.update({
      where: { id: fixtures.driverProfileId },
      data: { isAvailable: true },
    });
    await DriverAvailabilityService.markAvailable(asDriverId(fixtures.driverProfileId));

    const driverUser = await prisma.user.findUniqueOrThrow({
      where: { email: fixtures.driverEmail },
    });
    const operatorUser = await prisma.user.findUniqueOrThrow({
      where: { email: fixtures.operatorEmail },
    });
    const fleetUser = await prisma.user.findUniqueOrThrow({
      where: { email: fixtures.fleetEmail },
    });
    // Dedicated Part 15 Admin: AdminAuditLog rows are append-only and reference the actor User,
    // so these fixture users are intentionally unique and left in the throwaway database.
    const adminUser = await createUser('ADMIN', 'admin', { hash: '' });
    await grantAdminPermissions(adminUser.id, [
      'admin:driver-location:view',
      'admin:driver-location:history-view',
      'admin:location:monitoring-view',
      'admin:geofence:view',
      'admin:geofence:manage',
    ]);

    const customerUser = await createUser('CUSTOMER', 'customer', { hash: '' });
    const otherCustomerUser = await createUser('CUSTOMER', 'other-customer', { hash: '' });
    state.customerUserIds.push(customerUser.id, otherCustomerUser.id);
    const customerProfile = await prisma.customerProfile.create({
      data: {
        userId: customerUser.id,
        accountStatus: 'ACTIVE',
        firstName: 'Part15',
        lastName: 'Customer',
      },
    });
    await prisma.customerProfile.create({
      data: {
        userId: otherCustomerUser.id,
        accountStatus: 'ACTIVE',
        firstName: 'Part15',
        lastName: 'Other',
      },
    });

    const otherOperatorUser = await createUser('TVDE_OPERATOR', 'other-operator', { hash: '' });
    const otherDriverUser = await createUser('DRIVER', 'other-driver', { hash: '' });
    state.otherUserIds.push(otherOperatorUser.id, otherDriverUser.id);
    const otherOperator = await prisma.tvdeOperator.create({
      data: {
        userId: otherOperatorUser.id,
        tradingName: `Part15 Foreign Operator ${RUN}`,
        imtLicenceNumber: `P15-FOREIGN-${RUN}`,
        status: 'APPROVED',
        submittedAt: new Date(),
        reviewedAt: new Date(),
      },
    });
    state.otherOperatorId = otherOperator.id;
    const otherProfile = await prisma.driverProfile.create({
      data: {
        userId: otherDriverUser.id,
        accountStatus: 'ACTIVE',
        kycStatus: 'APPROVED',
        isAvailable: false,
      },
    });
    state.otherDriverProfileId = otherProfile.id;
    await prisma.driverOperatorAssociation.create({
      data: {
        driverProfileId: otherProfile.id,
        tvdeOperatorId: otherOperator.id,
        status: 'ACTIVE',
        initiatedBy: 'OPERATOR',
        requestedById: otherOperatorUser.id,
        driverConsentAt: new Date(),
        operatorApprovedAt: new Date(),
        activatedAt: new Date(),
      },
    });

    const ride = await prisma.ride.create({
      data: {
        rideReference: `RIDE-P15-PM-${RUN}`,
        customerId: customerProfile.id,
        driverProfileId: fixtures.driverProfileId,
        operatorId: fixtures.operatorId,
        status: 'DRIVER_ASSIGNED',
        vehicleClass: 'ECONOMY',
        vehicleType: 'Sedan',
        pickupAddress: 'Aeroporto de Lisboa',
        pickupLatitude: 38.7742,
        pickupLongitude: -9.1342,
        dropoffAddress: 'Gare do Oriente',
        dropoffLatitude: 38.7678,
        dropoffLongitude: -9.099,
        estimatedFare: 20,
        estimatedDistance: 5,
        estimatedDuration: 900,
        currency: 'EUR',
      },
    });
    state.rideIds.push(ride.id);

    setEnv('part15CustomerToken', await tokenFor(customerUser));
    setEnv('part15OtherCustomerToken', await tokenFor(otherCustomerUser));
    setEnv('part15DriverToken', await tokenFor(driverUser));
    setEnv('part15OperatorToken', await tokenFor(operatorUser));
    setEnv('part15FleetManagerToken', await tokenFor(fleetUser));
    setEnv('part15AdminToken', await tokenFor(adminUser));
    setEnv('part15DriverProfileId', fixtures.driverProfileId);
    setEnv('part15RideId', ride.id);
    setEnv('part15OtherDriverId', otherProfile.id);
    setEnv('part15Latitude', '38.7742');
    setEnv('part15Longitude', '-9.1342');

    fs.mkdirSync(TEMP_DIR, { recursive: true });
    fs.writeFileSync(
      TEMP_ENVIRONMENT,
      JSON.stringify({ ...template, values }, null, 2),
      'utf8',
    );

    const code = await runNewman();
    if (fs.existsSync(REPORT_JSON)) {
      const report = JSON.parse(fs.readFileSync(REPORT_JSON, 'utf8')) as {
        run: {
          stats: Record<string, { total?: number; failed?: number }>;
          executions: Array<{
            item: { name: string };
            assertions: Array<{ assertion: string; error?: { message?: string } }>;
          }>;
        };
      };
      const stats = report.run.stats;
      console.log(
        `\nPart 15 Postman: requests ${stats.requests?.total ?? 0}, ` +
          `assertions ${stats.assertions?.total ?? 0}, failed assertions ${stats.assertions?.failed ?? 0}`,
      );
      const failures = report.run.executions.flatMap((execution) =>
        (execution.assertions ?? [])
          .filter((assertion) => assertion.error)
          .map((assertion) => `${execution.item.name}: ${assertion.assertion}`),
      );
      for (const failure of failures.slice(0, 20)) console.log(` - ${failure}`);
    }
    return code;
  } finally {
    await cleanup(state).catch((err) => {
      console.error('Part 15 Postman cleanup warning:', err instanceof Error ? err.message : err);
    });
    if (fixtures) await fixtures.cleanup().catch(() => undefined);
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

main()
  .then((code) => process.exit(code))
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect().catch(() => undefined);
    redis.disconnect();
    process.exit(1);
  });
