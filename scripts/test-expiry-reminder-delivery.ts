/**
 * Part 11, Step 5.7 and pre-enable hardening: delivery, queues, worker, recipient audience and
 * ledger status (expiry-reminder.delivery.ts, .audience.ts, .status.ts,
 * queues/expiry-reminder.runtime.ts).
 *
 * Real PostgreSQL and Redis; Firebase and Resend are stubs (one group drives the real Resend SDK
 * with `fetch` replaced). Nothing is ever sent.
 *
 * SAFETY. Opt-in and local only. It never reads .env, DATABASE_URL or REDIS_URL. It needs
 *   EXPIRY_REMINDER_DELIVERY_TEST_URL        localhost PostgreSQL, database name "throwaway..."
 *   EXPIRY_REMINDER_DELIVERY_TEST_REDIS_URL  localhost Redis on a port other than 6379
 * refuses a database that already holds users, uses its own Redis key prefix and removes
 * everything it created.
 *   docker run -d --rm --name pg-delivery-test -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55438:5432 postgres:16
 *   docker run -d --rm --name redis-delivery-test -p 127.0.0.1:56390:6379 redis:7-alpine
 *   # create database throwaway_expiry_delivery, then apply the migrations to it:
 *   DOTENV_CONFIG_PATH=/dev/null DATABASE_URL=<URL> DIRECT_URL=<URL> npx prisma migrate deploy
 *   EXPIRY_REMINDER_DELIVERY_TEST_URL=<URL> EXPIRY_REMINDER_DELIVERY_TEST_REDIS_URL=redis://127.0.0.1:56390 \
 *     npm run test:expiry-reminder-delivery
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type OperatorDocumentType, type UserRole } from '@prisma/client';
import { Resend } from 'resend';
import type { ExtendedPrismaClient } from '../src/config/db';
import {
  describeExpiryReminderAudience,
  parseExpiryReminderAudience,
} from '../src/modules/expiry-reminder/expiry-reminder.audience';
import {
  addLisbonDays,
  getLisbonDayStart,
  getLisbonToday,
} from '../src/modules/expiry-reminder/expiry-reminder.date';
import {
  deliverExpiryReminder,
  dispatchDueDeliveries,
  expiryReminderIdempotencyKey,
  type DeliveryResult,
  type ExpiryDeliveryDb,
  type ExpiryDeliveryDeps,
} from '../src/modules/expiry-reminder/expiry-reminder.delivery';
import {
  createPrismaEmailContactStore,
  type ResendClient,
  type ResendEmailPayload,
  type ResendEmailResponse,
} from '../src/modules/expiry-reminder/expiry-reminder.email';
import {
  createPrismaPushTokenStore,
  type PushMessage,
} from '../src/modules/expiry-reminder/expiry-reminder.push';
import { reconcileExpiryReminders } from '../src/modules/expiry-reminder/expiry-reminder.reconciler';
import { summarizeExpiryReminderLedger } from '../src/modules/expiry-reminder/expiry-reminder.status';
import {
  createExpiryReminderRuntime,
  EXPIRY_DELIVERY_RATE_LIMIT,
  EXPIRY_RECONCILE_CRON,
  EXPIRY_RECONCILE_SCHEDULER_ID,
  expiryDeliveryJobId,
  type ExpiryReminderRuntime,
} from '../src/queues/expiry-reminder.runtime';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

const refuse = (message: string): never => {
  console.error(`⛔ Refusing to run: ${message} (see the header of this file). Nothing was run.`);
  process.exit(1);
};
const localUrl = (name: string): URL => {
  const value = process.env[name];
  if (!value) return refuse(`${name} is not set`);
  try {
    const url = new URL(value);
    const overrides = url.searchParams.getAll('host');
    const hosts = overrides.length ? overrides : [url.hostname];
    if (!hosts.every((host) => LOCAL_HOSTS.has(host))) return refuse(`${name} is not local`);
    return url;
  } catch {
    return refuse(`${name} is not a valid URL`);
  }
};
const databaseUrl = localUrl('EXPIRY_REMINDER_DELIVERY_TEST_URL');
if (!databaseUrl.pathname.replace(/^\//, '').startsWith('throwaway')) {
  refuse('the database name must start with "throwaway"');
}
const redisUrl = localUrl('EXPIRY_REMINDER_DELIVERY_TEST_REDIS_URL');
if (!redisUrl.port || redisUrl.port === '6379') {
  refuse('use a throwaway Redis on a port other than 6379');
}
const connection = { host: redisUrl.hostname, port: Number(redisUrl.port) };

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: databaseUrl.toString() }),
});
const db: ExpiryDeliveryDb = prisma;
// Compile-time only: the app's extended client must be accepted too.
const extendedClientIsAccepted = (client: ExtendedPrismaClient): ExpiryDeliveryDb => client;
void extendedClientIsAccepted;

const runId = crypto.randomBytes(4).toString('hex');

// ---- output capture -------------------------------------------------------------------------

/** Everything printed by code under test or returned by it: checked for personal data. */
const captured: string[] = [];
const realConsole = { ...console };
let reporting = false;
for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
  console[method] = (...args: unknown[]): void => {
    if (reporting) realConsole[method](...args);
    else captured.push(args.map((a) => String(a)).join(' '));
  };
}
const say = (message: string): void => {
  reporting = true;
  console.log(message);
  reporting = false;
};

let passed = 0;
const failures: string[] = [];

// ---- fixtures -------------------------------------------------------------------------------

const NOW = new Date('2030-07-15T12:00:00.000Z'); // 13:00 Lisbon: inside the window
const TODAY = getLisbonToday(NOW);
const MINUTE = 60_000;
const HOUR = 3_600_000;
const inDays = (n: number): Date =>
  new Date(getLisbonDayStart(addLisbonDays(TODAY, n)).getTime() + 12 * HOUR);
const at = (iso: string): Date => new Date(iso);

let userIds: string[] = [];
let operatorIds: string[] = [];
let driverProfileIds: string[] = [];
let memberIds: string[] = [];
let associationIds: string[] = [];
let operatorDocIds: string[] = [];
let driverDocIds: string[] = [];

const cleanup = async (): Promise<void> => {
  await prisma.expiryReminderDelivery.deleteMany({ where: { recipientUserId: { in: userIds } } });
  await prisma.tvdeOperatorDocument.deleteMany({ where: { id: { in: operatorDocIds } } });
  await prisma.driverDocument.deleteMany({ where: { id: { in: driverDocIds } } });
  await prisma.driverOperatorAssociation.deleteMany({ where: { id: { in: associationIds } } });
  await prisma.operatorMember.deleteMany({ where: { id: { in: memberIds } } });
  await prisma.driverProfile.deleteMany({ where: { id: { in: driverProfileIds } } });
  await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  userIds = [];
  operatorIds = [];
  driverProfileIds = [];
  memberIds = [];
  associationIds = [];
  operatorDocIds = [];
  driverDocIds = [];
};

let seq = 0;
const makeUser = async (role: UserRole): Promise<string> => {
  seq += 1;
  const user = await prisma.user.create({
    data: {
      referralCode: `DLV-${runId}-${seq}`,
      role,
      email: `${runId}.${seq}@delivery.example`,
      isEmailVerified: true,
      fcmToken: `fcm-token-${runId}-${seq}-PRIVATE`,
    },
    select: { id: true },
  });
  userIds.push(user.id);
  return user.id;
};

