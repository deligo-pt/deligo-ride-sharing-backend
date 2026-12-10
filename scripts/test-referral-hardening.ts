import './helpers/isolated-redis-db';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { UserRole, UserStatus } from '@prisma/client';
import { createApp } from '../src/app';
import { config } from '../src/config';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { AuthService } from '../src/modules/auth/auth.service';
import { BadRequestError } from '../src/utils/errors';

const RUN = crypto.randomBytes(3).toString('hex').toUpperCase();
const EMAIL_PREFIX = `ref.${RUN.toLowerCase()}.`;
const PASSWORD = 'Str0ng!Passw0rd';
const DEV_OTP = '123456';
const INVALID = 'Invalid referral code provided';

const createdUserIds = new Set<string>();
let counter = 0;
const newEmail = (tag: string): string => `${EMAIL_PREFIX}${tag}.${++counter}@deligo.test`;
// "DL" + six characters: the shape of a generated code. Three characters of the run id and three of
// a counter, so the codes of one run never collide with each other, nor with a real one.
let codeCounter = 0;
const uniqueCode = (): string =>
  `DL${RUN.slice(0, 3)}${(++codeCounter).toString(36).toUpperCase().padStart(3, '0')}`;

// ---------------------------------------------------------------------------- HTTP helpers

interface ApiResult {
  status: number;
  body: { code?: string; message?: string; data?: any; success?: boolean };
}

let baseUrl = '';

const clearRateLimits = async (): Promise<void> => {
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
};
const resetOtpLimits = (contact: string): Promise<number> =>
  redis.del(`otp:cooldown:${contact}`, `otp:hourly:${contact}`);

const call = async (
  method: 'GET' | 'POST',
  route: string,
  body?: unknown,
  token?: string,
): Promise<ApiResult> => {
  await clearRateLimits();
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: ApiResult['body'] = {};
  try {
    parsed = text ? (JSON.parse(text) as ApiResult['body']) : {};
  } catch {
    /* not JSON */
  }
  return { status: response.status, body: parsed };
};
const post = (route: string, body: unknown): Promise<ApiResult> => call('POST', route, body);

const expectStatus = (result: ApiResult, status: number, label: string): void => {
  assert.equal(result.status, status, `${label}: HTTP ${result.status} ${result.body.message}`);
};

/** request-otp then verify-otp for a customer. The `@deligo.test` domain accepts the code 123456. */
const customerSignup = async (
  email: string,
  referralCode?: string,
): Promise<{ request: ApiResult; verify?: ApiResult }> => {
  await resetOtpLimits(email);
  const request = await post('/auth/customer/request-otp', {
    email,
    ...(referralCode === undefined ? {} : { referralCode }),
  });
  if (request.status !== 200) return { request };
  const verify = await post('/auth/customer/verify-otp', {
    authSessionId: request.body.data.authSessionId,
    otp: DEV_OTP,
    email,
  });
  if (verify.status < 300) createdUserIds.add(verify.body.data.user.id);
  return { request, verify };
};

const referrerOf = async (userId: string): Promise<string | null> =>
  (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).referrerId;

// ---------------------------------------------------------------------------- fixtures

const mkUser = async (
  role: UserRole = 'CUSTOMER',
  options: { status?: UserStatus; isDeleted?: boolean; code?: string } = {},
): Promise<{ id: string; referralCode: string }> => {
  const referralCode = options.code ?? uniqueCode();
  const user = await prisma.user.create({
    data: {
      email: newEmail(role.toLowerCase().replace(/_/g, '-')),
      role,
      status: options.status ?? 'ACTIVE',
      isEmailVerified: true,
      referralCode,
      ...(options.isDeleted ? { isDeleted: true, deletedAt: new Date() } : {}),
    },
  });
  createdUserIds.add(user.id);
  return { id: user.id, referralCode };
};

// ---------------------------------------------------------------------------- runner

