/**
 * Part 11, Step 4: an Operator can supply an optional expiry for five of its onboarding documents.
 *
 *   PATCH /api/v1/operator/onboarding/documents
 *   body: { "<doc>Url"?: "...", "<doc>ExpiresAt"?: "<ISO 8601 UTC>" }
 *
 * Goes through the real app over HTTP with real logins and checks:
 *  - the five supported expiry fields are stored on the new document version, and a document
 *    without one is stored with null;
 *  - versioning: a changed URL or a changed expiry creates a new version (an expiry on its own
 *    reuses the file on record), an unchanged URL with an equal or omitted expiry creates nothing,
 *    and a new file never inherits the old file's expiry;
 *  - history is kept (superseded rows keep their expiry and review fields) and there is exactly one
 *    current row per type;
 *  - the IMT certificate never carries an expiry: `imtLicenceCertificateExpiresAt` is 422, a stray
 *    `licenceExpiresAt` is still ignored, and `TvdeOperator.licenceExpiresAt` never changes;
 *  - invalid expiry values (null, empty, date-only, offset, impossible date, non-string) are 422;
 *  - only DRAFT and REJECTED Operators can edit, a VERIFIED document gets a new SUBMITTED version,
 *    and a status change that commits while an update is waiting cannot be written over;
 *  - responses expose the stored expiry, and the legacy /fleet route accepts the new fields with its
 *    old response shape.
 *
 * Needs a LOCAL database and Redis (see scripts/helpers/local-only-env.ts, which refuses anything
 * else) and NODE_ENV=development. It runs in its own Redis database
 * (scripts/helpers/isolated-redis-db.ts) and everything it creates is removed at the end.
 * Run: `pnpm run test:operator-document-expiry`.
 */
import './helpers/local-only-env';
import { operatorFileKey } from './helpers/private-files';
import './helpers/without-step-up';
import { isolatedRedisDb } from './helpers/isolated-redis-db';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcrypt';
import type { OperatorDocumentType, OperatorStatus, UserRole } from '@prisma/client';
import { createApp } from '../src/app';
import { config } from '../src/config';
import prisma from '../src/config/db';
import { withoutAuditedUsers } from './helpers/audited-users';
import { redis } from '../src/utils/redis';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { withAdminMfa } from './helpers/admin-mfa';

const RUN = crypto.randomBytes(3).toString('hex');
const PASSWORD = 'Test@12345';
const LICENCE = new Date('2032-03-01T00:00:00.000Z');
const E1 = '2030-01-15T00:00:00.000Z';
const E2 = '2031-02-20T00:00:00.000Z';
const E3 = '2032-09-05T00:00:00.000Z';
const PAST = '2020-01-01T00:00:00.000Z';

const storageBase = (
  config.rustfs.publicUrl ?? `${config.rustfs.endpoint.replace(/\/+$/, '')}/${config.rustfs.bucket}`
).replace(/\/+$/, '');
/** The private key of `name`, in that Operator's own folder. */
const fileKey = (owner: { operatorId: string }, name: string): string =>
  operatorFileKey(owner.operatorId, `${RUN}-${name}`);
/** Only the photo is still a public URL. */
const publicUrl = (name: string): string => `${storageBase}/avatars/${RUN}-${name}.jpg`;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The five document types that may carry an expiry: URL field, expiry field, stored type. */
const SUPPORTED: Array<[string, string, OperatorDocumentType]> = [
  ['representativeIdFrontKey', 'representativeIdFrontExpiresAt', 'REPRESENTATIVE_ID_FRONT'],
  ['representativeIdBackKey', 'representativeIdBackExpiresAt', 'REPRESENTATIVE_ID_BACK'],
  [
    'proofOfRegisteredAddressKey',
    'proofOfRegisteredAddressExpiresAt',
    'PROOF_OF_REGISTERED_ADDRESS',
  ],
  [
    'companyRegistrationCertificateKey',
    'companyRegistrationCertificateExpiresAt',
    'COMPANY_REGISTRATION_CERTIFICATE',
  ],
  ['ibanProofKey', 'ibanProofExpiresAt', 'IBAN_PROOF'],
];

