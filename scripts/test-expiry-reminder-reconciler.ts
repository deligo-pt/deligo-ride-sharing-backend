/**
 * Part 11, Step 5.6: the expiry reminder reconciler core
 * (src/modules/expiry-reminder/expiry-reminder.reconciler.ts).
 *
 * Against a real PostgreSQL with all migrations applied, checks that one run turns due documents
 * into ledger rows exactly as approved:
 *  - sources: Driver licence, the five Operator document types, the IMT licence; and what must NOT
 *    produce a row (IMT document rows, null expiry, non-current, non-VERIFIED, non-APPROVED
 *    Operator, past dates, more than 30 days);
 *  - milestones by Lisbon calendar day (25 -> 30, 10 -> 15, 5 -> 7, 1 -> 1, 0 -> 0, -1 / 31 -> none);
 *  - recipients (Driver, Fleet Managers, owner fallback, owner-only documents, IMT without Drivers);
 *  - channels (independent Push / Email rows, SKIPPED with a fixed code, never omitted);
 *  - idempotency (twice, concurrently, existing SENT / FAILED / CANCELLED / ... rows untouched, a new
 *    document version, a changed expiry date);
 *  - the delivery window around 08:00 / 21:00 and both DST changes;
 *  - reliability (category isolation, page failures, pagination, fixed query count, no contact
 *    data in results / logs / SELECT lists, nothing written except the ledger).
 *
 * SAFETY. Opt-in and local only. It never reads .env or DATABASE_URL: pass a throwaway LOCAL
 * database in EXPIRY_REMINDER_RECONCILER_TEST_URL. It refuses any host other than
 * localhost/127.0.0.1 and any database whose name does not start with "throwaway", refuses a
 * database that already holds users, opens no Redis connection, sends nothing and imports nothing
 * from src/ except the reconciler and the date helpers. Everything it creates is removed.
 *   docker run -d --rm --name pg-reconciler-test -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55437:5432 postgres:16
 *   # create database throwaway_expiry_reconciler, then apply the migrations to it:
 *   DOTENV_CONFIG_PATH=/dev/null DATABASE_URL=<that URL> DIRECT_URL=<that URL> npx prisma migrate deploy
 *   EXPIRY_REMINDER_RECONCILER_TEST_URL=<that URL> npm run test:expiry-reminder-reconciler
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  PrismaClient,
  type DocumentStatus,
  type DocumentVerificationStatus,
  type ExpiryReminderDeliveryStatus,
  type OperatorDocumentType,
  type OperatorStatus,
  type PreferredLanguage,
  type UserRole,
} from '@prisma/client';
import type { ExtendedPrismaClient } from '../src/config/db';
import {
  addLisbonDays,
  getLisbonDayStart,
  getLisbonToday,
} from '../src/modules/expiry-reminder/expiry-reminder.date';
import {
  reconcileExpiryReminders,
  type ExpiryReconcileResult,
  type ExpiryReconcilerDb,
} from '../src/modules/expiry-reminder/expiry-reminder.reconciler';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

const connectionString = process.env.EXPIRY_REMINDER_RECONCILER_TEST_URL;
if (!connectionString) {
  console.error(
    'EXPIRY_REMINDER_RECONCILER_TEST_URL is not set. Point it at a throwaway LOCAL PostgreSQL ' +
      '(see the header of this file). Nothing was run.',
  );
  process.exit(1);
}
try {
  const url = new URL(connectionString);
  const overrides = url.searchParams.getAll('host');
  const hosts = overrides.length ? overrides : [url.hostname];
  if (!hosts.every((host) => LOCAL_HOSTS.has(host))) throw new Error('host is not local');
  if (!url.pathname.replace(/^\//, '').startsWith('throwaway')) {
    throw new Error('database name must start with "throwaway"');
  }
} catch (error) {
  console.error(
    `⛔ Refusing to run: EXPIRY_REMINDER_RECONCILER_TEST_URL must be a URL on localhost/127.0.0.1 ` +
      `for a database whose name starts with "throwaway" (${error instanceof Error ? error.message : 'invalid URL'}).`,
  );
  process.exit(1);
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
  log: [{ emit: 'event', level: 'query' }],
});
const db: ExpiryReconcilerDb = prisma;
// Compile-time only: the app's extended client must be accepted by the reconciler too.
const extendedClientIsAccepted = (client: ExtendedPrismaClient): ExpiryReconcilerDb => client;
void extendedClientIsAccepted;

const queries: Array<{ query: string; params: string }> = [];
prisma.$on('query', (event) => queries.push({ query: event.query, params: event.params }));

let passed = 0;
const failures: string[] = [];

const runId = crypto.randomBytes(4).toString('hex');
let userIds: string[] = [];
let operatorIds: string[] = [];
let driverProfileIds: string[] = [];
let memberIds: string[] = [];
let associationIds: string[] = [];
let operatorDocIds: string[] = [];
let driverDocIds: string[] = [];
const userLabel = new Map<string, string>(); // User.id -> label
const ownerLabel = new Map<string, string>(); // DriverProfile.id / TvdeOperator.id -> label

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

/** Each scenario builds its own fixtures and removes them, so exact totals can be asserted. */
const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`  ✗ ${name}\n    ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await cleanup();
  }
};

// ---- fixtures -------------------------------------------------------------------------------

const NOW = new Date('2030-07-15T12:00:00.000Z'); // 13:00 in Lisbon summer time: inside the window
const TODAY = getLisbonToday(NOW);
const HOUR = 3_600_000;
/** Noon in Lisbon, `n` calendar days from TODAY (July/August: no DST change in between). */
const inDays = (n: number): Date =>
  new Date(getLisbonDayStart(addLisbonDays(TODAY, n)).getTime() + 12 * HOUR);

interface UserSpec {
  /** undefined: a verified address; null / '': none; false: an unverified address. */
  email?: string | null;
  emailVerified?: boolean;
  /** undefined: a token; null / '': none. */
  token?: string | null;
  language?: PreferredLanguage | null;
}
let seq = 0;
const makeUser = async (label: string, role: UserRole, spec: UserSpec = {}): Promise<string> => {
  seq += 1;
  const user = await prisma.user.create({
    data: {
      referralCode: `REC-${runId}-${seq}-${label}`.slice(0, 60),
      role,
      preferredLanguage: spec.language === undefined ? 'EN' : spec.language,
      email: spec.email === undefined ? `${runId}.${seq}@reconciler.test` : spec.email,
      isEmailVerified: spec.emailVerified ?? true,
      fcmToken: spec.token === undefined ? `fcm-token-${runId}-${seq}-PRIVATE` : spec.token,
    },
    select: { id: true },
  });
  userIds.push(user.id);
  userLabel.set(user.id, label);
  return user.id;
};

interface DriverSpec extends UserSpec {
  expiry?: Date | null;
  docStatus?: DocumentStatus;
  operatorId?: string;
}
interface DriverFixture {
  profileId: string;
  userId: string;
  docId: string;
}
const makeDriver = async (label: string, spec: DriverSpec = {}): Promise<DriverFixture> => {
  const userId = await makeUser(label, 'DRIVER', spec);
  const profile = await prisma.driverProfile.create({ data: { userId }, select: { id: true } });
  driverProfileIds.push(profile.id);
  const doc = await prisma.driverDocument.create({
    data: {
      driverProfileId: profile.id,
      drivingLicenseExpiresAt: spec.expiry === undefined ? inDays(10) : spec.expiry,
      verificationStatus: spec.docStatus ?? 'APPROVED',
    },
    select: { id: true },
  });
  driverDocIds.push(doc.id);
  if (spec.operatorId) await associate(profile.id, spec.operatorId);
  ownerLabel.set(profile.id, label);
  return { profileId: profile.id, userId, docId: doc.id };
};

const associate = async (driverProfileId: string, operatorId: string): Promise<void> => {
  const association = await prisma.driverOperatorAssociation.create({
    data: {
      driverProfileId,
      tvdeOperatorId: operatorId,
      status: 'ACTIVE',
      initiatedBy: 'DRIVER',
      driverConsentAt: new Date(),
      operatorApprovedAt: new Date(),
    },
    select: { id: true },
  });
  associationIds.push(association.id);
};

interface OperatorSpec extends UserSpec {
  status?: OperatorStatus;
  licenceExpiresAt?: Date | null;
  ownerRole?: UserRole;
}
interface OperatorFixture {
  operatorId: string;
  ownerUserId: string;
}
const makeOperator = async (label: string, spec: OperatorSpec = {}): Promise<OperatorFixture> => {
  const ownerUserId = await makeUser(`${label}-owner`, spec.ownerRole ?? 'TVDE_OPERATOR', spec);
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId: ownerUserId,
      status: spec.status ?? 'APPROVED',
      licenceExpiresAt: spec.licenceExpiresAt ?? null,
    },
    select: { id: true },
  });
  operatorIds.push(operator.id);
  ownerLabel.set(operator.id, label);
  return { operatorId: operator.id, ownerUserId };
};

const makeManager = async (
  operatorId: string,
  label: string,
  spec: UserSpec = {},
): Promise<string> => {
  const userId = await makeUser(label, 'FLEET_MANAGER', spec);
  const member = await prisma.operatorMember.create({
    data: { userId, tvdeOperatorId: operatorId, status: 'ACTIVE' },
    select: { id: true },
  });
  memberIds.push(member.id);
  return userId;
};

interface DocSpec {
  expiresAt?: Date | null;
  isCurrent?: boolean;
  status?: DocumentVerificationStatus;
  version?: number;
}
const addDoc = async (
  operatorId: string,
  type: OperatorDocumentType,
  spec: DocSpec = {},
): Promise<string> => {
  const doc = await prisma.tvdeOperatorDocument.create({
    data: {
      operatorId,
      type,
      fileUrl: `https://files.test/${runId}/${type}`,
      version: spec.version ?? 1,
      isCurrent: spec.isCurrent ?? true,
      status: spec.status ?? 'VERIFIED',
      expiresAt: spec.expiresAt === undefined ? inDays(10) : spec.expiresAt,
      uploadedById: 'test',
    },
    select: { id: true },
  });
  operatorDocIds.push(doc.id);
  return doc.id;
};

