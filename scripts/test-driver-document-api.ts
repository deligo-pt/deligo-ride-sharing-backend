// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:driver-document-api`.
import './helpers/isolated-redis-db';
import './helpers/local-only-env';
import './helpers/driver-document-upload-test-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { DriverDocumentFileRole, DriverDocumentType, User as UserRow } from '@prisma/client';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { backfillDriverDocuments } from '../src/modules/driver-document/driver-document.backfill';
import { evaluateValidity } from '../src/modules/driver-document/driver-document.policy';
import { loadHistory } from '../src/modules/driver-document/driver-document.store';
import { cleanup, mkAdmin, runner, validDocuments } from './helpers/kyc-fixtures';
import {
  ALL_TYPES,
  api,
  call,
  legacyDriver,
  legacyUrlOf,
  newDriver,
  ok,
  submit,
  tokenFor,
  type Driver,
} from './helpers/private-document-flow';
import { legacyKycSubmit } from './helpers/legacy-kyc-submit';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/** The per-document read and reconciliation endpoints, over HTTP with the real database. */

const { section, test: run, finish } = runner();
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  await run(name, body);
};
let admin: User;
let adminToken = '';

const FUTURE = '2033-06-30T00:00:00.000Z';
const PAST = '2020-01-31T00:00:00.000Z';
const APPROVED = {
  userStatus: 'ACTIVE',
  kycStatus: 'APPROVED',
  documentStatus: 'APPROVED',
} as const;
const sidesOf = (type: DriverDocumentType): DriverDocumentFileRole[] =>
  type === 'DRIVING_LICENCE' || type === 'IDENTITY_DOCUMENT' ? ['FRONT', 'BACK'] : ['SINGLE'];

const mustBe = (status: number, res: { status: number; text: string }) =>
  assert.equal(res.status, status, res.text);
const review = (recordId: string, decision: 'APPROVED' | 'REJECTED') =>
  ok('PATCH', `/driver-documents/records/${recordId}/review`, adminToken, {
    decision,
    ...(decision === 'REJECTED' ? { rejectionReason: 'Not readable' } : {}),
  });
const reconcile = (recordId: string, body: Record<string, string> = {}, token = adminToken) =>
  call('PATCH', `/driver-documents/records/${recordId}/reconcile`, token, body);
const me = async (d: Driver) => (await ok('GET', '/driver-documents/me', d.token)).documents;
const mine = async (d: Driver, type: DriverDocumentType) =>
  (await me(d)).find((entry: any) => entry.type === type);
const adminView = (d: Driver, query = '') =>
  call('GET', `/driver-documents/drivers/${d.profileId}${query}`, adminToken);

const versions = (d: Driver, type: DriverDocumentType) =>
  prisma.driverDocumentRecord.findMany({
    where: { driverProfileId: d.profileId, type },
    orderBy: { version: 'asc' },
  });
const version = async (d: Driver, type: DriverDocumentType, n = 1) =>
  (await versions(d, type)).find((r) => r.version === n)!;
/** e.g. "1:VERIFIED*,2:SUBMITTED" (* = current). */
const history = async (d: Driver, type: DriverDocumentType) =>
  (await versions(d, type))
    .map((r) => `${r.version}:${r.status}${r.isCurrent ? '*' : ''}`)
    .join(',');
const row = (d: Driver) =>
  prisma.driverDocument.findUniqueOrThrow({ where: { driverProfileId: d.profileId } });
/** The row without the columns a write always moves. */
const rowFields = async (d: Driver) => ({ ...(await row(d)), updatedAt: null });
const backfill = async () => {
  const result = await backfillDriverDocuments({ apply: true });
  assert.deepEqual(result.failed, []);
};

