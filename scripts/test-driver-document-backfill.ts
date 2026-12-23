// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:driver-document-backfill`.
import './helpers/isolated-redis-db';
import './helpers/local-only-env';
import './helpers/driver-document-upload-test-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { DriverDocumentType, User as UserRow } from '@prisma/client';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import {
  FLAG_REASONS,
  backfillDriverDocuments,
  type BackfillResult,
} from '../src/modules/driver-document/driver-document.backfill';
import { cleanup, mkAdmin, runner, validDocuments } from './helpers/kyc-fixtures';
import {
  ALL_TYPES,
  api,
  call,
  legacyDriver,
  legacyUrlOf,
  ok,
  submit,
  tokenFor,
  type Driver,
} from './helpers/private-document-flow';
import { legacyKycSubmit } from './helpers/legacy-kyc-submit';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/** The legacy document backfill against the real database and its constraints. */

const { section, test: run, finish } = runner();
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  await run(name, body);
};
let admin: User;
let adminToken = '';

const FUTURE = new Date('2031-12-31T00:00:00Z');
const PAST = new Date('2020-01-31T00:00:00Z');
const REVIEWED = new Date('2026-01-15T10:00:00Z');

const records = (d: Driver, type?: DriverDocumentType) =>
  prisma.driverDocumentRecord.findMany({
    where: { driverProfileId: d.profileId, type },
    include: { files: true },
    orderBy: [{ type: 'asc' }, { version: 'asc' }],
  });
const one = async (d: Driver, type: DriverDocumentType) => {
  const found = await records(d, type);
  assert.equal(found.length, 1, `${type} has ${found.length} records`);
  return found[0];
};
/** e.g. "1:VERIFIED*,2:SUBMITTED" (* = current). */
const history = async (d: Driver, type: DriverDocumentType) =>
  (await records(d, type))
    .map((r) => `${r.version}:${r.status}${r.isCurrent ? '*' : ''}`)
    .join(',');
const legacyRow = (d: Driver) =>
  prisma.driverDocument.findUniqueOrThrow({ where: { driverProfileId: d.profileId } });

const everyRecord = () =>
  prisma.driverDocumentRecord.findMany({ include: { files: true }, orderBy: { id: 'asc' } });
const everyRow = () => prisma.driverDocument.findMany({ orderBy: { id: 'asc' } });

const accept = (d: Driver) => call('PATCH', `/kyc/${d.user.id}/accept-user`, adminToken);
const mustBe = (status: number, res: { status: number; text: string }) =>
  assert.equal(res.status, status, res.text);

const numbers = (r: BackfillResult) => ({
  rowsScanned: r.rowsScanned,
  rowsEligible: r.rowsEligible,
  ...r.slots,
  recordsToCreate: r.recordsToCreate,
  recordsFlagged: r.recordsFlagged,
  ...r.recordsByStatus,
});
/** What the fixtures added to a report, whatever else the database holds. */
const added = (before: BackfillResult, after: BackfillResult) => {
  const base: Record<string, number> = numbers(before);
  return Object.fromEntries(
    Object.entries(numbers(after)).map(([key, value]) => [key, value - base[key]]),
  );
};