let passed = 0;
const userIds: string[] = [];
const operatorIds: string[] = [];

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`✅ ${name}`);
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const createUser = async (role: UserRole, label: string, withProfile = false) => {
  const email = `opdoc.${RUN}.${label}@deligo.test`;
  const user = await prisma.user.create({
    data: {
      email,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `OD${RUN}${label}`.toUpperCase().slice(0, 14),
    },
  });
  userIds.push(user.id);
  if (role === 'ADMIN') await grantAdminPermissions(user.id);
  await prisma.account.create({
    data: {
      userId: user.id,
      provider: 'CREDENTIALS',
      providerAccountId: user.id,
      email,
      passwordHash: await bcrypt.hash(PASSWORD, 10),
    },
  });
  if (withProfile) {
    await prisma.adminProfile.create({ data: { userId: user.id, accessLabel: 'SUPPORT', department: 'SUPPORT' } });
  }
  return { id: user.id, email };
};

/** An Operator user with a TvdeOperator row in the given status and a known IMT licence expiry. */
const createOperator = async (
  label: string,
  status: OperatorStatus,
  userStatus?: 'ACTIVE' | 'PENDING_VERIFICATION',
) => {
  const user = await createUser('TVDE_OPERATOR', label);
  if (userStatus) {
    await prisma.user.update({ where: { id: user.id }, data: { status: userStatus } });
  }
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId: user.id,
      status,
      tradingName: `Operator ${RUN} ${label}`,
      imtLicenceNumber: `IMT-${RUN}-${label}`,
      nif: `NIF${RUN}${label}`,
      submittedAt: status === 'DRAFT' ? null : new Date(),
      licenceExpiresAt: LICENCE,
    },
  });
  operatorIds.push(operator.id);
  return { userId: user.id, email: user.email, operatorId: operator.id };
};

const versions = (operatorId: string, type: OperatorDocumentType) =>
  prisma.tvdeOperatorDocument.findMany({
    where: { operatorId, type },
    orderBy: { version: 'asc' },
  });

const currentOf = async (operatorId: string, type: OperatorDocumentType) => {
  const rows = (await versions(operatorId, type)).filter((r) => r.isCurrent);
  assert.equal(rows.length, 1, `exactly one current ${type} row`);
  return rows[0];
};

const countDocs = (operatorId: string) =>
  prisma.tvdeOperatorDocument.count({ where: { operatorId } });

/** Waits until `count` database sessions are blocked on a row lock of the account-status kind. */
const waitForLockWaiters = async (count: number): Promise<void> => {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const rows = await prisma.$queryRaw<Array<{ waiting: bigint }>>`
      SELECT count(*) AS waiting FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND wait_event_type = 'Lock'
        AND query ILIKE '%FOR NO KEY UPDATE%'`;
    if (Number(rows[0].waiting) >= count) return;
    assert.ok(Date.now() < deadline, `${count} request(s) never reached the lock wait`);
    await sleep(25);
  }
};

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * Takes the same row lock as KycService.lockAccountStatus and keeps it until release() is called.
 * `action` runs inside that transaction, just before it commits.
 */
const holdAccountLock = async (userId: string, action: (tx: Tx) => Promise<void> = async () => {}) => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let locked!: () => void;
  const hasLock = new Promise<void>((resolve) => (locked = resolve));
  const done = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
      locked();
      await released;
      await action(tx);
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
  await Promise.race([hasLock, done]);
  return { release, done };
};