const failures: string[] = [];
let passed = 0;
const section = (title: string): void => {
  process.stdout.write(`\n── ${title}\n`);
};
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  try {
    await body();
    passed += 1;
    process.stdout.write(`✅ ${name}\n`);
  } catch (err) {
    failures.push(name);
    const reason = (err instanceof Error ? err.message : String(err))
      .split('\n')
      .filter(Boolean)
      .slice(0, 3)
      .join(' | ');
    process.stdout.write(`❌ ${name}\n   ${reason}\n`);
  }
};

// ============================================================================ who may refer

async function referrerTests(): Promise<void> {
  section('Attribution and who may be a referrer');
  const referrer = await mkUser('CUSTOMER');

  await test('a valid code is attributed, whatever its case or surrounding spaces', async () => {
    const { verify } = await customerSignup(
      newEmail('lower'),
      `  ${referrer.referralCode.toLowerCase()} `,
    );
    assert.ok(verify, 'request-otp refused the code');
    expectStatus(verify, 201, 'verify-otp');
    assert.equal(await referrerOf(verify.body.data.user.id), referrer.id);
  });

  await test('no code, an empty code and a blank code all mean "no referrer"', async () => {
    for (const code of [undefined, '', '   ']) {
      const { verify } = await customerSignup(newEmail('none'), code);
      assert.ok(verify, `code ${JSON.stringify(code)} was refused`);
      expectStatus(verify, 201, 'verify-otp');
      assert.equal(await referrerOf(verify.body.data.user.id), null);
    }
  });

  const refused: [string, () => Promise<{ id: string; referralCode: string }>][] = [
    ['a suspended account', () => mkUser('CUSTOMER', { status: 'SUSPENDED' })],
    ['a deactivated account', () => mkUser('CUSTOMER', { status: 'DEACTIVATED' })],
    [
      'an account still pending verification',
      () => mkUser('DRIVER', { status: 'PENDING_VERIFICATION' }),
    ],
    ['a deleted account', () => mkUser('CUSTOMER', { isDeleted: true })],
    ['an ADMIN', () => mkUser('ADMIN')],
    ['a SUPER_ADMIN', () => mkUser('SUPER_ADMIN')],
  ];
  for (const [label, make] of refused) {
    await test(`the code of ${label} is refused with the usual 400`, async () => {
      const owner = await make();
      const { request } = await customerSignup(newEmail('refused'), owner.referralCode);
      expectStatus(request, 400, 'request-otp');
      assert.equal(request.body.message, INVALID);
    });
  }

  await test('an ACTIVE driver and an ACTIVE operator can refer', async () => {
    for (const role of ['DRIVER', 'TVDE_OPERATOR'] as const) {
      const owner = await mkUser(role);
      const { verify } = await customerSignup(newEmail('role'), owner.referralCode);
      assert.ok(verify);
      expectStatus(verify, 201, `verify-otp (${role})`);
      assert.equal(await referrerOf(verify.body.data.user.id), owner.id);
    }
  });

  await test('a code that is not shaped like a code, a typo included, is the same 400', async () => {
    for (const code of ['NOPE', 'DLZZZZZZ', 'DL12', 'DEV-NOSUCHUSER']) {
      const { request } = await customerSignup(newEmail('typo'), code);
      expectStatus(request, 400, `request-otp ${code}`);
      assert.equal(request.body.message, INVALID);
    }
  });

  await test('junk is refused by validation: too long, or characters a code never has', async () => {
    for (const code of ['D'.repeat(21), 'DL ABC234', "DL'; DROP", 'DL😀ABC12']) {
      const { request } = await customerSignup(newEmail('junk'), code);
      expectStatus(request, 422, `request-otp ${code}`);
    }
  });

  await test('seeded DEV-* codes work outside production, and only there', async () => {
    const dev = await mkUser('CUSTOMER', { code: `DEV-T${RUN}` });
    const resolved = await AuthService.resolveReferrer(dev.referralCode.toLowerCase());
    assert.equal(resolved, dev.id);

    const mutable = config as { isProduction: boolean };
    mutable.isProduction = true;
    try {
      assert.equal(await AuthService.resolveReferrer(dev.referralCode), null);
    } finally {
      mutable.isProduction = false;
    }
  });
}

// ============================================================================ enumeration

