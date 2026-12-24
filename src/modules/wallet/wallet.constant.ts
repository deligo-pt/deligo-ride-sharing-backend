import { Prisma } from '@prisma/client';

/** Every wallet is in euro: the business is in Portugal. A wallet in another currency is refused. */
export const WALLET_CURRENCY = 'EUR';

/** `Decimal(12, 2)`: two decimal places and ten integer digits. */
export const WALLET_AMOUNT_SCALE = 2;
export const WALLET_MAX_AMOUNT = new Prisma.Decimal('9999999999.99');

export const INSUFFICIENT_WALLET_BALANCE_MESSAGE = 'Insufficient wallet balance';

/** Provisional chart of accounts (Part 18 §9.2, pending accountant approval — §26 Q22). */
export const LEDGER_ACCOUNT_CODES = {
  CUSTOMER_WALLET_LIABILITY: 'CUSTOMER_WALLET_LIABILITY',
  PAYMENT_GATEWAY_CLEARING: 'PAYMENT_GATEWAY_CLEARING',
  RIDE_PAYMENT_CLEARING: 'RIDE_PAYMENT_CLEARING',
  REFUND_CLEARING: 'REFUND_CLEARING',
  PROMOTIONAL_CREDIT: 'PROMOTIONAL_CREDIT',
  FINANCIAL_ADJUSTMENT: 'FINANCIAL_ADJUSTMENT',
  DRIVER_PAYABLE: 'DRIVER_PAYABLE',
  DRIVER_PAYOUT_CLEARING: 'DRIVER_PAYOUT_CLEARING',
  OPERATOR_PAYABLE: 'OPERATOR_PAYABLE',
  OPERATOR_SETTLEMENT_CLEARING: 'OPERATOR_SETTLEMENT_CLEARING',
  PLATFORM_REVENUE: 'PLATFORM_REVENUE',
} as const;

export const WALLET_EVENT_NAMES = {
  TRANSACTION_COMPLETED: 'wallet.transaction.completed',
  TRANSACTION_FAILED: 'wallet.transaction.failed',
  TRANSACTION_REVERSED: 'wallet.transaction.reversed',
  STATUS_CHANGED: 'wallet.status.changed',
  ADJUSTMENT_REQUESTED: 'wallet.adjustment.requested',
  ADJUSTMENT_APPROVED: 'wallet.adjustment.approved',
  LEDGER_ENTRY_POSTED: 'ledger.entry.posted',
} as const;

/** Events Part 18 consumes. `refund.requested` comes from Part 21, `payment.*` from Part 17. */
export const WALLET_CONSUMED_EVENTS = {
  REFUND_REQUESTED: 'refund.requested',
  PAYMENT_CAPTURED: 'payment.captured',
  PAYMENT_SUCCEEDED: 'payment.succeeded',
  PAYMENT_FAILED: 'payment.failed',
  PAYMENT_CANCELLED: 'payment.cancelled',
  PAYMENT_EXPIRED: 'payment.expired',
} as const;

/** What a wallet movement is, for the wallet status policy (§6.3). */
export type WalletOperationKind =
  /** A Customer spends or holds money: payment, reservation. */
  | 'CUSTOMER_DEBIT'
  /** Trusted money coming in: confirmed top-up, approved refund, referral reward. */
  | 'SYSTEM_CREDIT'
  /** An authorised financial correction: adjustment, reversal. */
  | 'ADMIN'
  /** Giving held funds back: reservation release or expiry. */
  | 'RELEASE';

export const WALLET_STATUS_ALLOWS: Record<string, readonly WalletOperationKind[]> = {
  ACTIVE: ['CUSTOMER_DEBIT', 'SYSTEM_CREDIT', 'ADMIN', 'RELEASE'],
  FROZEN: ['SYSTEM_CREDIT', 'ADMIN', 'RELEASE'],
  SUSPENDED: ['ADMIN', 'RELEASE'],
  CLOSED: ['RELEASE'],
};

export const WALLET_REFERENCE_PREFIX = 'WLT';
export const WALLET_TRANSACTION_REFERENCE_PREFIX = 'WTX';
export const WALLET_RESERVATION_REFERENCE_PREFIX = 'WRS';
export const WALLET_ADJUSTMENT_REFERENCE_PREFIX = 'WAD';
export const LEDGER_TRANSACTION_REFERENCE_PREFIX = 'LTX';
export const WALLET_RECONCILIATION_REFERENCE_PREFIX = 'WRC';

export const WALLET_IDEMPOTENCY_KEY_MAX_LENGTH = 128;
export const WALLET_ADVISORY_LOCK_RECONCILIATION = 'wallet:reconciliation';
export const WALLET_ADVISORY_LOCK_MAINTENANCE = 'wallet:maintenance';
