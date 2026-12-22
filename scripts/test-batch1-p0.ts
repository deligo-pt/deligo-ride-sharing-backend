/**
 * The Batch 1 P0 gaps, end to end: administrator MFA, step-up and session limits; neutral Driver and
 * Operator signup; the Argon2id upgrade on sign-in; audit entries for administrator actions; status
 * events; and the legacy contact and address routes writing through the Customer module.
 *
 * Needs a LOCAL database and Redis, NODE_ENV=development and applied migrations.
 * Run with `pnpm run test:batch1-p0`. Nothing leaves the machine.
 */
import { network } from './helpers/local-only-env';
import './helpers/with-admin-mfa';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcrypt';
import type { UserRole } from '@prisma/client';
import { createApp } from '../src/app';
import { config } from '../src/config';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { totpCode, totpStep } from '../src/utils/totp';
import { KycService } from '../src/modules/kyc/kyc.service';
import { UserService } from '../src/modules/user/user.service';
import { asAdmin } from './helpers/admin-actor';
import { mkDriver, runner } from './helpers/kyc-fixtures';

const RUN = crypto.randomBytes(4).toString('hex');
const PASSWORD = 'Str0ng!Passw0rd';
const GOOD_OTP = '123456';
let counter = 0;
const newEmail = (tag: string): string => `p0.${RUN}.${tag}.${++counter}@deligo.test`;

const { test, section, finish } = runner();

// ---------------------------------------------------------------------------- HTTP

let base = '';

interface Result {
  status: number;
  body: { code?: string; message?: string; data?: any };
}

