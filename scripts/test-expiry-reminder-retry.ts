/**
 * Part 11, retry reliability: attempt counting, backoff, provider-requested waits, daily quota,
 * configuration holds, `firstAttemptAt` / `holdStartedAt`, and the email idempotency window
 * (expiry-reminder.retry.ts and expiry-reminder.delivery.ts).
 *
 * Real PostgreSQL and Redis; Firebase and Resend are stubs. Nothing is ever sent.
 *
 * SAFETY. Opt-in and local only. It never reads .env, DATABASE_URL or REDIS_URL. It needs
 *   EXPIRY_REMINDER_RETRY_TEST_URL        localhost PostgreSQL, database name "throwaway..."
 *   EXPIRY_REMINDER_RETRY_TEST_REDIS_URL  localhost Redis on a port other than 6379
 * refuses a database that already holds users, uses its own Redis key prefix and removes
 * everything it created.
 *   docker run -d --rm --name pg-retry-test -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55438:5432 postgres:16
 *   docker run -d --rm --name redis-retry-test -p 127.0.0.1:56390:6379 redis:7-alpine
 *   # create database throwaway_expiry_retry, then apply the migrations to it:
 *   DOTENV_CONFIG_PATH=/dev/null DATABASE_URL=<URL> DIRECT_URL=<URL> npx prisma migrate deploy
 *   EXPIRY_REMINDER_RETRY_TEST_URL=<URL> EXPIRY_REMINDER_RETRY_TEST_REDIS_URL=redis://127.0.0.1:56390 \
 *     npm run test:expiry-reminder-retry
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '@prisma/client';
import {
  addLisbonDays,
  getLisbonDayStart,
  getLisbonToday,
  isInsideDeliveryWindow,
} from '../src/modules/expiry-reminder/expiry-reminder.date';
import {
  deliverExpiryReminder,
  expiryReminderIdempotencyKey,
  type DeliveryResult,
  type ExpiryDeliveryDb,
  type ExpiryDeliveryDeps,
} from '../src/modules/expiry-reminder/expiry-reminder.delivery';
import {
  classifyResendError,
  createPrismaEmailContactStore,
  parseRetryAfterMs,
  type ResendEmailPayload,
  type ResendEmailResponse,
} from '../src/modules/expiry-reminder/expiry-reminder.email';
import { renderExpiryReminderEmailHtml } from '../src/modules/expiry-reminder/expiry-reminder.email-template';
import {
  createPrismaPushTokenStore,
  type PushTokenStore,
} from '../src/modules/expiry-reminder/expiry-reminder.push';
import { reconcileExpiryReminders } from '../src/modules/expiry-reminder/expiry-reminder.reconciler';
import {
  holdRecheckAt,
  MAX_DELIVERY_ATTEMPTS,
  MAX_RETRY_AFTER_MS,
  nextRetryAt,
  quotaRetryAt,
  RETRY_DELAYS_MS,
  withJitter,
} from '../src/modules/expiry-reminder/expiry-reminder.retry';
import { summarizeExpiryReminderLedger } from '../src/modules/expiry-reminder/expiry-reminder.status';
import {
  createExpiryReminderRuntime,
  type ExpiryReminderRuntime,
} from '../src/queues/expiry-reminder.runtime';

const refuse = (message: string): never => {
  console.error(`⛔ Refusing to run: ${message} (see the header of this file). Nothing was run.`);
  process.exit(1);
};
const localUrl = (name: string): URL => {
  const value = process.env[name];
  if (!value) return refuse(`${name} is not set`);
  try {
    const url = new URL(value);
    const overrides = url.searchParams.getAll('host');
    const hosts = overrides.length ? overrides : [url.hostname];
    if (!hosts.every((host) => host === 'localhost' || host === '127.0.0.1')) {
      return refuse(`${name} is not local`);
    }
    return url;
  } catch {
    return refuse(`${name} is not a valid URL`);
  }
};
const databaseUrl = localUrl('EXPIRY_REMINDER_RETRY_TEST_URL');
if (!databaseUrl.pathname.replace(/^\//, '').startsWith('throwaway')) {
  refuse('the database name must start with "throwaway"');
}
const redisUrl = localUrl('EXPIRY_REMINDER_RETRY_TEST_REDIS_URL');
if (!redisUrl.port || redisUrl.port === '6379') {
  refuse('use a throwaway Redis on a port other than 6379');
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: databaseUrl.toString() }),
});
const db: ExpiryDeliveryDb = prisma;
const runId = crypto.randomBytes(4).toString('hex');

let passed = 0;
const failures: string[] = [];

// ---- time -----------------------------------------------------------------------------------

const MINUTE = 60_000;
const HOUR = 3_600_000;
const NOW = new Date('2030-07-15T12:00:00.000Z'); // 13:00 Lisbon: inside the window
const at = (iso: string): Date => new Date(iso);
const after = (ms: number, from: Date = NOW): Date => new Date(from.getTime() + ms);
const lisbonNoonInDays = (n: number): Date =>
  new Date(getLisbonDayStart(addLisbonDays(getLisbonToday(NOW), n)).getTime() + 12 * HOUR);

let clock = NOW;
const none = (): number => 0;
const mid = (): number => 0.5;
const top = (): number => 0.999999;

// ---- stubs ----------------------------------------------------------------------------------

const providers = {
  pushes: 0,
  emails: [] as Array<{ payload: ResendEmailPayload; idempotencyKey?: string }>,
  push: async (): Promise<string> => 'push-id',
  email: async (): Promise<ResendEmailResponse> => ({ data: { id: 'email-id' }, error: null }),
};
const ok = { push: providers.push, email: providers.email };

const pushError = (code: string) => (): Promise<string> =>
  Promise.reject(Object.assign(new Error('stub'), { code }));
const emailError =
  (name: string, statusCode: number | null, headers?: Record<string, string>) =>
  async (): Promise<ResendEmailResponse> => ({
    data: null,
    error: { name, statusCode },
    headers: headers ?? null,
  });

const deps = (overrides: Partial<ExpiryDeliveryDeps> = {}): ExpiryDeliveryDeps => ({
  db,
  now: () => clock,
  audience: 'ALL',
  random: mid, // no jitter; a window spread of 30 minutes
  push: {
    messaging: {
      send: () => {
        providers.pushes += 1;
        return providers.push();
      },
    },
    tokens: createPrismaPushTokenStore(prisma),
  },
  email: {
    resend: {
      emails: {
        send: (payload, options) => {
          providers.emails.push({ payload, idempotencyKey: options?.idempotencyKey });
          return providers.email();
        },
      },
    },
    from: 'reminders@retry.example',
    contacts: createPrismaEmailContactStore(prisma),
  },
  ...overrides,
});
const deliver = (
  id: string,
  overrides: Partial<ExpiryDeliveryDeps> = {},
): Promise<DeliveryResult> => deliverExpiryReminder(deps(overrides), id);

// ---- fixtures -------------------------------------------------------------------------------

let seq = 0;
interface Rows {
  userId: string;
  docId: string;
  push: string;
  email: string;
}
/** A driver whose licence expires in 10 days, with its two PENDING ledger rows. */
const driverRows = async (): Promise<Rows> => {
  seq += 1;
  const user = await prisma.user.create({
    data: {
      referralCode: `RTY-${runId}-${seq}`,
      role: 'DRIVER',
      email: `${runId}.${seq}@retry.example`,
      isEmailVerified: true,
      fcmToken: `token-${runId}-${seq}`,
    },
    select: { id: true },
  });
  const profile = await prisma.driverProfile.create({
    data: { userId: user.id },
    select: { id: true },
  });
  const doc = await prisma.driverDocument.create({
    data: {
      driverProfileId: profile.id,
      drivingLicenseExpiresAt: lisbonNoonInDays(10),
      verificationStatus: 'APPROVED',
    },
    select: { id: true },
  });
  await reconcileExpiryReminders(prisma, { now: NOW });
  const rows = await prisma.expiryReminderDelivery.findMany({
    where: { recipientUserId: user.id },
    select: { id: true, channel: true },
  });
  const idOf = (channel: 'PUSH' | 'EMAIL'): string => rows.find((r) => r.channel === channel)!.id;
  return { userId: user.id, docId: doc.id, push: idOf('PUSH'), email: idOf('EMAIL') };
};

