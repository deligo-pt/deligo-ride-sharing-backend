/**
 * Part 11, Step 5.3: the read-only expiry source readers (src/modules/expiry-reminder/expiry-reminder.source.ts).
 *
 * Against a real PostgreSQL with all migrations applied, checks that each reader returns exactly
 * the approved candidates and nothing else:
 *  - Driver Driving Licence: APPROVED document, ACTIVE non-deleted account, non-deleted profile;
 *    the other three Driver expiry columns and the legacy DriverProfile.licenseExpiresAt are ignored;
 *  - Operator documents: the five allow-listed types only, current + VERIFIED + non-null expiry,
 *    APPROVED Operator, ACTIVE non-deleted owner; ID front and back stay separate candidates; the
 *    IMT licence certificate row (even with a copied expiry) is never read;
 *  - Operator IMT licence: TvdeOperator.licenceExpiresAt only, sourceRowId null;
 *  - milestones 30/15/7/1/0, the 30-day and past cut-offs, Lisbon midnight and both DST changes;
 *  - the result set equals an independent SQL computation over the REAL table columns;
 *  - keyset paging neither repeats nor skips rows (including rows with the same expiry), the order
 *    is deterministic, a page is ONE query (no N+1) that does not wrap the expiry column in a
 *    function, and the readers write nothing.
 *
 * SAFETY. Opt-in and local only. It never reads .env or DATABASE_URL: pass a throwaway LOCAL
 * database in EXPIRY_REMINDER_SOURCES_TEST_URL. It refuses any host other than localhost/127.0.0.1
 * and any database whose name does not start with "throwaway", opens no Redis connection and
 * imports nothing from src/ except the readers and pure helpers. Everything it creates is removed.
 *   docker run -d --rm --name pg-sources-test -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55434:5432 postgres:16
 *   # create database throwaway_expiry_sources, then apply the migrations to it:
 *   DOTENV_CONFIG_PATH=/dev/null DATABASE_URL=<that URL> DIRECT_URL=<that URL> npx prisma migrate deploy
 *   EXPIRY_REMINDER_SOURCES_TEST_URL=<that URL> npm run test:expiry-reminder-sources
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  PrismaClient,
  type DocumentStatus,
  type DocumentVerificationStatus,
  type OperatorDocumentType,
  type OperatorStatus,
  type UserStatus,
} from '@prisma/client';
import type { ExtendedPrismaClient } from '../src/config/db';
import type { ExpiryCandidate } from '../src/modules/expiry-reminder/expiry-reminder.candidate';
import {
  addLisbonDays,
  getLisbonDayStart,
  getLisbonToday,
} from '../src/modules/expiry-reminder/expiry-reminder.date';
import {
  OPERATOR_DOCUMENT_REMINDER_TYPES,
  readDriverLicenceCandidates,
  readOperatorDocumentCandidates,
  readOperatorLicenceCandidates,
  type ExpiryCandidatePage,
  type ExpiryReaderCursor,
  type ExpirySourceDb,
} from '../src/modules/expiry-reminder/expiry-reminder.source';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

const connectionString = process.env.EXPIRY_REMINDER_SOURCES_TEST_URL;
if (!connectionString) {
  console.error(
    'EXPIRY_REMINDER_SOURCES_TEST_URL is not set. Point it at a throwaway LOCAL PostgreSQL ' +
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
    `⛔ Refusing to run: EXPIRY_REMINDER_SOURCES_TEST_URL must be a URL on localhost/127.0.0.1 ` +
      `for a database whose name starts with "throwaway" (${error instanceof Error ? error.message : 'invalid URL'}).`,
  );
  process.exit(1);
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
  log: [{ emit: 'event', level: 'query' }],
});
const db: ExpirySourceDb = prisma;
// Compile-time only: the app's extended client must be accepted by the readers too.
const extendedClientIsAccepted = (client: ExtendedPrismaClient): ExpirySourceDb => client;
void extendedClientIsAccepted;

const queries: Array<{ query: string; params: string }> = [];
prisma.$on('query', (event) => queries.push({ query: event.query, params: event.params }));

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
const ownerLabel = new Map<string, string>(); // DriverProfile.id / TvdeOperator.id -> label
const rowLabel = new Map<string, string>(); // DriverDocument.id / TvdeOperatorDocument.id -> label

// ---- fixtures -------------------------------------------------------------------------------

const NOW = new Date('2030-07-15T12:00:00.000Z'); // 13:00 in Lisbon summer time
const TODAY = getLisbonToday(NOW);
const HOUR = 3_600_000;
/** Noon in Lisbon, `n` calendar days from TODAY (July/August: no DST change in between). */
const inDays = (n: number): Date =>
  new Date(getLisbonDayStart(addLisbonDays(TODAY, n)).getTime() + 12 * HOUR);

let seq = 0;
const makeUser = async (
  label: string,
  role: 'DRIVER' | 'TVDE_OPERATOR',
  status: UserStatus = 'ACTIVE',
  isDeleted = false,
): Promise<string> => {
  seq += 1;
  const user = await prisma.user.create({
    data: {
      referralCode: `SRC-${runId}-${seq}-${label}`.slice(0, 60),
      role,
      status,
      isDeleted,
      deletedAt: isDeleted ? new Date() : null,
    },
    select: { id: true },
  });
  userIds.push(user.id);
  return user.id;
};