const ALLOW_LISTED: OperatorDocumentType[] = [
  'REPRESENTATIVE_ID_FRONT',
  'REPRESENTATIVE_ID_BACK',
  'PROOF_OF_REGISTERED_ADDRESS',
  'COMPANY_REGISTRATION_CERTIFICATE',
  'IBAN_PROOF',
];
const NOT_ALLOW_LISTED: OperatorDocumentType[] = [
  'NIF_CERTIFICATE',
  'IMT_LICENCE_CERTIFICATE',
  'REPRESENTATIVE_AUTHORITY',
  'OPERATOR_LIABILITY_INSURANCE',
  'OTHER',
];

// ---- helpers --------------------------------------------------------------------------------

const captured: string[] = [];
let capturing = 0;
// Installed once: while a reconciliation runs, console output is recorded instead of printed (it
// must stay silent and free of personal data); concurrent runs share the same switch.
const realConsole = { ...console };
for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
  console[method] = (...args: unknown[]): void => {
    if (capturing > 0) captured.push(args.map((a) => String(a)).join(' '));
    else realConsole[method](...args);
  };
}

/** Runs the reconciler with console output captured. */
const reconcile = async (
  now: Date = NOW,
  batchSize?: number,
  client: ExpiryReconcilerDb = db,
): Promise<ExpiryReconcileResult> => {
  capturing += 1;
  try {
    return await reconcileExpiryReminders(client, { now, batchSize });
  } finally {
    capturing -= 1;
  }
};

const ledger = () =>
  prisma.expiryReminderDelivery.findMany({
    where: { recipientUserId: { in: userIds } },
    orderBy: [
      { ownerId: 'asc' },
      { documentKind: 'asc' },
      { recipientUserId: 'asc' },
      { channel: 'asc' },
    ],
  });
type LedgerRows = Awaited<ReturnType<typeof ledger>>;

/** "label:channel:status[:outcome]" for each row, sorted. */
const describeRows = (rows: LedgerRows): string[] =>
  rows
    .map(
      (r) =>
        `${userLabel.get(r.recipientUserId) ?? '?'}:${r.channel}:${r.status}` +
        (r.outcomeCode ? `:${r.outcomeCode}` : ''),
    )
    .sort();
const recipientsOf = (rows: LedgerRows): string[] =>
  [...new Set(rows.map((r) => `${userLabel.get(r.recipientUserId)}:${r.recipientReason}`))].sort();
const sameDate = (stored: Date, date: string): boolean =>
  stored.toISOString() === `${date}T00:00:00.000Z`;

