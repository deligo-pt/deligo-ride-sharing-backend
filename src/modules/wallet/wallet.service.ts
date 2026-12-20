import { randomUUID } from 'node:crypto';
import { Prisma, type WalletStatus, type WalletTransactionDirection } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { BadRequestError, InternalError } from '../../utils/errors';
import { roundMoney, toDecimal } from '../../utils/money';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { LedgerService } from './ledger.service';
import {
  INSUFFICIENT_WALLET_BALANCE_MESSAGE,
  LEDGER_ACCOUNT_CODES,
  WALLET_AMOUNT_SCALE,
  WALLET_CURRENCY,
  WALLET_EVENT_NAMES,
  WALLET_MAX_AMOUNT,
  WALLET_STATUS_ALLOWS,
} from './wallet.constant';
import { WalletErrors } from './wallet.errors';
import type {
  LedgerDb,
  LedgerMismatch,
  LockedWallet,
  MovementInput,
  MovementResult,
  PostEntryInput,
  PostEntryResult,
} from './wallet.interface';

const ZERO = new Prisma.Decimal(0);
const nonNegative = (value: Prisma.Decimal): Prisma.Decimal => (value.isNegative() ? ZERO : value);

interface LockedRow {
  id: string;
  userId: string;
  walletReference: string;
  ownerType: LockedWallet['ownerType'];
  ownerId: string;
  walletType: LockedWallet['walletType'];
  balance: Prisma.Decimal;
  reservedBalance: Prisma.Decimal;
  pendingBalance: Prisma.Decimal;
  currency: string;
  status: WalletStatus;
}

const toLocked = (row: LockedRow): LockedWallet => ({
  ...row,
  balance: toDecimal(row.balance),
  reservedBalance: toDecimal(row.reservedBalance),
  pendingBalance: toDecimal(row.pendingBalance),
});

const LOCK_COLUMNS = Prisma.sql`"id", "userId", "walletReference", "ownerType"::text AS "ownerType",
  "ownerId", "walletType"::text AS "walletType", "balance", "reservedBalance", "pendingBalance",
  "currency", "status"::text AS "status"`;

/** The amount of an operation: positive, exact, within the wallet's column range. */
const parseGross = (amount: Prisma.Decimal | string): Prisma.Decimal => {
  let parsed: Prisma.Decimal;
  try {
    parsed = new Prisma.Decimal(amount);
  } catch {
    throw WalletErrors.amountInvalid('The amount is not a number.');
  }
  if (!parsed.isFinite() || parsed.lessThanOrEqualTo(0)) {
    throw WalletErrors.amountInvalid('The amount must be greater than zero.');
  }
  if (parsed.decimalPlaces() > WALLET_AMOUNT_SCALE) {
    throw WalletErrors.amountInvalid(`The amount has more than ${WALLET_AMOUNT_SCALE} decimals.`);
  }
  if (parsed.greaterThan(WALLET_MAX_AMOUNT)) throw WalletErrors.amountInvalid('The amount is out of range.');
  return parsed;
};

const assertCurrency = (wallet: LockedWallet, currency?: string): void => {
  if (wallet.currency !== WALLET_CURRENCY) {
    throw new InternalError(`Wallet ${wallet.id} is in ${wallet.currency}, not ${WALLET_CURRENCY}`);
  }
  if (currency !== undefined && currency.toUpperCase() !== wallet.currency) {
    throw WalletErrors.currencyMismatch();
  }
};

/** Takes the row lock of a wallet. Serialises every movement of one wallet until the transaction ends. */
const lockWalletById = async (db: LedgerDb, walletId: string): Promise<LockedWallet | null> => {
  const rows = await db.$queryRaw<LockedRow[]>`
    SELECT ${LOCK_COLUMNS} FROM "wallets" WHERE "id" = ${walletId} FOR UPDATE`;
  return rows[0] ? toLocked(rows[0]) : null;
};

