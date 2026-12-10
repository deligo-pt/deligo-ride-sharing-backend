import type { Prisma, WalletTransactionType } from '@prisma/client';
import type { TMeta as PaginationMeta } from '../../utils/sendResponse';

/**
 * The only two methods the ledger needs. Both the application's client and the plain client the dev
 * seed uses provide them, inside or outside a transaction. Use a transaction: the ledger insert and
 * the balance change must commit or fail together, and the wallet row lock only lasts that long.
 */
export type LedgerDb = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

export interface PostEntryInput {
  userId: string;
  /** Signed: positive credits the wallet, negative debits it. A string or Decimal, never a float. */
  amount: Prisma.Decimal | string;
  type: WalletTransactionType;
  /**
   * Identifies the business event, so that retrying it cannot apply it twice, for example
   * `referral:<referralId>:referrer`. Reusing a key for a different entry is a bug and throws.
   */
  idempotencyKey: string;
  description?: string;
  reference?: string;
  /** The referral this entry pays for. Required for `REFERRAL_REWARD`, and only then meaningful. */
  referralId?: string;
}

export interface PostEntryResult {
  /** False when the key was already applied: nothing changed and the existing entry is returned. */
  applied: boolean;
  transactionId: string;
  /** The wallet's balance right after the entry (for a replay, right after the original entry). */
  balanceAfter: Prisma.Decimal | null;
}

export interface LedgerMismatch {
  walletId: string;
  userId: string;
  balance: Prisma.Decimal;
  ledgerSum: Prisma.Decimal;
}

// ------------------------------------------------------------------ API response shapes

export interface MyWalletView {
  /** A string with exactly 2 decimals. */
  balance: string;
  currency: string;
  /** Null when the user has no wallet yet (it reads as zero, and reading never creates one). */
  updatedAt: Date | null;
}

export interface MyTransactionView {
  id: string;
  type: WalletTransactionType;
  amount: string;
  currency: string;
  balanceAfter: string | null;
  description: string | null;
  /** Only for a `REFERRAL_REWARD`. */
  referralId: string | null;
  createdAt: Date;
}

export interface MyTransactionList {
  transactions: MyTransactionView[];
  meta: PaginationMeta;
}