const rowOf = (id: string) => prisma.expiryReminderDelivery.findUniqueOrThrow({ where: { id } });
const update = (id: string, data: Prisma.ExpiryReminderDeliveryUpdateInput) =>
  prisma.expiryReminderDelivery.update({ where: { id }, data });
/** Move the clock to the row's next attempt. */
const due = async (id: string): Promise<Date> => {
  clock = (await rowOf(id)).nextAttemptAt!;
  return clock;
};

const cleanup = async (): Promise<void> => {
  const users = { referralCode: { startsWith: `RTY-${runId}-` } };
  await prisma.expiryReminderDelivery.deleteMany({ where: { recipientUser: users } });
  await prisma.driverDocument.deleteMany({ where: { driverProfile: { user: users } } });
  await prisma.driverProfile.deleteMany({ where: { user: users } });
  await prisma.user.deleteMany({ where: users });
};

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  clock = NOW;
  providers.pushes = 0;
  providers.emails = [];
  providers.push = ok.push;
  providers.email = ok.email;
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`  ✗ ${name}\n    ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await cleanup();
  }
};

const unconfirmed = { outcome: 'FAILED', code: 'DELIVERY_UNCONFIRMED' } as const;

// ---- tests ----------------------------------------------------------------------------------

const main = async (): Promise<void> => {
  if ((await prisma.user.count()) > 0) refuse('the database already holds users');
  console.log('Part 11: expiry reminder retry reliability\n');

  console.log('Schedule (pure)');
  await test('8 attempts in all: seven delays of 5m 15m 1h 3h 6h 12h 24h', async () => {
    assert.equal(MAX_DELIVERY_ATTEMPTS, 8);
    assert.deepEqual(
      RETRY_DELAYS_MS.map((ms) => ms / MINUTE),
      [5, 15, 60, 180, 360, 720, 1440],
    );
    assert.equal(RETRY_DELAYS_MS.length, MAX_DELIVERY_ATTEMPTS - 1);
  });

  await test('jitter stays within ±20% of every delay and really varies', async () => {
    for (const delay of RETRY_DELAYS_MS) {
      assert.equal(withJitter(delay, none), delay * 0.8);
      assert.equal(withJitter(delay, mid), delay);
      assert.ok(withJitter(delay, top) <= delay * 1.2);
      for (let i = 0; i < 200; i += 1) {
        const value = withJitter(delay, Math.random);
        assert.ok(value >= delay * 0.8 && value <= delay * 1.2);
      }
    }
    assert.ok(new Set(Array.from({ length: 20 }, () => withJitter(HOUR, Math.random))).size > 1);
  });

  await test('every retry time is inside the Lisbon window, in summer and winter and over DST', async () => {
    const starts = [
      '2030-07-15T19:58:00.000Z', // 20:58 summer
      '2030-01-15T20:58:00.000Z', // 20:58 winter
      '2030-03-30T20:30:00.000Z', // the night the clocks go forward
      '2030-10-26T19:30:00.000Z', // the night they go back
      '2030-07-15T08:00:00.000Z',
    ];
    for (const start of starts) {
      for (const random of [none, mid, top]) {
        const times = [
          ...RETRY_DELAYS_MS.map((_, i) => nextRetryAt(at(start), i + 1, undefined, random)),
          nextRetryAt(at(start), 1, 30 * HOUR, random),
          quotaRetryAt(at(start), undefined, random),
          holdRecheckAt(at(start), random),
        ];
        for (const time of times) {
          assert.ok(isInsideDeliveryWindow(time), `${start} -> ${time.toISOString()}`);
          assert.ok(time > at(start));
        }
      }
    }
  });

  await test('retries pushed to the morning are spread over the first hour', async () => {
    const evening = at('2030-07-15T19:58:00.000Z');
    const opening = '2030-07-16T07:00:00.000Z';
    assert.equal(nextRetryAt(evening, 1, undefined, none).toISOString(), opening);
    const latest = nextRetryAt(evening, 1, undefined, top);
    assert.ok(latest > at(opening) && latest < at('2030-07-16T08:00:00.000Z'));
  });

  await test('Retry-After is a floor: longer wins, shorter keeps the backoff, junk is ignored', async () => {
    for (const random of [none, mid, top]) {
      assert.ok(nextRetryAt(NOW, 1, 2 * HOUR, random) >= after(2 * HOUR));
      assert.ok(nextRetryAt(NOW, 1, 2 * HOUR, random) <= after(2.4 * HOUR));
    }
    assert.equal(nextRetryAt(NOW, 1, 1000, mid).getTime(), after(5 * MINUTE).getTime());
    for (const junk of [undefined, 0, -5, Number.NaN]) {
      assert.equal(nextRetryAt(NOW, 1, junk, mid).getTime(), after(5 * MINUTE).getTime());
    }
    const absurd = nextRetryAt(NOW, 1, Number.POSITIVE_INFINITY, none);
    assert.ok(
      absurd >= after(MAX_RETRY_AFTER_MS) && absurd < after(MAX_RETRY_AFTER_MS + 24 * HOUR),
    );
  });

  await test('Retry-After header: seconds or HTTP date; anything else is ignored', async () => {
    assert.equal(parseRetryAfterMs({ 'retry-after': '90' }), 90_000);
    assert.equal(
      parseRetryAfterMs({
        'retry-after': 'Mon, 15 Jul 2030 12:10:00 GMT',
        date: 'Mon, 15 Jul 2030 12:00:00 GMT',
      }),
      10 * MINUTE,
    );
    for (const value of ['', 'soon', '-5', '1.5', '0', 'Mon, 15 Jul 2020 12:00:00 GMT']) {
      assert.equal(parseRetryAfterMs({ 'retry-after': value }), undefined, value);
    }
    for (const headers of [undefined, null, {}]) {
      assert.equal(parseRetryAfterMs(headers), undefined);
    }
  });

  await test('a 401/403 (including an unverified sender) is configuration, not a bad message', async () => {
    for (const name of ['validation_error', 'application_error', 'something_new']) {
      assert.equal(classifyResendError({ name, statusCode: 403 }).code, 'EMAIL_PROVIDER_CONFIG');
    }
    assert.equal(
      classifyResendError({ name: 'validation_error', statusCode: 422 }).code,
      'EMAIL_REQUEST_REJECTED',
    );
  });

  console.log('\nAttempts and Retry-After at delivery');
  await test('the first delivery is attempt 1; the 8th failure is the last, at the scheduled gaps', async () => {
    const d = await driverRows();
    assert.equal((await rowOf(d.push)).attempts, 0);
    providers.push = pushError('messaging/server-unavailable');
    const gaps: number[] = [];
    let result = await deliver(d.push);
    while (result.outcome === 'RETRY_SCHEDULED') {
      const row = await rowOf(d.push);
      assert.equal(row.maxAttempts, 8);
      // keep the milestone current: judge the schedule from a fixed instant inside the window
      gaps.push((row.nextAttemptAt!.getTime() - clock.getTime()) / MINUTE);
      await update(d.push, { nextAttemptAt: null });
      result = await deliver(d.push);
    }
    assert.deepEqual(result, { outcome: 'FAILED', code: 'RETRIES_EXHAUSTED' });
    assert.equal(providers.pushes, 8);
    assert.equal((await rowOf(d.push)).attempts, 8);
    assert.equal(gaps.length, 7);
    assert.deepEqual(gaps.slice(0, 4), [5, 15, 60, 180]); // later ones are moved by the window
  });

  await test('Email Retry-After is honoured exactly; the row is not due before it', async () => {
    const d = await driverRows();
    providers.email = emailError('rate_limit_exceeded', 429, { 'retry-after': '7200' });
    assert.equal((await deliver(d.email)).code, 'EMAIL_RATE_LIMITED');
    const next = (await rowOf(d.email)).nextAttemptAt!;
    assert.ok(next >= after(2 * HOUR));
    clock = after(2 * HOUR - MINUTE);
    assert.equal((await deliver(d.email)).code, 'NOT_DUE');
    assert.equal(providers.emails.length, 1);
    assert.equal((await rowOf(d.email)).attempts, 1);
  });

  console.log('\nDaily quota');
  await test('deferred to the next morning, again and again, without consuming attempts', async () => {
    const d = await driverRows();
    providers.email = emailError('daily_quota_exceeded', 429);
    for (const day of ['16', '17']) {
      assert.equal((await deliver(d.email)).code, 'EMAIL_DAILY_QUOTA_EXCEEDED');
      const row = await rowOf(d.email);
      assert.equal(row.status, 'RETRY_WAIT');
      assert.equal(row.attempts, 0);
      assert.equal(row.outcomeCode, null); // refused: nothing was accepted
      assert.equal(row.holdStartedAt, null);
      assert.equal(row.nextAttemptAt?.toISOString(), `2030-07-${day}T07:30:00.000Z`);
      await due(d.email);
    }
    providers.email = ok.email;
    assert.equal((await deliver(d.email)).outcome, 'SENT'); // days later: never accepted, so safe
    assert.equal((await rowOf(d.email)).attempts, 1);
  });

  console.log('\nConfiguration hold');
  const holdCases: Array<[string, 'push' | 'email', () => void, string]> = [
    [
      'Firebase credentials',
      'push',
      () => (providers.push = pushError('app/invalid-credential')),
      'PUSH_PROVIDER_AUTH',
    ],
    [
      'Resend API key',
      'email',
      () => (providers.email = emailError('invalid_api_key', 403)),
      'EMAIL_PROVIDER_CONFIG',
    ],
    [
      'Resend monthly quota',
      'email',
      () => (providers.email = emailError('monthly_quota_exceeded', 429)),
      'EMAIL_QUOTA_EXCEEDED',
    ],
  ];
  for (const [name, channel, breakIt, code] of holdCases) {
    await test(`${name}: held with no attempt consumed, the start kept, then sent and cleared`, async () => {
      const d = await driverRows();
      const id = d[channel];
      breakIt();
      for (let i = 0; i < 10; i += 1) {
        assert.deepEqual(await deliver(id), { outcome: 'RETRY_SCHEDULED', code });
        const row = await rowOf(id);
        assert.equal(row.attempts, 0);
        assert.equal(row.holdStartedAt?.getTime(), NOW.getTime());
        assert.equal(row.nextAttemptAt!.getTime() > clock.getTime(), true);
        if (i < 9) await due(id);
      }
      const status = await summarizeExpiryReminderLedger(prisma, clock);
      assert.equal(status.onHold, 1);
      assert.equal(status.providerConfigErrors, 1);
      await due(id);
      providers.push = ok.push;
      providers.email = ok.email;
      assert.equal((await deliver(id)).outcome, 'SENT');
      const row = await rowOf(id);
      assert.equal(row.holdStartedAt, null);
      assert.equal(row.attempts, 1);
    });
  }

  await test('a hold is given up only when it still fails more than 72 hours after it began', async () => {
    const d = await driverRows();
    providers.push = pushError('messaging/mismatched-credential');
    await update(d.push, {
      status: 'RETRY_WAIT',
      holdStartedAt: after(-72 * HOUR),
    });
    assert.equal((await deliver(d.push)).outcome, 'RETRY_SCHEDULED'); // exactly 72 h: still held
    await update(d.push, { holdStartedAt: after(-72 * HOUR - MINUTE), nextAttemptAt: null });
    assert.deepEqual(await deliver(d.push), { outcome: 'FAILED', code: 'PROVIDER_HOLD_EXPIRED' });
    const row = await rowOf(d.push);
    assert.equal(row.status, 'FAILED');
    assert.equal(row.lastErrorCode, 'PUSH_PROVIDER_AUTH');
    assert.equal(row.attempts, 0);
    assert.ok(row.holdStartedAt);
    assert.equal((await deliver(d.push)).code, 'TERMINAL');
  });

  await test('fixed after a long pause: sent, not failed for the age of the hold', async () => {
    const d = await driverRows();
    await update(d.push, { status: 'RETRY_WAIT', holdStartedAt: after(-100 * HOUR) });
    assert.equal((await deliver(d.push)).outcome, 'SENT');
    assert.equal((await rowOf(d.push)).holdStartedAt, null);
  });

  await test('no Resend key: held, the provider never called, firstAttemptAt not set', async () => {
    const d = await driverRows();
    const email = { ...deps().email, resend: null };
    assert.equal((await deliver(d.email, { email })).code, 'EMAIL_PROVIDER_CONFIG');
    const row = await rowOf(d.email);
    assert.equal(row.firstAttemptAt, null);
    assert.ok(row.holdStartedAt);
  });

  await test('a rate limit ends a hold; a network error does not', async () => {
    const d = await driverRows();
    providers.email = emailError('invalid_api_key', 403);
    await deliver(d.email);
    await due(d.email);
    providers.email = emailError('application_error', null);
    await deliver(d.email);
    assert.ok((await rowOf(d.email)).holdStartedAt);
    await due(d.email);
    providers.email = emailError('rate_limit_exceeded', 429);
    await deliver(d.email);
    assert.equal((await rowOf(d.email)).holdStartedAt, null);
  });

  console.log('\nfirstAttemptAt');
  await test('set by the first provider call and never changed by later ones', async () => {
    const d = await driverRows();
    providers.push = pushError('messaging/server-unavailable');
    providers.email = emailError('rate_limit_exceeded', 429);
    for (const id of [d.push, d.email]) {
      clock = NOW;
      assert.equal((await rowOf(id)).firstAttemptAt, null);
      await deliver(id);
      for (let i = 0; i < 3; i += 1) {
        await due(id);
        await deliver(id);
        assert.equal((await rowOf(id)).firstAttemptAt?.getTime(), NOW.getTime());
      }
    }
    providers.email = ok.email;
    await due(d.email);
    await deliver(d.email);
    assert.equal((await rowOf(d.email)).firstAttemptAt?.getTime(), NOW.getTime());
  });

  await test('not set when nothing reached the provider (skip, cancel, token lookup failure)', async () => {
    const skipped = await driverRows();
    await prisma.user.update({ where: { id: skipped.userId }, data: { fcmToken: null } });
    assert.equal((await deliver(skipped.push)).outcome, 'SKIPPED');
    const cancelled = await driverRows();
    await prisma.driverDocument.update({
      where: { id: cancelled.docId },
      data: { drivingLicenseExpiresAt: lisbonNoonInDays(900) },
    });
    assert.equal((await deliver(cancelled.push)).outcome, 'CANCELLED');
    const lookup = await driverRows();
    const tokens: PushTokenStore = {
      getFcmToken: () => Promise.reject(new Error('db')),
      clearFcmToken: async () => undefined,
    };
    const push = { ...deps().push, tokens };
    assert.equal((await deliver(lookup.push, { push })).code, 'PUSH_TOKEN_LOOKUP_FAILED');
    for (const id of [skipped.push, cancelled.push, lookup.push]) {
      assert.equal((await rowOf(id)).firstAttemptAt, null);
    }
    assert.equal(providers.pushes, 0);
  });

  await test('a timeout before the provider call is not uncertain, and the late call never happens', async () => {
    const d = await driverRows();
    const real = createPrismaPushTokenStore(prisma);
    const tokens: PushTokenStore = {
      ...real,
      getFcmToken: async (userId) => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return real.getFcmToken(userId);
      },
    };
    const push = { ...deps().push, tokens };
    assert.deepEqual(await deliver(d.push, { push, sendTimeoutMs: 20 }), {
      outcome: 'RETRY_SCHEDULED',
      code: 'PRE_SEND_TIMEOUT',
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(providers.pushes, 0);
    const row = await rowOf(d.push);
    assert.equal(row.status, 'RETRY_WAIT');
    assert.equal(row.firstAttemptAt, null);
  });

  console.log('\nEmail idempotency window');
  await test('uncertain: retried with the same key and payload inside the window', async () => {
    const d = await driverRows();
    providers.email = emailError('internal_server_error', 500);
    assert.equal((await deliver(d.email)).outcome, 'RETRY_SCHEDULED');
    assert.equal((await rowOf(d.email)).outcomeCode, 'SEND_UNCERTAIN');
    clock = at('2030-07-16T10:00:00.000Z'); // 22 hours after the first call
    providers.email = ok.email;
    assert.equal((await deliver(d.email)).outcome, 'SENT');
    assert.equal(providers.emails.length, 2);
    for (const call of providers.emails) {
      assert.equal(call.idempotencyKey, expiryReminderIdempotencyKey(d.email));
    }
    assert.deepEqual(providers.emails[0].payload, providers.emails[1].payload);
  });

  await test('uncertain, window over: never sent again, with its own code, shown in status', async () => {
    const d = await driverRows();
    providers.email = emailError('application_error', null);
    await deliver(d.email);
    await update(d.email, { nextAttemptAt: null });
    clock = at('2030-07-16T12:00:00.000Z'); // 24 hours after the first call
    providers.email = ok.email;
    assert.deepEqual(await deliver(d.email), unconfirmed);
    assert.equal(providers.emails.length, 1);
    const row = await rowOf(d.email);
    assert.equal(row.lastErrorCode, 'IDEMPOTENCY_WINDOW_EXPIRED');
    const status = await summarizeExpiryReminderLedger(prisma, clock);
    assert.equal(status.idempotencyWindowExpired, 1);
    assert.equal(status.unconfirmed, 1);
  });

  await test('a later refusal does not make an uncertain email certain', async () => {
    const d = await driverRows();
    providers.email = emailError('internal_server_error', 500);
    await deliver(d.email);
    await due(d.email);
    providers.email = emailError('rate_limit_exceeded', 429);
    await deliver(d.email);
    assert.equal((await rowOf(d.email)).outcomeCode, 'SEND_UNCERTAIN');
    await due(d.email);
    providers.email = emailError('validation_error', 422);
    assert.deepEqual(await deliver(d.email), unconfirmed);
    assert.equal((await rowOf(d.email)).lastErrorCode, 'EMAIL_REQUEST_REJECTED');
  });

  await test('uncertain then stale, unsubscribable or out of attempts: unconfirmed, never CANCELLED', async () => {
    const uncertain = async (): Promise<Rows> => {
      clock = NOW;
      const d = await driverRows();
      providers.email = emailError('internal_server_error', 500);
      await deliver(d.email);
      await due(d.email);
      return d;
    };
    const stale = await uncertain();
    await prisma.driverDocument.update({
      where: { id: stale.docId },
      data: { drivingLicenseExpiresAt: lisbonNoonInDays(900) },
    });
    assert.deepEqual(await deliver(stale.email), unconfirmed);
    const gone = await uncertain();
    await prisma.user.update({ where: { id: gone.userId }, data: { isEmailVerified: false } });
    assert.deepEqual(await deliver(gone.email), unconfirmed);
    const last = await uncertain();
    await update(last.email, { attempts: 7 });
    assert.deepEqual(await deliver(last.email), unconfirmed);
    assert.equal((await rowOf(last.email)).lastErrorCode, 'EMAIL_PROVIDER_UNAVAILABLE');
  });

  await test('the provider rejects the reused key (changed message): unconfirmed, no new key', async () => {
    const d = await driverRows();
    providers.email = emailError('application_error', null);
    await deliver(d.email);
    await due(d.email);
    await prisma.user.update({
      where: { id: d.userId },
      data: { email: `${runId}.changed@retry.example` },
    });
    providers.email = emailError('invalid_idempotent_request', 409);
    assert.deepEqual(await deliver(d.email), unconfirmed);
    assert.equal((await rowOf(d.email)).lastErrorCode, 'EMAIL_IDEMPOTENCY_KEY_REJECTED');
    assert.equal(new Set(providers.emails.map((e) => e.idempotencyKey)).size, 1);
  });

  await test('a row from before firstAttemptAt, with an unknown last result, is not re-sent', async () => {
    const d = await driverRows();
    await update(d.email, {
      status: 'RETRY_WAIT',
      attempts: 1,
      lastErrorCode: 'EMAIL_PROVIDER_UNAVAILABLE',
    });
    assert.deepEqual(await deliver(d.email), unconfirmed);
    assert.equal(providers.emails.length, 0);
  });

  await test('the footer year comes from the row, so a retry after New Year renders the same HTML', async () => {
    const d = await driverRows();
    await update(d.email, { createdAt: at('2029-12-31T12:00:00.000Z') });
    await deliver(d.email);
    assert.match(providers.emails[0].payload.html, /&copy; 2029 Deligo/);
    const content = {
      language: 'EN' as const,
      subject: 's',
      heading: 'h',
      documentLabel: 'l',
      expiryDateText: 'e',
      paragraphs: ['p'],
    };
    assert.match(
      await renderExpiryReminderEmailHtml(content),
      new RegExp(`&copy; ${new Date().getFullYear()} Deligo`),
    );
  });

  console.log('\nPush uncertainty, terminal states, restarts');
  await test('an uncertain Push is never retried (including an unreadable FCM response)', async () => {
    for (const code of ['app/network-timeout', 'messaging/unknown-error']) {
      const d = await driverRows();
      providers.push = pushError(code);
      assert.deepEqual(await deliver(d.push), unconfirmed);
      const row = await rowOf(d.push);
      assert.equal(row.nextAttemptAt, null);
      clock = after(HOUR);
      assert.equal((await deliver(d.push)).code, 'TERMINAL');
      clock = NOW;
    }
    assert.equal(providers.pushes, 2);
  });

  await test('terminal rows are never reset, whatever their new columns say', async () => {
    const d = await driverRows();
    const states: Array<['SENT' | 'SKIPPED' | 'CANCELLED' | 'FAILED', string | null]> = [
      ['SENT', null],
      ['SKIPPED', 'NO_PUSH_TOKEN'],
      ['CANCELLED', 'EXPIRY_CHANGED'],
      ['FAILED', 'DELIVERY_UNCONFIRMED'],
      ['FAILED', 'PROVIDER_HOLD_EXPIRED'],
      ['FAILED', 'RETRIES_EXHAUSTED'],
    ];
    for (const [status, outcomeCode] of states) {
      await update(d.email, {
        status,
        outcomeCode,
        holdStartedAt: after(-100 * HOUR),
        firstAttemptAt: after(-100 * HOUR),
      });
      const before = await rowOf(d.email);
      assert.equal((await deliver(d.email)).code, 'TERMINAL');
      await reconcileExpiryReminders(prisma, { now: NOW });
      assert.deepEqual(await rowOf(d.email), before);
    }
    assert.equal(providers.emails.length, 0);
  });

  await test('a stale job cannot take a held row again (the attempt count did not move)', async () => {
    const d = await driverRows();
    providers.push = pushError('app/invalid-credential');
    // Eight jobs read the same PENDING row; the one that claims it holds it and restores attempts.
    const results = await Promise.all(Array.from({ length: 8 }, () => deliver(d.push)));
    assert.equal(results.filter((r) => r.outcome === 'RETRY_SCHEDULED').length, 1);
    assert.equal(providers.pushes, 1);
    let reads = 0;
    const heldRow = await rowOf(d.push);
    const staleDb = {
      ...db,
      expiryReminderDelivery: {
        findUnique: async () => {
          reads += 1;
          return { ...heldRow, status: 'RETRY_WAIT', nextAttemptAt: null };
        },
        updateMany: (args: Prisma.ExpiryReminderDeliveryUpdateManyArgs) =>
          prisma.expiryReminderDelivery.updateMany(args),
      },
    } as unknown as ExpiryDeliveryDb;
    assert.equal((await deliver(d.push, { db: staleDb })).code, 'CLAIMED_ELSEWHERE');
    assert.equal(reads, 1);
    assert.equal(providers.pushes, 1);
  });

  await test('worker restart and repeated ticks: a waiting row is queued once, only when due', async () => {
    const d = await driverRows();
    const prefix = `retry-${runId}`;
    const start = (): ExpiryReminderRuntime =>
      createExpiryReminderRuntime({
        ...deps(),
        db: prisma,
        connection: { host: redisUrl.hostname, port: Number(redisUrl.port) },
        prefix,
        rateLimit: { max: 1000, duration: 1000 },
      });
    const settle = async (runtime: ExpiryReminderRuntime, status: string): Promise<void> => {
      const deadline = Date.now() + 20_000;
      for (;;) {
        const rows = [await rowOf(d.push), await rowOf(d.email)];
        const counts = await runtime.deliveryQueue.getJobCounts('waiting', 'active', 'delayed');
        if (rows.every((r) => r.status === status) && Object.values(counts).every((n) => !n))
          return;
        assert.ok(Date.now() < deadline, `timed out waiting for ${status}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    providers.push = pushError('app/invalid-credential');
    providers.email = emailError('internal_server_error', 500);
    let runtime = start();
    try {
      await runtime.tick();
      await settle(runtime, 'RETRY_WAIT');
      const before = [await rowOf(d.push), await rowOf(d.email)];
      await runtime.close();
      runtime = start(); // a restart
      assert.equal((await runtime.tick()).dispatch.enqueued, 0);
      assert.deepEqual([await rowOf(d.push), await rowOf(d.email)], before);
      providers.push = ok.push;
      providers.email = ok.email;
      clock = after(2 * HOUR);
      await Promise.all([runtime.tick(), runtime.tick()]);
      await settle(runtime, 'SENT');
      assert.equal(providers.pushes, 2);
      assert.equal(providers.emails.length, 2);
    } finally {
      await runtime.deliveryQueue.obliterate({ force: true }).catch(() => undefined);
      await runtime.reconcileQueue.obliterate({ force: true }).catch(() => undefined);
      await runtime.close();
    }
  });
};

main()
  .catch((error: unknown) => {
    failures.push(`unexpected: ${error instanceof Error ? error.message : String(error)}`);
  })
  .finally(async () => {
    await cleanup().catch((error: unknown) => failures.push(`cleanup: ${String(error)}`));
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failures.length} failed`);
    if (failures.length > 0) console.log(`Failed: ${failures.join('; ')}`);
    process.exit(failures.length > 0 ? 1 : 0);
  });
