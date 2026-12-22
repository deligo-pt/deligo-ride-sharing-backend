import type { Prisma, Wallet, WalletTransaction } from '@prisma/client';
import { WALLET_AMOUNT_SCALE } from './wallet.constant';
import type { WalletTransactionView, WalletView } from './wallet.interface';

/** Amounts leave the API as strings with exactly 2 decimals, so no client ever rounds a float. */
export const money = (value: Prisma.Decimal): string => value.toFixed(WALLET_AMOUNT_SCALE);

export const presentWallet = (
  wallet: Pick<
    Wallet,
    | 'id'
    | 'walletReference'
    | 'walletType'
    | 'status'
    | 'currency'
    | 'balance'
    | 'reservedBalance'
    | 'pendingBalance'
    | 'updatedAt'
  >,
): WalletView => ({
  walletId: wallet.id,
  walletReference: wallet.walletReference,
  walletType: wallet.walletType,
  status: wallet.status,
  currency: wallet.currency,
  balance: money(wallet.balance),
  availableBalance: money(wallet.balance.minus(wallet.reservedBalance)),
  pendingBalance: money(wallet.pendingBalance),
  reservedBalance: money(wallet.reservedBalance),
  updatedAt: wallet.updatedAt,
});

type TransactionRow = Pick<
  WalletTransaction,
  | 'id'
  | 'transactionReference'
  | 'type'
  | 'direction'
  | 'grossAmount'
  | 'currency'
  | 'status'
  | 'sourceType'
  | 'sourceId'
  | 'rideId'
  | 'paymentReference'
  | 'refundReference'
  | 'originalTransactionId'
  | 'balanceAfter'
  | 'description'
  | 'createdAt'
  | 'completedAt'
>;

/** What a Customer or authorised admin sees. Internal ledger accounts and failure internals are left out. */
export const presentTransaction = (
  row: TransactionRow,
  walletReference: string,
  reversedByTransactionId: string | null = null,
): WalletTransactionView => ({
  id: row.id,
  transactionReference: row.transactionReference,
  walletReference,
  type: row.type,
  direction: row.direction,
  amount: money(row.grossAmount),
  currency: row.currency,
  status: row.status,
  sourceType: row.sourceType,
  sourceReference: row.sourceId,
  rideId: row.rideId,
  paymentReference: row.paymentReference,
  refundReference: row.refundReference,
  originalTransactionId: row.originalTransactionId,
  reversedByTransactionId,
  balanceAfter: row.balanceAfter === null ? null : money(row.balanceAfter),
  description: row.description,
  createdAt: row.createdAt,
  completedAt: row.completedAt,
});
