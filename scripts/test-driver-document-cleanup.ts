// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:driver-document-cleanup`.
import './helpers/isolated-redis-db';
import './helpers/local-only-env';
import { storage } from './helpers/driver-document-upload-test-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app';
import { config } from '../src/config';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { cleanupOrphanedUploads } from '../src/modules/driver-document/driver-document.cleanup';
import { cleanup, runner } from './helpers/kyc-fixtures';
import { api, newDriver, ok, privateBody, upload } from './helpers/private-document-flow';

/** The orphaned upload cleanup against the real database; storage is an in-memory fake. */

const { section, test, finish } = runner();
const HOUR = 3600_000;

const age = (key: string, hours: number): void => {
  storage.puts.find((put) => put.Key === key)!.LastModified = new Date(Date.now() - hours * HOUR);
};
const plant = (Bucket: string, Key: string, hours: number): void => {
  storage.puts.push({
    Bucket,
    Key,
    Body: Buffer.from('x'),
    ContentType: 'image/jpeg',
    LastModified: new Date(Date.now() - hours * HOUR),
  });
};
const exists = (key: string) => storage.puts.some((put) => put.Key === key);

async function main(): Promise<void> {
  const server = createApp().listen(0);
  api.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const d = await newDriver();
  const submitted = await privateBody(d, 'DRIVING_LICENCE');
  await ok('POST', '/driver-documents', d.token, submitted);
  const rejected = await privateBody(d, 'TAX_ID');
  const { record } = await ok('POST', '/driver-documents', d.token, rejected);
  await prisma.driverDocumentRecord.update({
    where: { id: record.id },
    data: { status: 'REJECTED' },
  });
  const referenced = [...submitted.files, ...rejected.files].map((file) => file.storageKey);

  const orphans = [
    await upload(d, 'TAX_ID', 'SINGLE'),
    await upload(d, 'DRIVER_SELFIE', 'SINGLE'),
    await upload(d, 'IDENTITY_DOCUMENT', 'FRONT'),
  ];
  const recent = await upload(d, 'PROOF_OF_ADDRESS', 'SINGLE');
  for (const key of [...referenced, ...orphans]) age(key, 25);
  age(recent, 23.5);

  const foreign = `driver-documents/${d.profileId}/notes.txt`;
  plant('private-bucket', foreign, 100);
  const publicObject = `driver-documents/${d.profileId}/TAX_ID/${crypto.randomUUID()}.jpg`;
  plant('public-bucket', publicObject, 100);
  const outside = `contracts/${crypto.randomUUID()}.pdf`;
  plant('private-bucket', outside, 100);

  const everything = () => storage.puts.map((put) => put.Key).sort();

  section('Orphaned upload cleanup');
  await test('by default it only reports', async () => {
    const before = everything();
    const result = await cleanupOrphanedUploads({ pageSize: 2 });
    assert.deepEqual(result, {
      dryRun: true,
      retentionHours: 24,
      scanned: referenced.length + orphans.length + 2,
      referenced: referenced.length,
      orphaned: orphans.length,
      deleted: 0,
      failed: 0,
      unrecognised: 1,
    });
    assert.deepEqual(everything(), before);
    assert.equal(storage.deletes.length, 0);
  });

  await test('the retention can be lengthened, never shortened', async () => {
    for (const retentionHours of [23, 1, 0, Number.NaN]) {
      await assert.rejects(cleanupOrphanedUploads({ apply: true, retentionHours }), RangeError);
    }
    assert.equal((await cleanupOrphanedUploads({ retentionHours: 48 })).orphaned, 0);
    assert.equal(storage.deletes.length, 0);
  });

  await test('when the database cannot answer, nothing is deleted', async () => {
    const delegate = prisma.driverDocumentFile as unknown as { findMany: unknown };
    const real = delegate.findMany;
    delegate.findMany = async () => {
      throw new Error('database unavailable');
    };
    try {
      await assert.rejects(cleanupOrphanedUploads({ apply: true }), /database unavailable/);
    } finally {
      delegate.findMany = real;
    }
    assert.equal(storage.deletes.length, 0);
  });

  await test('a failed delete is counted and the object is kept for the next run', async () => {
    storage.fail = true;
    try {
      const result = await cleanupOrphanedUploads({ apply: true });
      assert.deepEqual([result.deleted, result.failed], [0, orphans.length]);
    } finally {
      storage.fail = false;
    }
    assert.ok(orphans.every(exists));
  });

  await test('it deletes old unreferenced uploads from the private bucket and nothing else', async () => {
    const result = await cleanupOrphanedUploads({ apply: true, pageSize: 2 });
    assert.deepEqual([result.deleted, result.failed], [orphans.length, 0]);
    assert.deepEqual(storage.deletes.map((x) => x.Key).sort(), [...orphans].sort());
    assert.ok(storage.deletes.every((x) => x.Bucket === 'private-bucket'));
    for (const key of [...referenced, recent, foreign, publicObject, outside]) {
      assert.ok(exists(key), `deleted: ${key}`);
    }
    const rows = await prisma.driverDocumentFile.findMany({
      where: { documentRecord: { driverProfileId: d.profileId } },
    });
    assert.ok(rows.every((file) => exists(file.storageKey!)));
  });

  await test('without a private bucket it does nothing', async () => {
    const rustfs = config.rustfs as unknown as { privateBucket?: string };
    const before = everything();
    rustfs.privateBucket = undefined;
    try {
      await assert.rejects(cleanupOrphanedUploads({ apply: true }));
    } finally {
      rustfs.privateBucket = 'private-bucket';
    }
    assert.deepEqual(everything(), before);
  });

  server.close();
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(process.exitCode ?? finish());
  });
