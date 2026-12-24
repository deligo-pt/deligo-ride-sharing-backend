import type { Request } from 'express';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';
import { PaymentService } from './payment.service';
import { PaymentMethodService } from './payment-method.service';
import { PaymentSheetService } from './payment-sheet.service';
import type {
  CreatePaymentDto,
  CreatePaymentMethodDto,
  ListPaymentsQueryDto,
  RetryPaymentDto,
} from './payment.validation';
import type { PaymentActor } from './payment.interface';

const actorFromRequest = (req: Request): PaymentActor => ({
  userId: req.user?.id ?? null,
  role: req.user?.role ?? null,
  sessionId: req.user?.sessionId ?? req.auth?.sessionId ?? null,
  requestId: req.requestId ?? req.auth?.requestId ?? null,
  correlationId: req.correlationId ?? req.auth?.correlationId ?? null,
  ipAddress: req.ip ?? null,
  stepUp: req.auth?.stepUp ?? null,
});

const headerIdempotencyKey = (req: Request): string | undefined => {
  const value = req.headers['idempotency-key'];
  return Array.isArray(value) ? value[0] : value;
};

const createPayment = catchAsync(async (req, res) => {
  const result = await PaymentService.createPayment(
    req.user!.id,
    req.body as CreatePaymentDto,
    headerIdempotencyKey(req),
    actorFromRequest(req),
  );
  if (result.replayed) res.setHeader('Idempotent-Replay', 'true');
  const paymentSheet = await PaymentSheetService.forPayment(
    result.payment.id,
    (req.body as CreatePaymentDto).stripeVersion,
  );
  res.setHeader('Cache-Control', 'no-store');
  sendResponse(res, {
    statusCode: result.replayed ? 200 : 201,
    success: true,
    message: result.replayed ? 'Payment already exists' : 'Payment created successfully',
    data: { payment: result.payment, replayed: result.replayed, paymentSheet },
  });
});

const listMyPayments = catchAsync(async (req, res) => {
  const query = req.query as unknown as ListPaymentsQueryDto;
  const result = await PaymentService.listMyPayments(req.user!.id, query);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Payments retrieved successfully',
    data: { payments: result.payments },
    meta: result.meta,
  });
});

const getPayment = catchAsync(async (req, res) => {
  const operatorHeader = req.headers['x-operator-id'];
  const result = await PaymentService.getPaymentForViewer(
    req.user!.id,
    req.user!.role,
    String(req.params.paymentId),
    {
      operatorIdHeader: Array.isArray(operatorHeader) ? operatorHeader[0] : operatorHeader,
      detail: true,
    },
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Payment retrieved successfully',
    data: { payment: result.payment },
  });
});

const getPaymentStatus = catchAsync(async (req, res) => {
  const operatorHeader = req.headers['x-operator-id'];
  const result = await PaymentService.getPaymentStatusForViewer(
    req.user!.id,
    req.user!.role,
    String(req.params.paymentId),
    {
      operatorIdHeader: Array.isArray(operatorHeader) ? operatorHeader[0] : operatorHeader,
    },
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Payment status retrieved successfully',
    data: { payment: result.payment },
  });
});

const confirmPayment = catchAsync(async (req, res) => {
  const payment = await PaymentService.confirmPayment(
    req.user!.id,
    String(req.params.paymentId),
    actorFromRequest(req),
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Payment confirmed',
    data: { payment },
  });
});

const retryPayment = catchAsync(async (req, res) => {
  const result = await PaymentService.retryPayment(
    req.user!.id,
    String(req.params.paymentId),
    req.body as RetryPaymentDto,
    headerIdempotencyKey(req),
    actorFromRequest(req),
  );
  if (result.replayed) res.setHeader('Idempotent-Replay', 'true');
  const paymentSheet = await PaymentSheetService.forPayment(
    result.payment.id,
    (req.body as RetryPaymentDto).stripeVersion,
  );
  res.setHeader('Cache-Control', 'no-store');
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: result.replayed ? 'Retry already processed' : 'Payment retry initiated',
    data: { payment: result.payment, replayed: result.replayed, paymentSheet },
  });
});

const listPaymentMethods = catchAsync(async (req, res) => {
  const paymentMethods = await PaymentMethodService.listPaymentMethods(req.user!.id);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Payment methods retrieved successfully',
    data: { paymentMethods },
  });
});

const registerPaymentMethod = catchAsync(async (req, res) => {
  const result = await PaymentMethodService.registerPaymentMethod(
    req.user!.id,
    req.body as CreatePaymentMethodDto,
    actorFromRequest(req),
  );
  if (result.replayed) res.setHeader('Idempotent-Replay', 'true');
  sendResponse(res, {
    statusCode: result.replayed ? 200 : 201,
    success: true,
    message: result.replayed
      ? 'Payment method already registered'
      : 'Payment method registered successfully',
    data: { paymentMethod: result.method, replayed: result.replayed },
  });
});

const removePaymentMethod = catchAsync(async (req, res) => {
  const paymentMethod = await PaymentMethodService.removePaymentMethod(
    req.user!.id,
    String(req.params.methodId),
    actorFromRequest(req),
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Payment method removed successfully',
    data: { paymentMethod },
  });
});

const getClientConfig = catchAsync((_req, res) => {
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Payment configuration retrieved successfully',
    data: PaymentSheetService.clientConfig(),
  });
});

const createSetupIntent = catchAsync(async (req, res) => {
  const setup = await PaymentSheetService.forCardSetup(
    req.user!.id,
    (req.body as { stripeVersion?: string } | undefined)?.stripeVersion,
  );
  res.setHeader('Cache-Control', 'no-store');
  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Card setup started',
    data: setup,
  });
});

export const PaymentController = {
  getClientConfig,
  createSetupIntent,
  createPayment,
  listMyPayments,
  getPayment,
  getPaymentStatus,
  confirmPayment,
  retryPayment,
  listPaymentMethods,
  registerPaymentMethod,
  removePaymentMethod,
};
