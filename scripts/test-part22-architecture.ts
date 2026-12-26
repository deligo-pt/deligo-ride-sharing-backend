// Part 22 §30 architecture tests: module boundaries, dependency direction, circular dependencies
// and the behaviour of the shared infrastructure. Opens no connection to a database or Redis.
import './helpers/isolated-redis-db';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runner, sleep } from './helpers/runner';
import {
  backgroundContext,
  currentContext,
  runInContext,
  traceIdFrom,
} from '../src/infrastructure/monitoring/execution-context';
import { installStructuredConsole, log } from '../src/infrastructure/monitoring/logger';
import { withSpan } from '../src/infrastructure/monitoring/tracing';
import { CircuitBreaker } from '../src/infrastructure/providers/circuit-breaker';
import {
  ProviderTimeoutError,
  ProviderUnavailableError,
  callProvider,
  isOutageError,
  providerStatuses,
  resetProviders,
} from '../src/infrastructure/providers/provider.client';
import { config } from '../src/config';
import { redactContacts } from '../src/utils/redact';

const SRC = path.resolve(__dirname, '..', 'src');
const { section, test, finish } = runner();

interface SourceFile {
  name: string;
  text: string;
  /** Packages and files it loads at run time. A type-only import is no dependency. */
  imports: string[];
}

const readSources = (): Map<string, SourceFile> => {
  const names = (fs.readdirSync(SRC, { recursive: true }) as string[])
    .map((name) => name.replace(/\\/g, '/'))
    .filter((name) => name.endsWith('.ts'));
  const known = new Set(names);
  const statement = /^\s*(?:import|export)\s+(type\s+)?(?:([^;'"]*?)\s*from\s*)?['"]([^'"]+)['"]/gm;
  return new Map(
    names.map((name) => {
      const text = fs.readFileSync(path.join(SRC, name), 'utf8');
      const imports = [...text.matchAll(statement)].flatMap(([, typeOnly, names_, target]) => {
        const inner = names_?.trim().match(/^\{([\s\S]*)\}$/)?.[1];
        const members = inner?.split(',').filter((member) => member.trim() !== '');
        if (typeOnly || members?.every((member) => /^\s*type\s/.test(member))) return [];
        if (!target.startsWith('.')) return [target];
        const base = path.posix.join(path.posix.dirname(name), target);
        const file = [`${base}.ts`, `${base}/index.ts`].find((candidate) => known.has(candidate));
        assert.ok(file, `${name} imports ${target}, which was not found`);
        return [file];
      });
      return [name, { name, text, imports }];
    }),
  );
};

const sources = readSources();
const filesUsing = (predicate: (file: SourceFile) => boolean): string[] =>
  [...sources.values()]
    .filter(predicate)
    .map(({ name }) => name)
    .sort();
const importing = (target: string | RegExp): string[] =>
  filesUsing(({ imports }) =>
    imports.some((name) => (typeof target === 'string' ? name === target : target.test(name))),
  );

const findCycle = (): string[] | null => {
  const done = new Set<string>();
  const visit = (name: string, trail: string[]): string[] | null => {
    if (trail.includes(name)) return [...trail.slice(trail.indexOf(name)), name];
    if (done.has(name)) return null;
    for (const next of sources.get(name)?.imports ?? []) {
      const cycle = sources.has(next) && visit(next, [...trail, name]);
      if (cycle) return cycle;
    }
    done.add(name);
    return null;
  };
  for (const name of sources.keys()) {
    const cycle = visit(name, []);
    if (cycle) return cycle;
  }
  return null;
};

const outage = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });

