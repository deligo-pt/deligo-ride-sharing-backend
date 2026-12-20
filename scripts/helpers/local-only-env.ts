// Must be the first import of any script that writes data: it runs before src/ opens connections.
//
// What it guarantees (see local-only-rules.ts for the checks themselves):
//  - NODE_ENV is "development", never production.
//  - DATABASE_URL (and DIRECT_URL, if set) name a throwaway database on localhost, REDIS_URL is
//    local. Otherwise the process exits before anything under src/ is imported.
//  - Nothing leaves the machine: outgoing axios calls and non-local fetch calls throw, S3/RustFS
//    sends throw, Firebase push sends throw, and the e-mail and SMS providers have no credentials.
//
// A blocked call is counted in `network`, so a test can assert that none was attempted.
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import axios from 'axios';
import { S3Client } from '@aws-sdk/client-s3';
import * as firebaseAdmin from 'firebase-admin';
import { evaluateLocalOnlyEnv, isLocalUrl } from './local-only-rules';

const problems = evaluateLocalOnlyEnv(process.env);

if (problems.length > 0) {
  console.error(
    `⛔ Refusing to run: this script writes data and only runs against a throwaway local database.\n   ${problems.join('\n   ')}`,
  );
  process.exit(1);
}

// Placeholder credentials: without them the SMS client only logs, and the check below that no
// provider call was made would pass even if the test-number guard were broken.
process.env.BULKGATE_APPLICATION_ID = 'local-test-placeholder';
process.env.BULKGATE_APPLICATION_TOKEN = 'local-test-placeholder';

// A developer's .env may hold real mail credentials. Blanking them (dotenv never overrides a
// variable that is already set) keeps every test off the real mail server: e-mail then takes the
// development fallback, which only logs. Tests that need a configured mailer set it themselves.
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.RESEND_API_KEY = '';
process.env.PAYMENT_DEFAULT_PROVIDER = 'MOCK';
// Throwaway signing key for the offline mock gateway; it exists only in these local test processes.
process.env.PAYMENT_MOCK_WEBHOOK_SECRET = 'local-test-mock-webhook-secret';
process.env.STRIPE_SECRET_KEY = '';
process.env.STRIPE_PUBLISHABLE_KEY = '';
process.env.STRIPE_WEBHOOK_SECRET = '';

// No real Firebase credentials: generate a throwaway service-account file so Admin SDK
// initialisation succeeds, then block every push send below. The key never leaves this machine.
const firebaseFixturePath = path.join(
  os.tmpdir(),
  'deligo-local-only-firebase-service-account.json',
);
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
fs.writeFileSync(
  firebaseFixturePath,
  JSON.stringify({
    type: 'service_account',
    project_id: 'local-only-no-project',
    private_key_id: 'local-only-no-key-id',
    private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    client_email: 'local-only-no-service-account@local-only-no-project.iam.gserviceaccount.com',
    client_id: '000000000000000000000',
    token_uri: 'https://oauth2.googleapis.com/token',
  }),
);
process.env.FIREBASE_SERVICE_ACCOUNT_PATH = firebaseFixturePath;
delete process.env.GOOGLE_APPLICATION_CREDENTIALS;

export const network = {
  /** Outgoing axios POST/PUT/PATCH/DELETE calls that were stopped (kept for older tests). */
  blockedPosts: 0,
  /** Every outgoing axios call that was stopped, whatever the method. */
  blockedRequests: 0,
  /** fetch calls to a host other than this machine. */
  blockedFetches: 0,
  /** S3 / RustFS commands that were stopped. */
  blockedStorageCalls: 0,
  /** Firebase push sends that were stopped. */
  blockedPushes: 0,
};

// Keep the run offline and deterministic: routing falls back to straight-line distance, and any
// outgoing call (the BulkGate SMS API, an identity provider) is counted and blocked.
const blockedAxios = (message: string, isWrite: boolean) => async (): Promise<never> => {
  network.blockedRequests += 1;
  if (isWrite) network.blockedPosts += 1;
  throw new Error(message);
};

axios.get = blockedAxios('routing providers are disabled in this test', false);
axios.post = blockedAxios('outgoing POST requests are disabled in this test', true);
axios.put = blockedAxios('outgoing PUT requests are disabled in this test', true);
axios.patch = blockedAxios('outgoing PATCH requests are disabled in this test', true);
axios.delete = blockedAxios('outgoing DELETE requests are disabled in this test', true);
axios.head = blockedAxios('outgoing HEAD requests are disabled in this test', false);
axios.request = blockedAxios('outgoing requests are disabled in this test', true);

// fetch is how a test talks to its own in-process server, so only calls to this machine pass.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!isLocalUrl(target)) {
    network.blockedFetches += 1;
    throw new Error(`fetch to a non-local host is disabled in this test (${new URL(target).host})`);
  }
  return realFetch(input, init);
};

// RustFS is an S3 endpoint. Whatever RUSTFS_ENDPOINT says (it may be a hosted bucket), no command
// reaches it from a guarded script. Code under test already treats a failed storage call as non-fatal.
S3Client.prototype.send = async () => {
  network.blockedStorageCalls += 1;
  throw new Error('storage (S3/RustFS) calls are disabled in this test');
};

// `admin.messaging()` is a getter-backed export, so it is replaced with defineProperty.
const blockedPush = async (): Promise<never> => {
  network.blockedPushes += 1;
  throw new Error('push notifications are disabled in this test');
};
Object.defineProperty(firebaseAdmin, 'messaging', {
  configurable: true,
  writable: true,
  value: () => ({
    send: blockedPush,
    sendEach: blockedPush,
    sendEachForMulticast: blockedPush,
    sendMulticast: blockedPush,
    subscribeToTopic: blockedPush,
    unsubscribeFromTopic: blockedPush,
  }),
});
