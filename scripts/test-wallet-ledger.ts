import './helpers/isolated-redis-db';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { WalletService } from '../src/modules/wallet/wallet.service';
import { WALLET_CURRENCY } from '../src/modules/wallet/wallet.constant';
import { AppError } from '../src/utils/errors';
import { purgeWalletData } from './helpers/purge-wallet-ledger';

const RUN = crypto.randomBytes(3).toString('hex').toUpperCase();
const EMAIL_PREFIX = `wl.${RUN.toLowerCase()}.`;
const DEV_OTP = '123456';

const createdUserIds = new Set<string>();
let counter = 0;
let codeCounter = 0;
const uniqueCode = (): string =>
  `DL${RUN.slice(0, 3)}${(++codeCounter).toString(36).toUpperCase().padStart(3, '0')}`;

const mkUser = async (withWallet = true): Promise<string> => {
  const user = await prisma.user.create({
    data: {
      email: `${EMAIL_PREFIX}${++counter}@deligo.test`,
      isEmailVerified: true,
      referralCode: uniqueCode(),
    },
  });
  createdUserIds.add(user.id);
  if (withWallet)
    await prisma.wallet.create({ data: { userId: user.id, currency: WALLET_CURRENCY } });
  return user.id;
};

const entry = (userId: string, amount: string, key: string) => ({
  userId,
  amount,
  type: 'ADJUSTMENT' as const,
  idempotencyKey: `${RUN}:${key}`,
});

const post = (input: ReturnType<typeof entry>) =>
  prisma.$transaction((tx) => WalletService.postEntry(tx, input));

const walletOf = (userId: string) => prisma.wallet.findUniqueOrThrow({ where: { userId } });
const rowsOf = async (userId: string) =>
  prisma.walletTransaction.findMany({
    where: { wallet: { userId } },
    orderBy: { createdAt: 'asc' },
  });

/** The error text of a failed statement, including the driver's detail, for matching a name. */
const errorText = (err: unknown): string => {
  const base = err instanceof Error ? err.message : String(err);
  const meta = (err as { meta?: unknown; cause?: unknown }) ?? {};
  return `${base} ${JSON.stringify(meta.meta ?? {})} ${String((meta.cause as Error | undefined)?.message ?? '')}`;
};

const rejects = async (
  fn: () => Promise<unknown>,
  pattern: RegExp,
  label: string,
): Promise<void> => {
  try {
    await fn();
  } catch (err) {
    assert.match(errorText(err), pattern, `${label}: wrong error: ${errorText(err).slice(0, 300)}`);
    return;
  }
  assert.fail(`${label}: expected a failure, but it succeeded`);
};

// ---------------------------------------------------------------------------- runner

const failures: string[] = [];
let passed = 0;
const section = (title: string): void => {
  process.stdout.write(`\n── ${title}\n`);
};
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  try {
    await body();
    passed += 1;
    process.stdout.write(`✅ ${name}\n`);
  } catch (err) {
    failures.push(name);
    const reason = (err instanceof Error ? err.message : String(err))
      .split('\n')
      .filter(Boolean)
      .slice(0, 3)
      .join(' | ');
    process.stdout.write(`❌ ${name}\n   ${reason}\n`);
  }
};

// ============================================================================ posting entries

