/**
 * Part 11, Step 5.4: the batched recipient resolver (src/modules/expiry-reminder/expiry-reminder.recipient.ts).
 *
 * Against a real PostgreSQL with all migrations applied, checks the approved recipient matrix:
 *  - Driver licence: the Driver; plus every eligible ACTIVE Fleet Manager of the Driver's ACTIVE
 *    association Operator; the Operator owner instead when it has none; a PENDING / SUSPENDED / absent
 *    association means the Driver only; other Operators' Fleet Managers are never included;
 *  - Operator document: the owner only (never Fleet Managers or Drivers);
 *  - Operator IMT licence: the owner and every eligible ACTIVE Fleet Manager, never a Driver;
 *  - account eligibility (ACTIVE, not deleted, exact role, ACTIVE membership);
 *  - language: EN and PT preserved, null defaults to EN;
 *  - batching: a fixed number of queries whatever the candidate count, chunking, deterministic
 *    order, duplicates collapse, no contact data read or returned, nothing written.
 *
 * SAFETY. Opt-in and local only. It never reads .env or DATABASE_URL: pass a throwaway LOCAL
 * database in EXPIRY_REMINDER_RECIPIENTS_TEST_URL. It refuses any host other than localhost/127.0.0.1
 * and any database whose name does not start with "throwaway", opens no Redis connection and
 * imports nothing from src/ except the resolver. Everything it creates is removed.
 *   docker run -d --rm --name pg-recipients-test -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55435:5432 postgres:16
 *   # create database throwaway_expiry_recipients, then apply the migrations to it:
 *   DOTENV_CONFIG_PATH=/dev/null DATABASE_URL=<that URL> DIRECT_URL=<that URL> npx prisma migrate deploy
 *   EXPIRY_REMINDER_RECIPIENTS_TEST_URL=<that URL> npm run test:expiry-reminder-recipients
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  ExpiryReminderRecipientReason,
  PrismaClient,
  type DriverOperatorAssociationStatus,
  type OperatorMemberStatus,
  type PreferredLanguage,
  type UserRole,
  type UserStatus,
} from '@prisma/client';
import type { ExtendedPrismaClient } from '../src/config/db';
import type { ExpiryCandidate } from '../src/modules/expiry-reminder/expiry-reminder.candidate';
import type { LisbonDate } from '../src/modules/expiry-reminder/expiry-reminder.date';
import {
  resolveExpiryRecipients,
  type ExpiryRecipientDb,
  type ExpiryRecipient,
} from '../src/modules/expiry-reminder/expiry-reminder.recipient';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

const connectionString = process.env.EXPIRY_REMINDER_RECIPIENTS_TEST_URL;
if (!connectionString) {
  console.error(
    'EXPIRY_REMINDER_RECIPIENTS_TEST_URL is not set. Point it at a throwaway LOCAL PostgreSQL ' +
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
    `⛔ Refusing to run: EXPIRY_REMINDER_RECIPIENTS_TEST_URL must be a URL on localhost/127.0.0.1 ` +
      `for a database whose name starts with "throwaway" (${error instanceof Error ? error.message : 'invalid URL'}).`,
  );
  process.exit(1);
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
  log: [{ emit: 'event', level: 'query' }],
});
const db: ExpiryRecipientDb = prisma;
// Compile-time only: the app's extended client must be accepted by the resolver too.
const extendedClientIsAccepted = (client: ExtendedPrismaClient): ExpiryRecipientDb => client;
void extendedClientIsAccepted;

const queries: Array<{ query: string; params: string }> = [];
prisma.$on('query', (event) => queries.push({ query: event.query, params: event.params }));
/** The SELECT statements issued while `fn` runs (BEGIN/COMMIT and the like are not counted). */
const selectsDuring = async <T>(fn: () => Promise<T>): Promise<[T, string[]]> => {
  const before = queries.length;
  const result = await fn();
  const selects = queries
    .slice(before)
    .map((q) => q.query)
    .filter((q) => /^\s*SELECT/i.test(q));
  return [result, selects];
};

let passed = 0;
const failures: string[] = [];
const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`  ✗ ${name}\n    ${error instanceof Error ? error.message : String(error)}`);
  }
};

const runId = crypto.randomBytes(4).toString('hex');
const userIds: string[] = [];
const operatorIds: string[] = [];
const driverProfileIds: string[] = [];
const memberIds: string[] = [];
const associationIds: string[] = [];
const userLabel = new Map<string, string>(); // User.id -> label

// ---- fixtures -------------------------------------------------------------------------------

