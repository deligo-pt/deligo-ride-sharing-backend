/**
 * The Operator eligibility rules are strict in EVERY environment. The only way to skip them is the
 * explicit, test-only LOCAL_TEST_BYPASS_OPERATOR_RULES=true, and the app refuses to start with it
 * in production. Each case loads src/config in a fresh process, because the config is read once at
 * start-up. Needs no database. Run: `npm run test:eligibility-config`.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';

const hex = (): string => crypto.randomBytes(32).toString('hex');

const PRODUCTION_VARS: Record<string, string> = {
  SMTP_USER: 'smtp-user',
  SMTP_PASS: hex(),
  BULKGATE_APPLICATION_ID: 'bulkgate-id',
  BULKGATE_APPLICATION_TOKEN: hex(),
  JWT_SECRET: hex(),
  JWT_ACCESS_SECRET: hex(),
  JWT_REFRESH_SECRET: hex(),
  ADMIN_FRONTEND_URL: 'https://admin.example.test',
  DATA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
  // Production requires an explicit payment provider; these are throwaway values, never sent anywhere.
  PAYMENT_DEFAULT_PROVIDER: 'STRIPE',
  STRIPE_SECRET_KEY: `sk_test_${hex()}`,
  STRIPE_WEBHOOK_SECRET: `whsec_${hex()}`,
  PAYMENT_RETURN_URL: 'https://app.example.test/payments/return',
  PAYMENT_CANCEL_URL: 'https://app.example.test/payments/cancel',
};

interface Outcome {
  started: boolean;
  dispatch?: Record<string, boolean>;
  stderr: string;
}

const loadConfig = (vars: Record<string, string | undefined>): Outcome => {
  // No .env (it may point at a hosted database) and dummy values for the always-required settings.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DOTENV_CONFIG_PATH: '/dev/null',
    DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://postgres:pw@127.0.0.1:1/none',
    RUSTFS_ENDPOINT: 'http://127.0.0.1:1',
    RUSTFS_ACCESS_KEY: 'access',
    RUSTFS_SECRET_KEY: 'secret',
    RUSTFS_BUCKET: 'bucket',
    JWT_SECRET: hex(),
    JWT_REFRESH_SECRET: hex(),
  };
  for (const key of [
    'NODE_ENV',
    'LOCAL_TEST_BYPASS_OPERATOR_RULES',
    'REQUIRE_OPERATOR_FOR_DISPATCH',
    'REQUIRE_VEHICLE_DOCUMENTS_FOR_DISPATCH',
    'REQUIRE_VEHICLE_DOCUMENT_EXPIRY_FOR_DISPATCH',
    'REQUIRE_OPERATOR_LICENCE_EXPIRY_FOR_DISPATCH',
  ]) {
    delete env[key];
  }
  for (const [key, value] of Object.entries(vars)) {
    if (value !== undefined) env[key] = value;
  }

  const run = spawnSync(
    process.execPath,
    [
      '-r',
      'ts-node/register/transpile-only',
      '-e',
      "const {config}=require('./src/config'); console.log('CONFIG '+JSON.stringify(config.dispatch));",
    ],
    { env, encoding: 'utf8', cwd: process.cwd() },
  );

  const line = run.stdout.split('\n').find((l) => l.startsWith('CONFIG '));
  return {
    started: run.status === 0 && line !== undefined,
    dispatch: line
      ? (JSON.parse(line.slice('CONFIG '.length)) as Record<string, boolean>)
      : undefined,
    stderr: run.stderr,
  };
};

let passed = 0;
const test = (name: string, fn: () => void): void => {
  fn();
  passed += 1;
  console.log(`✅ ${name}`);
};

test('production: Operator rules are on', () => {
  const r = loadConfig({ NODE_ENV: 'production', ...PRODUCTION_VARS });
  assert.ok(r.started, r.stderr);
  assert.equal(r.dispatch?.requireApprovedOperator, true);
});

test('NODE_ENV unset (defaults to production): Operator rules are on', () => {
  const r = loadConfig({ ...PRODUCTION_VARS });
  assert.ok(r.started, r.stderr);
  assert.equal(r.dispatch?.requireApprovedOperator, true);
});

test('development alone no longer relaxes anything: Operator rules are on', () => {
  const r = loadConfig({ NODE_ENV: 'development' });
  assert.ok(r.started, r.stderr);
  assert.equal(r.dispatch?.requireApprovedOperator, true);
});

test('test environment: Operator rules are on by default', () => {
  const r = loadConfig({ NODE_ENV: 'test' });
  assert.ok(r.started, r.stderr);
  assert.equal(r.dispatch?.requireApprovedOperator, true);
});

test('LOCAL_TEST_BYPASS_OPERATOR_RULES=true in development: rules are skipped (lenient)', () => {
  const r = loadConfig({ NODE_ENV: 'development', LOCAL_TEST_BYPASS_OPERATOR_RULES: 'true' });
  assert.ok(r.started, r.stderr);
  assert.equal(r.dispatch?.requireApprovedOperator, false);
  assert.match(r.stderr, /LOCAL_TEST_BYPASS_OPERATOR_RULES is ON/);
});

test('LOCAL_TEST_BYPASS_OPERATOR_RULES=true in the test environment: rules are skipped', () => {
  const r = loadConfig({ NODE_ENV: 'test', LOCAL_TEST_BYPASS_OPERATOR_RULES: 'true' });
  assert.ok(r.started, r.stderr);
  assert.equal(r.dispatch?.requireApprovedOperator, false);
});

test('anything but "true" does not enable the bypass', () => {
  for (const value of ['false', '1', 'yes', '', 'TRUE ']) {
    const r = loadConfig({ NODE_ENV: 'development', LOCAL_TEST_BYPASS_OPERATOR_RULES: value });
    assert.ok(r.started, r.stderr);
    assert.equal(
      r.dispatch?.requireApprovedOperator,
      value.trim().toLowerCase() !== 'true',
      `value ${JSON.stringify(value)}`,
    );
  }
});

test('the bypass cannot be enabled in production: the app refuses to start', () => {
  const r = loadConfig({
    NODE_ENV: 'production',
    LOCAL_TEST_BYPASS_OPERATOR_RULES: 'true',
    ...PRODUCTION_VARS,
  });
  assert.equal(r.started, false);
  assert.match(r.stderr, /LOCAL_TEST_BYPASS_OPERATOR_RULES/);

  const unset = loadConfig({ LOCAL_TEST_BYPASS_OPERATOR_RULES: 'true', ...PRODUCTION_VARS });
  assert.equal(unset.started, false, 'an unset NODE_ENV counts as production');
});

test('the old REQUIRE_OPERATOR_FOR_DISPATCH=false is ignored, not honoured', () => {
  for (const nodeEnv of ['development', 'production']) {
    const r = loadConfig({
      NODE_ENV: nodeEnv,
      REQUIRE_OPERATOR_FOR_DISPATCH: 'false',
      ...(nodeEnv === 'production' ? PRODUCTION_VARS : {}),
    });
    assert.ok(r.started, r.stderr);
    assert.equal(r.dispatch?.requireApprovedOperator, true, nodeEnv);
    assert.match(r.stderr, /no longer supported/);
  }
});

test('document policy flags default to off and turn on only with "true"', () => {
  const off = loadConfig({ NODE_ENV: 'development' });
  assert.deepEqual(
    [
      off.dispatch?.requireVehicleDocuments,
      off.dispatch?.requireVehicleDocumentExpiry,
      off.dispatch?.requireOperatorLicenceExpiry,
    ],
    [false, false, false],
  );
  const on = loadConfig({
    NODE_ENV: 'development',
    REQUIRE_VEHICLE_DOCUMENTS_FOR_DISPATCH: 'true',
    REQUIRE_VEHICLE_DOCUMENT_EXPIRY_FOR_DISPATCH: 'true',
    REQUIRE_OPERATOR_LICENCE_EXPIRY_FOR_DISPATCH: 'true',
  });
  assert.deepEqual(
    [
      on.dispatch?.requireVehicleDocuments,
      on.dispatch?.requireVehicleDocumentExpiry,
      on.dispatch?.requireOperatorLicenceExpiry,
    ],
    [true, true, true],
  );
});

console.log(`\n${passed} eligibility config tests passed`);