const call = async (
  method: string,
  route: string,
  options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Result> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  const response = await fetch(`${base}${route}`, {
    method,
    headers: {
      'x-client-platform': 'mobile',
      ...(options.body !== undefined && { 'content-type': 'application/json' }),
      ...(options.token && { authorization: `Bearer ${options.token}` }),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return { status: response.status, body: (await response.json()) as Result['body'] };
};

const expect = (result: Result, status: number, label: string): any => {
  assert.equal(result.status, status, `${label}: ${result.status} ${JSON.stringify(result.body)}`);
  return result.body.data;
};

// ---------------------------------------------------------------------------- fixtures

const mkAccount = async (role: UserRole): Promise<{ id: string; email: string }> => {
  const email = newEmail(role.toLowerCase());
  const user = await prisma.user.create({
    data: {
      email,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P0${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
      account: {
        create: {
          provider: 'CREDENTIALS',
          providerAccountId: crypto.randomUUID(),
          email,
          passwordHash: await bcrypt.hash(PASSWORD, 4),
        },
      },
    },
  });
  return { id: user.id, email };
};

const passwordLogin = (route: string, email: string, password = PASSWORD): Promise<Result> =>
  call('POST', route, { body: { email, password, rememberMe: true } });

/** Lets the same authenticator be used again within one 30 second step. Replay has its own test. */
const forgetUsedStep = (userId: string) =>
  prisma.mfaCredential.updateMany({ where: { userId }, data: { lastUsedStep: null } });

interface Admin {
  id: string;
  email: string;
  secret: string;
  recoveryCodes: string[];
}

/** Creates an administrator and enrols the authenticator through the API, as a person would. */
const enrolledAdmin = async (role: 'ADMIN' | 'SUPER_ADMIN'): Promise<Admin> => {
  const account = await mkAccount(role);
  const first = expect(await passwordLogin('/auth/admin/login', account.email), 200, 'login');
  const token = first.mfaEnrollmentToken as string;
  const setup = expect(
    await call('POST', '/security/mfa/setup', { body: { mfaEnrollmentToken: token } }),
    200,
    'setup',
  );
  const verified = expect(
    await call('POST', '/security/mfa/verify', {
      body: { mfaEnrollmentToken: token, code: totpCode(setup.secret, totpStep()) },
    }),
    200,
    'verify',
  );
  return { ...account, secret: setup.secret, recoveryCodes: verified.recoveryCodes };
};

const signInAdmin = async (
  admin: Admin,
): Promise<{ accessToken: string; refreshToken: string }> => {
  await forgetUsedStep(admin.id);
  const first = expect(await passwordLogin('/auth/admin/login', admin.email), 200, 'login');
  const data = expect(
    await call('POST', '/auth/login/mfa', {
      body: {
        mfaChallengeToken: first.mfaChallengeToken,
        code: totpCode(admin.secret, totpStep()),
      },
    }),
    200,
    'mfa',
  );
  return data.tokens;
};

const latestSession = (userId: string) =>
  prisma.session.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: 'desc' } });

const auditOf = (targetUserId: string, eventType: string) =>
  prisma.adminAuditLog.findMany({ where: { targetUserId, eventType } });

// ---------------------------------------------------------------------------- tests

async function mfaTests(): Promise<void> {
  section('Administrator MFA');
  let admin!: Admin;

  await test('a password alone gives an enrolment token, never a session', async () => {
    const account = await mkAccount('ADMIN');
    const data = expect(await passwordLogin('/auth/admin/login', account.email), 200, 'login');
    assert.equal(data.enrollmentRequired, true);
    assert.equal(data.tokens, undefined);
    assert.equal(await prisma.session.count({ where: { userId: account.id } }), 0);
    // The enrolment token is not an access token.
    const misuse = await call('GET', '/profile/me', { token: data.mfaEnrollmentToken });
    assert.equal(misuse.status, 401);
  });

  await test('enrolment activates the factor, returns recovery codes and is audited', async () => {
    admin = await enrolledAdmin('ADMIN');
    assert.equal(admin.recoveryCodes.length, 10);
    const credential = await prisma.mfaCredential.findFirstOrThrow({
      where: { userId: admin.id, status: 'ACTIVE' },
    });
    assert.ok(!credential.secretEncrypted.includes(admin.secret), 'the secret is encrypted');
    assert.equal((await auditOf(admin.id, 'auth.mfa.enabled')).length, 1);
    assert.equal(
      await prisma.outboxEvent.count({
        where: { eventName: 'auth.mfa.changed', aggregateId: admin.id },
      }),
      1,
    );
  });

  await test('a wrong code is refused, and a used code cannot be used again', async () => {
    await forgetUsedStep(admin.id);
    const code = totpCode(admin.secret, totpStep());
    const challenge = async (): Promise<string> =>
      expect(await passwordLogin('/auth/admin/login', admin.email), 200, 'login').mfaChallengeToken;

    const wrong = await call('POST', '/auth/login/mfa', {
      body: { mfaChallengeToken: await challenge(), code: code === '000000' ? '111111' : '000000' },
    });
    expect(wrong, 401, 'wrong code');
    assert.equal(wrong.body.code, 'AUTH_MFA_INVALID');

    expect(
      await call('POST', '/auth/login/mfa', {
        body: { mfaChallengeToken: await challenge(), code },
      }),
      200,
      'right code',
    );
    expect(
      await call('POST', '/auth/login/mfa', {
        body: { mfaChallengeToken: await challenge(), code },
      }),
      401,
      'replayed code',
    );
  });

  await test('a recovery code works once', async () => {
    const use = async (): Promise<Result> => {
      const first = expect(await passwordLogin('/auth/admin/login', admin.email), 200, 'login');
      return call('POST', '/auth/login/mfa', {
        body: {
          mfaChallengeToken: first.mfaChallengeToken,
          recoveryCode: admin.recoveryCodes[0],
        },
      });
    };
    expect(await use(), 200, 'first use');
    expect(await use(), 401, 'second use');
  });

  await test('codes are limited per account, across challenges', async () => {
    const target = await enrolledAdmin('ADMIN');
    const statuses: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      const first = expect(await passwordLogin('/auth/admin/login', target.email), 200, 'login');
      const result = await call('POST', '/auth/login/mfa', {
        body: { mfaChallengeToken: first.mfaChallengeToken, recoveryCode: 'AAAA-AAAA-AAAA-AAAA' },
      });
      statuses.push(result.status);
    }
    assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429, 429]);
  });

  section('Administrator sessions');

  await test('rememberMe does not extend an administrator session', async () => {
    await signInAdmin(admin);
    const session = await latestSession(admin.id);
    assert.ok(session.mfaVerifiedAt);
    assert.ok(session.expiresAt.getTime() <= Date.now() + config.security.adminSessionAbsoluteMs);
  });

  for (const [name, data] of [
    [
      'idle',
      () => ({
        lastActiveAt: new Date(Date.now() - config.security.adminSessionIdleTimeoutMs - 60_000),
      }),
    ],
    [
      'too old',
      () => ({
        authenticatedAt: new Date(Date.now() - config.security.adminSessionAbsoluteMs - 60_000),
      }),
    ],
    ['without a second factor', () => ({ mfaVerifiedAt: null })],
  ] as const) {
    await test(`a session that is ${name} is refused, and cannot be refreshed`, async () => {
      const tokens = await signInAdmin(admin);
      expect(await call('GET', '/profile/me', { token: tokens.accessToken }), 200, 'fresh');
      const session = await latestSession(admin.id);
      await prisma.session.update({ where: { id: session.id }, data: data() });
      expect(await call('GET', '/profile/me', { token: tokens.accessToken }), 401, 'access');
      const refreshed = await call('POST', '/auth/refresh', {
        body: { refreshToken: tokens.refreshToken },
      });
      assert.ok([401, 403].includes(refreshed.status), `refresh: ${refreshed.status}`);
    });
  }

  section('Step-up and administrator creation');

  await test('creating an administrator needs step-up and a reason, and is audited', async () => {
    assert.equal(config.security.adminStepUpEnforced, true);
    const boss = await enrolledAdmin('SUPER_ADMIN');
    const tokens = await signInAdmin(boss);
    const email = newEmail('invited');
    const body = {
      firstName: 'New',
      lastName: 'Admin',
      email,
      role: 'ADMIN',
      reason: 'Joining the support team',
    };
    const create = (headers?: Record<string, string>, payload: unknown = body) =>
      call('POST', '/auth/admin/create', { token: tokens.accessToken, body: payload, headers });

    const without = await create();
    expect(without, 403, 'no proof');
    assert.equal(without.body.code, 'AUTH_STEP_UP_REQUIRED');

    await forgetUsedStep(boss.id);
    const proof = expect(
      await call('POST', '/auth/step-up', {
        token: tokens.accessToken,
        body: { scope: 'ADMIN_PERMISSION_CHANGE', code: totpCode(boss.secret, totpStep()) },
      }),
      200,
      'step-up',
    );
    const headers = { 'x-step-up-token': proof.stepUpToken as string };
    const withoutReason = { ...body, reason: undefined };
    assert.ok([400, 422].includes((await create(headers, withoutReason)).status));

    const created = expect(await create(headers), 201, 'create');
    const [entry] = await auditOf(created.user.id, 'admin.account.created');
    assert.equal(entry?.actorUserId, boss.id);
    assert.equal(entry?.permissionCode, 'admin:user:create-admin');
    assert.equal(entry?.reason, body.reason);
    assert.equal(entry?.stepUpScope, 'ADMIN_PERMISSION_CHANGE');
  });
}

