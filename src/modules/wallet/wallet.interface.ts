import type {
  Prisma,
  WalletOwnerType,
  WalletSourceType,
  WalletStatus,
  WalletTransactionDirection,
  WalletTransactionStatus,
  WalletTransactionType,
  WalletType,
} from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import type { TMeta as PaginationMeta } from '../../utils/sendResponse';

/** Money only ever moves inside a transaction: the wallet row lock lasts that long. */
export type LedgerDb = TransactionClient;

export interface LockedWallet {
  id: string;
  userId: string;
  walletReference: string;
  ownerType: WalletOwnerType;
  ownerId: string;
  walletType: WalletType;
  balance: Prisma.Decimal;
  reservedBalance: Prisma.Decimal;
  pendingBalance: Prisma.Decimal;
  currency: string;
  status: WalletStatus;
}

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

/** One wallet movement, applied by `WalletService.applyMovement` under the wallet row lock. */
export interface MovementInput {
  wallet: LockedWallet;
  kind: import('./wallet.constant').WalletOperationKind;
  type: WalletTransactionType;
  /** Always positive: the size of the operation. */
  amount: Prisma.Decimal;
  /** Signed effect on the ledger balance. */
  balanceDelta: Prisma.Decimal;
  /** Signed effect on the reserved balance. */
  reservedDelta?: Prisma.Decimal;
  idempotencyKey: string;
  sourceType: WalletSourceType;
  sourceId?: string | null;
  description?: string | null;
  reference?: string | null;
  referralId?: string | null;
  rideId?: string | null;
  paymentReference?: string | null;
  refundReference?: string | null;
  originalTransactionId?: string | null;
  reservationId?: string | null;
  initiatedByUserId?: string | null;
  metadata?: Prisma.InputJsonObject;
  /** The other side of the journal. Required whenever the ledger balance moves. */
  counterAccountCode?: string;
  /** Complete a PENDING/PROCESSING row (a top-up) instead of creating one. */
  existingTransactionId?: string;
  /** Replaces the default `wallet-tx:<idempotencyKey>` ledger key. */
  ledgerIdempotencyKey?: string;
  /** Set when the journal mirrors an earlier one. */
  mirrorLedgerTransactionId?: string;
  actorId?: string | null;
  correlationId?: string | null;
  /** Status the new row ends in. */
  status?: WalletTransactionStatus;
}

export interface MovementResult {
  applied: boolean;
  transaction: {
    id: string;
    transactionReference: string | null;
    walletId: string;
    type: WalletTransactionType;
    status: WalletTransactionStatus;
    direction: WalletTransactionDirection;
    amount: Prisma.Decimal;
    grossAmount: Prisma.Decimal;
    balanceAfter: Prisma.Decimal | null;
    ledgerTransactionId: string | null;
  };
}

// ------------------------------------------------------------------ API response shapes

export interface WalletView {
  walletId: string;
  walletReference: string;
  walletType: WalletType;
  status: WalletStatus;
  currency: string;
  /** Ledger balance. */
  balance: string;
  /** `balance − reservedBalance`: what the owner can spend now. */
  availableBalance: string;
  pendingBalance: string;
  reservedBalance: string;
  updatedAt: Date | null;
}

export interface WalletBalanceView {
  walletReference: string | null;
  currency: string;
  availableBalance: string;
  status: WalletStatus | null;
}

/** The legacy `/wallet/me` shape, kept for every role. */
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

export interface WalletTransactionView {
  id: string;
  transactionReference: string | null;
  walletReference: string;
  type: WalletTransactionType;
  direction: WalletTransactionDirection;
  amount: string;
  currency: string;
  status: WalletTransactionStatus;
  sourceType: WalletSourceType | null;
  sourceReference: string | null;
  rideId: string | null;
  paymentReference: string | null;
  refundReference: string | null;
  originalTransactionId: string | null;
  reversedByTransactionId: string | null;
  balanceAfter: string | null;
  description: string | null;
  createdAt: Date;
  completedAt: Date | null;
}

export interface WalletTransactionList {
  transactions: WalletTransactionView[];
  meta: PaginationMeta;
}
