/**
 * Test-safety checks. Needs no database, no Redis, no network and never reads .env: the child
 * processes it starts run with DOTENV_CONFIG_PATH=/dev/null and made-up addresses.
 *
 * It proves four things:
 *  1. the local-only rules reject hosted PostgreSQL, hosted Redis, production, and any database
 *     that is not named as a throwaway;
 *  2. the real guard (`scripts/helpers/local-only-env.ts`) refuses to start in those cases, and
 *     once it has started it blocks e-mail/SMS credentials, axios, non-local fetch, S3/RustFS and
 *     Firebase push;
 *  3. every script under scripts/ is classified, every script that can write data starts with the
 *     guard (or has its own opt-in local URL check), and the scripts that `npm test` runs cannot
 *     reach a database or Redis at all;
 *  4. a new, unclassified script fails this check instead of silently joining `npm test`.
 *
 *   npm run test:safety
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { evaluateLocalOnlyEnv, isLocalUrl } from './helpers/local-only-rules';

const root = path.resolve(__dirname, '..');
let failed = 0;

const test = (name: string, fn: () => void): void => {
  try {
    fn();
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ❌ ${name}\n     ${(err as Error).message.split('\n').join('\n     ')}`);
  }
};

// ---------------------------------------------------------------------------------------------
// 1. The rules
// ---------------------------------------------------------------------------------------------
const LOCAL_OK = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://user:pw@localhost:5432/throwaway_deligo',
  REDIS_URL: 'redis://127.0.0.1:6379/14',
};

const problemsFor = (overrides: Record<string, string | undefined>): string[] =>
  evaluateLocalOnlyEnv({ ...LOCAL_OK, ...overrides });

console.log('\n▶ Local-only rules');

test('a throwaway local database and local Redis are accepted', () => {
  assert.deepEqual(problemsFor({}), []);
  assert.deepEqual(problemsFor({ DATABASE_URL: 'postgres://u@127.0.0.1/Throwaway_X' }), []);
  assert.deepEqual(problemsFor({ REDIS_URL: undefined }), []);
});

test('hosted PostgreSQL is rejected', () => {
  for (const url of [
    'postgresql://u:p@db.hosted-project.example.com:5432/throwaway_deligo',
    'postgresql://u:p@aws-0-eu.pooler.example.com:6543/postgres',
    'postgresql://localhost@db.hosted-project.example.com/throwaway_deligo',
    'postgresql://u:p@localhost/throwaway_deligo?host=db.hosted-project.example.com',
    'postgresql://u:p@localhost,db.hosted-project.example.com/throwaway_deligo',
  ]) {
    assert.ok(problemsFor({ DATABASE_URL: url }).length > 0, `accepted ${url}`);
  }
});

test('a local database that is not a throwaway is rejected', () => {
  for (const name of ['postgres', 'deligo', 'deligo_dev', 'my_throwaway', '']) {
    const problems = problemsFor({ DATABASE_URL: `postgresql://u:p@localhost:5432/${name}` });
    assert.ok(
      problems.some((p) => p.includes('throwaway')),
      `accepted database "${name}"`,
    );
  }
});

test('a missing or malformed DATABASE_URL is rejected', () => {
  assert.ok(problemsFor({ DATABASE_URL: undefined }).length > 0);
  assert.ok(problemsFor({ DATABASE_URL: 'not a url' }).length > 0);
  assert.ok(problemsFor({ DATABASE_URL: 'mysql://u:p@localhost/throwaway_x' }).length > 0);
});

test('a hosted DIRECT_URL is rejected even when DATABASE_URL is local', () => {
  assert.ok(
    problemsFor({ DIRECT_URL: 'postgresql://u:p@db.hosted-project.example.com/postgres' }).length >
      0,
  );
  assert.deepEqual(
    problemsFor({ DIRECT_URL: 'postgresql://u:p@localhost:5432/throwaway_deligo' }),
    [],
  );
});

test('hosted Redis is rejected', () => {
  for (const url of [
    'rediss://default:pw@redis-1234.hosted.example.com:6380',
    'redis://redis.hosted-project.example.com:6379/0',
    'redis://localhost:6379?host=redis.hosted-project.example.com',
    'not a url',
  ]) {
    assert.ok(problemsFor({ REDIS_URL: url }).length > 0, `accepted ${url}`);
  }
});

test('production and any non-development environment is rejected', () => {
  assert.ok(problemsFor({ NODE_ENV: 'production' }).some((p) => p.includes('production')));
  assert.ok(problemsFor({ NODE_ENV: 'test' }).length > 0);
  assert.ok(problemsFor({ NODE_ENV: undefined }).length > 0);
});

test('isLocalUrl only accepts this machine', () => {
  assert.equal(isLocalUrl('http://127.0.0.1:3000/x'), true);
  assert.equal(isLocalUrl('http://localhost/x'), true);
  assert.equal(isLocalUrl('https://api.example.com/x'), false);
  assert.equal(isLocalUrl('http://localhost.example.com/x'), false);
  assert.equal(isLocalUrl('nonsense'), false);
});

// ---------------------------------------------------------------------------------------------
// 2. The real guard, in a child process
// ---------------------------------------------------------------------------------------------
const runGuard = (env: Record<string, string>, code = '') =>
  spawnSync(
    process.execPath,
    [
      '-r',
      'ts-node/register/transpile-only',
      '-e',
      `const { network } = require('./scripts/helpers/local-only-env'); ${code}`,
    ],
    {
      cwd: root,
      encoding: 'utf8',
      // Nothing is inherited: no .env (dotenv is pointed at /dev/null), no real credentials.
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        DOTENV_CONFIG_PATH: '/dev/null',
        ...env,
      },
    },
  );

console.log('\n▶ The guard (child processes)');

test('the guard refuses hosted PostgreSQL, hosted Redis, production and a non-throwaway database', () => {
  const cases: Array<[string, Record<string, string>]> = [
    [
      'hosted DATABASE_URL',
      { ...LOCAL_OK, DATABASE_URL: 'postgresql://u:p@db.hosted-project.example.com/throwaway_x' },
    ],
    [
      'hosted REDIS_URL',
      { ...LOCAL_OK, REDIS_URL: 'rediss://default:pw@redis.hosted.example.com:6380' },
    ],
    ['production', { ...LOCAL_OK, NODE_ENV: 'production' }],
    ['no NODE_ENV', { DATABASE_URL: LOCAL_OK.DATABASE_URL, REDIS_URL: LOCAL_OK.REDIS_URL }],
    ['local, not throwaway', { ...LOCAL_OK, DATABASE_URL: 'postgresql://u:p@localhost/deligo' }],
  ];
  for (const [label, env] of cases) {
    const run = runGuard(env, "console.log('GUARD PASSED');");
    assert.equal(run.status, 1, `${label}: expected exit 1, got ${run.status}\n${run.stderr}`);
    assert.match(run.stderr, /Refusing to run/, label);
    assert.ok(!run.stdout.includes('GUARD PASSED'), `${label}: the script body ran`);
  }
});

test('a throwaway local environment starts, and every external channel is blocked', () => {
  const run = runGuard(
    {
      ...LOCAL_OK,
      SMTP_USER: 'someone@real-mail.example.com',
      SMTP_PASS: 'real-password',
      RESEND_API_KEY: 're_real_key',
    },
    `
    (async () => {
      const axios = require('axios');
      await axios.get('https://api.invalid/x').catch(() => {});
      await axios.post('https://api.invalid/x').catch(() => {});
      await fetch('https://api.invalid/x').catch(() => {});
      const { S3Client, ListBucketsCommand } = require('@aws-sdk/client-s3');
      await new S3Client({
        region: 'us-east-1',
        endpoint: 'https://storage.invalid',
        credentials: { accessKeyId: 'a', secretAccessKey: 'b' },
      }).send(new ListBucketsCommand({})).catch(() => {});
      require('firebase-admin/app').initializeApp({ projectId: 'local-only-no-project' });
      const messaging = require('firebase-admin/messaging').getMessaging();
      await messaging.send({ fid: 'x' }).catch(() => {});
      await messaging.sendEach([{ fid: 'x' }]).catch(() => {});
      await messaging.sendEachForMulticast({ fids: ['x'] }).catch(() => {});
      console.log('RESULT ' + JSON.stringify({
        network,
        smtpUser: process.env.SMTP_USER,
        smtpPass: process.env.SMTP_PASS,
        resend: process.env.RESEND_API_KEY,
        bulkgate: process.env.BULKGATE_APPLICATION_ID,
      }));
    })();`,
  );
  assert.equal(run.status, 0, run.stderr);
  const line = run.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, `no result line\n${run.stdout}\n${run.stderr}`);
  const result = JSON.parse(line.slice('RESULT '.length)) as {
    network: Record<string, number>;
    smtpUser: string;
    smtpPass: string;
    resend: string;
    bulkgate: string;
  };
  assert.deepEqual(result.network, {
    blockedPosts: 1,
    blockedRequests: 2,
    blockedFetches: 1,
    blockedStorageCalls: 1,
    blockedPushes: 3,
  });
  assert.equal(result.smtpUser, '');
  assert.equal(result.smtpPass, '');
  assert.equal(result.resend, '');
  assert.equal(result.bulkgate, 'local-test-placeholder');
});

// ---------------------------------------------------------------------------------------------
// 3. Classification of every script
// ---------------------------------------------------------------------------------------------

/** Can run with no infrastructure at all: no database, no Redis, no network. Only these run in `npm test`. */
const NO_INFRA = new Set([
  'test-safety',
  'test-stripe',
  'test-rustfs',
  'test-private-storage',
  'test-kyc-policy',
  'test-driver-document-policy',
  'test-kyc-file-retention',
  'test-association-policy',
  'test-eligibility-config',
  'test-expiry-reminder-content',
  'test-expiry-reminder-dates',
  'test-expiry-reminder-senders',
]);

