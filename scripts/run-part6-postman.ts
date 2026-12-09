/**
 * Executes the Part 6 folders of the unified Postman collection end-to-end with Newman.
 *
 * It:
 *  - verifies the seed accounts exist;
 *  - creates four temporary Drivers and one DRIVER_VIEW-only Fleet Manager;
 *  - starts the API in-process with the test-only Redis stand-in;
 *  - runs the `Part 6 - ...` folders of `postman/DeliGo Ride-Sharing API.postman_collection.json`;
 *  - restores the Operator licence dates and removes all test data.
 *
 * Run: `ALLOW_HOSTED_DB_TEST=true npm run test:postman:association`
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
  console.error(`Refusing to run the Part 6 Postman workflow: ${reason}`);
  process.exit(1);
};

if (process.env.NODE_ENV === 'production') refuse('NODE_ENV must not be "production".');
if (!process.env.DATABASE_URL) refuse('DATABASE_URL is not set.');

const databaseHosts = (): string[] => {
  try {
    const url = new URL(process.env.DATABASE_URL as string);
    const overrides = url.searchParams.getAll('host');
    return (overrides.length > 0 ? overrides : [url.hostname]).map((h) => h.toLowerCase());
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

// Keep the runner output readable and deterministic; this is an API client test, not a dev server.
process.env.NODE_ENV = 'test';
process.env.ALLOW_DRIVER_INITIATED_ASSOCIATION = 'true';
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.BULKGATE_APPLICATION_ID = '';
process.env.BULKGATE_APPLICATION_TOKEN = '';

installFakeRedis();

/* eslint-disable @typescript-eslint/no-require-imports -- the app must load after the Redis stand-in */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join('postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join('postman', 'DeliGo-TVDE-Local.postman_environment.json');
const TEMP_ENVIRONMENT = path.join('.tmp-part6-postman-env.json');
const PASSWORD = 'Test@12345';
const RUN = crypto.randomBytes(4).toString('hex');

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

const runNewman = (): Promise<number> =>
  new Promise((resolve) => {
    const reports = path.join('Documents', 'Postman-Testing');
    fs.mkdirSync(reports, { recursive: true });
    const collection = JSON.parse(fs.readFileSync(COLLECTION, 'utf8')) as {
      item: { name: string }[];
    };
    const folders = collection.item
      .filter((folder) => folder.name.startsWith('Part 6 - '))
      .map((folder) => folder.name);
    const args = [
      '--yes',
      'newman',
      'run',
      COLLECTION,
      '-e',
      TEMP_ENVIRONMENT,
      ...folders.flatMap((folder) => ['--folder', folder]),
      '--reporters',
      'cli,json,html',
      '--reporter-json-export',
      path.join(reports, 'part6-newman.json'),
      '--reporter-html-export',
      path.join(reports, 'part6-newman.html'),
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

async function main(): Promise<void> {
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
  if (!owner || !fleetManager || !admin) {
    throw new Error('Seed accounts are missing. Run `npm run seed:dev` first.');
  }

  const operator = await prisma.tvdeOperator.findUnique({
    where: { userId: owner.id },
    select: { id: true, status: true, licenceIssuedAt: true, licenceExpiresAt: true },
  });
  if (!operator || operator.status !== 'APPROVED') {
    throw new Error('The seeded Operator must be APPROVED with a licensed profile.');
  }
  if (!operator.licenceExpiresAt || operator.licenceExpiresAt.getTime() <= Date.now()) {
    throw new Error('The seeded Operator needs a future licence expiry date.');
  }

  const createdUserIds: string[] = [];
  const createdProfileIds: string[] = [];
  let fmMembershipId: string | null = null;
  let server: http.Server | null = null;

  const newUser = async (role: 'DRIVER' | 'FLEET_MANAGER', tag: string) => {
    const email = `pm.assoc.${RUN}.${tag}@deligo.test`;
    const user = await prisma.user.create({
      data: {
        email,
        role,
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `PM${RUN}${tag}`.toUpperCase().slice(0, 14),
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
    createdUserIds.push(user.id);
    return { id: user.id, email };
  };

  try {
    const limitedFm = await newUser('FLEET_MANAGER', 'fml');
    const membership = await prisma.operatorMember.create({
      data: {
        userId: limitedFm.id,
        tvdeOperatorId: operator.id,
        status: 'ACTIVE',
        invitedById: owner.id,
        activatedAt: new Date(),
        permissions: ['DRIVER_VIEW'],
      },
    });
    fmMembershipId = membership.id;

    const drivers: Record<string, { id: string; email: string; profileId: string }> = {};
    for (const tag of ['a', 'b', 'c', 'd'] as const) {
      const user = await newUser('DRIVER', tag);
      const profile = await prisma.driverProfile.create({
        data: { userId: user.id, kycStatus: 'PENDING_DOCS' },
      });
      createdProfileIds.push(profile.id);
      drivers[tag] = { ...user, profileId: profile.id };
    }

    const template = JSON.parse(fs.readFileSync(ENVIRONMENT, 'utf8')) as {
      values: EnvValue[];
    };
    const values = template.values;
    setEnv(values, 'ownerEmail', 'operator.approved@deligo.test');
    setEnv(values, 'ownerPassword', 'Operator@123');
    setEnv(values, 'fmEmail', 'fleet.manager@deligo.test');
    setEnv(values, 'fmPassword', 'Fleet@123');
    setEnv(values, 'fmLimitedEmail', limitedFm.email);
    setEnv(values, 'fmLimitedPassword', PASSWORD);
    setEnv(values, 'driverAEmail', drivers.a.email);
    setEnv(values, 'driverAPassword', PASSWORD);
    setEnv(values, 'driverBEmail', drivers.b.email);
    setEnv(values, 'driverBPassword', PASSWORD);
    setEnv(values, 'driverCEmail', drivers.c.email);
    setEnv(values, 'driverCPassword', PASSWORD);
    setEnv(values, 'driverDEmail', drivers.d.email);
    setEnv(values, 'driverDPassword', PASSWORD);
    setEnv(values, 'adminEmail', 'superadmin@deligo.test');
    setEnv(values, 'adminPassword', 'SuperAdmin@123');
    setEnv(values, 'associationContractReference', `CT-PM-${RUN}`);
    setEnv(values, 'associationContractUrl', 'http://localhost:9001/deligo-ride-sharing/association-contracts/e2e-contract.pdf');
    setEnv(values, 'associationLicenceExpiresAt', '2027-12-31T00:00:00.000Z');

    const activeServer = http.createServer(createApp());
    server = activeServer;
    await new Promise<void>((resolve) => activeServer.listen(0, '127.0.0.1', () => resolve()));
    const address = activeServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    setEnv(values, 'baseUrl', `http://127.0.0.1:${port}/api/v1`);

    fs.writeFileSync(
      TEMP_ENVIRONMENT,
      JSON.stringify(
        {
          name: 'DeliGo Part 6 Local (generated)',
          values,
          _postman_variable_scope: 'environment',
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    console.log(`\nPart 6 Postman workflow (run ${RUN})`);
    console.log(`API: http://127.0.0.1:${port}/api/v1`);
    console.log(`Collection: ${COLLECTION}\n`);

    const code = await runNewman();
    if (code !== 0) process.exitCode = code;
    else console.log('\nPart 6 Postman collection passed.\n');
  } finally {
    try {
      await prisma.driverOperatorAssociation.deleteMany({
        where: { driverProfileId: { in: createdProfileIds } },
      });
      if (fmMembershipId) {
        await prisma.operatorMember.deleteMany({ where: { id: fmMembershipId } });
      }
      if (createdUserIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
      await prisma.tvdeOperator.update({
        where: { id: operator.id },
        data: {
          licenceIssuedAt: operator.licenceIssuedAt,
          licenceExpiresAt: operator.licenceExpiresAt,
        },
      });
    } finally {
      if (fs.existsSync(TEMP_ENVIRONMENT)) fs.unlinkSync(TEMP_ENVIRONMENT);
      if (server) server.close();
      await prisma.$disconnect();
    }
  }
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