async function enumerationTests(): Promise<void> {
  section('A bad code reveals nothing about an account');
  const existingEmail = newEmail('existing');
  const first = await customerSignup(existingEmail);
  assert.equal(first.verify?.status, 201, 'fixture sign-up');
  const existingId = first.verify.body.data.user.id as string;
  const referrer = await mkUser('CUSTOMER');

  await test('an existing and a new contact get the same answer to a bad code', async () => {
    const forExisting = await customerSignup(existingEmail, 'DLZZZZZZ');
    const forNew = await customerSignup(newEmail('fresh'), 'DLZZZZZZ');
    expectStatus(forExisting.request, 400, 'existing contact');
    expectStatus(forNew.request, 400, 'new contact');
    assert.equal(forExisting.request.body.message, forNew.request.body.message);
    assert.equal(forExisting.request.body.code, forNew.request.body.code);
  });

  await test('the code of an ineligible referrer gets the same answer for an existing contact', async () => {
    const admin = await mkUser('ADMIN');
    const { request } = await customerSignup(existingEmail, admin.referralCode);
    expectStatus(request, 400, 'existing contact');
    assert.equal(request.body.message, INVALID);
  });

  await test('an existing account signing in with a valid code is not given a referrer', async () => {
    const { request, verify } = await customerSignup(existingEmail, referrer.referralCode);
    expectStatus(request, 200, 'request-otp');
    assert.ok(verify);
    expectStatus(verify, 200, 'verify-otp');
    assert.equal(verify.body.data.isNewUser, false);
    assert.equal(await referrerOf(existingId), null);
  });
}

// ============================================================================ stale sessions

async function staleSessionTests(): Promise<void> {
  section('The referrer is checked again when the account is created');

  await test('a referrer suspended after the code was entered is not attributed', async () => {
    const referrer = await mkUser('CUSTOMER');
    const email = newEmail('stale');
    await resetOtpLimits(email);
    const request = await post('/auth/customer/request-otp', {
      email,
      referralCode: referrer.referralCode,
    });
    expectStatus(request, 200, 'request-otp');

    await prisma.user.update({ where: { id: referrer.id }, data: { status: 'SUSPENDED' } });

    const verify = await post('/auth/customer/verify-otp', {
      authSessionId: request.body.data.authSessionId,
      otp: DEV_OTP,
      email,
    });
    expectStatus(verify, 201, 'verify-otp');
    createdUserIds.add(verify.body.data.user.id);
    assert.equal(verify.body.data.isNewUser, true);
    assert.equal(await referrerOf(verify.body.data.user.id), null);
  });

  await test('the same holds for a driver sign-up, and a still-eligible referrer is attributed', async () => {
    const eligible = await mkUser('CUSTOMER');
    const gone = await mkUser('CUSTOMER');
    const signUp = async (referralCode: string): Promise<string> => {
      const email = newEmail('driver');
      await resetOtpLimits(email);
      const started = await post('/auth/driver/signup', {
        email,
        password: PASSWORD,
        referralCode,
      });
      expectStatus(started, 200, 'driver signup');
      if (referralCode === gone.referralCode) {
        await prisma.user.update({ where: { id: gone.id }, data: { isDeleted: true } });
      }
      const verify = await post('/auth/driver/verify-otp', {
        authSessionId: started.body.data.authSessionId,
        otp: DEV_OTP,
        email,
      });
      expectStatus(verify, 201, 'driver verify-otp');
      createdUserIds.add(verify.body.data.user.id);
      return verify.body.data.user.id as string;
    };
    assert.equal(await referrerOf(await signUp(eligible.referralCode)), eligible.id);
    assert.equal(await referrerOf(await signUp(gone.referralCode)), null);
  });

  await test('driver, operator and fleet-manager sign-up refuse a staff code up front', async () => {
    const admin = await mkUser('SUPER_ADMIN');
    for (const route of [
      '/auth/driver/signup',
      '/auth/operator/signup',
      '/auth/fleet-manager/signup',
    ]) {
      const res = await post(route, {
        email: newEmail('staff'),
        password: PASSWORD,
        referralCode: admin.referralCode,
      });
      expectStatus(res, 400, route);
      assert.equal(res.body.message, INVALID);
    }
  });
}

