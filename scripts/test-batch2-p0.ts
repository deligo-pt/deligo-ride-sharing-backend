// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:batch2-p0`. It leaves its rows behind, so give it
// a database that is thrown away afterwards.
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import { network } from './helpers/local-only-env';
import { operatorFileKey } from './helpers/private-files';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { OtpService } from '../src/modules/auth/otp.service';
import { emailService } from '../src/utils/email.service';
import { LocationService, redis } from '../src/utils/redis';
import { asDriverId } from '../src/types/identity';
import { EligibilityService } from '../src/modules/driver/eligibility.service';
import { RideService } from '../src/modules/ride/ride.service';
import { PricingService } from '../src/modules/ride/pricing.service';
import type { FareBreakdown } from '../src/modules/ride/pricing.interface';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { payForRide } from './helpers/prepay';
import { mkAdmin, mkDriver, mkOperator, mkUser, runner } from './helpers/kyc-fixtures';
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
 * Batch 2 P0, over HTTP: one API-created Driver from sign-up to a dispatched ride, and the gates
 * around them. The steps share state and run in order, so the first failure explains the rest.
 */

// Invitation links only ever leave by e-mail, so the test reads them where they are sent.
const invitationLinks = new Map<string, string>();
const realSend = emailService.sendEmail.bind(emailService);
emailService.sendEmail = async (options: Parameters<typeof realSend>[0]) => {
  const url = (options.data as { inviteUrl?: string } | undefined)?.inviteUrl;
  if (url) {
    invitationLinks.set(options.to, new URL(url).searchParams.get('token')!);
    return { success: true };
  }
  return realSend(options);
};

// No SMS can leave this machine; the code is read back from the session instead.
OtpService.dispatchOtp = async () => undefined;

const { section, test: run, finish } = runner();
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  await run(name, body);
};

const RUN = crypto.randomBytes(4).toString('hex');
const PASSWORD = 'StrongPassword123!';
const DAY = 86_400_000;
const FUTURE = new Date(Date.now() + 365 * DAY).toISOString();
const PAST = '2022-01-01T00:00:00.000Z';
const LICENCE = `L-${RUN}`.toUpperCase();
const PUBLIC_URL = 'http://rustfs.test:9000/public-bucket';
const PICKUP = { lat: 38.7742, lng: -9.1342 };
const DROPOFF = { lat: 38.7678, lng: -9.099 };
const mail = (label: string): string => `b2.${RUN}.${label}@deligo.test`;
const jpegForm = (fields: Record<string, string>): FormData => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  form.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'a.jpg');
  return form;
};
const nif = (): string => {
  const body = `2${String(crypto.randomInt(0, 10_000_000)).padStart(7, '0')}`;
  const sum = [...body].reduce((total, digit, i) => total + Number(digit) * (9 - i), 0);
  const check = 11 - (sum % 11);
  return `${body}${check >= 10 ? 0 : check}`;
};

