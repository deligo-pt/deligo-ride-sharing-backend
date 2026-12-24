/**
 * Part 22 §30 deployment tests: Docker build, health checks, environment configuration, migration
 * deployment, graceful shutdown in a container, and backup and restore. Needs Docker. Everything
 * runs in containers of its own on a private network and is removed afterwards; no other database,
 * Redis or container is touched.
 *
 * Run: `npm run test:part22:deployment`
 */
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { runner, until } from './helpers/runner';

const run = promisify(execFile);
const ROOT = path.resolve(__dirname, '..');
const RUN = `p22-${crypto.randomBytes(3).toString('hex')}`;
const API = 'deligo-p22-api:test';
const MIGRATION = 'deligo-p22-migration:test';
const BACKUP = 'deligo-p22-backup:test';
const DATABASE = 'throwaway_deployment';
const PASSPHRASE = 'local-test-passphrase';
const secret = (): string => crypto.randomBytes(24).toString('hex');

const { section, test, finish } = runner();

const docker = async (...args: string[]): Promise<string> => {
  const { stdout, stderr } = await run('docker', args, {
    cwd: ROOT,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, MSYS_NO_PATHCONV: '1' },
  });
  return `${stdout}${stderr}`.trim();
};
const names = { postgres: `${RUN}-postgres`, redis: `${RUN}-redis`, api: `${RUN}-api` };
const databaseUrl = (database: string): string =>
  `postgresql://postgres:postgres@${names.postgres}:5432/${database}?schema=public`;
const sql = (database: string, statement: string): Promise<string> =>
  docker('exec', names.postgres, 'psql', '-U', 'postgres', '-d', database, '-Atc', statement);

const APP_ENVIRONMENT = {
  NODE_ENV: 'development',
  APP_ENV: 'TEST',
  LOG_FORMAT: 'json',
  JWT_SECRET: secret(),
  JWT_ACCESS_SECRET: secret(),
  JWT_REFRESH_SECRET: secret(),
  REDIS_URL: `redis://${names.redis}:6379`,
  RUSTFS_ENDPOINT: 'http://storage.invalid:9000',
  RUSTFS_ACCESS_KEY: 'test',
  RUSTFS_SECRET_KEY: 'test',
  RUSTFS_BUCKET: 'test',
  SHUTDOWN_DRAIN_SECONDS: '1',
  FIREBASE_SERVICE_ACCOUNT_PATH: '/tmp/firebase.json',
};
const asFlags = (env: Record<string, string>): string[] =>
  Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]);

/** Loads the configuration of the built image and returns what it says. */
const startWith = (env: Record<string, string>): { status: number | null; output: string } => {
  const args = ['run', '--rm', ...asFlags(env), API, 'node', '-e', "require('./dist/config')"];
  const { status, stdout, stderr } = spawnSync('docker', args, { encoding: 'utf8' });
  return { status, output: `${stdout}${stderr}` };
};

const startApi = async (name: string, database: string): Promise<void> => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const account = path.join(temporary, 'firebase.json');
  fs.writeFileSync(
    account,
    JSON.stringify({
      type: 'service_account',
      project_id: 'local-only',
      private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
      client_email: 'local-only@local-only.iam.gserviceaccount.com',
    }),
    { mode: 0o644 },
  );
  await docker(
    ...['run', '-d', '--name', name, '--network', RUN, '-v', `${account}:/tmp/firebase.json:ro`],
    ...asFlags({ ...APP_ENVIRONMENT, DATABASE_URL: databaseUrl(database) }),
    API,
  );
};
const probe = async (name: string, target: string): Promise<{ status: number; body: any }> => {
  const script = `fetch('http://127.0.0.1:3000${target}').then(async (r) => console.log(JSON.stringify({ status: r.status, body: await r.json() })))`;
  const { stdout } = await run('docker', ['exec', name, 'node', '-e', script]);
  return JSON.parse(stdout) as { status: number; body: any };
};
const ready = (name: string): Promise<void> =>
  until(
    `${name} to be ready`,
    async () => (await probe(name, '/health/ready')).status === 200,
    60_000,
  );

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'deligo-part22-'));