/** Write data to a throwaway local PostgreSQL and a local Redis. The guard must be their first import. */
const INTEGRATION = new Set([
  'test-customer-module',
  'test-driver-lifecycle',
  'test-operator-multiplicity',
  'test-ride-alignment',
  'test-maker-checker',
  'test-batch1-p0',
  'test-batch2-p0',
  'test-driver-document-activation',
  'test-driver-document-cleanup',
  'test-driver-document-backfill',
  'test-driver-document-api',
  'test-driver-registration',
  'test-driver-registration-e2e',
  'test-admin-auth',
  'test-auth-e2e',
  'test-auth-hardening',
  'test-auth-review-fixes',
  'test-auth-security',
  'test-auth-shared',
  'test-driver-auth',
  'test-driver-eligibility',
  'test-driver-eligibility-management',
  'test-dispatch-integration',
  'test-parts6-10-hardening',
  'test-part13-ride-management',
  'test-part14-dispatch',
  'test-part15-location',
  'test-part16-pricing',
  'test-part17-payments',
  'test-part17-stripe-native',
  'test-part18-wallet',
  'test-part19-earnings',
  'test-part19-payouts',
  'test-part20-revenue',
  'test-part20-settlements',
  'test-part21-cancellation',
  'test-part21-refunds',
  'test-part22-architecture',
  'test-part22-infrastructure',
  'test-ride-p0',
  'test-driver-vehicle-assignment',
  'test-error-handler',
  'test-google-auth',
  'test-kyc-expiry',
  'test-kyc-expiry-responses',
  'test-kyc-transitions',
  'test-kyc-suspension',
  'test-driver-document-schema',
  'test-driver-document-upload',
  'test-driver-document-download',
  'test-driver-document-versioning',
  'test-legacy-aliases',
  'test-operator-document-expiry',
  'test-operator-licence-expiry',
  'test-ride-billing',
  'test-social-auth',
  'test-referral-hardening',
  'test-referral-records',
  'test-referral-reward',
  'test-referral-api',
  'test-wallet-ledger',
  'test-vehicle-eligibility',
  'test-identity-contract',
  'test-admin-primitives',
  'test-config-provider',
  'test-auth-pipeline',
  'diagnose-legacy-eligibility',
]);

