/**
 * Part 11, Phase 1.1 Step 2: DriverDocument expiry dates are returned by the KYC API responses.
 *
 * Goes through the real app over HTTP (driver and admin logins) and checks, for every response
 * that carries the document selector:
 *  - the four expiry fields are present, with the stored value or null;
 *  - the document keeps exactly its previous fields plus the four new ones (nothing else leaks);
 *  - authorization is unchanged (no token -> 401, driver on admin routes -> 403).
 *
 * Endpoints covered:
 *   GET /kyc/status, GET /kyc/documents/me, GET /drivers/me (dashboard),
 *   GET /kyc/documents/pending, GET /kyc/documents/all, GET /kyc/profiles/pending,
 *   GET /kyc/pending (admin), and the POST /kyc/documents response.
 *
 * Needs a LOCAL database and Redis (see scripts/helpers/local-only-env.ts, which refuses anything
 * else) and NODE_ENV=development. Everything it creates is removed at the end. It clears the
 * local `rl:*` rate-limit keys between calls, as the other HTTP tests do.
 * Run: `pnpm run test:kyc-expiry-responses`.
 */
import './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcrypt';
import { createApp } from '../src/app';
import { config } from '../src/config';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { withAdminMfa } from './helpers/admin-mfa';
import { legacyKycSubmit } from './helpers/legacy-kyc-submit';

const RUN = crypto.randomBytes(3).toString('hex');
const PASSWORD = 'Test@12345';
const LICENCE_EXPIRY = '2031-06-30T00:00:00.000Z';
const NATIONAL_ID_EXPIRY = '2032-02-01T00:00:00.000Z';

/** The document fields the API returned before Step 2. */
const PREVIOUS_KEYS = [
  'id',
  'drivingLicenseUrl',
  'nationalIdUrl',
  'driverSelfieUrl',
  'proofOfAddressUrl',
  'taxIdUrl',
  'verificationStatus',
  'reviewNote',
  'rejectionReason',
  'reviewedAt',
  'createdAt',
  'updatedAt',
];
const EXPIRY_KEYS = [
  'drivingLicenseExpiresAt',
  'nationalIdExpiresAt',
  'proofOfAddressExpiresAt',
  'taxIdExpiresAt',
];
const EXPECTED_KEYS = [...PREVIOUS_KEYS, ...EXPIRY_KEYS].sort();

const storageBase = (
  config.rustfs.publicUrl ?? `${config.rustfs.endpoint.replace(/\/+$/, '')}/${config.rustfs.bucket}`
).replace(/\/+$/, '');
const fileUrl = (name: string): string => `${storageBase}/kyc-documents/${RUN}-${name}.jpg`;

const DOCUMENTS = [
  { documentType: 'DRIVING_LICENSE', documentUrl: fileUrl('licence'), expiryDate: LICENCE_EXPIRY },
  { documentType: 'NATIONAL_ID', documentUrl: fileUrl('national-id') },
  { documentType: 'DRIVER_SELFIE', documentUrl: fileUrl('selfie') },
  { documentType: 'PROOF_OF_ADDRESS', documentUrl: fileUrl('address') },
  { documentType: 'TAX_ID', documentUrl: fileUrl('tax') },
];

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let passed = 0;
const userIds: string[] = [];

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`✅ ${name}`);
};