interface UserSpec {
  status?: UserStatus;
  isDeleted?: boolean;
  /** `null` stores a NULL language. */
  language?: PreferredLanguage | null;
}
let seq = 0;
const makeUser = async (label: string, role: UserRole, spec: UserSpec = {}): Promise<string> => {
  seq += 1;
  const user = await prisma.user.create({
    data: {
      referralCode: `RCP-${runId}-${seq}-${label}`.slice(0, 60),
      role,
      status: spec.status ?? 'ACTIVE',
      isDeleted: spec.isDeleted ?? false,
      deletedAt: spec.isDeleted ? new Date() : null,
      preferredLanguage: spec.language === undefined ? 'EN' : spec.language,
    },
    select: { id: true },
  });
  userIds.push(user.id);
  userLabel.set(user.id, label);
  return user.id;
};

interface OperatorFixture {
  operatorId: string;
  ownerUserId: string;
}
const makeOperator = async (label: string, owner: UserSpec = {}): Promise<OperatorFixture> => {
  const ownerUserId = await makeUser(`${label}-owner`, 'TVDE_OPERATOR', owner);
  const operator = await prisma.tvdeOperator.create({
    data: { userId: ownerUserId, status: 'APPROVED' },
    select: { id: true },
  });
  operatorIds.push(operator.id);
  return { operatorId: operator.id, ownerUserId };
};

interface MemberSpec extends UserSpec {
  membership?: OperatorMemberStatus;
  role?: UserRole;
}
const makeManager = async (
  operatorId: string,
  label: string,
  spec: MemberSpec = {},
): Promise<string> => {
  const userId = await makeUser(label, spec.role ?? 'FLEET_MANAGER', spec);
  const member = await prisma.operatorMember.create({
    data: { userId, tvdeOperatorId: operatorId, status: spec.membership ?? 'ACTIVE' },
    select: { id: true },
  });
  memberIds.push(member.id);
  return userId;
};

interface DriverFixture {
  profileId: string;
  userId: string;
}
const makeDriver = async (
  label: string,
  spec: UserSpec & {
    association?: { operatorId: string; status: DriverOperatorAssociationStatus };
    profileDeleted?: boolean;
  } = {},
): Promise<DriverFixture> => {
  const userId = await makeUser(label, 'DRIVER', spec);
  const profile = await prisma.driverProfile.create({
    data: { userId, isDeleted: spec.profileDeleted ?? false },
    select: { id: true },
  });
  driverProfileIds.push(profile.id);
  if (spec.association) {
    const active = spec.association.status === 'ACTIVE';
    const association = await prisma.driverOperatorAssociation.create({
      data: {
        driverProfileId: profile.id,
        tvdeOperatorId: spec.association.operatorId,
        status: spec.association.status,
        initiatedBy: 'DRIVER',
        driverConsentAt: active ? new Date() : null,
        operatorApprovedAt: active ? new Date() : null,
      },
      select: { id: true },
    });
    associationIds.push(association.id);
  }
  return { profileId: profile.id, userId };
};

// ---- helpers --------------------------------------------------------------------------------

const EXPIRY = new Date('2030-07-25T11:00:00.000Z');
const driverCandidate = (profileId: string): ExpiryCandidate => ({
  sourceType: 'DRIVER_DOCUMENT',
  ownerId: profileId,
  documentKind: 'DRIVING_LICENCE',
  expiryInstant: EXPIRY,
  expiryLocalDate: '2030-07-25' as LisbonDate,
  sourceRowId: 'row-driver',
  milestone: 15,
  daysRemaining: 10,
});
const operatorDocCandidate = (operatorId: string): ExpiryCandidate => ({
  sourceType: 'OPERATOR_DOCUMENT',
  ownerId: operatorId,
  documentKind: 'IBAN_PROOF',
  expiryInstant: EXPIRY,
  expiryLocalDate: '2030-07-25' as LisbonDate,
  sourceRowId: 'row-doc',
  milestone: 15,
  daysRemaining: 10,
});
const imtCandidate = (operatorId: string): ExpiryCandidate => ({
  sourceType: 'OPERATOR_LICENCE',
  ownerId: operatorId,
  documentKind: 'IMT_LICENCE',
  expiryInstant: EXPIRY,
  expiryLocalDate: '2030-07-25' as LisbonDate,
  sourceRowId: null,
  milestone: 15,
  daysRemaining: 10,
});

const resolveOne = async (candidate: ExpiryCandidate): Promise<ExpiryRecipient[]> => {
  const [result] = await resolveExpiryRecipients(db, [candidate]);
  assert.ok(result);
  return result.recipients;
};

/** "label:REASON" per recipient, in the order returned. */
const describe = (recipients: ExpiryRecipient[]): string[] =>
  recipients.map((r) => `${userLabel.get(r.userId) ?? r.userId}:${r.recipientReason}`);
const sorted = (values: string[]): string[] => [...values].sort();

const { DRIVER_SELF, OPERATOR_OWNER, FLEET_MANAGER } = ExpiryReminderRecipientReason;

