// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:driver-document-activation`.
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/local-only-env';
import { storage } from './helpers/driver-document-upload-test-env';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { DriverDocumentType, User as UserRow } from '@prisma/client';
import {
  addQualifications,
  addVehicleDocuments,
  verifiedCompliance,
} from './helpers/compliance-fixtures';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { EligibilityService } from '../src/modules/driver/eligibility.service';
import {
  cleanup,
  expectStanding,
  mkAdmin,
  mkUser,
  runner,
  sleep,
  validDocuments,
} from './helpers/kyc-fixtures';
import {
  ALL_TYPES,
  api,
  call,
  newDriver,
  ok,
  privateBody,
  submit,
  tokenFor,
  type Driver,
} from './helpers/private-document-flow';
import { legacyKycSubmit } from './helpers/legacy-kyc-submit';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/**
 * Private documents through to an eligible driver: the projection onto the legacy row, the KYC
 * decisions over it, and renewals. Over HTTP with the real database; storage is an in-memory fake.
 */

const { section, test: run, finish } = runner();
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  await run(name, body);
};
let admin: User;
let adminToken = '';
const vehicleIds: string[] = [];
const operatorIds: string[] = [];

const records = (d: Driver, type?: DriverDocumentType) =>
  prisma.driverDocumentRecord.findMany({
    where: { driverProfileId: d.profileId, type },
    include: { files: true },
    orderBy: [{ type: 'asc' }, { version: 'asc' }],
  });
/** e.g. "1:VERIFIED*,2:REJECTED" (* = current). */
const history = async (d: Driver, type: DriverDocumentType) =>
  (await records(d, type))
    .map((r) => `${r.version}:${r.status}${r.isCurrent ? '*' : ''}`)
    .join(',');
const row = async (d: Driver) =>
  (await prisma.driverDocument.findUnique({ where: { driverProfileId: d.profileId } }))!;

const review = (recordId: string, decision: 'APPROVED' | 'REJECTED') =>
  ok('PATCH', `/driver-documents/records/${recordId}/review`, adminToken, {
    decision,
    ...(decision === 'REJECTED' ? { rejectionReason: 'Not readable' } : {}),
  });
const verifyPending = async (d: Driver) => {
  for (const r of await records(d)) {
    if (r.status === 'SUBMITTED') await review(r.id, 'APPROVED');
  }
};
const accept = (d: Driver) => call('PATCH', `/kyc/${d.user.id}/accept-user`, adminToken);
const reject = (d: Driver) =>
  call('PATCH', `/kyc/${d.user.id}/reject-user`, adminToken, { rejectionReason: 'Not readable' });
const mustBe = (status: number, res: { status: number; text: string }) =>
  assert.equal(res.status, status, res.text);
const signIn = async (d: Driver) => {
  d.token = await tokenFor(d.user);
};

const submitAll = async (d: Driver) => {
  for (const type of ALL_TYPES) await submit(d, type);
};
const activeDriver = async (): Promise<Driver> => {
  const d = await newDriver();
  await submitAll(d);
  await verifyPending(d);
  mustBe(200, await accept(d));
  await signIn(d);
  return d;
};