const buildTests = async (): Promise<void> => {
  section('Docker images');

  await test('the production, migration and backup images are built', async () => {
    await docker(
      'build',
      '-q',
      '--target',
      'runner',
      '--build-arg',
      'RELEASE_VERSION=p22test',
      '-t',
      API,
      '.',
    );
    await docker('build', '-q', '--target', 'migration', '-t', MIGRATION, '.');
    await docker('build', '-q', '-t', BACKUP, 'infra/backup');
  });

  await test('the application image is traceable, unprivileged and holds no secret or source', async () => {
    const [image] = JSON.parse(await docker('image', 'inspect', API)) as Array<{
      Config: { User: string; Env: string[]; Labels: Record<string, string> };
    }>;
    assert.equal(image.Config.User, 'node');
    assert.equal(image.Config.Labels['org.opencontainers.image.revision'], 'p22test');
    assert.ok(image.Config.Env.includes('RELEASE_VERSION=p22test'));
    assert.ok(!image.Config.Env.some((entry) => /SECRET|PASSWORD|API_KEY/i.test(entry)));
    const files = await docker(
      ...['run', '--rm', API, 'sh', '-c'],
      'id -u; ls -a /app; find /app -not -path "*/node_modules/*" \\( -name ".env*" -o -name "*service-account*" -o -name "*.pem" -o -name "*.key" -o -path "/app/src/*.ts" \\)',
    );
    assert.match(files, /^1000\n/);
    assert.doesNotMatch(files, /\.env|service-account|\.pem|\.key|scripts|postman|\/src\/.*\.ts/);
  });

  section('Environment configuration');

  await test('a complete configuration is accepted and an incomplete one is named', () => {
    const complete = { ...APP_ENVIRONMENT, DATABASE_URL: databaseUrl(DATABASE) };
    assert.equal(startWith(complete).status, 0, startWith(complete).output);
    const refused = startWith({ ...complete, JWT_ACCESS_SECRET: '' });
    assert.notEqual(refused.status, 0);
    assert.match(refused.output, /JWT_ACCESS_SECRET/);
    assert.ok(!refused.output.includes(APP_ENVIRONMENT.JWT_SECRET), 'a secret was printed');
    for (const [key, values] of [
      ['SHUTDOWN_TIMEOUT_SECONDS', { SHUTDOWN_DRAIN_SECONDS: '30' }],
      ['DATABASE_POOL_MAX', { DATABASE_POOL_MAX: '1' }],
    ] as const) {
      const impossible = startWith({ ...complete, ...values });
      assert.notEqual(impossible.status, 0, key);
      assert.ok(impossible.output.includes(key), key);
    }
  });

  await test('environments are kept apart', () => {
    const complete = { ...APP_ENVIRONMENT, DATABASE_URL: databaseUrl(DATABASE) };
    const wrongMode = startWith({ ...complete, APP_ENV: 'PRODUCTION' });
    assert.notEqual(wrongMode.status, 0);
    assert.match(wrongMode.output, /needs NODE_ENV=production/);
    const liveKey = startWith({
      ...complete,
      STRIPE_SECRET_KEY: `sk_live_${'0'.repeat(24)}`,
      STRIPE_PUBLISHABLE_KEY: `pk_live_${'0'.repeat(24)}`,
      STRIPE_WEBHOOK_SECRET: `whsec_${'0'.repeat(24)}`,
    });
    assert.notEqual(liveKey.status, 0);
    assert.match(liveKey.output, /live Stripe key must not be used/);
    const production = startWith({ ...complete, NODE_ENV: 'production', APP_ENV: 'PRODUCTION' });
    assert.notEqual(production.status, 0, 'production started without its credentials');
  });

  await test('Compose isolates, limits and checks the containers', async () => {
    const secrets = ['JWT_SECRET', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'];
    const defaults = path.join(temporary, 'empty.env');
    fs.writeFileSync(defaults, '');
    const { stdout } = await run(
      'docker',
      [
        ...['compose', '--env-file', defaults],
        ...['--profile', '*', 'config', '--format', 'json', '--no-env-resolution'],
      ],
      {
        cwd: ROOT,
        env: { ...process.env, ...Object.fromEntries(secrets.map((key) => [key, 'x'])) },
      },
    );
    const { services } = JSON.parse(stdout) as {
      services: Record<
        string,
        {
          healthcheck?: object;
          networks: object;
          ports?: Array<{ host_ip?: string; target: number }>;
          deploy?: { resources?: { limits?: { memory?: string } } };
          environment?: Record<string, string>;
        }
      >;
    };
    for (const name of ['postgres', 'redis', 'api', 'worker', 'nginx', 'prometheus']) {
      assert.ok(services[name].healthcheck, `${name} has no health check`);
      assert.ok(services[name].deploy?.resources?.limits?.memory, `${name} has no memory limit`);
    }
    for (const name of ['postgres', 'redis', 'prometheus']) {
      for (const { host_ip } of services[name].ports ?? [])
        assert.equal(host_ip, '127.0.0.1', name);
      assert.deepEqual(Object.keys(services[name].networks), ['data'], name);
    }
    assert.deepEqual(Object.keys(services.nginx.networks), ['edge']);
    assert.ok(services.api.ports?.every(({ target }) => target === 3000));
    assert.equal(services.worker.ports, undefined);
  });
};

const deploymentTests = async (): Promise<void> => {
  section('Migration, start and stop');
  await docker('network', 'create', RUN);
  await Promise.all([
    docker(
      ...[
        'run',
        '-d',
        '--name',
        names.postgres,
        '--network',
        RUN,
        '-e',
        'POSTGRES_PASSWORD=postgres',
      ],
      ...['-e', `POSTGRES_DB=${DATABASE}`, 'postgres:16-alpine'],
    ),
    docker('run', '-d', '--name', names.redis, '--network', RUN, 'redis:7-alpine'),
  ]);
  await until('PostgreSQL', async () => (await sql(DATABASE, 'SELECT 1')) === '1');

  const migrate = (command: string): Promise<string> =>
    docker(
      ...['run', '--rm', '--network', RUN, '-e', `DATABASE_URL=${databaseUrl(DATABASE)}`],
      ...['-e', `DIRECT_URL=${databaseUrl(DATABASE)}`, MIGRATION],
      ...['pnpm', '--offline', 'exec', 'prisma', 'migrate', command],
    );

  await test('the migration image brings an empty database to the current schema, once', async () => {
    assert.match(await migrate('deploy'), /successfully applied/);
    assert.match(await migrate('deploy'), /No pending migrations/);
    assert.match(await migrate('status'), /up to date/);
  });

  await test('the container starts, becomes ready and reports a missing optional service', async () => {
    await startApi(names.api, DATABASE);
    await ready(names.api);
    const { status, body } = await probe(names.api, '/health/dependencies');
    assert.equal(status, 200);
    assert.equal(body.data.status, 'degraded');
    const [first] = (await docker('logs', names.api)).split('\n').filter((l) => l.startsWith('{'));
    assert.equal((JSON.parse(first) as { environment: string }).environment, 'TEST');
  });

  await test('docker stop ends it cleanly within the grace period', async () => {
    await docker('stop', '-t', '30', names.api);
    assert.equal(await docker('inspect', '-f', '{{.State.ExitCode}}', names.api), '0');
    assert.match(await docker('logs', names.api), /process\.shutdown_completed/);
  });

  section('Backup and recovery');
  const backup = (...command: string[]): Promise<string> =>
    docker(
      ...['run', '--rm', '--network', RUN, '-v', `${RUN}-backups:/backups`],
      ...asFlags({
        PGHOST: names.postgres,
        PGUSER: 'postgres',
        PGPASSWORD: 'postgres',
        PGDATABASE: DATABASE,
        BACKUP_PASSPHRASE: PASSPHRASE,
      }),
      BACKUP,
      ...command,
    );
  let file = '';

  await test('a backup is encrypted, and proves that it can be restored', async () => {
    await sql(
      DATABASE,
      `INSERT INTO users (id, email, role, status, "referralCode", "updatedAt")
       VALUES ('${RUN}', '${RUN}@deligo.test', 'CUSTOMER', 'ACTIVE', '${RUN}', now())`,
    );
    file = (await backup('backup.sh')).split('\n').pop()!;
    assert.match(file, /^throwaway_deployment-\d{8}T\d{6}Z\.dump\.enc$/);
    const content = await backup(
      'sh',
      '-c',
      `head -c 8 ${file}; grep -c "${RUN}@" ${file} || true`,
    );
    assert.match(content, /^Salted__0$/);
    const report = await backup('verify-backup.sh', file);
    assert.match(report, /users [1-9]/);
    assert.match(report, /verified/);
    assert.equal(
      await sql('postgres', "SELECT count(*) FROM pg_database WHERE datname LIKE 'restore_check%'"),
      '0',
    );
  });

  await test('a backup without a passphrase, a damaged file and a filled target are refused', async () => {
    await assert.rejects(
      docker('run', '--rm', '-e', 'PGDATABASE=x', BACKUP, 'backup.sh'),
      /BACKUP_PASSPHRASE must be set/,
    );
    await assert.rejects(backup('restore.sh', file, DATABASE), /is not empty/);
    await backup(
      'sh',
      '-c',
      `cp ${file} bad.enc && printf x >> bad.enc && sed s/${file}/bad.enc/ ${file}.sha256 > bad.enc.sha256`,
    );
    await assert.rejects(backup('restore.sh', 'bad.enc', DATABASE), /FAILED|did NOT match/);
  });

  await test('after the loss of the database the application runs on the restored one', async () => {
    await sql('postgres', `DROP DATABASE ${DATABASE}`);
    await sql('postgres', `CREATE DATABASE ${DATABASE}`);
    await backup('restore.sh', file, DATABASE);
    assert.equal(
      await sql(DATABASE, `SELECT email FROM users WHERE id = '${RUN}'`),
      `${RUN}@deligo.test`,
    );
    assert.match(await migrate('status'), /up to date/);
    await docker('start', names.api);
    await ready(names.api);
  });
};

const cleanUp = async (): Promise<void> => {
  const quiet = (...args: string[]): Promise<unknown> => docker(...args).catch(() => undefined);
  await quiet('rm', '-f', '-v', ...Object.values(names));
  await quiet('volume', 'rm', `${RUN}-backups`);
  await quiet('network', 'rm', RUN);
  await quiet('image', 'rm', API, MIGRATION, BACKUP);
  fs.rmSync(temporary, { recursive: true, force: true });
};

void buildTests()
  .then(deploymentTests)
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .then(cleanUp)
  .finally(() => process.exit(process.exitCode || finish()));
