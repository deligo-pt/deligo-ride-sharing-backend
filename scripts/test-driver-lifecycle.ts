// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:driver-lifecycle`.
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/local-only-env';
import './helpers/driver-document-upload-test-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { DriverProfile, RideStatus, User as UserRow } from '@prisma/client';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { config } from '../src/config';
import { EligibilityService } from '../src/modules/driver/eligibility.service';
import { DriverAccountReader } from '../src/modules/driver/driver-account.reader';
import { DriverAccountService } from '../src/modules/driver/driver-account.lifecycle';
import { startRide } from '../src/modules/ride/ride.operation.service';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { mkAdmin, mkDriver, mkUser, runner } from './helpers/kyc-fixtures';
import {
  ALL_TYPES,
  api,
  call,
  submit,
  tokenFor,
  type Driver,
} from './helpers/private-document-flow';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/** M6 - Driver account status, registration review and nullable `userId`, over the real database. */

const { section, test: run, finish } = runner();
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  await run(name, body);
};

let admin: User;
let adminToken = '';

const mustBe = (status: number, res: { status: number; text: string }, code?: string): void => {
  assert.equal(res.status, status, res.text);
  if (code) assert.ok(res.text.includes(`"${code}"`), res.text);
};

const driver = async (options: Parameters<typeof mkDriver>[0] = {}): Promise<Driver> => {
  const fixture = await mkDriver({ documentStatus: null, userStatus: 'ACTIVE', ...options });
  return { ...fixture, token: await tokenFor(fixture.user) };
};

/** A Driver who has been activated, as completed registration would leave them. */
const activeDriver = async (): Promise<Driver> => {
  const d = await driver();
  await prisma.driverProfile.update({
    where: { id: d.profileId },
    data: { accountStatus: 'ACTIVE', statusSource: 'SYSTEM', activatedAt: new Date() },
  });
  return d;
};

const row = (id: string): Promise<DriverProfile> =>
  prisma.driverProfile.findUniqueOrThrow({ where: { id } });
const history = (id: string) =>
  prisma.driverAccountStatusHistory.findMany({
    where: { driverId: id },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
  });
const codes = async (id: string): Promise<string[]> =>
  (await history(id)).map((entry) => entry.transitionCode);
const events = (id: string, eventName = 'driver.account.status.changed') =>
  prisma.outboxEvent.findMany({ where: { aggregateId: id, eventName } });
const audits = (resourceId: string) => prisma.adminAuditLog.findMany({ where: { resourceId } });

const adminAction = (
  id: string,
  action: 'suspend' | 'reactivate' | 'deactivate',
  body: Record<string, unknown>,
  token = adminToken,
) => call('POST', `/admin/drivers/${id}/account/${action}`, token, body);

const change = async (
  id: string,
  action: 'suspend' | 'reactivate' | 'deactivate',
  reasonCode = 'ADMIN_OTHER',
) => adminAction(id, action, { reasonCode, expectedVersion: (await row(id)).version });

const self = async (
  d: Driver,
  action: 'deactivate' | 'reactivate',
  headers = true,
): Promise<{ status: number; text: string; body: any }> => {
  const res = await fetch(`${api.base}/api/v1/drivers/me/account/${action}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${d.token}`,
      'content-type': 'application/json',
      ...(headers ? { 'idempotency-key': crypto.randomUUID() } : {}),
    },
    body: JSON.stringify({ expectedVersion: (await row(d.profileId)).version }),
  });
  const body = (await res.json()) as any;
  return { status: res.status, body, text: JSON.stringify(body) };
};

