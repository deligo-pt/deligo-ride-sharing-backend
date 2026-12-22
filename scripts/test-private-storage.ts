/**
 * The pure parts of private Driver Documents: content detection, document/role rules,
 * configuration rules, the private bucket check, link signing and log redaction. Storage is an
 * in-memory fake (signing is offline); no database, Redis or network.
 *
 *   npm run test:private-storage
 */
import './helpers/rustfs-test-env';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { S3Client } from '@aws-sdk/client-s3';
import { config } from '../src/config';
import { detectFileType } from '../src/utils/file-signature.util';
import {
  ensurePrivateBucketExists,
  putPrivateObject,
  signPrivateDownloadUrl,
} from '../src/utils/private-storage.util';
import { redactContacts, redactForLog, redactUrl } from '../src/utils/redact';
import { DriverDocumentValidation } from '../src/modules/driver-document/driver-document.validation';

const sent: Array<{ name: string; bucket: unknown }> = [];
let headStatus: number | undefined;
(S3Client.prototype as unknown as { send: unknown }).send = async (command: {
  constructor: { name: string };
  input: { Bucket?: unknown };
}) => {
  const { name } = command.constructor;
  sent.push({ name, bucket: command.input.Bucket });
  if (name === 'HeadBucketCommand' && headStatus) {
    throw Object.assign(new Error('head failed'), { $metadata: { httpStatusCode: headStatus } });
  }
  return {};
};

const settings = config as unknown as {
  isProduction: boolean;
  rustfs: { privateBucket?: string; signingEndpoint?: string; signedUrlTtlSeconds: number };
};

const root = path.resolve(__dirname, '..');
const loadEnv = (overrides: Record<string, string>) =>
  spawnSync(
    process.execPath,
    [
      '-r',
      'ts-node/register/transpile-only',
      '-e',
      "const { env } = require('./src/config/env'); console.log('BUCKET', String(env.RUSTFS_PRIVATE_BUCKET)); console.log('LINK', String(env.RUSTFS_SIGNING_ENDPOINT), env.RUSTFS_SIGNED_URL_TTL_SECONDS);",
    ],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        DOTENV_CONFIG_PATH: '/dev/null',
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://x:x@localhost:5432/x',
        JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_chars_long',
        JWT_REFRESH_SECRET: 'test_refresh_secret_that_is_at_least_32_chars',
        RUSTFS_ENDPOINT: 'http://rustfs.test:9000',
        RUSTFS_ACCESS_KEY: 'ak',
        RUSTFS_SECRET_KEY: 'sk',
        RUSTFS_BUCKET: 'public-bucket',
        ...overrides,
      },
    },
  );

let passed = 0;
const test = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
  sent.length = 0;
  headStatus = undefined;
  settings.isProduction = false;
  settings.rustfs.privateBucket = 'private-bucket';
  settings.rustfs.signingEndpoint = 'https://files.example.test';
  settings.rustfs.signedUrlTtlSeconds = 120;
  await fn();
  passed += 1;
  console.log(`  ✅ ${name}`);
};

const object = {
  key: 'k',
  body: Buffer.from('x'),
  contentType: 'image/png',
  contentDisposition: 'inline; filename="a.png"',
  metadata: {},
};