const anonymous = async (path: string, body: unknown) => {
  const res = await fetch(`${api.base}/api/v1${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
};

const refused = async (
  method: string,
  path: string,
  token: string,
  status: number,
  code?: string,
  body?: unknown,
) => {
  const res = await call(method, path, token, body);
  assert.equal(res.status, status, `${method} ${path} -> ${res.status} ${res.text}`);
  if (code) assert.equal(res.body.code, code, res.text);
  return res;
};

const auditTrail = async (resourceId: string): Promise<string[]> =>
  (
    await prisma.adminAuditLog.findMany({
      where: { resourceId },
      orderBy: { seq: 'asc' },
      select: { eventType: true, permissionCode: true },
    })
  ).map((row) => `${row.eventType} ${row.permissionCode}`);

const outbox = async (aggregateId: string): Promise<string[]> =>
  (
    await prisma.outboxEvent.findMany({
      where: { aggregateId },
      select: { eventName: true },
    })
  ).map((row) => row.eventName);

let admin = '';
let operator = { userId: '', operatorId: '', token: '' };
let driver: Driver;
let associationId = '';
let vehicleId = '';
let vehicleDocumentIds: string[] = [];
let assignmentId = '';

/** An Operator as an Admin would have left one, without walking onboarding again. */
const approvedOperator = async (label: string) => {
  const { user, operatorId } = await mkOperator('APPROVED', 'ACTIVE');
  await prisma.tvdeOperator.update({
    where: { id: operatorId },
    data: {
      tradingName: `Batch 2 ${label}`,
      imtLicenceNumber: `B2-${label}-${RUN}`,
      nif: nif(),
      licenceExpiresAt: new Date(FUTURE),
    },
  });
  return { userId: user.id, operatorId, token: await tokenFor(user) };
};

const contract = () => ({
  contractType: 'SERVICE_PROVISION',
  contractReference: `C-${RUN}-${crypto.randomBytes(2).toString('hex')}`,
  contractStartDate: PAST,
  contractEndDate: FUTURE,
  contractDocumentUrl: `${PUBLIC_URL}/association-contracts/c.pdf`,
  contractStatus: 'SIGNED',
  contractSignedAt: PAST,
});

async function operatorSection(): Promise<void> {
  section('The Operator: private documents and guarded approval');
  const uploaded: Record<string, string> = {};

  await test('onboards with privately uploaded documents; a public URL is refused', async () => {
    const { user, operatorId } = await mkOperator('DRAFT', 'PENDING_VERIFICATION');
    operator = { userId: user.id, operatorId, token: await tokenFor(user) };

    const fields: Record<string, string> = {
      imtLicenceCertificateKey: 'IMT_LICENCE_CERTIFICATE',
      representativeIdFrontKey: 'REPRESENTATIVE_ID_FRONT',
      representativeIdBackKey: 'REPRESENTATIVE_ID_BACK',
      proofOfRegisteredAddressKey: 'PROOF_OF_REGISTERED_ADDRESS',
      companyRegistrationCertificateKey: 'COMPANY_REGISTRATION_CERTIFICATE',
      ibanProofKey: 'IBAN_PROOF',
      signatureKey: 'SIGNATURE',
    };
    for (const [field, documentType] of Object.entries(fields)) {
      const file = await ok(
        'POST',
        '/operator/documents/uploads',
        operator.token,
        jpegForm({ documentType }),
      );
      assert.ok(file.storageKey.startsWith(`operator-documents/${operatorId}/`), file.storageKey);
      uploaded[field] = file.storageKey;
    }

    await ok('PATCH', '/operator/onboarding/business', operator.token, {
      tradingName: 'Batch 2 Fleet',
      legalCompanyName: 'Batch 2 Fleet Lda',
      imtLicenceNumber: `IMT-${RUN}`,
      nif: nif(),
    });
    await ok('PATCH', '/operator/onboarding/location', operator.token, {
      latitude: PICKUP.lat,
      longitude: PICKUP.lng,
      street: 'Rua Augusta',
      postalCode: '1100-053',
      country: 'Portugal',
    });
    await ok('PATCH', '/operator/onboarding/bank', operator.token, {
      accountHolderName: 'Batch 2 Fleet Lda',
      iban: 'PT50000201231234567890154',
    });

    const url = await call('PATCH', '/operator/onboarding/documents', operator.token, {
      ibanProofUrl: `${PUBLIC_URL}/kyc-documents/iban.pdf`,
    });
    assert.ok(url.status === 400 || url.status === 422, url.text);
    await refused(
      'PATCH',
      '/operator/onboarding/documents',
      operator.token,
      400,
      'PRIVATE_FILE_REQUIRED',
      { ibanProofKey: `${PUBLIC_URL}/kyc-documents/iban.pdf` },
    );
    await refused(
      'PATCH',
      '/operator/onboarding/documents',
      operator.token,
      400,
      'PRIVATE_FILE_REQUIRED',
      { ibanProofKey: operatorFileKey(crypto.randomUUID(), 'someone-else') },
    );

    const { signatureKey, ...documents } = uploaded;
    await ok('PATCH', '/operator/onboarding/documents', operator.token, {
      photoUrl: `${PUBLIC_URL}/avatars/x.jpg`,
      ...documents,
    });
    await ok('POST', '/operator/onboarding/submit', operator.token, {
      signerType: 'MYSELF',
      signatureKey,
      termsAccepted: true,
      privacyAccepted: true,
    });
  });

  const approve = () =>
    call('PATCH', `/kyc/${operator.userId}/accept-user`, admin, { reason: 'Checked every file' });

  await test('is not approved without an unexpired licence', async () => {
    const res = await approve();
    assert.equal(res.status, 409, res.text);
    assert.equal(res.body.code, 'OPERATOR_LICENCE_INVALID');
    await ok('PATCH', `/kyc/operators/${operator.userId}/licence-expiry`, admin, {
      licenceExpiresAt: FUTURE,
      reason: 'Read from the licence certificate',
    });
  });

  await test('is not approved with a rejected document, which stays rejected', async () => {
    const document = await prisma.tvdeOperatorDocument.findFirstOrThrow({
      where: { operatorId: operator.operatorId, type: 'IBAN_PROOF', isCurrent: true },
    });
    await prisma.tvdeOperatorDocument.update({
      where: { id: document.id },
      data: { status: 'REJECTED' },
    });
    const res = await approve();
    assert.equal(res.status, 409, res.text);
    assert.equal(res.body.code, 'OPERATOR_DOCUMENTS_INCOMPLETE');
    const after = await prisma.tvdeOperatorDocument.findUniqueOrThrow({
      where: { id: document.id },
    });
    assert.equal(after.status, 'REJECTED');
    await prisma.tvdeOperatorDocument.update({
      where: { id: document.id },
      data: { status: document.status },
    });
  });

  await test('is approved once complete, and only once', async () => {
    const res = await approve();
    assert.equal(res.status, 200, res.text);
    const row = await prisma.tvdeOperator.findUniqueOrThrow({
      where: { id: operator.operatorId },
    });
    assert.equal(row.status, 'APPROVED');
    const again = await approve();
    assert.ok(again.status >= 400 && again.status < 500, again.text);
  });

  await test('opens a document only through a signed private link', async () => {
    const document = await prisma.tvdeOperatorDocument.findFirstOrThrow({
      where: { operatorId: operator.operatorId, type: 'IBAN_PROOF', isCurrent: true },
    });
    const own = await ok('GET', `/operator/documents/${document.id}/download-url`, operator.token);
    assert.match(own.url, /X-Amz-Signature=/);
    const other = await approvedOperator('other-reader');
    await refused('GET', `/operator/documents/${document.id}/download-url`, other.token, 404);
    const reviewer = await ok('GET', `/kyc/operators/documents/${document.id}/download-url`, admin);
    assert.match(reviewer.url, /X-Amz-Signature=/);
  });
}

async function driverSection(): Promise<void> {
  section('The Driver: created by the API, with a licence');
  const email = mail('driver');
  const base = '/driver-registrations';

  await test('signs up, and cannot submit a registration without the licence', async () => {
    const signup = await anonymous('/auth/driver/signup', { email, password: PASSWORD });
    assert.equal(signup.status, 200, JSON.stringify(signup.body));
    const { authSessionId } = signup.body.data;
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
    const login = await anonymous('/auth/driver/login', { email, password: PASSWORD });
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

    const photo = await ok('POST', '/upload', driver.token, jpegForm({ folder: 'avatars' }));
    await ok('PUT', `${base}/me`, driver.token, {
      firstName: 'Ana',
      lastName: 'Silva',
      profilePicture: photo.url,
      dateOfBirth: '1990-05-20',
      nationality: 'PT',
      nif: nif(),
      imtDriverRegistrationNumber: `IMT-${RUN}`,
      address: {
        streetName: 'Rua Augusta',
        buildingNumber: '12A',
        postalCode: '1100-053',
        city: 'Lisboa',
        countryCode: 'PT',
      },
    });
    for (const type of ALL_TYPES) await submit(driver, type);
    for (const type of ['GROUP_2', 'CMTVDE'] as const) {
      await submit(driver, type, { issuedAt: PAST, expiresAt: FUTURE });
    }

    const early = await call('POST', `${base}/me/submit`, driver.token);
    assert.ok(early.status >= 400 && early.status < 500, early.text);
    assert.match(early.text, /licen[cs]e/i);
  });

  await test('records the licence, submits, and is approved', async () => {
    const view = await ok('PUT', `${base}/me`, driver.token, {
      licenseNumber: LICENCE,
      licenseCategory: 'B',
      licenseIssueDate: '2012-03-04',
    });
    const registrationId = view.registration.id;
    await ok('POST', `${base}/me/submit`, driver.token);
    const found = await ok('GET', `/driver-documents/drivers/${driver.profileId}`, admin);
    for (const record of found.items) {
      await ok('PATCH', `/driver-documents/records/${record.id}/review`, admin, {
        decision: 'APPROVED',
      });
    }
    await ok('PATCH', `${base}/${registrationId}/complete`, admin);
    await ok('PATCH', `/kyc/profiles/${driver.profileId}/review`, admin, {
      kycStatus: 'APPROVED',
    });
    await ok('PATCH', `/admin/driver-eligibility/${driver.profileId}/compliance`, admin, {
      criminalRecordStatus: 'VALID',
      criminalRecordValidUntil: FUTURE,
      imtRegistrationExpiresAt: FUTURE,
    });

    const profile = await prisma.driverProfile.findUniqueOrThrow({
      where: { id: driver.profileId },
    });
    assert.equal(profile.licenseNumber, LICENCE);
    assert.equal(profile.licenseCategory, 'B');
    assert.equal(profile.licenseIssueDate?.toISOString().slice(0, 10), '2012-03-04');
    const row = await prisma.driverDocument.findUniqueOrThrow({
      where: { driverProfileId: driver.profileId },
    });
    assert.ok(row.drivingLicenseExpiresAt, 'the expiry comes from the licence document');
    assert.equal(profile.accountStatus, 'ACTIVE');
  });

  await test('adds a verified phone number, which eligibility also asks for', async () => {
    await refused('POST', '/profile/me/contact/request-otp', driver.token, 403, undefined, {
      type: 'EMAIL',
      email: mail('second-email'),
    });
    const phone = `+35191${String(crypto.randomInt(0, 10_000_000)).padStart(7, '0')}`;
    const { authSessionId } = await ok('POST', '/profile/me/contact/request-otp', driver.token, {
      type: 'PHONE',
      phone,
    });
    const [key] = await redis.keys(`*${authSessionId}*`);
    const session = JSON.parse((await redis.get(key))!);
    session.otp.codeHash = crypto.createHash('sha256').update('789123').digest('hex');
    await redis.set(key, JSON.stringify(session), 'KEEPTTL');
    await ok('POST', '/profile/me/contact/verify-otp', driver.token, {
      authSessionId,
      otp: '789123',
    });
  });

  await test('another Driver cannot take the same licence number', async () => {
    const other = await mkDriver({ documentStatus: null });
    await refused(
      'PUT',
      `${base}/me`,
      await tokenFor(other.user),
      409,
      'LICENCE_NUMBER_ALREADY_IN_USE',
      { licenseNumber: LICENCE },
    );
  });

  await test('the legacy URL submit route is gone', async () => {
    await refused('POST', '/kyc/documents', driver.token, 410, 'ENDPOINT_RETIRED', {
      documents: [],
    });
  });
}

async function supplySection(): Promise<void> {
  section('Association, vehicle, assignment, eligibility, dispatch');

  await test('the Operator associates the Driver', async () => {
    const created = await ok('POST', '/operator/associations', operator.token, {
      driverProfileId: driver.profileId,
      ...contract(),
    });
    associationId = created.association.id;
    await ok('PATCH', `/drivers/me/associations/${associationId}/accept`, driver.token, {
      consent: true,
    });
    const current = () =>
      prisma.driverOperatorAssociation.findUniqueOrThrow({ where: { id: associationId } });
    if ((await current()).status !== 'ACTIVE') {
      await ok('PATCH', `/operator/associations/${associationId}/confirm`, operator.token, {});
    }
    assert.equal((await current()).status, 'ACTIVE');
  });

  await test('registers a vehicle with private documents, which an Admin approves', async () => {
    const upload = async (): Promise<string> =>
      (await ok('POST', '/operator/vehicles/documents/uploads', operator.token, jpegForm({})))
        .storageKey;
    const body = {
      vehicleClass: 'ECONOMY',
      vehicleType: 'Sedan',
      brand: 'Toyota',
      model: 'Corolla',
      year: 2023,
      color: 'White',
      licensePlate: `B2-${RUN}`.slice(0, 20),
      capacity: 4,
      registrationNumber: `REG-${RUN}`,
      registrationAuthority: 'IMT',
      registrationDate: PAST,
      registrationExpiryDate: FUTURE,
      insuranceProvider: 'Insurer',
      insurancePolicyNumber: `POL-${RUN}`,
      insuranceStartDate: PAST,
      insuranceExpiryDate: FUTURE,
      inspectionType: 'PERIODIC',
      inspectionDate: PAST,
      inspectionExpiryDate: FUTURE,
      tvdeRegistrationNumber: `TVDE-${RUN}`,
      tvdeRegistrationDate: PAST,
      tvdeRegistrationExpiryDate: FUTURE,
    };

    const withUrl = await call('POST', '/operator/vehicles', operator.token, {
      ...body,
      insuranceDocumentUrl: `${PUBLIC_URL}/vehicle-documents/i.pdf`,
    });
    assert.ok(withUrl.status === 400 || withUrl.status === 422, withUrl.text);

    const vehicle = await ok('POST', '/operator/vehicles', operator.token, {
      ...body,
      registrationDocumentKey: await upload(),
      insuranceDocumentKey: await upload(),
      inspectionDocumentKey: await upload(),
      tvdeRegistrationEvidenceKey: await upload(),
    });
    vehicleId = vehicle.id;
    for (const category of [
      'VEHICLE_REGISTRATION_CERTIFICATE',
      'INSURANCE_CERTIFICATE',
      'PERIODIC_INSPECTION_CERTIFICATE',
      'TVDE_REGISTRATION_EVIDENCE',
    ]) {
      await ok('POST', `/operator/vehicles/${vehicleId}/documents`, operator.token, {
        category,
        storageKey: await upload(),
        issuedAt: PAST,
        expiresAt: FUTURE,
      });
    }
    await ok('POST', `/operator/vehicles/${vehicleId}/submit`, operator.token);

    const documents = await prisma.vehicleDocument.findMany({
      where: { vehicleId, isCurrent: true },
    });
    vehicleDocumentIds = documents.map((document) => document.id);
    for (const documentId of vehicleDocumentIds) {
      await ok('PATCH', `/vehicles/${vehicleId}/documents/${documentId}/review`, admin, {
        status: 'VERIFIED',
      });
    }
    await ok('PATCH', `/vehicles/${vehicleId}/review`, admin, { decision: 'APPROVED' });

    assert.deepEqual(await auditTrail(vehicleId), [
      'vehicle.approved admin:vehicle-document:verify',
    ]);
    assert.deepEqual(await auditTrail(vehicleDocumentIds[0]), [
      'vehicle.document.reviewed admin:vehicle-document:verify',
    ]);
  });

  await test('an Admin opens a vehicle document only with a reason', async () => {
    const path = `/vehicles/${vehicleId}/documents/${vehicleDocumentIds[0]}/download-url`;
    const none = await call('GET', path, admin);
    assert.ok(none.status === 400 || none.status === 422, none.text);
    const link = await ok('GET', `${path}?reason=Checking+the+plate`, admin);
    assert.match(link.url, /X-Amz-Signature=/);
  });

  await test('assigns the vehicle; the Driver is eligible', async () => {
    const assignment = await ok('POST', '/operator/assignments', operator.token, {
      driverProfileId: driver.profileId,
      vehicleId,
    });
    assignmentId = assignment.assignment.id;
    const result = await EligibilityService.evaluateOne(prisma, driver.user.id, {
      policy: { requireApprovedOperator: true },
    });
    assert.deepEqual(
      result.reasons.map((reason) => reason.code),
      [],
    );
  });

  await test('goes online and is offered a ride once it is paid', async () => {
    await ok('PATCH', '/profile/me', driver.token, { isAvailable: true });
    await LocationService.updateDriverLocation(
      asDriverId(driver.profileId),
      PICKUP.lng,
      PICKUP.lat,
    );
    const customer = await prisma.user.create({
      data: {
        email: mail('customer'),
        role: 'CUSTOMER',
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `B2C${RUN}`.toUpperCase(),
        customerProfile: { create: {} },
      },
    });
    const zones = await PricingService.findZoneSurcharges(PICKUP, DROPOFF);
    const breakdown: FareBreakdown = {
      vehicleType: 'Sedan',
      vehicleClass: 'ECONOMY',
      distanceKm: 3,
      estimatedDurationMinutes: 10,
      surgeMultiplier: 1,
      baseFare: 2,
      distanceFare: 3,
      timeFare: 2,
      subtotal: 7,
      surgeAmount: 0,
      serviceFee: 0.5,
      taxAmount: 1,
      zoneSurcharges: zones,
      zoneSurchargeTotal: PricingService.sumZoneSurcharges(zones),
      promoCode: null,
      discountAmount: 0,
      grandTotal: 10,
    };
    await redis.set(`fare_estimate:${customer.id}`, JSON.stringify([breakdown]), 'EX', 300);
    const result = await RideService.requestRide(customer.id, {
      pickupLat: PICKUP.lat,
      pickupLng: PICKUP.lng,
      dropoffLat: DROPOFF.lat,
      dropoffLng: DROPOFF.lng,
      pickupAddress: 'Pickup',
      dropoffAddress: 'Dropoff',
      vehicleType: 'Sedan',
      passengerCount: 1,
      estimatedFare: 10,
    });
    assert.deepEqual(result.dispatchedDriverIds, [], 'an unpaid ride is offered to nobody');
    await payForRide(result.ride.id);
    assert.ok(
      await prisma.rideOffer.findFirst({
        where: { rideId: result.ride.id, driverProfileId: driver.profileId },
      }),
      'the Driver receives it',
    );
  });
}

async function accountStatusSection(): Promise<void> {
  section('A Driver whose account is not ACTIVE');
  const setAccount = (id: string, accountStatus: 'ACTIVE' | 'SUSPENDED') =>
    prisma.driverProfile.update({ where: { id }, data: { accountStatus } });

  await test('cannot be invited to an association', async () => {
    const suspended = await mkDriver({ userStatus: 'ACTIVE', documentStatus: null });
    await setAccount(suspended.profileId, 'SUSPENDED');
    const res = await call('POST', '/operator/associations', operator.token, {
      driverProfileId: suspended.profileId,
      ...contract(),
    });
    assert.ok(res.status === 403 || res.status === 409, res.text);
    assert.equal(
      await prisma.driverOperatorAssociation.count({
        where: { driverProfileId: suspended.profileId },
      }),
      0,
    );
  });

  await test('cannot be assigned a vehicle, or have an association reinstated', async () => {
    await ok('PATCH', `/operator/assignments/${assignmentId}/terminate`, operator.token, {
      reason: 'Shift over',
    });
    await ok('PATCH', `/operator/associations/${associationId}/suspend`, operator.token, {
      reason: 'Paused',
    });
    await setAccount(driver.profileId, 'SUSPENDED');

    const reinstate = await call(
      'PATCH',
      `/operator/associations/${associationId}/reinstate`,
      operator.token,
      {},
    );
    assert.ok(reinstate.status === 403 || reinstate.status === 409, reinstate.text);

    await setAccount(driver.profileId, 'ACTIVE');
    await ok('PATCH', `/operator/associations/${associationId}/reinstate`, operator.token, {});
    await setAccount(driver.profileId, 'SUSPENDED');

    const assign = await call('POST', '/operator/assignments', operator.token, {
      driverProfileId: driver.profileId,
      vehicleId,
    });
    assert.ok(assign.status >= 400 && assign.status < 500, assign.text);
    assert.match(assign.text, /DRIVER_ACCOUNT_NOT_ACTIVE/);
    await setAccount(driver.profileId, 'ACTIVE');
  });
}

async function adminAuditSection(): Promise<void> {
  section('Admin actions are audited');

  await test('every Vehicle lifecycle action', async () => {
    const reason = { reason: 'Inspection finding' };
    await ok('PATCH', `/vehicles/${vehicleId}/suspend`, admin, reason);
    await ok('PATCH', `/vehicles/${vehicleId}/reinstate`, admin, {});
    await ok('PATCH', `/vehicles/${vehicleId}/deactivate`, admin, reason);
    await ok('PATCH', `/vehicles/${vehicleId}/reactivate`, admin, {});
    assert.deepEqual(
      (await auditTrail(vehicleId)).map((entry) => entry.split(' ')[0]),
      [
        'vehicle.approved',
        'vehicle.suspended',
        'vehicle.reinstated',
        'vehicle.deactivated',
        'vehicle.reactivated',
      ],
    );
  });

  await test('association suspend and terminate, each under its own permission', async () => {
    const limited = await mkUser('ADMIN');
    await grantAdminPermissions(limited.id, ['admin:driver:suspend']);
    const limitedToken = await tokenFor(limited);
    const path = `/associations/${associationId}`;
    const reason = { reason: 'Compliance finding' };
    await refused('PATCH', `${path}/suspend`, limitedToken, 403, undefined, reason);
    await refused('PATCH', `${path}/terminate`, limitedToken, 403, undefined, reason);

    await ok('PATCH', `${path}/suspend`, admin, reason);
    await ok('PATCH', `${path}/terminate`, admin, reason);
    assert.deepEqual(await auditTrail(associationId), [
      'association.suspended admin:association:suspend',
      'association.terminated admin:association:terminate',
    ]);
  });
}

async function driverInvitationSection(): Promise<void> {
  section('Driver invitations');
  const email = mail('invited');
  const path = '/operator/driver-invitations';
  let invitationId = '';
  let profileId = '';
  let firstToken = '';

  const accept = (token: string, password = PASSWORD) =>
    anonymous('/driver-invitations/accept', { token, password, firstName: 'Rui' });

  await test('creates a Driver with no account yet', async () => {
    const created = await ok('POST', path, operator.token, { email });
    assert.equal(created.emailDelivery, 'SENT');
    assert.equal(created.invitation.status, 'PENDING');
    invitationId = created.invitation.id;
    firstToken = invitationLinks.get(email)!;
    assert.ok(firstToken);
    const registration = await prisma.driverRegistration.findFirstOrThrow({
      where: { invitationId },
      include: { driverProfile: true },
    });
    profileId = registration.driverProfileId;
    assert.equal(registration.method, 'OPERATOR_INVITED');
    assert.equal(registration.driverProfile.userId, null);
    await refused('POST', path, operator.token, 409, 'INVITATION_ALREADY_PENDING', { email });
    assert.equal(
      await prisma.driverOperatorAssociation.count({ where: { driverProfileId: profileId } }),
      0,
    );
  });

  await test('a resend replaces the link; a weak password is refused', async () => {
    await ok('POST', `${path}/${invitationId}/resend`, operator.token);
    assert.equal((await accept(firstToken)).status, 404);
    const weak = await accept(invitationLinks.get(email)!, 'weak');
    assert.equal(weak.status, 422, JSON.stringify(weak.body));
  });

  await test('accepting links the account to that Driver, once', async () => {
    const token = invitationLinks.get(email)!;
    const res = await accept(token);
    assert.ok(res.status < 300, JSON.stringify(res.body));
    const profile = await prisma.driverProfile.findUniqueOrThrow({
      where: { id: profileId },
      include: { user: true },
    });
    assert.equal(profile.user?.email, email);
    assert.equal(profile.user?.status, 'PENDING_VERIFICATION');
    assert.equal((await accept(token)).status, 409);

    const login = await anonymous('/auth/driver/login', { email, password: PASSWORD });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    const view = await ok('PUT', '/driver-registrations/me', login.body.data.tokens.accessToken, {
      licenseNumber: `INV-${RUN}`.toUpperCase(),
      licenseCategory: 'B',
      licenseIssueDate: '2015-01-01',
    });
    assert.equal(view.registration.method, 'OPERATOR_INVITED');
  });

  await test('a revoked or expired invitation cannot be used', async () => {
    const revoked = mail('revoked');
    const first = await ok('POST', path, operator.token, { email: revoked });
    await ok('PATCH', `${path}/${first.invitation.id}/revoke`, operator.token);
    assert.equal((await accept(invitationLinks.get(revoked)!)).status, 409);

    const expired = mail('expired');
    const second = await ok('POST', path, operator.token, { email: expired });
    await prisma.driverInvitation.update({
      where: { id: second.invitation.id },
      data: { expiresAt: new Date(Date.now() - DAY) },
    });
    assert.equal((await accept(invitationLinks.get(expired)!)).status, 410);
  });
}

async function fleetManagerSection(): Promise<void> {
  section('Fleet Manager invitations and membership');
  const email = mail('manager');
  let memberId = '';
  let manager = '';
  const members = '/operator/members';
  const accept = (token: string) =>
    anonymous('/fleet-manager-invitations/accept', { token, password: PASSWORD });
  const status = async (): Promise<string> =>
    (await prisma.operatorMember.findUniqueOrThrow({ where: { id: memberId } })).status;
  const managerCalls = async (): Promise<number> =>
    (await call('GET', '/operator/driver-invitations', manager)).status;

  await test('the owner invites and the person accepts', async () => {
    const invited = await ok('POST', `${members}/invitations`, operator.token, {
      email,
      permissions: ['DRIVER_INVITE'],
    });
    memberId = invited.member.id;
    assert.equal(invited.member.status, 'INVITED');
    const res = await accept(invitationLinks.get(email)!);
    assert.ok(res.status < 300, JSON.stringify(res.body));
    assert.equal(await status(), 'ACTIVE');
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    assert.equal(user.role, 'FLEET_MANAGER');
    manager = await tokenFor(user);
    await ok('POST', '/operator/driver-invitations', manager, { email: mail('by-manager') });
  });

  await test('suspend, reactivate and deactivate stop and restore access', async () => {
    await ok('PATCH', `${members}/${memberId}/suspend`, operator.token, { reason: 'On leave' });
    assert.equal(await managerCalls(), 403);
    await ok('PATCH', `${members}/${memberId}/reactivate`, operator.token);
    assert.equal(await managerCalls(), 200);
    await ok('PATCH', `${members}/${memberId}/deactivate`, operator.token);
    assert.equal(await status(), 'DEACTIVATED');
    assert.equal(await managerCalls(), 403);
    await ok('PATCH', `${members}/${memberId}/reactivate`, operator.token);
  });

  await test('an administrator suspension is lifted only by an administrator', async () => {
    const path = `/admin/fleet-managers/${memberId}`;
    await ok('PATCH', `${path}/suspend`, admin, { reason: 'Reported conduct' });
    await refused(
      'PATCH',
      `${members}/${memberId}/reactivate`,
      operator.token,
      403,
      'MEMBER_SUSPENDED_BY_ADMIN',
    );
    await ok('PATCH', `${path}/reactivate`, admin);
    assert.equal(await status(), 'ACTIVE');
    assert.deepEqual(await auditTrail(memberId), [
      'operator.member.suspended admin:fleet-manager:suspend',
      'operator.member.reactivated admin:fleet-manager:reactivate',
    ]);
  });

  await test('removal is final and publishes its events', async () => {
    await ok('PATCH', `${members}/${memberId}/remove`, operator.token);
    assert.equal(await status(), 'REMOVED');
    assert.equal(await managerCalls(), 403);
    const events = await outbox(memberId);
    assert.ok(events.includes('operator.member.status.changed'), `${events}`);
    assert.equal(events.filter((name) => name === 'operator.member.removed').length, 1);
    const again = await call('PATCH', `${members}/${memberId}/reactivate`, operator.token);
    assert.equal(again.status, 409, again.text);
  });

  await test('a rejected invitation removes the membership', async () => {
    const other = mail('declines');
    const invited = await ok('POST', `${members}/invitations`, operator.token, { email: other });
    memberId = invited.member.id;
    const token = invitationLinks.get(other)!;
    const res = await anonymous('/fleet-manager-invitations/reject', { token });
    assert.ok(res.status < 300, JSON.stringify(res.body));
    assert.equal(await status(), 'REMOVED');
    assert.equal((await accept(token)).status, 404);
    assert.equal(await prisma.user.count({ where: { email: other } }), 0);
  });
}

async function main(): Promise<void> {
  const server = createApp().listen(0);
  api.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = await tokenFor(await mkAdmin());

  await operatorSection();
  await driverSection();
  await supplySection();
  await accountStatusSection();
  await adminAuditSection();
  await driverInvitationSection();
  await fleetManagerSection();

  await test('nothing tried to leave this machine', async () => {
    assert.equal(network.blockedFetches, 0);
  });
  server.close();
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(process.exitCode || finish());
  });
