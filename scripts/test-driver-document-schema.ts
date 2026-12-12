// Local-only guard first: this script writes rows, so it only runs against a throwaway local database
// that already has every migration applied.
//
//   npm run test:driver-document-schema
//
// Covers the database rules of the versioned Driver documents, including the hand-written index,
// CHECKs and triggers that Prisma's drift comparison cannot see. SQL is used directly so that each
// rejection is matched to its SQLSTATE and constraint. Every case runs in a rolled-back transaction,
// except the concurrency case, which deletes what it committed.
import './helpers/local-only-env';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const connectionString = process.env.DATABASE_URL as string;
const TYPES = [
  'DRIVING_LICENCE',
  'IDENTITY_DOCUMENT',
  'DRIVER_SELFIE',
  'PROOF_OF_ADDRESS',
  'TAX_ID',
] as const;
const TWO_SIDED: ReadonlySet<string> = new Set(['DRIVING_LICENCE', 'IDENTITY_DOCUMENT']);
const ROLES = ['FRONT', 'BACK', 'SINGLE'] as const;

const UNIQUE = '23505';
const CHECK = '23514';
const RESTRICTED = '23001';
// ON DELETE RESTRICT reports 23503 up to PostgreSQL 17 and 23001 from 18.
const FK = ['23503', RESTRICTED];

const db = new Client({ connectionString });

type Columns = Record<string, unknown>;

const insert = async (table: string, columns: Columns, client: Client = db): Promise<string> => {
  const row: Columns = { id: randomUUID(), ...columns };
  const names = Object.keys(row);
  await client.query(
    `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')})
     VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(row),
  );
  return row.id as string;
};

interface Driver {
  userId: string;
  profileId: string;
}

const mkUser = (role: string, client: Client = db): Promise<string> =>
  insert('users', { role, referralCode: `T${randomUUID()}`, updatedAt: new Date() }, client);

const mkDriver = async (client: Client = db): Promise<Driver> => {
  const userId = await mkUser('DRIVER', client);
  const profileId = await insert('driver_profiles', { userId, updatedAt: new Date() }, client);
  return { userId, profileId };
};

const mkRecord = (driver: Driver, columns: Columns = {}, client: Client = db): Promise<string> =>
  insert(
    'driver_document_records',
    {
      driverProfileId: driver.profileId,
      type: 'DRIVING_LICENCE',
      version: 1,
      uploadedById: driver.userId,
      updatedAt: new Date(),
      ...columns,
    },
    client,
  );

const stored = (key = `kyc/${randomUUID()}`): Columns => ({
  storageKey: key,
  mimeType: 'image/jpeg',
  sizeBytes: 10,
});
const legacy = (url = 'https://files.example.test/kyc-documents/old.jpg'): Columns => ({
  legacyUrl: url,
});

const mkFile = (
  driver: Driver,
  documentRecordId: string,
  role: string,
  location: Columns = stored(),
): Promise<string> =>
  insert('driver_document_files', {
    documentRecordId,
    role,
    uploadedById: driver.userId,
    ...location,
  });

/** The statement must fail with this SQLSTATE (and constraint); the transaction stays usable. */
const rejects = async (
  run: () => Promise<unknown>,
  code: string | string[],
  constraint?: string,
): Promise<void> => {
  await db.query('SAVEPOINT attempt');
  try {
    await run();
  } catch (err) {
    await db.query('ROLLBACK TO SAVEPOINT attempt');
    const error = err as { code?: string; constraint?: string; message: string };
    assert.ok([code].flat().includes(error.code ?? ''), `${error.code}: ${error.message}`);
    if (constraint) assert.equal(error.constraint, constraint, error.message);
    return;
  }
  await db.query('ROLLBACK TO SAVEPOINT attempt');
  assert.fail(`was accepted, expected ${[code].flat().join('/')} ${constraint ?? ''}`);
};

const set = (table: string, id: string, assignment: string): Promise<unknown> =>
  db.query(`UPDATE "${table}" SET ${assignment} WHERE "id" = $1`, [id]);
const remove = (table: string, id: string): Promise<unknown> =>
  db.query(`DELETE FROM "${table}" WHERE "id" = $1`, [id]);

let passed = 0;
let failed = 0;
const run = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ❌ ${name}\n     ${(err as Error).message}`);
  }
};
const test = (name: string, fn: (driver: Driver) => Promise<void>): Promise<void> =>
  run(name, async () => {
    await db.query('BEGIN');
    try {
      await fn(await mkDriver());
    } finally {
      await db.query('ROLLBACK');
    }
  });

