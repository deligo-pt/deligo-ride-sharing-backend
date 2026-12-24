/**
 * Runs folders 00 to 16 of the unified Postman collection with Newman against an in-process API.
 *
 * - Uses the local development database and the seeded accounts.
 * - Uses the test-only Redis stand-in so login rate limits do not poison a full run.
 * - Creates a unique temporary environment (unique run id, contact phone and generated e-mails).
 * - Writes reports to a temporary folder and removes it afterwards.
 *
 * Run: `npm run test:postman:full`
 */
import 'dotenv/config';
import './helpers/without-step-up';
import './helpers/mock-payments';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createPart9Fixtures } from './helpers/part9-fixtures';
import { createPart10Fixtures } from './helpers/part10-fixtures';
import { createPart13Fixtures } from './helpers/part13-fixtures';
import { currentAdminCode, giveAdminMfa } from './helpers/admin-mfa';
import { startLocalOutboxRelay } from './helpers/local-outbox-relay';
import { purgeCancellations } from './helpers/purge-cancellations';
import { DriverAvailabilityService } from '../src/utils/redis';
import { asDriverId } from '../src/types/identity';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const refuse = (reason: string): never => {
  console.error(`Refusing to run the full Postman workflow: ${reason}`);
  process.exit(1);
};

if (process.env.NODE_ENV === 'production') refuse('NODE_ENV must not be "production".');
if (!process.env.DATABASE_URL) refuse('DATABASE_URL is not set.');

const databaseHosts = (): string[] => {
  try {
    const url = new URL(process.env.DATABASE_URL as string);
    const overrides = url.searchParams.getAll('host');
    return (overrides.length > 0 ? overrides : [url.hostname]).map((host) => host.toLowerCase());
  } catch {
    return refuse('DATABASE_URL is not a valid connection URL.');
  }
};

const remoteHosts = databaseHosts().filter((host) => !LOCAL_HOSTS.has(host));
if (remoteHosts.length > 0 && process.env.ALLOW_HOSTED_DB_TEST !== 'true') {
  refuse(
    `DATABASE_URL points to a non-local host (${remoteHosts.join(', ')}). ` +
      'Run with ALLOW_HOSTED_DB_TEST=true for a disposable development database.',
  );
}

// Development keeps the local OTP/e-mail fallback; Redis is still the in-memory stand-in below.
process.env.NODE_ENV = 'development';
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.BULKGATE_APPLICATION_ID = '';
process.env.BULKGATE_APPLICATION_TOKEN = '';

