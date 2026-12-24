import type { Request } from 'express';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import type { PaymentActor } from '../payment/payment.interface';
import { idempotencyKeyField } from '../payment/payment.validation';
import { PaymentSheetService } from '../payment/payment-sheet.service';
import { WALLET_IDEMPOTENCY_KEY_MAX_LENGTH } from './wallet.constant';
import { WalletErrors } from './wallet.errors';
import { WalletAdjustmentService, type AdjustmentActor } from './wallet.adjustment.service';
import { WalletAdminService, type StatusActor } from './wallet.admin.service';
import { WalletPaymentService } from './wallet.payment.service';
import { WalletQueryService } from './wallet.query.service';
import { WalletTopUpService } from './wallet.topup.service';
import type {
  AdjustmentBody,
  AdminLedgerQuery,
  AdminReconciliationQuery,
  AdminTransactionsQuery,
  AdminWalletsQuery,
  CustomerTransactionsQuery,
  MyTransactionsQuery,
  StatusBody,
  TopUpBody,
  WalletPaymentBody,
} from './wallet.validation';

const idempotencyHeader = idempotencyKeyField.max(WALLET_IDEMPOTENCY_KEY_MAX_LENGTH);

/** The `Idempotency-Key` header, or undefined when absent. A present key must be a bounded string. */
const headerIdempotencyKey = (req: Request): string | undefined => {
  const value = req.headers['idempotency-key'];
  const raw = (Array.isArray(value) ? value[0] : value)?.trim();
  if (!raw) return undefined;
  const parsed = idempotencyHeader.safeParse(raw);
  if (!parsed.success) throw WalletErrors.idempotencyKeyInvalid();
  return parsed.data;
};

const paymentActor = (req: Request): PaymentActor => ({
  userId: req.user?.id ?? null,
  role: req.user?.role ?? null,
  sessionId: req.user?.sessionId ?? req.auth?.sessionId ?? null,
  requestId: req.requestId ?? req.auth?.requestId ?? null,
  correlationId: req.correlationId ?? req.auth?.correlationId ?? null,
  ipAddress: req.ip ?? null,
  stepUp: req.auth?.stepUp ?? null,
});

const adminActor = (req: Request): AdjustmentActor & StatusActor => ({
  userId: req.user!.id,
  role: req.user!.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
  sessionId: req.auth?.sessionId ?? req.user?.sessionId ?? null,
  requestId: req.requestId ?? req.auth?.requestId ?? null,
  stepUp: req.auth?.stepUp ? { scope: req.auth.stepUp.scope, verifiedAt: req.auth.stepUp.verifiedAt } : null,
});

// ------------------------------------------------------------------ legacy (every role)

const getMyWallet = catchAsync(async (req, res) => {
  const wallet = await WalletQueryService.getMyWallet(req.user!.id);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Wallet retrieved successfully',
    data: wallet,
  });
});

const listMyTransactions = catchAsync(async (req, res) => {
  const { transactions, meta } = await WalletQueryService.listMyTransactions(
    req.user!.id,
    req.query as unknown as MyTransactionsQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Wallet transactions retrieved successfully',
    meta,
    data: { transactions },
  });
});

// ------------------------------------------------------------------ Customer (Part 18 §19.1)

const getWallet = catchAsync(async (req, res) => {
  const wallet = await WalletQueryService.getCustomerWallet(req.user!.id);
  sendResponse(res, { statusCode: 200, success: true, message: 'Wallet retrieved successfully', data: { wallet } });
});

const getBalance = catchAsync(async (req, res) => {
  const balance = await WalletQueryService.getCustomerBalance(req.user!.id);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Wallet balance retrieved successfully',
    data: { balance },
  });
});

const listTransactions = catchAsync(async (req, res) => {
  const { transactions, meta } = await WalletQueryService.listCustomerTransactions(
    req.user!.id,
    req.query as unknown as CustomerTransactionsQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Wallet transactions retrieved successfully',
    meta,
    data: { transactions },
  });
});