interface DriverSpec {
  expiry?: Date | null;
  docStatus?: DocumentStatus;
  userStatus?: UserStatus;
  userDeleted?: boolean;
  profileDeleted?: boolean;
  /** Other expiry columns, to prove they are never read. */
  nationalIdExpiresAt?: Date;
  proofOfAddressExpiresAt?: Date;
  taxIdExpiresAt?: Date;
  legacyLicenseExpiresAt?: Date;
}
const makeDriver = async (label: string, spec: DriverSpec = {}): Promise<void> => {
  const userId = await makeUser(label, 'DRIVER', spec.userStatus, spec.userDeleted);
  const profile = await prisma.driverProfile.create({
    data: {
      userId,
      isDeleted: spec.profileDeleted ?? false,
      licenseExpiresAt: spec.legacyLicenseExpiresAt ?? null,
    },
    select: { id: true },
  });
  const doc = await prisma.driverDocument.create({
    data: {
      driverProfileId: profile.id,
      drivingLicenseExpiresAt: spec.expiry === undefined ? inDays(10) : spec.expiry,
      nationalIdExpiresAt: spec.nationalIdExpiresAt ?? null,
      proofOfAddressExpiresAt: spec.proofOfAddressExpiresAt ?? null,
      taxIdExpiresAt: spec.taxIdExpiresAt ?? null,
      verificationStatus: spec.docStatus ?? 'APPROVED',
    },
    select: { id: true },
  });
  ownerLabel.set(profile.id, label);
  rowLabel.set(doc.id, label);
};

interface OperatorSpec {
  status?: OperatorStatus;
  userStatus?: UserStatus;
  userDeleted?: boolean;
  licenceExpiresAt?: Date | null;
}
const makeOperator = async (label: string, spec: OperatorSpec = {}): Promise<string> => {
  const userId = await makeUser(label, 'TVDE_OPERATOR', spec.userStatus, spec.userDeleted);
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId,
      status: spec.status ?? 'APPROVED',
      licenceExpiresAt: spec.licenceExpiresAt ?? null,
    },
    select: { id: true },
  });
  operatorIds.push(operator.id);
  ownerLabel.set(operator.id, label);
  return operator.id;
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
  label: string,
  spec: DocSpec = {},
): Promise<string> => {
  const doc = await prisma.tvdeOperatorDocument.create({
    data: {
      operatorId,
      type,
      fileUrl: `https://files.test/${runId}/${label}`,
      version: spec.version ?? 1,
      isCurrent: spec.isCurrent ?? true,
      status: spec.status ?? 'VERIFIED',
      expiresAt: spec.expiresAt === undefined ? inDays(10) : spec.expiresAt,
      uploadedById: 'test',
    },
    select: { id: true },
  });
  rowLabel.set(doc.id, label);
  return doc.id;
};

// ---- helpers --------------------------------------------------------------------------------

type Reader = (
  db: ExpirySourceDb,
  options: { now: Date; cursor?: ExpiryReaderCursor | null; pageSize?: number },
) => Promise<ExpiryCandidatePage>;

const collect = async (reader: Reader, now: Date, pageSize = 500): Promise<ExpiryCandidate[]> => {
  const all: ExpiryCandidate[] = [];
  let cursor: ExpiryReaderCursor | null = null;
  for (let guard = 0; guard < 10_000; guard += 1) {
    const page: ExpiryCandidatePage = await reader(db, { now, cursor, pageSize });
    all.push(...page.candidates);
    if (!page.nextCursor) return all;
    cursor = page.nextCursor;
  }
  throw new Error('paging did not terminate');
};

const labelOf = (c: ExpiryCandidate): string | undefined =>
  c.sourceType === 'OPERATOR_DOCUMENT'
    ? rowLabel.get(c.sourceRowId ?? '')
    : ownerLabel.get(c.ownerId);

/** "label:milestone" for this run's fixtures whose label starts with `prefix`, sorted. */
const summarize = (candidates: ExpiryCandidate[], prefix: string): string[] =>
  candidates
    .flatMap((c) => {
      const label = labelOf(c);
      return label?.startsWith(prefix) ? [`${label}:${c.milestone}`] : [];
    })
    .sort();

const toText = (instant: Date): string => instant.toISOString().replace('T', ' ').replace('Z', '');

const ALL_OPERATOR_DOCUMENT_TYPES: OperatorDocumentType[] = [
  'COMPANY_REGISTRATION_CERTIFICATE',
  'NIF_CERTIFICATE',
  'IMT_LICENCE_CERTIFICATE',
  'PROOF_OF_REGISTERED_ADDRESS',
  'REPRESENTATIVE_AUTHORITY',
  'REPRESENTATIVE_ID_FRONT',
  'REPRESENTATIVE_ID_BACK',
  'IBAN_PROOF',
  'OPERATOR_LIABILITY_INSURANCE',
  'OTHER',
];
const ALLOW_LISTED: OperatorDocumentType[] = [
  'REPRESENTATIVE_ID_FRONT',
  'REPRESENTATIVE_ID_BACK',
  'PROOF_OF_REGISTERED_ADDRESS',
  'COMPANY_REGISTRATION_CERTIFICATE',
  'IBAN_PROOF',
];
const NOT_ALLOW_LISTED = ALL_OPERATOR_DOCUMENT_TYPES.filter((t) => !ALLOW_LISTED.includes(t));

