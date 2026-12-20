import type { Request } from 'express';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';
import { PaymentService } from './payment.service';
import { PaymentRefundApprovalService } from './refund.approval';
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

/** Only asks. A second administrator approves at /admin/approvals; the refund is made then. */
const initiateRefund = catchAsync(async (req, res) => {
  const auth = req.auth!;
  const result = await PaymentRefundApprovalService.request(
    {
      userId: req.user!.id,
      sessionId: auth.sessionId ?? req.user!.sessionId ?? null,
      requestId: req.requestId ?? auth.requestId ?? null,
      stepUp: auth.stepUp ? { scope: auth.stepUp.scope, verifiedAt: auth.stepUp.verifiedAt } : null,
    },
    String(req.params.paymentId),
    req.body as RefundDto,
    headerIdempotencyKey(req),
  );
  if (result.replayed) res.setHeader('Idempotent-Replay', 'true');
  sendResponse(res, {
    statusCode: 202,
    success: true,
    message: 'The refund is awaiting a second approval',
    data: {
      approvalId: result.approvalId,
      status: result.status,
      expiresAt: result.expiresAt,
      payloadHash: result.payloadHash,
    },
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