async function main(): Promise<void> {
  console.log('🧪 Private storage tests\n');

  await test('content detection recognises the four types and nothing else', () => {
    const cases: Array<[string, Buffer, string | null]> = [
      ['jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'],
      ['png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png'],
      ['webp', Buffer.from('RIFF\0\0\0\0WEBPVP8 '), 'image/webp'],
      ['pdf', Buffer.from('%PDF-1.7\n'), 'application/pdf'],
      ['other RIFF', Buffer.from('RIFF\0\0\0\0WAVEfmt '), null],
      ['html', Buffer.from('<html></html>'), null],
      ['pdf not at the start', Buffer.from(' %PDF-1.7'), null],
      ['truncated png', Buffer.from([0x89, 0x50]), null],
      ['empty', Buffer.alloc(0), null],
    ];
    for (const [label, bytes, expected] of cases) {
      assert.equal(detectFileType(bytes), expected, label);
    }
  });

  await test('licence and ID take FRONT/BACK; the other documents take SINGLE', () => {
    const accepted = (documentType: string, role: string): boolean =>
      DriverDocumentValidation.upload.body.safeParse({ documentType, role }).success;
    for (const type of ['DRIVING_LICENCE', 'IDENTITY_DOCUMENT']) {
      assert.deepEqual(
        ['FRONT', 'BACK', 'SINGLE'].map((role) => accepted(type, role)),
        [true, true, false],
        type,
      );
    }
    for (const type of ['DRIVER_SELFIE', 'PROOF_OF_ADDRESS', 'TAX_ID']) {
      assert.deepEqual(
        ['FRONT', 'BACK', 'SINGLE'].map((role) => accepted(type, role)),
        [false, false, true],
        type,
      );
    }
    // The legacy spelling and unknown fields are refused.
    assert.equal(accepted('DRIVING_LICENSE', 'FRONT'), false);
    assert.equal(
      DriverDocumentValidation.upload.body.safeParse({
        documentType: 'TAX_ID',
        role: 'SINGLE',
        storageKey: 'driver-documents/x',
      }).success,
      false,
    );
  });

  await test('configuration: optional, blank is unset, never the public bucket', () => {
    for (const overrides of [{}, { RUSTFS_PRIVATE_BUCKET: '  ' }] as Record<string, string>[]) {
      const run = loadEnv(overrides);
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /BUCKET undefined/);
    }
    assert.equal(loadEnv({ RUSTFS_PRIVATE_BUCKET: 'private-bucket' }).status, 0);
    for (const same of ['public-bucket', ' public-bucket ']) {
      const run = loadEnv({ RUSTFS_PRIVATE_BUCKET: same });
      assert.equal(run.status, 1, `accepted "${same}"`);
      assert.match(run.stderr, /must differ from RUSTFS_BUCKET/);
    }
  });

  await test('without a private bucket nothing is sent, and the upload is a 503', async () => {
    settings.rustfs.privateBucket = undefined;
    await ensurePrivateBucketExists();
    await assert.rejects(putPrivateObject(object), { statusCode: 503 });
    assert.equal(sent.length, 0);
  });

  await test('an upload goes to the private bucket only', async () => {
    await putPrivateObject(object);
    assert.deepEqual(sent, [{ name: 'PutObjectCommand', bucket: 'private-bucket' }]);
  });

  await test('startup creates a missing bucket outside production, and sets no policy', async () => {
    headStatus = 404;
    await ensurePrivateBucketExists();
    assert.deepEqual(
      sent.map((s) => [s.name, s.bucket]),
      [
        ['HeadBucketCommand', 'private-bucket'],
        ['CreateBucketCommand', 'private-bucket'],
      ],
    );
  });

  await test('startup never creates a bucket in production or on another error', async () => {
    for (const [isProduction, status] of [
      [true, 404],
      [false, 403],
    ] as const) {
      sent.length = 0;
      settings.isProduction = isProduction;
      headStatus = status;
      await ensurePrivateBucketExists();
      assert.deepEqual(
        sent.map((s) => s.name),
        ['HeadBucketCommand'],
      );
    }
  });

  await test('link settings: 120 s by default, 300 s at most, https in production', () => {
    for (const overrides of [
      {},
      { RUSTFS_SIGNING_ENDPOINT: '', RUSTFS_SIGNED_URL_TTL_SECONDS: ' ' },
    ] as Record<string, string>[]) {
      const run = loadEnv(overrides);
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /LINK undefined 120/);
    }
    assert.match(loadEnv({ RUSTFS_SIGNED_URL_TTL_SECONDS: '300' }).stdout, /LINK undefined 300/);
    for (const ttl of ['301', '0', '-5', '1.5', 'soon']) {
      assert.equal(loadEnv({ RUSTFS_SIGNED_URL_TTL_SECONDS: ttl }).status, 1, ttl);
    }
    assert.equal(loadEnv({ RUSTFS_SIGNING_ENDPOINT: 'not a url' }).status, 1);

    const production = {
      NODE_ENV: 'production',
      SMTP_USER: 'u',
      SMTP_PASS: 'p',
      BULKGATE_APPLICATION_ID: 'i',
      BULKGATE_APPLICATION_TOKEN: 't',
      JWT_SECRET: 'Qm7vX2pL9sRt4WyZ8bNc3HdF6gJk1AeU',
      JWT_ACCESS_SECRET: 'Zx5cV8nM2qW7eR4tY9uI3oP6aS1dF0gH',
      JWT_REFRESH_SECRET: 'Lk4jH7gF2dS9aP6oI3uY8tR5eW1qM0nB',
      ADMIN_FRONTEND_URL: 'https://admin.example.test',
      DATA_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      // Production requires an explicit payment provider; these are throwaway values, never sent anywhere.
      PAYMENT_DEFAULT_PROVIDER: 'STRIPE',
      STRIPE_SECRET_KEY: 'sk_test_throwaway',
      STRIPE_WEBHOOK_SECRET: 'whsec_throwaway',
      PAYMENT_RETURN_URL: 'https://app.example.test/payments/return',
      PAYMENT_CANCEL_URL: 'https://app.example.test/payments/cancel',
    };
    const secure = loadEnv({ ...production, RUSTFS_SIGNING_ENDPOINT: 'https://f.example.test' });
    assert.equal(secure.status, 0, secure.stderr);
    const plain = loadEnv({ ...production, RUSTFS_SIGNING_ENDPOINT: 'http://f.example.test' });
    assert.equal(plain.status, 1);
    assert.match(plain.stderr, /must use https in production/);
  });

  await test('a link is signed for the client address, with the configured lifetime', async () => {
    for (const ttl of [120, 300]) {
      settings.rustfs.signedUrlTtlSeconds = ttl;
      const before = Date.now();
      const { url, expiresAt } = await signPrivateDownloadUrl('driver-documents/p/TAX_ID/a.pdf');
      const parsed = new URL(url);
      assert.equal(parsed.origin, 'https://files.example.test');
      assert.equal(parsed.pathname, '/private-bucket/driver-documents/p/TAX_ID/a.pdf');
      assert.equal(parsed.searchParams.get('X-Amz-Expires'), String(ttl));
      assert.match(parsed.searchParams.get('X-Amz-Signature')!, /^[0-9a-f]{64}$/);
      assert.deepEqual(
        [...parsed.searchParams].filter(([name]) => /^response-|checksum/i.test(name)),
        [['response-cache-control', 'no-store']],
      );
      assert.ok(Math.abs(expiresAt.getTime() - before - ttl * 1000) <= 1500, 'expiresAt');
    }
    assert.equal(sent.length, 0, 'signing sent a request');
  });

  await test('no signing address or bucket means no link, never the internal address', async () => {
    const sign = () => signPrivateDownloadUrl('k');
    settings.rustfs.signingEndpoint = undefined;
    await assert.rejects(sign(), { statusCode: 503, code: 'PRIVATE_STORAGE_UNAVAILABLE' });
    settings.rustfs.signingEndpoint = 'https://files.example.test';
    settings.rustfs.privateBucket = undefined;
    await assert.rejects(sign(), { statusCode: 503 });
  });

  await test('log redaction hides keys, document numbers and signatures', async () => {
    const key = 'driver-documents/3f2a/DRIVING_LICENCE/9c1e.jpg';
    const { url } = await signPrivateDownloadUrl(key);
    const signature = new URL(url).searchParams.get('X-Amz-Signature')!;
    const leaks = [signature, 'X-Amz-Credential=ak', key, '9c1e.jpg', 'AB-998877', 'IMT-5544'];
    const clean = (value: unknown, label: string): string => {
      const text = JSON.stringify(value);
      for (const leak of leaks) assert.ok(!text.includes(leak), `${label} leaks ${leak}: ${text}`);
      return text;
    };

    const fields = clean(
      redactForLog({
        storageKey: key,
        storage_keys: [key],
        documentNumber: 'AB-998877',
        licenceDocumentNumber: 'AB-998877',
        imtDriverRegistrationNumber: 'IMT-5544',
        nested: [{ DocumentNumber: 'AB-998877' }],
        'X-Amz-Signature': signature,
        note: `could not read ${url}`,
        documentType: 'TAX_ID',
      }),
      'fields',
    );
    assert.ok(fields.includes('TAX_ID'), 'an ordinary field was hidden');

    clean(redactContacts(`GET ${url} failed`), 'signed URL in a message');
    clean(redactContacts(`bad query X-Amz-Signature=${signature}&x=1`), 'bare signature');
    clean(redactContacts(`NoSuchKey: ${key}`), 'bare key');
    clean(
      redactContacts(
        `Invalid value { documentNumber: "AB-998877", imtDriverRegistrationNumber: 'IMT-5544', "storageKey":"x/9c1e.jpg" }`,
      ),
      'database error',
    );
    clean(redactUrl(`/cb?X-Amz-Signature=${signature}&X-Amz-Credential=ak&page=2`), 'query');

    // API paths and unrelated links stay readable.
    for (const harmless of [
      '/api/v1/driver-documents/uploads',
      '/api/v1/driver-documents/files/8d7e/download-url',
      'see https://example.test/help?page=2',
    ]) {
      assert.equal(redactContacts(harmless), harmless);
    }
  });

  console.log(`\n✅ ${passed} private storage tests passed`);
}

main().catch((err) => {
  console.error('❌ Private storage tests failed:', err);
  process.exit(1);
});