const cleanup = async (): Promise<void> => {
  await prisma.driverOperatorAssociation.deleteMany({ where: { id: { in: associationIds } } });
  await prisma.operatorMember.deleteMany({ where: { id: { in: memberIds } } });
  await prisma.driverProfile.deleteMany({ where: { id: { in: driverProfileIds } } });
  await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
};

const tableChecksum = async (): Promise<string> => {
  const rows = await prisma.$queryRaw<Array<{ h: string }>>`
    SELECT md5(
      (SELECT COALESCE(string_agg(t::text, '|' ORDER BY t::text), '') FROM "users" t) ||
      (SELECT COALESCE(string_agg(t::text, '|' ORDER BY t::text), '') FROM "driver_profiles" t) ||
      (SELECT COALESCE(string_agg(t::text, '|' ORDER BY t::text), '') FROM "tvde_operators" t) ||
      (SELECT COALESCE(string_agg(t::text, '|' ORDER BY t::text), '') FROM "operator_members" t) ||
      (SELECT COALESCE(string_agg(t::text, '|' ORDER BY t::text), '') FROM "driver_operator_associations" t)
    ) AS h`;
  return rows[0]?.h ?? '';
};

// ---- tests ----------------------------------------------------------------------------------

const main = async (): Promise<void> => {
  await cleanup(); // nothing of ours yet; proves the connection and the tables work
  const checksumBefore = await tableChecksum();

  // Operator A: owner + two ACTIVE Fleet Managers (+ excluded members); Operator B is unrelated.
  const opA = await makeOperator('A');
  const opB = await makeOperator('B');
  const fmA1 = await makeManager(opA.operatorId, 'A-fm1');
  const fmA2 = await makeManager(opA.operatorId, 'A-fm2');
  await makeManager(opA.operatorId, 'A-fm-suspended-user', { status: 'SUSPENDED' });
  await makeManager(opA.operatorId, 'A-fm-deleted-user', {
    isDeleted: true,
    status: 'DEACTIVATED',
  });
  await makeManager(opA.operatorId, 'A-fm-pending-user', { status: 'PENDING_VERIFICATION' });
  await makeManager(opA.operatorId, 'A-fm-membership-suspended', { membership: 'SUSPENDED' });
  await makeManager(opA.operatorId, 'A-fm-membership-pending', { membership: 'PENDING' });
  await makeManager(opA.operatorId, 'A-fm-membership-removed', { membership: 'REMOVED' });
  await makeManager(opA.operatorId, 'A-not-a-fm-driver', { role: 'DRIVER' });
  await makeManager(opA.operatorId, 'A-not-a-fm-customer', { role: 'CUSTOMER' });
  const fmB1 = await makeManager(opB.operatorId, 'B-fm1');

  const activeDriverA = await makeDriver('drvA', {
    association: { operatorId: opA.operatorId, status: 'ACTIVE' },
  });

  console.log('\nDriver Driving Licence reminder');

  await test('a Driver with no association receives it alone', async () => {
    const driver = await makeDriver('drv-none');
    assert.deepEqual(describe(await resolveOne(driverCandidate(driver.profileId))), [
      `drv-none:${DRIVER_SELF}`,
    ]);
  });

  await test('ACTIVE association: the Driver plus every eligible ACTIVE Fleet Manager of that Operator', async () => {
    const recipients = await resolveOne(driverCandidate(activeDriverA.profileId));
    assert.deepEqual(sorted(describe(recipients)), [
      `A-fm1:${FLEET_MANAGER}`,
      `A-fm2:${FLEET_MANAGER}`,
      `drvA:${DRIVER_SELF}`,
    ]);
    assert.deepEqual(
      recipients.map((r) => r.userId),
      [activeDriverA.userId, ...[fmA1, fmA2].sort()],
    );
  });

  await test('with Fleet Managers present the Operator owner is NOT notified', async () => {
    const recipients = await resolveOne(driverCandidate(activeDriverA.profileId));
    assert.ok(!recipients.some((r) => r.userId === opA.ownerUserId));
    assert.ok(!recipients.some((r) => r.recipientReason === OPERATOR_OWNER));
  });

  await test('ACTIVE association, no Fleet Manager at all: falls back to the Operator owner', async () => {
    const op = await makeOperator('C');
    const driver = await makeDriver('drvC', {
      association: { operatorId: op.operatorId, status: 'ACTIVE' },
    });
    assert.deepEqual(describe(await resolveOne(driverCandidate(driver.profileId))), [
      `drvC:${DRIVER_SELF}`,
      `C-owner:${OPERATOR_OWNER}`,
    ]);
  });

  await test('ACTIVE association, only INELIGIBLE Fleet Managers: falls back to the owner', async () => {
    const op = await makeOperator('D');
    await makeManager(op.operatorId, 'D-fm-suspended', { status: 'SUSPENDED' });
    await makeManager(op.operatorId, 'D-fm-deleted', { isDeleted: true, status: 'DEACTIVATED' });
    await makeManager(op.operatorId, 'D-fm-membership-suspended', { membership: 'SUSPENDED' });
    await makeManager(op.operatorId, 'D-fm-wrong-role', { role: 'DRIVER' });
    const driver = await makeDriver('drvD', {
      association: { operatorId: op.operatorId, status: 'ACTIVE' },
    });
    assert.deepEqual(describe(await resolveOne(driverCandidate(driver.profileId))), [
      `drvD:${DRIVER_SELF}`,
      `D-owner:${OPERATOR_OWNER}`,
    ]);
  });

  await test('fallback with an ineligible owner (suspended): the Driver only', async () => {
    const op = await makeOperator('E', { status: 'SUSPENDED' });
    const driver = await makeDriver('drvE', {
      association: { operatorId: op.operatorId, status: 'ACTIVE' },
    });
    assert.deepEqual(describe(await resolveOne(driverCandidate(driver.profileId))), [
      `drvE:${DRIVER_SELF}`,
    ]);
  });

  await test('fallback with a deleted owner: the Driver only', async () => {
    const op = await makeOperator('F', { isDeleted: true, status: 'DEACTIVATED' });
    const driver = await makeDriver('drvF', {
      association: { operatorId: op.operatorId, status: 'ACTIVE' },
    });
    assert.deepEqual(describe(await resolveOne(driverCandidate(driver.profileId))), [
      `drvF:${DRIVER_SELF}`,
    ]);
  });

  await test('a suspended/deleted owner is never a recipient even when Fleet Managers exist', async () => {
    const op = await makeOperator('G', { status: 'SUSPENDED' });
    const fm = await makeManager(op.operatorId, 'G-fm1');
    const driver = await makeDriver('drvG', {
      association: { operatorId: op.operatorId, status: 'ACTIVE' },
    });
    const recipients = await resolveOne(driverCandidate(driver.profileId));
    assert.deepEqual(
      recipients.map((r) => r.userId),
      [driver.userId, fm],
    );
  });

  await test('PENDING association: the Driver only (Operator side not told)', async () => {
    const driver = await makeDriver('drv-pending', {
      association: { operatorId: opA.operatorId, status: 'PENDING' },
    });
    assert.deepEqual(describe(await resolveOne(driverCandidate(driver.profileId))), [
      `drv-pending:${DRIVER_SELF}`,
    ]);
  });

  await test('SUSPENDED association: the Driver only (Operator side not told)', async () => {
    const driver = await makeDriver('drv-suspended', {
      association: { operatorId: opA.operatorId, status: 'SUSPENDED' },
    });
    assert.deepEqual(describe(await resolveOne(driverCandidate(driver.profileId))), [
      `drv-suspended:${DRIVER_SELF}`,
    ]);
  });

  await test('REJECTED / TERMINATED associations: the Driver only', async () => {
    const rejected = await makeDriver('drv-rejected', {
      association: { operatorId: opA.operatorId, status: 'REJECTED' },
    });
    const terminated = await makeDriver('drv-terminated', {
      association: { operatorId: opA.operatorId, status: 'TERMINATED' },
    });
    assert.deepEqual(describe(await resolveOne(driverCandidate(rejected.profileId))), [
      `drv-rejected:${DRIVER_SELF}`,
    ]);
    assert.deepEqual(describe(await resolveOne(driverCandidate(terminated.profileId))), [
      `drv-terminated:${DRIVER_SELF}`,
    ]);
  });

  await test("another Operator's Fleet Manager and owner are never included", async () => {
    const recipients = await resolveOne(driverCandidate(activeDriverA.profileId));
    const ids = recipients.map((r) => r.userId);
    assert.ok(!ids.includes(fmB1));
    assert.ok(!ids.includes(opB.ownerUserId));
    // and Operator B's own Driver is told about B's Fleet Manager only
    const driverB = await makeDriver('drvB', {
      association: { operatorId: opB.operatorId, status: 'ACTIVE' },
    });
    assert.deepEqual(sorted(describe(await resolveOne(driverCandidate(driverB.profileId)))), [
      `B-fm1:${FLEET_MANAGER}`,
      `drvB:${DRIVER_SELF}`,
    ]);
  });

  await test('an ineligible Driver account is not a recipient, but the Operator side still is', async () => {
    const op = await makeOperator('H');
    const fm = await makeManager(op.operatorId, 'H-fm1');
    for (const spec of [
      { label: 'drvH-suspended', status: 'SUSPENDED' as const },
      { label: 'drvH-deactivated', status: 'DEACTIVATED' as const },
      { label: 'drvH-pending', status: 'PENDING_VERIFICATION' as const },
      { label: 'drvH-deleted', isDeleted: true, status: 'DEACTIVATED' as const },
    ]) {
      const { label, ...user } = spec;
      const driver = await makeDriver(label, {
        ...user,
        association: { operatorId: op.operatorId, status: 'ACTIVE' },
      });
      assert.deepEqual(
        (await resolveOne(driverCandidate(driver.profileId))).map((r) => r.userId),
        [fm],
        label,
      );
    }
    const deletedProfile = await makeDriver('drvH-profile-deleted', {
      profileDeleted: true,
      association: { operatorId: op.operatorId, status: 'ACTIVE' },
    });
    assert.deepEqual(
      (await resolveOne(driverCandidate(deletedProfile.profileId))).map((r) => r.userId),
      [fm],
    );
  });

  await test('a Driver profile owned by a user whose role is not DRIVER is not a recipient', async () => {
    const userId = await makeUser('wrong-role-driver', 'CUSTOMER');
    const profile = await prisma.driverProfile.create({ data: { userId }, select: { id: true } });
    driverProfileIds.push(profile.id);
    assert.deepEqual(await resolveOne(driverCandidate(profile.id)), []);
  });

  await test('an unknown owner id resolves to no recipients (not an error)', async () => {
    assert.deepEqual(await resolveOne(driverCandidate('00000000-0000-4000-8000-000000000000')), []);
    assert.deepEqual(
      await resolveOne(operatorDocCandidate('00000000-0000-4000-8000-000000000000')),
      [],
    );
    assert.deepEqual(await resolveOne(imtCandidate('00000000-0000-4000-8000-000000000000')), []);
  });

  console.log('\nOperator onboarding document reminder');

  await test('only the Operator owner receives it (Fleet Managers and Drivers excluded)', async () => {
    const recipients = await resolveOne(operatorDocCandidate(opA.operatorId));
    assert.deepEqual(describe(recipients), [`A-owner:${OPERATOR_OWNER}`]);
    assert.ok(!recipients.some((r) => [fmA1, fmA2, activeDriverA.userId].includes(r.userId)));
  });

  await test('an inactive or deleted owner is excluded', async () => {
    for (const [label, spec] of [
      ['suspended', { status: 'SUSPENDED' as const }],
      ['deactivated', { status: 'DEACTIVATED' as const }],
      ['pending', { status: 'PENDING_VERIFICATION' as const }],
      ['deleted', { isDeleted: true, status: 'DEACTIVATED' as const }],
      ['deleted-but-active', { isDeleted: true }],
    ] as const) {
      const op = await makeOperator(`doc-${label}`, spec);
      await makeManager(op.operatorId, `doc-${label}-fm`);
      assert.deepEqual(await resolveOne(operatorDocCandidate(op.operatorId)), [], label);
    }
  });

  await test('an owner whose user role is not TVDE_OPERATOR is excluded', async () => {
    const userId = await makeUser('wrong-role-owner', 'CUSTOMER');
    const operator = await prisma.tvdeOperator.create({
      data: { userId, status: 'APPROVED' },
      select: { id: true },
    });
    operatorIds.push(operator.id);
    assert.deepEqual(await resolveOne(operatorDocCandidate(operator.id)), []);
    assert.deepEqual(await resolveOne(imtCandidate(operator.id)), []);
  });

  console.log('\nOperator IMT licence reminder');

  await test('the owner and every eligible ACTIVE Fleet Manager receive it', async () => {
    const recipients = await resolveOne(imtCandidate(opA.operatorId));
    assert.deepEqual(sorted(describe(recipients)), [
      `A-fm1:${FLEET_MANAGER}`,
      `A-fm2:${FLEET_MANAGER}`,
      `A-owner:${OPERATOR_OWNER}`,
    ]);
    assert.deepEqual(
      recipients.map((r) => r.userId),
      [opA.ownerUserId, ...[fmA1, fmA2].sort()],
    );
  });

  await test('Drivers (associated or not) never receive it', async () => {
    const recipients = await resolveOne(imtCandidate(opA.operatorId));
    assert.ok(!recipients.some((r) => r.userId === activeDriverA.userId));
    assert.ok(!recipients.some((r) => r.recipientReason === DRIVER_SELF));
  });

  await test("another Operator's people are never included", async () => {
    const ids = (await resolveOne(imtCandidate(opA.operatorId))).map((r) => r.userId);
    assert.ok(!ids.includes(fmB1) && !ids.includes(opB.ownerUserId));
  });

  await test('inactive / deleted members, non-ACTIVE memberships and non-FLEET_MANAGER users are excluded', async () => {
    const recipients = await resolveOne(imtCandidate(opA.operatorId));
    const labels = recipients.map((r) => userLabel.get(r.userId));
    for (const excluded of [
      'A-fm-suspended-user',
      'A-fm-deleted-user',
      'A-fm-pending-user',
      'A-fm-membership-suspended',
      'A-fm-membership-pending',
      'A-fm-membership-removed',
      'A-not-a-fm-driver',
      'A-not-a-fm-customer',
    ]) {
      assert.ok(!labels.includes(excluded), `${excluded} must be excluded`);
    }
    assert.equal(recipients.length, 3);
  });

  await test('an ineligible owner is dropped but eligible Fleet Managers still receive it', async () => {
    const op = await makeOperator('I', { status: 'SUSPENDED' });
    const fm = await makeManager(op.operatorId, 'I-fm1');
    assert.deepEqual(
      (await resolveOne(imtCandidate(op.operatorId))).map((r) => r.userId),
      [fm],
    );
  });

  console.log('\nLanguage');

  await test('EN and PT are preserved, null defaults to EN, per recipient', async () => {
    const op = await makeOperator('L', { language: 'PT' });
    const fmEn = await makeManager(op.operatorId, 'L-fm-en', { language: 'EN' });
    const fmPt = await makeManager(op.operatorId, 'L-fm-pt', { language: 'PT' });
    const fmNull = await makeManager(op.operatorId, 'L-fm-null', { language: null });
    const recipients = await resolveOne(imtCandidate(op.operatorId));
    const byUser = new Map(recipients.map((r) => [r.userId, r.language]));
    assert.equal(byUser.get(op.ownerUserId), 'PT');
    assert.equal(byUser.get(fmEn), 'EN');
    assert.equal(byUser.get(fmPt), 'PT');
    assert.equal(byUser.get(fmNull), 'EN');
  });

  await test('Driver language is resolved the same way (PT, EN, null)', async () => {
    for (const [language, expected] of [
      ['PT', 'PT'],
      ['EN', 'EN'],
      [null, 'EN'],
    ] as const) {
      const driver = await makeDriver(`drv-lang-${language}`, { language });
      const [recipient] = await resolveOne(driverCandidate(driver.profileId));
      assert.equal(recipient?.language, expected);
    }
  });

  await test('the language is a snapshot in the result and changes only on a later resolve', async () => {
    const driver = await makeDriver('drv-snap', { language: 'PT' });
    const first = await resolveOne(driverCandidate(driver.profileId));
    await prisma.user.update({ where: { id: driver.userId }, data: { preferredLanguage: 'EN' } });
    assert.equal(first[0]?.language, 'PT'); // the result already returned is not live
    const second = await resolveOne(driverCandidate(driver.profileId));
    assert.equal(second[0]?.language, 'EN');
  });

  await test('Operator owner fallback keeps the owner language', async () => {
    const op = await makeOperator('M', { language: 'PT' });
    const driver = await makeDriver('drvM', {
      language: 'EN',
      association: { operatorId: op.operatorId, status: 'ACTIVE' },
    });
    const recipients = await resolveOne(driverCandidate(driver.profileId));
    assert.deepEqual(
      recipients.map((r) => [userLabel.get(r.userId), r.language]),
      [
        ['drvM', 'EN'],
        ['M-owner', 'PT'],
      ],
    );
  });

  console.log('\nQuery behaviour');

  // A mixed batch over the fixtures above.
  const mixedBatch = (): ExpiryCandidate[] => [
    driverCandidate(activeDriverA.profileId),
    operatorDocCandidate(opA.operatorId),
    imtCandidate(opA.operatorId),
    operatorDocCandidate(opB.operatorId),
    imtCandidate(opB.operatorId),
    driverCandidate(activeDriverA.profileId),
  ];

  await test('a mixed batch costs a fixed number of SELECTs (at most 5) in one chunk', async () => {
    const [results, selects] = await selectsDuring(() => resolveExpiryRecipients(db, mixedBatch()));
    assert.equal(results.length, 6);
    assert.ok(selects.length <= 5, `expected at most 5 SELECTs, got ${selects.length}`);
    assert.ok(selects.length >= 4);
  });

  await test('query count does not grow with the number of candidates', async () => {
    const small = mixedBatch();
    const large: ExpiryCandidate[] = [];
    for (let i = 0; i < 60; i += 1) large.push(...mixedBatch());
    const [, smallSelects] = await selectsDuring(() => resolveExpiryRecipients(db, small));
    const [largeResults, largeSelects] = await selectsDuring(() =>
      resolveExpiryRecipients(db, large),
    );
    assert.equal(largeResults.length, 360);
    assert.equal(largeSelects.length, smallSelects.length);
  });

  await test('many distinct Drivers and Operators still resolve in the same fixed number of SELECTs', async () => {
    const candidates: ExpiryCandidate[] = [];
    for (let i = 0; i < 12; i += 1) {
      const op = await makeOperator(`bulk${i}`);
      await makeManager(op.operatorId, `bulk${i}-fm`);
      const driver = await makeDriver(`bulk${i}-drv`, {
        association: { operatorId: op.operatorId, status: 'ACTIVE' },
      });
      candidates.push(
        driverCandidate(driver.profileId),
        operatorDocCandidate(op.operatorId),
        imtCandidate(op.operatorId),
      );
    }
    const [results, selects] = await selectsDuring(() => resolveExpiryRecipients(db, candidates));
    assert.equal(results.length, 36);
    assert.ok(selects.length <= 5, `got ${selects.length}`);
    for (let i = 0; i < 12; i += 1) {
      const [driverResult, docResult, imtResult] = results.slice(i * 3, i * 3 + 3);
      assert.deepEqual(describe(driverResult!.recipients), [
        `bulk${i}-drv:${DRIVER_SELF}`,
        `bulk${i}-fm:${FLEET_MANAGER}`,
      ]);
      assert.deepEqual(describe(docResult!.recipients), [`bulk${i}-owner:${OPERATOR_OWNER}`]);
      assert.deepEqual(describe(imtResult!.recipients), [
        `bulk${i}-owner:${OPERATOR_OWNER}`,
        `bulk${i}-fm:${FLEET_MANAGER}`,
      ]);
    }
  });

  await test('chunking: the query count grows with chunks, results are identical', async () => {
    const batch = mixedBatch();
    const [whole, wholeSelects] = await selectsDuring(() => resolveExpiryRecipients(db, batch));
    const [chunked, chunkedSelects] = await selectsDuring(() =>
      resolveExpiryRecipients(db, batch, { batchSize: 2 }),
    );
    assert.deepEqual(chunked, whole);
    assert.ok(chunkedSelects.length > wholeSelects.length);
    assert.ok(
      chunkedSelects.length <= 3 * 5,
      `3 chunks of at most 5: got ${chunkedSelects.length}`,
    );
    const [single] = await selectsDuring(() =>
      resolveExpiryRecipients(db, batch, { batchSize: 1 }),
    );
    assert.deepEqual(single, whole);
  });

  await test('invalid batch sizes are rejected', async () => {
    for (const batchSize of [0, -1, 1.5, 1001, Number.NaN]) {
      await assert.rejects(() => resolveExpiryRecipients(db, [], { batchSize }), RangeError);
    }
  });

  await test('an empty batch issues no query', async () => {
    const [results, selects] = await selectsDuring(() => resolveExpiryRecipients(db, []));
    assert.deepEqual(results, []);
    assert.equal(selects.length, 0);
  });

  await test('an Operator-document-only batch loads no Drivers, associations or Fleet Managers', async () => {
    const [, selects] = await selectsDuring(() =>
      resolveExpiryRecipients(db, [operatorDocCandidate(opA.operatorId)]),
    );
    // the owner lookup, then the owner's language
    assert.equal(selects.length, 2);
    assert.match(selects[0]!, /"tvde_operators"/);
    assert.match(selects[1]!, /"users"/);
    assert.doesNotMatch(
      selects.join('\n'),
      /operator_members|driver_profiles|driver_operator_associations/,
    );
  });

  await test('only the Operators a candidate needs are read: unrelated members are not loaded', async () => {
    const [, selects] = await selectsDuring(() =>
      resolveExpiryRecipients(db, [driverCandidate(activeDriverA.profileId)]),
    );
    const memberQuery = selects.find((s) => s.includes('"operator_members"'));
    assert.ok(memberQuery);
    // the queries are parameterised by id lists; run the equivalent through the log params
    const logged = queries.filter((q) => q.query.includes('"operator_members"')).at(-1);
    assert.ok(logged?.params.includes(opA.operatorId));
    assert.ok(!logged?.params.includes(opB.operatorId));
  });

  await test('results follow the input order, one entry per candidate, duplicates included', async () => {
    const batch = mixedBatch();
    const results = await resolveExpiryRecipients(db, batch);
    assert.equal(results.length, batch.length);
    results.forEach((r, i) => assert.equal(r.candidate, batch[i]));
    assert.deepEqual(results[0]!.recipients, results[5]!.recipients);
  });

  await test('duplicate candidates never produce duplicate recipients within a candidate', async () => {
    for (const result of await resolveExpiryRecipients(db, mixedBatch())) {
      const ids = result.recipients.map((r) => r.userId);
      assert.equal(new Set(ids).size, ids.length);
    }
  });

  await test('a Driver who is also reachable by another path appears once (anomaly: two ACTIVE associations)', async () => {
    // The live-association unique index forbids this, so drop it for the check and restore it.
    const opX = await makeOperator('X');
    const fmX = await makeManager(opX.operatorId, 'X-fm1');
    const driver = await makeDriver('drvX', {
      association: { operatorId: opA.operatorId, status: 'ACTIVE' },
    });
    await prisma.$executeRawUnsafe(
      'DROP INDEX "driver_operator_associations_driverProfileId_live_key"',
    );
    let extraAssociationId: string | undefined;
    try {
      const association = await prisma.driverOperatorAssociation.create({
        data: {
          driverProfileId: driver.profileId,
          tvdeOperatorId: opX.operatorId,
          status: 'ACTIVE',
          initiatedBy: 'DRIVER',
          driverConsentAt: new Date(),
          operatorApprovedAt: new Date(),
        },
        select: { id: true },
      });
      extraAssociationId = association.id;
      associationIds.push(association.id);
      const recipients = await resolveOne(driverCandidate(driver.profileId));
      const ids = recipients.map((r) => r.userId);
      assert.equal(new Set(ids).size, ids.length);
      assert.deepEqual(ids, [driver.userId, ...[fmA1, fmA2, fmX].sort()]);
    } finally {
      if (extraAssociationId) {
        await prisma.driverOperatorAssociation.delete({ where: { id: extraAssociationId } });
        associationIds.splice(associationIds.indexOf(extraAssociationId), 1);
      }
      await prisma.$executeRawUnsafe(
        `CREATE UNIQUE INDEX "driver_operator_associations_driverProfileId_live_key" ON "driver_operator_associations"("driverProfileId") WHERE "status" IN ('ACTIVE', 'SUSPENDED')`,
      );
    }
  });

  await test('ordering is deterministic: DRIVER_SELF, OPERATOR_OWNER, FLEET_MANAGER, then userId', async () => {
    const first = await resolveExpiryRecipients(db, mixedBatch());
    const second = await resolveExpiryRecipients(db, [...mixedBatch()].reverse());
    assert.deepEqual(
      second.reverse().map((r) => r.recipients),
      first.map((r) => r.recipients),
    );
    const rank = { [DRIVER_SELF]: 0, [OPERATOR_OWNER]: 1, [FLEET_MANAGER]: 2 };
    for (const result of first) {
      const keys = result.recipients.map((r) => `${rank[r.recipientReason]}|${r.userId}`);
      assert.deepEqual(keys, [...keys].sort());
    }
  });

  await test('a result carries exactly userId, recipientReason and language: no contact data', async () => {
    const results = await resolveExpiryRecipients(db, mixedBatch());
    for (const result of results) {
      for (const recipient of result.recipients) {
        assert.deepEqual(Object.keys(recipient).sort(), ['language', 'recipientReason', 'userId']);
      }
    }
  });

  await test('no query reads an email, phone, FCM token, document URL or other personal column', async () => {
    const [, selects] = await selectsDuring(() => resolveExpiryRecipients(db, mixedBatch()));
    const text = selects.join('\n');
    for (const forbidden of [
      '"email"',
      '"phone"',
      '"fcmToken"',
      'isEmailVerified',
      'isPhoneVerified',
      'firstName',
      'lastName',
      'fileUrl',
      'iban',
      'nif',
      'licenseNumber',
      'contactEmail',
      'tvde_operator_documents',
      'driver_documents',
      'notifications',
      'expiry_reminder_deliveries',
    ]) {
      assert.ok(!text.includes(forbidden), `${forbidden} must not be selected`);
    }
    assert.match(text, /"preferredLanguage"/);
  });

  await test('the resolver writes nothing (tables unchanged) and creates no ledger row', async () => {
    const before = await tableChecksum();
    const [, statements] = await (async () => {
      const start = queries.length;
      await resolveExpiryRecipients(db, mixedBatch());
      return [null, queries.slice(start).map((q) => q.query)] as const;
    })();
    assert.ok(
      statements.every((s) => /^\s*SELECT/i.test(s)),
      'only SELECTs',
    );
    assert.equal(await tableChecksum(), before);
    const [{ count }] = await prisma.$queryRaw<
      Array<{ count: bigint }>
    >`SELECT count(*) AS count FROM "expiry_reminder_deliveries"`;
    assert.equal(Number(count), 0);
  });

  // ---- teardown ------------------------------------------------------------------------------
  await cleanup();
  const left = await prisma.user.count({ where: { id: { in: userIds } } });
  assert.equal(left, 0, 'fixtures were removed');
  assert.equal(await tableChecksum(), checksumBefore, 'the database is back to its starting state');
};

main()
  .catch((error) => {
    failures.push('fatal');
    console.error(error);
  })
  .finally(async () => {
    try {
      await cleanup();
    } catch (error) {
      console.error('cleanup failed', error);
    }
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failures.length} failed`);
    if (failures.length) {
      console.error(`Failed: ${failures.join(', ')}`);
      process.exit(1);
    }
  });