const topUp = catchAsync(async (req, res) => {
  const result = await WalletTopUpService.initiate(
    req.user!.id,
    req.body as TopUpBody,
    headerIdempotencyKey(req) ?? '',
    paymentActor(req),
  );
  if (result.replayed) res.setHeader('Idempotent-Replay', 'true');
  sendResponse(res, {
    statusCode: result.replayed ? 200 : 201,
    success: true,
    message: result.replayed ? 'Wallet top-up already initiated' : 'Wallet top-up initiated',
    data: {
      transaction: result.transaction,
      payment: result.payment,
      paymentSheet: await PaymentSheetService.forPayment(
        result.payment.id,
        (req.body as TopUpBody).stripeVersion,
      ),
    },
  });
});

const pay = catchAsync(async (req, res) => {
  const result = await WalletPaymentService.pay(
    req.user!.id,
    req.body as WalletPaymentBody,
    headerIdempotencyKey(req) ?? '',
    paymentActor(req),
  );
  if (result.replayed) res.setHeader('Idempotent-Replay', 'true');
  sendResponse(res, {
    statusCode: result.replayed ? 200 : 201,
    success: true,
    message: result.replayed ? 'Wallet payment already processed' : 'Wallet payment processed',
    data: {
      payment: result,
      // Only a split payment has a card part for the app to confirm.
      paymentSheet: result.payment
        ? await PaymentSheetService.forPayment(
            result.payment.id,
            (req.body as WalletPaymentBody).stripeVersion,
          )
        : null,
    },
  });
});

// ------------------------------------------------------------------ Admin (Part 18 §19.5)

const adminListWallets = catchAsync(async (req, res) => {
  const { wallets, meta } = await WalletAdminService.listWallets(req.query as unknown as AdminWalletsQuery);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Wallets retrieved successfully',
    meta,
    data: { wallets },
  });
});

const adminGetWallet = catchAsync(async (req, res) => {
  const wallet = await WalletAdminService.getWallet(String(req.params.walletId));
  sendResponse(res, { statusCode: 200, success: true, message: 'Wallet retrieved successfully', data: { wallet } });
});

const adminListTransactions = catchAsync(async (req, res) => {
  const { transactions, meta } = await WalletAdminService.listWalletTransactions(
    String(req.params.walletId),
    req.query as unknown as AdminTransactionsQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Wallet transactions retrieved successfully',
    meta,
    data: { transactions },
  });
});

/** Only asks. A second administrator approves at /admin/approvals; the wallet changes then. */
const adminRequestAdjustment = catchAsync(async (req, res) => {
  const body = req.body as AdjustmentBody;
  const result = await WalletAdjustmentService.request(
    adminActor(req),
    String(req.params.walletId),
    body,
    headerIdempotencyKey(req) ?? body.idempotencyKey,
  );
  if (result.replayed) res.setHeader('Idempotent-Replay', 'true');
  sendResponse(res, {
    statusCode: 202,
    success: true,
    message: 'The adjustment is awaiting a second approval',
    data: {
      adjustmentId: result.adjustmentId,
      adjustmentReference: result.adjustmentReference,
      approvalId: result.approvalId,
      status: result.status,
      expiresAt: result.expiresAt,
      payloadHash: result.payloadHash,
    },
  });
});

const adminChangeStatus = catchAsync(async (req, res) => {
  const body = req.body as StatusBody;
  const wallet = await WalletAdminService.changeStatus(
    adminActor(req),
    String(req.params.walletId),
    body.status,
    body.reason,
  );
  sendResponse(res, { statusCode: 200, success: true, message: 'Wallet status updated', data: { wallet } });
});

const adminListLedger = catchAsync(async (req, res) => {
  const { transactions, meta } = await WalletAdminService.listLedgerTransactions(
    req.query as unknown as AdminLedgerQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ledger transactions retrieved successfully',
    meta,
    data: { transactions },
  });
});

const adminReconciliation = catchAsync(async (req, res) => {
  const { latestRun, records, meta } = await WalletAdminService.getReconciliation(
    req.query as unknown as AdminReconciliationQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Reconciliation results retrieved successfully',
    meta,
    data: { latestRun, records },
  });
});

export const WalletController = {
  getMyWallet,
  listMyTransactions,
  getWallet,
  getBalance,
  listTransactions,
  topUp,
  pay,
};

export const AdminWalletController = {
  listWallets: adminListWallets,
  getWallet: adminGetWallet,
  listTransactions: adminListTransactions,
  requestAdjustment: adminRequestAdjustment,
  changeStatus: adminChangeStatus,
  listLedger: adminListLedger,
  reconciliation: adminReconciliation,
};