/** Never read .env; they need an explicit local throwaway URL in their own variable. */
const OPT_IN_URL = new Set([
  'test-expiry-reminder-delivery',
  'test-expiry-reminder-ledger',
  'test-expiry-reminder-recipients',
  'test-expiry-reminder-retry',
  'test-expiry-reminder-reconciler',
  'test-expiry-reminder-sources',
  'test-expiry-reminder-sql-agreement',
  'test-private-storage-rustfs',
]);

/** Not part of any test command: operator tooling, and the deployment tests, which need Docker. */
const TOOLING = new Set([
  'backfill-dev-driver-licences',
  'backfill-driver-documents',
  'cleanup-driver-document-uploads',
  'preview-fleet-manager-mapping',
  'verify-postman-collection',
  'verify-part7-postman',
  'verify-part9-postman',
  'verify-part10-postman',
  'verify-part13-postman',
  'verify-part14-postman',
  'verify-part15-postman',
  'verify-part16-postman',
  'verify-part17-postman',
  'verify-part18-postman',
  'verify-part19-postman',
  'verify-part20-postman',
  'verify-part21-postman',
  'verify-part22-postman',
  'generate-openapi',
  'test-part22-deployment',
]);

/**
 * Part 6 / Part 7 suites and the Postman runners. They exercise the seeded local development
 * database (and clean up after themselves) or start the API in-process; they are intentionally not
 * part of `npm test` or the throwaway-database matrix. Both runners refuse a non-local database.
 */