const createUser = async (role: 'DRIVER' | 'ADMIN', label: string) => {
  const email = `kycresp.${RUN}.${label}@deligo.test`;
  const user = await prisma.user.create({
    data: {
      email,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `KR${RUN}${label}`.toUpperCase().slice(0, 14),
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
  return { id: user.id, email };
};

const assertDocumentShape = (document: Json | null | undefined, where: string): Json => {
  assert.ok(document, `${where}: document must be present`);
  assert.deepEqual(Object.keys(document).sort(), EXPECTED_KEYS, `${where}: document keys`);
  return document;
};

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}/api/v1`;

  const clearRateLimits = async (): Promise<void> => {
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
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: (await response.json()) as Json };
  };
  const login = async (portal: 'driver' | 'admin', email: string): Promise<string> => {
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

  const driver = await createUser('DRIVER', 'd');
  const profile = await prisma.driverProfile.create({
    data: { userId: driver.id, kycStatus: 'PENDING_DOCS' },
  });
  const admin = await createUser('ADMIN', 'a');
  await prisma.adminProfile.create({ data: { userId: admin.id, accessLabel: 'SUPPORT', department: 'SUPPORT' } });

  const driverToken = await login('driver', driver.email);
  const adminToken = await login('admin', admin.email);

  await test('before any submission the document is still null (unchanged)', async () => {
    const status = await call('GET', '/kyc/status', driverToken);
    assert.equal(status.status, 200);
    assert.deepEqual(status.body.data, {
      isComplete: false,
      isFullyApproved: false,
      document: null,
    });
    const mine = await call('GET', '/kyc/documents/me', driverToken);
    assert.equal(mine.status, 200);
    assert.equal(mine.body.data, null);
  });

  await test('POST /kyc/documents without a licence expiry is still rejected (Step 1 intact)', async () => {
    const rejected = await legacyKycSubmit(
      profile.userId!,
      DOCUMENTS.map(({ expiryDate: _omit, ...rest }) => rest),
    );
    // Request-schema failures are 422 VALIDATION_ERROR (the service-level guard behind it is 400).
    assert.equal(rejected.status, 422);
    assert.ok(
      JSON.stringify(rejected.body).includes('expiryDate is required for DRIVING_LICENSE'),
      'the error names the missing licence expiry',
    );
    assert.equal(await prisma.driverDocument.count({ where: { driverProfileId: profile.id } }), 0);
  });

  await test('POST /kyc/documents response carries the licence expiry', async () => {
    const retired = await call('POST', '/kyc/documents', driverToken, { documents: DOCUMENTS });
    assert.equal(retired.status, 410);
    const submitted = await legacyKycSubmit(profile.userId!, DOCUMENTS);
    assert.equal(submitted.status, 201);
    const document = submitted.body.data.document as Json;
    assert.equal(document.drivingLicenseExpiresAt, LICENCE_EXPIRY);
    assert.equal(document.nationalIdExpiresAt, null);
    assert.equal(document.proofOfAddressExpiresAt, null);
    assert.equal(document.taxIdExpiresAt, null);
  });

  await test('GET /kyc/status returns the licence expiry; the other three are null', async () => {
    const response = await call('GET', '/kyc/status', driverToken);
    assert.equal(response.status, 200);
    assert.equal(response.body.data.isComplete, true);
    assert.equal(response.body.data.isFullyApproved, false);
    const document = assertDocumentShape(response.body.data.document, 'GET /kyc/status');
    assert.equal(document.drivingLicenseExpiresAt, LICENCE_EXPIRY);
    assert.equal(document.nationalIdExpiresAt, null);
    assert.equal(document.proofOfAddressExpiresAt, null);
    assert.equal(document.taxIdExpiresAt, null);
    // Existing fields keep their values.
    assert.equal(document.drivingLicenseUrl, fileUrl('licence'));
    assert.equal(document.taxIdUrl, fileUrl('tax'));
    assert.equal(document.verificationStatus, 'PENDING');
    assert.equal(document.reviewNote, null);
  });

  await test("GET /kyc/documents/me returns the driver's document with the expiry fields", async () => {
    const response = await call('GET', '/kyc/documents/me', driverToken);
    assert.equal(response.status, 200);
    const document = assertDocumentShape(response.body.data, 'GET /kyc/documents/me');
    assert.equal(document.drivingLicenseExpiresAt, LICENCE_EXPIRY);
    assert.equal(document.nationalIdExpiresAt, null);
    assert.equal(document.proofOfAddressExpiresAt, null);
    assert.equal(document.taxIdExpiresAt, null);
    assert.equal(document.nationalIdUrl, fileUrl('national-id'));
    assert.equal(document.verificationStatus, 'PENDING');
  });

  await test('GET /drivers/me (dashboard) returns the expiry fields inside profile.document', async () => {
    const response = await call('GET', '/drivers/me', driverToken);
    assert.equal(response.status, 200);
    const dashboard = response.body.data.profile as Json;
    assert.equal(dashboard.id, profile.id);
    assert.equal(dashboard.user.id, driver.id);
    assert.equal(dashboard.kycStatus, 'UNDER_REVIEW');
    const document = assertDocumentShape(dashboard.document, 'GET /drivers/me');
    assert.equal(document.drivingLicenseExpiresAt, LICENCE_EXPIRY);
    assert.equal(document.nationalIdExpiresAt, null);
    assert.equal(document.proofOfAddressExpiresAt, null);
    assert.equal(document.taxIdExpiresAt, null);
  });

  await test('the three optional expiry fields are read from the stored columns', async () => {
    // No API writes these yet (not part of this step); set them directly to prove the selector
    // returns whatever the database holds rather than a hard-coded null.
    await prisma.driverDocument.update({
      where: { driverProfileId: profile.id },
      data: { nationalIdExpiresAt: new Date(NATIONAL_ID_EXPIRY) },
    });
    const status = await call('GET', '/kyc/status', driverToken);
    assert.equal(status.body.data.document.nationalIdExpiresAt, NATIONAL_ID_EXPIRY);
    assert.equal(status.body.data.document.proofOfAddressExpiresAt, null);
    const mine = await call('GET', '/kyc/documents/me', driverToken);
    assert.equal(mine.body.data.nationalIdExpiresAt, NATIONAL_ID_EXPIRY);
    const dashboard = await call('GET', '/drivers/me', driverToken);
    assert.equal(dashboard.body.data.profile.document.nationalIdExpiresAt, NATIONAL_ID_EXPIRY);
    await prisma.driverDocument.update({
      where: { driverProfileId: profile.id },
      data: { nationalIdExpiresAt: null },
    });
  });

  await test('admin document lists include the expiry fields; shape is otherwise unchanged', async () => {
    for (const path of ['/kyc/documents/pending', '/kyc/documents/all']) {
      const response = await call('GET', path, adminToken);
      assert.equal(response.status, 200, path);
      const rows = response.body.data as Json[];
      const row = rows.find((r) => r.id === profile.id);
      assert.ok(row, `${path}: driver row present`);
      assert.deepEqual(
        Object.keys(row).sort(),
        ['document', 'driverReference', 'id', 'licenseNumber', 'user'],
        `${path}: row keys`,
      );
      assert.deepEqual(Object.keys(row.user).sort(), [
        'email',
        'firstName',
        'id',
        'lastName',
        'status',
      ]);
      const document = assertDocumentShape(row.document, path);
      assert.equal(document.drivingLicenseExpiresAt, LICENCE_EXPIRY);
      assert.equal(document.taxIdExpiresAt, null);
    }
  });

  await test('admin GET /kyc/profiles/pending includes the expiry fields', async () => {
    const response = await call('GET', '/kyc/profiles/pending', adminToken);
    assert.equal(response.status, 200);
    const row = (response.body.data.profiles as Json[]).find((p) => p.id === profile.id);
    assert.ok(row, 'driver profile present');
    const document = assertDocumentShape(row.document, '/kyc/profiles/pending');
    assert.equal(document.drivingLicenseExpiresAt, LICENCE_EXPIRY);
    assert.equal(document.nationalIdExpiresAt, null);
  });

  await test('admin GET /kyc/pending includes the expiry fields', async () => {
    const response = await call('GET', '/kyc/pending?role=DRIVER', adminToken);
    assert.equal(response.status, 200);
    const item = (response.body.data.items as Json[]).find((i) => i.id === driver.id);
    assert.ok(item, 'driver item present');
    const document = assertDocumentShape(item.driverProfile.document, '/kyc/pending');
    assert.equal(document.drivingLicenseExpiresAt, LICENCE_EXPIRY);
    assert.equal(document.proofOfAddressExpiresAt, null);
  });

  await test('authorization is unchanged: 401 without a token, 403 for a driver on admin routes', async () => {
    const adminPaths = [
      '/kyc/documents/pending',
      '/kyc/documents/all',
      '/kyc/profiles/pending',
      '/kyc/pending',
    ];
    for (const path of adminPaths) {
      assert.equal((await call('GET', path)).status, 401, `${path} without a token`);
      assert.equal((await call('GET', path, driverToken)).status, 403, `${path} as a driver`);
    }
    for (const path of ['/kyc/status', '/kyc/documents/me', '/drivers/me']) {
      assert.equal((await call('GET', path)).status, 401, `${path} without a token`);
      assert.equal((await call('GET', path, adminToken)).status, 403, `${path} as an admin`);
    }
  });

  console.log(`\n${passed} tests passed`);
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

const cleanup = async (): Promise<void> => {
  const owned = { driverProfile: { userId: { in: userIds } } };
  await prisma.driverDocumentFile.deleteMany({ where: { documentRecord: owned } });
  await prisma.driverDocumentRecord.deleteMany({ where: owned });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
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
