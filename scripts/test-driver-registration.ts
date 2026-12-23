// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:driver-registration`.
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/local-only-env';
import './helpers/driver-document-upload-test-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { User as UserRow } from '@prisma/client';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { config } from '../src/config';
import { EligibilityService } from '../src/modules/driver/eligibility.service';
import { backfillDriverDocuments } from '../src/modules/driver-document/driver-document.backfill';
import {
  dateOfBirthProblem,
  isValidNif,
} from '../src/modules/driver-registration/driver-registration.policy';
import { cleanup, mkAdmin, runner } from './helpers/kyc-fixtures';
import {
  ALL_TYPES,
  api,
  call,
  legacyDriver,
  newDriver,
  ok,
  submit,
  tokenFor,
  type Driver,
} from './helpers/private-document-flow';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/** SELF Driver registration, over HTTP with the real database. */

const { section, test: run, finish } = runner();
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  await run(name, body);
};
let admin: User;
let adminToken = '';
const drivers: string[] = [];

const APPROVED = {
  userStatus: 'ACTIVE',
  kycStatus: 'APPROVED',
  documentStatus: 'APPROVED',
} as const;

/** A random NIF with a correct check digit. */
const nif = (): string => {
  const body = `2${String(crypto.randomInt(0, 10_000_000)).padStart(7, '0')}`;
  const sum = [...body].reduce((total, digit, i) => total + Number(digit) * (9 - i), 0);
  const check = 11 - (sum % 11);
  return `${body}${check >= 10 ? 0 : check}`;
};
const photo = (name = 'me') =>
  `${config.rustfs.endpoint}/${config.rustfs.bucket}/avatars/${name}.jpg`;