const isPending = async (request: Promise<unknown>): Promise<boolean> =>
  (await Promise.race([request, Promise.resolve('pending')])) === 'pending';

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}/api/v1`;

  const clearRateLimits = async (): Promise<void> => {
    // The counters belong to this run's own Redis database. Refuse to delete anything if the
    // connection is not on it, so a wrong REDIS_URL can never reach another application's keys.
    assert.ok(
      isolatedRedisDb !== 0 && redis.options.db === isolatedRedisDb,
      'refusing to clear rate limits: the test is not on its dedicated Redis database',
    );
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
  };
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    await clearRateLimits();
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Json };
  };
  const login = async (portal: string, email: string): Promise<string> => {
    await clearRateLimits();
    const post = async (path: string, body: unknown) => {
      const response = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: response.status, json: (await response.json()) as Json };
    };
    const { status, json } = await withAdminMfa(
      email,
      () => post(`/auth/${portal}/login`, { email, password: PASSWORD }),
      (response) => response.json.data,
      (body) => post('/auth/login/mfa', body),
    );
    assert.equal(status, 200, `${portal} login`);
    return json.data.tokens.accessToken as string;
  };
  const docs = (token: string, body: unknown) =>
    call('PATCH', '/operator/onboarding/documents', token, body);
  const operatorWithToken = async (label: string, status: OperatorStatus) => {
    const operator = await createOperator(label, status);
    return { ...operator, token: await login('operator', operator.email) };
  };
  const licenceUnchanged = async (operatorId: string): Promise<void> => {
    const row = await prisma.tvdeOperator.findUniqueOrThrow({ where: { id: operatorId } });
    assert.equal(row.licenceExpiresAt?.toISOString(), LICENCE.toISOString(), 'IMT licence expiry');
  };

  const admin = await createUser('ADMIN', 'admin', true);
  const adminToken = await login('admin', admin.email);

  // --- 1, 2, 19: creating documents with and without an expiry --------------------------------
  const main = await operatorWithToken('main', 'DRAFT');

  await test('supported documents are stored with their expiry; IMT is stored with none', async () => {
    const body: Json = { imtLicenceCertificateKey: fileKey(main, 'imt') };
    const expected = [E1, E2, E3, PAST, E1];
    SUPPORTED.forEach(([urlField, expiryField], index) => {
      body[urlField] = fileKey(main, urlField);
      body[expiryField] = expected[index];
    });
    const response = await docs(main.token, body);
    assert.equal(response.status, 200);

    for (const [index, [urlField, , type]] of SUPPORTED.entries()) {
      const rows = await versions(main.operatorId, type);
      assert.equal(rows.length, 1, type);
      assert.equal(rows[0].version, 1);
      assert.equal(rows[0].status, 'SUBMITTED');
      assert.equal(rows[0].isCurrent, true);
      assert.equal(rows[0].fileUrl, fileKey(main, urlField));
      assert.equal(rows[0].expiresAt?.toISOString(), expected[index], `${type} expiry (a past date is accepted)`);
    }
    const imt = await currentOf(main.operatorId, 'IMT_LICENCE_CERTIFICATE');
    assert.equal(imt.expiresAt, null, 'the IMT row never carries an expiry');
    await licenceUnchanged(main.operatorId);
  });

  await test('a document sent without an expiry is stored with a null expiry', async () => {
    const plain = await operatorWithToken('plain', 'DRAFT');
    const body: Json = { imtLicenceCertificateKey: fileKey(plain, 'plain-imt') };
    for (const [urlField] of SUPPORTED) body[urlField] = fileKey(plain, `plain-${urlField}`);
    assert.equal((await docs(plain.token, body)).status, 200);
    for (const [, , type] of SUPPORTED) {
      assert.equal((await currentOf(plain.operatorId, type)).expiresAt, null, type);
    }
    await licenceUnchanged(plain.operatorId);
  });

  // --- 3 to 9: versioning, on IBAN_PROOF ------------------------------------------------------
  const iban = await operatorWithToken('iban', 'DRAFT');
  const IBAN = 'IBAN_PROOF' as const;

  await test('changing only the expiry creates a new version that reuses the file on record', async () => {
    assert.equal(
      (await docs(iban.token, { ibanProofKey: fileKey(iban, 'iban-a'), ibanProofExpiresAt: E1 })).status,
      200,
    );
    const response = await docs(iban.token, { ibanProofExpiresAt: E2 });
    assert.equal(response.status, 200);
    const rows = await versions(iban.operatorId, IBAN);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].status, 'SUPERSEDED');
    assert.equal(rows[0].isCurrent, false);
    assert.equal(rows[0].expiresAt?.toISOString(), E1, 'the superseded version keeps its expiry');
    assert.equal(rows[1].version, 2);
    assert.equal(rows[1].status, 'SUBMITTED');
    assert.equal(rows[1].isCurrent, true);
    assert.equal(rows[1].fileUrl, fileKey(iban, 'iban-a'), 'the file on record is reused');
    assert.equal(rows[1].expiresAt?.toISOString(), E2);
  });

  await test('changing only the URL creates a new version with a null expiry (never inherited)', async () => {
    const response = await docs(iban.token, { ibanProofKey: fileKey(iban, 'iban-b') });
    assert.equal(response.status, 200);
    const rows = await versions(iban.operatorId, IBAN);
    assert.equal(rows.length, 3);
    assert.equal(rows[2].fileUrl, fileKey(iban, 'iban-b'));
    assert.equal(rows[2].expiresAt, null, 'the old file\'s expiry does not carry over');
    assert.equal(rows[1].status, 'SUPERSEDED');
    assert.equal(rows[1].expiresAt?.toISOString(), E2, 'and the old version still has it');
  });

  await test('a new URL together with an expiry stores the supplied expiry', async () => {
    const response = await docs(iban.token, {
      ibanProofKey: fileKey(iban, 'iban-c'),
      ibanProofExpiresAt: E3,
    });
    assert.equal(response.status, 200);
    const current = await currentOf(iban.operatorId, IBAN);
    assert.equal(current.version, 4);
    assert.equal(current.expiresAt?.toISOString(), E3);
  });

  await test('the same URL with the same expiry creates no new version', async () => {
    const before = await countDocs(iban.operatorId);
    for (const body of [
      { ibanProofKey: fileKey(iban, 'iban-c'), ibanProofExpiresAt: E3 },
      // the same instant written differently still counts as the same expiry
      { ibanProofKey: fileKey(iban, 'iban-c'), ibanProofExpiresAt: '2032-09-05T00:00:00Z' },
      { ibanProofExpiresAt: E3 },
    ]) {
      const response = await docs(iban.token, body);
      assert.equal(response.status, 200, JSON.stringify(body));
    }
    assert.equal(await countDocs(iban.operatorId), before);
    assert.equal((await currentOf(iban.operatorId, IBAN)).version, 4);
  });

  await test('the same URL with an omitted expiry keeps the existing expiry and creates nothing', async () => {
    const before = await countDocs(iban.operatorId);
    const response = await docs(iban.token, { ibanProofKey: fileKey(iban, 'iban-c') });
    assert.equal(response.status, 200);
    assert.equal(await countDocs(iban.operatorId), before);
    assert.equal((await currentOf(iban.operatorId, IBAN)).expiresAt?.toISOString(), E3);
  });

  await test('an expiry-only request with no document on file is 400 and writes nothing, even mixed', async () => {
    const fresh = await operatorWithToken('nodoc', 'DRAFT');
    const alone = await docs(fresh.token, { representativeIdFrontExpiresAt: E1 });
    assert.equal(alone.status, 400);
    assert.match(JSON.stringify(alone.body), /Upload the document first/);
    assert.equal(await countDocs(fresh.operatorId), 0);

    // The whole request is one transaction: the valid IBAN upload before it is rolled back too.
    const mixed = await docs(fresh.token, {
      ibanProofKey: fileKey(fresh, 'nodoc-iban'),
      representativeIdBackExpiresAt: E1,
    });
    assert.equal(mixed.status, 400);
    assert.equal(await countDocs(fresh.operatorId), 0, 'nothing from the failed request is saved');
  });

  await test('history is kept and exactly one version per type is current', async () => {
    const rows = await versions(iban.operatorId, IBAN);
    assert.deepEqual(rows.map((r) => r.version), [1, 2, 3, 4]);
    assert.deepEqual(rows.map((r) => r.isCurrent), [false, false, false, true]);
    assert.deepEqual(rows.map((r) => r.status), ['SUPERSEDED', 'SUPERSEDED', 'SUPERSEDED', 'SUBMITTED']);
    assert.deepEqual(
      rows.map((r) => r.expiresAt?.toISOString() ?? null),
      [E1, E2, null, E3],
    );
    assert.deepEqual(
      rows.map((r) => r.fileUrl),
      [fileKey(iban, 'iban-a'), fileKey(iban, 'iban-a'), fileKey(iban, 'iban-b'), fileKey(iban, 'iban-c')],
    );
    // Across every Operator this run created: never more than one current row per (operator, type).
    const grouped = await prisma.tvdeOperatorDocument.groupBy({
      by: ['operatorId', 'type'],
      where: { operatorId: { in: operatorIds }, isCurrent: true },
      _count: { _all: true },
    });
    assert.ok(grouped.length > 0);
    assert.ok(grouped.every((g) => g._count._all === 1));
  });

  // --- 10, 11, 12, 19: IMT exclusion and invalid input ---------------------------------------
  await test('imtLicenceCertificateExpiresAt is 422 with an Admin-entered explanation; nothing changes', async () => {
    const before = await countDocs(main.operatorId);
    const imtBefore = await currentOf(main.operatorId, 'IMT_LICENCE_CERTIFICATE');
    for (const body of [
      { imtLicenceCertificateExpiresAt: E1 },
      { imtLicenceCertificateExpiresAt: E1, imtLicenceCertificateKey: fileKey(main, 'imt-new') },
      { imtLicenceCertificateExpiresAt: null },
      { ibanProofKey: fileKey(main, 'x'), imtLicenceCertificateExpiresAt: E1 },
    ]) {
      const response = await docs(main.token, body);
      assert.equal(response.status, 422, JSON.stringify(body));
      assert.match(JSON.stringify(response.body), /Admin records it after reviewing/);
    }
    assert.equal(await countDocs(main.operatorId), before);
    const imtAfter = await currentOf(main.operatorId, 'IMT_LICENCE_CERTIFICATE');
    assert.deepEqual(imtAfter, imtBefore);
    assert.equal(imtAfter.expiresAt, null);
    await licenceUnchanged(main.operatorId);
  });

  await test('IMT certificate versioning still works, and a new IMT version has no expiry', async () => {
    const response = await docs(main.token, { imtLicenceCertificateKey: fileKey(main, 'imt-v2') });
    assert.equal(response.status, 200);
    const rows = await versions(main.operatorId, 'IMT_LICENCE_CERTIFICATE');
    assert.deepEqual(rows.map((r) => [r.version, r.isCurrent, r.status]), [
      [1, false, 'SUPERSEDED'],
      [2, true, 'SUBMITTED'],
    ]);
    assert.equal(rows[1].expiresAt, null);
    await licenceUnchanged(main.operatorId);
  });

  await test('a stray licenceExpiresAt (Step 3) is still ignored and the request still succeeds', async () => {
    const before = await countDocs(main.operatorId);
    const response = await docs(main.token, {
      ibanProofKey: fileKey(main, 'ibanProofKey'),
      licenceExpiresAt: '2099-01-01T00:00:00Z',
      licenceIssuedAt: '2000-01-01T00:00:00Z',
    });
    assert.equal(response.status, 200);
    assert.equal(await countDocs(main.operatorId), before, 'and it created no version');
    await licenceUnchanged(main.operatorId);
    const operator = await prisma.tvdeOperator.findUniqueOrThrow({ where: { id: main.operatorId } });
    assert.equal(operator.licenceIssuedAt, null);
  });

  await test('invalid expiry values are 422 and persist nothing', async () => {
    const before = await prisma.tvdeOperatorDocument.findMany({
      where: { operatorId: main.operatorId },
      orderBy: [{ type: 'asc' }, { version: 'asc' }],
    });
    const invalid: Array<[string, unknown]> = [
      ['null', null],
      ['empty string', ''],
      ['date-only', '2030-12-31'],
      ['offset', '2030-12-31T00:00:00+01:00'],
      ['local time (no Z)', '2030-12-31T00:00:00'],
      ['impossible date', '2030-02-30T00:00:00Z'],
      ['not a date', 'tomorrow'],
      ['number', 1893456000000],
      ['boolean', true],
      ['object', { at: E1 }],
    ];
    for (const [urlField, expiryField] of SUPPORTED) {
      for (const [label, value] of invalid) {
        const response = await docs(main.token, { [urlField]: fileKey(main, 'inv'), [expiryField]: value });
        assert.equal(response.status, 422, `${expiryField}: ${label}`);
        assert.equal(response.body.success, false);
      }
    }
    assert.equal((await docs(main.token, {})).status, 422, 'an empty body');
    assert.equal(
      (await docs(main.token, { ibanProofKey: fileKey(main, 'bad'), ibanProofExpiresAt: E1, photoUrl: 'nope' })).status,
      422,
      'URL validation still applies next to a valid expiry',
    );
    const after = await prisma.tvdeOperatorDocument.findMany({
      where: { operatorId: main.operatorId },
      orderBy: [{ type: 'asc' }, { version: 'asc' }],
    });
    assert.deepEqual(after, before, 'every document row is exactly as it was');
    await licenceUnchanged(main.operatorId);
  });

  await test('each of the five fields works on its own, as an expiry-only change', async () => {
    for (const [, expiryField, type] of SUPPORTED) {
      const current = await currentOf(main.operatorId, type);
      const next = new Date(Date.UTC(2040, 0, 1 + current.version)).toISOString();
      const response = await docs(main.token, { [expiryField]: next });
      assert.equal(response.status, 200, expiryField);
      const updated = await currentOf(main.operatorId, type);
      assert.equal(updated.version, current.version + 1, type);
      assert.equal(updated.fileUrl, current.fileUrl);
      assert.equal(updated.expiresAt?.toISOString(), next);
    }
  });

  // --- 13, 14, 15: who can edit, and re-verification ------------------------------------------
  await test('SUBMITTED, UNDER_REVIEW, APPROVED, SUSPENDED and DEACTIVATED Operators cannot edit', async () => {
    for (const status of ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'SUSPENDED', 'DEACTIVATED'] as const) {
      const target = await operatorWithToken(`ro${status.slice(0, 4).toLowerCase()}`, status);
      await prisma.tvdeOperatorDocument.create({
        data: {
          operatorId: target.operatorId,
          type: IBAN,
          fileUrl: fileKey(target, `ro-${status}`),
          expiresAt: new Date(E1),
          uploadedById: target.userId,
        },
      });
      const before = await versions(target.operatorId, IBAN);
      for (const body of [
        { ibanProofExpiresAt: E2 },
        { ibanProofKey: fileKey(target, 'new'), ibanProofExpiresAt: E2 },
        { ibanProofKey: fileKey(target, 'new') },
      ]) {
        const response = await docs(target.token, body);
        assert.equal(response.status, 403, `${status} ${JSON.stringify(body)}`);
      }
      assert.deepEqual(await versions(target.operatorId, IBAN), before, status);
    }
  });

  await test('a REJECTED Operator can edit; its VERIFIED document gets a new SUBMITTED version', async () => {
    const rejected = await operatorWithToken('rej', 'REJECTED');
    const reviewedAt = new Date('2026-05-01T10:00:00.000Z');
    const verified = await prisma.tvdeOperatorDocument.create({
      data: {
        operatorId: rejected.operatorId,
        type: 'REPRESENTATIVE_ID_FRONT',
        fileUrl: fileKey(rejected, 'rej-front'),
        expiresAt: new Date(E1),
        status: 'VERIFIED',
        reviewedAt,
        reviewedById: admin.id,
        uploadedById: rejected.userId,
      },
    });
    const refused = await prisma.tvdeOperatorDocument.create({
      data: {
        operatorId: rejected.operatorId,
        type: 'IBAN_PROOF',
        fileUrl: fileKey(rejected, 'rej-iban'),
        expiresAt: new Date(E1),
        status: 'REJECTED',
        reviewedAt,
        reviewedById: admin.id,
        rejectionReason: 'Blurry scan',
        uploadedById: rejected.userId,
      },
    });

    const response = await docs(rejected.token, {
      representativeIdFrontExpiresAt: E2,
      ibanProofExpiresAt: E2,
    });
    assert.equal(response.status, 200);

    const front = await versions(rejected.operatorId, 'REPRESENTATIVE_ID_FRONT');
    assert.equal(front.length, 2);
    assert.equal(front[1].status, 'SUBMITTED', 'a changed expiry needs a fresh review');
    assert.equal(front[1].reviewedAt, null);
    assert.equal(front[1].reviewedById, null);
    assert.equal(front[1].expiresAt?.toISOString(), E2);
    assert.equal(front[1].fileUrl, verified.fileUrl);
    // The old row keeps its review history and its expiry; only its current/status flags moved.
    assert.equal(front[0].id, verified.id);
    assert.equal(front[0].status, 'SUPERSEDED');
    assert.equal(front[0].isCurrent, false);
    assert.equal(front[0].reviewedAt?.toISOString(), reviewedAt.toISOString());
    assert.equal(front[0].reviewedById, admin.id);
    assert.equal(front[0].expiresAt?.toISOString(), E1);

    const iban2 = await versions(rejected.operatorId, IBAN);
    assert.equal(iban2[0].id, refused.id);
    assert.equal(iban2[0].rejectionReason, 'Blurry scan', 'the rejection history is preserved');
    assert.equal(iban2[0].reviewedById, admin.id);
    assert.equal(iban2[1].status, 'SUBMITTED');
    assert.equal(iban2[1].rejectionReason, null);
    await licenceUnchanged(rejected.operatorId);
  });

  // --- 16: responses --------------------------------------------------------------------------
  await test('the documents, status and admin pending responses expose the stored expiry', async () => {
    const viewer = await operatorWithToken('view', 'DRAFT');
    const patch = await docs(viewer.token, {
      ibanProofKey: fileKey(viewer, 'view-iban'),
      ibanProofExpiresAt: E2,
      representativeIdFrontKey: fileKey(viewer, 'view-front'),
      imtLicenceCertificateKey: fileKey(viewer, 'view-imt'),
    });
    assert.equal(patch.status, 200);
    const fromPatch = (patch.body.data.documents as Json[]).find((d) => d.type === IBAN);
    assert.equal(fromPatch?.expiresAt, E2);
    assert.equal(
      (patch.body.data.documents as Json[]).find((d) => d.type === 'REPRESENTATIVE_ID_FRONT')?.expiresAt,
      null,
    );
    assert.equal(
      (patch.body.data.documents as Json[]).find((d) => d.type === 'IMT_LICENCE_CERTIFICATE')?.expiresAt,
      null,
    );

    const status = await call('GET', '/operator/onboarding/status', viewer.token);
    assert.equal(status.status, 200);
    const fromStatus = (status.body.data.operator.documents as Json[]).find((d) => d.type === IBAN);
    assert.equal(fromStatus?.expiresAt, E2);
    assert.ok('issuedAt' in (fromStatus ?? {}), 'the full document row is returned');

    // Once submitted, the Admin queue lists the same current documents with their expiry.
    await prisma.tvdeOperator.update({
      where: { id: viewer.operatorId },
      data: { status: 'SUBMITTED', submittedAt: new Date() },
    });
    await prisma.user.update({ where: { id: viewer.userId }, data: { status: 'PENDING_VERIFICATION' } });
    const pending = await call('GET', '/kyc/pending?role=TVDE_OPERATOR&limit=100', adminToken);
    assert.equal(pending.status, 200);
    const item = (pending.body.data.items as Json[]).find((i) => i.id === viewer.userId);
    assert.ok(item, 'the Operator is in the admin queue');
    assert.equal(
      (item.tvdeOperatorProfile.documents as Json[]).find((d) => d.type === IBAN)?.expiresAt,
      E2,
    );
  });

  // --- 17: legacy route -----------------------------------------------------------------------
  await test('the legacy /fleet route accepts the new fields and keeps its old response shape', async () => {
    const legacy = await operatorWithToken('legacy', 'DRAFT');
    const response = await call('PATCH', '/fleet/onboarding/documents', legacy.token, {
      idProofFrontKey: fileKey(legacy, 'legacy-front'),
      representativeIdFrontExpiresAt: E1,
      ibanProofKey: fileKey(legacy, 'legacy-iban'),
      ibanProofExpiresAt: E2,
    });
    assert.equal(response.status, 200);
    assert.equal((await currentOf(legacy.operatorId, 'REPRESENTATIVE_ID_FRONT')).expiresAt?.toISOString(), E1);
    assert.equal((await currentOf(legacy.operatorId, IBAN)).expiresAt?.toISOString(), E2);

    const data = response.body.data as Json;
    assert.equal(data.idProofFrontUrl, fileKey(legacy, 'legacy-front'), 'the old field names are kept');
    assert.equal(data.ibanProofUrl, fileKey(legacy, 'legacy-iban'));
    assert.equal('documents' in data, false);
    assert.equal(JSON.stringify(data).includes('ExpiresAt'), false, 'no expiry field appears in the old shape');
    assert.equal(JSON.stringify(data).includes('expiresAt'), false);
    assert.equal('tradingName' in data, false);

    const imt = await call('PATCH', '/fleet/onboarding/documents', legacy.token, {
      imtLicenceCertificateExpiresAt: E1,
    });
    assert.equal(imt.status, 422, 'the IMT expiry is refused on the old route too');
    await licenceUnchanged(legacy.operatorId);
  });

  // --- 18: status races -----------------------------------------------------------------------
  await test('an update waiting on the lock cannot write over a status change that commits first', async () => {
    const racer = await operatorWithToken('race1', 'REJECTED');
    await prisma.tvdeOperatorDocument.create({
      data: {
        operatorId: racer.operatorId,
        type: IBAN,
        fileUrl: fileKey(racer, 'race-iban'),
        expiresAt: new Date(E1),
        uploadedById: racer.userId,
      },
    });
    const before = await versions(racer.operatorId, IBAN);

    // Another transaction holds the lock and, before committing, moves the Operator out of the
    // editable states. The update has already passed its first (unlocked) status check.
    const holder = await holdAccountLock(racer.userId, async (tx) => {
      await tx.tvdeOperator.update({ where: { id: racer.operatorId }, data: { status: 'SUBMITTED' } });
    });
    const request = docs(racer.token, { ibanProofExpiresAt: E2, photoUrl: publicUrl('race-photo') });
    await waitForLockWaiters(1);
    assert.ok(await isPending(request), 'the update is blocked while the lock is held');
    assert.deepEqual(await versions(racer.operatorId, IBAN), before, 'nothing written yet');

    holder.release();
    await holder.done;
    const response = await request;
    assert.equal(response.status, 403, 'it saw SUBMITTED under the lock');
    assert.deepEqual(await versions(racer.operatorId, IBAN), before, 'no document was written');
    const operator = await prisma.tvdeOperator.findUniqueOrThrow({ where: { id: racer.operatorId } });
    assert.equal(operator.status, 'SUBMITTED', 'the other change is intact');
    assert.equal(operator.photoUrl, null, 'and the photo was not written either');
    await licenceUnchanged(racer.operatorId);
  });

  await test('against a real block-user the update is all-or-nothing and never lands after the block', async () => {
    const racer = await operatorWithToken('race2', 'DRAFT');
    await prisma.tvdeOperatorDocument.create({
      data: {
        operatorId: racer.operatorId,
        type: IBAN,
        fileUrl: fileKey(racer, 'race2-iban'),
        expiresAt: new Date(E1),
        uploadedById: racer.userId,
      },
    });
    const holder = await holdAccountLock(racer.userId);
    // Both are real HTTP requests parked behind the same lock; the database picks who goes first.
    const update = docs(racer.token, { ibanProofExpiresAt: E2 });
    const block = call('PATCH', `/kyc/${racer.userId}/block-user`, adminToken, { reason: 'Test block' });
    await waitForLockWaiters(2);
    assert.ok(await isPending(update));
    assert.ok(await isPending(block));
    holder.release();
    await holder.done;
    const [updated, blocked] = await Promise.all([update, block]);

    assert.equal(blocked.status, 200);
    const operator = await prisma.tvdeOperator.findUniqueOrThrow({ where: { id: racer.operatorId } });
    assert.equal(operator.status, 'SUSPENDED');
    const rows = await versions(racer.operatorId, IBAN);
    if (updated.status === 200) {
      assert.equal(rows.length, 2, 'the update went first and is complete');
      assert.equal(rows[1].expiresAt?.toISOString(), E2);
    } else {
      assert.equal(updated.status, 403, 'the block went first, so the update was refused');
      assert.equal(rows.length, 1, 'and wrote nothing');
      assert.equal(rows[0].expiresAt?.toISOString(), E1);
    }
    assert.equal(rows.filter((r) => r.isCurrent).length, 1);
    await licenceUnchanged(racer.operatorId);
  });

  await test('the IMT licence expiry of every Operator in this run was never changed', async () => {
    const rows = await prisma.tvdeOperator.findMany({ where: { id: { in: operatorIds } } });
    assert.ok(rows.length >= 10);
    for (const row of rows) {
      assert.equal(row.licenceExpiresAt?.toISOString(), LICENCE.toISOString(), row.tradingName ?? row.id);
      assert.equal(row.licenceIssuedAt, null);
    }
    const imtRows = await prisma.tvdeOperatorDocument.findMany({
      where: { operatorId: { in: operatorIds }, type: 'IMT_LICENCE_CERTIFICATE' },
    });
    assert.ok(imtRows.length > 0);
    assert.ok(imtRows.every((r) => r.expiresAt === null), 'no IMT document row has an expiry');
  });

  // block-user sends its notification without being awaited. Let that write land before cleanup
  // deletes the users, so no late insert fails on a deleted user.
  let lastCount = -1;
  for (let stable = 0, polls = 0; stable < 3 && polls < 40; polls += 1) {
    const count = await prisma.notification.count({ where: { userId: { in: userIds } } });
    stable = count === lastCount ? stable + 1 : 0;
    lastCount = count;
    await sleep(50);
  }

  console.log(`\n${passed} tests passed`);
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

const cleanup = async (): Promise<void> => {
  // Memberships and Operators reference users with Restrict, so they go before the users.
  await prisma.operatorMember.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.tvdeOperatorDocument.deleteMany({ where: { operatorId: { in: operatorIds } } });
  await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
  const removable = await withoutAuditedUsers(prisma, userIds);
  await prisma.user.deleteMany({ where: { id: { in: removable } } });
};

run()
  .then(async () => {
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error('❌ Test run failed:', err);
    await cleanup().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
    redis.disconnect();
    process.exit(1);
  });
