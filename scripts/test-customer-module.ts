import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import type { User as UserRow, UserRole } from '@prisma/client';
import prisma from '../src/config/db';
import redis from '../src/utils/redis-client';
import { config } from '../src/config';
import { createApp } from '../src/app';
import { ConfigProvider } from '../src/modules/settings/config.provider';
import { CustomerProvisioner } from '../src/modules/customer/customer.provisioner';
import { CustomerLifecycleService } from '../src/modules/customer/customer.lifecycle';
import { CustomerValidationService } from '../src/modules/customer/customer.validation-service';
import { grantAdminPermissions } from './helpers/admin-permissions';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/**
 * M5 - customer lifecycle, addresses, emergency contacts, preferences and the admin APIs.
 * Needs a throwaway local database with every migration applied and a local Redis.
 */

const RUN = crypto.randomBytes(4).toString('hex');
const userIds: string[] = [];
let counter = 0;
let requests = 0;
let passed = 0;
let base = '';

const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  await redis.flushdb();
  ConfigProvider.clearOverrides();
  ConfigProvider.setOverride('customers.emergency_contact.add_cooldown_seconds', 0);
  await body();
  passed += 1;
  console.log(`✓ ${name}`);
};

const makeUser = async (role: UserRole = 'CUSTOMER', data: Partial<User> = {}): Promise<User> => {
  counter += 1;
  const user = await prisma.user.create({
    data: {
      email: `m5-${RUN}-${counter}@deligo.test`,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `M5${RUN}${counter}`.toUpperCase(),
      ...data,
    },
  });
  userIds.push(user.id);
  return user;
};

const tokenFor = async (user: User): Promise<string> => {
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
      // An administrator's session is only accepted once its second factor has been checked.
      mfaVerifiedAt: new Date(),
    },
  });
  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
      sessionId: session.id,
      jti: crypto.randomUUID(),
      iatMs: Date.now(),
    },
    config.jwt.accessSecret,
    { expiresIn: '1h' },
  );
};

const customer = async (data: Partial<User> = {}) => {
  const user = await makeUser('CUSTOMER', { firstName: 'Ana', lastName: 'Silva', ...data });
  const customerId = await prisma.$transaction((tx) => CustomerProvisioner.provision(tx, user.id));
  return { user, customerId, token: await tokenFor(user) };
};

const admin = async (codes?: string[], role: 'ADMIN' | 'SUPER_ADMIN' = 'ADMIN') => {
  const user = await makeUser(role);
  if (role === 'ADMIN') await grantAdminPermissions(user.id, codes);
  return { user, token: await tokenFor(user) };
};

interface Result {
  status: number;
  code?: string;
  data: any;
  meta: any;
  raw: string;
  headers: Headers;
}

