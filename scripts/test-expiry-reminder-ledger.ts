/**
 * Part 11, Step 5.2: the ExpiryReminderDelivery ledger table (prisma/schema/expiry-reminders.prisma).
 *
 * Checks, against a real PostgreSQL with all migrations applied, that:
 *  - the unique identity (source type, owner, document kind, Lisbon expiry date, milestone,
 *    recipient, channel) rejects a duplicate, including a concurrent one, and ignores sourceRowId;
 *  - a different channel, recipient, milestone, expiry date, owner, document kind (ID front vs
 *    back) or source type is a separate row;
 *  - sourceRowId is nullable (Operator Licence) and not a foreign key; the Lisbon expiry date is
 *    stored as a plain DATE; defaults are as designed;
 *  - the catalogue has exactly the approved indexes, the named unique index and a CASCADE foreign
 *    key to users, and deleting a user removes their rows while leaving others untouched.
 *
 * SAFETY. Opt-in and local only. It never reads .env or DATABASE_URL: pass a throwaway LOCAL
 * database in EXPIRY_REMINDER_LEDGER_TEST_URL. It refuses any host other than localhost/127.0.0.1
 * and any database whose name does not start with "throwaway", opens no Redis connection and
 * imports nothing from src/ except the pure date helpers. It creates its own users and removes
 * everything it created. Example:
 *   docker run -d --rm --name pg-ledger-test -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55433:5432 postgres:16
 *   # create database throwaway_expiry_ledger, then apply the migrations to it:
 *   DOTENV_CONFIG_PATH=/dev/null DATABASE_URL=<that URL> DIRECT_URL=<that URL> npx prisma migrate deploy
 *   EXPIRY_REMINDER_LEDGER_TEST_URL=<that URL> npm run test:expiry-reminder-ledger
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { toLisbonDate } from '../src/modules/expiry-reminder/expiry-reminder.date';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

const connectionString = process.env.EXPIRY_REMINDER_LEDGER_TEST_URL;
if (!connectionString) {
  console.error(
    'EXPIRY_REMINDER_LEDGER_TEST_URL is not set. Point it at a throwaway LOCAL PostgreSQL ' +
      '(see the header of this file). Nothing was run.',
  );
  process.exit(1);
}
try {
  const url = new URL(connectionString);
  const overrides = url.searchParams.getAll('host');
  const hosts = overrides.length ? overrides : [url.hostname];
  if (!hosts.every((host) => LOCAL_HOSTS.has(host))) throw new Error('host is not local');
  if (!url.pathname.replace(/^\//, '').startsWith('throwaway')) {
    throw new Error('database name must start with "throwaway"');
  }
} catch (error) {
  console.error(
    `⛔ Refusing to run: EXPIRY_REMINDER_LEDGER_TEST_URL must be a URL on localhost/127.0.0.1 ` +
      `for a database whose name starts with "throwaway" (${error instanceof Error ? error.message : 'invalid URL'}).`,
  );
  process.exit(1);
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

let passed = 0;
const failures: string[] = [];
const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`  ✗ ${name}\n    ${error instanceof Error ? error.message : String(error)}`);
  }
};

const runId = crypto.randomBytes(4).toString('hex');
const userIds: string[] = [];
const makeUser = async (label: string): Promise<string> => {
  const user = await prisma.user.create({
    data: { referralCode: `LEDGER-${runId}-${label}`, role: 'DRIVER' },
    select: { id: true },
  });
  userIds.push(user.id);
  return user.id;
};

// The Lisbon expiry date as the stored DATE: UTC midnight of the calendar date.
const localDate = (instant: Date): Date => new Date(`${toLisbonDate(instant)}T00:00:00.000Z`);

const EXPIRY = new Date('2030-07-15T23:30:00.000Z'); // 2030-07-16 00:30 in Lisbon summer time

type Row = Prisma.ExpiryReminderDeliveryUncheckedCreateInput;
const baseRow = (recipientUserId: string, ownerId: string): Row => ({
  sourceType: 'DRIVER_DOCUMENT',
  ownerId,
  documentKind: 'DRIVING_LICENCE',
  expiryLocalDate: localDate(EXPIRY),
  expiryInstant: EXPIRY,
  sourceRowId: `row-${runId}-1`,
  milestone: 30,
  recipientUserId,
  recipientReason: 'DRIVER_SELF',
  channel: 'PUSH',
});

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const main = async (): Promise<void> => {
  const owner = `owner-${runId}`;
  const alice = await makeUser('alice');
  const bob = await makeUser('bob');
  const carol = await makeUser('carol');

  console.log('Part 11 / Step 5.2: expiry reminder ledger\n');

  console.log('Defaults and column semantics');
  await test('a minimal row gets the designed defaults', async () => {
    const row = await prisma.expiryReminderDelivery.create({ data: baseRow(alice, owner) });
    assert.equal(row.status, 'PENDING');
    assert.equal(row.attempts, 0);
    assert.equal(row.maxAttempts, 5);
    assert.equal(row.language, 'EN');
    for (const nullable of [
      row.nextAttemptAt,
      row.leaseUntil,
      row.leaseOwner,
      row.outcomeCode,
      row.lastErrorCode,
      row.providerMessageId,
      row.sentAt,
    ]) {
      assert.equal(nullable, null);
    }
    assert.ok(row.createdAt instanceof Date && row.updatedAt instanceof Date);
    assert.match(row.id, /^[0-9a-f-]{36}$/);
  });
  await test('the Lisbon expiry date is a plain DATE (UTC 23:30 on the 15th is the 16th in Lisbon)', async () => {
    const [stored] = await prisma.$queryRaw<{ d: string; t: string }[]>`
      SELECT "expiryLocalDate"::text AS d, "expiryInstant"::text AS t
        FROM "expiry_reminder_deliveries" WHERE "ownerId" = ${owner}`;
    assert.equal(stored.d, '2030-07-16');
    assert.equal(stored.t, '2030-07-15 23:30:00');
    const [column] = await prisma.$queryRaw<{ t: string }[]>`
      SELECT data_type AS t FROM information_schema.columns
       WHERE table_name = 'expiry_reminder_deliveries' AND column_name = 'expiryLocalDate'`;
    assert.equal(column.t, 'date');
  });
  await test('language PT and every status/channel enum value can be stored', async () => {
    const row = await prisma.expiryReminderDelivery.create({
      data: {
        ...baseRow(alice, `${owner}-enums`),
        language: 'PT',
        status: 'RETRY_WAIT',
        channel: 'EMAIL',
      },
    });
    assert.equal(row.language, 'PT');
    assert.equal(row.status, 'RETRY_WAIT');
  });
  await test('an unknown enum value or an unknown recipient is rejected by the database', async () => {
    await assert.rejects(
      prisma.$executeRawUnsafe(
        `INSERT INTO "expiry_reminder_deliveries"
           ("id","sourceType","ownerId","documentKind","expiryLocalDate","expiryInstant","milestone",
            "recipientUserId","recipientReason","channel","updatedAt")
         VALUES ('x','IN_APP','o','DRIVING_LICENCE','2030-01-01','2030-01-01',30,$1,'DRIVER_SELF','PUSH',now())`,
        alice,
      ),
    );
    await assert.rejects(
      prisma.expiryReminderDelivery.create({ data: baseRow('no-such-user', `${owner}-fk`) }),
      (error: unknown) =>
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003',
    );
  });

  console.log('\nIdempotency identity');
  await test('an exact duplicate is rejected, and so is one with a different sourceRowId (re-upload)', async () => {
    const o = `${owner}-dup`;
    await prisma.expiryReminderDelivery.create({ data: baseRow(bob, o) });
    await assert.rejects(
      prisma.expiryReminderDelivery.create({ data: baseRow(bob, o) }),
      isUniqueViolation,
    );
    await assert.rejects(
      prisma.expiryReminderDelivery.create({
        data: { ...baseRow(bob, o), sourceRowId: 'a-new-document-version' },
      }),
      isUniqueViolation,
    );
    await assert.rejects(
      prisma.expiryReminderDelivery.create({ data: { ...baseRow(bob, o), sourceRowId: null } }),
      isUniqueViolation,
    );
    assert.equal(await prisma.expiryReminderDelivery.count({ where: { ownerId: o } }), 1);
  });
  await test('createMany skipDuplicates makes a repeated reconcile run a no-op', async () => {
    const o = `${owner}-skip`;
    const rows: Row[] = [baseRow(alice, o), { ...baseRow(alice, o), channel: 'EMAIL' }];
    assert.equal(
      (await prisma.expiryReminderDelivery.createMany({ data: rows, skipDuplicates: true })).count,
      2,
    );
    assert.equal(
      (await prisma.expiryReminderDelivery.createMany({ data: rows, skipDuplicates: true })).count,
      0,
    );
    assert.equal(await prisma.expiryReminderDelivery.count({ where: { ownerId: o } }), 2);
  });
  await test('the compound unique key works as a Prisma where-unique (upsert target)', async () => {
    const o = `${owner}-upsert`;
    const identity = {
      sourceType: 'DRIVER_DOCUMENT',
      ownerId: o,
      documentKind: 'DRIVING_LICENCE',
      expiryLocalDate: localDate(EXPIRY),
      milestone: 30,
      recipientUserId: alice,
      channel: 'PUSH',
    } as const;
    const first = await prisma.expiryReminderDelivery.upsert({
      where: { expiry_reminder_identity: identity },
      create: baseRow(alice, o),
      update: {},
    });
    const second = await prisma.expiryReminderDelivery.upsert({
      where: { expiry_reminder_identity: identity },
      create: baseRow(alice, o),
      update: {},
    });
    assert.equal(first.id, second.id);
  });
  await test('two concurrent identical inserts: exactly one wins', async () => {
    const o = `${owner}-race`;
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        prisma.expiryReminderDelivery.create({ data: baseRow(carol, o) }),
      ),
    );
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    for (const r of results) {
      if (r.status === 'rejected') assert.ok(isUniqueViolation(r.reason));
    }
    assert.equal(await prisma.expiryReminderDelivery.count({ where: { ownerId: o } }), 1);
  });

  console.log('\nSeparate identities');
  const o2 = `${owner}-sep`;
  await prisma.expiryReminderDelivery.create({ data: baseRow(alice, o2) });
  const variants: Array<[string, Partial<Row>]> = [
    ['a different channel (EMAIL)', { channel: 'EMAIL' }],
    ['a different recipient', { recipientUserId: bob, recipientReason: 'FLEET_MANAGER' }],
    ['a different milestone (15)', { milestone: 15 }],
    ['the expiry milestone 0', { milestone: 0 }],
    [
      'a changed expiry date (a new identity starts reminders over)',
      {
        expiryLocalDate: new Date('2030-08-16T00:00:00.000Z'),
        expiryInstant: new Date('2030-08-16T10:00:00.000Z'),
      },
    ],
    ['another owner', { ownerId: `${o2}-other` }],
    [
      'another document kind',
      { documentKind: 'REPRESENTATIVE_ID_FRONT', sourceType: 'OPERATOR_DOCUMENT' },
    ],
    ['another source type with the same ids', { sourceType: 'OPERATOR_DOCUMENT' }],
  ];
  for (const [name, change] of variants) {
    await test(`${name} is a separate row`, async () => {
      const row = await prisma.expiryReminderDelivery.create({
        data: { ...baseRow(alice, o2), ...change },
      });
      assert.ok(row.id);
    });
  }
  await test('Representative ID front and back with the same date and recipient are two rows', async () => {
    const o = `${owner}-id`;
    const common = {
      ...baseRow(alice, o),
      sourceType: 'OPERATOR_DOCUMENT',
      recipientReason: 'OPERATOR_OWNER',
    } as const;
    await prisma.expiryReminderDelivery.create({
      data: { ...common, documentKind: 'REPRESENTATIVE_ID_FRONT' },
    });
    await prisma.expiryReminderDelivery.create({
      data: { ...common, documentKind: 'REPRESENTATIVE_ID_BACK' },
    });
    assert.equal(await prisma.expiryReminderDelivery.count({ where: { ownerId: o } }), 2);
  });
  await test('OPERATOR_LICENCE works with a null sourceRowId (and a second null row is still a duplicate)', async () => {
    const o = `${owner}-imt`;
    const licence: Row = {
      ...baseRow(alice, o),
      sourceType: 'OPERATOR_LICENCE',
      documentKind: 'IMT_LICENCE',
      sourceRowId: null,
      recipientReason: 'OPERATOR_OWNER',
    };
    const row = await prisma.expiryReminderDelivery.create({ data: licence });
    assert.equal(row.sourceRowId, null);
    await assert.rejects(
      prisma.expiryReminderDelivery.create({ data: licence }),
      isUniqueViolation,
    );
  });

  console.log('\nCatalogue: indexes and foreign key');
  await test('exactly the approved indexes exist, with the expected columns', async () => {
    const rows = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
       WHERE schemaname = current_schema() AND tablename = 'expiry_reminder_deliveries' ORDER BY indexname`;
    const byName = new Map(rows.map((r) => [r.indexname, r.indexdef]));
    assert.deepEqual([...byName.keys()].sort(), [
      'expiry_reminder_deliveries_identity_key',
      'expiry_reminder_deliveries_leaseUntil_idx',
      'expiry_reminder_deliveries_pkey',
      'expiry_reminder_deliveries_recipientUserId_createdAt_idx',
      'expiry_reminder_deliveries_status_nextAttemptAt_idx',
    ]);
    assert.match(
      byName.get('expiry_reminder_deliveries_identity_key') as string,
      /^CREATE UNIQUE INDEX .*\("sourceType", "ownerId", "documentKind", "expiryLocalDate", milestone, "recipientUserId", channel\)$/,
    );
    assert.match(
      byName.get('expiry_reminder_deliveries_status_nextAttemptAt_idx') as string,
      /\(status, "nextAttemptAt"\)$/,
    );
    assert.match(
      byName.get('expiry_reminder_deliveries_leaseUntil_idx') as string,
      /\("leaseUntil"\)$/,
    );
    assert.match(
      byName.get('expiry_reminder_deliveries_recipientUserId_createdAt_idx') as string,
      /\("recipientUserId", "createdAt"\)$/,
    );
  });
  await test('the identity is a unique index and sourceRowId is not part of it', async () => {
    const [index] = await prisma.$queryRaw<{ indisunique: boolean; cols: string[] }[]>`
      SELECT i.indisunique, array_agg(a.attname::text ORDER BY k.ord)::text[] AS cols
        FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid
        CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
       WHERE c.relname = 'expiry_reminder_deliveries_identity_key'
       GROUP BY i.indisunique`;
    assert.equal(index.indisunique, true);
    assert.deepEqual(index.cols, [
      'sourceType',
      'ownerId',
      'documentKind',
      'expiryLocalDate',
      'milestone',
      'recipientUserId',
      'channel',
    ]);
    assert.ok(!index.cols.includes('sourceRowId'));
  });
  await test('the only foreign key is recipientUserId -> users with ON DELETE CASCADE', async () => {
    const fks = await prisma.$queryRaw<{ conname: string; confdeltype: string; target: string }[]>`
      SELECT conname, confdeltype::text AS confdeltype, confrelid::regclass::text AS target
        FROM pg_constraint
       WHERE conrelid = 'expiry_reminder_deliveries'::regclass AND contype = 'f'`;
    assert.equal(fks.length, 1);
    assert.equal(fks[0].conname, 'expiry_reminder_deliveries_recipientUserId_fkey');
    assert.equal(fks[0].confdeltype, 'c');
    assert.equal(fks[0].target, 'users');
  });
  await test("deleting a user removes only that recipient's rows", async () => {
    const dave = await makeUser('dave');
    const o = `${owner}-cascade`;
    await prisma.expiryReminderDelivery.createMany({
      data: [baseRow(dave, o), { ...baseRow(dave, o), channel: 'EMAIL' }, baseRow(alice, o)],
    });
    await prisma.user.delete({ where: { id: dave } });
    userIds.splice(userIds.indexOf(dave), 1);
    const left = await prisma.expiryReminderDelivery.findMany({ where: { ownerId: o } });
    assert.equal(left.length, 1);
    assert.equal(left[0].recipientUserId, alice);
  });
  await test('the status/nextAttemptAt and recipient/createdAt indexes serve their queries', async () => {
    // With so few rows the planner prefers a scan, so ask it what it CAN use.
    await prisma.$executeRawUnsafe('SET enable_seqscan = off');
    try {
      const plan = async (sql: string, ...args: unknown[]): Promise<string> =>
        (await prisma.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN ${sql}`, ...args))
          .map((r) => r['QUERY PLAN'])
          .join('\n');
      assert.match(
        await plan(
          `SELECT id FROM "expiry_reminder_deliveries" WHERE status = 'PENDING' AND "nextAttemptAt" <= now()`,
        ),
        /expiry_reminder_deliveries_status_nextAttemptAt_idx/,
      );
      assert.match(
        await plan(`SELECT id FROM "expiry_reminder_deliveries" WHERE "leaseUntil" < now()`),
        /expiry_reminder_deliveries_leaseUntil_idx/,
      );
      assert.match(
        await plan(
          `SELECT id FROM "expiry_reminder_deliveries" WHERE "recipientUserId" = $1 ORDER BY "createdAt" DESC`,
          alice,
        ),
        /expiry_reminder_deliveries_recipientUserId_createdAt_idx/,
      );
    } finally {
      await prisma.$executeRawUnsafe('RESET enable_seqscan');
    }
  });
};

const cleanup = async (): Promise<void> => {
  // The ledger rows go with the users (ON DELETE CASCADE).
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  const leftover = await prisma.expiryReminderDelivery.count({
    where: { recipientUserId: { in: userIds } },
  });
  if (leftover !== 0) failures.push(`cleanup left ${leftover} ledger rows`);
};

main()
  .catch((error: unknown) => {
    failures.push(`unexpected: ${error instanceof Error ? error.message : String(error)}`);
  })
  .finally(async () => {
    await cleanup().catch((error: unknown) => failures.push(`cleanup: ${String(error)}`));
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failures.length} failed`);
    if (failures.length > 0) {
      console.error(`Failed: ${failures.join('; ')}`);
      process.exit(1);
    }
  });