/* eslint-disable @typescript-eslint/no-require-imports -- app must load after the test env */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join('postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join('postman', 'DeliGo-TVDE-Local.postman_environment.json');
const TEMP_DIR = path.join(ROOT, '.tmp-full-postman');
const TEMP_ENVIRONMENT = path.join(TEMP_DIR, 'environment.json');
const REPORT_JSON = path.join(TEMP_DIR, 'full-newman.json');
const RUN = crypto.randomBytes(4).toString('hex');

/**
 * Parts 17 to 22 and the remaining endpoints need their own provider doubles, flags and accounts, so
 * they have their own runners. `npm run test:postman:all` runs this one and those.
 */
const OWN_RUNNER = /^(17|18|19|20|21|22|99) - /;
const FOLDERS = (
  JSON.parse(fs.readFileSync(path.join(ROOT, COLLECTION), 'utf8')) as { item: { name: string }[] }
).item
  .map((folder) => folder.name)
  .filter((name) => !OWN_RUNNER.test(name));

interface EnvValue {
  key: string;
  value: string;
  type?: string;
  enabled?: boolean;
}

const template = JSON.parse(fs.readFileSync(ENVIRONMENT, 'utf8')) as { values: EnvValue[] };
const envValue = (key: string): string =>
  template.values.find((entry) => entry.key === key)?.value ?? '';
const values = template.values.map((entry) => ({ ...entry }));
const setEnv = (key: string, value: string): void => {
  const existing = values.find((item) => item.key === key);
  if (existing) existing.value = value;
  else values.push({ key, value, type: 'default', enabled: true });
};

setEnv('runId', RUN);
setEnv('contactPhone', `+35191000000${crypto.randomInt(4, 10)}`);
setEnv('newCustomerEmail', '');
setEnv('newDriverEmail', '');
setEnv('newOperatorEmail', '');
setEnv('inviteEmail', '');
setEnv('googleIdToken', '');
setEnv('adminInviteToken', '');
setEnv('accessToken', '');
setEnv('refreshToken', '');
for (const key of [
  'adminToken',
  'superAdminToken',
  'customerToken',
  'driverToken',
  'driverFreeToken',
  'operatorToken',
  'fleetManagerToken',
  'ownerToken',
  'fmToken',
  'fmLimitedToken',
  'driverAToken',
  'driverBToken',
  'driverCToken',
  'driverDToken',
  'adminRefreshToken',
  'customerRefreshToken',
  'driverRefreshToken',
  'operatorRefreshToken',
]) {
  setEnv(key, '');
}
setEnv('fullE2E', 'true');
setEnv(
  'fullE2eIp',
  `10.${crypto.randomInt(10, 250)}.${crypto.randomInt(10, 250)}.${crypto.randomInt(10, 250)}`,
);
setEnv('fullE2eSeq', '0');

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
      '--reporters',
      'cli,json',
      '--reporter-json-export',
      REPORT_JSON,
      '--color',
      'off',
      '--timeout-request',
      '30000',
      ...FOLDERS.flatMap((folder) => ['--folder', folder]),
    ];
    const child = spawn(
      'npx',
      args.map((arg) => `"${arg}"`),
      {
        cwd: ROOT,
        shell: true,
        stdio: 'inherit',
      },
    );
    child.on('close', (code) => resolve(code ?? 1));
  });

/** Every sign-in comes from its own address, so a rerun is not refused by the login rate limit. */
const jsonHeaders = (): Record<string, string> => ({
  'Content-Type': 'application/json',
  'X-Forwarded-For': `10.${crypto.randomInt(256)}.${crypto.randomInt(256)}.${crypto.randomInt(1, 255)}`,
});

async function login(
  baseUrl: string,
  route: string,
  email: string,
  password: string,
): Promise<string> {
  const adminLogin = route.includes('/auth/admin/');
  if (adminLogin) await giveAdminMfa(email);
  const response = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ email, password }),
  });
  const payload = (await response.json()) as {
    data?: {
      tokens?: { accessToken?: string };
      mfaChallengeToken?: string;
    };
    message?: string;
  };
  let token = payload.data?.tokens?.accessToken;
  if (!token && adminLogin && payload.data?.mfaChallengeToken) {
    const finish = await fetch(`${baseUrl}/auth/login/mfa`, {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        mfaChallengeToken: payload.data.mfaChallengeToken,
        code: currentAdminCode(),
      }),
    });
    const finished = (await finish.json()) as {
      data?: { tokens?: { accessToken?: string } };
      message?: string;
    };
    token = finished.data?.tokens?.accessToken;
    if (!finish.ok || !token) {
      throw new Error(`Admin MFA failed for ${route}: ${finish.status} ${finished.message ?? ''}`);
    }
  }
  if (!response.ok || !token) {
    throw new Error(`Login failed for ${route}: ${response.status} ${payload.message ?? ''}`);
  }
  return token;
}