async function main(): Promise<void> {
  await db.connect();
  console.log('🧪 Driver document schema tests\n');

  await run('the enums hold exactly the approved document types and file roles', async () => {
    const values = async (name: string): Promise<string[]> =>
      (
        await db.query(
          `SELECT e.enumlabel AS v FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
           WHERE t.typname = $1 ORDER BY e.enumsortorder`,
          [name],
        )
      ).rows.map((r) => r.v);
    // The KYC types above, then the professional qualification certificates.
    assert.deepEqual(await values('DriverDocumentType'), [...TYPES, 'GROUP_2', 'CMTVDE']);
    assert.deepEqual(await values('DriverDocumentFileRole'), [...ROLES]);
  });

  await test('defaults: a new record is SUBMITTED, not current, not flagged', async (driver) => {
    const id = await mkRecord(driver);
    const row = (await db.query('SELECT * FROM driver_document_records WHERE id = $1', [id]))
      .rows[0];
    assert.equal(row.status, 'SUBMITTED');
    assert.equal(row.isCurrent, false);
    assert.equal(row.reconciliationRequired, false);
    assert.equal(row.submittedAt, null);
  });

  await test('(profile, type, version) is unique; other types and drivers are free', async (driver) => {
    await mkRecord(driver);
    await rejects(
      () => mkRecord(driver),
      UNIQUE,
      'driver_document_records_driverProfileId_type_version_key',
    );
    await mkRecord(driver, { version: 2 });
    await mkRecord(driver, { type: 'TAX_ID' });
    await mkRecord(await mkDriver());
  });

  await test('only one record per (profile, type) can be current', async (driver) => {
    await mkRecord(driver, { isCurrent: true, status: 'VERIFIED' });
    const next = await mkRecord(driver, { version: 2 });
    await mkRecord(driver, { version: 3, status: 'REJECTED' });

    const constraint = 'driver_document_records_one_current_key';
    await rejects(() => mkRecord(driver, { version: 4, isCurrent: true }), UNIQUE, constraint);
    await rejects(
      () => set('driver_document_records', next, '"isCurrent" = true'),
      UNIQUE,
      constraint,
    );
    await mkRecord(driver, { type: 'TAX_ID', isCurrent: true });
    await mkRecord(await mkDriver(), { isCurrent: true });
  });

  await test('a replacement is reviewed beside the verified version, then takes over', async (driver) => {
    const first = await mkRecord(driver, { isCurrent: true, status: 'VERIFIED' });
    const selfie = await mkRecord(driver, {
      type: 'DRIVER_SELFIE',
      isCurrent: true,
      status: 'VERIFIED',
    });
    const rejected = await mkRecord(driver, { version: 2, status: 'UNDER_REVIEW' });
    await set(
      'driver_document_records',
      rejected,
      `"status" = 'REJECTED', "rejectionReason" = 'Blurred', "reviewedAt" = now()`,
    );
    const approved = await mkRecord(driver, { version: 3 });
    await set('driver_document_records', first, '"isCurrent" = false');
    await set('driver_document_records', approved, `"status" = 'VERIFIED', "isCurrent" = true`);

    const rows = (
      await db.query(
        `SELECT id, status, "isCurrent" FROM driver_document_records WHERE "driverProfileId" = $1`,
        [driver.profileId],
      )
    ).rows;
    const byId = new Map(rows.map((r) => [r.id, `${r.status}/${r.isCurrent}`]));
    assert.equal(rows.length, 4);
    assert.equal(byId.get(first), 'VERIFIED/false');
    assert.equal(byId.get(rejected), 'REJECTED/false');
    assert.equal(byId.get(approved), 'VERIFIED/true');
    assert.equal(byId.get(selfie), 'VERIFIED/true');
  });

  await test('record CHECKs: version, dates, reviewer, superseded, reconciliation', async (driver) => {
    const bad = (columns: Columns, constraint: string) =>
      rejects(() => mkRecord(driver, columns), CHECK, `driver_document_records_${constraint}_chk`);

    await bad({ version: 0 }, 'version');
    await bad({ issuedAt: '2030-01-02', expiresAt: '2030-01-01' }, 'dates');
    await bad({ issuedAt: '2030-01-01', expiresAt: '2030-01-01' }, 'dates');
    await bad({ reviewedById: driver.userId }, 'reviewer');
    await bad({ isCurrent: true, status: 'SUPERSEDED' }, 'superseded');
    await bad({ reconciliationRequired: true }, 'reconciliation');
    await bad({ reconciliationRequired: true, reconciliationReason: '  ' }, 'reconciliation');

    // Legacy shapes that must stay representable: review time without reviewer, one date only,
    // an already expired verified document, a flagged record, a resolved flag that kept its note.
    await mkRecord(driver, { version: 1, reviewedAt: new Date(), status: 'VERIFIED' });
    await mkRecord(driver, { version: 2, expiresAt: '2001-01-01', status: 'VERIFIED' });
    await mkRecord(driver, {
      version: 3,
      reconciliationRequired: true,
      reconciliationReason: 'Legacy status SUSPENDED',
    });
    await mkRecord(driver, { version: 4, reconciliationReason: 'Resolved by an admin' });
    await mkRecord(driver, { version: 5, status: 'SUPERSEDED' });
  });

  await test('driver, type and version of a record cannot change', async (driver) => {
    const id = await mkRecord(driver);
    const other = await mkDriver();
    for (const assignment of [
      `"type" = 'TAX_ID'`,
      '"version" = 2',
      `"driverProfileId" = '${other.profileId}'`,
    ]) {
      await rejects(() => set('driver_document_records', id, assignment), RESTRICTED);
    }
    await set('driver_document_records', id, `"status" = 'EXPIRED', "version" = 1`);
  });

  await test('a document type outside the first release is rejected', async (driver) => {
    for (const type of ['CMT_CERTIFICATE', 'CRIMINAL_RECORD', 'NATIONAL_ID']) {
      await rejects(() => mkRecord(driver, { type }), '22P02');
    }
  });

  await test('a file has exactly one of storageKey and legacyUrl', async (driver) => {
    const record = await mkRecord(driver);
    const constraint = 'driver_document_files_one_location_chk';
    await rejects(
      () => mkFile(driver, record, 'FRONT', { ...stored(), ...legacy() }),
      CHECK,
      constraint,
    );
    await rejects(
      () => mkFile(driver, record, 'FRONT', { mimeType: 'image/jpeg', sizeBytes: 1 }),
      CHECK,
      constraint,
    );
    const front = await mkFile(driver, record, 'FRONT', stored());
    await mkFile(driver, record, 'BACK', legacy());
    await rejects(
      () => set('driver_document_files', front, `"legacyUrl" = 'https://x.test/a'`),
      CHECK,
      constraint,
    );
  });

  await test('file CHECKs: key shape, blank values and metadata', async (driver) => {
    const record = await mkRecord(driver);
    const bad = (location: Columns, constraint: string) =>
      rejects(
        () => mkFile(driver, record, 'FRONT', location),
        CHECK,
        `driver_document_files_${constraint}_chk`,
      );

    for (const key of ['https://x.test/a.jpg', '/kyc/a.jpg', ' ']) {
      await bad(stored(key), 'storage_key');
    }
    await bad(legacy('  '), 'legacy_url');
    await bad({ storageKey: 'kyc/a', sizeBytes: 1 }, 'stored_metadata');
    await bad({ storageKey: 'kyc/a', mimeType: 'image/png' }, 'stored_metadata');
    await bad({ ...stored(), sizeBytes: 0 }, 'metadata');
    await bad({ ...legacy(), sizeBytes: -1 }, 'metadata');
    await bad({ ...stored(), mimeType: ' ' }, 'metadata');
    await bad({ ...stored(), contentSha256: 'A'.repeat(64) }, 'metadata');
    await bad({ ...stored(), contentSha256: 'a'.repeat(63) }, 'metadata');

    await mkFile(driver, record, 'FRONT', { ...stored(), contentSha256: 'a'.repeat(64) });
    await mkFile(driver, record, 'BACK', legacy('not-even-a-url'));
  });

  await test('every type/role/location combination is allowed or rejected as specified', async (driver) => {
    let checked = 0;
    for (const type of TYPES) {
      for (const role of ROLES) {
        for (const [kind, location] of [
          ['stored', stored()],
          ['legacy', legacy()],
        ] as const) {
          const record = await mkRecord(driver, { type, version: ++checked });
          const allowed = TWO_SIDED.has(type)
            ? role !== 'SINGLE' || kind === 'legacy'
            : role === 'SINGLE';
          const attempt = () => mkFile(driver, record, role, location);
          try {
            if (allowed) await attempt();
            else await rejects(attempt, CHECK, 'driver_document_files_role_type_chk');
          } catch (err) {
            throw new Error(`${type}/${role}/${kind}: ${(err as Error).message}`, { cause: err });
          }
        }
      }
    }
    assert.equal(checked, 30);
  });

  await test('the role rule also holds when a file is edited', async (driver) => {
    const licence = await mkRecord(driver);
    const selfie = await mkRecord(driver, { type: 'DRIVER_SELFIE' });
    const front = await mkFile(driver, licence, 'FRONT');
    const constraint = 'driver_document_files_role_type_chk';
    await rejects(
      () => set('driver_document_files', front, `"role" = 'SINGLE'`),
      CHECK,
      constraint,
    );
    await rejects(
      () => set('driver_document_files', front, `"documentRecordId" = '${selfie}'`),
      CHECK,
      constraint,
    );
  });

  await test('a legacy SINGLE licence file can later move to private storage', async (driver) => {
    const record = await mkRecord(driver);
    const file = await mkFile(driver, record, 'SINGLE', legacy());
    await set(
      'driver_document_files',
      file,
      `"legacyUrl" = NULL, "storageKey" = 'kyc/moved', "mimeType" = 'image/jpeg', "sizeBytes" = 5`,
    );
  });

  await test('one file per role per version; keys and URLs may be shared', async (driver) => {
    const first = await mkRecord(driver);
    const second = await mkRecord(driver, { version: 2 });
    await mkFile(driver, first, 'FRONT', stored('kyc/same'));
    await rejects(
      () => mkFile(driver, first, 'FRONT'),
      UNIQUE,
      'driver_document_files_documentRecordId_role_key',
    );
    await mkFile(driver, second, 'FRONT', stored('kyc/same'));
    await mkFile(driver, first, 'BACK', legacy());
    const other = await mkDriver();
    await mkFile(other, await mkRecord(other), 'BACK', legacy());
  });

  await test('history cannot be removed by deleting a record, driver or user', async (driver) => {
    const reviewer = await mkUser('ADMIN');
    const uploader = await mkUser('ADMIN');
    const record = await mkRecord(driver, { reviewedById: reviewer, reviewedAt: new Date() });
    const file = await mkFile(driver, record, 'FRONT');
    await set('driver_document_files', file, `"uploadedById" = '${uploader}'`);

    await rejects(
      () => remove('driver_document_records', record),
      FK,
      'driver_document_files_documentRecordId_fkey',
    );
    await rejects(
      () => remove('driver_profiles', driver.profileId),
      FK,
      'driver_document_records_driverProfileId_fkey',
    );
    // Deleting the driver's user would cascade to the profile, which the records block.
    await rejects(() => remove('users', driver.userId), FK);
    await rejects(() => remove('users', reviewer), FK, 'driver_document_records_reviewedById_fkey');
    await rejects(() => remove('users', uploader), FK, 'driver_document_files_uploadedById_fkey');
  });

  await run('every foreign key of both tables is ON DELETE RESTRICT', async () => {
    const { rows } = await db.query(
      `SELECT conname, confdeltype FROM pg_constraint WHERE contype = 'f' AND conrelid IN
       ('driver_document_records'::regclass, 'driver_document_files'::regclass)`,
    );
    assert.equal(rows.length, 5);
    assert.deepEqual(
      rows.filter((r) => r.confdeltype !== 'r'),
      [],
    );
  });

  await run('two concurrent transactions cannot both make a version current', async () => {
    const a = new Client({ connectionString });
    const b = new Client({ connectionString });
    await a.connect();
    await b.connect();
    const driver = await mkDriver();
    try {
      await a.query('BEGIN');
      await b.query('BEGIN');
      await mkRecord(driver, { isCurrent: true }, a);
      const second = mkRecord(driver, { version: 2, isCurrent: true }, b).then(
        () => 'accepted',
        (err: { code: string }) => err.code,
      );
      await a.query('COMMIT');
      assert.equal(await second, UNIQUE);
      await b.query('ROLLBACK');
    } finally {
      await a.end();
      await b.end();
      await db.query('DELETE FROM driver_document_records WHERE "driverProfileId" = $1', [
        driver.profileId,
      ]);
      await remove('driver_profiles', driver.profileId);
      await remove('users', driver.userId);
    }
  });

  await run('Prisma Client writes and reads a version with its files', async () => {
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
    const driver = await mkDriver();
    try {
      await prisma.driverDocumentRecord.create({
        data: {
          driverProfileId: driver.profileId,
          type: 'IDENTITY_DOCUMENT',
          version: 1,
          uploadedById: driver.userId,
          files: {
            create: (['FRONT', 'BACK'] as const).map((role) => ({
              role,
              storageKey: `kyc/${role}`,
              mimeType: 'image/png',
              sizeBytes: 3,
              uploadedById: driver.userId,
            })),
          },
        },
      });
      const profile = await prisma.driverProfile.findUniqueOrThrow({
        where: { id: driver.profileId },
        include: { documentRecords: { include: { files: true } }, document: true },
      });
      assert.equal(profile.documentRecords[0].files.length, 2);
      assert.equal(profile.document, null, 'no legacy row is created');
    } finally {
      await prisma.driverDocumentFile.deleteMany({ where: { uploadedById: driver.userId } });
      await prisma.driverDocumentRecord.deleteMany({
        where: { driverProfileId: driver.profileId },
      });
      await prisma.$disconnect();
      await remove('driver_profiles', driver.profileId);
      await remove('users', driver.userId);
    }
  });

  await db.end();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('❌ Driver document schema tests crashed:', err);
  process.exit(1);
});
