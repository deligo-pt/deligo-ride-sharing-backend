import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { roundMoney, toDecimal } from '../../utils/money';
import {
  LEDGER_ACCOUNT_CODES,
  LEDGER_TRANSACTION_REFERENCE_PREFIX,
  WALLET_AMOUNT_SCALE,
  WALLET_CURRENCY,
  WALLET_EVENT_NAMES,
} from './wallet.constant';
import { WalletErrors } from './wallet.errors';

/**
 * The single platform ledger (ADR-013). A journal is balanced, immutable once posted, and corrected
 * only by a mirroring journal. Parts 19 and 20 post to it by account code and keep their own
 * operational tables.
 */

export interface JournalLine {
  accountCode: string;
  debit?: Prisma.Decimal | string;
  credit?: Prisma.Decimal | string;
  /** Only the Customer Wallet Liability leg carries the wallet it belongs to. */
  walletId?: string | null;
}

export interface PostJournalInput {
  sourceType: string;
  sourceId?: string | null;
  description?: string | null;
  currency?: string;
  /** Stable per business fact: posting the same key twice never creates a second journal. */
  idempotencyKey: string;
  lines: readonly JournalLine[];
  reversalOfId?: string | null;
  actorId?: string | null;
  correlationId?: string | null;
}

export interface PostedJournal {
  ledgerTransactionId: string;
  transactionReference: string;
  /** False when the key had already been posted: nothing was written. */
  applied: boolean;
}

const newReference = (): string =>
  `${LEDGER_TRANSACTION_REFERENCE_PREFIX}-${randomBytes(7).toString('hex').toUpperCase()}`;

const normalise = (value: Prisma.Decimal | string | undefined): Prisma.Decimal => {
  if (value === undefined) return new Prisma.Decimal(0);
  const parsed = toDecimal(value, new Prisma.Decimal(NaN));
  if (!parsed.isFinite() || parsed.isNegative()) {
    throw WalletErrors.amountInvalid('A ledger amount must be a non-negative number.');
  }
  if (parsed.decimalPlaces() > WALLET_AMOUNT_SCALE) {
    throw WalletErrors.amountInvalid(`A ledger amount has at most ${WALLET_AMOUNT_SCALE} decimals.`);
  }
  return roundMoney(parsed);
};

interface NormalisedLine {
  accountCode: string;
  debit: Prisma.Decimal;
  credit: Prisma.Decimal;
  walletId: string | null;
}

const validateLines = (lines: readonly JournalLine[]): NormalisedLine[] => {
  if (lines.length < 2) throw WalletErrors.ledgerUnbalanced();
  const normalised = lines.map((line) => {
    const debit = normalise(line.debit);
    const credit = normalise(line.credit);
    if (debit.greaterThan(0) === credit.greaterThan(0)) {
      throw WalletErrors.amountInvalid('A ledger line has exactly one of debit or credit.');
    }
    return { accountCode: line.accountCode, debit, credit, walletId: line.walletId ?? null };
  });
  const debits = normalised.reduce((sum, line) => sum.plus(line.debit), new Prisma.Decimal(0));
  const credits = normalised.reduce((sum, line) => sum.plus(line.credit), new Prisma.Decimal(0));
  if (!debits.equals(credits)) throw WalletErrors.ledgerUnbalanced();
  return normalised;
};

const linesFingerprint = (lines: ReadonlyArray<{ accountCode: string; debit: Prisma.Decimal; credit: Prisma.Decimal }>): string =>
  lines
    .map((line) => `${line.accountCode}:${line.debit.toFixed(2)}:${line.credit.toFixed(2)}`)
    .sort()
    .join('|');

const loadAccounts = async (
  tx: TransactionClient,
  codes: readonly string[],
  currency: string,
): Promise<Map<string, { id: string }>> => {
  const unique = [...new Set(codes)];
  const accounts = await tx.ledgerAccount.findMany({ where: { accountCode: { in: unique } } });
  const byCode = new Map(accounts.map((account) => [account.accountCode, account]));
  for (const code of unique) {
    const account = byCode.get(code);
    if (!account) throw WalletErrors.ledgerAccountMissing(code);
    if (account.status !== 'ACTIVE') throw WalletErrors.ledgerAccountInactive(code);
    if (account.currency !== currency) throw WalletErrors.ledgerCurrencyMismatch();
  }
  return byCode;
};

/**
 * Posts one balanced journal. Call it inside the same transaction as the wallet change it
 * records, so the two commit or roll back together.
 */