async function customerSignIn(baseUrl: string, email: string): Promise<string> {
  const requestOtp = await fetch(`${baseUrl}/auth/customer/request-otp`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ email }),
  });
  const session = (await requestOtp.json()) as {
    data?: { authSessionId?: string };
    message?: string;
  };
  if (!requestOtp.ok || !session.data?.authSessionId) {
    throw new Error(`Part 13 customer OTP failed: ${requestOtp.status} ${session.message ?? ''}`);
  }
  const verify = await fetch(`${baseUrl}/auth/customer/verify-otp`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ authSessionId: session.data.authSessionId, email, otp: '123456' }),
  });
  const login = (await verify.json()) as {
    data?: { tokens?: { accessToken?: string } };
    message?: string;
  };
  const token = login.data?.tokens?.accessToken;
  if (!verify.ok || !token) {
    throw new Error(`Part 13 customer verify failed: ${verify.status} ${login.message ?? ''}`);
  }
  return token;
}

async function cleanupPart13Customer(email: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { email },
    include: { customerProfile: true },
  });
  if (!user) return;
  if (user.customerProfile) {
    const rides = await prisma.ride.findMany({ where: { customerId: user.customerProfile.id } });
    const rideIds = rides.map((ride) => ride.id);
    if (rideIds.length > 0) {
      await prisma.dispatchEventOutbox.deleteMany({ where: { rideId: { in: rideIds } } });
    }
    await purgeCancellations(prisma, rideIds);
    await prisma.paymentRefund.deleteMany({ where: { payment: { rideId: { in: rideIds } } } });
    await prisma.payment.deleteMany({ where: { rideId: { in: rideIds } } });
    for (const ride of rides) {
      await prisma.rideIdempotencyRecord.deleteMany({ where: { rideId: ride.id } });
      await prisma.rideEventOutbox.deleteMany({ where: { rideId: ride.id } });
      await prisma.rideAssignment.deleteMany({ where: { rideId: ride.id } });
      await prisma.rideStatusHistory.deleteMany({ where: { rideId: ride.id } });
      await prisma.rideOffer.deleteMany({ where: { rideId: ride.id } });
      await prisma.ride.delete({ where: { id: ride.id } });
    }
  }
  await prisma.session.deleteMany({ where: { userId: user.id } });
  await prisma.user.delete({ where: { id: user.id } });
}