// ============================================================================ social

async function socialTests(): Promise<void> {
  section('Social sign-in');
  const clientInfo = { userAgent: 'referral-test', ipAddress: '127.0.0.1' };
  const profile = (tag: string) => ({
    provider: 'GOOGLE' as const,
    providerAccountId: `google-${RUN}-${tag}`,
    email: newEmail(`social-${tag}`),
    isEmailVerified: true,
    firstName: 'Social',
    lastName: tag,
    profilePicture: null,
  });

  await test('a new social account is attributed to an eligible referrer, in any case', async () => {
    const referrer = await mkUser('CUSTOMER');
    const result = await AuthService.handleSocialAuth(
      profile('ok'),
      { referralCode: referrer.referralCode.toLowerCase() },
      clientInfo,
    );
    createdUserIds.add(result.user.id);
    assert.equal(await referrerOf(result.user.id), referrer.id);
  });

  await test('a staff or unknown code stops a new social account, and nothing is left behind', async () => {
    const admin = await mkUser('ADMIN');
    const before = await prisma.user.count();
    for (const code of [admin.referralCode, 'DLZZZZZZ']) {
      await assert.rejects(
        () => AuthService.handleSocialAuth(profile('bad'), { referralCode: code }, clientInfo),
        (err: unknown) => err instanceof BadRequestError && err.message === INVALID,
      );
    }
    assert.equal(await prisma.user.count(), before);
  });

  await test('an existing social account ignores the code', async () => {
    const referrer = await mkUser('CUSTOMER');
    const same = profile('again');
    const first = await AuthService.handleSocialAuth(same, {}, clientInfo);
    createdUserIds.add(first.user.id);
    const second = await AuthService.handleSocialAuth(
      same,
      { referralCode: referrer.referralCode },
      clientInfo,
    );
    assert.equal(second.user.id, first.user.id);
    assert.equal(await referrerOf(first.user.id), null);
  });
}

// ============================================================================ own code

/**
 * Makes the code generator draw `first` characters (as alphabet indexes) for the first code and
 * `then` for every later one. Other uses of randomInt (one-time codes) pass straight through.
 */
const withDrawnCodes = async <T>(
  first: number,
  then: number,
  body: () => Promise<T>,
): Promise<T> => {
  const original = crypto.randomInt;
  let drawn = 0;
  (crypto as { randomInt: unknown }).randomInt = (...args: unknown[]) => {
    if (args.length === 2 && args[0] === 0 && args[1] === 32) {
      return drawn++ < 6 ? first : then;
    }
    return (original as (...a: unknown[]) => unknown)(...args);
  };
  try {
    return await body();
  } finally {
    (crypto as { randomInt: unknown }).randomInt = original;
  }
};

// Index 0 of the alphabet is "2" and index 1 is "3": the drawn codes are DL222222 and DL333333.
async function ownCodeTests(): Promise<void> {
  section('A user’s own referral code');

  await test('a generated code has the shape DL + 6 readable characters', async () => {
    const code = await AuthService.generateUniqueReferralCode();
    assert.match(code, /^DL[2-9A-HJ-NP-Z]{6}$/);
  });

  await test('a code held by a soft-deleted user is never handed out again', async () => {
    await prisma.user.deleteMany({ where: { referralCode: { in: ['DL222222', 'DL333333'] } } });
    await mkUser('CUSTOMER', { isDeleted: true, code: 'DL222222' });
    const code = await withDrawnCodes(0, 1, () => AuthService.generateUniqueReferralCode());
    assert.equal(code, 'DL333333');
  });

  await test('losing the race for a code retries the sign-up instead of failing it', async () => {
    await prisma.user.deleteMany({ where: { referralCode: { in: ['DL222222', 'DL333333'] } } });
    // The code is held by an active user, but the first availability check is made to say "free":
    // the insert then loses, exactly as it would to a sign-up that took the code in between.
    await mkUser('CUSTOMER', { code: 'DL222222' });

    const client = prisma as unknown as { $queryRaw: (...args: unknown[]) => Promise<unknown> };
    const realQuery = client.$queryRaw;
    let lied = false;
    client.$queryRaw = function (this: unknown, ...args: unknown[]) {
      if (!lied) {
        lied = true;
        return Promise.resolve([]);
      }
      return realQuery.apply(this, args);
    };
    try {
      const { verify } = await withDrawnCodes(0, 1, () => customerSignup(newEmail('race')));
      assert.ok(verify);
      expectStatus(verify, 201, 'verify-otp');
      assert.equal(lied, true, 'the availability check was not intercepted');
      assert.equal(verify.body.data.user.referralCode, 'DL333333');
    } finally {
      client.$queryRaw = realQuery;
    }
  });

  await test('a duplicate email is still a 409, not mistaken for a code collision', async () => {
    const email = newEmail('dup');
    const sessions: string[] = [];
    for (let i = 0; i < 2; i++) {
      await resetOtpLimits(email);
      const request = await post('/auth/customer/request-otp', { email });
      expectStatus(request, 200, `request-otp ${i + 1}`);
      sessions.push(request.body.data.authSessionId as string);
    }
    const [first, second] = await Promise.all(
      sessions.map((authSessionId) =>
        post('/auth/customer/verify-otp', { authSessionId, otp: DEV_OTP, email }),
      ),
    );
    const results = [first, second];
    for (const r of results) if (r.status < 300) createdUserIds.add(r.body.data.user.id);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  });
}