const MILESTONE_FOR_DAYS: Array<[number, number | null]> = [
  [45, null],
  [31, null],
  [30, 30],
  [29, 30],
  [20, 30],
  [16, 30],
  [15, 15],
  [14, 15],
  [10, 15],
  [8, 15],
  [7, 7],
  [6, 7],
  [3, 7],
  [2, 7],
  [1, 1],
  [0, 0],
  [-1, null],
  [-5, null],
];

// ---- independent SQL over the real tables ----------------------------------------------------

const TODAY_SQL = `((($1::timestamp) AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Lisbon')::date`;
const LISBON = (column: string): string =>
  `(((${column}) AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Lisbon')::date`;
const MILESTONE_SQL = `CASE WHEN days = 0 THEN 0 WHEN days <= 1 THEN 1 WHEN days <= 7 THEN 7 WHEN days <= 15 THEN 15 ELSE 30 END`;

interface SqlRow {
  key: string;
  expiry_date: string;
  days: number;
  milestone: number;
}
const sqlExpected = async (
  source: 'driver' | 'document' | 'licence',
  now: Date,
): Promise<SqlRow[]> => {
  const inner: Record<typeof source, string> = {
    driver: `SELECT 'DRIVER_DOCUMENT|' || dp.id || '|DRIVING_LICENCE|' || dd.id AS key,
                    dd."drivingLicenseExpiresAt" AS expiry, dd.id AS row_id,
                    ${LISBON('dd."drivingLicenseExpiresAt"')} AS d
               FROM driver_documents dd
               JOIN driver_profiles dp ON dp.id = dd."driverProfileId"
               JOIN users u ON u.id = dp."userId"
              WHERE dd."verificationStatus" = 'APPROVED' AND dp."isDeleted" = false
                AND u.status = 'ACTIVE' AND u."isDeleted" = false
                AND dd."drivingLicenseExpiresAt" IS NOT NULL`,
    document: `SELECT 'OPERATOR_DOCUMENT|' || o.id || '|' || od.type::text || '|' || od.id AS key,
                      od."expiresAt" AS expiry, od.id AS row_id,
                      ${LISBON('od."expiresAt"')} AS d
                 FROM tvde_operator_documents od
                 JOIN tvde_operators o ON o.id = od."operatorId"
                 JOIN users u ON u.id = o."userId"
                WHERE od.type IN ('REPRESENTATIVE_ID_FRONT','REPRESENTATIVE_ID_BACK','PROOF_OF_REGISTERED_ADDRESS',
                                  'COMPANY_REGISTRATION_CERTIFICATE','IBAN_PROOF')
                  AND od."isCurrent" = true AND od.status = 'VERIFIED' AND od."expiresAt" IS NOT NULL
                  AND o.status = 'APPROVED' AND u.status = 'ACTIVE' AND u."isDeleted" = false`,
    licence: `SELECT 'OPERATOR_LICENCE|' || o.id || '|IMT_LICENCE|' AS key,
                     o."licenceExpiresAt" AS expiry, o.id AS row_id,
                     ${LISBON('o."licenceExpiresAt"')} AS d
                FROM tvde_operators o
                JOIN users u ON u.id = o."userId"
               WHERE o.status = 'APPROVED' AND u.status = 'ACTIVE' AND u."isDeleted" = false
                 AND o."licenceExpiresAt" IS NOT NULL`,
  };
  return prisma.$queryRawUnsafe<SqlRow[]>(
    `WITH t AS (SELECT ${TODAY_SQL} AS today),
          x AS (${inner[source]}),
          y AS (SELECT key, expiry, row_id, d::text AS expiry_date, (x.d - t.today)::int AS days FROM x, t)
     SELECT key, expiry_date, days, (${MILESTONE_SQL})::int AS milestone
       FROM y WHERE days BETWEEN 0 AND 30 ORDER BY expiry, row_id`,
    toText(now),
  );
};
const keyOf = (c: ExpiryCandidate): string =>
  `${c.sourceType}|${c.ownerId}|${c.documentKind}|${c.sourceRowId ?? ''}`;

const READERS: Array<['driver' | 'document' | 'licence', Reader]> = [
  ['driver', readDriverLicenceCandidates],
  ['document', readOperatorDocumentCandidates],
  ['licence', readOperatorLicenceCandidates],
];