async function main(): Promise<void> {
  const server = createApp().listen(0);
  api.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = await mkAdmin();
  adminToken = await tokenFor(admin);

  // `a`: backfilled legacy documents, a pending private licence and a rejected private selfie.
  const a = await legacyDriver(APPROVED);
  await backfill();
  const pendingLicence = (await submit(a, 'DRIVING_LICENCE')).record;
  const rejectedSelfie = (await submit(a, 'DRIVER_SELFIE')).record;
  await review(rejectedSelfie.id, 'REJECTED');
  await submit(a, 'IDENTITY_DOCUMENT');
  const b = await newDriver();
  const bTax = (await submit(b, 'TAX_ID')).record;

  section('Driver: my documents');
  await test('all five types, with the version in force and the newer one apart', async () => {
    const documents = await me(a);
    assert.deepEqual(documents.map((d: any) => d.type).sort(), [...ALL_TYPES].sort());

    const licence = await mine(a, 'DRIVING_LICENCE');
    assert.equal(licence.currentRecord.status, 'VERIFIED');
    assert.equal(licence.latestRecord.id, pendingLicence.id);
    assert.equal(licence.latestRecord.status, 'SUBMITTED');
    assert.equal(licence.latestRecord.acceptedInReview, false);

    const selfie = await mine(a, 'DRIVER_SELFIE');
    assert.equal(selfie.currentRecord.isCurrent, true);
    assert.equal(selfie.latestRecord.status, 'REJECTED');
    assert.equal(selfie.latestRecord.rejectionReason, 'Not readable');
    assert.ok(selfie.latestRecord.reviewedAt);

    assert.equal((await mine(a, 'TAX_ID')).latestRecord, null);
  });

  await test('a legacy file gives its URL; a private one an id and a download path', async () => {
    const licence = await mine(a, 'DRIVING_LICENCE');
    const [legacy] = licence.currentRecord.files;
    assert.deepEqual(
      [legacy.role, legacy.storage, legacy.legacyUrl, legacy.downloadPath, legacy.mimeType],
      ['SINGLE', 'LEGACY', legacyUrlOf(a.profileId, 'licence'), null, null],
    );
    const files = licence.latestRecord.files;
    assert.deepEqual(
      files.map((f: any) => f.role),
      ['FRONT', 'BACK'],
    );
    for (const file of files) {
      assert.equal(file.storage, 'PRIVATE');
      assert.equal(file.legacyUrl, null);
      assert.equal(file.mimeType, 'image/jpeg');
      assert.ok(file.sizeBytes > 0);
      assert.equal(file.downloadPath, `/api/v1/driver-documents/files/${file.id}/download-url`);
    }
  });

  await test('no storage key, signed link or reviewer detail is in any driver response', async () => {
    for (const path of ['/driver-documents/me', '/driver-documents/me/history']) {
      const res = await call('GET', path, a.token);
      mustBe(200, res);
      for (const leak of [
        'storageKey',
        `driver-documents/${a.profileId}/`,
        'X-Amz-',
        'reviewedById',
        'uploadedById',
        'reconciliation',
        admin.id,
      ]) {
        assert.ok(!res.text.includes(leak), `${path} contains ${leak}`);
      }
    }
  });

  await test('a driver with nothing submitted gets five empty entries', async () => {
    const documents = await me(await newDriver());
    assert.equal(documents.length, 5);
    assert.ok(documents.every((d: any) => !d.currentRecord && !d.latestRecord));
  });

  await test('history is by type then version, filterable and paged', async () => {
    const all = await call('GET', '/driver-documents/me/history', a.token);
    assert.equal(all.body.meta.total, 8);
    const licences = await ok('GET', '/driver-documents/me/history?type=DRIVING_LICENCE', a.token);
    assert.deepEqual(
      licences.items.map((r: any) => [r.type, r.version]),
      [
        ['DRIVING_LICENCE', 1],
        ['DRIVING_LICENCE', 2],
      ],
    );
    const paged = await call('GET', '/driver-documents/me/history?limit=3&page=3', a.token);
    assert.equal(paged.body.data.items.length, 2);
    assert.equal(paged.body.meta.totalPages, 3);
    mustBe(422, await call('GET', '/driver-documents/me/history?type=PASSPORT', a.token));
  });

  section('Isolation and roles');
  await test("one driver cannot reach another's documents", async () => {
    const own = await call(
      'GET',
      `/driver-documents/me/history?driverProfileId=${a.profileId}`,
      b.token,
    );
    assert.deepEqual(
      own.body.data.items.map((r: any) => r.id),
      [bTax.id],
    );
    const summary = await call('GET', '/driver-documents/me', b.token);
    assert.ok(!summary.text.includes(pendingLicence.id));
    mustBe(403, await call('GET', `/driver-documents/drivers/${a.profileId}`, b.token));
    mustBe(403, await reconcile(pendingLicence.id, {}, b.token));
    const path = `/driver-documents/files/${pendingLicence.files[0].id}/download-url`;
    mustBe(404, await call('GET', path, b.token));
  });

  await test('the routes need a signed-in account of the right role', async () => {
    mustBe(401, await call('GET', '/driver-documents/me', 'not-a-token'));
    mustBe(403, await call('GET', '/driver-documents/me', adminToken));
    mustBe(403, await call('GET', '/driver-documents/me/history', adminToken));
  });

  section('Admin: one driver');
  await test('every version of every type, with both sides of licence and ID', async () => {
    const res = await adminView(a);
    mustBe(200, res);
    assert.equal(res.body.data.userId, a.user.id);
    assert.equal(res.body.meta.total, 8);
    assert.ok(!res.text.includes('storageKey'));
    assert.ok(!res.text.includes(`driver-documents/${a.profileId}/`));
    for (const type of ['DRIVING_LICENCE', 'IDENTITY_DOCUMENT']) {
      const latest = res.body.data.items.find((r: any) => r.type === type && r.version === 2);
      assert.deepEqual(
        latest.files.map((f: any) => f.role),
        ['FRONT', 'BACK'],
      );
    }
    const legacy = res.body.data.items.find((r: any) => r.type === 'TAX_ID');
    assert.equal(legacy.files[0].legacyUrl, legacyUrlOf(a.profileId, 'tax'));
    assert.equal(legacy.uploadedById, a.user.id);
  });

  await test('filters by type and by reconciliation flag', async () => {
    const flagged = await adminView(a, '?reconciliationRequired=true');
    assert.deepEqual(
      flagged.body.data.items.map((r: any) => [r.type, r.version]),
      [
        ['DRIVING_LICENCE', 1],
        ['IDENTITY_DOCUMENT', 1],
      ],
    );
    assert.equal((await adminView(a, '?reconciliationRequired=false')).body.meta.total, 6);
    assert.equal((await adminView(a, '?type=DRIVER_SELFIE')).body.meta.total, 2);
    mustBe(422, await adminView(a, '?reconciliationRequired=yes'));
    mustBe(404, await call('GET', `/driver-documents/drivers/${crypto.randomUUID()}`, adminToken));
    mustBe(422, await call('GET', '/driver-documents/drivers/abc', adminToken));
  });

  section('Reconciliation');
  await test('a flagged verified document: cleared, attributed, and then valid', async () => {
    const target = await version(a, 'DRIVING_LICENCE');
    const before = await rowFields(a);
    const res = await reconcile(target.id, { reconciliationNote: 'Both sides are on the scan' });
    mustBe(200, res);
    assert.equal(res.body.data.outcome, 'APPLIED');
    assert.equal(res.body.data.legacyRowUpdated, false);

    const after = await version(a, 'DRIVING_LICENCE');
    assert.equal(after.reconciliationRequired, false);
    assert.equal(after.reviewedById, admin.id);
    assert.ok(after.reviewedAt);
    assert.ok(after.reconciliationReason!.startsWith(target.reconciliationReason!));
    assert.ok(after.reconciliationReason!.includes(`by ${admin.id}`));
    assert.ok(after.reconciliationReason!.includes('Both sides are on the scan'));
    assert.deepEqual(await rowFields(a), before);
    const record = (await loadHistory(prisma, a.profileId)).find((r) => r.id === target.id)!;
    assert.deepEqual(evaluateValidity(record, new Date()), { valid: true });
  });

  await test('repeating it changes nothing; an unflagged record cannot be edited', async () => {
    const target = await version(a, 'DRIVING_LICENCE');
    const again = await reconcile(target.id);
    assert.equal(again.body.data.outcome, 'UNCHANGED');
    mustBe(409, await reconcile(target.id, { documentNumber: 'X-1' }));
    assert.deepEqual(await version(a, 'DRIVING_LICENCE'), target);
  });

  await test('a corrected date reaches that one column of the legacy row', async () => {
    const target = await version(a, 'IDENTITY_DOCUMENT');
    const before = await rowFields(a);
    const res = await reconcile(target.id, {
      expiresAt: FUTURE,
      issuedAt: PAST,
      documentNumber: 'ID-42',
    });
    mustBe(200, res);
    assert.equal(res.body.data.legacyRowUpdated, true);
    assert.equal(res.body.data.record.documentNumber, 'ID-42');
    assert.equal(res.body.data.record.expiresAt, FUTURE);
    assert.deepEqual(await rowFields(a), { ...before, nationalIdExpiresAt: new Date(FUTURE) });
    assert.ok((await version(a, 'IDENTITY_DOCUMENT')).reconciliationReason!.includes(' -> '));
  });

  await test('an expired or undated licence in force needs a usable date first', async () => {
    for (const stored of [new Date(PAST), null]) {
      const d = await legacyDriver(APPROVED, { drivingLicenseExpiresAt: stored });
      await backfill();
      const target = await version(d, 'DRIVING_LICENCE');
      mustBe(409, await reconcile(target.id));
      mustBe(409, await reconcile(target.id, { expiresAt: PAST }));
      assert.deepEqual(await version(d, 'DRIVING_LICENCE'), target);
      mustBe(200, await reconcile(target.id, { expiresAt: FUTURE }));
      assert.deepEqual((await row(d)).drivingLicenseExpiresAt, new Date(FUTURE));
      assert.equal((await row(d)).verificationStatus, 'APPROVED');
    }
  });

  await test('a document nobody has reviewed is refused', async () => {
    const d = await legacyDriver({ documentStatus: 'PENDING' });
    await backfill();
    const target = await version(d, 'DRIVING_LICENCE');
    mustBe(409, await reconcile(target.id));
    assert.deepEqual(await version(d, 'DRIVING_LICENCE'), target);
  });

  await test('a licence accepted in KYC review becomes the verified current version', async () => {
    const d = await legacyDriver(APPROVED);
    await backfill();
    assert.equal((await legacyKycSubmit(d.user.id, validDocuments(d.profileId))).status, 201);
    mustBe(200, await call('PATCH', `/kyc/${d.user.id}/accept-user`, adminToken));
    d.token = await tokenFor(d.user);
    assert.equal(await history(d, 'DRIVING_LICENCE'), '1:VERIFIED,2:SUBMITTED');
    assert.equal((await mine(d, 'DRIVING_LICENCE')).latestRecord.acceptedInReview, true);

    const before = await rowFields(d);
    mustBe(200, await reconcile((await version(d, 'DRIVING_LICENCE', 2)).id));
    assert.equal(await history(d, 'DRIVING_LICENCE'), '1:VERIFIED,2:VERIFIED*');
    assert.deepEqual(await rowFields(d), before);

    const renewal = (await submit(d, 'DRIVING_LICENCE')).record;
    await review(renewal.id, 'APPROVED');
    assert.equal(await history(d, 'DRIVING_LICENCE'), '1:VERIFIED,2:VERIFIED,3:VERIFIED*');
    assert.equal(
      await prisma.adminAuditLog.count({
        where: { resourceId: renewal.id, eventType: 'kyc.driver_document.reviewed' },
      }),
      1,
    );
  });

  await test('a superseded or rejected document keeps its status', async () => {
    const d = await legacyDriver({ documentStatus: 'PENDING' });
    await backfill();
    assert.equal((await legacyKycSubmit(d.user.id, validDocuments(d.profileId))).status, 201);
    const superseded = await version(d, 'DRIVING_LICENCE');
    assert.equal(superseded.status, 'SUPERSEDED');
    mustBe(200, await reconcile(superseded.id));
    const after = await version(d, 'DRIVING_LICENCE');
    assert.equal(after.reconciliationRequired, false);
    assert.equal(after.reviewedAt, null);
    assert.equal(after.reviewedById, null);

    const r = await legacyDriver({ kycStatus: 'REJECTED', documentStatus: 'REJECTED' });
    await backfill();
    mustBe(200, await reconcile((await version(r, 'IDENTITY_DOCUMENT')).id));
    assert.equal(await history(r, 'IDENTITY_DOCUMENT'), '1:REJECTED');
    assert.equal((await row(r)).verificationStatus, 'REJECTED');
  });

  await test('suspended: refused until unblocked, and a selfie takes no expiry', async () => {
    const d = await legacyDriver({
      userStatus: 'SUSPENDED',
      previousStatus: 'ACTIVE',
      kycStatus: 'SUSPENDED',
      previousKycStatus: 'APPROVED',
      documentStatus: 'SUSPENDED',
      previousDocumentStatus: 'APPROVED',
    });
    await backfill();
    const selfie = await version(d, 'DRIVER_SELFIE');
    mustBe(409, await reconcile(selfie.id));
    mustBe(200, await call('PATCH', `/kyc/${d.user.id}/unblock-user`, adminToken));
    mustBe(400, await reconcile(selfie.id, { expiresAt: FUTURE }));
    mustBe(200, await reconcile(selfie.id));
  });

  await test('bad input is refused', async () => {
    const target = await version(a, 'DRIVING_LICENCE');
    mustBe(422, await reconcile(target.id, { issuedAt: FUTURE }));
    mustBe(422, await reconcile(target.id, { status: 'VERIFIED' }));
    mustBe(422, await reconcile(target.id, { reconciliationNote: 'ok' }));
    mustBe(422, await reconcile('abc'));
    mustBe(404, await reconcile(crypto.randomUUID()));
    const d = await legacyDriver(APPROVED);
    await backfill();
    const id = (await version(d, 'DRIVING_LICENCE')).id;
    mustBe(
      400,
      await reconcile(id, {
        issuedAt: '2020-01-01T00:00:00Z',
        expiresAt: PAST.replace('2020', '2019'),
      }),
    );
  });

  section('Single-document submission');
  for (const type of ALL_TYPES) {
    await test(`${type}: first submission and renewal`, async () => {
      const d = await newDriver();
      for (const n of [1, 2]) {
        const { record } = await submit(d, type);
        assert.equal(record.version, n);
        assert.deepEqual(record.files.map((f: any) => f.role).sort(), [...sidesOf(type)].sort());
        await review(record.id, 'APPROVED');
      }
      assert.equal(await history(d, type), '1:VERIFIED,2:VERIFIED*');
      const entry = await mine(d, type);
      assert.equal(entry.currentRecord.version, 2);
      assert.equal(entry.latestRecord, null);
    });
  }

  await test('missing, extra or mismatched file roles are named in the error', async () => {
    const d = await newDriver();
    const sets: DriverDocumentFileRole[][] = [
      ['FRONT'],
      ['BACK'],
      ['SINGLE'],
      ['FRONT', 'BACK'],
      ['FRONT', 'FRONT'],
    ];
    for (const type of ALL_TYPES) {
      for (const roles of sets) {
        if (roles.join() === sidesOf(type).join()) continue;
        const limits = await redis.keys('rl:*');
        if (limits.length > 0) await redis.del(...limits);
        const res = await call('POST', '/driver-documents', d.token, {
          documentType: type,
          expiresAt: FUTURE,
          files: roles.map((role, i) => ({ role, storageKey: `made-up-${i}` })),
        });
        mustBe(422, res);
        assert.ok(
          res.text.includes(`${type} needs exactly these files: ${sidesOf(type).join(' and ')}`),
          res.text,
        );
      }
    }
    assert.equal(
      await prisma.driverDocumentRecord.count({ where: { driverProfileId: d.profileId } }),
      0,
    );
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