/** Locks the wallet of a user, creating it first when the user has none. */
const lockWalletByUserId = async (db: LedgerDb, userId: string): Promise<LockedWallet> => {
  const select = async (): Promise<LockedWallet | undefined> => {
    const rows = await db.$queryRaw<LockedRow[]>`
      SELECT ${LOCK_COLUMNS} FROM "wallets" WHERE "userId" = ${userId} FOR UPDATE`;
    return rows[0] ? toLocked(rows[0]) : undefined;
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

/** The wallet a Customer user owns, locked. Created on first use (§6: "first time the wallet feature is used"). */
const lockCustomerWallet = async (db: LedgerDb, userId: string): Promise<LockedWallet> => {
  const wallet = await lockWalletByUserId(db, userId);
  if (wallet.ownerType !== 'CUSTOMER') throw WalletErrors.accessDenied();
  return wallet;
};

const availableOf = (wallet: { balance: Prisma.Decimal; reservedBalance: Prisma.Decimal }): Prisma.Decimal =>
  wallet.balance.minus(wallet.reservedBalance);

const assertStatusAllows = (wallet: LockedWallet, kind: MovementInput['kind']): void => {
  const allowed = WALLET_STATUS_ALLOWS[wallet.status] ?? [];
  if (!allowed.includes(kind)) throw WalletErrors.notActive(wallet.status);
};

const money = (value: Prisma.Decimal): string => value.toFixed(WALLET_AMOUNT_SCALE);

const eventPayload = (
  wallet: LockedWallet,
  row: {
    id: string;
    transactionReference: string | null;
    type: string;
    direction: string;
    status: string;
    grossAmount: Prisma.Decimal;
    currency: string;
    sourceType: string | null;
    sourceId: string | null;
    rideId: string | null;
    paymentReference: string | null;
    refundReference: string | null;
    originalTransactionId: string | null;
    balanceAfter: Prisma.Decimal | null;
  },
): Prisma.InputJsonObject => ({
  walletId: wallet.id,
  walletReference: wallet.walletReference,
  customerId: wallet.ownerType === 'CUSTOMER' ? wallet.ownerId : null,
  transactionId: row.id,
  transactionReference: row.transactionReference,
  type: row.type,
  direction: row.direction,
  status: row.status,
  amount: money(row.grossAmount),
  currency: row.currency,
  sourceType: row.sourceType,
  sourceId: row.sourceId,
  rideId: row.rideId,
  paymentReference: row.paymentReference,
  refundReference: row.refundReference,
  originalTransactionId: row.originalTransactionId,
  balanceAfter: row.balanceAfter === null ? null : money(row.balanceAfter),
});

const ledgerLines = (
  input: MovementInput,
): Array<{ accountCode: string; debit?: Prisma.Decimal; credit?: Prisma.Decimal; walletId?: string }> => {
  const counter = input.counterAccountCode;
  if (!counter) throw new InternalError('A wallet movement needs a counter ledger account');
  const liability = LEDGER_ACCOUNT_CODES.CUSTOMER_WALLET_LIABILITY;
  return input.balanceDelta.isPositive()
    ? [
        { accountCode: counter, debit: input.amount },
        { accountCode: liability, credit: input.amount, walletId: input.wallet.id },
      ]
    : [
        { accountCode: liability, debit: input.amount, walletId: input.wallet.id },
        { accountCode: counter, credit: input.amount },
      ];
};

const sameEntry = (
  existing: {
    walletId: string;
    type: string;
    amount: Prisma.Decimal;
    grossAmount: Prisma.Decimal;
    referralId: string | null;
  },
  input: MovementInput,
): boolean =>
  existing.walletId === input.wallet.id &&
  existing.type === input.type &&
  toDecimal(existing.grossAmount).equals(input.amount) &&
  (input.type !== 'REFERRAL_REWARD' || existing.referralId === (input.referralId ?? null));

const resultOf = (
  applied: boolean,
  row: MovementResult['transaction'],
): MovementResult => ({ applied, transaction: row });

const TRANSACTION_SELECT = {
  id: true,
  transactionReference: true,
  walletId: true,
  type: true,
  status: true,
  direction: true,
  amount: true,
  grossAmount: true,
  balanceAfter: true,
  ledgerTransactionId: true,
  referralId: true,
} as const;

/**
 * The only way money moves in a wallet. Call it inside a transaction with the wallet already
 * locked (`lockWalletById` / `lockCustomerWallet`): the ledger journal, the wallet transaction and
 * the cached balances commit together, and the lock serialises concurrent movements.
 *
 * Retrying with the same `idempotencyKey` changes nothing and returns `applied: false`.
 */
const applyMovement = async (db: LedgerDb, input: MovementInput): Promise<MovementResult> => {
  if (!input.idempotencyKey) throw WalletErrors.idempotencyKeyRequired();
  parseGross(input.amount);
  const { wallet } = input;

  if (input.existingTransactionId) {
    // Completing a pending row (a confirmed top-up): done once, whoever asks again gets the same row.
    const current = await db.walletTransaction.findUnique({
      where: { id: input.existingTransactionId },
      select: { ...TRANSACTION_SELECT },
    });
    if (!current || current.walletId !== wallet.id) throw WalletErrors.transactionNotFound();
    if (current.status === 'COMPLETED' || current.status === 'REVERSED') return resultOf(false, current);
    if (current.status !== 'PENDING' && current.status !== 'PROCESSING') {
      throw WalletErrors.transactionInvalidTransition(current.status, 'COMPLETED');
    }
  } else {
    // Under the wallet lock, so two retries of one key cannot both get past it. Done before the
    // status and balance checks: a replay must not fail because the world has moved on.
    const replayed = await db.walletTransaction.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      select: { ...TRANSACTION_SELECT },
    });
    if (replayed) {
      if (!sameEntry(replayed, input)) throw WalletErrors.idempotencyConflict();
      return resultOf(false, replayed);
    }
  }

  assertCurrency(wallet);
  assertStatusAllows(wallet, input.kind);

  const reservedDelta = input.reservedDelta ?? ZERO;
  const balanceAfter = wallet.balance.plus(input.balanceDelta);
  const reservedAfter = wallet.reservedBalance.plus(reservedDelta);
  if (balanceAfter.isNegative() || reservedAfter.isNegative() || reservedAfter.greaterThan(balanceAfter)) {
    throw WalletErrors.insufficientBalance();
  }

  let ledgerTransactionId: string | null = null;
  if (!input.balanceDelta.isZero()) {
    const key = input.ledgerIdempotencyKey ?? `wallet-tx:${input.idempotencyKey}`;
    const posted = input.mirrorLedgerTransactionId
      ? await LedgerService.reverseJournal(db, input.mirrorLedgerTransactionId, {
          idempotencyKey: key,
          description: input.description ?? undefined,
          actorId: input.actorId,
          correlationId: input.correlationId,
        })
      : await LedgerService.postJournal(db, {
          sourceType: input.sourceType,
          sourceId: input.sourceId ?? null,
          description: input.description ?? null,
          currency: wallet.currency,
          idempotencyKey: key,
          lines: ledgerLines(input),
          actorId: input.actorId,
          correlationId: input.correlationId,
        });
    ledgerTransactionId = posted.ledgerTransactionId;
  }

  const direction: WalletTransactionDirection = input.balanceDelta.isPositive()
    ? 'CREDIT'
    : input.balanceDelta.isNegative()
      ? 'DEBIT'
      : 'NONE';
  const now = new Date();
  const status = input.status ?? 'COMPLETED';
  const data = {
    amount: input.balanceDelta,
    grossAmount: input.amount,
    reservedDelta,
    direction,
    status,
    balanceAfter,
    ledgerTransactionId,
    completedAt: status === 'COMPLETED' ? now : null,
    failureCode: null,
    failureReason: null,
  };

  let row;
  if (input.existingTransactionId) {
    row = await db.walletTransaction.update({
      where: { id: input.existingTransactionId },
      data,
      select: {
        ...TRANSACTION_SELECT,
        currency: true,
        sourceType: true,
        sourceId: true,
        rideId: true,
        paymentReference: true,
        refundReference: true,
        originalTransactionId: true,
      },
    });
  } else {
    row = await db.walletTransaction.create({
      data: {
        ...data,
        walletId: wallet.id,
        type: input.type,
        currency: wallet.currency,
        description: input.description ?? null,
        reference: input.reference ?? null,
        sourceType: input.sourceType,
        sourceId: input.sourceId ?? null,
        referralId: input.referralId ?? null,
        rideId: input.rideId ?? null,
        paymentReference: input.paymentReference ?? null,
        refundReference: input.refundReference ?? null,
        originalTransactionId: input.originalTransactionId ?? null,
        reservationId: input.reservationId ?? null,
        initiatedByUserId: input.initiatedByUserId ?? null,
        idempotencyKey: input.idempotencyKey,
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
      select: {
        ...TRANSACTION_SELECT,
        currency: true,
        sourceType: true,
        sourceId: true,
        rideId: true,
        paymentReference: true,
        refundReference: true,
        originalTransactionId: true,
      },
    });
  }

  await db.wallet.update({
    where: { id: wallet.id },
    data: {
      balance: balanceAfter,
      reservedBalance: reservedAfter,
      ...(input.existingTransactionId
        ? { pendingBalance: nonNegative(wallet.pendingBalance.minus(input.amount)) }
        : {}),
    },
  });

  if (status === 'COMPLETED') {
    await enqueueOutboxEvent(db, {
      eventName: WALLET_EVENT_NAMES.TRANSACTION_COMPLETED,
      aggregateType: 'WALLET_TRANSACTION',
      aggregateId: row.id,
      actorId: input.actorId ?? undefined,
      correlationId: input.correlationId ?? undefined,
      payload: eventPayload(wallet, row),
    });
  }

  // Keep the caller's view of the locked row current for multi-step operations.
  wallet.balance = balanceAfter;
  wallet.reservedBalance = reservedAfter;
  if (input.existingTransactionId) {
    wallet.pendingBalance = nonNegative(wallet.pendingBalance.minus(input.amount));
  }

  return resultOf(true, row);
};

/** Locks, applies and returns: the common single-movement shape. */
const withWallet = async <T>(
  walletId: string,
  work: (tx: TransactionClient, wallet: LockedWallet) => Promise<T>,
): Promise<T> =>
  prisma.$transaction(async (tx) => {
    const wallet = await lockWalletById(tx, walletId);
    if (!wallet) throw WalletErrors.notFound();
    return work(tx, wallet);
  });

// ------------------------------------------------------------------ legacy entry point

/**
 * Signed single entry used by referral rewards and manual corrections. Credits are trusted system
 * credits, a negative `ADJUSTMENT` is an authorised correction. Kept for its callers; new money
 * flows use `applyMovement`.
 */
const postEntry = async (db: LedgerDb, input: PostEntryInput): Promise<PostEntryResult> => {
  let signed: Prisma.Decimal;
  try {
    signed = new Prisma.Decimal(input.amount);
  } catch {
    throw new InternalError('Wallet entry amount is not a number');
  }
  if (!signed.isFinite() || signed.isZero()) {
    throw new InternalError('Wallet entry amount must be a non-zero number');
  }
  if (signed.decimalPlaces() > WALLET_AMOUNT_SCALE) {
    throw new InternalError(`Wallet entry amount has more than ${WALLET_AMOUNT_SCALE} decimals`);
  }
  if (signed.abs().greaterThan(WALLET_MAX_AMOUNT)) {
    throw new InternalError('Wallet entry amount is out of range');
  }
  if (!input.idempotencyKey) throw new InternalError('Wallet entry needs an idempotency key');
  const referralId = input.referralId ?? null;
  if (input.type === 'REFERRAL_REWARD' && referralId === null) {
    throw new InternalError('A referral reward entry needs the referralId it pays for');
  }
  if (input.type !== 'REFERRAL_REWARD' && input.type !== 'ADJUSTMENT') {
    throw new InternalError(`postEntry does not handle ${input.type} entries`);
  }

  const wallet = await lockWalletByUserId(db, input.userId);
  if (wallet.currency !== WALLET_CURRENCY) {
    throw new InternalError(`Wallet ${wallet.id} is in ${wallet.currency}, not ${WALLET_CURRENCY}`);
  }

  try {
    const result = await applyMovement(db, {
      wallet,
      kind: input.type === 'ADJUSTMENT' ? 'ADMIN' : signed.isPositive() ? 'SYSTEM_CREDIT' : 'CUSTOMER_DEBIT',
      type: input.type,
      amount: signed.abs(),
      balanceDelta: signed,
      idempotencyKey: input.idempotencyKey,
      sourceType: input.type === 'REFERRAL_REWARD' ? 'REFERRAL_REWARD' : 'FINANCIAL_ADJUSTMENT',
      sourceId: referralId,
      description: input.description ?? null,
      reference: input.reference ?? null,
      referralId,
      counterAccountCode:
        input.type === 'REFERRAL_REWARD'
          ? LEDGER_ACCOUNT_CODES.PROMOTIONAL_CREDIT
          : LEDGER_ACCOUNT_CODES.FINANCIAL_ADJUSTMENT,
    });
    return {
      applied: result.applied,
      transactionId: result.transaction.id,
      balanceAfter: result.transaction.balanceAfter,
    };
  } catch (err) {
    if (err instanceof Error && 'code' in err) {
      const code = (err as { code?: string }).code;
      if (code === 'WALLET_INSUFFICIENT_BALANCE') throw new BadRequestError(INSUFFICIENT_WALLET_BALANCE_MESSAGE);
      if (code === 'WALLET_IDEMPOTENCY_CONFLICT') {
        throw new InternalError(`Wallet idempotency key ${input.idempotencyKey} was already used for a different entry`);
      }
    }
    throw err;
  }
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
  applyMovement,
  lockWalletById,
  lockWalletByUserId,
  lockCustomerWallet,
  withWallet,
  availableOf,
  parseGross,
  assertCurrency,
  assertStatusAllows,
  roundMoney,
};
