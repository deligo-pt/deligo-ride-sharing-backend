// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:driver-document-download`.
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/local-only-env';
import './helpers/driver-document-upload-test-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import type { DriverDocumentFileRole, DriverDocumentType, User as UserRow } from '@prisma/client';
import type { Request } from 'express';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { config } from '../src/config';
import { redis } from '../src/utils/redis';
import { persistErrorLog } from '../src/utils/errorLogger';
import {
  cleanup,
  mkAdmin,
  mkDriver,
  mkSession,
  mkUser,
  runner,
  sleep,
} from './helpers/kyc-fixtures';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/**
 * GET /driver-documents/files/:fileId/download-url over HTTP, with the real authentication and
 * database. Signing is offline; nothing is sent to storage.
 */

const { section, test, finish } = runner();
const settings = config.rustfs as unknown as {
  privateBucket?: string;
  signingEndpoint?: string;
};

let base = '';
const recordIds: string[] = [];

/** Everything the process logs, so a test can look for audit lines and for leaks. */
const logged: string[] = [];
for (const level of ['log', 'info', 'warn', 'error'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]): void => {
    logged.push(args.map(String).join(' '));
    original(...args);
  };
}
const auditEntries = (): Array<Record<string, unknown>> =>
  logged
    .filter((line) => line.startsWith('[AUDIT] '))
    .map((line) => JSON.parse(line.slice('[AUDIT] '.length)) as Record<string, unknown>);

const tokenFor = async (user: User): Promise<string> =>
  jwt.sign(
    {
      sub: user.id,
      role: user.role,
      sessionId: await mkSession(user.id),
      jti: crypto.randomUUID(),
    },
    config.jwt.accessSecret,
    { algorithm: 'HS256', expiresIn: 300 },
  );

const mkFile = async (
  driver: { user: User; profileId: string },
  options: {
    type?: DriverDocumentType;
    role?: DriverDocumentFileRole;
    storageKey?: string | null;
    legacyUrl?: string;
    mimeType?: string;
  } = {},
) => {
  const type = options.type ?? 'DRIVING_LICENCE';
  const record = await prisma.driverDocumentRecord.create({
    data: {
      driverProfileId: driver.profileId,
      type,
      version: recordIds.length + 1,
      uploadedById: driver.user.id,
      documentNumber: 'AB-998877',
    },
  });
  recordIds.push(record.id);
  const storageKey =
    options.storageKey === undefined
      ? `driver-documents/${driver.profileId}/${type}/${crypto.randomUUID()}.jpg`
      : options.storageKey;
  const file = await prisma.driverDocumentFile.create({
    data: {
      documentRecordId: record.id,
      role: options.role ?? 'FRONT',
      storageKey,
      legacyUrl: options.legacyUrl,
      mimeType: storageKey ? (options.mimeType ?? 'image/jpeg') : null,
      sizeBytes: storageKey ? 10 : null,
      uploadedById: driver.user.id,
    },
  });
  return { id: file.id, recordId: record.id, storageKey };
};

