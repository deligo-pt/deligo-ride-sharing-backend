// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:driver-document-versioning`.
import './helpers/isolated-redis-db';
import './helpers/local-only-env';
import { storage } from './helpers/driver-document-upload-test-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import type { DriverDocumentFileRole, DriverDocumentType, User as UserRow } from '@prisma/client';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { config } from '../src/config';
import { redis } from '../src/utils/redis';
import { EligibilityService } from '../src/modules/driver/eligibility.service';
import {
  cleanup,
  expectStanding,
  mkAdmin,
  mkDriver,
  mkSession,
  readDriver,
  runner,
  sleep,
  validDocuments,
  type DriverFixture,
} from './helpers/kyc-fixtures';
import { legacyKycSubmit } from './helpers/legacy-kyc-submit';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/**
 * Document versions written by the old URL-based KYC flow and by private submission and review,
 * over HTTP with the real authentication and database. Storage is an in-memory fake.
 */

const { section, test: run, finish } = runner();
/** Every request here comes from one address, so each test starts with fresh rate limits. */
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  await run(name, body);
};
let base = '';
let admin: User;
let adminToken = '';

const tokenFor = async (user: User): Promise<string> =>
  jwt.sign(
    {
      sub: user.id,
      role: user.role,
      sessionId: await mkSession(user.id),
      jti: crypto.randomUUID(),
      // Lets a token issued just after a revocation be told apart from the revoked ones.
      iatMs: Date.now(),
    },
    config.jwt.accessSecret,
    { algorithm: 'HS256', expiresIn: 600 },
  );

/* eslint-disable @typescript-eslint/no-explicit-any */
const call = async (method: string, path: string, token: string, body?: unknown) => {
  const isForm = body instanceof FormData;
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body && !isForm ? { 'content-type': 'application/json' } : {}),
    },
    body: isForm ? body : body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as any;
  return { status: res.status, body: json, text: JSON.stringify(json) };
};
const ok = async (method: string, path: string, token: string, body?: unknown) => {
  const res = await call(method, path, token, body);
  assert.ok(res.status < 300, `${method} ${path} -> ${res.status} ${res.text}`);
  return res.body.data;
};
const refused = async (
  status: number,
  method: string,
  path: string,
  token: string,
  body?: unknown,
) => {
  const res = await call(method, path, token, body);
  assert.equal(res.status, status, `${method} ${path} -> ${res.status} ${res.text}`);
  return res;
};

interface Driver extends DriverFixture {
  token: string;
}
const driver = async (options: Parameters<typeof mkDriver>[0] = {}): Promise<Driver> => {
  const fixture = await mkDriver({ documentStatus: null, ...options });
  return { ...fixture, token: await tokenFor(fixture.user) };
};
/** Sign-in again: rejection and suspension revoke every session. */
const signIn = async (d: Driver): Promise<void> => {
  d.token = await tokenFor(d.user);
};

const records = (d: DriverFixture) =>
  prisma.driverDocumentRecord.findMany({
    where: { driverProfileId: d.profileId },
    include: { files: true },
    orderBy: [{ type: 'asc' }, { version: 'asc' }],
  });
const ofType = async (d: DriverFixture, type: DriverDocumentType) =>
  (await records(d)).filter((r) => r.type === type);
/** e.g. "1:VERIFIED*,2:REJECTED" (* = current). */
const history = async (d: DriverFixture, type: DriverDocumentType) =>
  (await ofType(d, type)).map((r) => `${r.version}:${r.status}${r.isCurrent ? '*' : ''}`).join(',');
const legacyRow = (d: DriverFixture) =>
  prisma.driverDocument.findUnique({ where: { driverProfileId: d.profileId } });

// ---- the old URL-based flow ----------------------------------------------------------------------

const submitOld = async (d: Driver, documents = validDocuments(d.profileId)) => {
  const res = await legacyKycSubmit(d.user.id, documents);
  assert.equal(res.status, 201, res.text);
  return res.body.data;
};
const withUrl = (d: Driver, kycType: string, tag: string, extra: Record<string, string> = {}) =>
  validDocuments(d.profileId).map((doc) =>
    doc.documentType === kycType
      ? { ...doc, documentUrl: doc.documentUrl.replace('.jpg', `-${tag}.jpg`), ...extra }
      : doc,
  );