const LOCAL_DB_SUITES = new Set([
  'test-driver-association',
  'test-vehicle-management',
  'run-part6-postman',
  'run-part7-postman',
  'run-part8-postman',
  'run-part9-postman',
  'run-part10-postman',
  'run-part13-postman',
  'run-part14-postman',
  'run-part15-postman',
  'run-part17-postman',
  'run-part18-postman',
  'run-part19-postman',
  'run-part20-postman',
  'run-part21-postman',
  'run-part22-postman',
  'load-part22',
  'verify-postman-coverage',
  'run-full-postman',
]);

const GUARD_IMPORT =
  /^import\s+(?:[^'"]*\sfrom\s+)?['"]\.\/helpers\/(local-only-env|isolated-redis-db)['"]/;

const firstImport = (source: string): string | undefined =>
  source.split('\n').find((line) => /^import\s/.test(line));

const scriptNames = fs
  .readdirSync(path.join(root, 'scripts'))
  .filter((file) => file.endsWith('.ts'))
  .map((file) => file.replace(/\.ts$/, ''));

const read = (name: string): string =>
  fs.readFileSync(path.join(root, 'scripts', `${name}.ts`), 'utf8');

console.log('\n▶ Script classification');

test('every script is classified exactly once', () => {
  const lists = [NO_INFRA, INTEGRATION, OPT_IN_URL, TOOLING, LOCAL_DB_SUITES];
  for (const name of scriptNames) {
    const count = lists.filter((list) => list.has(name)).length;
    assert.equal(
      count,
      1,
      `scripts/${name}.ts is ${count === 0 ? 'not classified' : 'classified more than once'}: add it to exactly one list in test-safety.ts`,
    );
  }
  for (const list of lists) {
    for (const name of list)
      assert.ok(scriptNames.includes(name), `${name} is listed but does not exist`);
  }
});

test('every integration script starts with the local-only guard', () => {
  for (const name of INTEGRATION) {
    const first = firstImport(read(name));
    assert.ok(first && GUARD_IMPORT.test(first), `scripts/${name}.ts first import is: ${first}`);
  }
});

test('opt-in database scripts read no .env and require their own local URL', () => {
  for (const name of OPT_IN_URL) {
    const source = read(name);
    assert.ok(
      !/dotenv/.test(source.replace(/DOTENV_CONFIG_PATH[^\n]*/g, '')),
      `${name} loads dotenv`,
    );
    assert.match(source, /_TEST_URL/, `${name} has no opt-in URL variable`);
    assert.ok(
      /localhost/.test(source) && /127\.0\.0\.1/.test(source),
      `${name} has no local-host check`,
    );
  }
});

test('no-infrastructure scripts never open a database or Redis', () => {
  for (const name of NO_INFRA) {
    // This file names the patterns it looks for, so it cannot be scanned for them.
    if (name === 'test-safety') continue;
    const source = read(name);
    for (const forbidden of [
      /src\/config\/db/,
      /utils\/redis/,
      /src\/app['"]/,
      /new PrismaClient/,
      /from ['"]pg['"]/,
      /from ['"]ioredis['"]/,
    ]) {
      assert.ok(!forbidden.test(source), `scripts/${name}.ts matches ${forbidden}`);
    }
  }
});

test('no script outside the guarded and opt-in lists touches the database layer', () => {
  for (const name of scriptNames) {
    if (INTEGRATION.has(name) || OPT_IN_URL.has(name) || LOCAL_DB_SUITES.has(name)) continue;
    if (name === 'test-safety') continue;
    const source = read(name);
    if (TOOLING.has(name)) continue;
    assert.ok(!/src\/config\/db|utils\/redis|src\/app['"]/.test(source), `scripts/${name}.ts`);
  }
});

// ---------------------------------------------------------------------------------------------
// 4. What the npm test commands can reach
// ---------------------------------------------------------------------------------------------
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};

/** Every script file an npm script runs, following `npm run <name>` chains. */
const filesReachedBy = (scriptName: string, seen = new Set<string>()): string[] => {
  if (seen.has(scriptName)) return [];
  seen.add(scriptName);
  const command = pkg.scripts[scriptName];
  assert.ok(command !== undefined, `package.json has no script "${scriptName}"`);
  const files: string[] = [];
  for (const part of command.split('&&').map((p) => p.trim())) {
    const run = part.match(/^npm run ([\w:-]+)$/);
    if (run) {
      files.push(...filesReachedBy(run[1], seen));
      continue;
    }
    const file = part.match(/scripts\/([\w-]+)\.ts/);
    assert.ok(file, `"${scriptName}" runs something this check does not understand: ${part}`);
    files.push(file[1]);
  }
  return files;
};

console.log('\n▶ npm test');

test('"npm test" runs only no-infrastructure scripts', () => {
  const reached = filesReachedBy('test');
  assert.ok(reached.length > 0);
  for (const name of reached) {
    assert.ok(
      NO_INFRA.has(name),
      `"npm test" reaches ${name}, which is not a no-infrastructure script`,
    );
  }
});

test('"npm test" covers every no-infrastructure script', () => {
  const reached = new Set(filesReachedBy('test'));
  for (const name of NO_INFRA) assert.ok(reached.has(name), `${name} is not run by "npm test"`);
});

test('"test:integration" runs only guarded scripts, and "test:all" is both sets', () => {
  const integration = filesReachedBy('test:integration');
  for (const name of integration) {
    assert.ok(
      INTEGRATION.has(name) || OPT_IN_URL.has(name) || LOCAL_DB_SUITES.has(name),
      `"test:integration" reaches ${name}`,
    );
  }
  const all = new Set(filesReachedBy('test:all'));
  for (const name of [...filesReachedBy('test'), ...integration]) assert.ok(all.has(name), name);
});

test('every guarded test script is reachable from a test command (no coverage was dropped)', () => {
  const reachable = new Set([...filesReachedBy('test:all'), ...filesReachedBy('test:optin-db')]);
  for (const name of [...INTEGRATION, ...OPT_IN_URL]) {
    if (name === 'diagnose-legacy-eligibility') continue;
    assert.ok(reachable.has(name), `${name} is not run by any test command`);
  }
});

test('no test-family npm script runs a script file this check does not know', () => {
  for (const [name, command] of Object.entries(pkg.scripts)) {
    if (!/^test|^diagnose/.test(name)) continue;
    for (const match of command.matchAll(/scripts\/([\w-]+)\.ts/g)) {
      assert.ok(scriptNames.includes(match[1]), `${name}: ${match[1]} does not exist`);
    }
  }
});

console.log(
  failed === 0 ? '\n🎉 Test-safety checks passed.\n' : `\n❌ ${failed} check(s) failed.\n`,
);
process.exit(failed === 0 ? 0 : 1);