/** Everything eligibility needs besides documents and KYC: an operator and an assigned vehicle. */
const giveOperatorAndVehicle = async (d: Driver): Promise<void> => {
  const owner = await mkUser('TVDE_OPERATOR', 'ACTIVE');
  const tag = d.profileId.slice(0, 8);
  // The canonical eligibility engine also requires a licence number, a licence expiry and an
  // IMT/CMTVDE registration number; the private-document flow supplies the documents themselves.
  await prisma.driverProfile.update({
    where: { id: d.profileId },
    data: {
      licenseNumber: `DL-${tag}`.toUpperCase(),
      licenseExpiresAt: new Date('2031-12-31T00:00:00Z'),
      imtDriverRegistrationNumber: `IMT-DRV-${tag}`.toUpperCase(),
      ...verifiedCompliance(),
    },
  });
  await addQualifications(prisma, d.profileId, d.user.id);
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId: owner.id,
      tradingName: `Op ${tag}`,
      status: 'APPROVED',
      // Part 6 eligibility requires a licensed approved Operator; without these the driver is
      // blocked with OPERATOR_LICENCE_MISSING before the document checks are reached.
      imtLicenceNumber: `IMT-${tag}`.toUpperCase(),
      licenceIssuedAt: new Date('2025-01-01T00:00:00Z'),
      licenceExpiresAt: new Date('2031-12-31T00:00:00Z'),
    },
  });
  operatorIds.push(operator.id);
  await prisma.driverOperatorAssociation.create({
    data: {
      driverProfileId: d.profileId,
      tvdeOperatorId: operator.id,
      status: 'ACTIVE',
      initiatedBy: 'DRIVER',
      driverConsentAt: new Date(),
      operatorApprovedAt: new Date(),
      activatedAt: new Date(),
    },
  });
  const vehicle = await prisma.vehicle.create({
    data: {
      tvdeOperatorId: operator.id,
      vehicleClass: 'ECONOMY',
      vehicleType: 'Hatchback',
      brand: 'VW',
      model: 'Polo',
      year: 2021,
      color: 'Red',
      licensePlate: `AC-${tag}`.toUpperCase(),
      approvalStatus: 'APPROVED',
    },
  });
  vehicleIds.push(vehicle.id);
  await addVehicleDocuments(prisma, vehicle.id, owner.id);
  await prisma.driverVehicleAssignment.create({
    data: {
      driverProfileId: d.profileId,
      vehicleId: vehicle.id,
      status: 'ACTIVE',
    },
  });
};
const eligibility = (d: Driver) => EligibilityService.evaluateOne(prisma, d.user.id);
const codes = async (d: Driver) => (await eligibility(d)).reasons.map((r) => r.code);