const main = async (): Promise<void> => {
  console.log('Part 11 / Step 5.3: expiry source readers\n');
  assert.equal(TODAY, '2030-07-15');

  // ================= fixtures: Driver =================
  for (const [days] of MILESTONE_FOR_DAYS) {
    await makeDriver(`d-days-${days}`, { expiry: inDays(days) });
  }
  await makeDriver('d-x-pending', { docStatus: 'PENDING' });
  await makeDriver('d-x-rejected', { docStatus: 'REJECTED' });
  await makeDriver('d-x-doc-suspended', { docStatus: 'SUSPENDED' });
  await makeDriver('d-x-doc-blocked', { docStatus: 'TEMPORARILY_BLOCKED' });
  await makeDriver('d-x-user-suspended', { userStatus: 'SUSPENDED' });
  await makeDriver('d-x-user-deactivated', { userStatus: 'DEACTIVATED' });
  await makeDriver('d-x-user-pending-verification', { userStatus: 'PENDING_VERIFICATION' });
  await makeDriver('d-x-user-deleted', { userDeleted: true });
  await makeDriver('d-x-profile-deleted', { profileDeleted: true });
  await makeDriver('d-x-null-expiry', {
    expiry: null,
    nationalIdExpiresAt: inDays(5),
    proofOfAddressExpiresAt: inDays(5),
    taxIdExpiresAt: inDays(5),
    legacyLicenseExpiresAt: inDays(5),
  });
  await makeDriver('d-x-legacy-only', { expiry: inDays(200), legacyLicenseExpiresAt: inDays(3) });
  await makeDriver('d-x-other-three', {
    expiry: inDays(200),
    nationalIdExpiresAt: inDays(3),
    proofOfAddressExpiresAt: inDays(3),
    taxIdExpiresAt: inDays(3),
  });
  await makeDriver('d-ok-legacy-differs', {
    expiry: inDays(10),
    legacyLicenseExpiresAt: inDays(3),
  });

  // ================= fixtures: Operator documents / licence =================
  const all5 = await makeOperator('o-all5');
  await addDoc(all5, 'REPRESENTATIVE_ID_FRONT', 'o-all5/front', { expiresAt: inDays(30) });
  await addDoc(all5, 'REPRESENTATIVE_ID_BACK', 'o-all5/back', { expiresAt: inDays(30) });
  await addDoc(all5, 'PROOF_OF_REGISTERED_ADDRESS', 'o-all5/address', { expiresAt: inDays(15) });
  await addDoc(all5, 'COMPANY_REGISTRATION_CERTIFICATE', 'o-all5/company', {
    expiresAt: inDays(7),
  });
  await addDoc(all5, 'IBAN_PROOF', 'o-all5/iban', { expiresAt: inDays(0) });

  for (const type of NOT_ALLOW_LISTED) {
    const op = await makeOperator(`o-x-type-${type}`);
    await addDoc(op, type, `o-x-type-${type}/doc`, { expiresAt: inDays(5) });
  }
  // The IMT certificate row of a migrated Operator holds a copied expiry; the licence has none.
  const imtHistorical = await makeOperator('o-x-imt-historical', { licenceExpiresAt: null });
  await addDoc(imtHistorical, 'IMT_LICENCE_CERTIFICATE', 'o-x-imt-historical/doc', {
    expiresAt: inDays(3),
  });
  // The licence date is authoritative and differs from the historical copy.
  const imtDiffers = await makeOperator('o-ok-imt-differs', { licenceExpiresAt: inDays(20) });
  await addDoc(imtDiffers, 'IMT_LICENCE_CERTIFICATE', 'o-ok-imt-differs/doc', {
    expiresAt: inDays(3),
  });
  // The licence is far away; a historical copy inside the window must not make it a candidate.
  const imtFar = await makeOperator('o-x-imt-far', { licenceExpiresAt: inDays(200) });
  await addDoc(imtFar, 'IMT_LICENCE_CERTIFICATE', 'o-x-imt-far/doc', { expiresAt: inDays(3) });

  const supersededOp = await makeOperator('o-ok-versions');
  await addDoc(supersededOp, 'IBAN_PROOF', 'o-ok-versions/v1', {
    expiresAt: inDays(5),
    isCurrent: false,
    status: 'SUPERSEDED',
    version: 1,
  });
  const currentVersionId = await addDoc(supersededOp, 'IBAN_PROOF', 'o-ok-versions/v2', {
    expiresAt: inDays(9),
    version: 2,
  });
  const nonCurrent = await makeOperator('o-x-not-current');
  await addDoc(nonCurrent, 'IBAN_PROOF', 'o-x-not-current/doc', {
    expiresAt: inDays(5),
    isCurrent: false,
    status: 'VERIFIED',
  });
  const NON_VERIFIED: DocumentVerificationStatus[] = [
    'SUBMITTED',
    'UNDER_REVIEW',
    'REJECTED',
    'RESUBMISSION_REQUIRED',
    'EXPIRED',
    'SUPERSEDED',
  ];
  for (const status of NON_VERIFIED) {
    const op = await makeOperator(`o-x-doc-${status}`);
    await addDoc(op, 'IBAN_PROOF', `o-x-doc-${status}/doc`, { status });
  }
  const nullExpiry = await makeOperator('o-x-null-expiry', { licenceExpiresAt: null });
  await addDoc(nullExpiry, 'IBAN_PROOF', 'o-x-null-expiry/doc', { expiresAt: null });
  const NOT_APPROVED: OperatorStatus[] = [
    'DRAFT',
    'SUBMITTED',
    'UNDER_REVIEW',
    'REJECTED',
    'SUSPENDED',
    'DEACTIVATED',
  ];
  for (const status of NOT_APPROVED) {
    const op = await makeOperator(`o-x-status-${status}`, { status, licenceExpiresAt: inDays(5) });
    await addDoc(op, 'IBAN_PROOF', `o-x-status-${status}/doc`, { expiresAt: inDays(5) });
  }
  const BAD_OWNERS: Array<[string, UserStatus, boolean]> = [
    ['suspended', 'SUSPENDED', false],
    ['deactivated', 'DEACTIVATED', false],
    ['pending-verification', 'PENDING_VERIFICATION', false],
    ['deleted', 'ACTIVE', true],
  ];
  for (const [name, userStatus, userDeleted] of BAD_OWNERS) {
    const op = await makeOperator(`o-x-owner-${name}`, {
      userStatus,
      userDeleted,
      licenceExpiresAt: inDays(5),
    });
    await addDoc(op, 'IBAN_PROOF', `o-x-owner-${name}/doc`, { expiresAt: inDays(5) });
  }
  for (const [days] of MILESTONE_FOR_DAYS) {
    await makeOperator(`l-days-${days}`, { licenceExpiresAt: inDays(days) });
  }
  await makeOperator('l-x-null', { licenceExpiresAt: null });

  // ================= Driver =================
  console.log('Driver Driving Licence');
  const drivers = await collect(readDriverLicenceCandidates, NOW);
  await test('approved drivers with a licence expiry inside 0..30 days are candidates with the right milestone', async () => {
    const expected = MILESTONE_FOR_DAYS.flatMap(([days, milestone]) =>
      milestone === null ? [] : [`d-days-${days}:${milestone}`],
    );
    expected.push('d-ok-legacy-differs:15');
    assert.deepEqual(summarize(drivers, 'd-'), expected.sort());
  });
  await test('PENDING, REJECTED, SUSPENDED and TEMPORARILY_BLOCKED documents are excluded', async () => {
    for (const label of ['d-x-pending', 'd-x-rejected', 'd-x-doc-suspended', 'd-x-doc-blocked']) {
      assert.deepEqual(summarize(drivers, label), [], label);
    }
  });
  await test('suspended, deactivated, not-yet-active and deleted accounts, and deleted profiles, are excluded', async () => {
    for (const label of [
      'd-x-user-suspended',
      'd-x-user-deactivated',
      'd-x-user-pending-verification',
      'd-x-user-deleted',
      'd-x-profile-deleted',
    ]) {
      assert.deepEqual(summarize(drivers, label), [], label);
    }
  });
  await test('a null licence expiry is excluded, even when the other three expiry columns and the legacy date are in the window', async () => {
    assert.deepEqual(summarize(drivers, 'd-x-null-expiry'), []);
  });
  await test('the other three Driver expiry columns are ignored', async () => {
    assert.deepEqual(summarize(drivers, 'd-x-other-three'), []);
  });
  await test('the legacy DriverProfile.licenseExpiresAt is ignored (no candidate from it, and it never changes a date)', async () => {
    assert.deepEqual(summarize(drivers, 'd-x-legacy-only'), []);
    const ok = drivers.find((c) => labelOf(c) === 'd-ok-legacy-differs');
    assert.equal(ok?.daysRemaining, 10);
    assert.equal(ok?.expiryInstant.toISOString(), inDays(10).toISOString());
  });
  await test('a Driver candidate has the normalized shape and no personal data', async () => {
    const c = drivers.find((x) => labelOf(x) === 'd-days-15');
    assert.ok(c);
    assert.deepEqual(Object.keys(c).sort(), [
      'daysRemaining',
      'documentKind',
      'expiryInstant',
      'expiryLocalDate',
      'milestone',
      'ownerId',
      'sourceRowId',
      'sourceType',
    ]);
    assert.equal(c.sourceType, 'DRIVER_DOCUMENT');
    assert.equal(c.documentKind, 'DRIVING_LICENCE');
    assert.equal(c.expiryLocalDate, '2030-07-30');
    assert.equal(c.daysRemaining, 15);
    assert.equal(c.milestone, 15);
    assert.ok(c.sourceRowId && rowLabel.get(c.sourceRowId) === 'd-days-15');
    assert.ok(ownerLabel.has(c.ownerId));
  });

  // ================= Operator documents =================
  console.log('\nOperator onboarding documents');
  const documents = await collect(readOperatorDocumentCandidates, NOW);
  await test('the allow-list is exactly the five approved types and never the IMT certificate', async () => {
    assert.deepEqual([...OPERATOR_DOCUMENT_REMINDER_TYPES].sort(), [...ALLOW_LISTED].sort());
    assert.ok(
      !(OPERATOR_DOCUMENT_REMINDER_TYPES as readonly string[]).includes('IMT_LICENCE_CERTIFICATE'),
    );
  });
  await test('every OperatorDocumentType is either allow-listed or deliberately excluded (a new type forces a decision)', async () => {
    const rows = await prisma.$queryRaw<{ v: string }[]>`
      SELECT unnest(enum_range(NULL::"OperatorDocumentType"))::text AS v`;
    assert.deepEqual(rows.map((r) => r.v).sort(), [...ALL_OPERATOR_DOCUMENT_TYPES].sort());
  });
  await test('all five allow-listed types are included when eligible, with the right kind and milestone', async () => {
    const mine = documents.filter((c) => labelOf(c)?.startsWith('o-all5/'));
    const byLabel = Object.fromEntries(
      mine.map((c) => [labelOf(c), `${c.documentKind}:${c.milestone}:${c.daysRemaining}`]),
    );
    assert.deepEqual(byLabel, {
      'o-all5/front': 'REPRESENTATIVE_ID_FRONT:30:30',
      'o-all5/back': 'REPRESENTATIVE_ID_BACK:30:30',
      'o-all5/address': 'PROOF_OF_REGISTERED_ADDRESS:15:15',
      'o-all5/company': 'COMPANY_REGISTRATION_CERTIFICATE:7:7',
      'o-all5/iban': 'IBAN_PROOF:0:0',
    });
  });
  await test('Representative ID front and back with the same date are two candidates with different sourceRowIds', async () => {
    const front = documents.find((c) => labelOf(c) === 'o-all5/front');
    const back = documents.find((c) => labelOf(c) === 'o-all5/back');
    assert.ok(front && back);
    assert.equal(front.ownerId, back.ownerId);
    assert.equal(front.expiryLocalDate, back.expiryLocalDate);
    assert.notEqual(front.sourceRowId, back.sourceRowId);
    assert.notEqual(front.documentKind, back.documentKind);
  });
  await test('every non-allow-listed type is excluded', async () => {
    for (const type of NOT_ALLOW_LISTED)
      assert.deepEqual(summarize(documents, `o-x-type-${type}`), [], type);
  });
  await test('a historical IMT certificate row with a copied expiry is never a candidate (document or licence)', async () => {
    const licences = await collect(readOperatorLicenceCandidates, NOW);
    for (const label of ['o-x-imt-historical', 'o-x-imt-far']) {
      assert.deepEqual(summarize(documents, label), [], `${label} as document`);
      assert.deepEqual(summarize(licences, label), [], `${label} as licence`);
    }
  });
  await test('only the current VERIFIED version counts, and its row id is the sourceRowId', async () => {
    const mine = documents.filter((c) => labelOf(c)?.startsWith('o-ok-versions'));
    assert.equal(mine.length, 1);
    assert.equal(mine[0].sourceRowId, currentVersionId);
    assert.equal(mine[0].daysRemaining, 9);
    assert.deepEqual(summarize(documents, 'o-x-not-current'), []);
  });
  await test('every non-VERIFIED status is excluded', async () => {
    for (const status of NON_VERIFIED)
      assert.deepEqual(summarize(documents, `o-x-doc-${status}`), [], status);
  });
  await test('a null expiry is excluded', async () => {
    assert.deepEqual(summarize(documents, 'o-x-null-expiry'), []);
  });
  await test('an Operator that is not APPROVED is excluded', async () => {
    for (const status of NOT_APPROVED)
      assert.deepEqual(summarize(documents, `o-x-status-${status}`), [], status);
  });
  await test('an inactive or deleted owner account is excluded', async () => {
    for (const [name] of BAD_OWNERS)
      assert.deepEqual(summarize(documents, `o-x-owner-${name}`), [], name);
  });

  // ================= Operator licence =================
  console.log('\nOperator IMT licence');
  const licences = await collect(readOperatorLicenceCandidates, NOW);
  await test('approved Operators with a licence expiry inside 0..30 days are candidates with the right milestone', async () => {
    const expected = MILESTONE_FOR_DAYS.flatMap(([days, milestone]) =>
      milestone === null ? [] : [`l-days-${days}:${milestone}`],
    );
    assert.deepEqual(summarize(licences, 'l-'), expected.sort());
  });
  await test('sourceType, kind and a null sourceRowId; the owner is the Operator id', async () => {
    const c = licences.find((x) => labelOf(x) === 'l-days-7');
    assert.ok(c);
    assert.equal(c.sourceType, 'OPERATOR_LICENCE');
    assert.equal(c.documentKind, 'IMT_LICENCE');
    assert.equal(c.sourceRowId, null);
    assert.ok(operatorIds.includes(c.ownerId));
    assert.deepEqual(Object.keys(c).sort(), [
      'daysRemaining',
      'documentKind',
      'expiryInstant',
      'expiryLocalDate',
      'milestone',
      'ownerId',
      'sourceRowId',
      'sourceType',
    ]);
  });
  await test('a null licence expiry, a non-APPROVED Operator and an inactive or deleted owner are excluded', async () => {
    assert.deepEqual(summarize(licences, 'l-x-null'), []);
    for (const status of NOT_APPROVED)
      assert.deepEqual(summarize(licences, `o-x-status-${status}`), [], status);
    for (const [name] of BAD_OWNERS)
      assert.deepEqual(summarize(licences, `o-x-owner-${name}`), [], name);
  });
  await test('the licence date comes from TvdeOperator.licenceExpiresAt, not the IMT document row', async () => {
    const c = licences.find((x) => labelOf(x) === 'o-ok-imt-differs');
    assert.ok(c);
    assert.equal(c.daysRemaining, 20);
    assert.equal(c.milestone, 30);
    assert.equal(c.expiryInstant.toISOString(), inDays(20).toISOString());
    assert.deepEqual(summarize(documents, 'o-ok-imt-differs'), []);
  });

  // ================= Lisbon boundaries and DST =================
  console.log('\nLisbon midnight and DST boundaries (Driver reader)');
  const BOUNDARIES: Array<[string, string]> = [
    ['b-prev-day-end', '2030-07-14T22:59:59.999Z'],
    ['b-today-start', '2030-07-14T23:00:00.000Z'],
    ['b-today-early', '2030-07-15T00:30:00.000Z'],
    ['b-today-end', '2030-07-15T22:59:59.999Z'],
    ['b-tomorrow-start', '2030-07-15T23:00:00.000Z'],
    ['b-day30-end', '2030-08-14T22:59:59.999Z'],
    ['b-day31-start', '2030-08-14T23:00:00.000Z'],
    ['sp-a', '2030-03-31T22:59:59.999Z'],
    ['sp-b', '2030-03-31T23:00:00.000Z'],
    ['sp-c', '2030-03-31T00:30:00.000Z'],
    ['au-a', '2030-10-26T23:00:00.000Z'],
    ['au-b', '2030-10-27T23:59:59.999Z'],
    ['au-c', '2030-10-28T00:00:00.000Z'],
  ];
  for (const [label, iso] of BOUNDARIES) await makeDriver(label, { expiry: new Date(iso) });
  const at = async (iso: string, prefix: string): Promise<string[]> =>
    summarize(await collect(readDriverLicenceCandidates, new Date(iso)), prefix);
  await test('summer, now 12:00Z: the Lisbon day is 00:00-23:59:59.999 local; day 30 ends before day 31 starts', async () => {
    assert.deepEqual(await at('2030-07-15T12:00:00Z', 'b-'), [
      'b-day30-end:30',
      'b-today-early:0',
      'b-today-end:0',
      'b-today-start:0',
      'b-tomorrow-start:1',
    ]);
  });
  await test('summer, now 23:30Z (already the 16th in Lisbon): the 15th is past, the 16th is day 0', async () => {
    assert.deepEqual(await at('2030-07-15T23:30:00Z', 'b-'), [
      'b-day30-end:30',
      'b-day31-start:30',
      'b-tomorrow-start:0',
    ]);
  });
  await test('spring DST (2030-03-31): the day before the change sees 03-31 as day 1 and 04-01 as day 2', async () => {
    assert.deepEqual(await at('2030-03-30T12:00:00Z', 'sp-'), ['sp-a:1', 'sp-b:7', 'sp-c:1']);
  });
  await test('spring DST: day 30 ends at 22:59:59.999Z because the day started an hour earlier than UTC midnight', async () => {
    assert.deepEqual(await at('2030-03-01T12:00:00Z', 'sp-'), ['sp-a:30', 'sp-c:30']);
  });
  await test('autumn DST (2030-10-27): day 1 / day 2 follow Lisbon dates across the 25-hour day', async () => {
    assert.deepEqual(await at('2030-10-26T12:00:00Z', 'au-'), ['au-a:1', 'au-b:1', 'au-c:7']);
  });
  await test('autumn DST: day 30 ends at 23:59:59.999Z (winter time again)', async () => {
    assert.deepEqual(await at('2030-09-27T12:00:00Z', 'au-'), ['au-a:30', 'au-b:30']);
  });

  // ================= SQL agreement over the real columns =================
  console.log('\nSQL agreement over the real table columns');
  const NOWS = [
    '2030-07-15T12:00:00Z',
    '2030-07-15T23:30:00Z',
    '2030-03-30T12:00:00Z',
    '2030-03-01T12:00:00Z',
    '2030-10-26T12:00:00Z',
    '2030-09-27T12:00:00Z',
    '2030-12-31T23:59:59Z',
  ];
  for (const [source, reader] of READERS) {
    await test(`${source}: the reader returns exactly the rows (and date, days, milestone) an independent SQL computation selects, for ${NOWS.length} instants`, async () => {
      for (const iso of NOWS) {
        const now = new Date(iso);
        const expected = await sqlExpected(source, now);
        const actual = await collect(reader, now);
        assert.deepEqual(
          actual.map((c) => `${keyOf(c)}|${c.expiryLocalDate}|${c.daysRemaining}|${c.milestone}`),
          expected.map((r) => `${r.key}|${r.expiry_date}|${r.days}|${r.milestone}`),
          `${source} @ ${iso}`,
        );
      }
    });
  }

  // ================= Paging =================
  console.log('\nPaging and ordering');
  const TIE = inDays(12);
  for (let i = 0; i < 13; i += 1) await makeDriver(`p-d-tie-${i}`, { expiry: TIE });
  for (let i = 0; i < 7; i += 1) await makeDriver(`p-d-${i}`, { expiry: inDays(1 + i) });
  for (let i = 0; i < 12; i += 1) {
    const op = await makeOperator(`p-o-${i}`, { licenceExpiresAt: TIE });
    await addDoc(op, 'IBAN_PROOF', `p-o-${i}/iban`, { expiresAt: TIE });
    await addDoc(op, 'REPRESENTATIVE_ID_FRONT', `p-o-${i}/front`, { expiresAt: TIE });
  }
  for (const [source, reader] of READERS) {
    await test(`${source}: every page size yields the same rows in the same order as SQL ORDER BY (expiry, id), no row repeated or skipped`, async () => {
      const whole = await collect(reader, NOW, 1000);
      assert.ok(whole.length >= 20, `only ${whole.length} rows`);
      const sqlOrder = (await sqlExpected(source, NOW)).map((r) => r.key);
      assert.deepEqual(whole.map(keyOf), sqlOrder);
      assert.equal(new Set(whole.map(keyOf)).size, whole.length);
      for (let i = 1; i < whole.length; i += 1) {
        assert.ok(
          whole[i - 1].expiryInstant.getTime() <= whole[i].expiryInstant.getTime(),
          'expiry order',
        );
      }
      for (const pageSize of [1, 2, 5, 7, whole.length - 1, whole.length, whole.length + 1]) {
        assert.deepEqual(
          (await collect(reader, NOW, pageSize)).map(keyOf),
          sqlOrder,
          `pageSize ${pageSize}`,
        );
      }
    });
  }
  await test('the cursor is null exactly on the last page (a full last page needs no empty extra page)', async () => {
    const total = (await collect(readDriverLicenceCandidates, NOW, 1000)).length;
    const single = await readDriverLicenceCandidates(db, { now: NOW, pageSize: total });
    assert.equal(single.candidates.length, total);
    assert.equal(single.nextCursor, null);
    const first = await readDriverLicenceCandidates(db, { now: NOW, pageSize: total - 1 });
    assert.notEqual(first.nextCursor, null);
    const second = await readDriverLicenceCandidates(db, {
      now: NOW,
      pageSize: total - 1,
      cursor: first.nextCursor,
    });
    assert.equal(second.candidates.length, 1);
    assert.equal(second.nextCursor, null);
  });
  await test('an empty result is an empty page with a null cursor', async () => {
    const page = await readDriverLicenceCandidates(db, { now: new Date('2040-01-01T12:00:00Z') });
    assert.deepEqual(page, { candidates: [], nextCursor: null });
  });
  await test('an invalid pageSize is rejected', async () => {
    for (const pageSize of [0, -1, 1.5, 1001, NaN]) {
      await assert.rejects(
        readDriverLicenceCandidates(db, { now: NOW, pageSize }),
        RangeError,
        String(pageSize),
      );
    }
  });

  // ================= Query behaviour =================
  console.log('\nQuery behaviour');
  for (const [source, reader] of READERS) {
    await test(`${source}: one SELECT per page whatever the page size (no N+1), range-filtered on the raw expiry column`, async () => {
      queries.length = 0;
      const page = await reader(db, { now: NOW, pageSize: 25 });
      assert.ok(page.candidates.length >= 20);
      assert.equal(queries.length, 1, queries.map((q) => q.query).join('\n'));
      const { query, params } = queries[0];
      assert.match(query, /^SELECT /);
      assert.doesNotMatch(query, /AT TIME ZONE|date_trunc|EXTRACT\(|::date|DATE\(/i);
      assert.match(query, /"(expiresAt|licenceExpiresAt|drivingLicenseExpiresAt)" >= \$\d+/);
      assert.match(query, /"(expiresAt|licenceExpiresAt|drivingLicenseExpiresAt)" < \$\d+/);
      if (source === 'document') {
        for (const type of ALLOW_LISTED) assert.ok(params.includes(type), type);
        assert.ok(!params.includes('IMT_LICENCE_CERTIFICATE'));
      }
      if (source === 'licence') assert.doesNotMatch(query, /tvde_operator_documents/);
    });
  }
  await test('the indexes on (status, expiresAt) and (status, licenceExpiresAt) serve the range filters', async () => {
    const defs = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
       WHERE indexname IN ('tvde_operator_documents_status_expiresAt_idx', 'tvde_operators_status_licenceExpiresAt_idx')`;
    assert.equal(defs.length, 2);
    for (const def of defs)
      assert.match(def.indexdef, /\(status, "(expiresAt|licenceExpiresAt)"\)$/);
    // Statistics, so the planner sees the real (selective) range rather than an empty-table guess.
    await prisma.$executeRawUnsafe('ANALYZE tvde_operator_documents');
    await prisma.$executeRawUnsafe('ANALYZE tvde_operators');
    await prisma.$executeRawUnsafe('SET enable_seqscan = off');
    try {
      const plan = async (sql: string): Promise<string> =>
        (await prisma.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN ${sql}`))
          .map((r) => r['QUERY PLAN'])
          .join('\n');
      assert.match(
        await plan(
          `SELECT id FROM tvde_operator_documents WHERE status = 'VERIFIED' AND "expiresAt" >= '2030-07-14 23:00' AND "expiresAt" < '2030-08-14 23:00'`,
        ),
        /tvde_operator_documents_status_expiresAt_idx/,
      );
      assert.match(
        await plan(
          `SELECT id FROM tvde_operators WHERE status = 'APPROVED' AND "licenceExpiresAt" >= '2030-07-14 23:00' AND "licenceExpiresAt" < '2030-08-14 23:00'`,
        ),
        /tvde_operators_status_licenceExpiresAt_idx/,
      );
    } finally {
      await prisma.$executeRawUnsafe('RESET enable_seqscan');
    }
  });
  await test('the readers write nothing: the four tables are byte-identical after running every reader', async () => {
    const snapshot = async (): Promise<string> => {
      const rows = await prisma.$queryRaw<{ h: string }[]>`
        SELECT md5(
          coalesce((SELECT string_agg(t::text, '|' ORDER BY id) FROM driver_documents t), '') ||
          coalesce((SELECT string_agg(t::text, '|' ORDER BY id) FROM tvde_operator_documents t), '') ||
          coalesce((SELECT string_agg(t::text, '|' ORDER BY id) FROM tvde_operators t), '') ||
          coalesce((SELECT string_agg(t::text, '|' ORDER BY id) FROM expiry_reminder_deliveries t), '')
        ) AS h`;
      return rows[0].h;
    };
    const before = await snapshot();
    for (const [, reader] of READERS) {
      await collect(reader, NOW, 5);
      await collect(reader, new Date('2030-03-30T12:00:00Z'), 50);
    }
    assert.equal(await snapshot(), before);
    assert.equal(await prisma.expiryReminderDelivery.count(), 0);
  });
};

const cleanup = async (): Promise<void> => {
  // Documents are RESTRICT-linked to their Operator, so remove them and the Operators first; the
  // users then take their driver profiles and documents with them (ON DELETE CASCADE).
  await prisma.tvdeOperatorDocument.deleteMany({ where: { operatorId: { in: operatorIds } } });
  await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  const left =
    (await prisma.user.count({ where: { id: { in: userIds } } })) +
    (await prisma.tvdeOperator.count({ where: { id: { in: operatorIds } } }));
  if (left !== 0) failures.push(`cleanup left ${left} rows`);
};

main()
  .catch((error: unknown) => {
    failures.push(
      `unexpected: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
  })
  .finally(async () => {
    await cleanup().catch((error: unknown) => failures.push(`cleanup: ${String(error)}`));
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failures.length} failed`);
    if (failures.length > 0) {
      console.error(`Failed: ${failures.join('; ')}`);
      process.exit(1);
    }
  });