const makeDriver = async (
  expiry: Date = inDays(10),
  operatorId?: string,
): Promise<{ userId: string; profileId: string; docId: string; associationId?: string }> => {
  const userId = await makeUser('DRIVER');
  const profile = await prisma.driverProfile.create({ data: { userId }, select: { id: true } });
  driverProfileIds.push(profile.id);
  const doc = await prisma.driverDocument.create({
    data: {
      driverProfileId: profile.id,
      drivingLicenseExpiresAt: expiry,
      verificationStatus: 'APPROVED',
    },
    select: { id: true },
  });
  driverDocIds.push(doc.id);
  let associationId: string | undefined;
  if (operatorId) {
    const association = await prisma.driverOperatorAssociation.create({
      data: {
        driverProfileId: profile.id,
        tvdeOperatorId: operatorId,
        status: 'ACTIVE',
        initiatedBy: 'DRIVER',
        driverConsentAt: new Date(),
        operatorApprovedAt: new Date(),
      },
      select: { id: true },
    });
    associationId = association.id;
    associationIds.push(association.id);
  }
  return { userId, profileId: profile.id, docId: doc.id, associationId };
};

const makeOperator = async (
  licenceExpiresAt: Date | null = null,
): Promise<{ operatorId: string; ownerUserId: string }> => {
  const ownerUserId = await makeUser('TVDE_OPERATOR');
  const operator = await prisma.tvdeOperator.create({
    data: { userId: ownerUserId, status: 'APPROVED', licenceExpiresAt },
    select: { id: true },
  });
  operatorIds.push(operator.id);
  return { operatorId: operator.id, ownerUserId };
};

const makeManager = async (operatorId: string): Promise<{ userId: string; memberId: string }> => {
  const userId = await makeUser('FLEET_MANAGER');
  const member = await prisma.operatorMember.create({
    data: { userId, tvdeOperatorId: operatorId, status: 'ACTIVE' },
    select: { id: true },
  });
  memberIds.push(member.id);
  return { userId, memberId: member.id };
};

const addDoc = async (
  operatorId: string,
  spec: {
    version?: number;
    expiresAt?: Date;
    status?: 'VERIFIED' | 'SUBMITTED';
    type?: OperatorDocumentType;
  } = {},
): Promise<string> => {
  const doc = await prisma.tvdeOperatorDocument.create({
    data: {
      operatorId,
      type: spec.type ?? 'IBAN_PROOF',
      fileUrl: `https://files.test/${runId}`,
      version: spec.version ?? 1,
      isCurrent: true,
      status: spec.status ?? 'VERIFIED',
      expiresAt: spec.expiresAt ?? inDays(10),
      uploadedById: 'test',
    },
    select: { id: true },
  });
  operatorDocIds.push(doc.id);
  return doc.id;
};

// ---- provider stubs -------------------------------------------------------------------------

type PushBehaviour = () => Promise<string>;
type EmailBehaviour = () => Promise<ResendEmailResponse>;

const providers = {
  pushes: [] as PushMessage[],
  emails: [] as Array<{ payload: ResendEmailPayload; idempotencyKey?: string }>,
  push: (async () => `projects/test/messages/${crypto.randomUUID()}`) as PushBehaviour,
  email: (async () => ({ data: { id: crypto.randomUUID() }, error: null })) as EmailBehaviour,
};
const defaultPush = providers.push;
const defaultEmail = providers.email;
const resetProviders = (): void => {
  providers.pushes = [];
  providers.emails = [];
  providers.push = defaultPush;
  providers.email = defaultEmail;
};

const firebaseError = (code: string): PushBehaviour => {
  return () =>
    Promise.reject(
      Object.assign(new Error(`provider text naming leak@delivery.example (${code})`), { code }),
    );
};
const resendError = (name: string, statusCode: number | null): EmailBehaviour => {
  return async () => ({ data: null, error: { name, statusCode } });
};

const messaging = {
  send: (message: PushMessage): Promise<string> => {
    providers.pushes.push(message);
    return providers.push();
  },
};
const resendStub: ResendClient = {
  emails: {
    send: (payload, options) => {
      providers.emails.push({ payload, idempotencyKey: options?.idempotencyKey });
      return providers.email();
    },
  },
};

let clock = NOW;
const senders = (): Pick<ExpiryDeliveryDeps, 'push' | 'email'> => ({
  push: { messaging, tokens: createPrismaPushTokenStore(prisma) },
  email: {
    resend: resendStub,
    from: 'reminders@delivery.example',
    contacts: createPrismaEmailContactStore(prisma),
  },
});
const deps = (overrides: Partial<ExpiryDeliveryDeps> = {}): ExpiryDeliveryDeps => ({
  db,
  now: () => clock,
  audience: 'ALL',
  random: () => 0.5, // no jitter; test-expiry-reminder-retry.ts covers it
  ...senders(),
  ...overrides,
});

const deliver = async (
  id: string,
  overrides: Partial<ExpiryDeliveryDeps> = {},
): Promise<DeliveryResult> => {
  const result = await deliverExpiryReminder(deps(overrides), id);
  captured.push(JSON.stringify(result));
  return result;
};

// ---- ledger helpers -------------------------------------------------------------------------

const ledger = () =>
  prisma.expiryReminderDelivery.findMany({
    where: { recipientUserId: { in: userIds } },
    orderBy: [{ recipientUserId: 'asc' }, { documentKind: 'asc' }, { channel: 'asc' }],
  });
