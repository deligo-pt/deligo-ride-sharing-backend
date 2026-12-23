// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:driver-document-upload`.
import './helpers/isolated-redis-db';
import './helpers/local-only-env';
import { storage } from './helpers/driver-document-upload-test-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import type { User as UserRow } from '@prisma/client';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { config } from '../src/config';
import { redis } from '../src/utils/redis';
import { cleanup, mkDriver, mkSession, mkUser, runner } from './helpers/kyc-fixtures';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/** POST /driver-documents/uploads over HTTP, with the real authentication and database. */

const { section, test, finish } = runner();

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PDF = Buffer.from('%PDF-1.7\n%test\n');

let base = '';

const tokenFor = async (user: User): Promise<{ token: string; sessionId: string }> => {
  const sessionId = await mkSession(user.id);
  const token = jwt.sign(
    { sub: user.id, role: user.role, sessionId, jti: crypto.randomUUID() },
    config.jwt.accessSecret,
    { algorithm: 'HS256', expiresIn: 300 },
  );
  return { token, sessionId };
};

interface Upload {
  token?: string;
  fields?: Record<string, string>;
  files?: Array<{ field?: string; bytes: Buffer; type: string; name?: string }>;
  path?: string;
}

const post = async ({
  token,
  fields = { documentType: 'DRIVING_LICENCE', role: 'FRONT' },
  files = [{ bytes: PNG, type: 'image/png' }],
  path = '/driver-documents/uploads',
}: Upload) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  for (const file of files) {
    form.append(
      file.field ?? 'file',
      new Blob([new Uint8Array(file.bytes)], { type: file.type }),
      file.name ?? 'photo.png',
    );
  }
  const res = await fetch(`${base}/api/v1${path}`, {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: form,
  });
  const body = (await res.json()) as { data?: Record<string, unknown>; code?: string };
  return { status: res.status, headers: res.headers, body, text: JSON.stringify(body) };
};

const driverToken = async (userStatus: 'ACTIVE' | 'PENDING_VERIFICATION' = 'ACTIVE') => {
  const driver = await mkDriver({ userStatus, documentStatus: null });
  return { ...driver, ...(await tokenFor(driver.user)) };
};

/** A refused request must reach neither storage nor, by extension, a URL. */
const refused = async (upload: Upload, status: number): Promise<string> => {
  const before = storage.puts.length;
  const res = await post(upload);
  assert.equal(res.status, status, res.text);
  assert.equal(storage.puts.length, before, 'something was written to storage');
  return res.text;
};