const get = async (fileId: string, token?: string) => {
  const res = await fetch(`${base}/api/v1/driver-documents/files/${fileId}/download-url`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  const body = (await res.json()) as {
    data?: { url: string; expiresAt: string };
    code?: string;
    message?: string;
  };
  return { status: res.status, headers: res.headers, body, text: JSON.stringify(body) };
};

/** A refusal carries no link and no key, and writes no audit line. */
const refused = async (fileId: string, token: string | undefined, status: number) => {
  const before = auditEntries().length;
  const res = await get(fileId, token);
  assert.equal(res.status, status, res.text);
  assert.ok(!res.text.includes('X-Amz-'), res.text);
  assert.ok(!/driver-documents\/[0-9a-f-]{36}\//.test(res.text), res.text);
  assert.equal(auditEntries().length, before, 'a refusal was audited as a download');
  return res;
};

const driver = async (userStatus: 'ACTIVE' | 'PENDING_VERIFICATION' = 'ACTIVE') => {
  const fixture = await mkDriver({ userStatus, documentStatus: null });
  return { ...fixture, token: await tokenFor(fixture.user) };
};

async function main(): Promise<void> {
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await redis.flushdb();

  const owner = await driver();
  const other = await driver();
  const file = await mkFile(owner);
  const admin = await mkAdmin();
  const adminToken = await tokenFor(admin);

  section('Ownership and roles');

  await test('a driver gets a 120 second link to their own file, without an audit line', async () => {
    const before = auditEntries().length;
    const res = await get(file.id, owner.token);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Object.keys(res.body.data!), ['url', 'expiresAt']);
    const url = new URL(res.body.data!.url);
    assert.equal(url.origin, 'http://files.test:9000');
    assert.equal(url.pathname, `/private-bucket/${file.storageKey}`);
    assert.equal(url.searchParams.get('X-Amz-Expires'), '120');
    assert.deepEqual(
      [...url.searchParams.keys()].filter((name) => name.startsWith('response-')),
      ['response-cache-control'],
    );
    const left = new Date(res.body.data!.expiresAt).getTime() - Date.now();
    assert.ok(left > 110_000 && left <= 120_000, `expires in ${left} ms`);
    assert.equal(auditEntries().length, before);
  });

  await test('a pending driver reads their own file', async () => {
    const pending = await driver('PENDING_VERIFICATION');
    const pdf = await mkFile(pending, { mimeType: 'application/pdf' });
    const res = await get(pdf.id, pending.token);
    assert.equal(res.status, 200, res.text);
  });

  await test("another driver's file looks exactly like a missing one", async () => {
    const theirs = await refused(file.id, other.token, 404);
    const missing = await refused(crypto.randomUUID(), other.token, 404);
    assert.deepEqual(
      [theirs.body.code, theirs.body.message],
      [missing.body.code, missing.body.message],
    );
  });

  await test('no token is 401; customers and operators are 403', async () => {
    await refused(file.id, undefined, 401);
    for (const role of ['CUSTOMER', 'TVDE_OPERATOR'] as const) {
      const user = await mkUser(role as 'ADMIN');
      await refused(file.id, await tokenFor(user), 403);
    }
  });

  await test('a suspended driver and a suspended admin are 401', async () => {
    const suspended = await driver();
    const own = await mkFile(suspended);
    await prisma.user.update({ where: { id: suspended.user.id }, data: { status: 'SUSPENDED' } });
    await refused(own.id, suspended.token, 401);

    const blockedAdmin = await mkUser('ADMIN');
    const token = await tokenFor(blockedAdmin);
    await prisma.user.update({ where: { id: blockedAdmin.id }, data: { status: 'SUSPENDED' } });
    await refused(file.id, token, 401);
  });

  await test('a deleted driver profile is 404 for driver and admin', async () => {
    const gone = await driver();
    const own = await mkFile(gone);
    await prisma.driverProfile.update({ where: { id: gone.profileId }, data: { isDeleted: true } });
    await refused(own.id, gone.token, 404);
    await refused(own.id, adminToken, 404);
  });

  await test('a malformed id is refused, and a key cannot be asked for', async () => {
    await refused('not-an-id', owner.token, 422);
    await refused(encodeURIComponent(file.storageKey!), owner.token, 422);
  });

  section('Admin audit');

  await test('every admin and super admin link writes one audit line with ids only', async () => {
    const superAdmin = await mkUser('SUPER_ADMIN' as 'ADMIN');
    for (const user of [admin, superAdmin, admin]) {
      const before = auditEntries().length;
      const res = await get(file.id, await tokenFor(user));
      assert.equal(res.status, 200, res.text);
      const added = auditEntries().slice(before);
      assert.equal(added.length, 1);
      const { at, ip, ...entry } = added[0];
      assert.ok(at && ip);
      assert.deepEqual(entry, {
        event: 'driver_document.download_link_issued',
        actorId: user.id,
        actorRole: user.role,
        fileId: file.id,
        documentRecordId: file.recordId,
        driverProfileId: owner.profileId,
        documentType: 'DRIVING_LICENCE',
        fileRole: 'FRONT',
        linkExpiresAt: res.body.data!.expiresAt,
      });
    }
  });

  section('Legacy and unsafe rows');

  await test('a legacy file gets no link: 409 for owner and admin, 404 for others', async () => {
    const legacyUrl = `${config.rustfs.endpoint}/public-bucket/kyc-documents/old.jpg`;
    const legacy = await mkFile(owner, { role: 'SINGLE', storageKey: null, legacyUrl });
    for (const token of [owner.token, adminToken]) {
      const res = await refused(legacy.id, token, 409);
      assert.equal(res.body.code, 'LEGACY_FILE');
      assert.ok(!res.text.includes('old.jpg'), res.text);
    }
    await refused(legacy.id, other.token, 404);
  });

  await test("a row naming a key outside its driver's folder is never signed", async () => {
    for (const storageKey of [
      `driver-documents/${other.profileId}/TAX_ID/x.pdf`,
      'kyc-documents/public-looking.jpg',
    ]) {
      const bad = await mkFile(owner, { storageKey });
      await refused(bad.id, owner.token, 404);
      await refused(bad.id, adminToken, 404);
    }
  });

  section('Missing configuration and error redaction');

  await test('without a signing address or private bucket it is a 503 and not audited', async () => {
    for (const setting of ['signingEndpoint', 'privateBucket'] as const) {
      const value = settings[setting];
      settings[setting] = undefined;
      try {
        for (const token of [owner.token, adminToken]) {
          const res = await refused(file.id, token, 503);
          assert.equal(res.body.code, 'PRIVATE_STORAGE_UNAVAILABLE');
        }
        // Ownership is decided first, whatever the configuration.
        await refused(file.id, other.token, 404);
      } finally {
        settings[setting] = value;
      }
    }
  });

  await test('a signing failure is a 503 that logs no key or link', async () => {
    const value = settings.signingEndpoint;
    settings.signingEndpoint = 'not a url';
    const from = logged.length;
    try {
      await refused(file.id, owner.token, 503);
    } finally {
      settings.signingEndpoint = value;
    }
    assert.ok(!logged.slice(from).join('\n').includes(file.storageKey!));
  });

  await test('nothing logged so far holds a key, a signature or a document number', async () => {
    const everything = logged.join('\n');
    for (const leak of [file.storageKey!, 'X-Amz-Signature', 'AB-998877']) {
      assert.ok(!everything.includes(leak), `logged: ${leak}`);
    }
  });

  await test('the error table stores them redacted', async () => {
    const link = (await get(file.id, owner.token)).body.data!.url;
    const signature = new URL(link).searchParams.get('X-Amz-Signature')!;
    const path = `/redaction-check/${crypto.randomUUID()}`;
    persistErrorLog(
      {
        originalUrl: `${path}?X-Amz-Signature=${signature}`,
        method: 'POST',
        ip: '127.0.0.1',
        get: () => undefined,
        body: {
          storageKey: file.storageKey,
          documentNumber: 'AB-998877',
          imtDriverRegistrationNumber: 'IMT-5544',
          note: link,
        },
        query: { 'X-Amz-Signature': signature },
      } as unknown as Request,
      {
        statusCode: 500,
        message: `fetch ${link} failed`,
        stack: `Error: NoSuchKey ${file.storageKey}\n documentNumber: "AB-998877"`,
      },
    );

    let row = null;
    for (let i = 0; i < 50 && !row; i += 1) {
      row = await prisma.errorLog.findFirst({ where: { path } });
      if (!row) await sleep(100);
    }
    assert.ok(row, 'no error row was written');
    const stored = JSON.stringify(row);
    for (const leak of [signature, file.storageKey!, 'AB-998877', 'IMT-5544']) {
      assert.ok(!stored.includes(leak), `stored: ${leak}`);
    }
    await prisma.errorLog.delete({ where: { id: row.id } });
  });

  server.close();
}

main()
  .catch((err) => {
    console.error('❌ Driver document download tests could not run:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    // The document rows are protected by foreign keys, so they go before the users.
    await prisma.driverDocumentFile.deleteMany({ where: { documentRecordId: { in: recordIds } } });
    await prisma.driverDocumentRecord.deleteMany({ where: { id: { in: recordIds } } });
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(process.exitCode ?? finish());
  });