const rowOf = (id: string) => prisma.expiryReminderDelivery.findUniqueOrThrow({ where: { id } });
const idOf = async (userId: string, channel: 'PUSH' | 'EMAIL'): Promise<string> => {
  const row = await prisma.expiryReminderDelivery.findFirstOrThrow({
    where: { recipientUserId: userId, channel },
    orderBy: { documentKind: 'asc' },
  });
  return row.id;
};
const reconcile = (): Promise<unknown> => reconcileExpiryReminders(prisma, { now: clock });
/** One driver with its two PENDING ledger rows. */
const driverRows = async (
  expiry?: Date,
): Promise<{ userId: string; profileId: string; docId: string; push: string; email: string }> => {
  const driver = await makeDriver(expiry);
  await reconcile();
  return {
    ...driver,
    push: await idOf(driver.userId, 'PUSH'),
    email: await idOf(driver.userId, 'EMAIL'),
  };
};
const sendCount = (): number => providers.pushes.length + providers.emails.length;

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  clock = NOW;
  resetProviders();
  try {
    await fn();
    passed += 1;
    say(`  ✓ ${name}`);
  } catch (error) {
    failures.push(name);
    say(`  ✗ ${name}\n    ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await cleanup();
  }
};

const waitFor = async (label: string, condition: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
};

// ---- tests ----------------------------------------------------------------------------------

const main = async (): Promise<void> => {
  if ((await prisma.user.count()) > 0) refuse('the database already holds users');
  say('Part 11 / Step 5.7: expiry reminder delivery\n');

  say('Successful delivery');
  await test('Push: sent once, SENT with provider id, lease cleared, content from the row', async () => {
    const d = await driverRows();
    providers.push = async () => 'projects/test/messages/abc';
    assert.deepEqual(await deliver(d.push), { outcome: 'SENT' });
    assert.equal(providers.pushes.length, 1);
    const [message] = providers.pushes;
    assert.match(
      message.notification.title,
      /Driving Licence expires on \d{1,2} [A-Z][a-z]+ \d{4}$/,
    );
    assert.deepEqual(message.data, {
      type: 'EXPIRY_REMINDER',
      documentKind: 'DRIVING_LICENCE',
      expiryDate: '2030-07-25',
      milestone: '15',
    });
    const row = await rowOf(d.push);
    assert.equal(row.status, 'SENT');
    assert.equal(row.providerMessageId, 'projects/test/messages/abc');
    assert.equal(row.sentAt?.getTime(), NOW.getTime());
    assert.equal(row.attempts, 1);
    assert.equal(row.leaseOwner, null);
    assert.equal(row.leaseUntil, null);
    assert.equal(row.outcomeCode, null);
  });

  await test('Email: sent once with the ledger-derived idempotency key', async () => {
    const d = await driverRows();
    assert.deepEqual(await deliver(d.email), { outcome: 'SENT' });
    assert.equal(providers.emails.length, 1);
    assert.equal(providers.emails[0].idempotencyKey, expiryReminderIdempotencyKey(d.email));
    assert.match(providers.emails[0].payload.subject, /Driving Licence/);
    assert.match(providers.emails[0].payload.html, /25 July 2030/);
    assert.equal((await rowOf(d.email)).status, 'SENT');
  });

  await test('the two channels are independent: a dead push does not touch the email', async () => {
    const d = await driverRows();
    providers.push = firebaseError('messaging/registration-token-not-registered');
    assert.deepEqual(await deliver(d.push), { outcome: 'FAILED', code: 'PUSH_TOKEN_INVALID' });
    assert.deepEqual(await deliver(d.email), { outcome: 'SENT' });
    assert.equal((await rowOf(d.push)).status, 'FAILED');
    assert.equal((await rowOf(d.email)).status, 'SENT');
  });

  say('\nEligibility of the ledger row');
  await test('SKIPPED, SENT, CANCELLED and FAILED rows are never delivered or changed', async () => {
    const d = await driverRows();
    for (const status of ['SKIPPED', 'SENT', 'CANCELLED', 'FAILED'] as const) {
      await prisma.expiryReminderDelivery.update({ where: { id: d.push }, data: { status } });
      const before = await rowOf(d.push);
      assert.deepEqual(await deliver(d.push), { outcome: 'NOT_PROCESSED', code: 'TERMINAL' });
      assert.deepEqual(await rowOf(d.push), before);
    }
    assert.equal(sendCount(), 0);
    assert.equal((await deliver('no-such-row')).code, 'NOT_FOUND');
  });

  await test('a row whose nextAttemptAt is in the future is not sent', async () => {
    const d = await driverRows();
    await prisma.expiryReminderDelivery.update({
      where: { id: d.push },
      data: { nextAttemptAt: new Date(NOW.getTime() + MINUTE) },
    });
    assert.equal((await deliver(d.push)).code, 'NOT_DUE');
    assert.equal(sendCount(), 0);
  });

  say('\nDelivery window');
  await test('21:00 and 07:59:59 Lisbon: nothing sent, held until 08:00', async () => {
    const d = await driverRows();
    clock = at('2030-07-15T20:00:00.000Z'); // 21:00 Lisbon
    assert.equal((await deliver(d.push)).code, 'OUTSIDE_WINDOW');
    let row = await rowOf(d.push);
    assert.equal(row.status, 'PENDING');
    assert.equal(row.attempts, 0);
    assert.equal(row.nextAttemptAt?.toISOString(), '2030-07-16T07:00:00.000Z');
    clock = at('2030-07-16T06:59:59.000Z');
    assert.equal((await deliver(d.email)).code, 'OUTSIDE_WINDOW');
    row = await rowOf(d.email);
    assert.equal(row.nextAttemptAt?.toISOString(), '2030-07-16T07:00:00.000Z');
    assert.equal(sendCount(), 0);
  });

  await test('08:00 and 20:59:59 Lisbon are inside the window', async () => {
    const d = await driverRows();
    clock = at('2030-07-15T07:00:00.000Z');
    assert.equal((await deliver(d.push)).outcome, 'SENT');
    clock = at('2030-07-15T19:59:59.000Z');
    assert.equal((await deliver(d.email)).outcome, 'SENT');
  });

  say('\nRevalidation at delivery time (stale jobs)');
  const staleDriver: Array<
    [string, (d: Awaited<ReturnType<typeof driverRows>>) => Promise<unknown>, string]
  > = [
    [
      'licence renewed (far-future expiry)',
      (d) =>
        prisma.driverDocument.update({
          where: { id: d.docId },
          data: { drivingLicenseExpiresAt: inDays(900) },
        }),
      'SOURCE_NOT_ELIGIBLE',
    ],
    [
      'expiry date changed within the reminder window',
      (d) =>
        prisma.driverDocument.update({
          where: { id: d.docId },
          data: { drivingLicenseExpiresAt: inDays(12) },
        }),
      'EXPIRY_CHANGED',
    ],
    [
      'document no longer APPROVED',
      (d) =>
        prisma.driverDocument.update({
          where: { id: d.docId },
          data: { verificationStatus: 'REJECTED' },
        }),
      'SOURCE_NOT_ELIGIBLE',
    ],
    [
      'driver account suspended',
      (d) => prisma.user.update({ where: { id: d.userId }, data: { status: 'SUSPENDED' } }),
      'SOURCE_NOT_ELIGIBLE',
    ],
    [
      'driver profile deleted',
      (d) => prisma.driverProfile.update({ where: { id: d.profileId }, data: { isDeleted: true } }),
      'SOURCE_NOT_ELIGIBLE',
    ],
    [
      'a later milestone now applies (5 days on)',
      async () => {
        clock = new Date(NOW.getTime() + 5 * 24 * HOUR);
      },
      'MILESTONE_SUPERSEDED',
    ],
    [
      'the document has expired',
      async () => {
        clock = new Date(NOW.getTime() + 11 * 24 * HOUR);
      },
      'SOURCE_NOT_ELIGIBLE',
    ],
  ];
  for (const [name, change, code] of staleDriver) {
    await test(`${name}: both channels CANCELLED / ${code}, nothing sent`, async () => {
      const d = await driverRows();
      await change(d);
      for (const id of [d.push, d.email]) {
        assert.deepEqual(await deliver(id), { outcome: 'CANCELLED', code });
        const row = await rowOf(id);
        assert.equal(row.status, 'CANCELLED');
        assert.equal(row.outcomeCode, code);
        assert.equal(row.leaseOwner, null);
      }
      assert.equal(sendCount(), 0);
    });
  }

  await test('Fleet Manager removed or association ended: their rows CANCELLED, the Driver still told', async () => {
    const op = await makeOperator();
    const removed = await makeManager(op.operatorId);
    const stays = await makeManager(op.operatorId);
    const driver = await makeDriver(inDays(10), op.operatorId);
    await reconcile();
    await prisma.operatorMember.update({
      where: { id: removed.memberId },
      data: { status: 'REMOVED' },
    });
    assert.deepEqual(await deliver(await idOf(removed.userId, 'PUSH')), {
      outcome: 'CANCELLED',
      code: 'RECIPIENT_NOT_ELIGIBLE',
    });
    await prisma.driverOperatorAssociation.update({
      where: { id: driver.associationId! },
      data: { status: 'SUSPENDED' },
    });
    assert.equal((await deliver(await idOf(stays.userId, 'EMAIL'))).code, 'RECIPIENT_NOT_ELIGIBLE');
    assert.equal(sendCount(), 0);
    assert.equal((await deliver(await idOf(driver.userId, 'PUSH'))).outcome, 'SENT');
  });

  await test('Operator suspended: its document and IMT licence reminders are CANCELLED', async () => {
    const op = await makeOperator(inDays(10));
    await addDoc(op.operatorId);
    await reconcile();
    await prisma.tvdeOperator.update({
      where: { id: op.operatorId },
      data: { status: 'SUSPENDED' },
    });
    const rows = await ledger();
    assert.equal(rows.length, 4);
    for (const row of rows) assert.equal((await deliver(row.id)).code, 'SOURCE_NOT_ELIGIBLE');
    assert.equal(sendCount(), 0);
  });

  await test('Operator document replaced: pending or re-dated cancels, same date still sends', async () => {
    const make = async (next: Parameters<typeof addDoc>[1]): Promise<DeliveryResult> => {
      const op = await makeOperator();
      const v1 = await addDoc(op.operatorId);
      await reconcile();
      await prisma.tvdeOperatorDocument.update({ where: { id: v1 }, data: { isCurrent: false } });
      await addDoc(op.operatorId, { version: 2, ...next });
      return deliver(await idOf(op.ownerUserId, 'EMAIL'));
    };
    assert.equal((await make({ status: 'SUBMITTED' })).code, 'SOURCE_NOT_ELIGIBLE');
    assert.equal((await make({ expiresAt: inDays(12) })).code, 'EXPIRY_CHANGED');
    assert.equal((await make({})).outcome, 'SENT');
    assert.equal(sendCount(), 1);
  });

  await test('IMT licence date changed: CANCELLED / EXPIRY_CHANGED', async () => {
    const op = await makeOperator(inDays(10));
    await reconcile();
    await prisma.tvdeOperator.update({
      where: { id: op.operatorId },
      data: { licenceExpiresAt: inDays(14) },
    });
    assert.equal((await deliver(await idOf(op.ownerUserId, 'PUSH'))).code, 'EXPIRY_CHANGED');
  });

  await test('a revalidation query failure sends nothing and is retried later', async () => {
    const d = await driverRows();
    const broken = {
      ...db,
      expiryReminderDelivery: prisma.expiryReminderDelivery,
      driverDocument: { findMany: () => Promise.reject(new Error('leak@delivery.example')) },
    } as unknown as ExpiryDeliveryDb;
    assert.deepEqual(await deliver(d.push, { db: broken }), {
      outcome: 'RETRY_SCHEDULED',
      code: 'REVALIDATION_FAILED',
    });
    assert.equal(sendCount(), 0);
    assert.equal((await rowOf(d.push)).status, 'RETRY_WAIT');
  });

  say('\nChannel gone or suppressed at send time');
  await test('token removed / email unverified / email removed since reconciliation: SKIPPED', async () => {
    const a = await driverRows();
    await prisma.user.update({ where: { id: a.userId }, data: { fcmToken: null } });
    assert.deepEqual(await deliver(a.push), { outcome: 'SKIPPED', code: 'NO_PUSH_TOKEN' });
    await prisma.user.update({ where: { id: a.userId }, data: { isEmailVerified: false } });
    assert.deepEqual(await deliver(a.email), { outcome: 'SKIPPED', code: 'EMAIL_NOT_VERIFIED' });
    const b = await driverRows();
    await prisma.user.update({ where: { id: b.userId }, data: { email: null } });
    assert.deepEqual(await deliver(b.email), { outcome: 'SKIPPED', code: 'NO_EMAIL' });
    assert.equal(sendCount(), 0);
    assert.equal((await rowOf(a.push)).status, 'SKIPPED');
  });

  await test('a suppressed (dev test) address is SKIPPED, never reported as sent', async () => {
    const d = await driverRows();
    const { email } = senders();
    const result = await deliver(d.email, {
      email: { ...email, isSuppressedAddress: (a) => a.endsWith('@delivery.example') },
    });
    assert.deepEqual(result, { outcome: 'SKIPPED', code: 'DEV_TEST_RECIPIENT' });
    assert.equal(providers.emails.length, 0);
  });

  say('\nProvider failures and retries');
  await test('retryable Firebase failure: RETRY_WAIT with backoff, then SENT when due', async () => {
    const d = await driverRows();
    providers.push = firebaseError('messaging/server-unavailable');
    assert.deepEqual(await deliver(d.push), {
      outcome: 'RETRY_SCHEDULED',
      code: 'PUSH_PROVIDER_UNAVAILABLE',
    });
    let row = await rowOf(d.push);
    assert.equal(row.status, 'RETRY_WAIT');
    assert.equal(row.attempts, 1);
    assert.equal(row.lastErrorCode, 'PUSH_PROVIDER_UNAVAILABLE');
    assert.equal(row.nextAttemptAt?.getTime(), NOW.getTime() + 5 * MINUTE);
    assert.equal(row.sentAt, null);
    assert.equal(row.leaseOwner, null);
    assert.equal((await deliver(d.push)).code, 'NOT_DUE');
    assert.equal(providers.pushes.length, 1);
    clock = row.nextAttemptAt!;
    providers.push = defaultPush;
    assert.equal((await deliver(d.push)).outcome, 'SENT');
    row = await rowOf(d.push);
    assert.equal(row.attempts, 2);
    assert.equal(providers.pushes.length, 2);
  });

  await test('retryable Resend failure: same idempotency key and payload on every attempt', async () => {
    const d = await driverRows();
    providers.email = resendError('rate_limit_exceeded', 429);
    assert.equal((await deliver(d.email)).code, 'EMAIL_RATE_LIMITED');
    clock = (await rowOf(d.email)).nextAttemptAt!;
    assert.equal((await deliver(d.email)).outcome, 'RETRY_SCHEDULED');
    assert.equal(
      (await rowOf(d.email)).nextAttemptAt?.getTime(),
      clock.getTime() + 15 * MINUTE, // the second delay
    );
    clock = (await rowOf(d.email)).nextAttemptAt!;
    providers.email = defaultEmail;
    assert.equal((await deliver(d.email)).outcome, 'SENT');
    assert.equal(providers.emails.length, 3);
    assert.deepEqual(
      [...new Set(providers.emails.map((e) => e.idempotencyKey))],
      [expiryReminderIdempotencyKey(d.email)],
    );
    assert.equal(new Set(providers.emails.map((e) => JSON.stringify(e.payload))).size, 1);
  });

  await test('email: a hanging provider is retryable (PROVIDER_TIMEOUT)', async () => {
    const d = await driverRows();
    providers.email = () => new Promise<ResendEmailResponse>(() => undefined); // never answers
    assert.deepEqual(await deliver(d.email, { sendTimeoutMs: 50 }), {
      outcome: 'RETRY_SCHEDULED',
      code: 'PROVIDER_TIMEOUT',
    });
  });

  await test('push: timeout, network and unknown errors may have delivered, so no retry', async () => {
    const hang: PushBehaviour = () => new Promise<string>(() => undefined);
    const cases: Array<[PushBehaviour, string]> = [
      [hang, 'PROVIDER_TIMEOUT'],
      [firebaseError('app/network-error'), 'PUSH_NETWORK_ERROR'],
      [firebaseError('app/network-timeout'), 'PUSH_NETWORK_ERROR'],
      [firebaseError('messaging/something-new'), 'PUSH_UNKNOWN_ERROR'],
    ];
    for (const [behaviour, why] of cases) {
      const d = await driverRows();
      providers.push = behaviour;
      assert.deepEqual(await deliver(d.push, { sendTimeoutMs: 50 }), {
        outcome: 'FAILED',
        code: 'DELIVERY_UNCONFIRMED',
      });
      const row = await rowOf(d.push);
      assert.equal(row.status, 'FAILED');
      assert.equal(row.lastErrorCode, why);
      assert.equal(row.nextAttemptAt, null);
      assert.equal((await deliver(d.push)).code, 'TERMINAL');
    }
    assert.equal(providers.pushes.length, cases.length);
  });

  await test('real Resend SDK: a network failure then success send the same Idempotency-Key', async () => {
    const d = await driverRows();
    const keys: Array<string | null> = [];
    const originalFetch = globalThis.fetch;
    let attempt = 0;
    globalThis.fetch = async (_url: unknown, init?: RequestInit) => {
      keys.push(new Headers(init?.headers).get('Idempotency-Key'));
      attempt += 1;
      if (attempt === 1) throw new Error('ECONNRESET');
      return new Response(JSON.stringify({ id: 'real-sdk-id' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    try {
      const email = { ...senders().email, resend: new Resend('re_test_not_a_real_key') };
      assert.equal((await deliver(d.email, { email })).code, 'EMAIL_PROVIDER_UNAVAILABLE');
      clock = (await rowOf(d.email)).nextAttemptAt!;
      assert.equal((await deliver(d.email, { email })).outcome, 'SENT');
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.deepEqual(keys, [
      expiryReminderIdempotencyKey(d.email),
      expiryReminderIdempotencyKey(d.email),
    ]);
    assert.equal((await rowOf(d.email)).providerMessageId, 'real-sdk-id');
  });

  await test('permanent failures are FAILED at once and never retried', async () => {
    const d = await driverRows();
    providers.push = firebaseError('messaging/registration-token-not-registered');
    providers.email = resendError('validation_error', 422);
    assert.equal((await deliver(d.push)).code, 'PUSH_TOKEN_INVALID');
    assert.equal((await deliver(d.email)).code, 'EMAIL_REQUEST_REJECTED');
    for (const id of [d.push, d.email]) {
      const row = await rowOf(id);
      assert.equal(row.status, 'FAILED');
      assert.equal(row.nextAttemptAt, null);
      assert.equal(row.sentAt, null);
      assert.equal((await deliver(id)).code, 'TERMINAL');
    }
    assert.equal(sendCount(), 2);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: d.userId } });
    assert.equal(user.fcmToken, null); // the dead token was cleared
  });

  await test('retries stop at maxAttempts: FAILED / RETRIES_EXHAUSTED', async () => {
    const d = await driverRows();
    providers.push = firebaseError('messaging/internal-error');
    const outcomes: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      outcomes.push((await deliver(d.push)).outcome);
      clock = (await rowOf(d.push)).nextAttemptAt ?? clock;
    }
    assert.deepEqual(outcomes, [...Array<string>(7).fill('RETRY_SCHEDULED'), 'FAILED']);
    const row = await rowOf(d.push);
    assert.equal(row.outcomeCode, 'RETRIES_EXHAUSTED');
    assert.equal(row.lastErrorCode, 'PUSH_PROVIDER_UNAVAILABLE');
    assert.equal(providers.pushes.length, 8);
    assert.equal((await deliver(d.push)).code, 'TERMINAL');
  });

  await test('a retry that would fall after 21:00 waits for 08:00 the next day', async () => {
    const d = await driverRows();
    clock = at('2030-07-15T19:58:00.000Z'); // 20:58 Lisbon
    providers.push = firebaseError('messaging/server-unavailable');
    await deliver(d.push);
    // 08:00 Lisbon plus the spread over the first hour (midpoint here)
    assert.equal((await rowOf(d.push)).nextAttemptAt?.toISOString(), '2030-07-16T07:30:00.000Z');
  });

  say('\nDuplicates and restarts');
  await test('eight concurrent jobs for one row: exactly one send', async () => {
    const d = await driverRows();
    const results = await Promise.all(Array.from({ length: 8 }, () => deliver(d.push)));
    assert.equal(results.filter((r) => r.outcome === 'SENT').length, 1);
    assert.equal(providers.pushes.length, 1);
    assert.equal((await rowOf(d.push)).attempts, 1);
    assert.equal((await deliver(d.push)).code, 'TERMINAL'); // a replay after restart
    assert.equal(providers.pushes.length, 1);
  });

  const abandon = (id: string, marker: string | null, startedAgoMs: number) =>
    prisma.expiryReminderDelivery.update({
      where: { id },
      data: {
        status: 'SENDING',
        attempts: 1,
        leaseOwner: 'dead-worker',
        leaseUntil: new Date(NOW.getTime() - startedAgoMs + 5 * MINUTE),
        outcomeCode: marker,
      },
    });

  await test('a live lease is respected', async () => {
    const d = await driverRows();
    await abandon(d.push, null, MINUTE); // lease still has 4 minutes
    assert.equal((await deliver(d.push)).code, 'CLAIMED_ELSEWHERE');
    assert.equal(sendCount(), 0);
  });

  await test('worker died before the provider call: the expired lease is taken over and sent', async () => {
    const d = await driverRows();
    await abandon(d.push, null, 10 * MINUTE);
    assert.equal((await deliver(d.push)).outcome, 'SENT');
    assert.equal(providers.pushes.length, 1);
  });

  await test('worker died mid-send: Push is NOT repeated; Email repeats with the same key', async () => {
    const d = await driverRows();
    await abandon(d.push, 'SEND_IN_FLIGHT', 10 * MINUTE);
    await abandon(d.email, 'SEND_IN_FLIGHT', 10 * MINUTE);
    assert.deepEqual(await deliver(d.push), { outcome: 'FAILED', code: 'DELIVERY_UNCONFIRMED' });
    assert.equal(providers.pushes.length, 0);
    assert.equal((await deliver(d.email)).outcome, 'SENT');
    assert.equal(providers.emails[0].idempotencyKey, expiryReminderIdempotencyKey(d.email));
  });

  await test('an unconfirmed email older than the key retention is not repeated', async () => {
    const d = await driverRows();
    await abandon(d.email, 'SEND_IN_FLIGHT', 24 * HOUR);
    assert.equal((await deliver(d.email)).code, 'DELIVERY_UNCONFIRMED');
    assert.equal(sendCount(), 0);
  });

  await test('recording SENT fails after the provider accepted: no second push after the lease', async () => {
    const d = await driverRows();
    const failOnSent = {
      ...db,
      driverDocument: prisma.driverDocument,
      driverProfile: prisma.driverProfile,
      driverOperatorAssociation: prisma.driverOperatorAssociation,
      tvdeOperator: prisma.tvdeOperator,
      operatorMember: prisma.operatorMember,
      user: prisma.user,
      expiryReminderDelivery: {
        findUnique: (args: never) => prisma.expiryReminderDelivery.findUnique(args),
        updateMany: (args: { data: { status?: string } }) =>
          args.data.status === 'SENT'
            ? Promise.reject(new Error('database gone'))
            : prisma.expiryReminderDelivery.updateMany(args as never),
      },
    } as unknown as ExpiryDeliveryDb;
    await assert.rejects(() => deliver(d.push, { db: failOnSent }));
    const row = await rowOf(d.push);
    assert.equal(row.status, 'SENDING'); // never claimed as delivered
    assert.equal(row.outcomeCode, 'SEND_IN_FLIGHT');
    clock = new Date(NOW.getTime() + 6 * MINUTE);
    assert.equal((await deliver(d.push)).code, 'DELIVERY_UNCONFIRMED');
    assert.equal(providers.pushes.length, 1);
  });

  const unconfirmedEmail = async (): Promise<Awaited<ReturnType<typeof driverRows>>> => {
    const d = await driverRows();
    await abandon(d.email, 'SEND_IN_FLIGHT', 10 * MINUTE);
    return d;
  };
  const assertUnconfirmed = async (id: string, why: string | null): Promise<void> => {
    const row = await rowOf(id);
    assert.equal(row.status, 'FAILED');
    assert.equal(row.outcomeCode, 'DELIVERY_UNCONFIRMED');
    assert.equal(row.lastErrorCode, why);
    assert.equal((await deliver(id)).code, 'TERMINAL');
  };
  const unconfirmedResult = { outcome: 'FAILED', code: 'DELIVERY_UNCONFIRMED' } as const;

  await test('unconfirmed email, document now stale: not resent, and not recorded as CANCELLED', async () => {
    const d = await unconfirmedEmail();
    await prisma.driverDocument.update({
      where: { id: d.docId },
      data: { drivingLicenseExpiresAt: inDays(900) },
    });
    assert.deepEqual(await deliver(d.email), unconfirmedResult);
    assert.equal(sendCount(), 0);
    await assertUnconfirmed(d.email, 'SOURCE_NOT_ELIGIBLE');
  });

  await test('unconfirmed email, resend fails or cannot be made: stays unconfirmed, no retry', async () => {
    const a = await unconfirmedEmail();
    providers.email = resendError('rate_limit_exceeded', 429);
    assert.deepEqual(await deliver(a.email), unconfirmedResult);
    await assertUnconfirmed(a.email, 'EMAIL_RATE_LIMITED');
    const b = await unconfirmedEmail();
    await prisma.user.update({ where: { id: b.userId }, data: { isEmailVerified: false } });
    assert.deepEqual(await deliver(b.email), unconfirmedResult);
    await assertUnconfirmed(b.email, 'EMAIL_NOT_VERIFIED');
    assert.equal(providers.emails.length, 1);
  });

  await test('unconfirmed email is resent once only, even if that worker dies too', async () => {
    const a = await driverRows();
    await abandon(a.email, 'RESEND_IN_FLIGHT', 10 * MINUTE);
    assert.deepEqual(await deliver(a.email), unconfirmedResult);
    assert.equal(sendCount(), 0);

    const b = await unconfirmedEmail();
    const failOnSent = {
      ...db,
      driverDocument: prisma.driverDocument,
      driverProfile: prisma.driverProfile,
      driverOperatorAssociation: prisma.driverOperatorAssociation,
      tvdeOperator: prisma.tvdeOperator,
      operatorMember: prisma.operatorMember,
      user: prisma.user,
      expiryReminderDelivery: {
        findUnique: (args: never) => prisma.expiryReminderDelivery.findUnique(args),
        updateMany: (args: { data: { status?: string } }) =>
          args.data.status === 'SENT'
            ? Promise.reject(new Error('database gone'))
            : prisma.expiryReminderDelivery.updateMany(args as never),
      },
    } as unknown as ExpiryDeliveryDb;
    await assert.rejects(() => deliver(b.email, { db: failOnSent }));
    assert.equal((await rowOf(b.email)).outcomeCode, 'RESEND_IN_FLIGHT');
    clock = new Date(NOW.getTime() + 6 * MINUTE);
    assert.deepEqual(await deliver(b.email), unconfirmedResult);
    assert.equal(providers.emails.length, 1);
  });

  say('\nRecipient audience');
  await test('parsing: nobody by default, "all" only in production', async () => {
    const ids = (value: string | undefined, production = false): string[] | 'ALL' => {
      const audience = parseExpiryReminderAudience(value, production);
      return audience === 'ALL' ? audience : [...audience];
    };
    for (const production of [false, true]) {
      for (const value of [undefined, '', '  ', ',']) assert.deepEqual(ids(value, production), []);
      assert.deepEqual(ids(' a , b,,a ', production), ['a', 'b']);
      assert.deepEqual(ids('all,a', production), ['all', 'a']); // not "everyone"
    }
    assert.equal(ids('all', true), 'ALL');
    assert.equal(ids(' ALL ', true), 'ALL');
    assert.deepEqual(ids('all'), []);
    assert.deepEqual(ids('*', true), ['*']);
    assert.equal(describeExpiryReminderAudience(new Set(['secret-id'])), '1 allow-listed user(s)');
  });

  await test('anyone outside the audience is held: no send on either channel, nothing written', async () => {
    const d = await driverRows();
    const other = await driverRows();
    const audience = new Set([other.userId]);
    const before = [await rowOf(d.push), await rowOf(d.email)];
    for (const time of [NOW, at('2030-07-15T22:00:00.000Z')]) {
      clock = time;
      for (const id of [d.push, d.email]) {
        assert.deepEqual(await deliver(id, { audience }), {
          outcome: 'NOT_PROCESSED',
          code: 'RECIPIENT_HELD',
        });
      }
    }
    assert.deepEqual([await rowOf(d.push), await rowOf(d.email)], before);
    assert.equal(sendCount(), 0);
    clock = NOW;
    assert.equal((await deliver(other.push, { audience })).outcome, 'SENT');

    const handedOut: string[] = [];
    const enqueue = async (batch: string[]): Promise<void> => {
      handedOut.push(...batch);
    };
    await dispatchDueDeliveries(db, { now: NOW, audience: new Set(), enqueue });
    assert.deepEqual(handedOut, []);
    await dispatchDueDeliveries(db, { now: NOW, audience, enqueue });
    assert.deepEqual(handedOut, [other.email]);
  });

  say('\nLedger status');
  await test('counts by status and code, flags config errors and unconfirmed, no identifiers', async () => {
    const a = await driverRows();
    const b = await driverRows();
    providers.push = firebaseError('messaging/mismatched-credential');
    await deliver(a.push);
    await abandon(a.email, 'SEND_IN_FLIGHT', 24 * HOUR);
    await deliver(a.email);
    providers.email = resendError('rate_limit_exceeded', 429);
    await deliver(b.email);
    const before = await ledger();
    const status = await summarizeExpiryReminderLedger(prisma, NOW);
    assert.equal(status.total, 4);
    assert.deepEqual(status.byStatus, { PENDING: 1, RETRY_WAIT: 2, FAILED: 1 });
    assert.equal(status.onHold, 1); // the credential error is held, not failed
    assert.equal(status.idempotencyWindowExpired, 1);
    assert.deepEqual(status.dueNow, { PUSH: 1 });
    assert.equal(status.providerConfigErrors, 1);
    assert.equal(status.unconfirmed, 1);
    assert.equal(status.insideDeliveryWindow, true);
    const text = JSON.stringify(status);
    for (const hidden of [a.userId, a.profileId, a.push, '@delivery.example', 'fcm-token']) {
      assert.ok(!text.includes(hidden), `exposed: ${hidden}`);
    }
    assert.deepEqual(await ledger(), before); // read-only
  });

  say('\nDispatch');
  await test('only deliverable rows are handed out, in pages; nothing outside the window', async () => {
    const drivers = [];
    for (let i = 0; i < 5; i += 1) drivers.push(await makeDriver());
    await reconcile();
    const rows = await ledger();
    assert.equal(rows.length, 10);
    const set = (id: string, data: object) =>
      prisma.expiryReminderDelivery.update({ where: { id }, data });
    await set(rows[0].id, { status: 'SKIPPED' });
    await set(rows[1].id, { status: 'SENT' });
    await set(rows[2].id, { status: 'CANCELLED' });
    await set(rows[3].id, { status: 'FAILED' });
    await set(rows[4].id, { nextAttemptAt: new Date(NOW.getTime() + HOUR) });
    await set(rows[5].id, { status: 'SENDING', leaseUntil: new Date(NOW.getTime() + HOUR) });
    await set(rows[6].id, { status: 'SENDING', leaseUntil: new Date(NOW.getTime() - HOUR) });
    await set(rows[7].id, { status: 'RETRY_WAIT', nextAttemptAt: NOW });
    const pages: string[][] = [];
    const enqueue = async (ids: string[]): Promise<void> => {
      pages.push(ids);
    };
    const result = await dispatchDueDeliveries(db, {
      now: NOW,
      audience: 'ALL',
      batchSize: 3,
      enqueue,
    });
    assert.deepEqual(pages.flat().sort(), [6, 7, 8, 9].map((i) => rows[i].id).sort());
    assert.deepEqual(
      pages.map((p) => p.length),
      [3, 1],
    );
    assert.equal(result.enqueued, 4);
    pages.length = 0;
    const night = await dispatchDueDeliveries(db, {
      now: at('2030-07-15T21:00:00.000Z'),
      audience: 'ALL',
      enqueue,
    });
    assert.equal(night.enqueued, 0);
    assert.equal(pages.length, 0);
    for (const batchSize of [0, 1001, 1.5]) {
      await assert.rejects(
        () => dispatchDueDeliveries(db, { now: NOW, audience: 'ALL', batchSize, enqueue }),
        RangeError,
      );
    }
    assert.equal(sendCount(), 0);
  });

  say('\nQueue, worker and scheduler (real Redis, stub providers)');
  let prefixSeq = 0;
  const runtimeFor = (
    prefix: string,
    audience: ExpiryDeliveryDeps['audience'] = 'ALL',
  ): ExpiryReminderRuntime =>
    createExpiryReminderRuntime({
      connection,
      prefix,
      audience,
      db: prisma,
      now: () => clock,
      ...senders(),
      random: () => 0.5,
      batchSize: 2,
      rateLimit: { max: 1000, duration: 1000 },
      log: (message) => captured.push(message),
    });
  const withRuntime = async (
    fn: (runtime: ExpiryReminderRuntime, prefix: string) => Promise<void>,
  ): Promise<void> => {
    prefixSeq += 1;
    const prefix = `t57-${runId}-${prefixSeq}`;
    const runtime = runtimeFor(prefix);
    try {
      await fn(runtime, prefix);
    } finally {
      await runtime.close().catch(() => undefined);
      const janitor = runtimeFor(prefix);
      await Promise.all([janitor.reconcileWorker.close(), janitor.deliveryWorker.close()]);
      await janitor.reconcileQueue.obliterate({ force: true });
      await janitor.deliveryQueue.obliterate({ force: true });
      await janitor.close();
    }
  };
  const allIn = async (status: string, count: number): Promise<boolean> => {
    const rows = await ledger();
    return rows.length === count && rows.every((r) => r.status === status);
  };
  const drained = async (runtime: ExpiryReminderRuntime): Promise<boolean> => {
    const counts = await runtime.deliveryQueue.getJobCounts('waiting', 'active', 'delayed');
    return Object.values(counts).every((n) => n === 0);
  };

  await test('a tick reconciles, enqueues and the worker delivers each row once', () =>
    withRuntime(async (runtime) => {
      const op = await makeOperator(inDays(10));
      await makeManager(op.operatorId);
      await makeDriver(inDays(10), op.operatorId);
      await addDoc(op.operatorId);
      const { reconcile: first, dispatch } = await runtime.tick();
      const expected = first.totals.rowsInserted;
      assert.equal(expected, 10);
      assert.equal(dispatch.enqueued, expected);
      await waitFor('all rows SENT', () => allIn('SENT', expected));
      assert.equal(providers.pushes.length, 5);
      assert.equal(providers.emails.length, 5);
      assert.equal(new Set(providers.emails.map((e) => e.idempotencyKey)).size, 5);
    }));

  await test('repeated and concurrent ticks create no duplicate rows or sends', () =>
    withRuntime(async (runtime, prefix) => {
      for (let i = 0; i < 5; i += 1) await makeDriver();
      const second = runtimeFor(prefix); // a second instance on the same queues
      try {
        await Promise.all([runtime.tick(), second.tick(), runtime.tick(), second.tick()]);
        await waitFor('all rows SENT', () => allIn('SENT', 10));
        await waitFor('queue drained', () => drained(runtime));
        const again = await runtime.tick();
        assert.equal(again.reconcile.totals.rowsInserted, 0);
        assert.equal(again.dispatch.enqueued, 0);
        assert.equal(providers.pushes.length, 5);
        assert.equal(providers.emails.length, 5);
      } finally {
        await second.close();
      }
    }));

  await test('a restart neither repeats the schedule nor any delivery', () =>
    withRuntime(async (runtime, prefix) => {
      await makeDriver();
      await runtime.schedule();
      await runtime.schedule();
      await runtime.tick();
      await waitFor('rows SENT', () => allIn('SENT', 2));
      await runtime.close();
      const restarted = runtimeFor(prefix);
      try {
        await restarted.schedule();
        const schedulers = await restarted.reconcileQueue.getJobSchedulers();
        assert.equal(schedulers.length, 1);
        assert.equal(schedulers[0].key, EXPIRY_RECONCILE_SCHEDULER_ID);
        assert.equal(schedulers[0].pattern, EXPIRY_RECONCILE_CRON);
        await restarted.tick();
        await waitFor('queue drained', () => drained(restarted));
        assert.equal(sendCount(), 2);
      } finally {
        await restarted.close();
      }
    }));

  await test('the reconcile queue job runs a tick end to end', () =>
    withRuntime(async (runtime) => {
      await makeDriver();
      await runtime.reconcileQueue.add('tick', {});
      await waitFor('rows SENT', () => allIn('SENT', 2));
    }));

  await test('one waiting job per ledger row; stale and replayed jobs send nothing', () =>
    withRuntime(async (runtime) => {
      const d = await driverRows();
      await runtime.deliveryWorker.pause();
      await runtime.tick();
      await runtime.tick();
      assert.equal(await runtime.deliveryQueue.getJobCountByTypes('waiting'), 2);
      // renewed while the jobs sat in the queue
      await prisma.driverDocument.update({
        where: { id: d.docId },
        data: { drivingLicenseExpiresAt: inDays(900) },
      });
      runtime.deliveryWorker.resume();
      await waitFor('rows CANCELLED', () => allIn('CANCELLED', 2));
      assert.equal(sendCount(), 0);
      await runtime.deliveryQueue.add(
        'deliver',
        { deliveryId: d.push },
        { jobId: expiryDeliveryJobId(d.push) },
      );
      await waitFor('queue drained', () => drained(runtime));
      assert.equal(sendCount(), 0);
    }));

  await test('a retryable failure is queued again once due and then delivered', () =>
    withRuntime(async (runtime) => {
      await makeDriver();
      providers.push = firebaseError('messaging/server-unavailable');
      await runtime.tick();
      await waitFor('push waiting for retry', async () => {
        const rows = await ledger();
        return (
          rows
            .map((r) => r.status)
            .sort()
            .join() === 'RETRY_WAIT,SENT'
        );
      });
      await waitFor('queue drained', () => drained(runtime));
      assert.equal((await runtime.tick()).dispatch.enqueued, 0); // not due yet
      providers.push = defaultPush;
      clock = new Date(NOW.getTime() + 5 * MINUTE);
      assert.equal((await runtime.tick()).dispatch.enqueued, 1);
      await waitFor('rows SENT', () => allIn('SENT', 2));
      assert.equal(providers.pushes.length, 2);
      assert.equal(providers.emails.length, 1);
    }));

  await test('outside the window a tick records work and enqueues nothing', () =>
    withRuntime(async (runtime) => {
      await makeDriver();
      clock = at('2030-07-15T22:00:00.000Z');
      const result = await runtime.tick();
      assert.equal(result.reconcile.totals.rowsInserted, 2);
      assert.equal(result.dispatch.enqueued, 0);
      clock = at('2030-07-16T07:00:00.000Z'); // 08:00 Lisbon
      assert.equal((await runtime.tick()).dispatch.enqueued, 2);
      await waitFor('rows SENT', () => allIn('SENT', 2));
    }));

  await test('observe, trial, everyone: a tick sends only to the audience of that moment', () =>
    withRuntime(async (_runtime, prefix) => {
      const first = await makeDriver();
      await makeDriver();
      const run = async (
        audience: ExpiryDeliveryDeps['audience'],
        enqueued: number,
        sent: number,
      ) => {
        const staged = runtimeFor(prefix, audience);
        try {
          assert.equal((await staged.tick()).dispatch.enqueued, enqueued);
          await waitFor(`${sent} SENT`, async () => {
            const rows = await ledger();
            return rows.length === 4 && rows.filter((r) => r.status === 'SENT').length === sent;
          });
          await waitFor('queue drained', () => drained(staged));
          assert.equal(sendCount(), sent);
        } finally {
          await staged.close();
        }
      };
      await _runtime.close(); // only one worker, with one audience, at a time
      await run(new Set(), 0, 0);
      await run(new Set([first.userId]), 2, 2);
      await run('ALL', 2, 4);
    }));

  await test('provider calls are bounded by default', async () => {
    const runtime = createExpiryReminderRuntime({
      connection,
      prefix: `t57-${runId}-limits`,
      audience: 'ALL',
      db: prisma,
      now: () => clock,
      ...senders(),
    });
    try {
      assert.deepEqual(runtime.deliveryWorker.opts.limiter, EXPIRY_DELIVERY_RATE_LIMIT);
      assert.equal(runtime.deliveryWorker.opts.concurrency, 5);
      assert.equal(runtime.reconcileWorker.opts.concurrency, 1);
    } finally {
      await runtime.close();
    }
  });

  say('\nSwitch and privacy');
  await test('off unless ENABLE_EXPIRY_REMINDERS=true; production then requires a Resend key', async () => {
    const load = (extra: Record<string, string>) =>
      spawnSync(
        process.execPath,
        [
          '-r',
          'ts-node/register/transpile-only',
          '-e',
          "process.stdout.write('ENABLED=' + require('./src/config').config.expiryReminders.enabled)",
        ],
        {
          cwd: path.join(__dirname, '..'),
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH,
            DOTENV_CONFIG_PATH: '/dev/null',
            NODE_ENV: 'development',
            DATABASE_URL: 'postgresql://x:x@localhost:1/throwaway',
            JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_chars_long',
            JWT_REFRESH_SECRET: 'test_refresh_secret_that_is_at_least_32_chars',
            RUSTFS_ENDPOINT: 'http://127.0.0.1:1',
            RUSTFS_ACCESS_KEY: 'a',
            RUSTFS_SECRET_KEY: 's',
            RUSTFS_BUCKET: 'b',
            ...extra,
          },
        },
      );
    assert.match(load({}).stdout, /ENABLED=false/);
    assert.match(load({ ENABLE_EXPIRY_REMINDERS: 'false' }).stdout, /ENABLED=false/);
    assert.match(load({ ENABLE_EXPIRY_REMINDERS: '1' }).stdout, /ENABLED=false/);
    assert.match(load({ ENABLE_EXPIRY_REMINDERS: 'true' }).stdout, /ENABLED=true/);
    const production = load({ NODE_ENV: 'production', ENABLE_EXPIRY_REMINDERS: 'true' });
    assert.notEqual(production.status, 0);
    assert.match(production.stdout + production.stderr, /RESEND_API_KEY/);
  });

  await test('no address, token or provider message in results, logs or the ledger', async () => {
    const d = await driverRows();
    providers.push = firebaseError('messaging/server-unavailable');
    await deliver(d.push);
    await deliver(d.email);
    const everything = captured.join('\n') + JSON.stringify(await ledger());
    for (const secret of ['@delivery.example', 'fcm-token', 'PRIVATE', 'provider text']) {
      assert.ok(!everything.includes(secret), `leaked: ${secret}`);
    }
  });
};

main()
  .catch((error: unknown) => {
    failures.push('unexpected error');
    say(`Unexpected error: ${error instanceof Error ? error.message : String(error)}`);
  })
  .finally(async () => {
    try {
      await cleanup();
    } catch (error) {
      say(`Cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
      failures.push('cleanup');
    }
    await prisma.$disconnect();
    say(`\n${passed} passed, ${failures.length} failed`);
    if (failures.length > 0) say(`Failed: ${failures.join('; ')}`);
    process.exit(failures.length > 0 ? 1 : 0);
  });
