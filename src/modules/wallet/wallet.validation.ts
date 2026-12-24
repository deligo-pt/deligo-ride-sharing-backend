import { z } from 'zod';
import {
  LedgerTransactionStatus,
  WalletAdjustmentType,
  WalletReconciliationCheck,
  WalletReconciliationRecordStatus,
  WalletStatus,
  WalletTransactionStatus,
  WalletTransactionType,
  WalletType,
} from '@prisma/client';
import { amountField, currencyField, idempotencyKeyField } from '../payment/payment.validation';
import { stripeVersionField } from '../payment/payment.validation';

const page = z.coerce.number().int().min(1).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(20);
const dateField = z.coerce.date();
const idField = z.string().trim().min(1).max(64);

/** Legacy `GET /wallet/me/transactions`, open to every role that holds a referral reward. */
const transactions = z.object({
  page,
  limit,
  type: z.enum(['REFERRAL_REWARD', 'ADJUSTMENT']).optional(),
});
export type MyTransactionsQuery = z.infer<typeof transactions>;

const historyQuery = z
  .object({
    page,
    limit,
    type: z.nativeEnum(WalletTransactionType).optional(),
    status: z.nativeEnum(WalletTransactionStatus).optional(),
    from: dateField.optional(),
    to: dateField.optional(),
  })
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    message: '`from` must not be after `to`.',
    path: ['from'],
  });
export type CustomerTransactionsQuery = z.infer<typeof historyQuery>;
export type AdminTransactionsQuery = CustomerTransactionsQuery;

const topUpBody = z
  .object({
    amount: amountField,
    currency: currencyField.optional(),
    paymentMethodId: idField.optional(),
    stripeVersion: stripeVersionField.optional(),
  })
  .strict();
export type TopUpBody = z.infer<typeof topUpBody>;

const paymentBody = z
  .object({
    rideId: idField,
    walletAmount: amountField.optional(),
    paymentMethodId: idField.optional(),
    stripeVersion: stripeVersionField.optional(),
  })
  .strict();
export type WalletPaymentBody = z.infer<typeof paymentBody>;

const walletIdParam = z.object({ walletId: idField });

const adminWalletsQuery = z.object({
  page,
  limit,
  status: z.nativeEnum(WalletStatus).optional(),
  walletType: z.nativeEnum(WalletType).optional(),
  search: z.string().trim().min(1).max(64).optional(),
});
export type AdminWalletsQuery = z.infer<typeof adminWalletsQuery>;

const adjustmentBody = z
  .object({
    adjustmentType: z.nativeEnum(WalletAdjustmentType),
    amount: amountField,
    currency: currencyField.optional(),
    reason: z.string().trim().min(3).max(500),
    evidenceReference: z.string().trim().min(1).max(200).optional(),
    originalTransactionId: idField.optional(),
    idempotencyKey: idempotencyKeyField.optional(),
  })
  .strict();
export type AdjustmentBody = z.infer<typeof adjustmentBody>;

const statusBody = z
  .object({
    status: z.nativeEnum(WalletStatus),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
export type StatusBody = z.infer<typeof statusBody>;

const ledgerQuery = z
  .object({
    page,
    limit,
    sourceType: z.string().trim().min(1).max(64).optional(),
    sourceId: z.string().trim().min(1).max(128).optional(),
    accountCode: z.string().trim().min(1).max(64).optional(),
    status: z.nativeEnum(LedgerTransactionStatus).optional(),
    from: dateField.optional(),
    to: dateField.optional(),
  })
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    message: '`from` must not be after `to`.',
    path: ['from'],
  });
export type AdminLedgerQuery = z.infer<typeof ledgerQuery>;

const reconciliationQuery = z.object({
  page,
  limit,
  status: z.nativeEnum(WalletReconciliationRecordStatus).optional(),
  check: z.nativeEnum(WalletReconciliationCheck).optional(),
  walletId: idField.optional(),
});
export type AdminReconciliationQuery = z.infer<typeof reconciliationQuery>;

export const WalletValidation = {
  transactions: { query: transactions },
  history: { query: historyQuery },
  topUp: { body: topUpBody },
  payment: { body: paymentBody },
  walletIdParam: { params: walletIdParam },
  adminWallets: { query: adminWalletsQuery },
  adminTransactions: { params: walletIdParam, query: historyQuery },
  adjustment: { params: walletIdParam, body: adjustmentBody },
  status: { params: walletIdParam, body: statusBody },
  ledger: { query: ledgerQuery },
  reconciliation: { query: reconciliationQuery },
};