async function postingTests(): Promise<void> {
  section('Posting entries');

  await test('a credit writes one ledger row and moves the balance', async () => {
    const userId = await mkUser();
    const result = await post(entry(userId, '10.50', 'credit-1'));
    assert.equal(result.applied, true);
    assert.equal(result.balanceAfter?.toFixed(2), '10.50');

    assert.equal((await walletOf(userId)).balance.toFixed(2), '10.50');
    const rows = await rowsOf(userId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, result.transactionId);
    assert.equal(rows[0].amount.toFixed(2), '10.50');
    assert.equal(rows[0].balanceAfter?.toFixed(2), '10.50');
    assert.equal(rows[0].type, 'ADJUSTMENT');
    assert.equal(rows[0].currency, WALLET_CURRENCY);
    assert.equal(rows[0].idempotencyKey, `${RUN}:credit-1`);
  });

  await test('retrying a key changes nothing and returns the original entry', async () => {
    const userId = await mkUser();
    const first = await post(entry(userId, '4.00', 'retry'));
    const again = await post(entry(userId, '4.00', 'retry'));
    assert.equal(again.applied, false);
    assert.equal(again.transactionId, first.transactionId);
    assert.equal(again.balanceAfter?.toFixed(2), '4.00');
    assert.equal((await walletOf(userId)).balance.toFixed(2), '4.00');
    assert.equal((await rowsOf(userId)).length, 1);
  });

  await test('reusing a key for a different entry is refused and writes nothing', async () => {
    const userId = await mkUser();
    const other = await mkUser();
    await post(entry(userId, '4.00', 'reuse'));
    await rejects(() => post(entry(userId, '5.00', 'reuse')), /different entry/, 'other amount');
    await rejects(() => post(entry(other, '4.00', 'reuse')), /different entry/, 'other wallet');
    assert.equal((await walletOf(userId)).balance.toFixed(2), '4.00');
    assert.equal((await walletOf(other)).balance.toFixed(2), '0.00');
    assert.equal((await rowsOf(other)).length, 0);
  });

  await test('a debit lowers the balance; an overdraft is refused with 400 and writes nothing', async () => {
    const userId = await mkUser();
    await post(entry(userId, '10.00', 'd-credit'));
    const debit = await post(entry(userId, '-3.25', 'd-debit'));
    assert.equal(debit.balanceAfter?.toFixed(2), '6.75');

    try {
      await post(entry(userId, '-6.76', 'd-over'));
      assert.fail('overdraft succeeded');
    } catch (err) {
      assert.ok(err instanceof AppError, 'an AppError');
      assert.equal(err.statusCode, 400);
      assert.equal(err.message, 'Insufficient wallet balance');
    }
    assert.equal((await walletOf(userId)).balance.toFixed(2), '6.75');
    assert.equal((await rowsOf(userId)).length, 2);

    // The whole balance can be spent, to the cent.
    const empty = await post(entry(userId, '-6.75', 'd-all'));
    assert.equal(empty.balanceAfter?.toFixed(2), '0.00');
  });

  await test('replaying a debit after the balance moved on is a no-op, not an overdraft error', async () => {
    const userId = await mkUser();
    await post(entry(userId, '5.00', 'rd-credit'));
    await post(entry(userId, '-5.00', 'rd-debit'));
    const again = await post(entry(userId, '-5.00', 'rd-debit'));
    assert.equal(again.applied, false);
    assert.equal((await walletOf(userId)).balance.toFixed(2), '0.00');
  });

  await test('a user without a wallet gets one, in euro', async () => {
    const userId = await mkUser(false);
    assert.equal(await prisma.wallet.count({ where: { userId } }), 0);
    await post(entry(userId, '1.00', 'new-wallet'));
    const wallet = await walletOf(userId);
    assert.equal(wallet.currency, 'EUR');
    assert.equal(wallet.balance.toFixed(2), '1.00');
  });

  await test('a failed transaction leaves neither a ledger row nor a balance change', async () => {
    const userId = await mkUser();
    await post(entry(userId, '2.00', 'atomic-base'));
    await rejects(
      () =>
        prisma.$transaction(async (tx) => {
          await WalletService.postEntry(tx, entry(userId, '9.00', 'atomic-rolled-back'));
          throw new Error('caller failed after posting');
        }),
      /caller failed/,
      'rollback',
    );
    assert.equal((await walletOf(userId)).balance.toFixed(2), '2.00');
    assert.equal((await rowsOf(userId)).length, 1);
    // The key was rolled back too, so the event can be posted again.
    assert.equal((await post(entry(userId, '9.00', 'atomic-rolled-back'))).applied, true);
  });

  await test('invalid amounts are refused and write nothing', async () => {
    const userId = await mkUser();
    for (const bad of [
      '0',
      '0.00',
      '-0',
      '0.001',
      '1.005',
      'abc',
      'NaN',
      'Infinity',
      '',
      '10000000000.00',
    ]) {
      await rejects(
        () => post(entry(userId, bad, `bad-${bad}`)),
        /Wallet entry amount/,
        `"${bad}"`,
      );
    }
    assert.equal((await rowsOf(userId)).length, 0);
    assert.equal((await walletOf(userId)).balance.toFixed(2), '0.00');
  });

  await test('a wallet currency cannot be changed, so no wallet can hold another currency', async () => {
    const userId = await mkUser();
    await rejects(
      () => prisma.wallet.update({ where: { userId }, data: { currency: 'USD' } }),
      /currency is immutable/i,
      'usd wallet',
    );
    assert.equal((await walletOf(userId)).currency, WALLET_CURRENCY);
    assert.equal((await rowsOf(userId)).length, 0);
  });
}

