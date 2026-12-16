// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:driver-registration-e2e`.
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import { network } from './helpers/local-only-env';
import './helpers/driver-document-upload-test-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { EligibilityService } from '../src/modules/driver/eligibility.service';
import { cleanup, mkAdmin, runner } from './helpers/kyc-fixtures';
import {
  ALL_TYPES,
  api,
  call,
  ok,
  submit,
  tokenFor,
  type Driver,
} from './helpers/private-document-flow';

/**
 * One driver, from sign-up to an approved KYC, over HTTP only. The steps share state and run in
 * order, so the first failure explains the ones after it.
 */

const { section, test: run, finish } = runner();
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  await run(name, body);
};

const email = `registration-e2e-${crypto.randomBytes(4).toString('hex')}@deligo.test`;
const password = 'StrongPassword123!';
const base = '/driver-registrations';
const ADDRESS = {
  streetName: 'Rua Augusta',
  buildingNumber: '12A',
  postalCode: '1100-053',
  city: 'Lisboa',
  countryCode: 'PT',
};

const nif = (): string => {
  const body = `2${String(crypto.randomInt(0, 10_000_000)).padStart(7, '0')}`;
  const sum = [...body].reduce((total, digit, i) => total + Number(digit) * (9 - i), 0);
  const check = 11 - (sum % 11);
  return `${body}${check >= 10 ? 0 : check}`;
};

let driver: Driver;
let adminToken = '';
let registrationId = '';
let recordIds: string[] = [];