const ADDRESS = {
  streetName: 'Rua Augusta',
  buildingNumber: '12A',
  postalCode: '1100-053',
  city: 'Lisboa',
  district: 'Lisboa',
  countryCode: 'pt',
};
const profileBody = () => ({
  firstName: 'Ana',
  lastName: 'Silva',
  profilePicture: photo(),
  dateOfBirth: '1990-05-20',
  nationality: 'pt',
  nif: nif(),
  imtDriverRegistrationNumber: 'IMT-12345',
  licenseNumber: `LIC-${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
  licenseCategory: 'B',
  licenseIssueDate: '2015-01-01',
  address: ADDRESS,
});

const mustBe = (status: number, res: { status: number; text: string }) =>
  assert.equal(res.status, status, res.text);
const track = async (d: Promise<Driver>): Promise<Driver> => {
  const driver = await d;
  drivers.push(driver.profileId);
  return driver;
};

const base = '/driver-registrations';
const mine = (d: Driver) => ok('GET', `${base}/me`, d.token);
const save = (d: Driver, body: unknown = profileBody()) => call('PUT', `${base}/me`, d.token, body);
const send = (d: Driver) => call('POST', `${base}/me/submit`, d.token);
const cancel = (d: Driver) => call('POST', `${base}/me/cancel`, d.token);
const complete = (id: string, token = adminToken) => call('PATCH', `${base}/${id}/complete`, token);
const stored = (d: Driver) =>
  prisma.driverRegistration.findUnique({ where: { driverProfileId: d.profileId } });
const paths = (res: { body: any }): string[] =>
  res.body.errorSources.map((s: any) => s.path).sort();
const state = async (d: Driver) => {
  const profile = await prisma.driverProfile.findUniqueOrThrow({
    where: { id: d.profileId },
    include: { user: true, document: true },
  });
  return `${profile.user!.status}/${profile.kycStatus}/${profile.document?.verificationStatus ?? 'none'}`;
};
const states = async (d: Driver) =>
  Object.fromEntries((await mine(d)).documents.map((x: any) => [x.type, x.state]));
const submitAll = async (d: Driver) => {
  for (const type of ALL_TYPES) await submit(d, type);
};
const review = (recordId: string, decision: 'APPROVED' | 'REJECTED') =>
  ok('PATCH', `/driver-documents/records/${recordId}/review`, adminToken, {
    decision,
    ...(decision === 'REJECTED' ? { rejectionReason: 'Not readable' } : {}),
  });
const records = (d: Driver) =>
  prisma.driverDocumentRecord.findMany({ where: { driverProfileId: d.profileId } });
const approveAll = async (d: Driver) => {
  for (const record of await records(d)) await review(record.id, 'APPROVED');
};

async function main(): Promise<void> {
  const server = createApp().listen(0);
  api.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = await mkAdmin();
  adminToken = await tokenFor(admin);

  section('Rules');
  await test('NIF check digit', async () => {
    assert.ok(isValidNif('123456789'));
    assert.ok(isValidNif(nif()));
    for (const bad of ['123456780', '000000000', '12345678', '1234567890', 'PT123456789']) {
      assert.ok(!isValidNif(bad), bad);
    }
  });

  await test('date of birth: 18 on the day, real and past dates only', async () => {
    const now = new Date('2026-06-15T12:00:00Z');
    assert.equal(dateOfBirthProblem('2008-06-15', now), null);
    assert.equal(dateOfBirthProblem('2008-06-16', now), 'UNDERAGE');
    for (const bad of ['2026-06-16', '2001-02-30', '1899-12-31', '20-05-1990']) {
      assert.equal(dateOfBirthProblem(bad, now), 'INVALID', bad);
    }
  });

  section('Draft');
  const d = await track(newDriver());

  await test('before starting: no registration, everything missing', async () => {
    const view = await mine(d);
    assert.equal(view.registration, null);
    assert.equal(view.address, null);
    assert.equal(view.editable, true);
    assert.deepEqual(
      [
        view.checklist.personalInfoComplete,
        view.checklist.addressComplete,
        view.checklist.documentsComplete,
      ],
      [false, false, false],
    );
    const res = await send(d);
    mustBe(404, res);
    assert.equal(res.body.code, 'REGISTRATION_NOT_FOUND');
    mustBe(404, await cancel(d));
  });

  await test('invalid values are refused and nothing is written', async () => {
    const bad: [string, Record<string, unknown>][] = [
      ['non-PT country', { address: { ...ADDRESS, countryCode: 'ES' } }],
      ['postal code', { address: { ...ADDRESS, postalCode: '1100053' } }],
      ['missing city', { address: { ...ADDRESS, city: undefined } }],
      ['underage', { dateOfBirth: `${new Date().getUTCFullYear() - 10}-01-01` }],
      ['NIF check digit', { nif: '123456780' }],
      ['nationality', { nationality: 'XX' }],
      ['IMT too long', { imtDriverRegistrationNumber: 'x'.repeat(51) }],
      ['IMT blank', { imtDriverRegistrationNumber: '   ' }],
      ['foreign picture', { profilePicture: 'https://evil.example.com/a.jpg' }],
      ['unknown field', { kycStatus: 'APPROVED' }],
    ];
    for (const [label, change] of bad) {
      const res = await save(d, { ...profileBody(), ...change });
      assert.equal(res.status, 422, `${label}: ${res.text}`);
    }
    assert.equal(await stored(d), null);
    assert.equal((await mine(d)).personalInfo.nif, null);
  });

  const body = profileBody();
  await test('a draft is saved in parts and then in full', async () => {
    mustBe(200, await save(d, { firstName: 'Ana' }));
    const first = (await stored(d))!;
    assert.deepEqual(
      [first.method, first.status, first.initiatedByUserId, first.invitationId],
      ['SELF', 'DRAFT', d.user.id, null],
    );

    const res = await save(d, body);
    mustBe(200, res);
    const view = res.body.data;
    assert.equal(view.registration.id, first.id);
    assert.equal(view.personalInfo.dateOfBirth, '1990-05-20');
    assert.equal(view.personalInfo.nationality, 'PT');
    assert.equal(view.personalInfo.profilePicture, photo());
    assert.equal(view.address.countryCode, 'PT');
    assert.equal(view.address.addressLine2, null);
    assert.equal(view.checklist.personalInfoComplete, true);
    assert.equal(view.checklist.addressComplete, true);
    assert.equal(view.checklist.documentsComplete, false);

    // Sending one field leaves the others; sending the address replaces it.
    mustBe(200, await save(d, { lastName: 'Costa' }));
    mustBe(200, await save(d, { address: { ...ADDRESS, district: undefined } }));
    const after = await mine(d);
    assert.equal(after.personalInfo.nif, body.nif);
    assert.equal(after.personalInfo.lastName, 'Costa');
    assert.equal(after.address.district, null);
  });

  await test('a NIF in use is 409 and the rest of that request is not saved', async () => {
    const other = await track(newDriver());
    const res = await save(other, { ...profileBody(), firstName: 'Bruno', nif: body.nif });
    mustBe(409, res);
    assert.equal(res.body.code, 'NIF_ALREADY_IN_USE');
    assert.ok(!res.text.includes(body.nif));
    assert.equal((await mine(other)).personalInfo.firstName, null);
    assert.equal(await stored(other), null);
  });

  await test('two first saves at once make one registration', async () => {
    const other = await track(newDriver());
    const results = await Promise.all([save(other, {}), save(other, {})]);
    for (const res of results) mustBe(200, res);
    assert.equal(
      await prisma.driverRegistration.count({ where: { driverProfileId: other.profileId } }),
      1,
    );
  });

  section('Submission');
  await test('an incomplete registration is 422 with every missing item', async () => {
    const res = await send(d);
    mustBe(422, res);
    assert.equal(res.body.code, 'REGISTRATION_INCOMPLETE');
    assert.deepEqual(paths(res), ALL_TYPES.map((type) => `documents.${type}`).sort());

    const empty = await track(newDriver());
    mustBe(200, await save(empty, {}));
    const missing = paths(await send(empty));
    for (const path of [
      'personalInfo.firstName',
      'personalInfo.lastName',
      'personalInfo.profilePicture',
      'personalInfo.dateOfBirth',
      'personalInfo.nationality',
      'personalInfo.nif',
      'personalInfo.imtDriverRegistrationNumber',
      'personalInfo.licenseNumber',
      'personalInfo.licenseCategory',
      'personalInfo.licenseIssueDate',
      'address',
    ]) {
      assert.ok(missing.includes(path), path);
    }
    assert.equal((await stored(d))!.status, 'DRAFT');
  });

  await test('submitting queues KYC for review and approves nothing', async () => {
    await submitAll(d);
    await prisma.driverProfile.update({
      where: { id: d.profileId },
      data: { kycStatus: 'PENDING_DOCS' },
    });
    assert.ok(Object.values(await states(d)).every((s) => s === 'PENDING'));

    const res = await send(d);
    mustBe(200, res);
    assert.equal(res.body.data.outcome, 'APPLIED');
    assert.equal(res.body.data.registration.status, 'SUBMITTED');
    assert.ok(res.body.data.registration.submittedAt);
    assert.equal(res.body.data.editable, false);
    assert.equal(await state(d), 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');

    assert.equal((await send(d)).body.data.outcome, 'UNCHANGED');
    mustBe(409, await save(d, { firstName: 'Changed' }));
    assert.equal((await mine(d)).personalInfo.firstName, 'Ana');
  });

  section('Administrators');
  const id = (await stored(d))!.id;

  await test('list: filtered, paged, with the driver', async () => {
    const res = await call('GET', `${base}?status=SUBMITTED&method=SELF&limit=1`, adminToken);
    mustBe(200, res);
    assert.equal(res.body.meta.total, 1);
    const [item] = res.body.data.items;
    assert.equal(item.id, id);
    assert.equal(item.driver.userId, d.user.id);
    assert.equal(item.driver.kycStatus, 'UNDER_REVIEW');
    const invited = await call('GET', `${base}?method=OPERATOR_INVITED`, adminToken);
    assert.equal(invited.body.meta.total, 0);
    mustBe(422, await call('GET', `${base}?status=REJECTED`, adminToken));
  });

  await test('detail: profile, address, documents and what blocks completion', async () => {
    const view = await ok('GET', `${base}/${id}`, adminToken);
    assert.equal(view.userId, d.user.id);
    assert.equal(view.driverProfileId, d.profileId);
    assert.equal(view.personalInfo.nif, body.nif);
    assert.equal(view.address.city, 'Lisboa');
    assert.equal(view.documents.length, 5);
    assert.equal(view.completion.ready, false);
    assert.ok(!JSON.stringify(view).includes('storageKey'));
    mustBe(404, await call('GET', `${base}/${crypto.randomUUID()}`, adminToken));
    mustBe(422, await call('GET', `${base}/not-an-id`, adminToken));
  });

  await test('roles: drivers have no admin routes, admins no /me', async () => {
    mustBe(403, await call('GET', base, d.token));
    mustBe(403, await call('GET', `${base}/${id}`, d.token));
    mustBe(403, await complete(id, d.token));
    mustBe(403, await call('GET', `${base}/me`, adminToken));
  });

  await test('unverified documents cannot be completed', async () => {
    const res = await complete(id);
    mustBe(422, res);
    assert.deepEqual(paths(res), ALL_TYPES.map((type) => `documents.${type}`).sort());
    assert.equal((await stored(d))!.status, 'SUBMITTED');
  });

  await test('completion changes the registration only: KYC and eligibility still rule', async () => {
    await approveAll(d);
    const before = await state(d);
    assert.equal(before, 'PENDING_VERIFICATION/UNDER_REVIEW/APPROVED');

    const res = await complete(id);
    mustBe(200, res);
    assert.equal(res.body.data.registration.status, 'COMPLETED');
    assert.ok(res.body.data.registration.completedAt);
    assert.equal(await state(d), before);

    const eligibility = await EligibilityService.evaluateOne(prisma, d.user.id);
    assert.equal(eligibility.eligible, false);
    const codes = eligibility.reasons.map((r) => r.code);
    assert.ok(codes.includes('KYC_NOT_APPROVED'), codes.join());
    assert.ok(codes.includes('USER_NOT_ACTIVE'), codes.join());
    assert.equal((await complete(id)).body.data.outcome, 'UNCHANGED');
  });

  await test('a completed registration cannot be edited, submitted or cancelled', async () => {
    mustBe(409, await save(d, { firstName: 'Changed' }));
    mustBe(409, await send(d));
    mustBe(409, await cancel(d));
    assert.equal((await stored(d))!.status, 'COMPLETED');
  });

  await test('after a KYC rejection it can be corrected, back in DRAFT', async () => {
    await prisma.driverProfile.update({
      where: { id: d.profileId },
      data: { kycStatus: 'REJECTED' },
    });
    assert.equal((await mine(d)).editable, true);
    mustBe(200, await save(d, { firstName: 'Corrected' }));
    const row = (await stored(d))!;
    assert.deepEqual(
      [row.id, row.status, row.submittedAt, row.completedAt],
      [id, 'DRAFT', null, null],
    );
  });

  section('Cancellation');
  await test('DRAFT and SUBMITTED can be cancelled and reopened on the same row', async () => {
    const e = await track(newDriver());
    mustBe(200, await save(e));
    const first = (await stored(e))!.id;

    assert.equal((await cancel(e)).body.data.registration.status, 'CANCELLED');
    assert.equal((await cancel(e)).body.data.outcome, 'UNCHANGED');
    mustBe(409, await send(e));
    mustBe(409, await complete(first));

    mustBe(200, await save(e, {}));
    mustBe(409, await complete(first));
    await submitAll(e);
    mustBe(200, await send(e));
    assert.equal((await cancel(e)).body.data.registration.status, 'CANCELLED');

    mustBe(200, await save(e, {}));
    const row = (await stored(e))!;
    assert.deepEqual([row.id, row.status, row.submittedAt], [first, 'DRAFT', null]);
  });

  await test('an Operator-invited registration is edited by its Driver like any other', async () => {
    const invited = await track(newDriver());
    const row = await prisma.driverRegistration.create({
      data: {
        driverProfileId: invited.profileId,
        method: 'OPERATOR_INVITED',
        initiatedByUserId: admin.id,
      },
    });
    assert.equal((await mine(invited)).editable, true);
    mustBe(409, await complete(row.id));

    const body = profileBody();
    mustBe(200, await save(invited, body));
    const view = await mine(invited);
    assert.equal(view.registration.method, 'OPERATOR_INVITED', 'saving keeps how it began');
    assert.equal(view.personalInfo.nif, body.nif);

    const early = await send(invited);
    mustBe(422, early);
    assert.deepEqual(paths(early), ALL_TYPES.map((type) => `documents.${type}`).sort());
    mustBe(200, await cancel(invited));
    assert.equal((await stored(invited))!.status, 'CANCELLED');
  });

  section('Identity lock after KYC approval');
  await test('values on file are locked: 409 naming them, and nothing is written', async () => {
    const k = await track(legacyDriver(APPROVED));
    const original = profileBody();
    // Nothing is on file yet, so a driver approved before these fields existed can fill them once.
    const first = await save(k, original);
    mustBe(200, first);
    assert.equal(first.body.data.identityLocked, true);

    const changes: [string, string][] = [
      ['firstName', 'Other'],
      ['lastName', 'Other'],
      ['profilePicture', photo('other')],
      ['dateOfBirth', '1991-01-01'],
      ['nationality', 'ES'],
      ['nif', nif()],
      ['imtDriverRegistrationNumber', 'IMT-999'],
    ];
    for (const [field, value] of changes) {
      const res = await save(k, { [field]: value, address: { ...ADDRESS, city: 'Porto' } });
      mustBe(409, res);
      assert.equal(res.body.code, 'IDENTITY_LOCKED_AFTER_KYC_APPROVAL', field);
      assert.deepEqual(paths(res), [`personalInfo.${field}`]);
    }
    const after = await mine(k);
    assert.deepEqual(after.personalInfo, first.body.data.personalInfo);
    assert.equal(after.address.city, 'Lisboa');

    // The same values again, in any case or spacing the validator normalises, are not a change.
    mustBe(200, await save(k, { ...original, firstName: ' Ana ', nationality: 'Pt' }));
    mustBe(200, await save(k, { address: { ...ADDRESS, city: 'Porto' } }));
    assert.equal((await mine(k)).address.city, 'Porto');
  });

  await test('completed: only the address may change, and it stays completed', async () => {
    const l = await track(legacyDriver(APPROVED));
    const original = profileBody();
    mustBe(200, await save(l, original));
    mustBe(200, await send(l));
    mustBe(409, await save(l, { address: ADDRESS })); // submitted: under review
    mustBe(200, await complete((await stored(l))!.id));
    const before = (await stored(l))!;

    const moved = await save(l, { ...original, address: { ...ADDRESS, city: 'Braga' } });
    mustBe(200, moved);
    assert.equal(moved.body.data.address.city, 'Braga');
    assert.deepEqual(await stored(l), before);
    assert.equal(await state(l), 'ACTIVE/APPROVED/APPROVED');

    const locked = await save(l, { nif: nif() });
    mustBe(409, locked);
    assert.equal(locked.body.code, 'IDENTITY_LOCKED_AFTER_KYC_APPROVAL');
    mustBe(409, await save(l, {}));
  });

  await test('not locked before approval', async () => {
    const m = await track(newDriver());
    mustBe(200, await save(m));
    const res = await save(m, { firstName: 'Changed', nif: nif() });
    mustBe(200, res);
    assert.equal(res.body.data.identityLocked, false);
  });

  section('Documents');
  await test('a rejected document blocks submission, and returns a submitted one', async () => {
    const f = await track(newDriver());
    mustBe(200, await save(f));
    await submitAll(f);
    const tax = (await records(f)).find((r) => r.type === 'TAX_ID')!;
    await review(tax.id, 'REJECTED');
    const res = await send(f);
    mustBe(422, res);
    assert.deepEqual(paths(res), ['documents.TAX_ID']);

    await submit(f, 'TAX_ID');
    mustBe(200, await send(f));
    const selfie = (await records(f)).find((r) => r.type === 'DRIVER_SELFIE')!;
    await review(selfie.id, 'REJECTED');
    mustBe(422, await complete((await stored(f))!.id));
    assert.equal((await mine(f)).editable, true);
    mustBe(200, await save(f, {}));
    assert.equal((await stored(f))!.status, 'DRAFT');
  });

  await test('an approved legacy driver can submit and complete without new uploads', async () => {
    const g = await track(legacyDriver(APPROVED));
    mustBe(200, await save(g));
    assert.ok(Object.values(await states(g)).every((s) => s === 'VERIFIED'));
    mustBe(200, await send(g));
    mustBe(200, await complete((await stored(g))!.id));
    assert.equal(await state(g), 'ACTIVE/APPROVED/APPROVED');
  });

  await test('an expired or undated legacy approval does not count', async () => {
    const h = await track(
      legacyDriver(APPROVED, {
        drivingLicenseExpiresAt: null,
        taxIdExpiresAt: new Date('2020-01-01T00:00:00Z'),
      }),
    );
    mustBe(200, await save(h));
    const found = await states(h);
    assert.equal(found.DRIVING_LICENCE, 'EXPIRY_MISSING');
    assert.equal(found.TAX_ID, 'EXPIRED');
    assert.deepEqual(paths(await send(h)), ['documents.DRIVING_LICENCE', 'documents.TAX_ID']);
  });

  await test('pending legacy files count once they are backfilled', async () => {
    const i = await track(legacyDriver({}));
    mustBe(200, await save(i));
    assert.ok(Object.values(await states(i)).every((s) => s === 'MISSING'));
    assert.deepEqual((await backfillDriverDocuments({ apply: true })).failed, []);
    assert.ok(Object.values(await states(i)).every((s) => s === 'PENDING'));
    mustBe(200, await send(i));
    mustBe(422, await complete((await stored(i))!.id));
  });

  await test('a KYC refusal of the whole set blocks completion', async () => {
    const j = await track(newDriver());
    mustBe(200, await save(j));
    await submitAll(j);
    await approveAll(j);
    mustBe(200, await send(j));
    await prisma.driverProfile.update({
      where: { id: j.profileId },
      data: { kycStatus: 'REJECTED' },
    });
    const res = await complete((await stored(j))!.id);
    mustBe(422, res);
    assert.deepEqual(paths(res), ['kyc']);
  });

  server.close();
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    // Registrations are protected by foreign keys, so they go before the shared cleanup.
    await prisma.driverRegistration.deleteMany({ where: { driverProfileId: { in: drivers } } });
    await prisma.driverRegistration.deleteMany({ where: { initiatedByUserId: admin?.id ?? '' } });
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(process.exitCode ?? finish());
  });