async function main(): Promise<number> {
  const server = http.createServer(createApp());
  const stopOutboxRelay = startLocalOutboxRelay();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  const serverUrl = `http://127.0.0.1:${port}`;
  setEnv('baseUrl', baseUrl);
  setEnv('serverUrl', serverUrl);

  // Part 13 uses its own fresh identity so session-revocation tests earlier in the collection
  // cannot invalidate the tokens the ride flow depends on.
  const part13CustomerEmail = `part13.${RUN}@deligo.test`;
  const part13OtherCustomerEmail = `part13.other.${RUN}@deligo.test`;
  setEnv('part13CustomerEmail', part13CustomerEmail);
  setEnv('part13CustomerToken', await customerSignIn(baseUrl, part13CustomerEmail));
  setEnv('part13OtherCustomerToken', await customerSignIn(baseUrl, part13OtherCustomerEmail));

  const part14CustomerEmail = `part14.${RUN}@deligo.test`;
  setEnv('part14CustomerEmail', part14CustomerEmail);
  setEnv('part14CustomerToken', await customerSignIn(baseUrl, part14CustomerEmail));
  for (const key of [
    'part14RideId',
    'part14OfferId',
    'part14SessionId',
    'part14RejectRideId',
    'part14RejectOfferId',
    'part14StopRideId',
    'part14StopSessionId',
    'part14RetriedSessionId',
  ]) {
    setEnv(key, '');
  }
  setEnv('part14UnknownOfferId', '00000000-0000-4000-8000-000000000000');

  let part14Fixtures: Awaited<ReturnType<typeof createPart13Fixtures>> | undefined;
  try {
    part14Fixtures = await createPart13Fixtures(prisma);
    setEnv(
      'part14DriverToken',
      await login(
        baseUrl,
        '/auth/driver/login',
        part14Fixtures.driverEmail,
        part14Fixtures.password,
      ),
    );
    setEnv(
      'part14SecondDriverToken',
      await login(
        baseUrl,
        '/auth/driver/login',
        part14Fixtures.secondDriverEmail,
        part14Fixtures.password,
      ),
    );
    setEnv(
      'part14AdminToken',
      await login(baseUrl, '/auth/admin/login', part14Fixtures.adminEmail, part14Fixtures.password),
    );
    setEnv('part14DriverProfileId', part14Fixtures.driverProfileId);
    setEnv('part14SecondDriverProfileId', part14Fixtures.secondDriverProfileId);
  } catch (err) {
    console.warn('Part 14 fixtures could not be created; Part 14 folder will fail:', err);
  }

  let part13Fixtures: Awaited<ReturnType<typeof createPart13Fixtures>> | undefined;
  try {
    part13Fixtures = await createPart13Fixtures(prisma);
    setEnv(
      'part13DriverToken',
      await login(
        baseUrl,
        '/auth/driver/login',
        part13Fixtures.driverEmail,
        part13Fixtures.password,
      ),
    );
    setEnv(
      'part13SecondDriverToken',
      await login(
        baseUrl,
        '/auth/driver/login',
        part13Fixtures.secondDriverEmail,
        part13Fixtures.password,
      ),
    );
    setEnv('part13SecondDriverProfileId', part13Fixtures.secondDriverProfileId);
    setEnv(
      'part13OperatorToken',
      await login(
        baseUrl,
        '/auth/operator/login',
        part13Fixtures.operatorEmail,
        part13Fixtures.password,
      ),
    );
    setEnv(
      'part13FleetManagerToken',
      await login(
        baseUrl,
        '/auth/fleet-manager/login',
        part13Fixtures.fleetEmail,
        part13Fixtures.password,
      ),
    );
    setEnv(
      'part13AdminToken',
      await login(baseUrl, '/auth/admin/login', part13Fixtures.adminEmail, part13Fixtures.password),
    );
  } catch (err) {
    console.warn('Part 13 fixtures could not be created; Part 13 folder will fail:', err);
  }

  let part9Fixtures: Awaited<ReturnType<typeof createPart9Fixtures>> | undefined;
  try {
    part9Fixtures = await createPart9Fixtures(prisma, envValue('ownerEmail'));
    setEnv('part9OperatorId', part9Fixtures.operatorId);
    setEnv('part9PrimaryDriverProfileId', part9Fixtures.primaryDriverProfileId);
    setEnv('part9PrimaryDriverUserId', part9Fixtures.primaryDriverUserId);
    setEnv('part9ExpiredDocumentDriverProfileId', part9Fixtures.expiredDocumentDriverProfileId);
    setEnv('part9EligibleDriverProfileId', part9Fixtures.eligibleDriverProfileId);
    setEnv('part9ForeignDriverProfileId', part9Fixtures.foreignDriverProfileId);
    setEnv('part9BlockOverrideId', '');
    setEnv('part9ExemptionOverrideId', '');
  } catch (err) {
    console.warn(
      'Part 9 fixtures could not be created; Part 9 folders will not be meaningful:',
      err,
    );
  }

  let part10Fixtures: Awaited<ReturnType<typeof createPart10Fixtures>> | undefined;
  try {
    part10Fixtures = await createPart10Fixtures(
      prisma,
      envValue('ownerEmail'),
      envValue('driverPassword'),
    );
    setEnv('part10BlockedDriverProfileId', part10Fixtures.blockedDriverProfileId);
    setEnv('part10BlockedDriverUserId', part10Fixtures.blockedDriverUserId);
    const blockedToken = await login(
      baseUrl,
      '/auth/driver/login',
      part10Fixtures.blockedDriverEmail,
      envValue('driverPassword'),
    );
    setEnv('part10BlockedDriverToken', blockedToken);
  } catch (err) {
    console.warn(
      'Part 10 fixtures could not be created; Part 10 folders will not be meaningful:',
      err,
    );
  }

  let part15Fixtures: Awaited<ReturnType<typeof createPart13Fixtures>> | undefined;
  const part15State = {
    customerEmails: [] as string[],
    rideId: '',
    geofenceName: `Postman Part15 Geofence ${RUN}`,
    foreignOperatorId: '',
    foreignDriverProfileId: '',
    foreignUserIds: [] as string[],
  };
  try {
    setEnv('part15Sequence', '0');
    setEnv('part15Timestamp', '');
    setEnv('part15GeofenceId', '');
    setEnv('part15Latitude', '38.7742');
    setEnv('part15Longitude', '-9.1342');
    part15Fixtures = await createPart13Fixtures(prisma);
    await prisma.driverProfile.update({
      where: { id: part15Fixtures.driverProfileId },
      data: { isAvailable: true },
    });
    await DriverAvailabilityService.markAvailable(asDriverId(part15Fixtures.driverProfileId));
    const driverUser = await prisma.user.findUniqueOrThrow({
      where: { email: part15Fixtures.driverEmail },
    });
    const operatorUser = await prisma.user.findUniqueOrThrow({
      where: { email: part15Fixtures.operatorEmail },
    });
    const fleetUser = await prisma.user.findUniqueOrThrow({
      where: { email: part15Fixtures.fleetEmail },
    });
    const part15CustomerEmail = `part15.${RUN}.customer@deligo.test`;
    const part15OtherCustomerEmail = `part15.${RUN}.other-customer@deligo.test`;
    part15State.customerEmails.push(part15CustomerEmail, part15OtherCustomerEmail);
    setEnv('part15CustomerToken', await customerSignIn(baseUrl, part15CustomerEmail));
    setEnv('part15OtherCustomerToken', await customerSignIn(baseUrl, part15OtherCustomerEmail));
    const customerUser = await prisma.user.findUniqueOrThrow({
      where: { email: part15CustomerEmail },
      include: { customerProfile: true },
    });
    if (!customerUser.customerProfile) throw new Error('Part 15 Customer profile missing');
    setEnv(
      'part15DriverToken',
      await login(
        baseUrl,
        '/auth/driver/login',
        part15Fixtures.driverEmail,
        part15Fixtures.password,
      ),
    );
    setEnv(
      'part15OperatorToken',
      await login(
        baseUrl,
        '/auth/operator/login',
        part15Fixtures.operatorEmail,
        part15Fixtures.password,
      ),
    );
    setEnv(
      'part15FleetManagerToken',
      await login(
        baseUrl,
        '/auth/fleet-manager/login',
        part15Fixtures.fleetEmail,
        part15Fixtures.password,
      ),
    );
    setEnv(
      'part15AdminToken',
      await login(baseUrl, '/auth/admin/login', part15Fixtures.adminEmail, part15Fixtures.password),
    );
    const foreignOperatorUser = await prisma.user.create({
      data: {
        email: `part15.${RUN}.foreign-operator@deligo.test`,
        firstName: 'Part15',
        lastName: 'ForeignOperator',
        role: 'TVDE_OPERATOR',
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `P15O${crypto.randomBytes(4).toString('hex')}`.toUpperCase(),
      },
    });
    const foreignDriverUser = await prisma.user.create({
      data: {
        email: `part15.${RUN}.foreign-driver@deligo.test`,
        phone: `+3519${crypto.randomInt(10_000_000, 99_999_999)}`,
        firstName: 'Part15',
        lastName: 'ForeignDriver',
        role: 'DRIVER',
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `P15D${crypto.randomBytes(4).toString('hex')}`.toUpperCase(),
      },
    });
    part15State.foreignUserIds.push(foreignOperatorUser.id, foreignDriverUser.id);
    const foreignOperator = await prisma.tvdeOperator.create({
      data: {
        userId: foreignOperatorUser.id,
        tradingName: `Part15 Foreign Operator ${RUN}`,
        imtLicenceNumber: `P15-FOREIGN-${RUN}`,
        status: 'APPROVED',
        submittedAt: new Date(),
        reviewedAt: new Date(),
      },
    });
    part15State.foreignOperatorId = foreignOperator.id;
    const foreignDriver = await prisma.driverProfile.create({
      data: {
        userId: foreignDriverUser.id,
        accountStatus: 'ACTIVE',
        kycStatus: 'APPROVED',
        isAvailable: false,
      },
    });
    part15State.foreignDriverProfileId = foreignDriver.id;
    await prisma.driverOperatorAssociation.create({
      data: {
        driverProfileId: foreignDriver.id,
        tvdeOperatorId: foreignOperator.id,
        status: 'ACTIVE',
        initiatedBy: 'OPERATOR',
        requestedById: foreignOperatorUser.id,
        driverConsentAt: new Date(),
        operatorApprovedAt: new Date(),
        activatedAt: new Date(),
      },
    });
    const part15Ride = await prisma.ride.create({
      data: {
        rideReference: `RIDE-P15-FULL-${RUN}`,
        customerId: customerUser.customerProfile.id,
        driverProfileId: part15Fixtures.driverProfileId,
        operatorId: part15Fixtures.operatorId,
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
    part15State.rideId = part15Ride.id;
    setEnv('part15DriverProfileId', part15Fixtures.driverProfileId);
    setEnv('part15RideId', part15Ride.id);
    setEnv('part15OtherDriverId', foreignDriver.id);
    void driverUser;
    void operatorUser;
    void fleetUser;
  } catch (err) {
    console.warn('Part 15 fixtures could not be created; Part 15 folder will fail:', err);
  }

  // Part 16 fixtures: dedicated Admin/Super Admin/Customer sessions and one completed Ride with an
  // authoritative final fare so the Part 16 folder works regardless of earlier session rotation.
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const jwt = require('jsonwebtoken') as typeof import('jsonwebtoken');
    const { config } = require('../src/config') as typeof import('../src/config');
    const { PricingFinalFareService } =
      require('../src/modules/pricing/pricing.final.service') as typeof import('../src/modules/pricing/pricing.final.service');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const sessionToken = async (user: { id: string; role: string }): Promise<string> => {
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
    const [p16Admin, p16SuperAdmin, p16Customer] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { email: 'admin@deligo.test' } }),
      prisma.user.findUniqueOrThrow({ where: { email: 'superadmin@deligo.test' } }),
      prisma.user.findUniqueOrThrow({
        where: { email: 'customer@deligo.test' },
        include: { customerProfile: true },
      }),
    ]);
    const p16Driver = await prisma.driverProfile.findFirst({
      where: { user: { email: 'driver.ready@deligo.test' } },
      select: { id: true },
    });
    if (p16Driver && p16Customer.customerProfile) {
      const now = new Date();
      const ride = await prisma.ride.create({
        data: {
          rideReference: `RIDE-P16-FULL-${RUN}`,
          customerId: p16Customer.customerProfile.id,
          driverProfileId: p16Driver.id,
          status: 'COMPLETED',
          vehicleType: 'Sedan',
          vehicleClass: 'COMFORT',
          pickupAddress: 'Aeroporto de Lisboa',
          pickupLatitude: 38.7742,
          pickupLongitude: -9.1342,
          dropoffAddress: 'Gare do Oriente',
          dropoffLatitude: 38.7678,
          dropoffLongitude: -9.099,
          estimatedFare: 10,
          startedAt: new Date(now.getTime() - 10 * 60_000),
          completedAt: now,
        },
      });
      const fare = await PricingFinalFareService.recoverFinalFareForRide(ride.id);
      if (!fare) throw new Error('Part 16 fixture fare could not be calculated');
      setEnv('part16AdminToken', await sessionToken(p16Admin));
      setEnv('part16SuperAdminToken', await sessionToken(p16SuperAdmin));
      setEnv('part16CustomerToken', await sessionToken(p16Customer));
      setEnv('part16RideId', ride.id);
      setEnv('part16Run', String(Date.now()));
    }
  } catch (err) {
    console.warn('Part 16 fixtures could not be created; Part 16 folder will fail:', err);
  }

  fs.mkdirSync(TEMP_DIR, { recursive: true });
  fs.writeFileSync(
    TEMP_ENVIRONMENT,
    JSON.stringify(
      { name: 'DeliGo Full E2E (generated)', values, _postman_variable_scope: 'environment' },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  try {
    console.log(`\nFull Postman workflow (run ${RUN})`);
    console.log(`API: ${baseUrl}`);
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
        `\nRequests ${stats.requests?.total ?? 0}, ` +
          `assertions ${stats.assertions?.total ?? 0}, ` +
          `failed assertions ${stats.assertions?.failed ?? 0}, ` +
          `failed scripts ${stats.testScripts?.failed ?? 0}`,
      );
      const failures = report.run.executions.flatMap((execution) =>
        (execution.assertions ?? [])
          .filter((assertion) => assertion.error)
          .map((assertion) => ({
            item: execution.item.name,
            assertion: assertion.assertion,
            error: assertion.error?.message ?? '',
          })),
      );
      for (const failure of failures.slice(0, 30)) {
        console.log(` - ${failure.item}: ${failure.assertion} (${failure.error.split('\n')[0]})`);
      }
    }

    if (process.env.KEEP_POSTMAN_REPORT === 'true') {
      console.log(`Report kept at ${REPORT_JSON}`);
    }
    return code;
  } finally {
    await cleanupPart13Customer(part13CustomerEmail).catch(() => undefined);
    await cleanupPart13Customer(part13OtherCustomerEmail).catch(() => undefined);
    await cleanupPart13Customer(part14CustomerEmail).catch(() => undefined);
    if (part13Fixtures) await part13Fixtures.cleanup().catch(() => undefined);
    if (part14Fixtures) await part14Fixtures.cleanup().catch(() => undefined);
    for (const email of part15State.customerEmails) {
      await cleanupPart13Customer(email).catch(() => undefined);
    }
    if (part15State.rideId) {
      await prisma.rideTrackingSession
        .deleteMany({ where: { rideId: part15State.rideId } })
        .catch(() => undefined);
    }
    await prisma.geofence
      .deleteMany({ where: { name: part15State.geofenceName } })
      .catch(() => undefined);
    if (part15State.foreignDriverProfileId) {
      await prisma.driverOperatorAssociation
        .deleteMany({ where: { driverProfileId: part15State.foreignDriverProfileId } })
        .catch(() => undefined);
      await prisma.driverProfile
        .deleteMany({ where: { id: part15State.foreignDriverProfileId } })
        .catch(() => undefined);
    }
    if (part15State.foreignOperatorId) {
      await prisma.tvdeOperator
        .deleteMany({ where: { id: part15State.foreignOperatorId } })
        .catch(() => undefined);
    }
    if (part15State.foreignUserIds.length > 0) {
      await prisma.session
        .deleteMany({ where: { userId: { in: part15State.foreignUserIds } } })
        .catch(() => undefined);
      await prisma.user
        .deleteMany({ where: { id: { in: part15State.foreignUserIds } } })
        .catch(() => undefined);
    }
    if (part15Fixtures) await part15Fixtures.cleanup().catch(() => undefined);
    if (part9Fixtures) await part9Fixtures.cleanup();
    if (part10Fixtures) await part10Fixtures.cleanup();
    if (process.env.KEEP_POSTMAN_REPORT !== 'true') {
      fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    }
    stopOutboxRelay();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  }
}

void main()
  .then((code) => {
    process.exit(code);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