// ============================================================================ concurrency

async function concurrencyTests(): Promise<void> {
  section('Concurrency');

  await test('25 concurrent credits to one wallet leave the balance exact and the chain consistent', async () => {
    const userId = await mkUser();
    const results = await Promise.all(
      Array.from({ length: 25 }, (_, i) => post(entry(userId, '1.00', `many-${i}`))),
    );
    assert.ok(results.every((r) => r.applied));
    assert.equal((await walletOf(userId)).balance.toFixed(2), '25.00');
    const rows = await rowsOf(userId);
    assert.equal(rows.length, 25);
    // Each entry saw a different balance: 1.00 .. 25.00, none twice (no lost update).
    const seen = rows.map((r) => r.balanceAfter?.toFixed(2)).sort();
    const expected = Array.from({ length: 25 }, (_, i) => (i + 1).toFixed(2)).sort();
    assert.deepEqual(seen, expected);
  });

  await test('10 concurrent posts of one key apply it exactly once', async () => {
    const userId = await mkUser();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => post(entry(userId, '7.00', 'same-key'))),
    );
    assert.equal(results.filter((r) => r.applied).length, 1);
    assert.equal(new Set(results.map((r) => r.transactionId)).size, 1);
    assert.equal((await walletOf(userId)).balance.toFixed(2), '7.00');
    assert.equal((await rowsOf(userId)).length, 1);
  });

  await test('concurrent debits cannot overdraw: exactly the affordable ones succeed', async () => {
    const userId = await mkUser();
    await post(entry(userId, '10.00', 'cd-credit'));
    const outcomes = await Promise.allSettled(
      Array.from({ length: 15 }, (_, i) => post(entry(userId, '-1.00', `cd-${i}`))),
    );
    assert.equal(outcomes.filter((o) => o.status === 'fulfilled').length, 10);
    assert.equal(outcomes.filter((o) => o.status === 'rejected').length, 5);
    assert.equal((await walletOf(userId)).balance.toFixed(2), '0.00');
  });

  await test('concurrent first credits to a user without a wallet create one wallet', async () => {
    const userId = await mkUser(false);
    await Promise.all(Array.from({ length: 8 }, (_, i) => post(entry(userId, '1.00', `cw-${i}`))));
    assert.equal(await prisma.wallet.count({ where: { userId } }), 1);
    assert.equal((await walletOf(userId)).balance.toFixed(2), '8.00');
  });
}

// ============================================================================ database rules

async function databaseRuleTests(): Promise<void> {
  section('Database rules (bypassing the service)');

  await test('a negative wallet balance is rejected by the database', async () => {
    const userId = await mkUser();
    await rejects(
      () => prisma.$executeRaw`UPDATE "wallets" SET "balance" = -0.01 WHERE "userId" = ${userId}`,
      /wallets_balance_non_negative|check constraint/i,
      'negative balance',
    );
  });

  await test('a zero ledger amount is rejected by the database', async () => {
    const userId = await mkUser();
    const wallet = await walletOf(userId);
    await rejects(
      () =>
        prisma.$executeRaw`INSERT INTO "wallet_transactions" ("id","walletId","amount","type") VALUES (${crypto.randomUUID()}, ${wallet.id}, 0, 'ADJUSTMENT')`,
      /wallet_transactions_amount_non_zero|check constraint/i,
      'zero amount',
    );
  });

  await test('a duplicate idempotency key is rejected by the database', async () => {
    const userId = await mkUser();
    const wallet = await walletOf(userId);
    const insert = () =>
      prisma.$executeRaw`INSERT INTO "wallet_transactions" ("id","walletId","amount","type","idempotencyKey") VALUES (${crypto.randomUUID()}, ${wallet.id}, 1, 'ADJUSTMENT', ${`${RUN}:raw-dup`})`;
    await insert();
    await rejects(insert, /idempotencyKey|unique|duplicate/i, 'duplicate key');
    // Rows without a key are not unique with one another.
    const noKey = () =>
      prisma.$executeRaw`INSERT INTO "wallet_transactions" ("id","walletId","amount","type") VALUES (${crypto.randomUUID()}, ${wallet.id}, 1, 'ADJUSTMENT')`;
    await noKey();
    await noKey();
    // (These raw rows bypass the balance; remove them so the invariant check at the end holds.)
    await prisma.walletTransaction.deleteMany({ where: { walletId: wallet.id } });
  });

  await test('a type outside the enum is rejected by the database', async () => {
    const userId = await mkUser();
    const wallet = await walletOf(userId);
    await rejects(
      () =>
        prisma.$executeRaw`INSERT INTO "wallet_transactions" ("id","walletId","amount","type") VALUES (${crypto.randomUUID()}, ${wallet.id}, 1, 'TOPUP')`,
      /WalletTransactionType|enum|invalid input/i,
      'unknown type',
    );
  });

  await test('a wallet with ledger history cannot be deleted (nor its user hard-deleted)', async () => {
    const userId = await mkUser();
    await post(entry(userId, '1.00', 'restrict'));
    const wallet = await walletOf(userId);
    await rejects(() => prisma.wallet.delete({ where: { id: wallet.id } }), /./, 'delete wallet');
    await rejects(() => prisma.user.delete({ where: { id: userId } }), /./, 'delete user');
    assert.equal((await rowsOf(userId)).length, 1, 'history intact');
  });

  await test('a wallet with no history is deleted along with its user, as before', async () => {
    const userId = await mkUser();
    await prisma.user.delete({ where: { id: userId } });
    assert.equal(await prisma.wallet.count({ where: { userId } }), 0);
    createdUserIds.delete(userId);
  });
}