async function signupTests(): Promise<void> {
  section('Driver and Operator signup do not reveal whether an address is registered');

  for (const kind of ['driver', 'operator'] as const) {
    await test(`${kind}: a used and an unused address answer the same way`, async () => {
      const taken = await mkAccount('DRIVER');
      const signup = (email: string): Promise<Result> =>
        call('POST', `/auth/${kind}/signup`, { body: { email, password: PASSWORD } });
      const fresh = await signup(newEmail(`fresh-${kind}`));
      const used = await signup(taken.email);
      assert.equal(used.status, fresh.status);
      assert.equal(used.body.message, fresh.body.message);
      const shape = (data: any): string => JSON.stringify(Object.keys(data).sort());
      assert.equal(shape(used.body.data), shape(fresh.body.data));

      const sessionId = used.body.data.authSessionId ?? used.body.data.result?.authSessionId;
      assert.ok(sessionId, 'an authSessionId is returned either way');
      const verify = await call('POST', `/auth/${kind}/verify-otp`, {
        body: { authSessionId: sessionId, email: taken.email, otp: GOOD_OTP },
      });
      assert.ok(verify.status >= 400 && verify.status < 500, `verify: ${verify.status}`);
      assert.equal(await prisma.user.count({ where: { email: taken.email } }), 1);
      assert.equal(await prisma.session.count({ where: { userId: taken.id } }), 0);
    });
  }
}

async function passwordTests(): Promise<void> {
  section('bcrypt passwords are rehashed to Argon2id on sign-in');
  const hashOf = async (userId: string): Promise<string> =>
    (await prisma.account.findFirstOrThrow({ where: { userId, provider: 'CREDENTIALS' } }))
      .passwordHash!;

  await test('only a correct password upgrades the hash, and it keeps working', async () => {
    const driver = await mkAccount('DRIVER');
    const before = await hashOf(driver.id);
    expect(await passwordLogin('/auth/driver/login', driver.email, 'Wr0ng!Passw0rd'), 401, 'wrong');
    assert.equal(await hashOf(driver.id), before);
    expect(await passwordLogin('/auth/driver/login', driver.email), 200, 'bcrypt');
    assert.match(await hashOf(driver.id), /^\$argon2id\$/);
    expect(await passwordLogin('/auth/driver/login', driver.email), 200, 'argon2');
    expect(await passwordLogin('/auth/driver/login', driver.email, 'Wr0ng!Passw0rd'), 401, 'wrong');
  });
}

