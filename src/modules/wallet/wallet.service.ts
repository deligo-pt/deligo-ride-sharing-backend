import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { BadRequestError, InternalError } from '../../utils/errors';
import {
  INSUFFICIENT_WALLET_BALANCE_MESSAGE,
  WALLET_AMOUNT_SCALE,
  WALLET_CURRENCY,
  WALLET_MAX_AMOUNT,
} from './wallet.constant';
import type { LedgerDb, LedgerMismatch, PostEntryInput, PostEntryResult } from './wallet.interface';

interface WalletRow {
  id: string;
  balance: Prisma.Decimal;
  currency: string;
}

interface LedgerRow {
  id: string;
  walletId: string;
  amount: Prisma.Decimal;
  type: string;
  referralId: string | null;
  balanceAfter: Prisma.Decimal | null;
}

const toDecimal = (value: unknown): Prisma.Decimal => new Prisma.Decimal(String(value));

const parseAmount = (amount: Prisma.Decimal | string): Prisma.Decimal => {
  let parsed: Prisma.Decimal;
  try {
    parsed = new Prisma.Decimal(amount);
  } catch {
    throw new InternalError('Wallet entry amount is not a number');
  }
  if (!parsed.isFinite() || parsed.isZero()) {
    throw new InternalError('Wallet entry amount must be a non-zero number');
  }
  if (parsed.decimalPlaces() > WALLET_AMOUNT_SCALE) {
    throw new InternalError(`Wallet entry amount has more than ${WALLET_AMOUNT_SCALE} decimals`);
  }
  if (parsed.abs().greaterThan(WALLET_MAX_AMOUNT)) {
    throw new InternalError('Wallet entry amount is out of range');
  }
  return parsed;
};

/** Takes the wallet row lock, creating the wallet first if the user has none. */
const lockWallet = async (db: LedgerDb, userId: string): Promise<WalletRow> => {
  const select = async (): Promise<WalletRow | undefined> => {
    const rows = await db.$queryRaw<WalletRow[]>`
      SELECT "id", "balance", "currency" FROM "wallets" WHERE "userId" = ${userId} FOR UPDATE`;
    return rows[0] && { ...rows[0], balance: toDecimal(rows[0].balance) };
  };

  const existing = await select();
  if (existing) return existing;

  await db.$executeRaw`
    INSERT INTO "wallets" ("id", "userId", "balance", "currency", "createdAt", "updatedAt")
    VALUES (${randomUUID()}, ${userId}, 0, ${WALLET_CURRENCY}, now(), now())
    ON CONFLICT ("userId") DO NOTHING`;
  const created = await select();
  if (!created) throw new InternalError('Wallet could not be created');
  return created;
};

const findEntryByKey = async (db: LedgerDb, key: string): Promise<LedgerRow | undefined> => {
  const rows = await db.$queryRaw<LedgerRow[]>`
    SELECT "id", "walletId", "amount", "type"::text AS "type", "referralId", "balanceAfter"
    FROM "wallet_transactions" WHERE "idempotencyKey" = ${key}`;
  return rows[0];
};

const replayOf = (
  existing: LedgerRow,
  walletId: string,
  amount: Prisma.Decimal,
  type: string,
  referralId: string | null,
  key: string,
): PostEntryResult => {
  // The same key for a different entry means two business events share one key: a bug, and
  // returning the first entry as if it were the second would hide it.
  if (
    existing.walletId !== walletId ||
    existing.type !== type ||
    existing.referralId !== referralId ||
    !toDecimal(existing.amount).equals(amount)
  ) {
    throw new InternalError(`Wallet idempotency key ${key} was already used for a different entry`);
  }
  return {
    applied: false,
    transactionId: existing.id,
    balanceAfter: existing.balanceAfter === null ? null : toDecimal(existing.balanceAfter),
  };
};

/**
 * The only way to move money in or out of a wallet. Call it inside a transaction: the ledger row and
 * the balance change commit together, and the lock on the wallet row (held until the transaction
 * ends) serialises concurrent entries for one wallet, so the balance is exact under load.
 *
 * Retrying an entry with the same `idempotencyKey` is safe: the second call changes nothing and
 * returns `applied: false`.
 */
const postEntry = async (db: LedgerDb, input: PostEntryInput): Promise<PostEntryResult> => {
  const amount = parseAmount(input.amount);
  if (!input.idempotencyKey) throw new InternalError('Wallet entry needs an idempotency key');
  const referralId = input.referralId ?? null;
  if (input.type === 'REFERRAL_REWARD' && referralId === null) {
    throw new InternalError('A referral reward entry needs the referralId it pays for');
  }

  const wallet = await lockWallet(db, input.userId);
  if (wallet.currency !== WALLET_CURRENCY) {
    throw new InternalError(`Wallet ${wallet.id} is in ${wallet.currency}, not ${WALLET_CURRENCY}`);
  }

  // Checked under the wallet lock, so two retries of one key cannot both get past it. Done before
  // the balance check: a replayed debit must not fail just because the balance has moved on.
  const existing = await findEntryByKey(db, input.idempotencyKey);
  if (existing)
    return replayOf(existing, wallet.id, amount, input.type, referralId, input.idempotencyKey);

  const balanceAfter = wallet.balance.plus(amount);
  if (balanceAfter.isNegative()) throw new BadRequestError(INSUFFICIENT_WALLET_BALANCE_MESSAGE);

  const transactionId = randomUUID();
  const inserted = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO "wallet_transactions"
      ("id", "walletId", "amount", "type", "currency", "description", "reference",
       "referralId", "balanceAfter", "idempotencyKey", "createdAt")
    VALUES
      (${transactionId}, ${wallet.id}, ${amount.toFixed(WALLET_AMOUNT_SCALE)}::numeric,
       ${input.type}::"WalletTransactionType", ${WALLET_CURRENCY},
       ${input.description ?? null}, ${input.reference ?? null}, ${referralId},
       ${balanceAfter.toFixed(WALLET_AMOUNT_SCALE)}::numeric, ${input.idempotencyKey}, now())
    ON CONFLICT ("idempotencyKey") DO NOTHING
    RETURNING "id"`;

  if (inserted.length === 0) {
    // Only another wallet can hold this key now (this wallet is locked and had no such row).
    throw new InternalError(
      `Wallet idempotency key ${input.idempotencyKey} was already used for a different entry`,
    );
  }

  await db.$executeRaw`
    UPDATE "wallets"
    SET "balance" = ${balanceAfter.toFixed(WALLET_AMOUNT_SCALE)}::numeric, "updatedAt" = now()
    WHERE "id" = ${wallet.id}`;

  return { applied: true, transactionId, balanceAfter };
};

/** Wallets whose balance is not the sum of their ledger. Should always be empty. */
const findLedgerMismatches = async (db: LedgerDb): Promise<LedgerMismatch[]> => {
  const rows = await db.$queryRaw<LedgerMismatch[]>`
    SELECT w."id" AS "walletId", w."userId", w."balance",
           COALESCE(SUM(t."amount"), 0) AS "ledgerSum"
    FROM "wallets" AS w
    LEFT JOIN "wallet_transactions" AS t ON t."walletId" = w."id"
    GROUP BY w."id", w."userId", w."balance"
    HAVING w."balance" <> COALESCE(SUM(t."amount"), 0)`;
  return rows.map((row) => ({
    ...row,
    balance: toDecimal(row.balance),
    ledgerSum: toDecimal(row.ledgerSum),
  }));
};

export const WalletService = {
  postEntry,
  findLedgerMismatches,
};