// ============================================================================ reconciliation

async function reconciliationTests(): Promise<void> {
  section('Reconciliation');

  await test('balance equals the ledger sum for every wallet this run touched', async () => {
    const mismatches = await WalletService.findLedgerMismatches(prisma);
    const mine = mismatches.filter((m) => createdUserIds.has(m.userId));
    assert.deepEqual(mine, []);
  });

  await test('a tampered balance is detected', async () => {
    const userId = await mkUser();
    await post(entry(userId, '3.00', 'tamper'));
    await prisma.$executeRaw`UPDATE "wallets" SET "balance" = "balance" + 1 WHERE "userId" = ${userId}`;
    const found = (await WalletService.findLedgerMismatches(prisma)).filter(
      (m) => m.userId === userId,
    );
    assert.equal(found.length, 1);
    assert.equal(found[0].balance.toFixed(2), '4.00');
    assert.equal(found[0].ledgerSum.toFixed(2), '3.00');
    await prisma.$executeRaw`UPDATE "wallets" SET "balance" = 3 WHERE "userId" = ${userId}`;
    assert.equal(
      (await WalletService.findLedgerMismatches(prisma)).filter((m) => m.userId === userId).length,
      0,
    );
  });
}

// ============================================================================ signup wiring

let baseUrl = '';

async function signupTests(): Promise<void> {
  section('Signup creates euro wallets');

  await test('a new customer gets a EUR wallet with a zero balance and no ledger rows', async () => {
    const email = `${EMAIL_PREFIX}signup@deligo.test`;
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
    const send = async (route: string, body: unknown) => {
      const response = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as any };
    };
    const request = await send('/auth/customer/request-otp', { email });
    assert.equal(request.status, 200, `request-otp: ${request.status}`);
    const verify = await send('/auth/customer/verify-otp', {
      authSessionId: request.body.data.authSessionId,
      otp: DEV_OTP,
      email,
    });
    assert.equal(verify.status, 201, `verify-otp: ${verify.status}`);
    const userId = verify.body.data.user.id as string;
    createdUserIds.add(userId);

    const wallet = await walletOf(userId);
    assert.equal(wallet.currency, 'EUR');
    assert.equal(wallet.balance.toFixed(2), '0.00');
    assert.equal((await rowsOf(userId)).length, 0);
  });
}

// ============================================================================ run

async function cleanup(): Promise<void> {
  const users = await prisma.user.findMany({
    where: { OR: [{ email: { startsWith: EMAIL_PREFIX } }, { id: { in: [...createdUserIds] } }] },
    select: { id: true },
  });
  const all = [...new Set([...users.map((u) => u.id), ...createdUserIds])];
  // The ledger is restrict-on-delete and append-only: the purge helper removes its rows first.
  await purgeWalletData(prisma, all);
  await prisma.user.deleteMany({ where: { id: { in: all } } });
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
}

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api/v1`;

  try {
    await postingTests();
    await concurrencyTests();
    await databaseRuleTests();
    await reconciliationTests();
    await signupTests();
  } finally {
    await cleanup();
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

run()
  .then(() => {
    process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
    process.exit(failures.length === 0 ? 0 : 1);
  })
  .catch((err: unknown) => {
    console.error('\n❌ Wallet ledger tests could not run:', err);
    process.exit(1);
  });