const anonymous = async (path: string, body: unknown) => {
  const res = await fetch(`${api.base}/api/v1${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
};

/** `account / kycStatus / document set`. */
const standing = async (): Promise<string> => {
  const profile = await prisma.driverProfile.findUniqueOrThrow({
    where: { id: driver.profileId },
    include: { user: true, document: true },
  });
  return `${profile.user!.status}/${profile.kycStatus}/${profile.document?.verificationStatus ?? 'none'}`;
};

const eligibilityCodes = async (): Promise<string[]> => {
  const result = await EligibilityService.evaluateOne(prisma, driver.user.id, {
    policy: { requireApprovedOperator: true },
  });
  return result.reasons.map((r) => r.code).sort();
};

const opensPrivately = async (fileId: string, token: string): Promise<void> => {
  const link = await ok('GET', `/driver-documents/files/${fileId}/download-url`, token);
  assert.ok(link.url.startsWith('http://files.test:9000/private-bucket/'), 'signed private link');
  assert.match(link.url, /X-Amz-Signature=/);
  assert.ok(new Date(link.expiresAt).getTime() > Date.now());
};

async function main(): Promise<void> {
  const server = createApp().listen(0);
  api.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  adminToken = await tokenFor(await mkAdmin());

  section('The driver');
  await test('1. signs up, verifies the code and signs in', async () => {
    const signup = await anonymous('/auth/driver/signup', { email, password });
    assert.equal(signup.status, 200, JSON.stringify(signup.body));
    const { authSessionId } = signup.body.data;

    // The real code is only ever mailed, and mail is off here: put a known one in its place.
    const key = `auth:session:${authSessionId}`;
    const session = JSON.parse((await redis.get(key))!);
    session.otp.codeHash = crypto.createHash('sha256').update('789123').digest('hex');
    await redis.set(key, JSON.stringify(session), 'KEEPTTL');
    const verify = await anonymous('/auth/driver/verify-otp', {
      authSessionId,
      email,
      otp: '789123',
    });
    assert.equal(verify.status, 201, JSON.stringify(verify.body));

    const login = await anonymous('/auth/driver/login', { email, password });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    const user = await prisma.user.findUniqueOrThrow({
      where: { email },
      include: { driverProfile: true },
    });
    driver = {
      user,
      profileId: user.driverProfile!.id,
      documentId: null,
      token: login.body.data.tokens.accessToken,
    };
    assert.equal(await standing(), 'PENDING_VERIFICATION/NOT_SUBMITTED/none');
  });

  await test('2. sees no registration yet and everything missing', async () => {
    const view = await ok('GET', `${base}/me`, driver.token);
    // Reading creates nothing: the DRAFT appears with the first save.
    assert.equal(view.registration, null);
    assert.equal(view.editable, true);
    assert.equal(view.checklist.personalInfoComplete, false);
    assert.equal(view.checklist.addressComplete, false);
    assert.equal(view.checklist.documentsComplete, false);
    assert.ok(view.documents.every((d: any) => d.state === 'MISSING'));
  });

  await test('3. uploads a profile photo and saves personal details and address', async () => {
    const form = new FormData();
    form.append('folder', 'avatars');
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    form.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'me.jpg');
    const photo = await ok('POST', '/upload', driver.token, form);

    const view = await ok('PUT', `${base}/me`, driver.token, {
      firstName: 'Ana',
      lastName: 'Silva',
      profilePicture: photo.url,
      dateOfBirth: '1990-05-20',
      nationality: 'PT',
      nif: nif(),
      imtDriverRegistrationNumber: 'IMT-12345',
      licenseNumber: `LIC-${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
      licenseCategory: 'B',
      licenseIssueDate: '2015-01-01',
      address: ADDRESS,
    });
    registrationId = view.registration.id;
    assert.equal(view.registration.status, 'DRAFT');
    assert.equal(view.registration.method, 'SELF');
    assert.equal(view.checklist.personalInfoComplete, true);
    assert.equal(view.checklist.addressComplete, true);
    assert.equal(view.checklist.documentsComplete, false);
  });

  await test('4. uploads the five documents privately and submits each', async () => {
    for (const type of ALL_TYPES) {
      const { record } = await submit(driver, type);
      assert.equal(record.status, 'SUBMITTED');
      assert.deepEqual(
        record.files.map((f: any) => f.role).sort(),
        type === 'DRIVING_LICENCE' || type === 'IDENTITY_DOCUMENT' ? ['BACK', 'FRONT'] : ['SINGLE'],
      );
    }
    const view = await ok('GET', `${base}/me`, driver.token);
    assert.equal(view.checklist.documentsComplete, true);
    assert.deepEqual(view.checklist.missingItems, []);
  });

  await test('5. submits the registration, which approves nothing', async () => {
    const view = await ok('POST', `${base}/me/submit`, driver.token);
    assert.equal(view.registration.status, 'SUBMITTED');
    assert.equal(view.editable, false);
    assert.equal(await standing(), 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');
  });

  section('The administrator');
  await test('6. finds it, opens a file and approves the five documents', async () => {
    const queue = await ok('GET', `${base}?status=SUBMITTED&limit=100`, adminToken);
    assert.ok(queue.items.some((item: any) => item.id === registrationId));
    const detail = await ok('GET', `${base}/${registrationId}`, adminToken);
    assert.equal(detail.completion.ready, false);

    const found = await ok('GET', `/driver-documents/drivers/${driver.profileId}`, adminToken);
    assert.equal(found.items.length, 5);
    assert.ok(!JSON.stringify(found).includes('storageKey'));
    await opensPrivately(found.items[0].files[0].id, adminToken);

    recordIds = found.items.map((item: any) => item.id);
    for (const recordId of recordIds) {
      const reviewed = await ok(
        'PATCH',
        `/driver-documents/records/${recordId}/review`,
        adminToken,
        {
          decision: 'APPROVED',
        },
      );
      assert.equal(reviewed.record.status, 'VERIFIED');
    }
  });

  await test('7. completes the registration; KYC is still not approved', async () => {
    const view = await ok('PATCH', `${base}/${registrationId}/complete`, adminToken);
    assert.equal(view.registration.status, 'COMPLETED');
    assert.equal(await standing(), 'PENDING_VERIFICATION/UNDER_REVIEW/APPROVED');
    const codes = await eligibilityCodes();
    assert.ok(codes.includes('KYC_NOT_APPROVED') && codes.includes('USER_NOT_ACTIVE'), `${codes}`);
  });

  await test('8. approves KYC; only the operator and vehicle checks remain', async () => {
    await ok('PATCH', `/kyc/profiles/${driver.profileId}/review`, adminToken, {
      kycStatus: 'APPROVED',
    });
    assert.equal(await standing(), 'ACTIVE/APPROVED/APPROVED');
    assert.deepEqual(await eligibilityCodes(), [
      'OPERATOR_ASSOCIATION_MISSING',
      'VEHICLE_ASSIGNMENT_MISSING',
    ]);
    const online = await call('PATCH', '/profile/me', driver.token, { isAvailable: true });
    assert.equal(online.status, 403, online.text);
    assert.equal(online.body.code, 'DRIVER_NOT_ELIGIBLE');
  });

  section('Afterwards');
  await test('the driver reads their documents, history and private-document markers', async () => {
    const { documents } = await ok('GET', '/driver-documents/me', driver.token);
    assert.equal(documents.length, 5);
    assert.ok(documents.every((d: any) => d.currentRecord?.status === 'VERIFIED'));
    const history = await ok('GET', '/driver-documents/me/history', driver.token);
    assert.equal(history.items.length, 5);

    const row = await ok('GET', '/kyc/documents/me', driver.token);
    const marker: string = row.drivingLicenseUrl;
    assert.match(marker, /^private-document:/);
    await opensPrivately(marker.slice('private-document:'.length), driver.token);
  });

  await test('identity is locked, the address is not, and the registration stays', async () => {
    const locked = await call('PUT', `${base}/me`, driver.token, { nif: nif() });
    assert.equal(locked.status, 409, locked.text);
    assert.equal(locked.body.code, 'IDENTITY_LOCKED_AFTER_KYC_APPROVAL');

    const view = await ok('PUT', `${base}/me`, driver.token, {
      address: { ...ADDRESS, city: 'Porto' },
    });
    assert.equal(view.address.city, 'Porto');
    assert.equal(view.registration.status, 'COMPLETED');
    assert.equal(view.identityLocked, true);
    assert.equal(await standing(), 'ACTIVE/APPROVED/APPROVED');
  });

  await test('nothing tried to leave this machine', async () => {
    assert.equal(network.blockedRequests, 0);
    assert.equal(network.blockedFetches, 0);
  });

  server.close();
}