async function auditAndEventTests(): Promise<void> {
  section('Audit entries and status events');
  const admin = await mkAccount('ADMIN');
  const eventsOf = (aggregateId: string, eventName: string) =>
    prisma.outboxEvent.findMany({ where: { aggregateId, eventName } });

  await test('a Customer status change needs a reason, is audited and emits both events', async () => {
    const customer = await mkAccount('CUSTOMER');
    const profile = await prisma.customerProfile.create({ data: { userId: customer.id } });

    await assert.rejects(
      UserService.updateUserStatus(asAdmin(admin.id), customer.id, { status: 'SUSPENDED' }),
      (error: { code?: string }) => error.code === 'ADMIN_REASON_REQUIRED',
    );
    assert.equal(
      (await prisma.user.findUniqueOrThrow({ where: { id: customer.id } })).status,
      'ACTIVE',
    );

    await UserService.updateUserStatus(asAdmin(admin.id), customer.id, {
      status: 'SUSPENDED',
      reason: 'Chargeback review',
    });
    const [entry] = await auditOf(customer.id, 'user.account.status_changed');
    assert.equal(entry?.actorUserId, admin.id);
    assert.equal(entry?.reason, 'Chargeback review');

    const [userEvent] = await eventsOf(customer.id, 'user.status.changed');
    assert.deepEqual(
      [(userEvent?.payload as any)?.fromStatus, (userEvent?.payload as any)?.toStatus],
      ['ACTIVE', 'SUSPENDED'],
    );
    assert.equal((await eventsOf(profile.id, 'customer.status.changed')).length, 1);
    assert.ok(!JSON.stringify(userEvent?.payload).includes('Chargeback'));
  });

  await test('KYC decisions on a Driver are audited', async () => {
    const d = await mkDriver({ kycStatus: 'UNDER_REVIEW', documentStatus: 'PENDING' });
    await KycService.acceptUser(asAdmin(admin.id), d.user.id, { reason: 'Documents checked' });
    await KycService.blockUser(asAdmin(admin.id), d.user.id, { reason: 'Fraud report' });
    await KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Report withdrawn' });
    const entries = await prisma.adminAuditLog.findMany({
      where: { targetUserId: d.user.id, module: 'kyc' },
      orderBy: { seq: 'asc' },
    });
    assert.equal(entries.length, 3, entries.map((entry) => entry.eventType).join());
    assert.ok(entries.every((entry) => entry.actorUserId === admin.id && entry.permissionCode));
  });
}

async function legacyWriteTests(): Promise<void> {
  section('Legacy contact and address routes write through the Customer module');
  const email = newEmail('legacy-customer');
  const { authSessionId } = expect(
    await call('POST', '/auth/customer/request-otp', { body: { email } }),
    200,
    'request',
  );
  const verified = await call('POST', '/auth/customer/verify-otp', {
    body: { authSessionId, email, otp: GOOD_OTP },
  });
  const signedIn = expect(verified, 201, 'verify');
  const token = signedIn.tokens.accessToken as string;
  const userId = signedIn.user.id as string;

  await test('an emergency contact is stored encrypted', async () => {
    const phoneNumber = '+351912345678';
    const added = await call('POST', '/support/emergency-contacts', {
      token,
      body: { name: 'Ana', phoneNumber, relation: 'Sister' },
    });
    assert.ok(added.status < 300, JSON.stringify(added.body));
    const rows = await prisma.emergencyContact.findMany({ where: { userId } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].phoneNumber, null);
    assert.ok(rows[0].phoneNumberEncrypted && rows[0].customerId);
    assert.ok(!JSON.stringify(rows[0]).includes('912345678'));

    const listed = await call('GET', '/support/emergency-contacts', { token });
    assert.ok(JSON.stringify(listed.body).includes(phoneNumber), 'its owner still sees it');
  });

  await test('a profile address becomes a CustomerAddress, and needs coordinates', async () => {
    const refused = await call('PATCH', '/profile/me', {
      token,
      body: { homeAddress: 'Rua Augusta 1' },
    });
    expect(refused, 400, 'no coordinates');
    assert.equal(refused.body.code, 'PROFILE_ADDRESS_COORDINATES_REQUIRED');

    expect(
      await call('PATCH', '/profile/me', {
        token,
        body: {
          homeAddress: { formattedAddress: 'Rua Augusta 1', latitude: 38.7103, longitude: -9.1366 },
        },
      }),
      200,
      'with coordinates',
    );
    const profile = await prisma.customerProfile.findUniqueOrThrow({
      where: { userId },
      include: { addresses: true },
    });
    assert.equal(profile.homeAddress, null);
    assert.equal(profile.addresses.length, 1);
  });
}

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api/v1`;

  try {
    await mfaTests();
    await signupTests();
    await passwordTests();
    await auditAndEventTests();
    await legacyWriteTests();
    await test('nothing tried to leave the machine', () => {
      assert.equal(network.blockedPosts, 0);
      return Promise.resolve();
    });
  } finally {
    // Audit entries keep their users (append-only), so this suite leaves its rows behind.
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

run()
  .then(() => process.exit(finish()))
  .catch((error: unknown) => {
    console.error('\n❌ The Batch 1 P0 tests could not run:', error);
    process.exit(1);
  });