const call = async (
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<Result> => {
  requests += 1;
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      'x-forwarded-for': `10.${(requests >> 8) % 250}.${requests % 250}.9`,
      ...(token && { authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  const json = raw ? (JSON.parse(raw) as { code?: string; data?: unknown; meta?: unknown }) : {};
  return {
    status: res.status,
    code: json.code,
    data: json.data,
    meta: json.meta,
    raw,
    headers: res.headers,
  };
};

const expect = (result: Result, status: number, code?: string): Result => {
  assert.equal(
    `${result.status} ${code ? result.code : ''}`,
    `${status} ${code ?? ''}`,
    result.raw.slice(0, 400),
  );
  return result;
};

const profileOf = (userId: string) =>
  prisma.customerProfile.findUniqueOrThrow({ where: { userId } });

const openRide = (customerId: string) =>
  prisma.ride.create({
    data: {
      rideReference: `RIDE-M5-${crypto.randomBytes(6).toString('hex')}`,
      customerId,
      status: 'REQUESTED',
      pickupAddress: 'Praça do Comércio',
      pickupLatitude: 38.7075,
      pickupLongitude: -9.1364,
      dropoffAddress: 'Parque das Nações',
      dropoffLatitude: 38.7633,
      dropoffLongitude: -9.095,
      estimatedFare: 12,
    },
  });

const closeRide = (id: string) =>
  prisma.ride.update({ where: { id }, data: { status: 'CANCELLED' } });

const home = {
  labelType: 'HOME',
  formattedAddress: 'Rua Augusta 1, Lisboa',
  postalCode: '1100-048',
  latitude: 38.7089,
  longitude: -9.1366,
};
const favorite = (label: string, latitude = 38.72) => ({
  labelType: 'FAVORITE',
  label,
  formattedAddress: `Place ${label}`,
  latitude,
  longitude: -9.14,
});
const contact = (phoneNumber: string, extra: Record<string, unknown> = {}) => ({
  fullName: 'Rita Costa',
  phoneNumber,
  relationship: 'FRIEND',
  attestation: true,
  ...extra,
});

async function run(): Promise<void> {
  await test('a Customer is provisioned when the role is bound, once', async () => {
    const driver = await makeUser('DRIVER', { firstName: 'Rui', preferredLanguage: 'PT' });
    assert.equal(await prisma.customerProfile.count({ where: { userId: driver.id } }), 0);
    await prisma.userRoleBinding.create({
      data: { userId: driver.id, role: 'CUSTOMER', grantSource: 'ADMIN_ASSIGNMENT' },
    });
    const row = await profileOf(driver.id);
    assert.equal(row.accountStatus, 'ACTIVE');
    assert.equal(row.firstName, 'Rui');
    assert.match(row.customerReference, /^C-[0-9A-F]{8}$/);
    const preference = await prisma.customerPreference.findUniqueOrThrow({
      where: { customerId: row.id },
    });
    assert.equal(preference.language, 'PT_PT');

    const again = await prisma.$transaction((tx) => CustomerProvisioner.provision(tx, driver.id));
    assert.equal(again, row.id);

    const switched = await makeUser('DRIVER');
    await prisma.user.update({ where: { id: switched.id }, data: { role: 'CUSTOMER' } });
    assert.equal((await profileOf(switched.id)).accountStatus, 'ACTIVE');
  });

  await test('the User status and the role cascade onto the Customer', async () => {
    const { user } = await customer();
    const setUser = (status: User['status']) =>
      prisma.user.update({ where: { id: user.id }, data: { status } });
    const state = async () => {
      const row = await profileOf(user.id);
      return `${row.accountStatus}/${row.statusSource}`;
    };
    await setUser('SUSPENDED');
    assert.equal(await state(), 'SUSPENDED/USER_CASCADE');
    await setUser('ACTIVE');
    assert.equal(await state(), 'ACTIVE/SYSTEM');

    // A status an administrator set stands through a User suspension and reactivation.
    await prisma.customerProfile.update({
      where: { userId: user.id },
      data: { accountStatus: 'SUSPENDED', statusSource: 'ADMIN' },
    });
    await setUser('SUSPENDED');
    await setUser('ACTIVE');
    assert.equal(await state(), 'SUSPENDED/ADMIN');

    const other = await customer();
    const binding = { userId_role: { userId: other.user.id, role: 'CUSTOMER' as const } };
    await prisma.userRoleBinding.update({ where: binding, data: { revokedAt: new Date() } });
    assert.equal((await profileOf(other.user.id)).statusSource, 'ROLE_REVOKED');
    await prisma.userRoleBinding.update({ where: binding, data: { revokedAt: null } });
    assert.equal((await profileOf(other.user.id)).accountStatus, 'ACTIVE');
  });

  await test('own profile: read, rename with a version, readiness', async () => {
    const { user, customerId, token } = await customer();
    const me = expect(await call('GET', '/customers/me', token), 200);
    assert.equal(me.data.customerId, customerId);
    assert.equal(me.data.accountStatus, 'ACTIVE');

    const patched = expect(
      await call('PATCH', '/customers/me', token, { firstName: ' Beatriz ', version: 0 }),
      200,
    );
    assert.equal(patched.data.firstName, 'Beatriz');
    assert.equal(patched.data.version, 1);
    const account = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.equal(account.firstName, 'Beatriz');

    expect(
      await call('PATCH', '/customers/me', token, { firstName: 'Old', version: 0 }),
      409,
      'CUSTOMER_VERSION_CONFLICT',
    );
    for (const body of [
      { firstName: 'R2D2', version: 1 },
      { firstName: 'Ana', version: 1, accountStatus: 'ACTIVE' },
    ]) {
      const bad = await call('PATCH', '/customers/me', token, body);
      expect(bad, 422, 'CUSTOMER_PROFILE_INVALID');
      assert.ok(!bad.raw.includes('R2D2'), 'a rejected value is not echoed');
    }

    const readiness = expect(await call('GET', '/customers/me/readiness', token), 200);
    assert.deepEqual(readiness.data.reasons, ['PHONE_NOT_VERIFIED']);

    expect(await call('GET', '/customers/me'), 401);
    const driver = await makeUser('DRIVER');
    expect(await call('GET', '/customers/me', await tokenFor(driver)), 403, 'RBAC_ROLE_FORBIDDEN');
  });

  await test('saved addresses: rules, default, ownership and limit', async () => {
    const { token } = await customer();
    const first = expect(await call('POST', '/customers/me/addresses', token, home), 201);
    assert.equal(first.data.isDefault, false);
    const id = first.data.addressId as string;

    const add = (body: unknown) => call('POST', '/customers/me/addresses', token, body);
    expect(await add(home), 409, 'CUSTOMER_ADDRESS_LABEL_CONFLICT');
    expect(await add({ ...favorite('a'), label: undefined }), 422, 'CUSTOMER_PROFILE_INVALID');
    expect(
      await add({ ...favorite('a'), latitude: 48.85, longitude: 2.35 }),
      422,
      'CUSTOMER_ADDRESS_OUTSIDE_SUPPORTED_REGION',
    );
    expect(
      await add({ ...favorite('a'), latitude: 200 }),
      422,
      'CUSTOMER_ADDRESS_INVALID_COORDINATES',
    );
    expect(
      await add({ ...favorite('a'), postalCode: '1000' }),
      422,
      'CUSTOMER_ADDRESS_POSTAL_CODE_INVALID',
    );
    const gym = expect(await add({ ...favorite('gym'), makeDefault: true }), 201);
    assert.equal(gym.data.isDefault, true);
    expect(await add(favorite('gym')), 409, 'CUSTOMER_ADDRESS_DUPLICATE');

    const moved = expect(
      await call('POST', `/customers/me/addresses/${id}/default`, token, {}),
      200,
    );
    assert.equal(moved.data.isDefault, true);
    const list = expect(await call('GET', '/customers/me/addresses', token), 200);
    assert.equal(list.data.filter((a: { isDefault: boolean }) => a.isDefault).length, 1);

    const edited = expect(
      await call('PATCH', `/customers/me/addresses/${id}`, token, { additionalInfo: '2.º Dto' }),
      200,
    );
    assert.equal(edited.data.additionalInfo, '2.º Dto');

    const stranger = await customer();
    for (const [method, body] of [['GET'], ['PATCH', { locality: 'X' }], ['DELETE']] as const) {
      expect(
        await call(method, `/customers/me/addresses/${id}`, stranger.token, body),
        404,
        'CUSTOMER_ADDRESS_NOT_FOUND',
      );
    }

    ConfigProvider.setOverride('customers.address.max_count', 2);
    expect(await add(favorite('work', 38.73)), 409, 'CUSTOMER_ADDRESS_LIMIT_REACHED');
    expect(await call('DELETE', `/customers/me/addresses/${id}`, token), 204);
    expect(await add(favorite('work', 38.73)), 201);
  });

  await test('emergency contacts are encrypted, limited and kept to one primary', async () => {
    const own = '+351912000111';
    const { user, customerId, token } = await customer({ phone: own, isPhoneVerified: true });
    const add = (body: unknown) => call('POST', '/customers/me/emergency-contacts', token, body);

    expect(
      await add(contact('912345678', { attestation: false })),
      422,
      'CUSTOMER_EMERGENCY_CONTACT_ATTESTATION_REQUIRED',
    );
    expect(await add(contact('12345')), 422, 'CUSTOMER_EMERGENCY_CONTACT_INVALID_PHONE');
    expect(await add(contact(own)), 422, 'CUSTOMER_EMERGENCY_CONTACT_SELF_NUMBER');

    const one = expect(await add(contact('912 345 678')), 201);
    assert.equal(one.data.phoneNumber, '+351912345678');
    assert.equal(one.data.isPrimary, true);
    const stored = await prisma.emergencyContact.findUniqueOrThrow({
      where: { id: one.data.contactId },
    });
    assert.equal(stored.phoneNumber, null);
    assert.equal(stored.phoneLast4, '5678');
    assert.ok(!stored.phoneNumberEncrypted?.includes('912345678'));
    expect(await add(contact('+351912345678')), 409, 'CUSTOMER_EMERGENCY_CONTACT_DUPLICATE');

    const two = expect(await add(contact('923456789', { isPrimary: true })), 201);
    expect(await add(contact('934567890')), 201);
    expect(await add(contact('961234567')), 409, 'CUSTOMER_EMERGENCY_CONTACT_LIMIT_REACHED');
    assert.equal(await prisma.emergencyContact.count({ where: { customerId, isPrimary: true } }), 1);

    expect(
      await call('POST', `/customers/me/emergency-contacts/${one.data.contactId}/primary`, token),
      200,
    );
    expect(
      await call('PATCH', `/customers/me/emergency-contacts/${two.data.contactId}`, token, {
        phoneNumber: '961234567',
      }),
      422,
      'CUSTOMER_EMERGENCY_CONTACT_ATTESTATION_REQUIRED',
    );

    const stranger = await customer();
    expect(
      await call(
        'DELETE',
        `/customers/me/emergency-contacts/${one.data.contactId}`,
        stranger.token,
      ),
      404,
      'CUSTOMER_EMERGENCY_CONTACT_NOT_FOUND',
    );

    // Deleting down to one contact makes that one primary.
    const all = expect(await call('GET', '/customers/me/emergency-contacts', token), 200);
    for (const row of all.data.slice(0, 2)) {
      expect(await call('DELETE', `/customers/me/emergency-contacts/${row.contactId}`, token), 204);
    }
    const last = await prisma.emergencyContact.findMany({ where: { userId: user.id } });
    assert.equal(last.length, 1);
    assert.equal(last[0].isPrimary, true);
  });

  await test('legacy contacts are listed, encrypted on edit and readable on the old route', async () => {
    const { user, token } = await customer();
    expect(
      await call('POST', '/support/emergency-contacts', token, {
        name: 'Old Contact',
        phoneNumber: '+351912345678',
        relation: 'Mother',
      }),
      201,
    );
    const listed = expect(await call('GET', '/customers/me/emergency-contacts', token), 200);
    assert.equal(listed.data[0].phoneNumber, '+351912345678');
    expect(
      await call('POST', '/customers/me/emergency-contacts', token, contact('912345678')),
      409,
      'CUSTOMER_EMERGENCY_CONTACT_DUPLICATE',
    );
    expect(
      await call('PATCH', `/customers/me/emergency-contacts/${listed.data[0].contactId}`, token, {
        relationship: 'PARENT',
      }),
      200,
    );
    const stored = await prisma.emergencyContact.findFirstOrThrow({ where: { userId: user.id } });
    assert.equal(stored.phoneNumber, null);
    const legacy = expect(await call('GET', '/support/emergency-contacts', token), 200);
    assert.equal(legacy.data.contacts[0].phoneNumber, '+351912345678');
  });

  await test('adding contacts has a cooldown with Retry-After', async () => {
    const { token } = await customer();
    ConfigProvider.setOverride('customers.emergency_contact.add_cooldown_seconds', 60);
    const add = (number: string) =>
      call('POST', '/customers/me/emergency-contacts', token, contact(number));
    expect(await add('912345678'), 201);
    const limited = expect(await add('923456789'), 429, 'CUSTOMER_EMERGENCY_CONTACT_RATE_LIMITED');
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
  });

  await test('preferences: language follows the account, accessibility needs consent', async () => {
    const { user, token } = await customer();
    const initial = expect(await call('GET', '/customers/me/preferences', token), 200);
    assert.equal(initial.data.language, 'en');
    const patch = (body: unknown) => call('PATCH', '/customers/me/preferences', token, body);
    const saved = expect(
      await patch({ language: 'pt-PT', receiptDelivery: 'IN_APP_ONLY', version: 0 }),
      200,
    );
    assert.equal(saved.data.language, 'pt-PT');
    assert.equal(saved.data.version, 1);
    const account = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.equal(account.preferredLanguage, 'PT');

    expect(await patch({ language: 'fr' }), 422, 'CUSTOMER_LANGUAGE_UNSUPPORTED');
    expect(await patch({ marketing: true }), 422, 'CUSTOMER_PREFERENCE_INVALID');
    expect(await patch({ version: 0, defaultRideInstructions: 'x' }), 409);
    expect(
      await patch({ accessibilityNeeds: ['WHEELCHAIR_USER'] }),
      403,
      'CUSTOMER_ACCESSIBILITY_CONSENT_REQUIRED',
    );
    expect(await patch({ accessibilityNeeds: [] }), 200);

    expect(await call('PATCH', '/profile/me', token, { preferredLanguage: 'EN' }), 200);
    const after = expect(await call('GET', '/customers/me/preferences', token), 200);
    assert.equal(after.data.language, 'en');
  });

  await test('a suspended Customer may read, but not write, book or rate', async () => {
    const { user, customerId, token } = await customer();
    await prisma.customerProfile.update({
      where: { id: customerId },
      data: { accountStatus: 'SUSPENDED', statusSource: 'ADMIN' },
    });
    expect(await call('GET', '/customers/me', token), 200);
    expect(await call('GET', '/customers/me/addresses', token), 200);
    expect(await call('POST', '/customers/me/addresses', token, home), 403, 'CUSTOMER_NOT_ACTIVE');
    for (const path of ['/rides', '/rides/request', '/rides/estimate', '/rides/search']) {
      expect(await call('POST', path, token, {}), 403, 'CUSTOMER_NOT_ACTIVE');
    }
    expect(await call('POST', '/rides/recurring', token, {}), 403, 'CUSTOMER_NOT_ACTIVE');
    expect(await call('POST', '/reviews', token, {}), 403, 'CUSTOMER_NOT_ACTIVE');
    const ticket = await call('POST', '/support/tickets', token, {});
    assert.notEqual(ticket.code, 'CUSTOMER_NOT_ACTIVE');

    assert.equal(
      (await CustomerValidationService.validate({ customerId, operation: 'CANCEL_OWN_RIDE' }))
        .allowed,
      true,
    );
    await assert.rejects(
      prisma.$transaction((tx) => CustomerValidationService.validateForBooking(tx, customerId)),
      { code: 'CUSTOMER_NOT_ACTIVE' },
    );
    await prisma.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });
    const denied = await CustomerValidationService.validate({
      customerId,
      operation: 'VIEW_OWN_HISTORY',
    });
    assert.equal(denied.reasonCode, 'CUSTOMER_USER_NOT_ACTIVE');
  });

  await test('self deactivation is gated, blocked by an open ride and reversible', async () => {
    const { customerId, token } = await customer();
    const deactivate = () =>
      call('POST', '/customers/me/deactivate', token, { version: 0, reasonCode: 'OTHER' });
    expect(await deactivate(), 403, 'CUSTOMER_DEACTIVATION_UNAVAILABLE');

    ConfigProvider.setOverride('customers.self_deactivation.enabled', true);
    const ride = await openRide(customerId);
    const check = expect(await call('GET', '/customers/me/deactivation-check', token), 200);
    assert.equal(check.data.canDeactivate, false);
    assert.equal(check.data.obligations[0].code, 'ACTIVE_RIDE');
    const blocked = expect(await deactivate(), 409, 'CUSTOMER_DEACTIVATION_BLOCKED');
    assert.ok(blocked.raw.includes('ACTIVE_RIDE'));

    await closeRide(ride.id);
    const done = expect(await deactivate(), 200);
    assert.equal(done.data.accountStatus, 'DEACTIVATED');
    expect(await call('GET', '/customers/me', token), 200);
    expect(await call('POST', '/customers/me/addresses', token, home), 403, 'CUSTOMER_NOT_ACTIVE');

    const back = expect(
      await call('POST', '/customers/me/reactivate', token, { version: done.data.version }),
      200,
    );
    assert.equal(back.data.accountStatus, 'ACTIVE');

    await prisma.customerProfile.update({
      where: { id: customerId },
      data: { accountStatus: 'DEACTIVATED', statusSource: 'ADMIN' },
    });
    expect(
      await call('POST', '/customers/me/reactivate', token, { version: back.data.version }),
      403,
      'CUSTOMER_REACTIVATION_NOT_ALLOWED',
    );
  });

  await test('admin lists and details are masked and need their code', async () => {
    const target = await customer({ phone: '+351913999123', isPhoneVerified: true });
    const contactAdded = await call(
      'POST',
      '/customers/me/emergency-contacts',
      target.token,
      contact('912345678'),
    );
    expect(contactAdded, 201);
    expect(await call('POST', '/customers/me/addresses', target.token, home), 201);

    const nobody = await admin([]);
    expect(await call('GET', '/admin/customers', nobody.token), 403, 'RBAC_PERMISSION_DENIED');
    expect(await call('GET', '/admin/customers', target.token), 403);

    const viewer = await admin(['admin:customer:view']);
    const list = expect(
      await call('GET', `/admin/customers?q=${target.user.id}`, viewer.token),
      200,
    );
    assert.equal(list.meta.total, 1);
    assert.equal(list.data[0].displayName, 'Ana S.');
    assert.equal(list.data[0].contact.phoneMasked, '+351 9******123');

    const detail = expect(
      await call('GET', `/admin/customers/${target.customerId}`, viewer.token),
      200,
    );
    assert.deepEqual(detail.data.emergencyContacts, { count: 1, lastDigits: ['5678'] });
    for (const secret of [target.user.email!, '913999123', '912345678', 'Rua Augusta']) {
      assert.ok(!list.raw.includes(secret), secret);
      assert.ok(!detail.raw.includes(secret), secret);
    }

    const pii = `/admin/customers/${target.customerId}/pii`;
    expect(await call('GET', `${pii}?reason=ticket`, viewer.token), 403);
    const reader = await admin(['admin:customer:view-pii']);
    expect(await call('GET', pii, reader.token), 422);
    const shown = expect(await call('GET', `${pii}?reason=support+case+17`, reader.token), 200);
    assert.equal(shown.data.phone, '+351913999123');
    assert.ok(!shown.raw.includes('912345678'), 'emergency numbers are never in the admin view');
    assert.equal(
      await prisma.adminAuditLog.count({
        where: { eventType: 'admin.customer.pii.viewed', resourceId: target.customerId },
      }),
      1,
    );
  });

  await test('admin status changes: versioned, audited, never on oneself', async () => {
    const target = await customer();
    const operator = await admin();
    const act = (action: string, version: number, id = target.customerId, token = operator.token) =>
      call('POST', `/admin/customers/${id}/${action}`, token, {
        reasonCode: 'POLICY_BREACH',
        version,
      });

    const limited = await admin(['admin:customer:view']);
    expect(await act('suspend', 0, target.customerId, limited.token), 403);
    expect(await act('suspend', 7), 409, 'CUSTOMER_VERSION_CONFLICT');
    const suspended = expect(await act('suspend', 0), 200);
    assert.equal(suspended.data.accountStatus, 'SUSPENDED');
    assert.equal(suspended.data.statusSource, 'ADMIN');
    expect(await act('suspend', 1), 409, 'CUSTOMER_STATUS_TRANSITION_INVALID');
    expect(await act('reactivate', 1), 200);

    const ride = await openRide(target.customerId);
    expect(await act('deactivate', 2), 409, 'CUSTOMER_DEACTIVATION_BLOCKED');
    await closeRide(ride.id);
    expect(await act('deactivate', 2), 200);
    expect(await act('reactivate', 3), 200);

    await prisma.user.update({ where: { id: target.user.id }, data: { status: 'SUSPENDED' } });
    expect(await act('reactivate', 5), 403, 'CUSTOMER_REACTIVATION_NOT_ALLOWED');

    const ownId = await prisma.$transaction((tx) =>
      CustomerProvisioner.provision(tx, operator.user.id),
    );
    expect(await act('suspend', 0, ownId), 403, 'CUSTOMER_SELF_ACTION_FORBIDDEN');
    expect(await act('suspend', 0, crypto.randomUUID()), 404, 'CUSTOMER_NOT_FOUND');

    const audit = await prisma.adminAuditLog.findMany({
      where: { resourceId: target.customerId },
      orderBy: { recordedAt: 'asc' },
    });
    assert.deepEqual(
      audit.map((row) => row.eventType),
      ['suspended', 'reactivated', 'deactivated', 'reactivated'].map((e) => `admin.customer.${e}`),
    );
  });

  await test('anonymization waits for blockers, then erases the personal data', async () => {
    const { user, customerId, token } = await customer();
    expect(await call('POST', '/customers/me/addresses', token, home), 201);
    expect(await call('POST', '/customers/me/emergency-contacts', token, contact('912345678')), 201);
    const wallet = await prisma.wallet.upsert({
      where: { userId: user.id },
      create: { userId: user.id, balance: 5 },
      update: { balance: 5 },
    });
    assert.deepEqual(await CustomerLifecycleService.findBlockers(user.id), [
      'WALLET_BALANCE_NONZERO',
    ]);
    assert.equal((await CustomerLifecycleService.anonymize(customerId)).anonymized, false);
    assert.equal((await profileOf(user.id)).firstName, 'Ana');

    await prisma.wallet.update({ where: { id: wallet.id }, data: { balance: 0 } });
    assert.equal((await CustomerLifecycleService.anonymize(customerId)).anonymized, true);
    assert.equal((await CustomerLifecycleService.anonymize(customerId)).anonymized, true);
    const row = await profileOf(user.id);
    assert.equal(row.accountStatus, 'DELETED_ANONYMIZED');
    assert.equal(row.firstName, null);
    assert.ok(row.anonymizedAt);
    assert.equal(await prisma.customerAddress.count({ where: { customerId } }), 0);
    assert.equal(await prisma.emergencyContact.count({ where: { userId: user.id } }), 0);
    assert.equal(await prisma.customerPreference.count({ where: { customerId } }), 0);
    expect(await call('GET', '/customers/me', token), 410, 'CUSTOMER_ANONYMIZED');
    await assert.rejects(
      prisma.$transaction((tx) => CustomerProvisioner.provision(tx, user.id)),
      { code: 'CUSTOMER_ANONYMIZED' },
    );
  });
}

const cleanup = async (): Promise<void> => {
  const profiles = await prisma.customerProfile.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
  });
  const customerId = { in: profiles.map((row) => row.id) };
  await prisma.ride.deleteMany({ where: { customerId } });
  await prisma.customerAddress.deleteMany({ where: { customerId } });
  await prisma.emergencyContact.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.userPermission.deleteMany({ where: { userId: { in: userIds } } });
  // Accounts named in the immutable audit log stay; the database is thrown away.
  for (const id of userIds) {
    await prisma.user.delete({ where: { id } }).catch(() => undefined);
  }
};

async function main(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run();
    console.log(`\n${passed} customer module tests passed`);
  } finally {
    ConfigProvider.clearOverrides();
    await cleanup();
    await redis.flushdb();
    server.close();
    redis.disconnect();
    await prisma.$disconnect();
  }
}

main()
  .then(() => process.exit(0))
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