/** The signed-up driver is not one of the shared fixtures, so it is removed here. */
const removeDriver = async (): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { email },
    include: { driverProfile: true },
  });
  if (!user) return;
  const driverProfileId = user.driverProfile?.id ?? '';
  await prisma.driverRegistration.deleteMany({ where: { driverProfileId } });
  await prisma.driverDocumentFile.deleteMany({ where: { documentRecord: { driverProfileId } } });
  await prisma.driverDocumentRecord.deleteMany({ where: { driverProfileId } });
  await prisma.driverEligibilityHistory.deleteMany({ where: { driverProfileId } });
  await prisma.notification.deleteMany({ where: { userId: user.id } });
  await prisma.session.deleteMany({ where: { userId: user.id } });
  await prisma.wallet.deleteMany({ where: { userId: user.id } });
  await prisma.driverProfile.deleteMany({ where: { userId: user.id } });
  await prisma.account.deleteMany({ where: { userId: user.id } });
  // The registration review is in the immutable audit log, which keeps its subject's row.
  if ((await prisma.adminAuditLog.count({ where: { targetUserId: user.id } })) === 0) {
    await prisma.user.delete({ where: { id: user.id } });
  }
};

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await removeDriver().catch((err) => {
      console.error('Cleanup failed:', (err as Error).message);
      process.exitCode = 1;
    });
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(process.exitCode ?? finish());
  });
