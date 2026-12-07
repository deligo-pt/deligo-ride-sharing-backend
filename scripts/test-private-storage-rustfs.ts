/**
 * The private bucket against a real RustFS: what is written can be read back with credentials or
 * an unexpired signed link, and with nothing else.
 *
 * SAFETY. Opt-in and local only. It never reads .env: pass a throwaway LOCAL RustFS in
 * PRIVATE_STORAGE_TEST_URL. It refuses any host other than localhost/127.0.0.1 and creates its own
 * bucket there, which it does not remove, so use a container that is thrown away afterwards:
 *   docker run -d --rm --name rustfs-private-test -p 127.0.0.1:59000:9000 \
 *     -e RUSTFS_ACCESS_KEY=testaccess -e RUSTFS_SECRET_KEY=testsecret123 rustfs/rustfs:latest
 *   PRIVATE_STORAGE_TEST_URL=http://127.0.0.1:59000 PRIVATE_STORAGE_TEST_ACCESS_KEY=testaccess \
 *     PRIVATE_STORAGE_TEST_SECRET_KEY=testsecret123 npm run test:private-storage-rustfs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

const endpoint = process.env.PRIVATE_STORAGE_TEST_URL;
const accessKey = process.env.PRIVATE_STORAGE_TEST_ACCESS_KEY;
const secretKey = process.env.PRIVATE_STORAGE_TEST_SECRET_KEY;
if (!endpoint || !accessKey || !secretKey || !LOCAL_HOSTS.has(new URL(endpoint).hostname)) {
  console.error(
    '⛔ Refusing to run: set PRIVATE_STORAGE_TEST_URL (localhost/127.0.0.1 only) and the two ' +
      'PRIVATE_STORAGE_TEST_*_KEY variables. See the header of this file. Nothing was run.',
  );
  process.exit(1);
}

const bucket = `throwaway-private-${crypto.randomBytes(4).toString('hex')}`;
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: '/dev/null',
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://x:x@localhost:5432/unused',
  JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_chars_long',
  JWT_REFRESH_SECRET: 'test_refresh_secret_that_is_at_least_32_chars',
  RUSTFS_ENDPOINT: endpoint,
  RUSTFS_ACCESS_KEY: accessKey,
  RUSTFS_SECRET_KEY: secretKey,
  RUSTFS_BUCKET: 'throwaway-public',
  RUSTFS_PRIVATE_BUCKET: bucket,
  RUSTFS_SIGNING_ENDPOINT: endpoint,
  RUSTFS_SIGNED_URL_TTL_SECONDS: '120',
});

let passed = 0;
const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`  ✅ ${name}`);
};

async function main(): Promise<void> {
  // Loaded here so that the settings above are in place first.
  /* eslint-disable @typescript-eslint/no-require-imports */
  const storage =
    require('../src/utils/private-storage.util') as typeof import('../src/utils/private-storage.util');
  const { rustfsClient } =
    require('../src/utils/rustfs.util') as typeof import('../src/utils/rustfs.util');
  const { config } = require('../src/config') as typeof import('../src/config');
  /* eslint-enable @typescript-eslint/no-require-imports */

  console.log('🧪 Private bucket against a real RustFS\n');

  const key = `driver-documents/profile/TAX_ID/${crypto.randomUUID()}.pdf`;
  const body = Buffer.from('%PDF-1.7\nprivate\n');
  const metadata = { 'uploaded-by': 'user-1', 'file-role': 'SINGLE' };
  const anonymous = (path: string, init?: RequestInit) => fetch(`${endpoint}/${path}`, init);
  const readBack = async (): Promise<Buffer> => {
    const res = await rustfsClient.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return Buffer.from(await res.Body!.transformToByteArray());
  };

  await test('the bucket is created, and a second start finds it', async () => {
    await storage.ensurePrivateBucketExists();
    await storage.ensurePrivateBucketExists();
  });

  await test('an upload keeps its bytes, content type and metadata', async () => {
    await storage.putPrivateObject({ key, body, contentType: 'application/pdf', metadata });
    assert.deepEqual(await readBack(), body);
    const head = await rustfsClient.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    assert.equal(head.ContentType, 'application/pdf');
    assert.equal(head.ContentLength, body.length);
    assert.deepEqual(head.Metadata, metadata);
  });

  await test('anonymous read, head and listing are refused', async () => {
    for (const [label, res] of [
      ['GET', await anonymous(`${bucket}/${key}`)],
      ['HEAD', await anonymous(`${bucket}/${key}`, { method: 'HEAD' })],
      ['LIST', await anonymous(`${bucket}?list-type=2`)],
    ] as const) {
      assert.ok([401, 403].includes(res.status), `${label} answered ${res.status}`);
      assert.ok(!(await res.text()).includes('private\n'), label);
    }
  });

  await test('anonymous overwrite and delete are refused, and the file is intact', async () => {
    for (const init of [{ method: 'PUT', body: 'replaced' }, { method: 'DELETE' }]) {
      const res = await anonymous(`${bucket}/${key}`, init);
      assert.ok([401, 403].includes(res.status), `${init.method} answered ${res.status}`);
    }
    assert.deepEqual(await readBack(), body);
  });

  await test('a submission can read back what was uploaded, and sees a missing file as missing', async () => {
    assert.deepEqual(await storage.headPrivateObject(key), {
      contentType: 'application/pdf',
      sizeBytes: body.length,
      metadata,
    });
    assert.equal(await storage.headPrivateObject(`${key}.missing`), null);
  });

  const sign = () =>
    storage.signPrivateDownloadUrl({
      key,
      contentType: 'application/pdf',
      contentDisposition: 'attachment; filename="tax-id-single.pdf"',
    });
  const denied = async (url: string, label: string): Promise<void> => {
    const res = await fetch(url);
    assert.ok([400, 401, 403].includes(res.status), `${label} answered ${res.status}`);
    assert.ok(!(await res.text()).includes('private\n'), label);
  };

  await test('a signed link returns the exact file and headers', async () => {
    const res = await fetch((await sign()).url);
    assert.equal(res.status, 200, String(res.status));
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), body);
    assert.equal(res.headers.get('content-type'), 'application/pdf');
    assert.equal(
      res.headers.get('content-disposition'),
      'attachment; filename="tax-id-single.pdf"',
    );
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
  });

  await test('an altered link is refused: signature, key, lifetime, method', async () => {
    const { url } = await sign();
    const altered = (change: (u: URL) => void): string => {
      const copy = new URL(url);
      change(copy);
      return copy.toString();
    };
    await denied(
      altered((u) => u.searchParams.set('X-Amz-Signature', '0'.repeat(64))),
      'signature',
    );
    await denied(
      altered((u) => (u.pathname = u.pathname.replace('TAX_ID', 'DRIVER_SELFIE'))),
      'another key',
    );
    await denied(
      altered((u) => u.searchParams.set('X-Amz-Expires', '3600')),
      'longer lifetime',
    );
    const write = await fetch(url, { method: 'PUT', body: 'replaced' });
    assert.ok([400, 401, 403].includes(write.status), `PUT answered ${write.status}`);
    assert.deepEqual(await readBack(), body);
  });

  await test('an expired link is refused', async () => {
    (config.rustfs as { signedUrlTtlSeconds: number }).signedUrlTtlSeconds = 2;
    const { url, expiresAt } = await sign();
    assert.equal((await fetch(url)).status, 200);
    await new Promise((resolve) => setTimeout(resolve, expiresAt.getTime() - Date.now() + 2000));
    await denied(url, 'expired link');
  });

  console.log(`\n✅ ${passed} private bucket tests passed`);
}

main().catch((err) => {
  console.error('❌ Private bucket tests failed:', err);
  process.exit(1);
});
