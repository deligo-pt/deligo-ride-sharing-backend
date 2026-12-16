/**
 * The deprecated aliases of the renamed Operator routes must behave exactly like the new routes
 * (same authentication, authorization, validation and database result), differ only in field names
 * where the old API used other ones, and announce themselves with a Deprecation header.
 *
 *   /fleet/onboarding/*             -> /operator/onboarding/*
 *   /auth/fleet-manager/signup      -> /auth/operator/signup
 *   /auth/fleet-manager/resend-otp  -> /auth/operator/resend-otp
 *   /auth/fleet-manager/verify-otp  -> /auth/operator/verify-otp
 *   /auth/fleet-manager/login       -> /auth/operator/login (still also the login of Fleet Managers)
 *
 * Needs a LOCAL database and Redis, NODE_ENV=development and `pnpm run seed:dev`.
 * Run with `pnpm run test:aliases`. It removes the users it creates.
 */
import { network } from './helpers/local-only-env';
import { operatorFileKey } from './helpers/private-files';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcrypt';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { config } from '../src/config';
import { redis } from '../src/utils/redis';

interface Res {
  status: number;
  headers: Headers;
  body: { message?: string; data?: any; errorSources?: { path: string }[] };
}

const RUN = crypto.randomBytes(3).toString('hex');
const GOOD_OTP = '123456';
const PASSWORD = 'Test@12345';
const sha256 = (v: string): string => crypto.createHash('sha256').update(v).digest('hex');
const createdEmails: string[] = [];
let passed = 0;

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`✅ ${name}`);
};

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  const call = async (
    method: string,
    path: string,
    token?: string,
    body?: unknown,
  ): Promise<Res> => {
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
    const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return {
      status: response.status,
      headers: response.headers,
      body: (await response.json()) as Res['body'],
    };
  };
  const ok = (r: Res, label: string): any => {
    assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${r.body.message}`);
    return r.body.data;
  };
  const isDeprecated = (r: Res): boolean => r.headers.get('deprecation') === 'true';
  const newEmail = (tag: string): string => {
    const email = `alias.${RUN}.${tag}@deligo.test`;
    createdEmails.push(email);
    return email;
  };

  /** Starts a signup on `prefix` and swaps the random code for a known one. */
  const startSignup = async (
    prefix: string,
    email: string,
  ): Promise<{ res: Res; authSessionId: string }> => {
    const res = await call('POST', `${prefix}/signup`, undefined, { email, password: PASSWORD });
    const { authSessionId } = ok(res, `${prefix}/signup`);
    const key = `auth:session:${authSessionId}`;
    const session = JSON.parse((await redis.get(key))!) as {
      otp: { codeHash: string };
      lastSentAt: number;
    };
    session.otp.codeHash = sha256(GOOD_OTP);
    session.lastSentAt = 0; // skip the resend cooldown
    await redis.set(key, JSON.stringify(session), 'KEEPTTL');
    return { res, authSessionId };
  };
  const verify = (prefix: string, email: string, authSessionId: string): Promise<Res> =>
    call('POST', `${prefix}/verify-otp`, undefined, { authSessionId, email, otp: GOOD_OTP });

  const makeUser = async (role: 'FLEET_MANAGER' | 'DRIVER', tag: string): Promise<string> => {
    const email = newEmail(tag);
    const user = await prisma.user.create({
      data: {
        email,
        role,
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `AL${RUN}${tag}`.toUpperCase().slice(0, 14),
      },
    });
    await prisma.account.create({
      data: {
        userId: user.id,
        provider: 'CREDENTIALS',
        providerAccountId: user.id,
        email,
        passwordHash: await bcrypt.hash(PASSWORD, 10),
      },
    });
    if (role === 'FLEET_MANAGER') {
      // A Fleet Manager signs in only with an ACTIVE membership of an Operator.
      const owner = await prisma.user.create({
        data: {
          email: newEmail(`${tag}own`),
          role: 'TVDE_OPERATOR',
          status: 'ACTIVE',
          isEmailVerified: true,
          referralCode: `AO${RUN}${tag}`.toUpperCase().slice(0, 14),
        },
      });
      const operator = await prisma.tvdeOperator.create({
        data: { userId: owner.id, status: 'APPROVED' },
      });
      await prisma.operatorMember.create({
        data: { userId: user.id, tvdeOperatorId: operator.id, status: 'ACTIVE' },
      });
    }
    return email;
  };

  const SIGNUP = { new: '/auth/operator', old: '/auth/fleet-manager' } as const;

  // ------------------------------------------------------------------------------- signup flow
  const created: Record<'new' | 'old', { email: string; token: string }> = {} as never;

  for (const kind of ['new', 'old'] as const) {
    await test(`${kind} signup -> verify creates a TVDE_OPERATOR with an empty DRAFT Operator`, async () => {
      const email = newEmail(`signup-${kind}`);
      const { res, authSessionId } = await startSignup(SIGNUP[kind], email);
      assert.equal(isDeprecated(res), kind === 'old', 'Deprecation header only on the alias');
      if (kind === 'old') {
        assert.equal(
          res.headers.get('link'),
          '</api/v1/auth/operator/signup>; rel="successor-version"',
        );
      }
      const verified = await verify(SIGNUP[kind], email, authSessionId);
      const data = ok(verified, 'verify');
      assert.equal(isDeprecated(verified), kind === 'old');
      assert.equal(data.user.role, 'TVDE_OPERATOR');
      const operator = await prisma.tvdeOperator.findUniqueOrThrow({
        where: { userId: data.user.id },
      });
      assert.equal(operator.status, 'DRAFT');
      created[kind] = { email, token: data.tokens.accessToken as string };
    });
  }

  await test('a signup started on the old path can be resent and verified on the new path (and back)', async () => {
    const a = newEmail('cross-a');
    const first = await startSignup(SIGNUP.old, a);
    ok(
      await call('POST', `${SIGNUP.new}/resend-otp`, undefined, {
        authSessionId: first.authSessionId,
      }),
      'resend on new',
    );
    const key = `auth:session:${first.authSessionId}`;
    const session = JSON.parse((await redis.get(key))!) as { otp: { codeHash: string } };
    session.otp.codeHash = sha256(GOOD_OTP);
    await redis.set(key, JSON.stringify(session), 'KEEPTTL');
    assert.equal((await verify(SIGNUP.new, a, first.authSessionId)).status, 201);

    const b = newEmail('cross-b');
    const second = await startSignup(SIGNUP.new, b);
    const resent = await call('POST', `${SIGNUP.old}/resend-otp`, undefined, {
      authSessionId: second.authSessionId,
    });
    assert.ok(isDeprecated(resent));
    assert.equal(resent.status, 200);
  });

  await test('old and new signup reject the same invalid input in the same way', async () => {
    const [n, o] = await Promise.all(
      ['new', 'old'].map((kind) =>
        call('POST', `${SIGNUP[kind as 'new' | 'old']}/signup`, undefined, {
          email: 'nope',
          password: 'x',
        }),
      ),
    );
    assert.equal(n.status, 422);
    assert.equal(o.status, 422);
    assert.deepEqual(n.body.errorSources, o.body.errorSources);
  });

  await test('signing up again with a registered e-mail answers like a new signup, on both paths', async () => {
    for (const kind of ['new', 'old'] as const) {
      const { email } = created[kind];
      await redis.del(`otp:cooldown:${email}`, `otp:hourly:${email}`);
      const { authSessionId } = await startSignup(SIGNUP[kind], email);
      const finished = await verify(SIGNUP[kind], email, authSessionId);
      assert.ok(finished.status >= 400 && finished.status < 500, `${kind}: ${finished.status}`);
      assert.equal(await prisma.user.count({ where: { email } }), 1, kind);
    }
  });

  // ------------------------------------------------------------------------------- login
  const fleetManagerEmail = await makeUser('FLEET_MANAGER', 'fm');
  const driverEmail = await makeUser('DRIVER', 'drv');
  const login = (path: string, email: string, password = PASSWORD): Promise<Res> =>
    call('POST', path, undefined, { email, password });

  await test('Operator login: new path clean, old path works and is flagged deprecated', async () => {
    const viaNew = await login('/auth/operator/login', created.new.email);
    const viaOld = await login('/auth/fleet-manager/login', created.new.email);
    assert.equal(viaNew.status, 200);
    assert.equal(viaOld.status, 200);
    assert.equal(isDeprecated(viaNew), false);
    assert.equal(isDeprecated(viaOld), true);
    assert.equal(
      viaOld.headers.get('link'),
      '</api/v1/auth/operator/login>; rel="successor-version"',
    );
    assert.equal(ok(viaNew, 'new').user.role, 'TVDE_OPERATOR');
    assert.equal(ok(viaOld, 'old').user.role, 'TVDE_OPERATOR');
  });

  await test('Fleet Manager login keeps working on /auth/fleet-manager/login and is not flagged', async () => {
    const res = await login('/auth/fleet-manager/login', fleetManagerEmail);
    assert.equal(res.status, 200);
    assert.equal(isDeprecated(res), false);
    assert.equal(ok(res, 'fm').user.role, 'FLEET_MANAGER');
  });

  await test('authorization is unchanged: the Operator path refuses managers, the old path refuses other roles', async () => {
    assert.equal((await login('/auth/operator/login', fleetManagerEmail)).status, 403);
    assert.equal((await login('/auth/fleet-manager/login', driverEmail)).status, 403);
    assert.equal((await login('/auth/operator/login', driverEmail)).status, 403);
  });

  await test('wrong credentials are refused identically on both login paths', async () => {
    for (const path of ['/auth/operator/login', '/auth/fleet-manager/login']) {
      assert.equal((await login(path, created.new.email, 'Wrong@12345')).status, 401, path);
    }
  });

  // ------------------------------------------------------------------------------- onboarding
  const customerEmail = newEmail('cust');
  await redis.del(`otp:cooldown:${customerEmail}`, `otp:hourly:${customerEmail}`);
  const custSession = ok(
    await call('POST', '/auth/customer/request-otp', undefined, { email: customerEmail }),
    'otp',
  );
  const customerToken = ok(
    await call('POST', '/auth/customer/verify-otp', undefined, {
      authSessionId: custSession.authSessionId,
      email: customerEmail,
      otp: GOOD_OTP,
    }),
    'verify customer',
  ).tokens.accessToken as string;
  const managerToken = ok(await login('/auth/fleet-manager/login', fleetManagerEmail), 'fm').tokens
    .accessToken as string;

  await test('both onboarding paths require authentication and the TVDE_OPERATOR role', async () => {
    for (const base of ['/operator', '/fleet']) {
      assert.equal(
        (await call('GET', `${base}/onboarding/status`)).status,
        401,
        `${base} anonymous`,
      );
      assert.equal(
        (await call('GET', `${base}/onboarding/status`, customerToken)).status,
        403,
        `${base} customer`,
      );
      assert.equal(
        (await call('GET', `${base}/onboarding/status`, managerToken)).status,
        403,
        `${base} fleet manager`,
      );
    }
  });

  await test('the old onboarding routes are flagged deprecated, the new ones are not', async () => {
    const viaNew = await call('GET', '/operator/onboarding/status', created.new.token);
    const viaOld = await call('GET', '/fleet/onboarding/status', created.old.token);
    assert.equal(viaNew.status, 200);
    assert.equal(viaOld.status, 200);
    assert.equal(isDeprecated(viaNew), false);
    assert.equal(isDeprecated(viaOld), true);
    assert.equal(
      viaOld.headers.get('link'),
      '</api/v1/operator/onboarding/status>; rel="successor-version"',
    );
  });

  // The photo is public and must point into our own file storage. Documents are private keys in the
  // Operator's own folder, so those bodies are built once the Operator is known.
  const operatorIdOf = async (email: string): Promise<string> =>
    (await prisma.tvdeOperator.findFirstOrThrow({ where: { user: { email } } })).id;
  const bodyFor = async (body: unknown, email: string): Promise<unknown> =>
    typeof body === 'function' ? body(await operatorIdOf(email)) : body;
  const URL_BASE = `${(config.rustfs.publicUrl ?? `${config.rustfs.endpoint}/${config.rustfs.bucket}`).replace(/\/+$/, '')}/fleet-documents`;
  const NEW_STEPS: [string, string, unknown][] = [
    [
      'PATCH',
      '/operator/onboarding/business',
      {
        tradingName: 'Trade',
        legalCompanyName: 'Trade Lda',
        imtLicenceNumber: `LIC-N-${RUN}`,
        nif: `NIF-N-${RUN}`,
        contactEmail: 'biz@deligo.test',
        contactPhone: '+351910000000',
      },
    ],
    [
      'PATCH',
      '/operator/onboarding/location',
      { latitude: 38.7, longitude: -9.1, street: 'Rua 1', postalCode: '1000-001', country: 'PT' },
    ],
    [
      'PATCH',
      '/operator/onboarding/bank',
      { accountHolderName: 'Trade Lda', iban: 'PT50 0002 0123 1234 5678 9015 4' },
    ],
    [
      'PATCH',
      '/operator/onboarding/documents',
      (id: string) => ({
        photoUrl: `${URL_BASE}/p`,
        imtLicenceCertificateKey: operatorFileKey(id, 'imt'),
        representativeIdFrontKey: operatorFileKey(id, 'f'),
        representativeIdBackKey: operatorFileKey(id, 'b'),
        proofOfRegisteredAddressKey: operatorFileKey(id, 'a'),
        companyRegistrationCertificateKey: operatorFileKey(id, 'c'),
        ibanProofKey: operatorFileKey(id, 'i'),
      }),
    ],
    [
      'POST',
      '/operator/onboarding/submit',
      (id: string) => ({
        signerType: 'AUTHORIZED_REPRESENTATIVE',
        representativeName: 'Rep',
        representativeIdNumber: 'ID-1',
        signatureKey: operatorFileKey(id, 'sig'),
        termsAccepted: true,
        privacyAccepted: true,
      }),
    ],
  ];
  // The same data, with the field names the old API used.
  const OLD_STEPS: [string, string, unknown][] = [
    [
      'PATCH',
      '/fleet/onboarding/business',
      {
        businessName: 'Trade',
        legalBusinessName: 'Trade Lda',
        licenseNumber: `LIC-O-${RUN}`,
        nifNumber: `NIF-O-${RUN}`,
        businessEmail: 'biz@deligo.test',
        businessPhone: '+351910000000',
      },
    ],
    [
      'PATCH',
      '/fleet/onboarding/location',
      { latitude: 38.7, longitude: -9.1, street: 'Rua 1', postalCode: '1000-001', country: 'PT' },
    ],
    [
      'PATCH',
      '/fleet/onboarding/bank',
      { accountHolderName: 'Trade Lda', iban: 'PT50 0002 0123 1234 5678 9015 4' },
    ],
    [
      'PATCH',
      '/fleet/onboarding/documents',
      (id: string) => ({
        photoUrl: `${URL_BASE}/p`,
        businessLicenseKey: operatorFileKey(id, 'imt'),
        idProofFrontKey: operatorFileKey(id, 'f'),
        idProofBackKey: operatorFileKey(id, 'b'),
        addressProofKey: operatorFileKey(id, 'a'),
        activityDocumentKey: operatorFileKey(id, 'c'),
        ibanProofKey: operatorFileKey(id, 'i'),
      }),
    ],
    [
      'POST',
      '/fleet/onboarding/submit',
      (id: string) => ({
        signerType: 'AUTHORIZED_REPRESENTATIVE',
        representativeName: 'Rep',
        representativeId: 'ID-1',
        signatureKey: operatorFileKey(id, 'sig'),
        termsAccepted: true,
        privacyAccepted: true,
      }),
    ],
  ];

  await test('onboarding through the old routes (old field names) ends in the same database state as the new routes', async () => {
    for (const [method, path, body] of NEW_STEPS) {
      const sent = await bodyFor(body, created.new.email);
      ok(await call(method, path, created.new.token, sent), path);
    }
    const oldResponses: Res[] = [];
    for (const [method, path, body] of OLD_STEPS) {
      const res = await call(
        method,
        path,
        created.old.token,
        await bodyFor(body, created.old.email),
      );
      ok(res, path);
      assert.ok(isDeprecated(res), `${path} is flagged`);
      oldResponses.push(res);
    }

    const load = async (email: string) => {
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      return prisma.tvdeOperator.findUniqueOrThrow({
        where: { userId: user.id },
        include: { documents: { orderBy: { type: 'asc' } } },
      });
    };
    const [n, o] = [await load(created.new.email), await load(created.old.email)];
    const pick = (x: typeof n) => ({
      tradingName: x.tradingName,
      legalCompanyName: x.legalCompanyName,
      contactEmail: x.contactEmail,
      contactPhone: x.contactPhone,
      street: x.street,
      postalCode: x.postalCode,
      iban: x.iban,
      accountHolderName: x.accountHolderName,
      photoUrl: x.photoUrl,
      signerType: x.signerType,
      representativeName: x.representativeName,
      representativeIdNumber: x.representativeIdNumber,
      // Each Operator's keys are in its own folder; apart from that the two must match.
      signatureUrl: x.signatureUrl?.replace(x.id, '*'),
      status: x.status,
      documents: x.documents.map((d) => [
        d.type,
        d.fileUrl.replace(x.id, '*'),
        d.isCurrent,
        d.version,
      ]),
    });
    assert.deepEqual(pick(o), pick(n));
    assert.equal(n.status, 'SUBMITTED');
    assert.equal(o.documents.length, 6);

    // the old response keeps the old shape and vocabulary
    const profile = oldResponses[oldResponses.length - 1].body.data;
    assert.equal(profile.businessName, 'Trade');
    assert.equal(profile.licenseNumber, `LIC-O-${RUN}`);
    assert.equal(profile.nifNumber, `NIF-O-${RUN}`);
    assert.equal(profile.businessLicenseUrl, operatorFileKey(o.id, 'imt'));
    assert.equal(profile.representativeId, 'ID-1');
    assert.equal(profile.verificationStatus, 'UNDER_REVIEW');
    assert.equal('tradingName' in profile, false);

    const status = (await call('GET', '/fleet/onboarding/status', created.old.token)).body.data;
    assert.equal(status.profile.businessName, 'Trade');
    assert.deepEqual(Object.values(status.completedSteps), [true, true, true, true, true]);
  });

  await test('the old onboarding routes validate and lock exactly like the new ones', async () => {
    assert.equal(
      (await call('PATCH', '/fleet/onboarding/bank', created.old.token, { iban: 'nope' })).status,
      422,
    );
    assert.equal(
      (await call('PATCH', '/operator/onboarding/bank', created.new.token, { iban: 'nope' }))
        .status,
      422,
    );
    // both operators are SUBMITTED now, so neither can edit
    assert.equal(
      (await call('PATCH', '/fleet/onboarding/location', created.old.token, NEW_STEPS[1][2]))
        .status,
      403,
    );
    assert.equal(
      (await call('PATCH', '/operator/onboarding/location', created.new.token, NEW_STEPS[1][2]))
        .status,
      403,
    );
    assert.equal(
      (await call('GET', '/fleet/onboarding/does-not-exist', created.old.token)).status,
      404,
    );
  });

  assert.equal(network.blockedPosts, 0);
  console.log(`\n${passed} alias tests passed`);

  // cleanup (an Operator restricts deletion of its user)
  const users = await prisma.user.findMany({
    where: { email: { in: createdEmails } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  await prisma.operatorMember.deleteMany({ where: { userId: { in: ids } } });
  await prisma.tvdeOperatorDocument.deleteMany({ where: { operator: { userId: { in: ids } } } });
  await prisma.tvdeOperator.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  server.close();
  await prisma.$disconnect();
  redis.disconnect();
  // The BullMQ queue opened by the app keeps Node alive, so end the run explicitly.
  process.exit(0);
}

run().catch((err) => {
  console.error('❌ Alias tests failed:', err);
  process.exit(1);
});