/** A throwaway wrapper that replaces `model.method` on the real client. */
const withOverrides = (
  overrides: Record<string, Record<string, (...args: never[]) => unknown>>,
): ExpiryReconcilerDb =>
  new Proxy(prisma, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      const own = overrides[String(prop)];
      if (!own || typeof value !== 'object' || value === null) return value;
      return new Proxy(value, {
        get(model, method) {
          const replaced = own[String(method)];
          if (replaced) return replaced;
          const original: unknown = Reflect.get(model, method, model);
          return typeof original === 'function'
            ? (original as (...a: unknown[]) => unknown).bind(model)
            : original;
        },
      });
    },
  });

type CreateArgs = Parameters<
  ExpiryReconcilerDb['expiryReminderDelivery']['createManyAndReturn']
>[0];
const SECRET_ERROR = 'unique violation on email secret.leak@example.com';

const checksum = async (): Promise<string> => {
  const rows = await prisma.$queryRaw<Array<{ h: string }>>`
    SELECT md5(
      (SELECT COALESCE(string_agg(t::text, '|' ORDER BY t::text), '') FROM "users" t) ||
      (SELECT COALESCE(string_agg(t::text, '|' ORDER BY t::text), '') FROM "driver_profiles" t) ||
      (SELECT COALESCE(string_agg(t::text, '|' ORDER BY t::text), '') FROM "driver_documents" t) ||
      (SELECT COALESCE(string_agg(t::text, '|' ORDER BY t::text), '') FROM "tvde_operators" t) ||
      (SELECT COALESCE(string_agg(t::text, '|' ORDER BY t::text), '') FROM "tvde_operator_documents" t) ||
      (SELECT COALESCE(string_agg(t::text, '|' ORDER BY t::text), '') FROM "operator_members" t) ||
      (SELECT COALESCE(string_agg(t::text, '|' ORDER BY t::text), '') FROM "driver_operator_associations" t)
    ) AS h`;
  return rows[0]?.h ?? '';
};

// ---- tests ----------------------------------------------------------------------------------