// ============================================================================ profile

async function profileTests(): Promise<void> {
  section('GET /profile/me');

  await test('a customer sees their own referral code', async () => {
    const { verify } = await customerSignup(newEmail('me'));
    assert.ok(verify);
    expectStatus(verify, 201, 'verify-otp');
    const me = await call('GET', '/profile/me', undefined, verify.body.data.tokens.accessToken);
    expectStatus(me, 200, 'profile/me');
    assert.equal(me.body.data.referralCode, verify.body.data.user.referralCode);
    assert.match(me.body.data.referralCode, /^DL[2-9A-HJ-NP-Z]{6}$/);
  });

  await test('a driver sees their own referral code', async () => {
    const email = newEmail('me-driver');
    await resetOtpLimits(email);
    const started = await post('/auth/driver/signup', { email, password: PASSWORD });
    expectStatus(started, 200, 'driver signup');
    const verify = await post('/auth/driver/verify-otp', {
      authSessionId: started.body.data.authSessionId,
      otp: DEV_OTP,
      email,
    });
    expectStatus(verify, 201, 'driver verify-otp');
    createdUserIds.add(verify.body.data.user.id);
    const me = await call('GET', '/profile/me', undefined, verify.body.data.tokens.accessToken);
    expectStatus(me, 200, 'profile/me');
    assert.equal(me.body.data.referralCode, verify.body.data.user.referralCode);
  });
}

// ============================================================================ run

async function cleanup(): Promise<void> {
  const users = await prisma.user.findMany({
    where: { OR: [{ email: { startsWith: EMAIL_PREFIX } }, { id: { in: [...createdUserIds] } }] },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  // A user hidden by the soft-delete filter is not returned above; delete those by id as well.
  const all = [...new Set([...ids, ...createdUserIds])];
  await prisma.user.updateMany({ where: { id: { in: all } }, data: { referrerId: null } });
  await prisma.driverProfile.deleteMany({ where: { userId: { in: all } } });
  await prisma.tvdeOperator.deleteMany({ where: { userId: { in: all } } });
  await prisma.user.deleteMany({
    where: { OR: [{ id: { in: all } }, { referralCode: { in: ['DL222222', 'DL333333'] } }] },
  });
  const keys = [...(await redis.keys('rl:*'))];
  if (keys.length > 0) await redis.del(...keys);
}

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api/v1`;

  try {
    await referrerTests();
    await enumerationTests();
    await staleSessionTests();
    await socialTests();
    await ownCodeTests();
    await profileTests();
  } finally {
    await cleanup();
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

run()
  .then(() => {
    process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
    process.exit(failures.length === 0 ? 0 : 1);
  })
  .catch((err: unknown) => {
    console.error('\n❌ Referral tests could not run:', err);
    process.exit(1);
  });
