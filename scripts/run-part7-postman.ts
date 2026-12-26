/**
 * Executes the Part 7 folders of the unified Postman collection end-to-end with Newman.
 *
 * It:
 *  - verifies the seed Operator/Admin/Fleet Manager/Driver accounts exist;
 *  - creates one temporary VEHICLE_VIEW-only Fleet Manager;
 *  - starts the API in-process with the test-only Redis stand-in;
 *  - runs the vehicle requests of `postman/DeliGo Ride-Sharing API.postman_collection.json` in flow order;
 *  - removes the temporary vehicle, documents, Fleet Manager and related data.
 *
 * Run: `ALLOW_HOSTED_DB_TEST=true npm run test:postman:vehicle`
 */
import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import bcrypt from 'bcrypt';
import { installFakeRedis } from './helpers/fake-redis';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const refuse = (reason: string): never => {
  console.error(`Refusing to run the Part 7 Postman workflow: ${reason}`);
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

process.env.NODE_ENV = 'test';
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.BULKGATE_APPLICATION_ID = '';
process.env.BULKGATE_APPLICATION_TOKEN = '';

installFakeRedis();

/* eslint-disable @typescript-eslint/no-require-imports -- app must load after the Redis stand-in */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join('postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join('postman', 'DeliGo-TVDE-Local.postman_environment.json');
const TEMP_ENVIRONMENT = path.join('.tmp-part7-postman-env.json');
const TEMP_COLLECTION = path.join('.tmp-part7-postman-collection.json');
const PASSWORD = 'Test@12345';
const RUN = crypto.randomBytes(4).toString('hex');
const VEHICLE_PLATE = `P7-PM-${RUN}`.toUpperCase();
const VEHICLE_VIN = `1HGCM82633A${RUN.toUpperCase()}`.slice(0, 17);

interface PostmanItem {
  name: string;
  item?: PostmanItem[];
}

/** The sub-folders of the role panels that hold the Part 7 requests (see postman:verify:part7). */
const PART7_FOLDERS: ReadonlyArray<readonly [panel: string, folder: string]> = [
  ['03 - Driver Panel', 'Vehicle'],
  ['04 - TVDE Operator Panel', 'Vehicles and Documents'],
  ['05 - Fleet Manager Panel', 'Vehicle lifecycle'],
  ['06 - Admin Panel', 'Vehicle review'],
];

/** The Part 7 requests, and the sign-ins they need, in the order the vehicle life cycle needs. */
const PART7_FLOW: readonly string[] = [
  'Login - Operator owner',
  'Login - Fleet Manager (full permissions)',
  'Login - Driver',
  'Create vehicle',
  'List my Operator vehicles',
  'Get vehicle detail',
  'Update vehicle',
  'Submit without documents is refused',
  'Upload vehicle document file',
  'Add registration document',
  'Add insurance document',
  'Add inspection document',
  'Add TVDE registration evidence',
  'OTHER document needs a label',
  'Submit vehicle for review',
  'Get vehicle documents',
  'Admin lists pending vehicles',
  'Admin gets vehicle detail',
  'Start document review',
  'Reject document without reason is refused',
  'Reject document with reason',
  'Replace insurance document',
  'Approval before verification is refused',
  'Verify registration document',
  'Verify replacement insurance document',
  'Verify inspection document',
  'Verify TVDE registration evidence',
  'Approve vehicle',
  'Fleet Manager suspends vehicle',
  'Admin reinstates vehicle',
  'Admin deactivates vehicle',
  'Admin reactivates vehicle',
  'Reject vehicle without reason is refused',
  'Reject vehicle with reason',
  'Operator edits rejected vehicle',
  'Operator resubmits vehicle',
  'Admin approves resubmitted vehicle',
  'Admin final detail and history',
  'Driver reads own vehicle',
  'Driver vehicle creation is removed',
];

const writeFlowCollection = (): void => {
  const collection = JSON.parse(fs.readFileSync(COLLECTION, 'utf8')) as { item: PostmanItem[] };
  const requests = (items: PostmanItem[]): PostmanItem[] =>
    items.flatMap((item) => (item.item ? requests(item.item) : [item]));
  const all = requests(collection.item);
  const flow = PART7_FLOW.map((name) => {
    const matches = all.filter((item) => item.name === name);
    if (matches.length !== 1) {
      throw new Error(`Part 7 flow request "${name}" matched ${matches.length} requests.`);
    }
    return matches[0];
  });
  // A request added to a Part 7 folder but missing from the flow would silently never run.
  const missing = PART7_FOLDERS.flatMap(([panel, folder]) => {
    const items = collection.item
      .find((entry) => entry.name === panel)
      ?.item?.find((entry) => entry.name === folder)?.item;
    if (!items?.length) throw new Error(`Missing or empty Postman folder "${panel} / ${folder}".`);
    return items.map((item) => item.name).filter((name) => !PART7_FLOW.includes(name));
  });
  if (missing.length > 0) throw new Error(`Missing from PART7_FLOW: ${missing.join(', ')}`);
  fs.writeFileSync(TEMP_COLLECTION, JSON.stringify({ ...collection, item: flow }), 'utf8');
};

interface EnvValue {
  key: string;
  value: string;
  type?: string;
  enabled?: boolean;
}

const setEnv = (values: EnvValue[], key: string, value: string): void => {
  const existing = values.find((item) => item.key === key);
  if (existing) existing.value = value;
  else values.push({ key, value, type: 'default', enabled: true });
};

/** The vehicle review requests use `adminToken`; the shared sign-in stores a Super Admin elsewhere. */
const adminLogin = async (baseUrl: string): Promise<string> => {
  const response = await fetch(`${baseUrl}/auth/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'superadmin@deligo.test', password: 'SuperAdmin@123' }),
  });
  const payload = (await response.json()) as {
    data?: { tokens?: { accessToken?: string } };
    message?: string;
  };
  const token = payload.data?.tokens?.accessToken;
  if (!token) throw new Error(`Admin login failed: ${response.status} ${payload.message ?? ''}`);
  return token;
};

const runNewman = (): Promise<number> =>
  new Promise((resolve) => {
    const reports = path.join('docs', 'backend', 'postman');
    fs.mkdirSync(reports, { recursive: true });
    const args = [
      '--yes',
      'newman',
      'run',
      TEMP_COLLECTION,
      '-e',
      TEMP_ENVIRONMENT,
      '--reporters',
      'cli,json,html',
      '--reporter-json-export',
      path.join(reports, 'part7-newman.json'),
      '--reporter-html-export',
      path.join(reports, 'part7-newman.html'),
      '--color',
      'off',
      '--timeout-request',
      '30000',
    ];
    const child = spawn(
      'npx',
      args.map((arg) => `"${arg}"`),
      { cwd: ROOT, shell: true, stdio: 'inherit' },
    );
    child.on('close', (code) => resolve(code ?? 1));
  });

async function main(): Promise<number> {
  const owner = await prisma.user.findUnique({
    where: { email: 'operator.approved@deligo.test' },
    select: { id: true },
  });
  const fleetManager = await prisma.user.findUnique({
    where: { email: 'fleet.manager@deligo.test' },
    select: { id: true },
  });
  const admin = await prisma.user.findUnique({
    where: { email: 'superadmin@deligo.test' },
    select: { id: true },
  });
  const driver = await prisma.user.findUnique({
    where: { email: 'driver.ready@deligo.test' },
    select: { id: true },
  });
  if (!owner || !fleetManager || !admin || !driver) {
    throw new Error('Seed accounts are missing. Run `npm run seed:dev` first.');
  }

  const operator = await prisma.tvdeOperator.findUnique({
    where: { userId: owner.id },
    select: { id: true, status: true },
  });
  if (!operator || operator.status !== 'APPROVED') {
    throw new Error('The seeded Operator must be APPROVED.');
  }

  const membership = await prisma.operatorMember.findFirst({
    where: { userId: fleetManager.id, status: 'ACTIVE', tvdeOperatorId: operator.id },
    select: { permissions: true },
  });
  const requiredPermissions = [
    'VEHICLE_VIEW',
    'VEHICLE_CREATE',
    'VEHICLE_UPDATE',
    'VEHICLE_DOCUMENT_MANAGE',
    'VEHICLE_SUSPEND',
    'VEHICLE_DEACTIVATE',
  ] as const;
  if (!membership || !requiredPermissions.every((p) => membership.permissions.includes(p))) {
    throw new Error(
      'The seeded Fleet Manager needs all Part 7 vehicle permissions. Run `npm run seed:dev`.',
    );
  }

  let limitedUserId: string | null = null;
  let limitedMembershipId: string | null = null;
  let server: http.Server | null = null;

  try {
    const limitedEmail = `pm.vehicle.${RUN}.limited@deligo.test`;
    const limited = await prisma.user.create({
      data: {
        email: limitedEmail,
        role: 'FLEET_MANAGER',
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `P7PM${crypto.randomBytes(4).toString('hex')}`.toUpperCase(),
      },
    });
    limitedUserId = limited.id;
    await prisma.account.create({
      data: {
        userId: limited.id,
        provider: 'CREDENTIALS',
        providerAccountId: limited.id,
        email: limitedEmail,
        passwordHash: await bcrypt.hash(PASSWORD, 10),
      },
    });
    const limitedMembership = await prisma.operatorMember.create({
      data: {
        userId: limited.id,
        tvdeOperatorId: operator.id,
        status: 'ACTIVE',
        invitedById: owner.id,
        activatedAt: new Date(),
        permissions: ['VEHICLE_VIEW'],
      },
    });
    limitedMembershipId = limitedMembership.id;

    const template = JSON.parse(fs.readFileSync(ENVIRONMENT, 'utf8')) as {
      values: EnvValue[];
    };
    const values = template.values;
    setEnv(values, 'ownerEmail', 'operator.approved@deligo.test');
    setEnv(values, 'ownerPassword', 'Operator@123');
    setEnv(values, 'fmEmail', 'fleet.manager@deligo.test');
    setEnv(values, 'fmPassword', 'Fleet@123');
    setEnv(values, 'fmLimitedEmail', limitedEmail);
    setEnv(values, 'fmLimitedPassword', PASSWORD);
    setEnv(values, 'driverEmail', 'driver.ready@deligo.test');
    setEnv(values, 'driverPassword', 'Driver@123');
    setEnv(values, 'vehiclePlate', VEHICLE_PLATE);
    setEnv(values, 'vehicleVin', VEHICLE_VIN);
    setEnv(values, 'rotateVehicleIdentity', 'false');

    const activeServer = http.createServer(createApp());
    server = activeServer;
    await new Promise<void>((resolve) => activeServer.listen(0, '127.0.0.1', () => resolve()));
    const address = activeServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;
    setEnv(values, 'baseUrl', baseUrl);
    setEnv(values, 'adminToken', await adminLogin(baseUrl));

    fs.writeFileSync(
      TEMP_ENVIRONMENT,
      JSON.stringify(
        {
          name: 'DeliGo Part 7 Local (generated)',
          values,
          _postman_variable_scope: 'environment',
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );

    console.log(`\nPart 7 Postman workflow (run ${RUN})`);
    console.log(`API: ${baseUrl}`);
    console.log(`Collection: ${COLLECTION}\n`);
    writeFlowCollection();
    return await runNewman();
  } finally {
    try {
      const vehicles = await prisma.vehicle.findMany({
        where: { licensePlate: VEHICLE_PLATE },
        select: { id: true },
      });
      const vehicleIds = vehicles.map((vehicle) => vehicle.id);

      if (vehicleIds.length > 0) {
        await prisma.driverVehicleAssignment.deleteMany({
          where: { vehicleId: { in: vehicleIds } },
        });
        await prisma.vehicleDocument.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
        await prisma.notification.deleteMany({
          where: { data: { path: ['vehicleId'], equals: vehicleIds[0] } },
        });
        await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
      }

      if (limitedMembershipId) {
        await prisma.operatorMember.deleteMany({ where: { id: limitedMembershipId } });
      }
      if (limitedUserId) {
        await prisma.notification.deleteMany({ where: { userId: limitedUserId } });
        await prisma.user.deleteMany({ where: { id: limitedUserId } });
      }
    } finally {
      for (const file of [TEMP_ENVIRONMENT, TEMP_COLLECTION]) fs.rmSync(file, { force: true });
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      await prisma.$disconnect();
    }
  }
}

void main()
  .then((code) => {
    if (code !== 0) process.exitCode = code;
    else console.log('\nPart 7 Postman collection passed.\n');
    process.exit(code);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