async function main(): Promise<void> {
  const server = createApp().listen(0);
  api.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = await mkAdmin();
  adminToken = await tokenFor(admin);

  const baseline = await backfillDriverDocuments();

  const approved = await legacyDriver(
    { userStatus: 'ACTIVE', kycStatus: 'APPROVED', documentStatus: 'APPROVED' },
    { reviewedAt: REVIEWED, taxIdExpiresAt: FUTURE },
  );
  const pending = await legacyDriver({ documentStatus: 'PENDING' });
  const rejected = await legacyDriver(
    { kycStatus: 'REJECTED', documentStatus: 'REJECTED', rejectionReason: 'Blurry' },
    { reviewedAt: REVIEWED },
  );
  const suspendedApproved = await legacyDriver(
    {
      userStatus: 'SUSPENDED',
      previousStatus: 'ACTIVE',
      kycStatus: 'SUSPENDED',
      previousKycStatus: 'APPROVED',
      documentStatus: 'SUSPENDED',
      previousDocumentStatus: 'APPROVED',
      rejectionReason: 'Fraud report',
    },
    { reviewedAt: REVIEWED },
  );
  const suspendedPending = await legacyDriver({
    userStatus: 'SUSPENDED',
    previousStatus: 'PENDING_VERIFICATION',
    kycStatus: 'SUSPENDED',
    previousKycStatus: 'UNDER_REVIEW',
    documentStatus: 'SUSPENDED',
    previousDocumentStatus: 'PENDING',
  });
  const blockedUnknown = await legacyDriver({
    userStatus: 'SUSPENDED',
    kycStatus: 'SUSPENDED',
    documentStatus: 'TEMPORARILY_BLOCKED',
  });
  const inconsistent = await legacyDriver(
    { userStatus: 'ACTIVE', kycStatus: 'APPROVED', documentStatus: 'APPROVED' },
    { drivingLicenseExpiresAt: null, taxIdExpiresAt: PAST },
  );
  const partial = await legacyDriver(
    { documentStatus: 'PENDING' },
    {
      drivingLicenseUrl: `private-document:${crypto.randomUUID()}`,
      driverSelfieUrl: null,
      taxIdUrl: '   ',
    },
  );
  const drivers = [
    approved,
    pending,
    rejected,
    suspendedApproved,
    suspendedPending,
    blockedUnknown,
    inconsistent,
    partial,
  ];
  const expected = {
    rowsScanned: 8,
    rowsEligible: 8,
    empty: 2,
    privateReference: 1,
    alreadyBackfilled: 0,
    typeHasOtherVersions: 0,
    recordsToCreate: 37,
    // All of the three suspended rows (15), licence and ID of the other full rows plus the ID of
    // the partial one (9), and the expired tax document.
    recordsFlagged: 15 + 9 + 1,
    VERIFIED: 15,
    SUBMITTED: 17,
    REJECTED: 5,
  };

  section('Dry run');
  await test('reports what would happen and writes nothing', async () => {
    const [recordsBefore, rowsBefore] = [await everyRecord(), await everyRow()];
    const report = await backfillDriverDocuments({ batchSize: 3 });
    assert.equal(report.dryRun, true);
    assert.equal(report.recordsCreated, 0);
    assert.deepEqual(report.failed, []);
    assert.deepEqual(added(baseline, report), expected);
    assert.deepEqual(await everyRecord(), recordsBefore);
    assert.deepEqual(await everyRow(), rowsBefore);
  });

  const rowsBeforeApply = await everyRow();

  section('Apply');
  await test('creates exactly what the dry run reported and leaves the legacy rows alone', async () => {
    const result = await backfillDriverDocuments({ apply: true, batchSize: 3 });
    assert.equal(result.dryRun, false);
    assert.deepEqual(result.failed, []);
    assert.equal(result.recordsCreated, result.recordsToCreate);
    assert.deepEqual(added(baseline, result), expected);
    assert.deepEqual(await everyRow(), rowsBeforeApply);
  });

  await test('every file is the SINGLE legacy URL, with nothing guessed', async () => {
    for (const d of drivers) {
      for (const record of await records(d)) {
        assert.equal(record.version, 1);
        assert.equal(record.uploadedById, d.user.id);
        assert.equal(record.reviewedById, null);
        assert.equal(record.documentNumber, null);
        assert.equal(record.issuedAt, null);
        assert.equal(record.submittedAt, null);
        assert.equal(record.files.length, 1);
        const [file] = record.files;
        assert.equal(file.role, 'SINGLE');
        assert.ok(file.legacyUrl?.startsWith(`https://files.example.test/${d.profileId}/`));
        assert.deepEqual(
          [file.storageKey, file.mimeType, file.sizeBytes, file.contentSha256],
          [null, null, null, null],
        );
        assert.equal(file.uploadedById, d.user.id);
      }
    }
  });

  await test('APPROVED: verified and current; only licence and ID are flagged', async () => {
    for (const type of ALL_TYPES) {
      assert.equal(await history(approved, type), '1:VERIFIED*');
      const record = await one(approved, type);
      const twoSided = type === 'DRIVING_LICENCE' || type === 'IDENTITY_DOCUMENT';
      assert.equal(record.reconciliationRequired, twoSided, type);
      assert.equal(record.reconciliationReason, twoSided ? FLAG_REASONS.UNIDENTIFIED_SIDES : null);
      assert.deepEqual(record.reviewedAt, REVIEWED);
    }
    assert.deepEqual((await one(approved, 'DRIVING_LICENCE')).expiresAt, FUTURE);
    assert.deepEqual((await one(approved, 'TAX_ID')).expiresAt, FUTURE);
    assert.equal((await one(approved, 'DRIVER_SELFIE')).expiresAt, null);
  });

  await test('PENDING: submitted, not current, not reviewed', async () => {
    for (const type of ALL_TYPES) {
      assert.equal(await history(pending, type), '1:SUBMITTED');
      assert.equal((await one(pending, type)).reviewedAt, null);
    }
  });

  await test('REJECTED: carries the reason and the review time', async () => {
    for (const type of ALL_TYPES) {
      assert.equal(await history(rejected, type), '1:REJECTED');
      const record = await one(rejected, type);
      assert.equal(record.rejectionReason, 'Blurry');
      assert.deepEqual(record.reviewedAt, REVIEWED);
    }
  });

  await test('suspended or blocked: the earlier status, flagged, without the suspension details', async () => {
    const cases = [
      [suspendedApproved, '1:VERIFIED*', FLAG_REASONS.SUSPENDED_ROW],
      [suspendedPending, '1:SUBMITTED', FLAG_REASONS.SUSPENDED_ROW],
      [blockedUnknown, '1:SUBMITTED', FLAG_REASONS.SUSPENDED_ROW_UNKNOWN_STATUS],
    ] as const;
    for (const [d, expectedHistory, reason] of cases) {
      for (const type of ALL_TYPES) {
        assert.equal(await history(d, type), expectedHistory);
        const record = await one(d, type);
        assert.equal(record.reconciliationRequired, true);
        assert.ok(record.reconciliationReason?.includes(reason), record.reconciliationReason!);
        assert.equal(record.reviewedAt, null);
        assert.equal(record.rejectionReason, null);
      }
    }
  });

  await test('approved but expired, or without a required date, is flagged', async () => {
    const licence = await one(inconsistent, 'DRIVING_LICENCE');
    assert.ok(licence.reconciliationReason?.includes(FLAG_REASONS.APPROVED_WITHOUT_EXPIRY));
    const tax = await one(inconsistent, 'TAX_ID');
    assert.equal(tax.reconciliationReason, FLAG_REASONS.APPROVED_BUT_EXPIRED);
    assert.equal(tax.status, 'VERIFIED');
  });

  await test('private references and empty slots are skipped', async () => {
    const types = (await records(partial)).map((record) => record.type).sort();
    assert.deepEqual(types, ['IDENTITY_DOCUMENT', 'PROOF_OF_ADDRESS']);
  });

  section('Running again');
  await test('a second apply creates nothing and changes nothing', async () => {
    const before = await everyRecord();
    const result = await backfillDriverDocuments({ apply: true });
    assert.equal(result.recordsToCreate, 0);
    assert.equal(result.recordsCreated, 0);
    assert.deepEqual(result.failed, []);
    assert.equal(result.slots.alreadyBackfilled - baseline.slots.alreadyBackfilled >= 37, true);
    assert.deepEqual(await everyRecord(), before);
  });

  await test('two runs at once create each record once', async () => {
    const d = await legacyDriver({ documentStatus: 'PENDING' });
    const results = await Promise.all([
      backfillDriverDocuments({ apply: true }),
      backfillDriverDocuments({ apply: true }),
    ]);
    assert.deepEqual(
      results.flatMap((r) => r.failed),
      [],
    );
    assert.equal(results[0].recordsCreated + results[1].recordsCreated, 5);
    assert.equal((await records(d)).length, 5);
  });

  section('Drivers who already have versions');
  await test('URL-flow submissions are recognised as already recorded', async () => {
    const d = await legacyDriver({ documentStatus: 'PENDING' });
    assert.equal((await legacyKycSubmit(d.user.id, validDocuments(d.profileId))).status, 201);
    const before = await records(d);
    const result = await backfillDriverDocuments({ apply: true });
    assert.equal(result.recordsCreated, 0);
    assert.deepEqual(await records(d), before);
  });

  await test('a pending private replacement is not numbered over, and can still be approved', async () => {
    const d = await legacyDriver({
      userStatus: 'ACTIVE',
      kycStatus: 'APPROVED',
      documentStatus: 'APPROVED',
    });
    const { record } = await submit(d, 'DRIVER_SELFIE');
    const result = await backfillDriverDocuments({ apply: true });
    assert.deepEqual(result.failed, []);
    assert.equal(result.recordsCreated, 4);
    assert.deepEqual(
      result.notRecorded.filter((entry) => entry.driverProfileId === d.profileId),
      [{ driverProfileId: d.profileId, type: 'DRIVER_SELFIE' }],
    );
    await ok('PATCH', `/driver-documents/records/${record.id}/review`, adminToken, {
      decision: 'APPROVED',
    });
    assert.equal(await history(d, 'DRIVER_SELFIE'), '1:VERIFIED*');
  });

  await test('a replacement after the backfill becomes version 2 and takes over', async () => {
    // `approved` is backfilled: its licence record is current, VERIFIED and flagged.
    const { record } = await submit(approved, 'DRIVING_LICENCE');
    assert.equal(await history(approved, 'DRIVING_LICENCE'), '1:VERIFIED*,2:SUBMITTED');
    assert.equal(
      (await legacyRow(approved)).drivingLicenseUrl,
      legacyUrlOf(approved.profileId, 'licence'),
    );
    await ok('PATCH', `/driver-documents/records/${record.id}/review`, adminToken, {
      decision: 'APPROVED',
    });
    assert.equal(await history(approved, 'DRIVING_LICENCE'), '1:VERIFIED,2:VERIFIED*');
    const row = await legacyRow(approved);
    assert.ok(row.drivingLicenseUrl?.startsWith('private-document:'));
    assert.equal(row.verificationStatus, 'APPROVED');

    const before = await everyRecord();
    const result = await backfillDriverDocuments({ apply: true });
    assert.equal(result.recordsCreated, 0);
    assert.deepEqual(await everyRecord(), before);
  });

  section('KYC review after the backfill');
  await test('accept-user still approves a pending driver', async () => {
    mustBe(200, await accept(pending));
    assert.equal(await history(pending, 'DRIVER_SELFIE'), '1:VERIFIED*');
    assert.equal(await history(pending, 'DRIVING_LICENCE'), '1:SUBMITTED');
  });

  await test('flagged pending documents do not block approval after unblock, nor become verified', async () => {
    for (const d of [suspendedPending, blockedUnknown]) {
      mustBe(200, await call('PATCH', `/kyc/${d.user.id}/unblock-user`, adminToken));
      mustBe(200, await accept(d));
      const selfie = await one(d, 'DRIVER_SELFIE');
      assert.equal(selfie.status, 'SUBMITTED');
      assert.equal(selfie.isCurrent, false);
      assert.equal(selfie.reviewedById, admin.id);
      assert.ok(selfie.reconciliationReason?.startsWith('Backfilled from a suspended'));
    }
  });

  section('One bad driver');
  await test('is reported without its URLs, and the others are still backfilled', async () => {
    const bad = await legacyDriver({ documentStatus: 'PENDING' });
    const good = await legacyDriver({ documentStatus: 'PENDING' });
    // The database allows this; the policy does not.
    await prisma.driverDocumentRecord.create({
      data: {
        driverProfileId: bad.profileId,
        type: 'TAX_ID',
        version: 1,
        status: 'SUBMITTED',
        isCurrent: true,
        uploadedById: bad.user.id,
      },
    });
    const result = await backfillDriverDocuments({ apply: true });
    assert.deepEqual(
      result.failed.map((f) => f.driverProfileId),
      [bad.profileId],
    );
    assert.ok(!JSON.stringify(result).includes('files.example.test'));
    assert.equal((await records(bad)).length, 1);
    assert.equal((await records(good)).length, 5);
  });

  server.close();
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(process.exitCode ?? finish());
  });