const mkRide = async (driverProfileId: string, status: RideStatus) => {
  const customer = await mkUser('DRIVER');
  const profile = await prisma.customerProfile.create({ data: { userId: customer.id } });
  return prisma.ride.create({
    data: {
      rideReference: `RIDE-M6-${crypto.randomBytes(6).toString('hex')}`,
      customerId: profile.id,
      driverProfileId,
      status,
      pickupAddress: 'Praça do Comércio',
      pickupLatitude: 38.7075,
      pickupLongitude: -9.1364,
      dropoffAddress: 'Parque das Nações',
      dropoffLatitude: 38.7633,
      dropoffLongitude: -9.095,
      estimatedFare: 12,
    },
  });
};
const endRide = (id: string) =>
  prisma.ride.update({ where: { id }, data: { status: 'CANCELLED' } });
const reasons = async (userId: string): Promise<string[]> => {
  const result = await EligibilityService.evaluateOne(prisma, userId);
  return result.canonicalReasons.map((reason) => reason.code);
};

const nif = (): string => {
  const body = `2${String(crypto.randomInt(0, 10_000_000)).padStart(7, '0')}`;
  const sum = [...body].reduce((total, digit, i) => total + Number(digit) * (9 - i), 0);
  const check = 11 - (sum % 11);
  return `${body}${check >= 10 ? 0 : check}`;
};
const registrationBody = () => ({
  firstName: 'Ana',
  lastName: 'Silva',
  profilePicture: `${config.rustfs.endpoint}/${config.rustfs.bucket}/avatars/me.jpg`,
  dateOfBirth: '1990-05-20',
  nationality: 'PT',
  nif: nif(),
  imtDriverRegistrationNumber: 'IMT-12345',
  licenseNumber: `LIC-${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
  licenseCategory: 'B',
  licenseIssueDate: '2015-01-01',
  address: {
    streetName: 'Rua Augusta',
    buildingNumber: '12A',
    postalCode: '1100-053',
    city: 'Lisboa',
    countryCode: 'PT',
  },
});

/** Saved, documented, submitted and verified: ready for the reviewer. */
const submittedDriver = async (userStatus: 'ACTIVE' | 'PENDING_VERIFICATION' = 'ACTIVE') => {
  const d = await driver({ userStatus });
  mustBe(200, await call('PUT', '/driver-registrations/me', d.token, registrationBody()));
  for (const type of ALL_TYPES) await submit(d, type);
  mustBe(200, await call('POST', '/driver-registrations/me/submit', d.token));
  const records = await prisma.driverDocumentRecord.findMany({
    where: { driverProfileId: d.profileId },
  });
  for (const record of records) {
    mustBe(
      200,
      await call('PATCH', `/driver-documents/records/${record.id}/review`, adminToken, {
        decision: 'APPROVED',
      }),
    );
  }
  const registration = await prisma.driverRegistration.findUniqueOrThrow({
    where: { driverProfileId: d.profileId },
  });
  return { d, registrationId: registration.id };
};

async function main(): Promise<void> {
  const server = createApp().listen(0);
  api.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = await mkAdmin();
  adminToken = await tokenFor(admin);

  section('Provisioning and nullable userId');

  await test('a new Driver starts PENDING_ACTIVATION, with history and an event', async () => {
    const d = await driver();
    assert.equal((await row(d.profileId)).accountStatus, 'PENDING_ACTIVATION');
    assert.deepEqual(await codes(d.profileId), ['D1']);
    const [event] = await events(d.profileId);
    const payload = event.payload as Record<string, unknown>;
    assert.equal(payload.driverId, d.profileId);
    assert.equal(payload.toStatus, 'PENDING_ACTIVATION');
    assert.equal(event.status, 'PENDING');
    assert.ok((await reasons(d.user.id)).includes('DRIVER_ACCOUNT_INACTIVE'));
  });

  await test('invited Drivers exist without a User, which then has at most one', async () => {
    const [first, second] = [
      await prisma.driverProfile.create({ data: {} }),
      await prisma.driverProfile.create({ data: {} }),
    ];
    const state = (await DriverAccountReader.getAccountState(first.id))!;
    assert.deepEqual(
      [state.userId, state.userAccountStatus, state.accountGateOpen, state.accountStatus],
      [null, null, false, 'PENDING_ACTIVATION'],
    );
    await EligibilityService.observeDriverProfiles([first.id, second.id], 'MANUAL_CHECK');
    const d = await driver();
    await assert.rejects(
      prisma.driverProfile.update({ where: { id: second.id }, data: { userId: d.user.id } }),
    );
    const invited = await mkUser('DRIVER');
    await assert.rejects(prisma.driverProfile.create({ data: { userId: d.user.id } }));
    await prisma.driverProfile.update({ where: { id: first.id }, data: { userId: invited.id } });
    assert.equal(await DriverAccountReader.resolveDriverId(invited.id), first.id);
  });

  section('Registration review (ADR-008)');

  await test('only a permitted Admin completes a submitted registration, which activates', async () => {
    const { d, registrationId } = await submittedDriver();
    assert.equal((await row(d.profileId)).accountStatus, 'PENDING_ACTIVATION');
    assert.ok((await row(d.profileId)).profileLockedAt);

    const viewer = await mkUser('ADMIN');
    await grantAdminPermissions(viewer.id, ['admin:driver:view']);
    const path = `/driver-registrations/${registrationId}/complete`;
    mustBe(403, await call('PATCH', path, await tokenFor(viewer)));
    mustBe(403, await call('PATCH', path, d.token));

    mustBe(200, await call('PATCH', path, adminToken));
    const profile = await row(d.profileId);
    assert.deepEqual([profile.accountStatus, profile.statusSource], ['ACTIVE', 'SYSTEM']);
    assert.ok(profile.activatedAt);
    assert.deepEqual(await codes(d.profileId), ['D1', 'D2']);

    const changes = (await events(d.profileId, 'driver.registration.status.changed')).map(
      (event) => {
        const p = event.payload as Record<string, unknown>;
        return `${String(p.fromStatus)}>${String(p.toStatus)}`;
      },
    );
    assert.deepEqual(changes.sort(), [
      'REGISTRATION_PENDING>REGISTRATION_SUBMITTED',
      'REGISTRATION_SUBMITTED>REGISTRATION_COMPLETED',
      'null>REGISTRATION_PENDING',
    ]);
    const [audit] = await audits(registrationId);
    assert.deepEqual(
      [audit.permissionCode, audit.action, audit.actorUserId],
      ['admin:driver:registration-review', 'APPROVE', admin.id],
    );

    // Repeating the approval changes and records nothing.
    mustBe(200, await call('PATCH', path, adminToken));
    assert.equal((await audits(registrationId)).length, 1);
  });

  await test('a User still pending verification is activated when the User becomes ACTIVE', async () => {
    const { d, registrationId } = await submittedDriver('PENDING_VERIFICATION');
    await prisma.user.update({
      where: { id: d.user.id },
      data: { status: 'PENDING_VERIFICATION' },
    });
    const before = await prisma.user.findUniqueOrThrow({ where: { id: d.user.id } });
    mustBe(
      200,
      await call('PATCH', `/driver-registrations/${registrationId}/complete`, adminToken, {
        reason: 'Checked against the originals',
      }),
    );
    assert.equal(
      (await row(d.profileId)).accountStatus,
      before.status === 'ACTIVE' ? 'ACTIVE' : 'PENDING_ACTIVATION',
    );
    await prisma.user.update({ where: { id: d.user.id }, data: { status: 'ACTIVE' } });
    assert.equal((await row(d.profileId)).accountStatus, 'ACTIVE');
  });

  await test('the legal name is locked once the registration is submitted', async () => {
    const { d } = await submittedDriver();
    mustBe(
      409,
      await call('PATCH', '/profile/me', d.token, { firstName: 'Beatriz' }),
      'DRIVER_PROFILE_FIELD_LOCKED',
    );
    mustBe(200, await call('PATCH', '/profile/me', d.token, { firstName: 'Ana' }));
    const user = await prisma.user.findUniqueOrThrow({ where: { id: d.user.id } });
    assert.equal(user.firstName, 'Ana');
  });

  section('Administrator transitions');

  await test('suspend needs a reason, a current version and the permission', async () => {
    const d = await activeDriver();
    const version = (await row(d.profileId)).version;
    mustBe(
      422,
      await adminAction(d.profileId, 'suspend', { expectedVersion: version }),
      'DRIVER_STATUS_REASON_REQUIRED',
    );
    mustBe(
      409,
      await adminAction(d.profileId, 'suspend', {
        reasonCode: 'SAFETY_INCIDENT',
        expectedVersion: version + 7,
      }),
      'DRIVER_VERSION_CONFLICT',
    );
    const viewer = await mkUser('ADMIN');
    await grantAdminPermissions(viewer.id, ['admin:driver:view']);
    const body = { reasonCode: 'SAFETY_INCIDENT', expectedVersion: version };
    mustBe(403, await adminAction(d.profileId, 'suspend', body, await tokenFor(viewer)));
    mustBe(403, await adminAction(d.profileId, 'suspend', body, d.token));
    const operator = await mkUser('TVDE_OPERATOR');
    mustBe(403, await adminAction(d.profileId, 'suspend', body, await tokenFor(operator)));
    assert.equal((await row(d.profileId)).accountStatus, 'ACTIVE');
    mustBe(404, await adminAction(crypto.randomUUID(), 'suspend', body), 'DRIVER_NOT_FOUND');
  });

  await test('suspension takes the Driver offline, blocks eligibility and is reversible', async () => {
    const d = await activeDriver();
    await prisma.driverProfile.update({ where: { id: d.profileId }, data: { isAvailable: true } });
    const note = `confidential-${crypto.randomUUID()}`;
    mustBe(
      200,
      await adminAction(d.profileId, 'suspend', {
        reasonCode: 'FRAUD_SUSPECTED',
        note,
        expectedVersion: (await row(d.profileId)).version,
      }),
    );
    const suspended = await row(d.profileId);
    assert.deepEqual(
      [suspended.accountStatus, suspended.statusSource, suspended.isAvailable],
      ['SUSPENDED', 'ADMIN', false],
    );
    assert.ok((await reasons(d.user.id)).includes('DRIVER_ACCOUNT_INACTIVE'));
    const published = await events(d.profileId);
    assert.equal(published.length, 3);
    const trail = await audits(d.profileId);
    assert.equal(trail.length, 1);
    assert.equal(trail[0].permissionCode, 'admin:driver:suspend');
    const written = JSON.stringify(
      [published, trail, await history(d.profileId)],
      (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value),
    );
    assert.ok(!written.includes(note));

    // The same request again (a retry) changes nothing.
    const retry = await change(d.profileId, 'suspend');
    mustBe(200, retry);
    assert.equal(retry.body.data.outcome, 'UNCHANGED');
    assert.equal((await audits(d.profileId)).length, 1);

    mustBe(409, await self(d, 'deactivate'), 'DRIVER_ACCOUNT_STATUS_TRANSITION_INVALID');
    mustBe(409, await self(d, 'reactivate'), 'DRIVER_ACCOUNT_STATUS_TRANSITION_INVALID');

    // A suspended Driver can still read the account.
    const mine = await call('GET', '/drivers/me/account', d.token);
    mustBe(200, mine);
    assert.equal(mine.body.data.statusReasonCode, 'FRAUD_SUSPECTED');
    assert.equal(mine.body.data.accountGateOpen, false);
    assert.ok(!mine.text.includes(note));

    mustBe(200, await change(d.profileId, 'reactivate'));
    assert.equal((await row(d.profileId)).accountStatus, 'ACTIVE');
    assert.equal((await row(d.profileId)).isAvailable, false);
    assert.ok(!(await reasons(d.user.id)).includes('DRIVER_ACCOUNT_INACTIVE'));
    assert.deepEqual((await codes(d.profileId)).slice(2), ['D3', 'D4']);
  });

  await test('admin views are masked and history is paged and append-only', async () => {
    const d = await activeDriver();
    const view = await call('GET', `/admin/drivers/${d.profileId}/account`, adminToken);
    mustBe(200, view);
    assert.ok(!view.text.includes(d.user.email!), view.text);
    assert.ok(view.body.data.contact.emailMasked);
    const page = await call(
      'GET',
      `/admin/drivers/${d.profileId}/account/history?limit=1`,
      adminToken,
    );
    mustBe(200, page);
    assert.equal(page.body.data.items.length, 1);
    assert.equal(page.body.meta.total, 2);
    const [entry] = await history(d.profileId);
    await assert.rejects(
      prisma.driverAccountStatusHistory.update({
        where: { id: entry.id },
        data: { transitionCode: 'D9' },
      }),
    );
    await assert.rejects(prisma.driverAccountStatusHistory.delete({ where: { id: entry.id } }));
  });

  section('Self deactivation');

  await test('blocked by an active ride; then deactivate and reactivate', async () => {
    const d = await activeDriver();
    mustBe(422, await self(d, 'deactivate', false), 'IDEMPOTENCY_KEY_REQUIRED');
    const ride = await mkRide(d.profileId, 'DRIVER_ASSIGNED');
    const preview = await call('GET', '/drivers/me/account/deactivation-preview', d.token);
    mustBe(200, preview);
    assert.equal(preview.body.data.canDeactivate, false);
    mustBe(409, await self(d, 'deactivate'), 'DRIVER_DEACTIVATION_BLOCKED');
    mustBe(409, await change(d.profileId, 'deactivate'), 'DRIVER_DEACTIVATION_BLOCKED');
    assert.equal((await row(d.profileId)).accountStatus, 'ACTIVE');
    await endRide(ride.id);

    mustBe(200, await self(d, 'deactivate'));
    const closed = await row(d.profileId);
    assert.deepEqual([closed.accountStatus, closed.statusSource], ['DEACTIVATED', 'SELF']);
    assert.ok(closed.deactivatedAt);
    mustBe(403, await change(d.profileId, 'reactivate'), 'DRIVER_REACTIVATION_NOT_ALLOWED');
    mustBe(409, await change(d.profileId, 'suspend'), 'DRIVER_ACCOUNT_STATUS_TRANSITION_INVALID');
    await assert.rejects(
      DriverAccountReader.assertCapability(d.profileId, 'UPLOAD_DOCUMENT'),
      (err: { errorCode?: string; code?: string }) =>
        (err.errorCode ?? err.code) === 'DRIVER_ACCOUNT_DEACTIVATED',
    );

    mustBe(200, await self(d, 'reactivate'));
    assert.equal((await row(d.profileId)).accountStatus, 'ACTIVE');
    assert.deepEqual((await codes(d.profileId)).slice(2), ['D9', 'D11']);
  });

  await test('an administrator deactivation is theirs alone to lift', async () => {
    const d = await activeDriver();
    mustBe(200, await change(d.profileId, 'deactivate', 'COMPLIANCE_BREACH'));
    mustBe(403, await self(d, 'reactivate'), 'DRIVER_REACTIVATION_NOT_ALLOWED');
    mustBe(200, await change(d.profileId, 'reactivate'));
    assert.deepEqual((await codes(d.profileId)).slice(2), ['D10', 'D12']);
  });

  section('User status and role cascade');

  await test('a User suspension follows and is lifted with the User', async () => {
    const d = await activeDriver();
    await prisma.user.update({ where: { id: d.user.id }, data: { status: 'SUSPENDED' } });
    let profile = await row(d.profileId);
    assert.deepEqual([profile.accountStatus, profile.statusSource], ['SUSPENDED', 'USER_CASCADE']);
    assert.ok((await reasons(d.user.id)).includes('USER_ACCOUNT_INACTIVE'));
    mustBe(403, await change(d.profileId, 'reactivate'), 'DRIVER_REACTIVATION_NOT_ALLOWED');
    await prisma.user.update({ where: { id: d.user.id }, data: { status: 'ACTIVE' } });
    profile = await row(d.profileId);
    assert.equal(profile.accountStatus, 'ACTIVE');
    assert.deepEqual((await codes(d.profileId)).slice(2), ['D6', 'D7']);
  });

  await test('a User reactivation never lifts an administrator suspension', async () => {
    const d = await activeDriver();
    mustBe(200, await change(d.profileId, 'suspend', 'SAFETY_INCIDENT'));
    await prisma.user.update({ where: { id: d.user.id }, data: { status: 'SUSPENDED' } });
    await prisma.user.update({ where: { id: d.user.id }, data: { status: 'ACTIVE' } });
    const profile = await row(d.profileId);
    assert.deepEqual([profile.accountStatus, profile.statusSource], ['SUSPENDED', 'ADMIN']);
  });

  await test('revoking the DRIVER role deactivates; granting it again restores', async () => {
    const d = await activeDriver();
    const where = { userId: d.user.id, role: 'DRIVER' as const };
    await prisma.userRoleBinding.updateMany({ where, data: { revokedAt: new Date() } });
    const profile = await row(d.profileId);
    assert.deepEqual(
      [profile.accountStatus, profile.statusSource],
      ['DEACTIVATED', 'ROLE_REVOKED'],
    );
    await prisma.userRoleBinding.updateMany({ where, data: { revokedAt: null } });
    assert.equal((await row(d.profileId)).accountStatus, 'ACTIVE');
    assert.deepEqual((await codes(d.profileId)).slice(2), ['D13', 'D14']);
  });

  section('Capabilities');

  await test('a suspended Driver cannot start a ride, and one in progress is left alone', async () => {
    const d = await activeDriver();
    const running = await mkRide(d.profileId, 'IN_PROGRESS');
    mustBe(200, await change(d.profileId, 'suspend', 'SAFETY_INCIDENT'));
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: running.id } })).status,
      'IN_PROGRESS',
    );
    await DriverAccountReader.assertCapability(d.profileId, 'COMPLETE_IN_PROGRESS_RIDE');

    const other = await activeDriver();
    const waiting = await mkRide(other.profileId, 'DRIVER_ARRIVED');
    mustBe(200, await change(other.profileId, 'suspend', 'SAFETY_INCIDENT'));
    await assert.rejects(
      startRide({ driverUserId: other.user.id, rideId: waiting.id }),
      /suspended/,
    );
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: waiting.id } })).status,
      'DRIVER_ARRIVED',
    );
  });

  section('Erasure hooks');

  await test('anonymization waits for blockers, is complete, and can be repeated', async () => {
    const { d } = await submittedDriver();
    const ride = await mkRide(d.profileId, 'IN_PROGRESS');
    assert.ok((await DriverAccountService.findBlockers(d.user.id)).includes('ACTIVE_RIDE'));
    assert.equal((await DriverAccountService.anonymize(d.profileId)).anonymized, false);
    await endRide(ride.id);

    assert.equal((await DriverAccountService.anonymize(d.profileId)).anonymized, true);
    const erased = await row(d.profileId);
    assert.equal(erased.accountStatus, 'DELETED_ANONYMIZED');
    assert.deepEqual(
      [erased.nif, erased.dateOfBirth, erased.nationality, erased.imtDriverRegistrationNumber],
      [null, null, null, null],
    );
    assert.equal(await prisma.driverAddress.count({ where: { driverProfileId: d.profileId } }), 0);
    const version = erased.version;
    assert.equal((await DriverAccountService.anonymize(d.profileId)).anonymized, true);
    assert.equal((await row(d.profileId)).version, version);
    assert.equal((await codes(d.profileId)).at(-1), 'D16');
    mustBe(410, await change(d.profileId, 'reactivate'), 'DRIVER_ACCOUNT_ANONYMIZED');
  });

  server.close();
  process.exit(finish());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
