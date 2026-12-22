/**
 * Executes the Part 6 (Driver-Operator association) requests of the unified Postman collection
 * end-to-end with Newman.
 *
 * The collection is organised by role panel, so the association flow is spread over the Driver,
 * Operator, Fleet Manager and Admin panels and does not work in collection order (a Driver accepts
 * an invitation in one panel before the Operator sends it in another). The runner therefore builds
 * a temporary collection that holds the requests of `PART6_FLOW`, in flow order, and runs that.
 *
 * It:
 *  - verifies the seed accounts exist;
 *  - creates four temporary Drivers and one DRIVER_VIEW-only Fleet Manager;
 *  - starts the API in-process with the test-only Redis stand-in;
 *  - signs every role in and stores the tokens (the sign-in requests live in the shared
 *    authentication folder and are not part of the flow);
 *  - runs the temporary collection built from `postman/DeliGo Ride-Sharing API.postman_collection.json`;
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
import { withoutAuditedUsers } from './helpers/audited-users';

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
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.BULKGATE_APPLICATION_ID = '';
process.env.BULKGATE_APPLICATION_TOKEN = '';

installFakeRedis();

/* eslint-disable @typescript-eslint/no-require-imports -- the app must load after the Redis stand-in */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
const { ConfigProvider } =
  require('../src/modules/settings/config.provider') as typeof import('../src/modules/settings/config.provider');
/* eslint-enable @typescript-eslint/no-require-imports */