const main = async (): Promise<void> => {
  section('Dependency direction');

  await test('no file depends on itself through others', () => {
    assert.ok(sources.size > 300, `only ${sources.size} files were read`);
    assert.equal(findCycle()?.join(' -> ') ?? null, null);
  });

  await test('configuration depends on nothing, and only it reads the environment', () => {
    for (const name of ['config/env.ts', 'config/index.ts']) {
      const outside = sources.get(name)!.imports.filter((target) => sources.has(target));
      assert.deepEqual(
        outside.filter((target) => !target.startsWith('config/')),
        [],
        name,
      );
    }
    assert.deepEqual(
      filesUsing(({ name, text }) => /process\.env\b/.test(text) && !name.startsWith('config/')),
      [],
    );
  });

  await test('modules never depend on the application, its processes or its routes', () => {
    for (const { name, imports } of sources.values()) {
      if (!name.startsWith('modules/')) continue;
      const wrong = imports.filter((target) => /^(app|server|worker|routes\/.*)\.ts$/.test(target));
      assert.deepEqual(wrong, [], name);
    }
  });

  await test('shared infrastructure does not depend on business modules', () => {
    // Health and metrics report on two modules, so these files know them by design.
    const reporters = [
      'infrastructure/health/health.service.ts',
      'infrastructure/monitoring/collectors.ts',
    ];
    assert.deepEqual(
      filesUsing(
        ({ name, imports }) =>
          name.startsWith('infrastructure/') &&
          imports.some((target) => target.startsWith('modules/')),
      ),
      reporters,
    );
  });

  section('Module boundaries');

  await test('each external system is reached through its own adapter', () => {
    const rules: Array<[string, string | RegExp, string[]]> = [
      ['object storage', /^@aws-sdk\//, ['infrastructure/storage/s3-file-storage.provider.ts']],
      ['e-mail transport', 'nodemailer', ['utils/email.service.ts']],
    ];
    for (const [label, target, allowed] of rules) {
      assert.deepEqual(importing(target), allowed, label);
    }
    for (const name of importing('stripe')) {
      assert.match(name, /^modules\/payment\/gateway\/stripe\//);
    }
    assert.deepEqual(
      filesUsing(({ text }) => /new Worker\b/.test(text)),
      ['infrastructure/queue/worker.factory.ts'],
    );
    assert.deepEqual(
      filesUsing(({ text }) => /new PrismaClient\b/.test(text)),
      ['config/db.ts'],
    );
  });

  await test('every call to an external provider goes through callProvider', () => {
    const callers = filesUsing(({ text }) =>
      /^(?!\s*(?:\/\/|\*|\/\*)).*(?:\baxios\.(get|post|put|request)\b|(?<![.\w])fetch\(|\.sendMail\(|new Resend\(|new S3Client\(|getMessaging\()/m.test(
        text,
      ),
    );
    assert.ok(callers.length >= 6, callers.join());
    for (const name of callers) {
      assert.ok(
        sources.get(name)!.imports.includes('infrastructure/providers/provider.client.ts'),
        `${name} calls a provider directly`,
      );
    }
  });

  await test('the schema is changed by migrations only', () => {
    const scripts = fs.readFileSync(path.resolve(SRC, '..', 'package.json'), 'utf8');
    assert.doesNotMatch(scripts, /prisma db push/);
    assert.deepEqual(
      filesUsing(({ text }) => /db push/.test(text)),
      [],
    );
  });

  section('Correlation');

  await test('a context reaches everything a request starts, and nothing else', async () => {
    const seen = await Promise.all(
      ['first', 'second'].map((id) =>
        runInContext(backgroundContext(id), async () => {
          await sleep(5);
          return currentContext()?.correlationId;
        }),
      ),
    );
    assert.deepEqual(seen, ['first', 'second']);
    assert.equal(currentContext(), undefined);
  });

  await test('only a well-formed traceparent is continued', () => {
    const trace = 'a'.repeat(32);
    assert.equal(traceIdFrom(`00-${trace}-${'b'.repeat(16)}-01`), trace);
    for (const value of [undefined, '', 'nonsense', `00-${'0'.repeat(32)}-${'b'.repeat(16)}-01`]) {
      assert.equal(traceIdFrom(value), undefined);
    }
  });

  section('Logs and traces');

  const captured: string[] = [];
  const capture = async (work: () => unknown): Promise<Array<Record<string, unknown>>> => {
    captured.length = 0;
    await work();
    return captured.map((line) => JSON.parse(line) as Record<string, unknown>);
  };
  const settings = config as unknown as {
    logging: { format: string; level: string };
    tracing: { enabled: boolean };
  };
  const original = {
    info: console.info,
    warn: console.warn,
    error: console.error,
    log: console.log,
  };

  await test('every line is one JSON object with the correlation ids and no personal data', async () => {
    settings.logging.format = 'json';
    for (const method of ['info', 'warn', 'error', 'log'] as const) {
      console[method] = (line: string) => void captured.push(line);
    }
    installStructuredConsole('test');
    const lines = await capture(() =>
      runInContext(backgroundContext('corr-0001'), () => {
        console.warn('Mail to %s failed', 'ana.silva@example.com');
        console.info(JSON.stringify({ event: 'ride.created', rideId: 'r1' }));
        log('error', 'integration.failed', { password: 'hunter2', token: 'abc', attempt: 2 });
      }),
    );
    Object.assign(console, original);
    assert.equal(lines.length, 3);
    for (const line of lines) {
      assert.equal(line.correlationId, 'corr-0001');
      assert.equal(line.service, 'test');
      assert.ok(line.timestamp && line.environment && line.traceId);
    }
    assert.deepEqual(
      lines.map((line) => line.level),
      ['warn', 'info', 'error'],
    );
    assert.doesNotMatch(JSON.stringify(lines), /ana\.silva|hunter2|"abc"/);
    assert.deepEqual([lines[1].event, lines[1].rideId], ['ride.created', 'r1']);
    assert.equal(lines[2].attempt, 2);
  });

  await test('a package path in a stack trace stays readable, an address does not', () => {
    const frame = 'at x (/app/node_modules/.pnpm/@prisma+client@7.10.1_a/node_modules/b.ts:1:2)';
    assert.equal(redactContacts(frame), frame);
    for (const address of ['ana@example.com', 'root@localhost', 'ana@10.0.0.1']) {
      assert.doesNotMatch(redactContacts(`to ${address} now`), /@/);
    }
  });

  await test('a level below LOG_LEVEL is not written', async () => {
    settings.logging.level = 'warn';
    assert.equal((await capture(() => log('info', 'quiet'))).length, 0);
    assert.equal((await capture(() => log('error', 'loud'))).length, 1);
    settings.logging.level = 'info';
  });

  await test('spans share the trace and name their parent, and are off by default', async () => {
    const nested = (): Promise<unknown> =>
      runInContext(backgroundContext('corr-0002'), () =>
        withSpan('outer', {}, () => withSpan('inner', {}, () => Promise.resolve())),
      );
    assert.equal(settings.tracing.enabled, false);
    assert.equal((await capture(nested)).length, 0);
    settings.tracing.enabled = true;
    const [inner, outer] = await capture(nested);
    settings.tracing.enabled = false;
    assert.equal(inner.span, 'inner');
    assert.equal(inner.parentSpanId, outer.spanId);
    assert.equal(inner.traceId, outer.traceId);
  });

  section('Provider isolation');

  await test('the circuit opens after repeated outages and closes after a good trial', () => {
    let now = 0;
    const breaker = new CircuitBreaker({ failureThreshold: 3, openMs: 1_000, now: () => now });
    for (let i = 0; i < 2; i += 1) breaker.onOutage();
    breaker.onSuccess();
    for (let i = 0; i < 3; i += 1) {
      assert.equal(breaker.state, 'CLOSED');
      breaker.onOutage();
    }
    assert.equal(breaker.state, 'OPEN');
    assert.equal(breaker.tryAcquire(), false);
    now = 1_000;
    assert.equal(breaker.state, 'HALF_OPEN');
    assert.equal(breaker.tryAcquire(), true);
    assert.equal(breaker.tryAcquire(), false, 'only one trial at a time');
    breaker.onOutage();
    assert.equal(breaker.state, 'OPEN');
    now = 2_000;
    assert.equal(breaker.tryAcquire(), true);
    breaker.onSuccess();
    assert.equal(breaker.state, 'CLOSED');
  });

  await test('a threshold of 0 never opens the circuit', () => {
    const breaker = new CircuitBreaker({ failureThreshold: 0, openMs: 1_000 });
    for (let i = 0; i < 50; i += 1) breaker.onOutage();
    assert.equal(breaker.state, 'CLOSED');
  });

  await test('only a failure of the provider counts as an outage', () => {
    const answered = (status: number): Error =>
      Object.assign(new Error('answer'), { isAxiosError: true, response: { status } });
    for (const err of [outage, answered(503), answered(429), new ProviderTimeoutError('OSRM', 1)]) {
      assert.equal(isOutageError(err), true, err.message);
    }
    for (const err of [answered(400), answered(404), new Error('bad token'), 'text', null]) {
      assert.equal(isOutageError(err), false);
    }
  });

  const failing = (protect?: boolean): Promise<unknown> =>
    callProvider({ provider: 'OSRM', operation: 'test', protect }, () => Promise.reject(outage));

  await test('a provider that is down is left alone, and the others are not affected', async () => {
    resetProviders();
    const { failureThreshold } = config.circuitBreaker;
    for (let i = 0; i < failureThreshold; i += 1) await assert.rejects(failing(), /ECONNREFUSED/);
    let reached = false;
    await assert.rejects(
      callProvider({ provider: 'OSRM', operation: 'test' }, async () => {
        reached = true;
      }),
      ProviderUnavailableError,
    );
    assert.equal(reached, false);
    assert.equal(
      await callProvider({ provider: 'MAPBOX', operation: 'test' }, () => Promise.resolve(7)),
      7,
    );
    assert.deepEqual(
      providerStatuses().map(({ provider, circuit }) => [provider, circuit]),
      [
        ['OSRM', 'OPEN'],
        ['MAPBOX', 'CLOSED'],
      ],
    );
  });

  await test('a payment call is measured but never refused', async () => {
    resetProviders();
    const attempt = (): Promise<unknown> =>
      callProvider({ provider: 'STRIPE', operation: 'test', protect: false }, () =>
        Promise.reject(outage),
      );
    for (let i = 0; i < config.circuitBreaker.failureThreshold * 2; i += 1) {
      await assert.rejects(attempt(), /ECONNREFUSED/);
    }
    assert.equal(providerStatuses()[0].available, false);
  });

  await test('a provider that never answers is given up on after its time limit', async () => {
    resetProviders();
    const never = new Promise<never>(() => undefined);
    await assert.rejects(
      callProvider({ provider: 'FCM_PUSH', operation: 'test', timeoutMs: 20 }, () => never),
      ProviderTimeoutError,
    );
    assert.equal(providerStatuses()[0].available, false);
  });
};

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => process.exit(process.exitCode || finish()));