async function main(): Promise<void> {
  const server = createApp().listen(0);
  api.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = await mkAdmin();
  adminToken = await tokenFor(admin);

  section('A private-only driver');
  await test('all five submitted: a PENDING row of references, not approvable yet', async () => {
    const d = await newDriver();
    await submitAll(d);
    const stored = await row(d);
    assert.equal(stored.verificationStatus, 'PENDING');
    assert.match(stored.taxIdUrl!, /^private-document:[0-9a-f-]{36}$/);
    assert.ok(!JSON.stringify(stored).includes('driver-documents/'), 'a key reached the row');
    const res = await accept(d);
    mustBe(409, res);
    assert.match(res.body.message, /not verified/);
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');
  });

  await test('all verified, then accepted: APPROVED and eligible', async () => {
    const d = await newDriver();
    await giveOperatorAndVehicle(d);
    await submitAll(d);
    await verifyPending(d);
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/APPROVED');
    assert.equal((await eligibility(d)).eligible, false);

    mustBe(200, await accept(d));
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
    const result = await eligibility(d);
    assert.equal(result.eligible, true, JSON.stringify(result.reasons));

    const stored = await row(d);
    assert.equal(stored.drivingLicenseExpiresAt?.toISOString(), '2031-12-31T00:00:00.000Z');
    const fileId = stored.nationalIdUrl!.split(':')[1];
    await signIn(d);
    for (const token of [d.token, adminToken]) {
      await ok('GET', `/driver-documents/files/${fileId}/download-url`, token);
    }
  });

  for (const [route, body] of [
    ['profile review', (d: Driver) => [`/kyc/profiles/${d.profileId}/review`, 'kycStatus']],
    [
      'document set review',
      async (d: Driver) => [`/kyc/documents/${(await row(d)).id}/review`, 'verificationStatus'],
    ],
  ] as const) {
    await test(`the ${route} route approves a verified private set`, async () => {
      const d = await newDriver();
      await submitAll(d);
      await verifyPending(d);
      const [path, field] = await body(d);
      await ok('PATCH', path, adminToken, { [field]: 'APPROVED' });
      await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
    });
  }

  section('Rejection');
  await test('rejecting a pending private set rejects those versions; resubmitting recovers', async () => {
    const d = await newDriver();
    await submitAll(d);
    mustBe(200, await reject(d));
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/REJECTED/REJECTED');
    assert.ok((await records(d)).every((r) => r.status === 'REJECTED'));
    mustBe(409, await accept(d));

    await signIn(d);
    await submitAll(d);
    await verifyPending(d);
    mustBe(200, await accept(d));
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
  });

  await test('a verified set can still be refused, until a corrected document is verified', async () => {
    const d = await newDriver();
    await submitAll(d);
    await verifyPending(d);
    mustBe(200, await reject(d));
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/REJECTED/REJECTED');
    assert.ok((await records(d)).every((r) => r.status === 'VERIFIED' && r.isCurrent));
    mustBe(409, await accept(d));

    await signIn(d);
    const { record } = await submit(d, 'TAX_ID');
    assert.equal((await row(d)).verificationStatus, 'REJECTED');
    mustBe(409, await accept(d));
    await review(record.id, 'APPROVED');
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/APPROVED');
    mustBe(200, await accept(d));
  });

  await test('one refused document sends the driver back, and its replacement brings them on', async () => {
    const d = await newDriver();
    await submitAll(d);
    const [tax] = await records(d, 'TAX_ID');
    await review(tax.id, 'REJECTED');
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/REJECTED/REJECTED');
    await submit(d, 'TAX_ID');
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');
    await verifyPending(d);
    mustBe(200, await accept(d));
  });

  section('Replacing a verified document');
  await test('the verified one stays current and projected until the replacement is verified', async () => {
    const d = await activeDriver();
    await giveOperatorAndVehicle(d);
    const before = await row(d);
    const unchanged = async () => {
      const now = await row(d);
      assert.deepEqual({ ...now, updatedAt: null }, { ...before, updatedAt: null });
      await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
      assert.equal((await eligibility(d)).eligible, true);
    };

    const first = await submit(d, 'DRIVING_LICENCE', { expiresAt: '2034-01-01T00:00:00Z' });
    assert.equal(await history(d, 'DRIVING_LICENCE'), '1:VERIFIED*,2:SUBMITTED');
    await unchanged();
    await review(first.record.id, 'REJECTED');
    assert.equal(await history(d, 'DRIVING_LICENCE'), '1:VERIFIED*,2:REJECTED');
    await unchanged();

    const second = await submit(d, 'DRIVING_LICENCE', { expiresAt: '2035-01-01T00:00:00Z' });
    await unchanged();
    await review(second.record.id, 'APPROVED');
    assert.equal(await history(d, 'DRIVING_LICENCE'), '1:VERIFIED,2:REJECTED,3:VERIFIED*');
    const after = await row(d);
    assert.notEqual(after.drivingLicenseUrl, before.drivingLicenseUrl);
    assert.equal(after.drivingLicenseExpiresAt?.toISOString(), '2035-01-01T00:00:00.000Z');
    assert.equal(after.nationalIdUrl, before.nationalIdUrl);
    assert.equal((await eligibility(d)).eligible, true);
  });

  await test('a rejected replacement does not send an onboarding driver back', async () => {
    const d = await newDriver();
    await submitAll(d);
    const [first] = await records(d, 'TAX_ID');
    await review(first.id, 'APPROVED');
    const { record } = await submit(d, 'TAX_ID');
    await review(record.id, 'REJECTED');
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');
    assert.equal((await row(d)).taxIdUrl, `private-document:${first.files[0].id}`);
  });

  await test('an expired licence is eligible again only once the renewal is verified', async () => {
    const d = await activeDriver();
    await giveOperatorAndVehicle(d);
    const past = new Date('2020-01-01T00:00:00Z');
    await prisma.driverDocument.update({
      where: { driverProfileId: d.profileId },
      data: { drivingLicenseExpiresAt: past },
    });
    await prisma.driverDocumentRecord.updateMany({
      where: { driverProfileId: d.profileId, type: 'DRIVING_LICENCE' },
      data: { expiresAt: past },
    });
    const { record } = await submit(d, 'DRIVING_LICENCE');
    assert.ok((await codes(d)).includes('DRIVER_DOCUMENT_EXPIRED'));
    await review(record.id, 'APPROVED');
    assert.equal((await eligibility(d)).eligible, true);
  });

  section('Mixed with the URL-based flow');
  await test('a URL-based applicant who replaces one document privately can still be approved', async () => {
    const d = await newDriver();
    mustBe(201, await legacyKycSubmit(d.user.id, validDocuments(d.profileId)));
    const { record } = await submit(d, 'TAX_ID');
    assert.match((await row(d)).taxIdUrl!, /^private-document:/);
    mustBe(409, await accept(d));
    await review(record.id, 'APPROVED');
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');
    mustBe(200, await accept(d));
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
    assert.match((await row(d)).taxIdUrl!, /^private-document:/);
  });

  await test('a reference is not accepted as a URL, and its expiry does not outlive it', async () => {
    const d = await newDriver();
    await submitAll(d);
    const identity = await submit(d, 'IDENTITY_DOCUMENT', { expiresAt: '2033-01-01T00:00:00Z' });
    await review(identity.record.id, 'APPROVED');
    const stored = await row(d);
    assert.ok(stored.nationalIdExpiresAt);

    const documents = validDocuments(d.profileId);
    mustBe(
      422,
      await legacyKycSubmit(
        d.user.id,
        documents.map((doc) =>
          doc.documentType === 'TAX_ID' ? { ...doc, documentUrl: stored.taxIdUrl! } : doc,
        ),
      ),
    );
    mustBe(201, await legacyKycSubmit(d.user.id, documents));
    assert.equal((await row(d)).nationalIdExpiresAt, null);
    // Back on URLs entirely, the set is approvable through KYC review as it always was.
    mustBe(200, await accept(d));
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
    assert.doesNotMatch(JSON.stringify(await row(d)), /private-document:/);
  });

  section('Document number and issue date');
  await test('both are optional, stored and returned; impossible values are refused', async () => {
    const d = await newDriver();
    const data = await submit(d, 'DRIVING_LICENCE', {
      documentNumber: '  PT-12345  ',
      issuedAt: '2020-05-01T00:00:00Z',
    });
    assert.equal(data.record.documentNumber, 'PT-12345');
    assert.equal(data.record.issuedAt, '2020-05-01T00:00:00.000Z');
    const [stored] = await records(d);
    assert.equal(stored.documentNumber, 'PT-12345');

    const without = await submit(d, 'TAX_ID');
    assert.deepEqual([without.record.documentNumber, without.record.issuedAt], [null, null]);

    const body = await privateBody(d, 'DRIVING_LICENCE');
    for (const extra of [
      { documentNumber: '   ' },
      { documentNumber: 'x'.repeat(65) },
      { issuedAt: '2090-01-01T00:00:00Z' },
      { issuedAt: '2022-01-01T00:00:00Z', expiresAt: '2021-01-01T00:00:00Z' },
      { issuedAt: 'yesterday' },
    ]) {
      mustBe(422, await call('POST', '/driver-documents', d.token, { ...body, ...extra }));
    }
  });

  await test('an upload past the submission window must be uploaded again', async () => {
    const d = await newDriver();
    const body = await privateBody(d, 'TAX_ID');
    const object = storage.puts.find((put) => put.Key === body.files[0].storageKey)!;
    object.LastModified = new Date(Date.now() - 23 * 3600_000);
    const res = await call('POST', '/driver-documents', d.token, body);
    mustBe(400, res);
    assert.equal(res.body.code, 'UPLOAD_EXPIRED');
    object.LastModified = new Date(Date.now() - 22 * 3600_000);
    await ok('POST', '/driver-documents', d.token, body);
  });

  await sleep(500); // let the fire-and-forget notifications finish before their users go
  server.close();
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    const mine = { tvdeOperatorId: { in: operatorIds } };
    await prisma.driverVehicleAssignment.deleteMany({
      where: { vehicleId: { in: vehicleIds } },
    });
    await prisma.driverOperatorAssociation.deleteMany({ where: mine });
    await prisma.vehicleDocument.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
    await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(process.exitCode ?? finish());
  });