const accept = (d: DriverFixture) => ok('PATCH', `/kyc/${d.user.id}/accept-user`, adminToken);
const reject = (d: DriverFixture) =>
  ok('PATCH', `/kyc/${d.user.id}/reject-user`, adminToken, { rejectionReason: 'Not readable' });
const approvedOldDriver = async (): Promise<Driver> => {
  const d = await driver();
  await submitOld(d);
  await accept(d);
  await signIn(d);
  return d;
};

// ---- private submission --------------------------------------------------------------------------

const upload = async (
  d: Driver,
  type: DriverDocumentType,
  role: DriverDocumentFileRole,
): Promise<string> => {
  const form = new FormData();
  form.append('documentType', type);
  form.append('role', role);
  form.append(
    'file',
    new Blob([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], { type: 'image/jpeg' }),
    'a.jpg',
  );
  return (await ok('POST', '/driver-documents/uploads', d.token, form)).storageKey;
};
const sides = (type: DriverDocumentType): DriverDocumentFileRole[] =>
  type === 'DRIVING_LICENCE' || type === 'IDENTITY_DOCUMENT' ? ['FRONT', 'BACK'] : ['SINGLE'];
const privateBody = async (d: Driver, type: DriverDocumentType, expiresAt?: string) => ({
  documentType: type,
  ...(expiresAt || type === 'DRIVING_LICENCE'
    ? { expiresAt: expiresAt ?? '2031-12-31T00:00:00Z' }
    : {}),
  files: await Promise.all(
    sides(type).map(async (role) => ({ role, storageKey: await upload(d, type, role) })),
  ),
});
const submitPrivate = async (d: Driver, type: DriverDocumentType, expiresAt?: string) =>
  ok('POST', '/driver-documents', d.token, await privateBody(d, type, expiresAt));
const review = (recordId: string, decision: 'APPROVED' | 'REJECTED', token = adminToken) =>
  call('PATCH', `/driver-documents/records/${recordId}/review`, token, {
    decision,
    ...(decision === 'REJECTED' ? { rejectionReason: 'Not readable' } : {}),
  });
const ALL: DriverDocumentType[] = [
  'DRIVING_LICENCE',
  'IDENTITY_DOCUMENT',
  'DRIVER_SELFIE',
  'PROOF_OF_ADDRESS',
  'TAX_ID',
];

