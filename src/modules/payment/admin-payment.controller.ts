import type { Request } from 'express';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';
import { PaymentService } from './payment.service';
import { PaymentRefundService } from './refund.service';
import type {
  AdminListPaymentsQueryDto,
  ReconciliationListQueryDto,
  RefundDto,
} from './payment.validation';

const headerIdempotencyKey = (req: Request): string | undefined => {
  const value = req.headers['idempotency-key'];
  return Array.isArray(value) ? value[0] : value;
};

const listPayments = catchAsync(async (req, res) => {
  const query = req.query as unknown as AdminListPaymentsQueryDto;
  const result = await PaymentService.listAdminPayments(query);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Payments retrieved successfully',
    data: { payments: result.payments },
    meta: result.meta,
  });
});

const getPaymentDetail = catchAsync(async (req, res) => {
  const payment = await PaymentService.getAdminPaymentDetail(String(req.params.paymentId));
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Payment retrieved successfully',
    data: { payment },
  });
});

const getPaymentHistory = catchAsync(async (req, res) => {
  const query = req.query as unknown as { limit?: number };
  const history = await PaymentService.getAdminPaymentHistory(
    String(req.params.paymentId),
    query.limit ?? 200,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Payment history retrieved successfully',
    data: { history },
  });
});

const initiateRefund = catchAsync(async (req, res) => {
  const result = await PaymentRefundService.initiateAdminRefund(
    {
      userId: req.user!.id,
      role: req.user!.role,
      sessionId: req.auth?.sessionId ?? req.user!.sessionId ?? null,
      requestId: req.requestId ?? req.auth?.requestId ?? null,
      correlationId: req.correlationId ?? req.auth?.correlationId ?? null,
      stepUp: req.auth?.stepUp ?? null,
    },
    String(req.params.paymentId),
    req.body as RefundDto,
    headerIdempotencyKey(req),
  );
  if (result.replayed) res.setHeader('Idempotent-Replay', 'true');
  sendResponse(res, {
    statusCode: result.replayed ? 200 : 201,
    success: true,
    message: result.replayed ? 'Refund already processed' : 'Refund initiated',
    data: { refund: result.refund, replayed: result.replayed },
  });
});

const getReconciliation = catchAsync(async (req, res) => {
  const query = req.query as unknown as ReconciliationListQueryDto;
  const result = await PaymentService.listReconciliationRecords(query);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Reconciliation records retrieved successfully',
    data: { records: result.records },
    meta: result.meta,
  });
});

const getDiscrepancies = catchAsync(async (req, res) => {
  const query = req.query as unknown as ReconciliationListQueryDto;
  const result = await PaymentService.listUnresolvedDiscrepancies(query);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Discrepancies retrieved successfully',
    data: { discrepancies: result.records },
    meta: result.meta,
  });
});

export const AdminPaymentController = {
  listPayments,
  getPaymentDetail,
  getPaymentHistory,
  initiateRefund,
  getReconciliation,
  getDiscrepancies,
};