const main = async (): Promise<void> => {
  const existing = await prisma.user.count();
  if (existing > 0) {
    console.error(
      `⛔ Refusing to run: the database already holds ${existing} users. Use an empty throwaway ` +
        'database so exact totals can be asserted and no other data is read.',
    );
    process.exit(1);
  }

  console.log('Part 11 / Step 5.6: expiry reminder reconciler\n');

  console.log('Sources');
  await test('Driver Driving Licence: ledger rows carry the full snapshot', async () => {
    const driver = await makeDriver('drv', { language: 'PT' });
    const result = await reconcile();
    const rows = await ledger();
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.sourceType, 'DRIVER_DOCUMENT');
      assert.equal(row.ownerId, driver.profileId);
      assert.equal(row.documentKind, 'DRIVING_LICENCE');
      assert.ok(sameDate(row.expiryLocalDate, '2030-07-25'));
      assert.equal(row.expiryInstant.getTime(), inDays(10).getTime());
      assert.equal(row.sourceRowId, driver.docId);
      assert.equal(row.milestone, 15);
      assert.equal(row.recipientUserId, driver.userId);
      assert.equal(row.recipientReason, 'DRIVER_SELF');
      assert.equal(row.language, 'PT');
      assert.equal(row.status, 'PENDING');
      assert.equal(row.nextAttemptAt, null); // inside the window: due now
      assert.equal(row.attempts, 0);
    }
    assert.deepEqual(rows.map((r) => r.channel).sort(), ['EMAIL', 'PUSH']);
    assert.equal(result.totals.candidatesExamined, 1);
    assert.equal(result.totals.candidatesDue, 1);
    assert.equal(result.totals.recipientsResolved, 1);
    assert.equal(result.totals.rowsPlanned, 2);
    assert.equal(result.totals.rowsInserted, 2);
    assert.equal(result.totals.duplicateRowsSkipped, 0);
    assert.equal(result.ok, true);
  });

  await test('all five Operator document types, each its own identity, owner only', async () => {
    const op = await makeOperator('op');
    for (const type of ALLOW_LISTED) await addDoc(op.operatorId, type);
    const result = await reconcile();
    const rows = await ledger();
    assert.equal(rows.length, 10); // 5 documents x 1 recipient x 2 channels
    assert.deepEqual(
      [...new Set(rows.map((r) => r.documentKind))].sort(),
      [...ALLOW_LISTED].sort(),
    );
    assert.ok(rows.every((r) => r.sourceType === 'OPERATOR_DOCUMENT'));
    assert.ok(rows.every((r) => r.ownerId === op.operatorId));
    assert.ok(rows.every((r) => r.recipientUserId === op.ownerUserId));
    assert.ok(rows.every((r) => r.sourceRowId !== null));
    assert.equal(result.totals.candidatesExamined, 5);
    assert.equal(
      result.categories.find((c) => c.category === 'OPERATOR_DOCUMENT')?.rowsInserted,
      10,
    );
  });

  await test('Operator IMT licence from TvdeOperator.licenceExpiresAt (owner + Fleet Managers)', async () => {
    const op = await makeOperator('op', { licenceExpiresAt: inDays(10) });
    await makeManager(op.operatorId, 'fm');
    await reconcile();
    const rows = await ledger();
    assert.equal(rows.length, 4);
    assert.ok(rows.every((r) => r.sourceType === 'OPERATOR_LICENCE'));
    assert.ok(rows.every((r) => r.documentKind === 'IMT_LICENCE'));
    assert.ok(rows.every((r) => r.ownerId === op.operatorId));
    assert.ok(rows.every((r) => r.sourceRowId === null));
    assert.ok(rows.every((r) => r.milestone === 15));
  });

  await test('IMT document rows (and every non-allow-listed type) are never a source', async () => {
    const op = await makeOperator('op', { licenceExpiresAt: null });
    for (const type of NOT_ALLOW_LISTED) await addDoc(op.operatorId, type); // VERIFIED, current, in window
    const result = await reconcile();
    assert.equal((await ledger()).length, 0);
    assert.equal(result.totals.candidatesExamined, 0);
  });

  await test('excluded: null expiry, non-current, non-VERIFIED, non-APPROVED Operator, past, >30 days', async () => {
    const op = await makeOperator('op');
    await addDoc(op.operatorId, 'IBAN_PROOF', { expiresAt: null });
    await addDoc(op.operatorId, 'PROOF_OF_REGISTERED_ADDRESS', { isCurrent: false });
    await addDoc(op.operatorId, 'COMPANY_REGISTRATION_CERTIFICATE', { status: 'SUBMITTED' });
    await addDoc(op.operatorId, 'REPRESENTATIVE_ID_FRONT', { status: 'REJECTED' });
    await addDoc(op.operatorId, 'REPRESENTATIVE_ID_BACK', { expiresAt: inDays(-1) });
    const pendingOp = await makeOperator('pending-op', { status: 'UNDER_REVIEW' });
    await addDoc(pendingOp.operatorId, 'IBAN_PROOF');
    await makeOperator('far-op', { licenceExpiresAt: inDays(31) });
    await makeOperator('past-op', { licenceExpiresAt: inDays(-3) });
    await makeOperator('pending-licence-op', {
      status: 'UNDER_REVIEW',
      licenceExpiresAt: inDays(5),
    });
    await makeDriver('null-drv', { expiry: null });
    await makeDriver('pending-drv', { docStatus: 'PENDING' });
    await makeDriver('past-drv', { expiry: inDays(-1) });
    await makeDriver('far-drv', { expiry: inDays(31) });
    const control = await makeDriver('control-drv', { expiry: inDays(3) }); // proves the run works
    const result = await reconcile();
    const rows = await ledger();
    assert.deepEqual([...new Set(rows.map((r) => r.ownerId))], [control.profileId]);
    assert.equal(result.totals.candidatesExamined, 1);
  });

  await test('milestone by Lisbon calendar day: 25->30, 10->15, 5->7, 1->1, 0->0, -1 and 31 none', async () => {
    const expected: Array<[number, number | null]> = [
      [31, null],
      [30, 30],
      [25, 30],
      [16, 30],
      [15, 15],
      [10, 15],
      [8, 15],
      [7, 7],
      [5, 7],
      [2, 7],
      [1, 1],
      [0, 0],
      [-1, null],
    ];
    const byDays = new Map<number, string>();
    for (const [days] of expected) {
      const d = await makeDriver(`d${days}`, { expiry: inDays(days) });
      byDays.set(days, d.userId);
    }
    await reconcile();
    const rows = await ledger();
    for (const [days, milestone] of expected) {
      const mine = rows.filter((r) => r.recipientUserId === byDays.get(days));
      if (milestone === null) assert.equal(mine.length, 0, `${days} days left`);
      else
        assert.deepEqual(
          [...new Set(mine.map((r) => r.milestone))],
          [milestone],
          `${days} days left`,
        );
    }
  });

  console.log('\nRecipients');
  await test('Driver with an ACTIVE association: the Driver and every Fleet Manager, not the owner', async () => {
    const op = await makeOperator('op');
    await makeManager(op.operatorId, 'fm1');
    await makeManager(op.operatorId, 'fm2');
    await makeDriver('drv', { operatorId: op.operatorId });
    await reconcile();
    assert.deepEqual(recipientsOf(await ledger()), [
      'drv:DRIVER_SELF',
      'fm1:FLEET_MANAGER',
      'fm2:FLEET_MANAGER',
    ]);
  });

  await test('owner fallback when the Operator has no Fleet Manager', async () => {
    const op = await makeOperator('op');
    await makeDriver('drv', { operatorId: op.operatorId });
    await reconcile();
    assert.deepEqual(recipientsOf(await ledger()), ['drv:DRIVER_SELF', 'op-owner:OPERATOR_OWNER']);
  });

  await test('Operator document: the owner only (not Fleet Managers, not Drivers)', async () => {
    const op = await makeOperator('op');
    await makeManager(op.operatorId, 'fm');
    await makeDriver('drv', { operatorId: op.operatorId, expiry: inDays(-5) }); // no licence reminder
    await addDoc(op.operatorId, 'IBAN_PROOF');
    await reconcile();
    assert.deepEqual(recipientsOf(await ledger()), ['op-owner:OPERATOR_OWNER']);
  });

  await test('IMT licence: owner plus Fleet Managers, never a Driver', async () => {
    const op = await makeOperator('op', { licenceExpiresAt: inDays(10) });
    await makeManager(op.operatorId, 'fm');
    await makeDriver('drv', { operatorId: op.operatorId, expiry: inDays(-5) });
    await reconcile();
    assert.deepEqual(recipientsOf(await ledger()), ['fm:FLEET_MANAGER', 'op-owner:OPERATOR_OWNER']);
  });

  await test('a person who is reachable for two reminders gets one row per reminder and channel, none repeated', async () => {
    const op = await makeOperator('op', { licenceExpiresAt: inDays(10) });
    const fm = await makeManager(op.operatorId, 'fm');
    await makeDriver('drv', { operatorId: op.operatorId }); // the Fleet Manager is told about this too
    await reconcile();
    const rows = await ledger();
    const fmRows = rows.filter((r) => r.recipientUserId === fm);
    assert.deepEqual(fmRows.map((r) => `${r.documentKind}:${r.channel}`).sort(), [
      'DRIVING_LICENCE:EMAIL',
      'DRIVING_LICENCE:PUSH',
      'IMT_LICENCE:EMAIL',
      'IMT_LICENCE:PUSH',
    ]);
    const identities = new Set(
      rows.map((r) => [r.ownerId, r.documentKind, r.recipientUserId, r.channel].join('|')),
    );
    assert.equal(identities.size, rows.length);
    assert.equal(rows.length, 8); // driver 2 + fm 2 (licence) + owner 2 + fm 2 (IMT)
  });

  await test('an eligible-owner-less candidate is counted, not turned into rows', async () => {
    await makeOperator('op', { licenceExpiresAt: inDays(10), ownerRole: 'DRIVER' }); // owner role is wrong
    const result = await reconcile();
    assert.equal((await ledger()).length, 0);
    assert.equal(result.totals.candidatesDue, 1);
    assert.equal(result.totals.candidatesWithoutRecipients, 1);
    assert.equal(result.totals.recipientsResolved, 0);
  });

  console.log('\nChannels');
  await test('both channels available: two PENDING rows', async () => {
    await makeDriver('drv');
    const result = await reconcile();
    assert.deepEqual(describeRows(await ledger()), ['drv:EMAIL:PENDING', 'drv:PUSH:PENDING']);
    assert.equal(result.totals.pushRowsSkipped, 0);
    assert.equal(result.totals.emailRowsSkipped, 0);
  });

  await test('no push token (null or empty): PUSH SKIPPED / NO_PUSH_TOKEN, EMAIL unaffected', async () => {
    await makeDriver('null-token', { token: null });
    await makeDriver('empty-token', { token: '' });
    const result = await reconcile();
    assert.deepEqual(describeRows(await ledger()), [
      'empty-token:EMAIL:PENDING',
      'empty-token:PUSH:SKIPPED:NO_PUSH_TOKEN',
      'null-token:EMAIL:PENDING',
      'null-token:PUSH:SKIPPED:NO_PUSH_TOKEN',
    ]);
    assert.equal(result.totals.pushRowsSkipped, 2);
    assert.equal(result.totals.emailRowsSkipped, 0);
  });

  await test('no email address (null or empty): EMAIL SKIPPED / NO_EMAIL, PUSH unaffected', async () => {
    await makeDriver('null-email', { email: null });
    await makeDriver('empty-email', { email: '' });
    const result = await reconcile();
    assert.deepEqual(describeRows(await ledger()), [
      'empty-email:EMAIL:SKIPPED:NO_EMAIL',
      'empty-email:PUSH:PENDING',
      'null-email:EMAIL:SKIPPED:NO_EMAIL',
      'null-email:PUSH:PENDING',
    ]);
    assert.equal(result.totals.emailRowsSkipped, 2);
  });

  await test('unverified email: EMAIL SKIPPED / EMAIL_NOT_VERIFIED, PUSH unaffected', async () => {
    await makeDriver('unverified', { emailVerified: false });
    await reconcile();
    assert.deepEqual(describeRows(await ledger()), [
      'unverified:EMAIL:SKIPPED:EMAIL_NOT_VERIFIED',
      'unverified:PUSH:PENDING',
    ]);
  });

  await test('Push and Email are independent: neither channel is ever omitted', async () => {
    await makeDriver('none', { token: null, email: null });
    await makeDriver('unverified-no-token', { token: null, emailVerified: false });
    const result = await reconcile();
    assert.deepEqual(describeRows(await ledger()), [
      'none:EMAIL:SKIPPED:NO_EMAIL',
      'none:PUSH:SKIPPED:NO_PUSH_TOKEN',
      'unverified-no-token:EMAIL:SKIPPED:EMAIL_NOT_VERIFIED',
      'unverified-no-token:PUSH:SKIPPED:NO_PUSH_TOKEN',
    ]);
    assert.equal(result.totals.rowsInserted, 4);
    assert.equal(result.totals.pushRowsSkipped, 2);
    assert.equal(result.totals.emailRowsSkipped, 2);
    for (const row of await ledger()) assert.equal(row.nextAttemptAt, null);
  });

  console.log('\nIdempotency');
  await test('the same reconciliation twice inserts nothing the second time and changes nothing', async () => {
    const op = await makeOperator('op', { licenceExpiresAt: inDays(10) });
    await makeManager(op.operatorId, 'fm', { token: null });
    await makeDriver('drv', { operatorId: op.operatorId });
    await addDoc(op.operatorId, 'IBAN_PROOF');
    const first = await reconcile();
    const before = await ledger();
    const second = await reconcile();
    const after = await ledger();
    assert.ok(first.totals.rowsInserted > 0);
    assert.equal(second.totals.rowsInserted, 0);
    assert.equal(second.totals.duplicateRowsSkipped, second.totals.rowsPlanned);
    assert.equal(second.totals.rowsPlanned, first.totals.rowsPlanned);
    assert.deepEqual(after, before); // ids, statuses and updatedAt all identical
    assert.equal(second.ok, true);
  });

  await test('concurrent reconciliations insert each identity exactly once', async () => {
    const op = await makeOperator('op', { licenceExpiresAt: inDays(10) });
    await makeManager(op.operatorId, 'fm');
    for (let i = 0; i < 6; i += 1) await makeDriver(`drv${i}`, { operatorId: op.operatorId });
    for (const type of ALLOW_LISTED) await addDoc(op.operatorId, type);
    const results = await Promise.all([reconcile(), reconcile(), reconcile(), reconcile()]);
    const rows = await ledger();
    const identities = new Set(
      rows.map((r) =>
        [
          r.sourceType,
          r.ownerId,
          r.documentKind,
          r.expiryLocalDate.toISOString(),
          r.milestone,
          r.recipientUserId,
          r.channel,
        ].join('|'),
      ),
    );
    assert.equal(identities.size, rows.length);
    assert.equal(
      results.reduce((sum, r) => sum + r.totals.rowsInserted, 0),
      rows.length,
    );
    assert.ok(results.every((r) => r.ok));
    // 6 drivers x (driver + fm) + 5 documents x owner + IMT x (owner + fm), each x 2 channels
    assert.equal(rows.length, (6 * 2 + 5 * 1 + 2) * 2);
  });

  await test('existing SENT / FAILED / CANCELLED / SKIPPED / RETRY_WAIT / SENDING rows are never overwritten', async () => {
    const statuses: ExpiryReminderDeliveryStatus[] = [
      'SENT',
      'FAILED',
      'CANCELLED',
      'SKIPPED',
      'RETRY_WAIT',
      'SENDING',
    ];
    const preset = new Map<string, ExpiryReminderDeliveryStatus>();
    for (const status of statuses) {
      const d = await makeDriver(`drv-${status}`);
      await prisma.expiryReminderDelivery.create({
        data: {
          sourceType: 'DRIVER_DOCUMENT',
          ownerId: d.profileId,
          documentKind: 'DRIVING_LICENCE',
          expiryLocalDate: new Date('2030-07-25T00:00:00.000Z'),
          expiryInstant: inDays(10),
          sourceRowId: 'older-row',
          milestone: 15,
          recipientUserId: d.userId,
          recipientReason: 'DRIVER_SELF',
          channel: 'PUSH',
          language: 'PT',
          status,
          attempts: 3,
          outcomeCode: `PRESET_${status}`,
          lastErrorCode: 'PRESET_ERROR',
          providerMessageId: `pm-${status}`,
          sentAt: status === 'SENT' ? new Date('2030-07-14T09:00:00.000Z') : null,
          leaseUntil: status === 'SENDING' ? new Date('2030-07-15T13:00:00.000Z') : null,
          leaseOwner: status === 'SENDING' ? 'worker-1' : null,
        },
      });
      preset.set(d.userId, status);
    }
    const before = (await ledger()).filter((r) => r.channel === 'PUSH');
    const result = await reconcile();
    const rows = await ledger();
    assert.deepEqual(
      rows.filter((r) => r.channel === 'PUSH'),
      before,
      'the pre-existing PUSH rows must be byte-for-byte unchanged',
    );
    assert.equal(rows.filter((r) => r.channel === 'EMAIL').length, statuses.length); // the free channel is created
    assert.equal(result.totals.duplicateRowsSkipped, statuses.length);
    assert.equal(result.totals.rowsInserted, statuses.length);
  });

  await test('a new document version with the same logical identity and expiry creates nothing', async () => {
    const op = await makeOperator('op');
    const v1 = await addDoc(op.operatorId, 'IBAN_PROOF', { version: 1 });
    const first = await reconcile();
    assert.equal(first.totals.rowsInserted, 2);
    await prisma.tvdeOperatorDocument.update({ where: { id: v1 }, data: { isCurrent: false } });
    const v2 = await addDoc(op.operatorId, 'IBAN_PROOF', { version: 2 }); // new id, same expiry
    assert.notEqual(v1, v2);
    const second = await reconcile();
    assert.equal(second.totals.candidatesExamined, 1);
    assert.equal(second.totals.rowsInserted, 0);
    assert.equal(second.totals.duplicateRowsSkipped, 2);
    const rows = await ledger();
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.sourceRowId === v1)); // the original row is untouched
  });

  await test('the same Lisbon date at a different time of day is the same identity', async () => {
    const op = await makeOperator('op');
    const v1 = await addDoc(op.operatorId, 'IBAN_PROOF', { expiresAt: inDays(10) });
    await reconcile();
    await prisma.tvdeOperatorDocument.update({
      where: { id: v1 },
      data: { expiresAt: new Date(inDays(10).getTime() + 5 * HOUR) }, // 17:00 Lisbon, same date
    });
    const second = await reconcile();
    assert.equal(second.totals.rowsInserted, 0);
    assert.equal((await ledger()).length, 2);
  });

  await test('a changed expiry date is a new identity: new rows alongside the old ones', async () => {
    const op = await makeOperator('op');
    const v1 = await addDoc(op.operatorId, 'IBAN_PROOF', { expiresAt: inDays(10) });
    await reconcile();
    await prisma.tvdeOperatorDocument.update({ where: { id: v1 }, data: { isCurrent: false } });
    await addDoc(op.operatorId, 'IBAN_PROOF', { version: 2, expiresAt: inDays(20) });
    const second = await reconcile();
    assert.equal(second.totals.rowsInserted, 2);
    const rows = await ledger();
    assert.equal(rows.length, 4);
    assert.deepEqual(
      [
        ...new Set(
          rows.map((r) => `${r.expiryLocalDate.toISOString().slice(0, 10)}:${r.milestone}`),
        ),
      ].sort(),
      ['2030-07-25:15', '2030-08-04:30'],
    );
  });

  console.log('\nDelivery window');
  // A document expiring on 2030-07-23 (noon Lisbon): 8 days left on the 15th, 7 on the 16th.
  const EXPIRES_23 = new Date('2030-07-23T11:00:00.000Z');
  const windowCase = async (
    nowIso: string,
    expect: {
      milestone: number | null;
      nextAttemptAt: string | null;
      deferred: number;
      inside: boolean;
    },
    expiry: Date = EXPIRES_23,
  ): Promise<void> => {
    await makeDriver('drv', { expiry });
    const result = await reconcile(new Date(nowIso));
    const rows = await ledger();
    assert.equal(result.insideDeliveryWindow, expect.inside);
    if (expect.milestone === null) {
      assert.equal(rows.length, 0);
      return;
    }
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.status, 'PENDING');
      assert.equal(row.milestone, expect.milestone);
      assert.equal(row.nextAttemptAt?.toISOString() ?? null, expect.nextAttemptAt);
    }
    assert.equal(result.totals.rowsDeferred, expect.deferred);
  };

  await test('07:59:59 Lisbon: recorded, held until 08:00 the same day', () =>
    windowCase('2030-07-15T06:59:59.000Z', {
      milestone: 15,
      nextAttemptAt: '2030-07-15T07:00:00.000Z',
      deferred: 2,
      inside: false,
    }));
  await test('exactly 08:00 Lisbon: inside, due now', () =>
    windowCase('2030-07-15T07:00:00.000Z', {
      milestone: 15,
      nextAttemptAt: null,
      deferred: 0,
      inside: true,
    }));
  await test('20:59:59 Lisbon: inside, due now (milestone of today)', () =>
    windowCase('2030-07-15T19:59:59.000Z', {
      milestone: 15,
      nextAttemptAt: null,
      deferred: 0,
      inside: true,
    }));
  await test('exactly 21:00 Lisbon: outside; held until 08:00 tomorrow and evaluated as of tomorrow', () =>
    windowCase('2030-07-15T20:00:00.000Z', {
      milestone: 7, // 8 days left tonight, 7 when it is delivered
      nextAttemptAt: '2030-07-16T07:00:00.000Z',
      deferred: 2,
      inside: false,
    }));
  await test('22:00 the day before expiry: becomes the "today" (0) reminder for 08:00', () =>
    windowCase('2030-07-22T21:00:00.000Z', {
      milestone: 0,
      nextAttemptAt: '2030-07-23T07:00:00.000Z',
      deferred: 2,
      inside: false,
    }));
  await test('22:00 on the expiry date: no reminder (it is past by the next window)', () =>
    windowCase('2030-07-23T21:00:00.000Z', {
      milestone: null,
      nextAttemptAt: null,
      deferred: 0,
      inside: false,
    }));
  await test('SKIPPED rows outside the window are not deferred (terminal, no attempt time)', async () => {
    await makeDriver('drv', { expiry: EXPIRES_23, token: null, emailVerified: false });
    const result = await reconcile(new Date('2030-07-15T22:00:00.000Z')); // 23:00 Lisbon
    const rows = await ledger();
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.status === 'SKIPPED' && r.nextAttemptAt === null));
    assert.equal(result.totals.rowsDeferred, 0);
    assert.equal(result.totals.pushRowsSkipped, 1);
    assert.equal(result.totals.emailRowsSkipped, 1);
  });
  await test('spring-forward day (2030-03-31): 21:30 the night before opens at 08:00 WEST = 07:00Z', () =>
    windowCase(
      '2030-03-30T21:30:00.000Z', // 21:30 WET
      { milestone: 15, nextAttemptAt: '2030-03-31T07:00:00.000Z', deferred: 2, inside: false },
      new Date('2030-04-10T11:00:00.000Z'),
    ));
  await test('spring-forward day: 07:30 WEST is still before the window; 08:00 WEST is inside', async () => {
    await windowCase(
      '2030-03-31T06:30:00.000Z', // 07:30 WEST
      { milestone: 15, nextAttemptAt: '2030-03-31T07:00:00.000Z', deferred: 2, inside: false },
      new Date('2030-04-10T11:00:00.000Z'),
    );
    await cleanup();
    await windowCase(
      '2030-03-31T07:00:00.000Z', // 08:00 WEST
      { milestone: 15, nextAttemptAt: null, deferred: 0, inside: true },
      new Date('2030-04-10T11:00:00.000Z'),
    );
  });
  await test('fall-back day (2030-10-27): 21:30 WEST the night before opens at 08:00 WET = 08:00Z', () =>
    windowCase(
      '2030-10-26T20:30:00.000Z', // 21:30 WEST
      { milestone: 15, nextAttemptAt: '2030-10-27T08:00:00.000Z', deferred: 2, inside: false },
      new Date('2030-11-05T12:00:00.000Z'),
    ));

  console.log('\nReliability');
  await test('a failing source category is isolated: the others still run, no message leaks', async () => {
    const op = await makeOperator('op', { licenceExpiresAt: inDays(10) });
    await addDoc(op.operatorId, 'IBAN_PROOF');
    await makeDriver('drv');
    const failing = withOverrides({
      tvdeOperatorDocument: {
        findMany: () => Promise.reject(new Error(SECRET_ERROR)),
      },
    });
    const result = await reconcile(NOW, undefined, failing);
    assert.equal(result.ok, false);
    assert.deepEqual(result.errorsBySource.OPERATOR_DOCUMENT, [{ stage: 'SOURCE_READ', pages: 1 }]);
    assert.deepEqual(result.errorsBySource.DRIVER_LICENCE, []);
    assert.deepEqual(result.errorsBySource.OPERATOR_LICENCE, []);
    const byCategory = Object.fromEntries(result.categories.map((c) => [c.category, c]));
    assert.equal(byCategory.OPERATOR_DOCUMENT?.stoppedEarly, true);
    assert.equal(byCategory.DRIVER_LICENCE?.rowsInserted, 2);
    assert.equal(byCategory.OPERATOR_LICENCE?.rowsInserted, 2); // owner only: no Fleet Manager
    assert.deepEqual([...new Set((await ledger()).map((r) => r.documentKind))].sort(), [
      'DRIVING_LICENCE',
      'IMT_LICENCE',
    ]);
    assert.ok(!JSON.stringify(result).includes('secret.leak'));
    assert.ok(!captured.join('\n').includes('secret.leak'));
    // the next healthy run completes the missing category
    const healthy = await reconcile();
    assert.equal(healthy.ok, true);
    assert.equal(
      healthy.categories.find((c) => c.category === 'OPERATOR_DOCUMENT')?.rowsInserted,
      2,
    );
  });

  await test('a failure at each stage of a category is reported by stage, not by message', async () => {
    await makeDriver('drv');
    const stages: Array<[string, Record<string, Record<string, (...a: never[]) => unknown>>]> = [
      [
        'RECIPIENTS',
        { driverProfile: { findMany: () => Promise.reject(new Error(SECRET_ERROR)) } },
      ],
      [
        'CHANNELS',
        {
          user: {
            // Only the availability lookups (they filter on the contact columns) fail; the
            // resolver's language lookup on the same table still works.
            findMany: (args: { where: Record<string, unknown> }) =>
              'fcmToken' in args.where || 'email' in args.where
                ? Promise.reject(new Error(SECRET_ERROR))
                : prisma.user.findMany(args),
          },
        },
      ],
      [
        'LEDGER',
        {
          expiryReminderDelivery: {
            createManyAndReturn: () => Promise.reject(new Error(SECRET_ERROR)),
          },
        },
      ],
    ];
    for (const [stage, overrides] of stages) {
      const result = await reconcile(NOW, undefined, withOverrides(overrides));
      assert.deepEqual(result.errorsBySource.DRIVER_LICENCE, [{ stage, pages: 1 }], stage);
      assert.equal(result.ok, false);
      assert.ok(!JSON.stringify(result).includes('secret.leak'));
    }
    assert.equal((await ledger()).length, 0);
  });

  await test('a failed page does not block later pages; the next run repairs it', async () => {
    for (let i = 0; i < 3; i += 1) await makeDriver(`drv${i}`, { expiry: inDays(10 + i) });
    let calls = 0;
    const flaky = withOverrides({
      expiryReminderDelivery: {
        createManyAndReturn: async (args: CreateArgs) => {
          calls += 1;
          if (calls === 1) throw new Error(SECRET_ERROR);
          return db.expiryReminderDelivery.createManyAndReturn(args);
        },
      },
    });
    const result = await reconcile(NOW, 1, flaky); // one candidate per page
    assert.deepEqual(result.errorsBySource.DRIVER_LICENCE, [{ stage: 'LEDGER', pages: 1 }]);
    const driverCategory = result.categories.find((c) => c.category === 'DRIVER_LICENCE');
    assert.equal(driverCategory?.stoppedEarly, false);
    assert.equal(driverCategory?.pages, 2);
    assert.equal(driverCategory?.candidatesExamined, 3);
    assert.equal((await ledger()).length, 4); // the failed page's driver is missing
    const repair = await reconcile(NOW, 1);
    assert.equal(repair.ok, true);
    assert.equal(repair.totals.rowsInserted, 2);
    assert.equal((await ledger()).length, 6);
  });

  await test('three failed pages in a row stop the category (and only that category)', async () => {
    for (let i = 0; i < 5; i += 1) await makeDriver(`drv${i}`, { expiry: inDays(10 + i) });
    const op = await makeOperator('op', { licenceExpiresAt: inDays(10) });
    void op;
    let driverInsertCalls = 0;
    const broken = withOverrides({
      expiryReminderDelivery: {
        createManyAndReturn: async (args: CreateArgs) => {
          if (args.data.some((row) => row.sourceType === 'DRIVER_DOCUMENT')) {
            driverInsertCalls += 1;
            throw new Error(SECRET_ERROR);
          }
          return db.expiryReminderDelivery.createManyAndReturn(args);
        },
      },
    });
    const result = await reconcile(NOW, 1, broken);
    const driverCategory = result.categories.find((c) => c.category === 'DRIVER_LICENCE');
    assert.equal(driverCategory?.stoppedEarly, true);
    assert.equal(driverInsertCalls, 3);
    assert.deepEqual(result.errorsBySource.DRIVER_LICENCE, [{ stage: 'LEDGER', pages: 3 }]);
    assert.equal(result.categories.find((c) => c.category === 'OPERATOR_LICENCE')?.rowsInserted, 2);
  });

  await test('pagination: every candidate across pages, equal expiry included, no repeats', async () => {
    const same = inDays(10);
    for (let i = 0; i < 7; i += 1) await makeDriver(`drv${i}`, { expiry: same }); // ties broken by id
    const result = await reconcile(NOW, 2);
    const driverCategory = result.categories.find((c) => c.category === 'DRIVER_LICENCE');
    assert.equal(driverCategory?.pages, 4);
    assert.equal(driverCategory?.candidatesExamined, 7);
    assert.equal(result.totals.rowsInserted, 14);
    assert.equal((await ledger()).length, 14);
    const again = await reconcile(NOW, 3);
    assert.equal(again.totals.rowsInserted, 0);
    assert.equal(again.totals.duplicateRowsSkipped, 14);
  });

  await test('query count is fixed per page, whatever the number of candidates', async () => {
    const run = async (count: number): Promise<string[]> => {
      for (let i = 0; i < count; i += 1) {
        const op = await makeOperator(`op${i}`, { licenceExpiresAt: inDays(10) });
        await makeManager(op.operatorId, `fm${i}`);
        await makeDriver(`drv${i}`, { operatorId: op.operatorId });
        await addDoc(op.operatorId, 'IBAN_PROOF');
      }
      const before = queries.length;
      await reconcile();
      return queries
        .slice(before)
        .map((q) => q.query)
        .filter((q) => /^\s*(SELECT|INSERT)/i.test(q));
    };
    const small = await run(2);
    await cleanup();
    const large = await run(12);
    assert.equal(large.length, small.length, 'statement count must not grow with candidates');
    assert.ok(large.length <= 3 * 9, `at most 9 statements per category page, got ${large.length}`);
    assert.ok(
      large.filter((q) => /^\s*INSERT/i.test(q)).length <= 3,
      'one insert statement per category page',
    );
  });

  await test('contact data is never selected, stored, returned or logged', async () => {
    const op = await makeOperator('op', { licenceExpiresAt: inDays(10) });
    const driver = await makeDriver('drv', { operatorId: op.operatorId });
    const before = queries.length;
    const result = await reconcile();
    const after = queries.length; // the lookups below are the test's own, not the reconciler's
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: driver.userId },
      select: { email: true, fcmToken: true },
    });
    const text = JSON.stringify([result, await ledger(), captured]);
    assert.ok(user.email && user.fcmToken);
    assert.ok(!text.includes(user.email), 'email address leaked');
    assert.ok(!text.includes(user.fcmToken), 'push token leaked');
    assert.ok(!text.includes('PRIVATE'));
    // No SELECT list names the contact columns (they appear only in WHERE as IS NOT NULL checks).
    for (const { query } of queries.slice(before, after)) {
      if (!/^\s*SELECT/i.test(query)) continue;
      const selectList = query.slice(0, query.search(/\bFROM\b/i));
      assert.ok(!/"email"|"fcmToken"/.test(selectList), `contact column selected: ${selectList}`);
    }
    // And no bound parameter carries an address or token.
    for (const { params } of queries.slice(before, after)) {
      assert.ok(!params.includes('reconciler.test') && !params.includes('fcm-token'));
    }
  });

  await test('the reconciler writes only the ledger', async () => {
    const op = await makeOperator('op', { licenceExpiresAt: inDays(10) });
    await makeManager(op.operatorId, 'fm');
    await makeDriver('drv', { operatorId: op.operatorId });
    await addDoc(op.operatorId, 'IBAN_PROOF');
    const before = await checksum();
    const result = await reconcile();
    assert.ok(result.totals.rowsInserted > 0);
    assert.equal(await checksum(), before);
  });

  await test('invalid options fail fast, before any query', async () => {
    const before = queries.length;
    for (const batchSize of [0, -1, 1.5, 1001, Number.NaN]) {
      await assert.rejects(() => reconcile(NOW, batchSize), RangeError, String(batchSize));
    }
    await assert.rejects(() => reconcile(new Date('nope')), TypeError);
    await assert.rejects(() => reconcile(null as unknown as Date), TypeError);
    assert.equal(queries.length, before);
    assert.equal((await reconcile(NOW, 1000)).ok, true); // the maximum is allowed
  });

  await test('deterministic: the clock is never read (same `now`, same result)', async () => {
    await makeDriver('drv');
    const first = await reconcile(NOW);
    await cleanup();
    await makeDriver('drv');
    const second = await reconcile(NOW);
    assert.deepEqual(second.totals, first.totals);
    assert.equal(second.deliveryInstant.getTime(), NOW.getTime());
    const source = fs.readFileSync(
      path.join(__dirname, '../src/modules/expiry-reminder/expiry-reminder.reconciler.ts'),
      'utf8',
    );
    assert.ok(!/Date\.now\(|new Date\(\)/.test(source), 'the reconciler must not read the clock');
  });

  await test('nothing is sent: the reconciler imports no sender, provider or queue', async () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../src/modules/expiry-reminder/expiry-reminder.reconciler.ts'),
      'utf8',
    );
    const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    for (const spec of imports) {
      assert.ok(
        !/push|email|resend|firebase|bullmq|redis|notification|queue|eligibility/i.test(spec ?? ''),
        `unexpected import: ${spec}`,
      );
    }
    assert.ok(!/sendExpiryReminder/.test(source.replace(/\/\*[\s\S]*?\*\//g, '')));
  });
};

main()
  .catch((error: unknown) => {
    failures.push('unexpected error');
    console.error('Unexpected error:', error instanceof Error ? error.message : String(error));
  })
  .finally(async () => {
    try {
      await cleanup();
    } catch (error) {
      console.error('Cleanup failed:', error instanceof Error ? error.message : String(error));
      failures.push('cleanup');
    }
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failures.length} failed`);
    if (failures.length > 0) {
      console.error(`Failed: ${failures.join('; ')}`);
      process.exit(1);
    }
  });