async function main(): Promise<void> {
  const server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = await mkAdmin();
  adminToken = await tokenFor(admin);

  section('Old URL-based clients');
  const old = await driver();
  await test('a first submission answers as before and creates five non-current version 1s', async () => {
    const data = await submitOld(old);
    assert.deepEqual(Object.keys(data).sort(), ['document', 'message']);
    assert.equal(data.document.verificationStatus, 'PENDING');
    assert.equal(data.document.drivingLicenseUrl, validDocuments(old.profileId)[0].documentUrl);
    const rows = await records(old);
    assert.equal(rows.length, 5);
    for (const row of rows) {
      assert.deepEqual([row.version, row.isCurrent, row.status], [1, false, 'SUBMITTED']);
      assert.deepEqual(
        row.files.map((f) => [f.role, f.storageKey]),
        [['SINGLE', null]],
      );
      assert.equal(
        row.reconciliationRequired,
        row.type === 'DRIVING_LICENCE' || row.type === 'IDENTITY_DOCUMENT',
      );
    }
    await expectStanding(old.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');
  });
  await test('approval works as before; licence and ID are accepted but not VERIFIED', async () => {
    await accept(old);
    await expectStanding(old.user.id, 'ACTIVE/APPROVED/APPROVED');
    assert.equal(await history(old, 'TAX_ID'), '1:VERIFIED*');
    assert.equal(await history(old, 'DRIVER_SELFIE'), '1:VERIFIED*');
    const [licence] = await ofType(old, 'DRIVING_LICENCE');
    assert.deepEqual([licence.status, licence.isCurrent], ['SUBMITTED', false]);
    assert.equal(licence.reconciliationRequired, true);
    assert.equal(licence.reviewedById, admin.id);
  });
  await test('approving again changes nothing', async () => {
    const before = await records(old);
    await accept(old);
    assert.deepEqual(await records(old), before);
  });
  await test('an approved set cannot be rejected through any review route', async () => {
    const before = [await records(old), await readDriver(old.user.id)];
    const body = { rejectionReason: 'Changed my mind' };
    const { id } = (await legacyRow(old))!;
    await refused(409, 'PATCH', `/kyc/${old.user.id}/reject-user`, adminToken, body);
    await refused(409, 'PATCH', `/kyc/documents/${id}/review`, adminToken, {
      verificationStatus: 'REJECTED',
      ...body,
    });
    await refused(409, 'PATCH', `/kyc/profiles/${old.profileId}/review`, adminToken, {
      kycStatus: 'REJECTED',
      ...body,
    });
    assert.deepEqual([await records(old), await readDriver(old.user.id)], before);
  });
  await test('renewing one document versions only that one; the verified one stays current', async () => {
    await signIn(old);
    await submitOld(old, withUrl(old, 'TAX_ID', 'v2'));
    assert.equal(await history(old, 'TAX_ID'), '1:VERIFIED*,2:SUBMITTED');
    assert.equal((await records(old)).length, 6);
    // The old endpoint keeps its behaviour on the legacy row.
    await expectStanding(old.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');
  });
  await test('rejecting the renewal leaves the verified version and the other documents alone', async () => {
    const others = (await records(old)).filter((r) => !(r.type === 'TAX_ID' && r.version === 2));
    await reject(old);
    assert.equal(await history(old, 'TAX_ID'), '1:VERIFIED*,2:REJECTED');
    assert.deepEqual(
      (await records(old)).filter((r) => !(r.type === 'TAX_ID' && r.version === 2)),
      others,
    );
  });
  await test('an approved renewal becomes current; the earlier version stays VERIFIED', async () => {
    await signIn(old);
    await submitOld(old, withUrl(old, 'TAX_ID', 'v3'));
    await accept(old);
    assert.equal(await history(old, 'TAX_ID'), '1:VERIFIED,2:REJECTED,3:VERIFIED*');
    assert.match((await legacyRow(old))!.taxIdUrl!, /-v3\.jpg$/);
  });
  await test('an unreviewed version is superseded by the next submission', async () => {
    const d = await driver();
    await submitOld(d);
    await submitOld(d, withUrl(d, 'TAX_ID', 'again'));
    assert.equal(await history(d, 'TAX_ID'), '1:SUPERSEDED,2:SUBMITTED');
    assert.equal(await history(d, 'DRIVER_SELFIE'), '1:SUBMITTED');
  });
  await test('an expired licence cannot be approved, and nothing is half-written', async () => {
    const d = await driver();
    await submitOld(
      d,
      withUrl(d, 'DRIVING_LICENSE', 'old', { expiryDate: '2020-01-01T00:00:00Z' }),
    );
    const before = await records(d);
    await refused(409, 'PATCH', `/kyc/${d.user.id}/accept-user`, adminToken);
    assert.deepEqual(await records(d), before);
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');
  });
  await test('a driver submitted before versioning is reviewed exactly as before', async () => {
    const d = await driver({ documentStatus: 'PENDING' });
    await accept(d);
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
    assert.equal((await records(d)).length, 0);
  });

  section('Private submission');
  const fresh = await driver();
  await test('each document is a non-current version 1; the queue opens when all five are in', async () => {
    for (const [index, type] of ALL.entries()) {
      const data = await submitPrivate(fresh, type);
      assert.deepEqual(
        [data.record.version, data.record.isCurrent, data.record.status],
        [1, false, 'SUBMITTED'],
      );
      // The row is created only once every document has a version.
      assert.equal(
        data.legacyProjection.outcome,
        index === ALL.length - 1 ? 'PROJECTED' : 'RECONCILIATION_REQUIRED',
      );
      assert.ok(!JSON.stringify(data).includes('driver-documents/'), 'a key was returned');
      assert.equal(
        (await readDriver(fresh.user.id)).kyc,
        index === ALL.length - 1 ? 'UNDER_REVIEW' : 'PENDING_DOCS',
      );
    }
    assert.equal((await legacyRow(fresh))!.verificationStatus, 'PENDING');
  });
  await test('the required sides are enforced, and a file must be what it was uploaded as', async () => {
    const d = await driver();
    const body = await privateBody(d, 'IDENTITY_DOCUMENT');
    const [front, back] = body.files;
    for (const files of [
      [front],
      [back],
      [{ ...front, role: 'SINGLE' }],
      [front, { ...back, role: 'FRONT' }],
    ]) {
      await refused(422, 'POST', '/driver-documents', d.token, { ...body, files });
    }
    const tax = await privateBody(d, 'TAX_ID');
    await refused(422, 'POST', '/driver-documents', d.token, {
      ...tax,
      files: [{ ...tax.files[0], role: 'FRONT' }],
    });
    // The BACK upload offered as the front, and the other way round.
    await refused(400, 'POST', '/driver-documents', d.token, {
      ...body,
      files: [
        { role: 'FRONT', storageKey: back.storageKey },
        { role: 'BACK', storageKey: front.storageKey },
      ],
    });
    await refused(422, 'POST', '/driver-documents', d.token, {
      ...(await privateBody(d, 'DRIVING_LICENCE')),
      expiresAt: undefined,
    });
    assert.equal((await records(d)).length, 0);
  });
  await test("another driver's file, a missing file and a reused file are refused", async () => {
    const d = await driver();
    const stranger = await driver();
    const theirs = await privateBody(stranger, 'TAX_ID');
    await refused(400, 'POST', '/driver-documents', d.token, theirs);
    await refused(400, 'POST', '/driver-documents', d.token, {
      documentType: 'TAX_ID',
      files: [{ role: 'SINGLE', storageKey: `driver-documents/${d.profileId}/TAX_ID/none.jpg` }],
    });
    const mine = await privateBody(d, 'TAX_ID');
    await ok('POST', '/driver-documents', d.token, mine);
    await refused(409, 'POST', '/driver-documents', d.token, mine);
    assert.equal((await records(d)).length, 1);
  });
  await test('only an admin reviews, and only a driver submits', async () => {
    const [row] = await records(fresh);
    assert.equal((await review(row.id, 'APPROVED', fresh.token)).status, 403);
    await refused(403, 'GET', '/driver-documents/records/pending', fresh.token);
    await refused(403, 'POST', '/driver-documents', adminToken, {});
    assert.equal((await records(fresh))[0].status, 'SUBMITTED');
  });
  await test('the admin queue lists private versions without keys', async () => {
    const data = await ok('GET', '/driver-documents/records/pending?limit=100', adminToken);
    const mine = data.items.filter((item: any) => item.driverProfileId === fresh.profileId);
    assert.equal(mine.length, 5);
    assert.ok(mine[0].files[0].id);
    assert.ok(!JSON.stringify(data).includes('driver-documents/'));
    assert.ok(!data.items.some((item: any) => item.driverProfileId === old.profileId));
  });
  await test('approving every version approves the legacy row but does not activate', async () => {
    for (const row of await records(fresh)) {
      const res = await review(row.id, 'APPROVED');
      assert.equal(res.status, 200, res.text);
      assert.equal(res.body.data.legacyProjection.outcome, 'PROJECTED');
    }
    for (const type of ALL) assert.equal(await history(fresh, type), '1:VERIFIED*', type);
    await expectStanding(fresh.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/APPROVED');
  });
  await test('repeating a decision is a no-op, and a verified version cannot be rejected', async () => {
    const [row] = await records(fresh);
    const again = await review(row.id, 'APPROVED');
    assert.equal(again.body.data.outcome, 'UNCHANGED');
    assert.equal((await review(row.id, 'REJECTED')).status, 409);
    assert.deepEqual((await records(fresh))[0], row);
  });
  await test('rejection keeps the earlier version current, touches nothing else, and repeats safely', async () => {
    const data = await submitPrivate(fresh, 'TAX_ID');
    const first = await review(data.record.id, 'REJECTED');
    assert.equal(first.status, 200, first.text);
    assert.equal((await review(data.record.id, 'REJECTED')).body.data.outcome, 'UNCHANGED');
    assert.equal((await review(data.record.id, 'APPROVED')).status, 409);
    assert.equal(await history(fresh, 'TAX_ID'), '1:VERIFIED*,2:REJECTED');
    assert.equal(await history(fresh, 'DRIVER_SELFIE'), '1:VERIFIED*');
  });
  await test('an expired version and one missing a side cannot be approved', async () => {
    const d = await driver();
    const lapsed = await submitPrivate(d, 'DRIVING_LICENCE', '2020-01-01T00:00:00Z');
    assert.equal((await review(lapsed.record.id, 'APPROVED')).status, 409);
    const identity = await submitPrivate(d, 'IDENTITY_DOCUMENT');
    await prisma.driverDocumentFile.deleteMany({
      where: { documentRecordId: identity.record.id, role: 'BACK' },
    });
    const res = await review(identity.record.id, 'APPROVED');
    assert.equal(res.status, 409);
    assert.match(res.body.message, /required file is missing/);
    assert.equal((await records(d)).filter((r) => r.isCurrent).length, 0);
  });

  section('An approved, working driver');
  await test('a pending or rejected private renewal changes nothing about the driver', async () => {
    const d = await approvedOldDriver();
    const before = [await readDriver(d.user.id), await legacyRow(d)];
    const data = await submitPrivate(d, 'TAX_ID');
    assert.equal(data.record.version, 2);
    assert.equal(await history(d, 'TAX_ID'), '1:VERIFIED*,2:SUBMITTED');
    assert.deepEqual(await readDriver(d.user.id), before[0]);
    assert.deepEqual(
      { ...(await legacyRow(d)), updatedAt: null },
      { ...before[1], updatedAt: null },
    );

    assert.equal((await review(data.record.id, 'REJECTED')).status, 200);
    assert.equal(await history(d, 'TAX_ID'), '1:VERIFIED*,2:REJECTED');
    assert.deepEqual(await readDriver(d.user.id), before[0]);
    assert.deepEqual(
      { ...(await legacyRow(d)), updatedAt: null },
      { ...before[1], updatedAt: null },
    );
  });
  await test('an approved private renewal replaces that slot only, and the driver stays active', async () => {
    const d = await approvedOldDriver();
    const before = (await legacyRow(d))!;
    const standing = await readDriver(d.user.id);
    const { record } = await submitPrivate(d, 'TAX_ID');
    const res = await review(record.id, 'APPROVED');
    assert.equal(res.status, 200, res.text);
    const row = (await legacyRow(d))!;
    assert.equal(row.taxIdUrl, `private-document:${record.files[0].id}`);
    assert.deepEqual(
      [row.verificationStatus, row.drivingLicenseUrl, row.nationalIdUrl, row.driverSelfieUrl],
      ['APPROVED', before.drivingLicenseUrl, before.nationalIdUrl, before.driverSelfieUrl],
    );
    assert.deepEqual(
      { ...(await readDriver(d.user.id)), reviewedAt: standing.reviewedAt },
      standing,
    );
  });
  await test('an expired document stays ineligible while its replacement is pending', async () => {
    const d = await approvedOldDriver();
    await prisma.driverDocument.update({
      where: { driverProfileId: d.profileId },
      data: { drivingLicenseExpiresAt: new Date('2020-01-01T00:00:00Z') },
    });
    await submitPrivate(d, 'DRIVING_LICENCE');
    const result = await EligibilityService.evaluateOne(prisma, d.user.id);
    assert.ok(result.reasons.some((r) => r.code === 'DRIVER_DOCUMENT_EXPIRED'));
  });
  await test('no private key ever reaches the legacy row', async () => {
    const rows = await prisma.driverDocument.findMany();
    assert.ok(!JSON.stringify(rows).includes('driver-documents/'));
  });

  section('Mixing the two flows');
  await test('KYC review refuses over a private document until the old app resubmits', async () => {
    const d = await driver();
    await submitOld(d);
    await submitPrivate(d, 'TAX_ID');
    assert.equal(await history(d, 'TAX_ID'), '1:SUPERSEDED,2:SUBMITTED');
    await refused(409, 'PATCH', `/kyc/${d.user.id}/accept-user`, adminToken);
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');

    await submitOld(d);
    assert.equal(await history(d, 'TAX_ID'), '1:SUPERSEDED,2:SUPERSEDED,3:SUBMITTED');
    await accept(d);
    assert.equal(await history(d, 'TAX_ID'), '1:SUPERSEDED,2:SUPERSEDED,3:VERIFIED*');
  });
  await test('a legacy version is not reviewable through private review', async () => {
    const d = await driver();
    await submitOld(d);
    const [row] = await records(d);
    assert.equal((await review(row.id, 'REJECTED')).status, 409);
    assert.equal((await records(d))[0].status, 'SUBMITTED');
  });

  section('Suspension');
  for (const decision of ['SUSPENDED', 'TEMPORARILY_BLOCKED'] as const) {
    await test(`${decision}: no submission or review, history intact, unblock restores`, async () => {
      const d = await approvedOldDriver();
      const pending = await submitPrivate(d, 'TAX_ID');
      const body = await privateBody(d, 'DRIVER_SELFIE');
      const before = await records(d);
      await ok('PATCH', `/kyc/documents/${(await legacyRow(d))!.id}/review`, adminToken, {
        verificationStatus: decision,
        rejectionReason: 'Under investigation',
      });
      assert.equal((await review(pending.record.id, 'APPROVED')).status, 409);
      assert.equal((await review(pending.record.id, 'REJECTED')).status, 409);
      await signIn(d);
      const res = await call('POST', '/driver-documents', d.token, body);
      assert.ok([401, 403, 409].includes(res.status), res.text);
      assert.deepEqual(await records(d), before);
      assert.equal((await legacyRow(d))!.verificationStatus, decision);

      await ok('PATCH', `/kyc/${d.user.id}/unblock-user`, adminToken);
      await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
    });
  }

  section('Concurrency');
  await test('concurrent submissions get distinct versions and leave one awaiting review', async () => {
    const d = await driver();
    const bodies = [];
    for (let i = 0; i < 6; i += 1) bodies.push(await privateBody(d, 'TAX_ID'));
    const results = await Promise.all(
      bodies.map((body) => call('POST', '/driver-documents', d.token, body)),
    );
    assert.deepEqual(
      results.map((r) => r.status),
      Array(6).fill(201),
    );
    const rows = await ofType(d, 'TAX_ID');
    assert.deepEqual(
      rows.map((r) => r.version),
      [1, 2, 3, 4, 5, 6],
    );
    assert.deepEqual(
      rows.map((r) => r.status),
      [...Array(5).fill('SUPERSEDED'), 'SUBMITTED'],
    );
  });
  await test('concurrent approvals and rejections leave one decision and one current', async () => {
    const d = await driver();
    const { record } = await submitPrivate(d, 'TAX_ID');
    const results = await Promise.all(
      (['APPROVED', 'REJECTED', 'APPROVED', 'REJECTED'] as const).map((x) => review(record.id, x)),
    );
    const [row] = await records(d);
    const winner = row.status === 'VERIFIED' ? 'APPROVED' : 'REJECTED';
    assert.equal(row.isCurrent, winner === 'APPROVED');
    results.forEach((res, index) => {
      const decision = index % 2 === 0 ? 'APPROVED' : 'REJECTED';
      assert.equal(res.status, decision === winner ? 200 : 409, res.text);
    });
    assert.equal(results.filter((r) => r.body.data?.outcome === 'APPLIED').length, 1);
  });
  await test('concurrent old-style submissions never repeat a version', async () => {
    const d = await driver();
    const results = await Promise.all(
      ['a', 'b', 'c'].map((tag) => legacyKycSubmit(d.user.id, withUrl(d, 'TAX_ID', tag))),
    );
    assert.deepEqual(
      results.map((r) => r.status),
      [201, 201, 201],
    );
    const rows = await ofType(d, 'TAX_ID');
    assert.deepEqual(
      rows.map((r) => r.version),
      [1, 2, 3],
    );
    assert.equal(rows.filter((r) => r.status === 'SUBMITTED').length, 1);
  });

  assert.ok(storage.puts.length > 0);
  await sleep(500); // let the fire-and-forget notifications finish before their users go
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