async function main(): Promise<void> {
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await redis.flushdb();

  section('Who may upload');

  await test('no token is 401', async () => {
    await refused({}, 401);
  });

  await test('customers, operators, admins and super admins are 403', async () => {
    for (const role of ['CUSTOMER', 'TVDE_OPERATOR', 'ADMIN', 'SUPER_ADMIN'] as const) {
      const user = await mkUser(role as 'ADMIN');
      await refused({ token: (await tokenFor(user)).token }, 403);
    }
  });

  await test('a suspended driver and a revoked session are 401', async () => {
    const suspended = await driverToken();
    await prisma.user.update({ where: { id: suspended.user.id }, data: { status: 'SUSPENDED' } });
    await refused({ token: suspended.token }, 401);

    const revoked = await driverToken();
    await prisma.session.update({
      where: { id: revoked.sessionId },
      data: { isRevoked: true, revokedReason: 'LOGGED_OUT' },
    });
    await refused({ token: revoked.token }, 401);
  });

  await test('a driver without a live profile is 404', async () => {
    const noProfile = await mkUser('DRIVER');
    await refused({ token: (await tokenFor(noProfile)).token }, 404);

    const deleted = await driverToken();
    await prisma.driverProfile.update({
      where: { id: deleted.profileId },
      data: { isDeleted: true },
    });
    await refused({ token: deleted.token }, 404);
  });

  section('A successful upload');

  await test('a pending driver gets a private key and no URL', async () => {
    const d = await driverToken('PENDING_VERIFICATION');
    const res = await post({
      token: d.token,
      files: [{ bytes: PNG, type: 'image/png', name: '../../Maria Silva licence.exe' }],
    });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.headers.get('cache-control'), 'no-store');

    const data = res.body.data!;
    const sha256 = crypto.createHash('sha256').update(PNG).digest('hex');
    assert.match(
      data.storageKey as string,
      new RegExp(`^driver-documents/${d.profileId}/DRIVING_LICENCE/[0-9a-f-]{36}\\.png$`),
    );
    assert.deepEqual(data, {
      storageKey: data.storageKey,
      documentType: 'DRIVING_LICENCE',
      role: 'FRONT',
      mimeType: 'image/png',
      sizeBytes: PNG.length,
      contentSha256: sha256,
    });
    assert.ok(!res.text.includes('http'), 'the response carries a URL');

    const put = storage.puts.at(-1)!;
    assert.equal(put.Bucket, 'private-bucket');
    assert.equal(put.Key, data.storageKey);
    assert.equal(put.ContentType, 'image/png');
    // What a download will answer with: the signed link does not override it.
    assert.equal(put.ContentDisposition, 'inline; filename="driving-licence-front.png"');
    assert.deepEqual(put.Body, PNG);
    assert.deepEqual(put.Metadata, {
      'uploaded-by': d.user.id,
      'document-type': 'DRIVING_LICENCE',
      'file-role': 'FRONT',
      sha256,
    });
  });

  await test('uploading writes no document row and changes no KYC standing', async () => {
    const d = await driverToken();
    assert.equal((await post({ token: d.token })).status, 201);
    const profile = await prisma.driverProfile.findUniqueOrThrow({
      where: { id: d.profileId },
      include: { document: true, documentRecords: true },
    });
    assert.equal(profile.document, null);
    assert.deepEqual(profile.documentRecords, []);
    assert.equal(profile.kycStatus, 'NOT_SUBMITTED');
  });

  await test('each driver writes under their own profile only', async () => {
    const [a, b] = [await driverToken(), await driverToken()];
    const keys = [];
    for (const d of [a, b]) {
      const res = await post({ token: d.token });
      keys.push(String(res.body.data!.storageKey));
    }
    assert.ok(keys[0].startsWith(`driver-documents/${a.profileId}/`));
    assert.ok(keys[1].startsWith(`driver-documents/${b.profileId}/`));
  });

  await test('every document type uploads, with a PDF where allowed', async () => {
    const d = await driverToken();
    for (const [documentType, role, bytes, type] of [
      ['IDENTITY_DOCUMENT', 'BACK', PDF, 'application/pdf'],
      ['DRIVER_SELFIE', 'SINGLE', PNG, 'image/png'],
      ['PROOF_OF_ADDRESS', 'SINGLE', PDF, 'application/pdf'],
      ['TAX_ID', 'SINGLE', PDF, 'application/pdf'],
    ] as const) {
      const res = await post({
        token: d.token,
        fields: { documentType, role },
        files: [{ bytes, type }],
      });
      assert.equal(res.status, 201, `${documentType}: ${res.text}`);
      assert.match(
        storage.puts.at(-1)!.ContentDisposition!,
        type === 'application/pdf' ? /^attachment;/ : /^inline;/,
        documentType,
      );
    }
  });

  section('Refused input');

  await test('wrong type/role pairs and unknown fields are refused', async () => {
    const { token } = await driverToken();
    for (const fields of [
      { documentType: 'DRIVING_LICENCE', role: 'SINGLE' },
      { documentType: 'TAX_ID', role: 'FRONT' },
      { documentType: 'PASSPORT', role: 'SINGLE' },
      { documentType: 'TAX_ID', folder: 'general' },
      { documentType: 'TAX_ID', role: 'SINGLE', folder: 'general' },
    ] as Record<string, string>[]) {
      const res = await post({ token, fields });
      assert.ok(res.status === 400 || res.status === 422, `${JSON.stringify(fields)}: ${res.text}`);
    }
  });

  await test('content that does not match its declared type is refused', async () => {
    const { token } = await driverToken();
    for (const file of [
      { bytes: Buffer.from('<script>alert(1)</script>'), type: 'image/png' },
      { bytes: PNG, type: 'application/pdf' },
      { bytes: Buffer.alloc(0), type: 'image/png' },
    ]) {
      assert.match(await refused({ token, files: [file] }, 400), /INVALID_FILE_CONTENT/);
    }
    assert.match(
      await refused(
        {
          token,
          fields: { documentType: 'DRIVER_SELFIE', role: 'SINGLE' },
          files: [{ bytes: PDF, type: 'application/pdf' }],
        },
        400,
      ),
      /must be an image/,
    );
  });

  await test('disallowed type, no file, two files, wrong field and oversize are refused', async () => {
    const { token } = await driverToken();
    const png = { bytes: PNG, type: 'image/png' };
    assert.match(
      await refused({ token, files: [{ bytes: PNG, type: 'text/html' }] }, 400),
      /INVALID_FILE_TYPE/,
    );
    assert.match(await refused({ token, files: [] }, 400), /NO_FILE/);
    await refused({ token, files: [png, png] }, 400);
    await refused({ token, files: [{ ...png, field: 'files' }] }, 400);
    const huge = Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]);
    await refused({ token, files: [{ bytes: huge, type: 'image/png' }] }, 413);
  });

  section('Storage problems');

  await test('a storage failure is a 503 that reveals nothing internal', async () => {
    const { token } = await driverToken();
    storage.fail = true;
    try {
      const text = await refused({ token }, 503);
      assert.match(text, /PRIVATE_STORAGE_UNAVAILABLE/);
      assert.ok(!text.includes('secret-internal-endpoint'), text);
      assert.ok(!text.includes('driver-documents/'), text);
    } finally {
      storage.fail = false;
    }
  });

  await test('without a private bucket it is a 503, never a write to the public one', async () => {
    const { token } = await driverToken();
    const rustfs = config.rustfs as unknown as { privateBucket?: string };
    rustfs.privateBucket = undefined;
    try {
      assert.match(await refused({ token }, 503), /PRIVATE_STORAGE_UNAVAILABLE/);
    } finally {
      rustfs.privateBucket = 'private-bucket';
    }
  });

  section('The shared upload API is unchanged');

  await test('POST /upload still writes to the public bucket and returns the same fields', async () => {
    for (const user of [(await driverToken()).user, await mkUser('CUSTOMER' as 'ADMIN')]) {
      const res = await post({
        token: (await tokenFor(user)).token,
        path: '/upload',
        fields: { folder: 'kyc-documents' },
      });
      assert.equal(res.status, 201, res.text);
      assert.deepEqual(Object.keys(res.body.data!), [
        'key',
        'url',
        'originalName',
        'mimetype',
        'size',
      ]);
      assert.equal(storage.puts.at(-1)!.Bucket, 'public-bucket');
    }
  });

  server.close();
}

main()
  .catch((err) => {
    console.error('❌ Driver document upload tests could not run:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(process.exitCode ?? finish());
  });