const postJournal = async (tx: TransactionClient, input: PostJournalInput): Promise<PostedJournal> => {
  if (!input.idempotencyKey) throw WalletErrors.idempotencyKeyRequired();
  const currency = (input.currency ?? WALLET_CURRENCY).toUpperCase();
  const lines = validateLines(input.lines);

  const existing = await tx.ledgerTransaction.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
    include: { entries: { include: { account: { select: { accountCode: true } } } } },
  });
  if (existing) {
    const sameFacts =
      existing.sourceType === input.sourceType &&
      (existing.sourceId ?? null) === (input.sourceId ?? null) &&
      existing.currency === currency &&
      linesFingerprint(
        existing.entries.map((entry) => ({
          accountCode: entry.account.accountCode,
          debit: entry.debitAmount,
          credit: entry.creditAmount,
        })),
      ) === linesFingerprint(lines);
    if (!sameFacts) throw WalletErrors.ledgerIdempotencyConflict();
    return {
      ledgerTransactionId: existing.id,
      transactionReference: existing.transactionReference,
      applied: false,
    };
  }

  const accounts = await loadAccounts(tx, lines.map((line) => line.accountCode), currency);
  const now = new Date();
  const journal = await tx.ledgerTransaction.create({
    data: {
      transactionReference: newReference(),
      sourceType: input.sourceType,
      sourceId: input.sourceId ?? null,
      description: input.description ?? null,
      currency,
      status: 'COMPLETED',
      idempotencyKey: input.idempotencyKey,
      reversalOfId: input.reversalOfId ?? null,
      completedAt: now,
    },
  });
  await tx.ledgerEntry.createMany({
    data: lines.map((line) => ({
      ledgerTransactionId: journal.id,
      accountId: accounts.get(line.accountCode)!.id,
      walletId: line.walletId,
      debitAmount: line.debit,
      creditAmount: line.credit,
      currency,
    })),
  });

  await enqueueOutboxEvent(tx, {
    eventName: WALLET_EVENT_NAMES.LEDGER_ENTRY_POSTED,
    aggregateType: 'LEDGER_TRANSACTION',
    aggregateId: journal.id,
    actorId: input.actorId ?? undefined,
    correlationId: input.correlationId ?? undefined,
    payload: {
      ledgerTransactionId: journal.id,
      transactionReference: journal.transactionReference,
      sourceType: input.sourceType,
      sourceId: input.sourceId ?? null,
      currency,
      totalAmount: lines
        .reduce((sum, line) => sum.plus(line.debit), new Prisma.Decimal(0))
        .toFixed(WALLET_AMOUNT_SCALE),
      accountCodes: [...new Set(lines.map((line) => line.accountCode))],
      reversalOfId: input.reversalOfId ?? null,
    },
  });

  return {
    ledgerTransactionId: journal.id,
    transactionReference: journal.transactionReference,
    applied: true,
  };
};

/**
 * Corrects a journal with a mirror image of it and marks the original reversed. The original
 * entries are never touched.
 */
const reverseJournal = async (
  tx: TransactionClient,
  ledgerTransactionId: string,
  options: { idempotencyKey: string; description?: string; actorId?: string | null; correlationId?: string | null },
): Promise<PostedJournal> => {
  const original = await tx.ledgerTransaction.findUnique({
    where: { id: ledgerTransactionId },
    include: { entries: { include: { account: { select: { accountCode: true } } } } },
  });
  if (!original) throw WalletErrors.ledgerTransactionNotFound();
  if (original.reversalOfId) {
    throw WalletErrors.transactionNotReversible('A reversal journal cannot itself be reversed.');
  }
  const posted = await postJournal(tx, {
    sourceType: 'LEDGER_REVERSAL',
    sourceId: original.id,
    description: options.description ?? `Reversal of ${original.transactionReference}`,
    currency: original.currency,
    idempotencyKey: options.idempotencyKey,
    reversalOfId: original.id,
    actorId: options.actorId,
    correlationId: options.correlationId,
    lines: original.entries.map((entry) => ({
      accountCode: entry.account.accountCode,
      debit: entry.creditAmount.greaterThan(0) ? entry.creditAmount : undefined,
      credit: entry.debitAmount.greaterThan(0) ? entry.debitAmount : undefined,
      walletId: entry.walletId,
    })),
  });
  if (posted.applied && original.status === 'COMPLETED') {
    await tx.ledgerTransaction.update({ where: { id: original.id }, data: { status: 'REVERSED' } });
  }
  return posted;
};

/** A wallet's balance according to the ledger: credits minus debits on its liability leg. */
const getWalletLedgerBalance = async (
  db: Pick<TransactionClient, 'ledgerEntry'>,
  walletId: string,
): Promise<Prisma.Decimal> => {
  const sums = await db.ledgerEntry.aggregate({
    where: { walletId, account: { accountCode: LEDGER_ACCOUNT_CODES.CUSTOMER_WALLET_LIABILITY } },
    _sum: { debitAmount: true, creditAmount: true },
  });
  return (sums._sum.creditAmount ?? new Prisma.Decimal(0)).minus(sums._sum.debitAmount ?? new Prisma.Decimal(0));
};

export const LedgerService = { postJournal, reverseJournal, getWalletLedgerBalance };