// Driver B requests the association itself. The setting is pinned for this process only; the
// environment variable is just a default that a stored setting value overrides.
ConfigProvider.setOverride('associations.driver_initiation.enabled', true);

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join('postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join('postman', 'DeliGo-TVDE-Local.postman_environment.json');
const TEMP_ENVIRONMENT = path.join('.tmp-part6-postman-env.json');
const TEMP_COLLECTION = path.join('.tmp-part6-postman-collection.json');
const PASSWORD = 'Test@12345';
const RUN = crypto.randomBytes(4).toString('hex');

interface EnvValue {
  key: string;
  value: string;
  type?: string;
  enabled?: boolean;
}

interface PostmanItem {
  name: string;
  item?: PostmanItem[];
  request?: unknown;
}

interface PostmanCollection {
  item: PostmanItem[];
  [key: string]: unknown;
}

/** The sub-folders of the role panels that hold the Part 6 requests (see postman:verify). */
const PART6_FOLDERS: ReadonlyArray<readonly [panel: string, folder: string]> = [
  ['03 - Driver Panel', 'Driver-Operator Association'],
  ['04 - TVDE Operator Panel', 'Driver-Operator Association'],
  ['04 - TVDE Operator Panel', 'Fleet Manager permissions'],
  ['04 - TVDE Operator Panel', 'Licence'],
  ['05 - Fleet Manager Panel', 'Driver-Operator Association'],
  ['06 - Admin Panel', 'Driver-Operator Association'],
];

/**
 * The Part 6 requests in the order the flow needs them. Request names are unique in the
 * collection. The permission-boundary requests live in other folders and are listed by name.
 */
const PART6_FLOW: readonly string[] = [
  'Owner onboarding status (operator id)',
  'List Drivers - search Driver A',
  'Invite Driver A (signed contract)',
  'Get association A',
  'List associations - search Driver A',
  'Driver A - available Operators',
  'Driver A - list my associations',
  'Driver A - get my association',
  'Driver A - accept invitation',
  'Owner - confirm association A',
  'Duplicate invite is refused',
  'Owner - list Fleet Manager members',
  'Owner - set Fleet Manager permissions',
  'Fleet Manager - list associations',
  'Fleet Manager - get association A',
  'Limited Fleet Manager - list associations',
  'Limited Fleet Manager - invite denied',
  'Limited Fleet Manager - members list denied',
  'Owner - suspend A',
  'Owner - reinstate A',
  'List Drivers - search Driver C',
  'Invite C without contract',
  'Driver C accepts without contract (refused)',
  'Owner - signed contract without reference (refused)',
  'Owner - add valid contract to C',
  'Driver C accepts',
  'Owner - change contract after consent (consent reset)',
  'Driver C accepts updated contract',
  'Owner - reject C',
  'Re-invite C for cancellation test',
  'Owner - cancel invitation C',
  'Re-invite C for Driver rejection',
  'Driver C rejects invitation',
  'Invite C with bad dates (refused)',
  'Invite C signed without reference (refused)',
  'List Drivers - search Driver B',
  'Driver B - available Operators',
  'Driver B - request association',
  'Owner - approve B without contract (refused)',
  'Owner - add contract to B',
  'Owner - approve B',
  'Driver B - accept approved request',
  'Admin - list associations',
  'Admin - get B',
  'Admin - force-suspend B',
  'Admin - force-terminate B',
  'Admin cannot confirm (expected 403)',
  'List Drivers - search Driver D',
  'Invite D',
  'Driver D accepts',
  'Owner - confirm D',
  'Owner - request termination of D',
  'Driver D declines termination',
  'Owner - request termination again',
  'Driver D confirms termination',
  'Driver A - request termination',
  'Owner - decline A termination',
  'Driver A - request termination again',
  'Owner - confirm A termination',
  'Operator - Record IMT licence dates (renewal)',
  'Owner - Renew IMT licence dates',
  'Owner - Past licence expiry (refused)',
  'Owner - list terminated associations',
  'Driver A - my association is terminated',
];

const buildFlowCollection = (): { collection: PostmanCollection; count: number } => {
  const collection = JSON.parse(fs.readFileSync(COLLECTION, 'utf8')) as PostmanCollection;

  const byName = new Map<string, PostmanItem[]>();
  const collect = (items: PostmanItem[]): void => {
    for (const item of items) {
      if (item.item) collect(item.item);
      else byName.set(item.name, [...(byName.get(item.name) ?? []), item]);
    }
  };
  collect(collection.item);

  const flow = PART6_FLOW.map((name) => {
    const matches = byName.get(name) ?? [];
    if (matches.length !== 1) {
      throw new Error(`Part 6 flow request "${name}" matched ${matches.length} requests.`);
    }
    return matches[0];
  });

  // A request added to a Part 6 folder but missing from the flow would silently never run.
  const inFlow = new Set(PART6_FLOW);
  const missing: string[] = [];
  for (const [panel, folder] of PART6_FOLDERS) {
    const items = collection.item.find((entry) => entry.name === panel)?.item?.find((entry) => entry.name === folder)?.item;
    if (!items?.length) throw new Error(`Missing or empty Postman folder "${panel} / ${folder}".`);
    for (const item of items) if (!inFlow.has(item.name)) missing.push(`${panel} / ${folder} / ${item.name}`);
  }
  if (missing.length > 0) {
    throw new Error(`Requests missing from PART6_FLOW:\n - ${missing.join('\n - ')}`);
  }

  return { collection: { ...collection, item: flow }, count: flow.length };
};

async function login(
  baseUrl: string,
  route: string,
  email: string,
  password: string,
): Promise<string> {
  const response = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const payload = (await response.json()) as {
    data?: { tokens?: { accessToken?: string } };
    message?: string;
  };
  const token = payload.data?.tokens?.accessToken;
  if (!response.ok || !token) {
    throw new Error(`Login failed for ${route}: ${response.status} ${payload.message ?? ''}`);
  }
  return token;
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
        data: { userId: user.id, kycStatus: 'PENDING_DOCS', accountStatus: 'ACTIVE' },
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
    // The API only accepts contract URLs under its own file-storage base URL.
    const storageBase = (
      process.env.RUSTFS_PUBLIC_URL ?? `${process.env.RUSTFS_ENDPOINT}/${process.env.RUSTFS_BUCKET}`
    ).replace(/\/+$/, '');
    setEnv(values, 'associationContractUrl', `${storageBase}/association-contracts/e2e-contract.pdf`);
    setEnv(values, 'associationLicenceExpiresAt', '2027-12-31T00:00:00.000Z');

    const activeServer = http.createServer(createApp());
    server = activeServer;
    await new Promise<void>((resolve) => activeServer.listen(0, '127.0.0.1', () => resolve()));
    const address = activeServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;
    setEnv(values, 'baseUrl', baseUrl);

    // The sign-in requests live in the shared authentication folder, so the tokens the Part 6
    // requests read are stored here instead.
    const envValue = (key: string): string => {
      const found = values.find((item) => item.key === key)?.value;
      if (!found) throw new Error(`Environment value "${key}" is not set.`);
      return found;
    };
    const ownerToken = await login(baseUrl, '/auth/operator/login', envValue('ownerEmail'), envValue('ownerPassword'));
    setEnv(values, 'ownerToken', ownerToken);
    setEnv(values, 'operatorToken', ownerToken);
    // "Owner onboarding status (operator id)" sits in the Onboarding folder and reads
    // {{newOperatorToken}}, the token of a freshly signed-up Operator; Part 6 needs the owner's id.
    setEnv(values, 'newOperatorToken', ownerToken);
    setEnv(values, 'fmToken', await login(baseUrl, '/auth/fleet-manager/login', envValue('fmEmail'), envValue('fmPassword')));
    setEnv(values, 'fmLimitedToken', await login(baseUrl, '/auth/fleet-manager/login', envValue('fmLimitedEmail'), envValue('fmLimitedPassword')));
    setEnv(values, 'adminToken', await login(baseUrl, '/auth/admin/login', envValue('adminEmail'), envValue('adminPassword')));
    for (const tag of ['A', 'B', 'C', 'D']) {
      setEnv(values, `driver${tag}Token`, await login(baseUrl, '/auth/driver/login', envValue(`driver${tag}Email`), envValue(`driver${tag}Password`)));
    }

    const flow = buildFlowCollection();
    fs.writeFileSync(TEMP_COLLECTION, JSON.stringify(flow.collection, null, 2) + '\n', 'utf8');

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
    console.log(`Collection: ${COLLECTION} (${flow.count} Part 6 requests in flow order)\n`);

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
        // The Admin force-suspend/terminate requests write append-only audit entries that keep the
        // Driver they name, so only the accounts no audit entry mentions are removed.
        const removable = await withoutAuditedUsers(prisma, createdUserIds);
        await prisma.user.deleteMany({ where: { id: { in: removable } } });
      }
      await prisma.tvdeOperator.update({
        where: { id: operator.id },
        data: {
          licenceIssuedAt: operator.licenceIssuedAt,
          licenceExpiresAt: operator.licenceExpiresAt,
        },
      });
    } finally {
      for (const temp of [TEMP_ENVIRONMENT, TEMP_COLLECTION]) {
        if (fs.existsSync(temp)) fs.unlinkSync(temp);
      }
      if (server) server.close();
      await prisma.$disconnect();
    }
  }
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
