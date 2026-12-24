import {
  Prisma,
  type Payment,
  type PaymentMethod,
  type PaymentMethodKind,
  type PaymentOperationType,
  type PaymentStatus,
  type PaymentType,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { buildPaginationMeta } from '../../types/api.types';
import { roundMoney, toMoneyNumber } from '../../utils/money';
import { PAYMENT_EVENT_NAMES, PAYMENT_LEGACY_METHOD_BY_TYPE } from './payment.constant';
import { PaymentErrors } from './payment.errors';
import { publishPaymentEvents } from './payment.events';
import {
  amountToString,
  formatPaymentReference,
  isPaymentStatus,
  jsonValue,
  parseDateOrNull,
  parsePositiveAmount,
  resolveAuthoritativeRideFare,
  safeMessage,
  sanitizePaymentPayload,
  scopedCreateIdempotencyKey,
  attemptIdempotencyKey,
  captureIdempotencyKey,
  retryIdempotencyKey,
} from './payment.util';
import {
  applyPaymentTransition,
  canTransitionPayment,
  isEquivalentPaidStatus,
  isStalePaymentTransition,
  lockPaymentRow,
  recordPaymentHistory,
} from './payment.state';
import {
  paymentFullInclude,
  recordOpenDiscrepancy,
  reconcilePayment,
  type PaymentWithRelations,
} from './reconciliation.service';
import { getPaymentGateway } from './gateway/payment.gateway.registry';
import { ensureProviderCustomer } from './provider-customer.service';
import { closeClientIntent } from './client-intent';
import type {
  GatewayError,
  GatewayPaymentRequest,
  GatewayPaymentResult,
  GatewayResult,
} from './gateway/payment.gateway';
import { gatewayErr } from './gateway/payment.gateway';
import { PaymentRefundService } from './refund.service';
import { isFreeRide } from '../ride/ride.prepayment';
import { PaymentWebhookService } from './webhook.service';
import { PaymentMetrics, logPayment } from './payment.observability';
import type {
  PaymentActor,
  PaymentAttemptView,
  PaymentDetailView,
  PaymentRefundView,
  PaymentReconciliationView,
  PaymentSavedMethodView,
  PaymentSessionView,
  PaymentStatusHistoryView,
  PaymentTransactionView,
  PaymentView,
} from './payment.interface';
import type {
  AdminListPaymentsQueryDto,
  CreatePaymentDto,
  ListPaymentsQueryDto,
  ReconciliationListQueryDto,
  RetryPaymentDto,
} from './payment.validation';

const paymentAccessInclude = {
  ...paymentFullInclude,
  paymentMethod: { select: { id: true, type: true, status: true, provider: true } },
  ride: {
    select: {
      id: true,
      customerId: true,
      driverProfileId: true,
      operatorId: true,
    },
  },
} satisfies Prisma.PaymentInclude;

type PaymentAccessRow = Prisma.PaymentGetPayload<{ include: typeof paymentAccessInclude }>;

const backoffDelayMs = (retryCount: number): number =>
  Math.min(
    config.payment.retryBaseMs * 2 ** Math.max(0, retryCount - 1),
    config.payment.retryMaxMs,
  );

const iso = (value: Date | null | undefined): string | null => value?.toISOString() ?? null;

const sessionFromAttempts = (
  attempts: Array<{
    status: PaymentStatus;
    hostedPaymentUrl: string | null;
    expiresAt: Date | null;
    requiredAction: string | null;
    providerSessionId: string | null;
  }>,
  paymentStatus: PaymentStatus,
): PaymentSessionView | null => {
  const latest = [...attempts]
    .reverse()
    .find(
      (attempt) =>
        attempt.hostedPaymentUrl ||
        attempt.requiredAction ||
        attempt.providerSessionId ||
        attempt.status === 'REQUIRES_ACTION',
    );
  if (!latest) return null;
  const expired = latest.expiresAt ? latest.expiresAt.getTime() <= Date.now() : false;
  // Resumed either at the hosted page or with the client secret of the same intent.
  const canResume =
    paymentStatus === 'REQUIRES_ACTION' &&
    !expired &&
    latest.status === 'REQUIRES_ACTION';
  return {
    hostedPaymentUrl: latest.hostedPaymentUrl,
    expiresAt: iso(latest.expiresAt),
    requiredAction: latest.requiredAction,
    providerSessionId: latest.providerSessionId,
    canResume,
  };
};

export const presentPayment = (
  payment: Payment,
  attempts: Array<{
    status: PaymentStatus;
    hostedPaymentUrl: string | null;
    expiresAt: Date | null;
    requiredAction: string | null;
    providerSessionId: string | null;
  }> = [],
): PaymentView => ({
  id: payment.id,
  paymentReference: payment.paymentReference,
  customerId: payment.customerId,
  rideId: payment.rideId,
  purpose: payment.purpose,
  walletTransactionReference: payment.walletTransactionReference,
  fareReference: payment.fareReference,
  provider: payment.provider,
  amount: toMoneyNumber(payment.amount),
  amountFormatted: roundMoney(payment.amount).toFixed(2),
  currency: payment.currency,
  status: payment.status,
  paymentType: payment.paymentType,
  method: payment.method,
  paymentMethodId: payment.paymentMethodId,
  paidAt: iso(payment.paidAt),
  authorizedAt: iso(payment.authorizedAt),
  authorizationExpiresAt: iso(payment.authorizationExpiresAt),
  capturedAt: iso(payment.capturedAt),
  failureCode: payment.failureCode,
  failureMessage: payment.failureMessage,
  createdAt: payment.createdAt.toISOString(),
  updatedAt: payment.updatedAt.toISOString(),
  session: sessionFromAttempts(attempts, payment.status),
});

export const presentScopedPaymentSummary = (
  payment: Pick<
    Payment,
    | 'id'
    | 'paymentReference'
    | 'rideId'
    | 'status'
    | 'amount'
    | 'currency'
    | 'paidAt'
    | 'createdAt'
    | 'updatedAt'
  >,
): Record<string, unknown> => ({
  id: payment.id,
  paymentReference: payment.paymentReference,
  rideId: payment.rideId,
  status: payment.status,
  amount: toMoneyNumber(payment.amount),
  currency: payment.currency,
  paidAt: iso(payment.paidAt),
  createdAt: payment.createdAt.toISOString(),
  updatedAt: payment.updatedAt.toISOString(),
});

const presentAttempt = (attempt: PaymentWithRelations['attempts'][number]): PaymentAttemptView => ({
  id: attempt.id,
  attemptNumber: attempt.attemptNumber,
  provider: attempt.provider,
  providerTransactionId: attempt.providerTransactionId,
  providerSessionId: attempt.providerSessionId,
  paymentMethodId: attempt.paymentMethodId,
  operationType: attempt.operationType,
  amount: toMoneyNumber(attempt.amount),
  currency: attempt.currency,
  status: attempt.status,
  failureCode: attempt.failureCode,
  failureMessage: attempt.failureMessage,
  failureRetryable: attempt.failureRetryable,
  retryCount: attempt.retryCount,
  expiresAt: iso(attempt.expiresAt),
  requiredAction: attempt.requiredAction,
  initiatedAt: attempt.initiatedAt.toISOString(),
  completedAt: iso(attempt.completedAt),
});

const presentTransaction = (
  transaction: PaymentWithRelations['transactions'][number],
): PaymentTransactionView => ({
  id: transaction.id,
  paymentAttemptId: transaction.paymentAttemptId,
  provider: transaction.provider,
  operationType: transaction.operationType,
  providerReference: transaction.providerReference,
  amount: toMoneyNumber(transaction.amount),
  currency: transaction.currency,
  status: transaction.status,
  failureCode: transaction.failureCode,
  createdAt: transaction.createdAt.toISOString(),
  completedAt: iso(transaction.completedAt),
});

export const presentRefund = (
  refund: PaymentWithRelations['refunds'][number],
  replayed?: boolean,
): PaymentRefundView => ({
  id: refund.id,
  paymentId: refund.paymentId,
  provider: refund.provider,
  providerRefundId: refund.providerRefundId,
  refundId: refund.refundId,
  amount: toMoneyNumber(refund.amount),
  currency: refund.currency,
  status: refund.status,
  reasonCode: refund.reasonCode,
  initiatedBy: refund.initiatedBy,
  failureCode: refund.failureCode,
  failureMessage: refund.failureMessage,
  createdAt: refund.createdAt.toISOString(),
  updatedAt: refund.updatedAt.toISOString(),
  completedAt: iso(refund.completedAt),
  ...(replayed !== undefined ? { replayed } : {}),
});

export const presentDetail = (payment: PaymentWithRelations): PaymentDetailView => ({
  ...presentPayment(payment, payment.attempts),
  attempts: payment.attempts.map(presentAttempt),
  transactions: payment.transactions.map(presentTransaction),
  refunds: payment.refunds.map((refund) => presentRefund(refund)),
});

export const presentSavedMethod = (method: PaymentMethod): PaymentSavedMethodView => ({
  id: method.id,
  provider: method.provider,
  type: method.type,
  brand: method.brand,
  lastFourDigits: method.lastFourDigits,
  expiryMonth: method.expiryMonth,
  expiryYear: method.expiryYear,
  isDefault: method.isDefault,
  status: method.status,
  createdAt: method.createdAt.toISOString(),
  updatedAt: method.updatedAt.toISOString(),
});

export const presentReconciliation = (record: {
  id: string;
  paymentId: string;
  provider: string;
  providerReference: string | null;
  internalStatus: PaymentStatus;
  providerStatus: string | null;
  internalAmount: Prisma.Decimal;
  providerAmount: Prisma.Decimal | null;
  currency: string;
  discrepancyType: string | null;
  reconciliationStatus: PaymentReconciliationView['reconciliationStatus'];
  resolutionNote: string | null;
  resolvedBy: string | null;
  createdAt: Date;
  resolvedAt: Date | null;
}): PaymentReconciliationView => ({
  id: record.id,
  paymentId: record.paymentId,
  provider: record.provider,
  providerReference: record.providerReference,
  internalStatus: record.internalStatus,
  providerStatus: record.providerStatus,
  internalAmount: toMoneyNumber(record.internalAmount),
  providerAmount: record.providerAmount === null ? null : toMoneyNumber(record.providerAmount),
  currency: record.currency,
  discrepancyType: record.discrepancyType,
  reconciliationStatus: record.reconciliationStatus,
  resolutionNote: record.resolutionNote,
  resolvedBy: record.resolvedBy,
  createdAt: record.createdAt.toISOString(),
  resolvedAt: iso(record.resolvedAt),
});

export const presentHistory = (row: {
  id: string;
  paymentId: string;
  paymentAttemptId: string | null;
  previousStatus: PaymentStatus | null;
  newStatus: PaymentStatus;
  operationType: PaymentOperationType;
  actorId: string | null;
  providerReference: string | null;
  amount: Prisma.Decimal | null;
  currency: string | null;
  reasonCode: string | null;
  createdAt: Date;
}): PaymentStatusHistoryView => ({
  id: row.id,
  paymentId: row.paymentId,
  paymentAttemptId: row.paymentAttemptId,
  previousStatus: row.previousStatus,
  newStatus: row.newStatus,
  operationType: row.operationType,
  actorId: row.actorId,
  providerReference: row.providerReference,
  amount: row.amount === null ? null : toMoneyNumber(row.amount),
  currency: row.currency,
  reasonCode: row.reasonCode,
  createdAt: row.createdAt.toISOString(),
});

const loadPaymentDetail = async (paymentId: string): Promise<PaymentWithRelations> => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: paymentFullInclude,
  });
  if (!payment) throw PaymentErrors.paymentNotFound();
  return payment;
};

const loadPaymentAccess = async (paymentId: string): Promise<PaymentAccessRow> => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: paymentAccessInclude,
  });
  if (!payment) throw PaymentErrors.paymentNotFound();
  return payment;
};

const resolveCustomerId = async (userId: string): Promise<string> => {
  const profile = await prisma.customerProfile.findUnique({
    where: { userId },
    select: { id: true, accountStatus: true },
  });
  if (!profile || profile.accountStatus === 'DELETED_ANONYMIZED') {
    throw PaymentErrors.customerInvalid();
  }
  return profile.id;
};

const resolveSavedMethodForUsage = async (
  customerId: string,
  methodId: string,
): Promise<PaymentMethod> => {
  const method = await prisma.paymentMethod.findUnique({ where: { id: methodId } });
  if (!method || method.customerId !== customerId) throw PaymentErrors.methodNotFound();
  if (method.status !== 'ACTIVE') throw PaymentErrors.methodInactive();
  const gateway = getPaymentGateway(method.provider);
  if (!gateway.capabilities.retrievePaymentMethod) {
    throw PaymentErrors.capabilityUnsupported('saved payment methods');
  }
  const verification = await gateway.retrievePaymentMethod({
    providerMethodId: method.providerMethodId,
  });
  if (!verification.ok) {
    throw PaymentErrors.methodInvalid(
      'The provider payment method reference is invalid or expired.',
    );
  }
  if (verification.data.status && verification.data.status.toUpperCase() !== 'ACTIVE') {
    throw PaymentErrors.methodInactive();
  }
  return method;
};

/** Money taken for a Ride that will never happen would only have to be refunded. */
const assertRideStillPayable = async (db: TransactionClient, rideId: string): Promise<void> => {
  const ended = await db.ride.count({
    where: { id: rideId, status: { in: ['CANCELLED', 'NO_DRIVER_FOUND', 'EXPIRED'] } },
  });
  if (ended > 0) throw PaymentErrors.rideNotPayable();
};

const assertSupportedCurrency = (currency: string): void => {
  if (!config.payment.supportedCurrencies.includes(currency.toUpperCase())) {
    throw PaymentErrors.currencyUnsupported(currency);
  }
};

const assertLegacyMethodSupported = (method: PaymentMethodKind): void => {
  if (method === 'CASH' || method === 'WALLET') {
    throw PaymentErrors.methodUnsupported('Only card payments are enabled.');
  }
};

const upsertAttemptTransaction = async (
  tx: TransactionClient,
  payment: Payment,
  attempt: {
    id: string;
    provider: string;
    operationType: PaymentOperationType;
    amount: Prisma.Decimal;
    currency: string;
    idempotencyKey: string;
  },
  data: {
    status: PaymentStatus;
    providerReference?: string | null;
    responseReference?: string | null;
    failureCode?: string | null;
    metadata?: unknown;
    completedAt?: Date | null;
  },
): Promise<void> => {
  const metadata =
    data.metadata !== undefined && data.metadata !== null
      ? jsonValue(sanitizePaymentPayload(data.metadata))
      : undefined;
  // One intent serves several operations (a retry, the capture of an authorization), but its
  // reference is unique: the first transaction keeps it, later ones record it as the response.
  const taken = data.providerReference
    ? await tx.paymentTransaction.findFirst({
        where: {
          provider: attempt.provider,
          providerReference: data.providerReference,
          NOT: { idempotencyKey: attempt.idempotencyKey },
        },
        select: { id: true },
      })
    : null;
  const providerReference = taken ? null : (data.providerReference ?? null);
  const responseReference = data.responseReference ?? data.providerReference ?? null;
  await tx.paymentTransaction.upsert({
    where: { idempotencyKey: attempt.idempotencyKey },
    create: {
      paymentId: payment.id,
      paymentAttemptId: attempt.id,
      provider: attempt.provider,
      operationType: attempt.operationType,
      providerReference,
      amount: attempt.amount,
      currency: attempt.currency,
      status: data.status,
      requestReference: attempt.idempotencyKey,
      responseReference,
      idempotencyKey: attempt.idempotencyKey,
      failureCode: data.failureCode ?? null,
      metadata,
      completedAt: data.completedAt ?? null,
    },
    update: {
      paymentAttemptId: attempt.id,
      operationType: attempt.operationType,
      providerReference,
      status: data.status,
      responseReference,
      failureCode: data.failureCode ?? null,
      metadata,
      completedAt: data.completedAt ?? null,
    },
  });
};

const isAttemptProcessed = (status: PaymentStatus): boolean =>
  !['PENDING', 'INITIATED', 'PROCESSING', 'REQUIRES_ACTION'].includes(status);

interface StartAttemptResult {
  replay: boolean;
  attemptId: string | null;
}

const isHostedSession = (
  attempts: Array<{ hostedPaymentUrl: string | null; providerSessionId: string | null }>,
): boolean => {
  const latest = attempts[attempts.length - 1];
  return Boolean(latest?.providerSessionId || latest?.hostedPaymentUrl);
};

const startAttempt = async (
  paymentId: string,
  options: {
    mode: 'initial' | 'retry';
    actor?: PaymentActor;
    clientIdempotencyKey?: string | null;
    paymentMethod?: PaymentMethod | null;
    correlationId?: string | null;
  },
): Promise<StartAttemptResult> => {
  return prisma.$transaction(async (tx) => {
    await lockPaymentRow(tx, paymentId);
    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: paymentId },
      include: {
        attempts: { orderBy: { attemptNumber: 'asc' } },
      },
    });

    if (options.mode === 'initial') {
      if (payment.status !== 'PENDING' || payment.attempts.length > 0) {
        return {
          replay: true,
          attemptId: payment.attempts[payment.attempts.length - 1]?.id ?? null,
        };
      }
    } else {
      if (payment.status === 'PROCESSING' || payment.status === 'INITIATED') {
        throw PaymentErrors.processingUncertain();
      }
      if (payment.status === 'REQUIRES_ACTION') {
        if (!options.paymentMethod || isHostedSession(payment.attempts)) {
          throw PaymentErrors.notRetryable('Resume the existing payment session instead.');
        }
        // The same intent carries on with another card; the earlier attempt is over.
        await tx.paymentAttempt.updateMany({
          where: { paymentId: payment.id, status: 'REQUIRES_ACTION' },
          data: { status: 'CANCELLED', completedAt: new Date() },
        });
      }
      if (payment.status === 'AUTHORIZED') {
        throw PaymentErrors.notRetryable('The payment is authorized and cannot be retried.');
      }
      if (
        payment.status === 'CAPTURED' ||
        payment.status === 'SUCCEEDED' ||
        payment.status === 'REFUND_PENDING' ||
        payment.status === 'PARTIALLY_REFUNDED' ||
        payment.status === 'REFUNDED'
      ) {
        throw PaymentErrors.alreadyPaid();
      }
      if (payment.status === 'CANCELLED') {
        throw PaymentErrors.notRetryable('A cancelled payment cannot be retried.');
      }
      if (!['FAILED', 'EXPIRED', 'PENDING', 'REQUIRES_ACTION'].includes(payment.status)) {
        throw PaymentErrors.notRetryable();
      }
      if (payment.status === 'FAILED' && !options.paymentMethod) {
        const latest = payment.attempts[payment.attempts.length - 1];
        if (!latest || latest.failureRetryable !== true) {
          throw PaymentErrors.notRetryable(
            'This payment failure is not automatically retryable. Please choose another payment method.',
          );
        }
      }
    }

    const attemptNumber = (payment.attempts[payment.attempts.length - 1]?.attemptNumber ?? 0) + 1;
    let idempotencyKey: string;
    if (options.mode === 'retry' && options.clientIdempotencyKey) {
      const retryKey = retryIdempotencyKey(payment.id, options.clientIdempotencyKey);
      const existingAttempt = await tx.paymentAttempt.findUnique({
        where: { idempotencyKey: retryKey },
      });
      if (existingAttempt) {
        if (existingAttempt.paymentId !== payment.id) throw PaymentErrors.idempotencyConflict();
        return { replay: true, attemptId: existingAttempt.id };
      }
      idempotencyKey = retryKey;
    } else {
      idempotencyKey = attemptIdempotencyKey(
        payment.id,
        attemptNumber,
        options.mode === 'retry' ? 'retry' : 'initial',
      );
    }

    let provider = payment.provider;
    let method = payment.method;
    let paymentMethodId = payment.paymentMethodId;
    if (options.mode === 'retry' && options.paymentMethod) {
      const freshMethod = await tx.paymentMethod.findUnique({
        where: { id: options.paymentMethod.id },
      });
      if (!freshMethod || freshMethod.customerId !== payment.customerId) {
        throw PaymentErrors.methodNotFound();
      }
      if (freshMethod.status !== 'ACTIVE') throw PaymentErrors.methodInactive();
      provider = freshMethod.provider;
      method = PAYMENT_LEGACY_METHOD_BY_TYPE[freshMethod.type] ?? 'CARD';
      paymentMethodId = freshMethod.id;
      assertLegacyMethodSupported(method);
    }
    if (!paymentMethodId && payment.paymentMethodId === null && options.paymentMethod) {
      paymentMethodId = options.paymentMethod.id;
    }

    const operationType: PaymentOperationType =
      payment.paymentType === 'AUTHORIZATION'
        ? 'AUTHORIZE'
        : payment.paymentType === 'CAPTURE'
          ? 'CAPTURE'
          : 'CREATE';

    const attempt = await tx.paymentAttempt.create({
      data: {
        paymentId: payment.id,
        attemptNumber,
        provider,
        paymentMethodId,
        operationType,
        amount: payment.amount,
        currency: payment.currency,
        status: 'INITIATED',
        idempotencyKey,
      },
    });

    const transitionSource: Payment = {
      ...payment,
      provider,
      method,
      paymentMethodId,
    };
    await applyPaymentTransition(tx, transitionSource, 'INITIATED', {
      operationType: options.mode === 'retry' ? 'RETRY' : 'INITIATE',
      actorId: options.actor?.userId ?? null,
      actorType: options.actor?.role ?? null,
      correlationId: options.correlationId ?? options.actor?.correlationId ?? null,
      paymentAttemptId: attempt.id,
      reasonCode: options.mode === 'retry' ? 'RETRY_INITIATED' : 'PAYMENT_INITIATED',
      metadata: {
        attemptId: attempt.id,
        attemptNumber,
        paymentType: payment.paymentType,
        retry: options.mode === 'retry',
      },
      eventName: PAYMENT_EVENT_NAMES.INITIATED,
      eventExtra: {
        attemptId: attempt.id,
        attemptNumber,
        paymentType: payment.paymentType,
        retry: options.mode === 'retry',
      },
      update: {
        provider,
        method,
        paymentMethodId,
        failureCode: null,
        failureMessage: null,
      },
    });

    return { replay: false, attemptId: attempt.id };
  });
};

const finalizeAttemptResult = async (
  paymentId: string,
  attemptId: string,
  result: GatewayResult<GatewayPaymentResult>,
  actor?: PaymentActor,
): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    await lockPaymentRow(tx, paymentId);
    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: paymentId },
      include: paymentFullInclude,
    });
    const attempt = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    if (isAttemptProcessed(attempt.status)) return;

    const now = new Date();
    const isCapture = attempt.operationType === 'CAPTURE' && payment.paymentType !== 'IMMEDIATE';
    const historyOperation: PaymentOperationType =
      attempt.operationType === 'AUTHORIZE'
        ? 'AUTHORIZE'
        : attempt.operationType === 'CAPTURE'
          ? 'CAPTURE'
          : 'INITIATE';
    const actorId = actor?.userId ?? null;
    const actorType = actor?.role ?? null;
    const correlationId = actor?.correlationId ?? null;

    const recordFailure = async (error: GatewayError): Promise<void> => {
      const ambiguous = error.code === 'TIMEOUT' || error.code === 'PROCESSING_UNCERTAIN';
      if (ambiguous) {
        await tx.paymentAttempt.update({
          where: { id: attempt.id },
          data: {
            status: 'PROCESSING',
            failureCode: error.code,
            failureMessage: safeMessage(error.message),
            failureRetryable: false,
            nextRetryAt: null,
            completedAt: null,
            metadata: jsonValue(
              sanitizePaymentPayload({
                providerCode: error.providerCode ?? null,
                ambiguous: true,
              }),
            ),
          },
        });
        await upsertAttemptTransaction(tx, payment, attempt, {
          status: 'PROCESSING',
          failureCode: error.code,
          metadata: { providerCode: error.providerCode ?? null, ambiguous: true },
        });
        if (payment.status !== 'PROCESSING') {
          if (canTransitionPayment(payment.status, 'PROCESSING')) {
            await applyPaymentTransition(tx, payment, 'PROCESSING', {
              operationType: historyOperation,
              actorId,
              actorType,
              correlationId,
              reasonCode: error.code,
              metadata: { attemptId: attempt.id, ambiguous: true },
              paymentAttemptId: attempt.id,
              update: {
                failureCode: error.code,
                failureMessage: safeMessage(error.message),
              },
            });
          }
        } else {
          await tx.payment.update({
            where: { id: payment.id },
            data: { failureCode: error.code, failureMessage: safeMessage(error.message) },
          });
          await recordPaymentHistory(tx, {
            paymentId: payment.id,
            paymentAttemptId: attempt.id,
            previousStatus: payment.status,
            newStatus: payment.status,
            operationType: historyOperation,
            actorId,
            reasonCode: error.code,
            amount: attempt.amount,
            currency: attempt.currency,
            metadata: { attemptId: attempt.id, ambiguous: true },
            correlationId,
          });
        }
        return;
      }

      const retryable = error.retryable === true;
      const nextRetryAt = retryable
        ? new Date(now.getTime() + backoffDelayMs(attempt.retryCount + 1))
        : null;
      await tx.paymentAttempt.update({
        where: { id: attempt.id },
        data: {
          status: 'FAILED',
          completedAt: now,
          failureCode: error.code,
          failureMessage: safeMessage(error.message),
          failureRetryable: retryable,
          nextRetryAt,
          metadata: jsonValue(
            sanitizePaymentPayload({
              providerCode: error.providerCode ?? null,
              retryable,
            }),
          ),
        },
      });
      await upsertAttemptTransaction(tx, payment, attempt, {
        status: 'FAILED',
        failureCode: error.code,
        metadata: { providerCode: error.providerCode ?? null, retryable },
        completedAt: now,
      });

      if (isCapture) {
        if (payment.status === 'PROCESSING') {
          if (
            error.code === 'AUTHORIZATION_EXPIRED' ||
            error.code === 'AUTHORIZATION_EXPIRED_ERROR'
          ) {
            await applyPaymentTransition(tx, payment, 'EXPIRED', {
              operationType: 'CAPTURE',
              actorId,
              actorType,
              correlationId,
              reasonCode: 'AUTHORIZATION_EXPIRED',
              metadata: { attemptId: attempt.id },
              paymentAttemptId: attempt.id,
              eventName: PAYMENT_EVENT_NAMES.FAILED,
              eventExtra: { status: 'EXPIRED', reasonCode: 'AUTHORIZATION_EXPIRED' },
            });
          } else {
            await applyPaymentTransition(tx, payment, 'AUTHORIZED', {
              operationType: 'CAPTURE',
              actorId,
              actorType,
              correlationId,
              reasonCode: error.code,
              metadata: {
                attemptId: attempt.id,
                retryable,
                providerCode: error.providerCode ?? null,
              },
              paymentAttemptId: attempt.id,
              publishEvent: false,
            });
          }
        }
        return;
      }

      if (error.providerIntentId) {
        // Kept so that a retry carries on with this intent instead of opening a second one.
        await tx.payment.update({
          where: { id: payment.id },
          data: { providerIntentId: error.providerIntentId },
        });
      }
      if (canTransitionPayment(payment.status, 'FAILED') || payment.status === 'FAILED') {
        await applyPaymentTransition(tx, payment, 'FAILED', {
          operationType: historyOperation,
          actorId,
          actorType,
          correlationId,
          reasonCode: error.code,
          metadata: { attemptId: attempt.id, retryable, providerCode: error.providerCode ?? null },
          paymentAttemptId: attempt.id,
          update: {
            failureCode: error.code,
            failureMessage: safeMessage(error.message),
          },
          recordSameStatusHistory: payment.status === 'FAILED',
        });
      }
    };

    if (!result.ok) {
      await recordFailure(result.error);
      return;
    }

    const data = result.data;
    if (!isPaymentStatus(data.status)) {
      await recordFailure({
        code: 'INVALID_RESPONSE',
        message: 'Provider returned an unknown payment status.',
        retryable: false,
      });
      return;
    }
    let targetStatus: PaymentStatus = data.status;
    if (isCapture && targetStatus === 'SUCCEEDED') targetStatus = 'CAPTURED';
    if (targetStatus === 'FAILED') {
      const metadata: Record<string, unknown> = data.metadata ?? {};
      await recordFailure({
        code: typeof metadata.failureCode === 'string' ? metadata.failureCode : 'PAYMENT_FAILED',
        message:
          typeof metadata.failureMessage === 'string'
            ? metadata.failureMessage
            : 'Payment provider reported a failure.',
        retryable: metadata.retryable === true,
      });
      return;
    }

    const expiresAt = parseDateOrNull(data.expiresAt);
    const effectiveExpiresAt =
      expiresAt ??
      (targetStatus === 'REQUIRES_ACTION'
        ? new Date(now.getTime() + config.payment.sessionTtlMinutes * 60_000)
        : targetStatus === 'AUTHORIZED'
          ? new Date(now.getTime() + config.payment.authorizationTtlMinutes * 60_000)
          : null);
    const attemptTerminal = [
      'AUTHORIZED',
      'CAPTURED',
      'SUCCEEDED',
      'FAILED',
      'CANCELLED',
      'EXPIRED',
    ].includes(targetStatus);
    const attemptMetadata = data.metadata
      ? jsonValue(sanitizePaymentPayload(data.metadata))
      : undefined;

    await tx.paymentAttempt.update({
      where: { id: attempt.id },
      data: {
        status: targetStatus,
        providerTransactionId: data.providerTransactionId ?? attempt.providerTransactionId,
        providerSessionId: data.providerSessionId ?? attempt.providerSessionId,
        hostedPaymentUrl: data.hostedPaymentUrl ?? attempt.hostedPaymentUrl,
        expiresAt: effectiveExpiresAt ?? attempt.expiresAt,
        requiredAction:
          data.requiredAction ??
          (targetStatus === 'REQUIRES_ACTION' ? attempt.requiredAction : null),
        failureCode: null,
        failureMessage: null,
        failureRetryable: null,
        nextRetryAt: null,
        metadata: attemptMetadata ?? attempt.metadata ?? undefined,
        completedAt: attemptTerminal ? now : null,
      },
    });
    await upsertAttemptTransaction(tx, payment, attempt, {
      status: targetStatus,
      providerReference: data.providerTransactionId ?? null,
      responseReference: data.providerSessionId ?? data.providerTransactionId ?? null,
      failureCode: null,
      metadata: data.metadata,
      completedAt: attemptTerminal ? now : null,
    });

    const update: Prisma.PaymentUncheckedUpdateInput = {};
    if (data.providerTransactionId) update.transactionRef = data.providerTransactionId;
    if (data.providerSessionId) update.providerSessionId = data.providerSessionId;
    if (data.providerIntentId) update.providerIntentId = data.providerIntentId;
    if (targetStatus === 'AUTHORIZED') {
      update.authorizedAt = payment.authorizedAt ?? now;
      update.authorizationExpiresAt =
        effectiveExpiresAt ??
        new Date(now.getTime() + config.payment.authorizationTtlMinutes * 60_000);
      update.failureCode = null;
      update.failureMessage = null;
    }
    if (targetStatus === 'CAPTURED' || targetStatus === 'SUCCEEDED') {
      update.paidAt = payment.paidAt ?? now;
      if (targetStatus === 'CAPTURED' || isCapture) update.capturedAt = payment.capturedAt ?? now;
      update.failureCode = null;
      update.failureMessage = null;
      if (isCapture) update.amount = attempt.amount;
    }
    if (targetStatus === 'REQUIRES_ACTION' || targetStatus === 'PROCESSING') {
      update.failureCode = null;
      update.failureMessage = null;
    }
    if (targetStatus === 'CANCELLED') {
      update.failureCode = null;
      update.failureMessage = null;
    }

    const equivalentPaid = isEquivalentPaidStatus(payment.status, targetStatus);
    if (payment.status === targetStatus || equivalentPaid) {
      if (Object.keys(update).length > 0) {
        await tx.payment.update({ where: { id: payment.id }, data: update });
      }
      return;
    }
    if (canTransitionPayment(payment.status, targetStatus)) {
      const eventName = targetStatus === 'EXPIRED' ? PAYMENT_EVENT_NAMES.FAILED : undefined;
      await applyPaymentTransition(tx, payment, targetStatus, {
        operationType: historyOperation,
        actorId,
        actorType,
        correlationId,
        providerReference: data.providerTransactionId ?? payment.transactionRef,
        reasonCode: targetStatus === 'EXPIRED' ? 'PROVIDER_EXPIRED' : undefined,
        metadata: {
          attemptId: attempt.id,
          attemptNumber: attempt.attemptNumber,
          providerStatus: data.providerStatus,
        },
        paymentAttemptId: attempt.id,
        update,
        eventName,
        eventExtra:
          targetStatus === 'EXPIRED'
            ? { status: 'EXPIRED', reasonCode: 'PROVIDER_EXPIRED' }
            : { attemptId: attempt.id, attemptNumber: attempt.attemptNumber },
      });
      return;
    }
    if (isStalePaymentTransition(payment.status, targetStatus)) {
      if (Object.keys(update).length > 0) {
        await tx.payment.update({ where: { id: payment.id }, data: update });
      }
    }
  });
};

const executeAttempt = async (
  paymentId: string,
  attemptId: string,
  actor?: PaymentActor,
): Promise<void> => {
  const attempt = await prisma.paymentAttempt.findUnique({
    where: { id: attemptId },
    include: {
      payment: { include: { paymentMethod: true } },
    },
  });
  if (!attempt) throw PaymentErrors.paymentNotFound();
  const payment = attempt.payment;
  const methodRecord = attempt.paymentMethodId
    ? await prisma.paymentMethod.findUnique({ where: { id: attempt.paymentMethodId } })
    : payment.paymentMethod;
  if (methodRecord && methodRecord.status !== 'ACTIVE' && attempt.operationType !== 'CAPTURE') {
    await finalizeAttemptResult(
      paymentId,
      attemptId,
      gatewayErr('INVALID_PAYMENT_METHOD', 'The saved payment method is no longer active.', {
        retryable: false,
      }),
      actor,
    );
    return;
  }
  const gateway = getPaymentGateway(attempt.provider);
  let providerCustomerId: string | null = null;
  if (attempt.operationType !== 'CAPTURE') {
    const customer = await ensureProviderCustomer(payment.customerId, gateway);
    if (!customer.ok) {
      await finalizeAttemptResult(paymentId, attemptId, customer, actor);
      return;
    }
    providerCustomerId = customer.data;
  }
  const request: GatewayPaymentRequest = {
    paymentReference: payment.paymentReference,
    rideId: payment.rideId,
    customerId: payment.customerId,
    amount: amountToString(attempt.amount),
    currency: attempt.currency,
    method: payment.method,
    paymentMethodType: methodRecord?.type ?? null,
    providerMethodId: methodRecord?.providerMethodId ?? null,
    providerCustomerId,
    idempotencyKey: attempt.idempotencyKey,
    providerIntentId: payment.providerIntentId,
    providerSessionId: payment.providerSessionId,
    providerTransactionId: payment.transactionRef,
    correlationId: actor?.correlationId ?? null,
  };

  const startedAt = Date.now();
  let result: GatewayResult<GatewayPaymentResult>;
  try {
    if (attempt.operationType === 'AUTHORIZE') {
      result = await gateway.authorizePayment(request);
    } else if (attempt.operationType === 'CAPTURE') {
      result = await gateway.capturePayment({
        ...request,
        authorizedAmount: amountToString(payment.amount),
      });
    } else {
      result = await gateway.createPayment(request);
    }
  } catch (err) {
    result = gatewayErr('PROVIDER_UNAVAILABLE', safeMessage(err), {
      retryable: true,
      operation: attempt.operationType,
    });
  }
  PaymentMetrics.observeLatency(Date.now() - startedAt);
  PaymentMetrics.increment('gatewayRequests');
  if (!result.ok) PaymentMetrics.increment('gatewayErrors');
  logPayment('info', {
    operation: `gateway:${attempt.operationType}`,
    paymentId,
    rideId: payment.rideId ?? undefined,
    provider: attempt.provider,
    metadata: {
      attemptId,
      attemptNumber: attempt.attemptNumber,
      ok: result.ok,
      status: result.ok ? result.data.status : result.error.code,
    },
  });
  await finalizeAttemptResult(paymentId, attemptId, result, actor);
};

const initiateAttempt = async (
  paymentId: string,
  options: {
    mode: 'initial' | 'retry';
    actor?: PaymentActor;
    clientIdempotencyKey?: string | null;
    paymentMethod?: PaymentMethod | null;
  },
): Promise<{ payment: PaymentDetailView; replayed: boolean }> => {
  const pre = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: {
      id: true,
      paymentType: true,
      provider: true,
      customerId: true,
      status: true,
      paymentMethodId: true,
    },
  });
  if (!pre) throw PaymentErrors.paymentNotFound();

  if (options.mode === 'retry' && options.clientIdempotencyKey) {
    const replayAttempt = await prisma.paymentAttempt.findUnique({
      where: { idempotencyKey: retryIdempotencyKey(paymentId, options.clientIdempotencyKey) },
      select: { paymentId: true, id: true },
    });
    if (replayAttempt) {
      if (replayAttempt.paymentId !== paymentId) throw PaymentErrors.idempotencyConflict();
      return { payment: presentDetail(await loadPaymentDetail(paymentId)), replayed: true };
    }
  }

  let chosenMethod: PaymentMethod | null = options.paymentMethod ?? null;
  if (options.mode === 'retry' && options.paymentMethod) {
    chosenMethod = await resolveSavedMethodForUsage(pre.customerId, options.paymentMethod.id);
  }
  const provider = chosenMethod?.provider ?? pre.provider;
  const gateway = getPaymentGateway(provider);
  const requiredOperation =
    pre.paymentType === 'AUTHORIZATION'
      ? 'authorizePayment'
      : pre.paymentType === 'CAPTURE'
        ? 'capturePayment'
        : 'createPayment';
  if (!gateway.capabilities[requiredOperation]) {
    throw PaymentErrors.capabilityUnsupported(requiredOperation);
  }

  const started = await startAttempt(paymentId, {
    mode: options.mode,
    actor: options.actor,
    clientIdempotencyKey: options.clientIdempotencyKey ?? null,
    paymentMethod: chosenMethod,
    correlationId: options.actor?.correlationId ?? null,
  });
  if (started.replay || !started.attemptId) {
    return { payment: presentDetail(await loadPaymentDetail(paymentId)), replayed: true };
  }
  await executeAttempt(paymentId, started.attemptId, options.actor);
  PaymentMetrics.increment('attempts');
  return { payment: presentDetail(await loadPaymentDetail(paymentId)), replayed: false };
};

export const createPayment = async (
  userId: string,
  dto: CreatePaymentDto,
  headerIdempotencyKey: string | undefined,
  actor?: PaymentActor,
  options: { externalAmount?: Prisma.Decimal } = {},
): Promise<{ payment: PaymentDetailView; replayed: boolean }> => {
  const customerId = await resolveCustomerId(userId);
  const rawKey = dto.idempotencyKey ?? headerIdempotencyKey?.trim() ?? null;
  const scopedKey = rawKey ? scopedCreateIdempotencyKey(customerId, rawKey) : null;

  if (scopedKey) {
    const existing = await prisma.payment.findUnique({
      where: { idempotencyKey: scopedKey },
      include: paymentFullInclude,
    });
    if (existing) {
      if (existing.customerId !== customerId || existing.rideId !== dto.rideId) {
        throw PaymentErrors.idempotencyConflict();
      }
      return { payment: presentDetail(existing), replayed: true };
    }
  }

  let chosenMethod: PaymentMethod | null = null;
  if (dto.paymentMethodId) {
    chosenMethod = await resolveSavedMethodForUsage(customerId, dto.paymentMethodId);
  }
  const provider = chosenMethod?.provider ?? config.payment.defaultProvider;
  const paymentType: PaymentType = dto.paymentType ?? 'IMMEDIATE';
  if (paymentType === 'CAPTURE') throw PaymentErrors.authorizationRequired();
  let method: PaymentMethodKind =
    dto.method ??
    (chosenMethod ? (PAYMENT_LEGACY_METHOD_BY_TYPE[chosenMethod.type] ?? 'CARD') : 'CARD');
  if (chosenMethod) {
    const derived = PAYMENT_LEGACY_METHOD_BY_TYPE[chosenMethod.type] ?? 'CARD';
    if (dto.method && dto.method !== derived) {
      throw PaymentErrors.methodInvalid('Payment method type does not match the saved method.');
    }
    method = derived;
  }
  assertLegacyMethodSupported(method);

  const gateway = getPaymentGateway(provider);
  const requiredOperation = paymentType === 'AUTHORIZATION' ? 'authorizePayment' : 'createPayment';
  if (!gateway.capabilities[requiredOperation]) {
    throw PaymentErrors.capabilityUnsupported(requiredOperation);
  }

  let created: { existingId: string; replay: true } | { payment: Payment; replay: false };
  try {
    created = await prisma.$transaction(async (tx) => {
      if (scopedKey) {
        const earlier = await tx.payment.findUnique({
          where: { idempotencyKey: scopedKey },
        });
        if (earlier) {
          if (earlier.customerId !== customerId || earlier.rideId !== dto.rideId) {
            throw PaymentErrors.idempotencyConflict();
          }
          return { existingId: earlier.id, replay: true as const };
        }
      }

      if (await isFreeRide(tx, dto.rideId, customerId)) throw PaymentErrors.notRequired();
      const fare = await resolveAuthoritativeRideFare(tx, dto.rideId);
      if (fare.customerId !== customerId) throw PaymentErrors.rideNotFound();
      assertSupportedCurrency(fare.currency);
      if (fare.amount.lessThanOrEqualTo(0)) throw PaymentErrors.fareNotAvailable();
      await assertRideStillPayable(tx, dto.rideId);
      const maxAmount = new Prisma.Decimal(config.payment.maxAmount);
      if (fare.amount.greaterThan(maxAmount)) throw PaymentErrors.amountInvalid();

      // Part 18 split payment: the card is charged only what the wallet does not cover.
      const chargeAmount = options.externalAmount ?? fare.amount;
      if (chargeAmount.lessThanOrEqualTo(0) || chargeAmount.greaterThan(fare.amount)) {
        throw PaymentErrors.amountInvalid();
      }

      if (dto.amount !== undefined) {
        const supplied = parsePositiveAmount(dto.amount, { max: maxAmount });
        if (!supplied) throw PaymentErrors.amountInvalid();
        if (!supplied.equals(fare.amount)) throw PaymentErrors.amountMismatch();
      }
      if (dto.currency !== undefined && dto.currency.toUpperCase() !== fare.currency) {
        throw PaymentErrors.currencyMismatch();
      }

      const existingByRide = await tx.payment.findUnique({
        where: { rideId: dto.rideId },
        select: { id: true, customerId: true },
      });
      if (existingByRide) {
        if (existingByRide.customerId !== customerId) throw PaymentErrors.rideNotFound();
        return { existingId: existingByRide.id, replay: true as const };
      }

      const payment = await tx.payment.create({
        data: {
          paymentReference: formatPaymentReference(),
          customerId,
          rideId: dto.rideId,
          fareReference: fare.fareReference,
          provider,
          amount: chargeAmount,
          currency: fare.currency,
          status: 'PENDING',
          paymentType,
          method,
          paymentMethodId: chosenMethod?.id ?? null,
          idempotencyKey: scopedKey,
        },
      });
      await recordPaymentHistory(tx, {
        paymentId: payment.id,
        previousStatus: null,
        newStatus: 'PENDING',
        operationType: 'CREATE',
        actorId: actor?.userId ?? null,
        amount: chargeAmount,
        currency: fare.currency,
        metadata: {
          paymentReference: payment.paymentReference,
          rideId: payment.rideId,
          fareReference: fare.fareReference,
          ...(options.externalAmount ? { splitWithWallet: true, fareAmount: fare.amount.toFixed(2) } : {}),
          fareSource: fare.source,
          paymentType,
        },
        correlationId: actor?.correlationId ?? null,
      });
      return { payment, replay: false as const };
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      if (scopedKey) {
        const existing = await prisma.payment.findUnique({
          where: { idempotencyKey: scopedKey },
          include: paymentFullInclude,
        });
        if (existing) {
          if (existing.customerId !== customerId || existing.rideId !== dto.rideId) {
            throw PaymentErrors.idempotencyConflict();
          }
          return { payment: presentDetail(existing), replayed: true };
        }
      }
      const existingByRide = await prisma.payment.findUnique({
        where: { rideId: dto.rideId },
        include: paymentFullInclude,
      });
      if (existingByRide && existingByRide.customerId === customerId) {
        return { payment: presentDetail(existingByRide), replayed: true };
      }
    }
    throw err;
  }

  if ('existingId' in created) {
    const existingId = created.existingId;
    if (existingId) {
      const replayDetail = await loadPaymentDetail(existingId);
      return { payment: presentDetail(replayDetail), replayed: true };
    }
  }
  if (!('payment' in created) || !created.payment) {
    throw PaymentErrors.paymentNotFound();
  }

  const initiated = await initiateAttempt(created.payment.id, {
    mode: 'initial',
    actor,
  });
  PaymentMetrics.increment('paymentsCreated');
  return { payment: initiated.payment, replayed: false };
};

/**
 * Part 18 §11: a ride paid in full from the wallet. The wallet debit is already in this
 * transaction; this records the Payment so Part 17 sees the ride as paid and never charges a
 * second time. The provider is WALLET, which has no gateway: wallet refunds are Part 18's (ADR-003).
 */
export const recordWalletPayment = async (
  tx: TransactionClient,
  input: {
    customerId: string;
    rideId: string;
    amount: Prisma.Decimal;
    currency: string;
    fareReference: string | null;
    walletTransactionReference: string | null;
    idempotencyKey: string;
    actorId?: string | null;
    correlationId?: string | null;
  },
): Promise<Payment> => {
  const created = await tx.payment.create({
    data: {
      paymentReference: formatPaymentReference(),
      customerId: input.customerId,
      rideId: input.rideId,
      fareReference: input.fareReference,
      provider: 'WALLET',
      amount: input.amount,
      currency: input.currency,
      status: 'PENDING',
      paymentType: 'IMMEDIATE',
      method: 'WALLET',
      idempotencyKey: scopedCreateIdempotencyKey(input.customerId, input.idempotencyKey),
    },
  });
  await recordPaymentHistory(tx, {
    paymentId: created.id,
    previousStatus: null,
    newStatus: 'PENDING',
    operationType: 'CREATE',
    actorId: input.actorId ?? null,
    amount: created.amount,
    currency: created.currency,
    metadata: { paymentReference: created.paymentReference, rideId: input.rideId, provider: 'WALLET' },
    correlationId: input.correlationId ?? null,
  });
  return applyPaymentTransition(tx, created, 'SUCCEEDED', {
    operationType: 'CAPTURE',
    actorId: input.actorId ?? null,
    correlationId: input.correlationId ?? null,
    reasonCode: 'WALLET_PAYMENT',
    metadata: { walletTransactionReference: input.walletTransactionReference },
    update: { paidAt: new Date(), capturedAt: new Date() },
  });
};

/**
 * Part 18 §10: the external payment that funds a wallet top-up. Part 17 owns the gateway side
 * (session, attempts, webhooks); Part 18 credits the wallet only after a trusted confirmation of
 * this Payment (`payment.captured` / `payment.succeeded`). The payment pays for no ride.
 */
export const createWalletTopUpPayment = async (
  userId: string,
  input: {
    walletTransactionReference: string;
    amount: Prisma.Decimal;
    currency: string;
    idempotencyKey: string;
    paymentMethodId?: string;
  },
  actor?: PaymentActor,
): Promise<{ payment: PaymentDetailView; replayed: boolean }> => {
  const customerId = await resolveCustomerId(userId);
  const scopedKey = scopedCreateIdempotencyKey(customerId, `wallet-top-up:${input.idempotencyKey}`);
  const existing = await prisma.payment.findUnique({
    where: { idempotencyKey: scopedKey },
    include: paymentFullInclude,
  });
  if (existing) {
    if (
      existing.customerId !== customerId ||
      existing.purpose !== 'WALLET_TOP_UP' ||
      existing.walletTransactionReference !== input.walletTransactionReference
    ) {
      throw PaymentErrors.idempotencyConflict();
    }
    return { payment: presentDetail(existing), replayed: true };
  }

  assertSupportedCurrency(input.currency);
  const maxAmount = new Prisma.Decimal(config.payment.maxAmount);
  if (input.amount.lessThanOrEqualTo(0) || input.amount.greaterThan(maxAmount)) {
    throw PaymentErrors.amountInvalid();
  }

  let chosenMethod: PaymentMethod | null = null;
  if (input.paymentMethodId) {
    chosenMethod = await resolveSavedMethodForUsage(customerId, input.paymentMethodId);
  }
  const provider = chosenMethod?.provider ?? config.payment.defaultProvider;
  const method: PaymentMethodKind = chosenMethod
    ? (PAYMENT_LEGACY_METHOD_BY_TYPE[chosenMethod.type] ?? 'CARD')
    : 'CARD';
  assertLegacyMethodSupported(method);
  const gateway = getPaymentGateway(provider);
  if (!gateway.capabilities.createPayment) throw PaymentErrors.capabilityUnsupported('createPayment');

  const payment = await prisma.$transaction(async (tx) => {
    const created = await tx.payment.create({
      data: {
        paymentReference: formatPaymentReference(),
        customerId,
        rideId: null,
        purpose: 'WALLET_TOP_UP',
        walletTransactionReference: input.walletTransactionReference,
        provider,
        amount: input.amount,
        currency: input.currency.toUpperCase(),
        status: 'PENDING',
        paymentType: 'IMMEDIATE',
        method,
        paymentMethodId: chosenMethod?.id ?? null,
        idempotencyKey: scopedKey,
      },
    });
    await recordPaymentHistory(tx, {
      paymentId: created.id,
      previousStatus: null,
      newStatus: 'PENDING',
      operationType: 'CREATE',
      actorId: actor?.userId ?? null,
      amount: created.amount,
      currency: created.currency,
      metadata: {
        paymentReference: created.paymentReference,
        purpose: 'WALLET_TOP_UP',
        walletTransactionReference: input.walletTransactionReference,
      },
      correlationId: actor?.correlationId ?? null,
    });
    return created;
  });

  const initiated = await initiateAttempt(payment.id, { mode: 'initial', actor });
  PaymentMetrics.increment('paymentsCreated');
  return { payment: initiated.payment, replayed: false };
};

const validateRetryEligibility = (
  payment: {
    status: PaymentStatus;
    attempts: Array<{
      failureRetryable: boolean | null;
      hostedPaymentUrl: string | null;
      providerSessionId: string | null;
    }>;
  },
  hasNewMethod: boolean,
): void => {
  if (payment.status === 'PROCESSING' || payment.status === 'INITIATED') {
    throw PaymentErrors.processingUncertain();
  }
  if (payment.status === 'REQUIRES_ACTION') {
    if (!hasNewMethod || isHostedSession(payment.attempts)) {
      throw PaymentErrors.notRetryable('Resume the existing payment session instead.');
    }
    return;
  }
  if (payment.status === 'AUTHORIZED') {
    throw PaymentErrors.notRetryable('The payment is authorized and cannot be retried.');
  }
  if (
    payment.status === 'CAPTURED' ||
    payment.status === 'SUCCEEDED' ||
    payment.status === 'REFUND_PENDING' ||
    payment.status === 'PARTIALLY_REFUNDED' ||
    payment.status === 'REFUNDED'
  ) {
    throw PaymentErrors.alreadyPaid();
  }
  if (payment.status === 'CANCELLED') {
    throw PaymentErrors.notRetryable('A cancelled payment cannot be retried.');
  }
  if (!['FAILED', 'EXPIRED', 'PENDING'].includes(payment.status)) {
    throw PaymentErrors.notRetryable();
  }
  if (payment.status === 'FAILED' && !hasNewMethod) {
    const latest = payment.attempts[payment.attempts.length - 1];
    if (!latest || latest.failureRetryable !== true) {
      throw PaymentErrors.notRetryable(
        'This payment failure is not automatically retryable. Please choose another payment method.',
      );
    }
  }
};

export const retryPayment = async (
  userId: string,
  paymentId: string,
  dto: RetryPaymentDto,
  headerIdempotencyKey: string | undefined,
  actor?: PaymentActor,
): Promise<{ payment: PaymentDetailView; replayed: boolean }> => {
  const customerId = await resolveCustomerId(userId);
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      attempts: { orderBy: { attemptNumber: 'asc' } },
    },
  });
  if (!payment || payment.customerId !== customerId) throw PaymentErrors.paymentNotFound();

  if (payment.rideId) await assertRideStillPayable(prisma, payment.rideId);

  const hasNewMethod = Boolean(dto.paymentMethodId);
  // Nothing to start: the app gets the client secret of the open intent again.
  if (
    payment.status === 'REQUIRES_ACTION' &&
    !hasNewMethod &&
    !isHostedSession(payment.attempts)
  ) {
    return { payment: presentDetail(await loadPaymentDetail(paymentId)), replayed: true };
  }
  validateRetryEligibility(payment, hasNewMethod);

  let chosenMethod: PaymentMethod | null = null;
  if (dto.paymentMethodId) {
    chosenMethod = await resolveSavedMethodForUsage(customerId, dto.paymentMethodId);
  }

  const clientKey = dto.idempotencyKey ?? headerIdempotencyKey?.trim() ?? null;
  const initiated = await initiateAttempt(paymentId, {
    mode: 'retry',
    actor,
    clientIdempotencyKey: clientKey,
    paymentMethod: chosenMethod,
  });
  if (!initiated.replayed) PaymentMetrics.increment('retries');
  return initiated;
};

export const confirmPayment = async (
  userId: string,
  paymentId: string,
  actor?: PaymentActor,
): Promise<PaymentDetailView> => {
  const customerId = await resolveCustomerId(userId);
  const payment = await loadPaymentDetail(paymentId);
  if (payment.customerId !== customerId) throw PaymentErrors.paymentNotFound();

  if (
    payment.status === 'REQUIRES_ACTION' ||
    payment.status === 'INITIATED' ||
    payment.status === 'PROCESSING'
  ) {
    const gateway = getPaymentGateway(payment.provider);
    if (gateway.capabilities.retrievePayment) {
      const outcome = await reconcilePayment(paymentId, {
        operation: 'retrieve',
        trigger: 'CONFIRM',
        actorId: actor?.userId ?? null,
        correlationId: actor?.correlationId ?? null,
        recordMatched: false,
      });
      if (outcome.ok && outcome.nextStatus === 'REQUIRES_ACTION') {
        const latestAttempt = payment.attempts[payment.attempts.length - 1];
        if (latestAttempt?.expiresAt && latestAttempt.expiresAt.getTime() <= Date.now()) {
          await expireSession(payment.id, actor, 'SESSION_EXPIRED');
        }
      }
    } else {
      const latestAttempt = payment.attempts[payment.attempts.length - 1];
      if (
        payment.status === 'REQUIRES_ACTION' &&
        latestAttempt?.expiresAt &&
        latestAttempt.expiresAt.getTime() <= Date.now()
      ) {
        await expireSession(payment.id, actor, 'SESSION_EXPIRED');
      }
    }
  }
  return presentDetail(await loadPaymentDetail(paymentId));
};

const expireSession = async (
  paymentId: string,
  actor: PaymentActor | undefined,
  reasonCode: string,
): Promise<void> => {
  if (!(await closeClientIntent(paymentId))) return;
  await prisma.$transaction(async (tx) => {
    await lockPaymentRow(tx, paymentId);
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    if (payment.status !== 'REQUIRES_ACTION') return;
    const latestAttempt = await tx.paymentAttempt.findFirst({
      where: { paymentId },
      orderBy: { attemptNumber: 'desc' },
    });
    if (latestAttempt) {
      await tx.paymentAttempt.update({
        where: { id: latestAttempt.id },
        data: { status: 'EXPIRED', completedAt: new Date() },
      });
    }
    await applyPaymentTransition(tx, payment, 'EXPIRED', {
      operationType: 'SESSION',
      actorId: actor?.userId ?? null,
      actorType: actor?.role ?? null,
      correlationId: actor?.correlationId ?? null,
      reasonCode,
      metadata: { attemptId: latestAttempt?.id ?? null, reasonCode },
      paymentAttemptId: latestAttempt?.id ?? null,
      eventName: PAYMENT_EVENT_NAMES.FAILED,
      eventExtra: { status: 'EXPIRED', reasonCode },
    });
  });
};

export const initiatePayment = async (
  paymentId: string,
  options: { actor?: PaymentActor } = {},
): Promise<PaymentDetailView> => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { attempts: { select: { id: true } } },
  });
  if (!payment) throw PaymentErrors.paymentNotFound();
  if (payment.status === 'PENDING' && payment.attempts.length === 0) {
    const initiated = await initiateAttempt(paymentId, { mode: 'initial', actor: options.actor });
    return initiated.payment;
  }
  return presentDetail(await loadPaymentDetail(paymentId));
};

export const authorizePayment = async (
  paymentId: string,
  options: { actor?: PaymentActor } = {},
): Promise<PaymentDetailView> => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { attempts: { select: { id: true } } },
  });
  if (!payment) throw PaymentErrors.paymentNotFound();
  if (payment.paymentType !== 'AUTHORIZATION') {
    throw PaymentErrors.methodUnsupported('Payment is not configured for authorization.');
  }
  if (payment.status === 'AUTHORIZED') return presentDetail(await loadPaymentDetail(paymentId));
  if (payment.status === 'PENDING' && payment.attempts.length === 0) {
    const initiated = await initiateAttempt(paymentId, { mode: 'initial', actor: options.actor });
    return initiated.payment;
  }
  throw PaymentErrors.notRetryable();
};

export interface CaptureOutcome {
  payment: PaymentDetailView;
  captured: boolean;
  reasonCode?: string;
}

/**
 * Captures the final fare. `cancellationFee` replaces it for a Ride that ended without a trip: Part 21
 * decides that amount, and the rest of the authorization is released by the provider.
 */
export const capturePayment = async (
  paymentId: string,
  options: {
    actor?: PaymentActor;
    cancellationFee?: { amount: Prisma.Decimal; currency: string; reference: string };
  } = {},
): Promise<CaptureOutcome> => {
  const result = await prisma.$transaction(async (tx) => {
    await lockPaymentRow(tx, paymentId);
    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: paymentId },
      include: paymentFullInclude,
    });
    if (payment.status === 'CAPTURED' || payment.status === 'SUCCEEDED') {
      return { attemptId: null, captured: true, reasonCode: undefined as string | undefined };
    }
    if (payment.status === 'PROCESSING') {
      const latestAttempt = await tx.paymentAttempt.findFirst({
        where: { paymentId },
        orderBy: { attemptNumber: 'desc' },
      });
      if (latestAttempt?.operationType === 'CAPTURE') {
        return { attemptId: null, captured: false, reasonCode: 'CAPTURE_IN_PROGRESS' };
      }
      return { attemptId: null, captured: false, reasonCode: 'PAYMENT_PROCESSING' };
    }
    if (payment.status === 'EXPIRED') {
      return { attemptId: null, captured: false, reasonCode: 'AUTHORIZATION_EXPIRED' };
    }
    if (payment.status !== 'AUTHORIZED') {
      throw PaymentErrors.notRetryable('Payment is not authorized for capture.');
    }
    const now = new Date();
    if (
      payment.authorizationExpiresAt &&
      payment.authorizationExpiresAt.getTime() <= now.getTime()
    ) {
      await applyPaymentTransition(tx, payment, 'EXPIRED', {
        operationType: 'CAPTURE',
        actorId: options.actor?.userId ?? null,
        actorType: options.actor?.role ?? null,
        correlationId: options.actor?.correlationId ?? null,
        reasonCode: 'AUTHORIZATION_EXPIRED',
        metadata: { authorizationExpiresAt: payment.authorizationExpiresAt.toISOString() },
        eventName: PAYMENT_EVENT_NAMES.FAILED,
        eventExtra: { status: 'EXPIRED', reasonCode: 'AUTHORIZATION_EXPIRED' },
      });
      return { attemptId: null, captured: false, reasonCode: 'AUTHORIZATION_EXPIRED' };
    }

    if (!payment.rideId) throw PaymentErrors.notRetryable('Only a ride payment is captured later.');
    const fare = options.cancellationFee
      ? { ...options.cancellationFee, fareReference: options.cancellationFee.reference }
      : await resolveAuthoritativeRideFare(tx, payment.rideId);
    if (fare.currency !== payment.currency) {
      await recordOpenDiscrepancy(tx, {
        paymentId: payment.id,
        provider: payment.provider,
        providerReference: payment.transactionRef,
        internalStatus: payment.status,
        providerStatus: null,
        internalAmount: payment.amount,
        providerAmount: null,
        currency: payment.currency,
        discrepancyType: 'CURRENCY_MISMATCH',
        resolutionNote: `Final fare currency ${fare.currency} differs from payment currency ${payment.currency}.`,
      });
      await recordPaymentHistory(tx, {
        paymentId: payment.id,
        previousStatus: payment.status,
        newStatus: payment.status,
        operationType: 'CAPTURE',
        actorId: options.actor?.userId ?? null,
        reasonCode: 'CURRENCY_MISMATCH',
        amount: payment.amount,
        currency: payment.currency,
        metadata: { finalCurrency: fare.currency, fareReference: fare.fareReference },
        correlationId: options.actor?.correlationId ?? null,
      });
      return { attemptId: null, captured: false, reasonCode: 'CURRENCY_MISMATCH' };
    }
    if (fare.amount.lessThanOrEqualTo(0)) throw PaymentErrors.fareNotAvailable();

    if (fare.amount.greaterThan(payment.amount)) {
      await recordOpenDiscrepancy(tx, {
        paymentId: payment.id,
        provider: payment.provider,
        providerReference: payment.transactionRef,
        internalStatus: payment.status,
        providerStatus: null,
        internalAmount: payment.amount,
        providerAmount: null,
        currency: payment.currency,
        discrepancyType: 'CAPTURE_EXCEEDS_AUTHORIZATION',
        resolutionNote:
          'Final fare exceeds the authorized amount; capture refused pending an approved flow.',
      });
      await recordPaymentHistory(tx, {
        paymentId: payment.id,
        previousStatus: payment.status,
        newStatus: payment.status,
        operationType: 'CAPTURE',
        actorId: options.actor?.userId ?? null,
        reasonCode: 'CAPTURE_EXCEEDS_AUTHORIZATION',
        amount: payment.amount,
        currency: payment.currency,
        metadata: {
          authorizedAmount: amountToString(payment.amount),
          finalPayableAmount: amountToString(fare.amount),
          fareReference: fare.fareReference,
        },
        correlationId: options.actor?.correlationId ?? null,
      });
      return { attemptId: null, captured: false, reasonCode: 'CAPTURE_EXCEEDS_AUTHORIZATION' };
    }

    const captureKey = captureIdempotencyKey(payment.id);
    const existingAttempt = await tx.paymentAttempt.findUnique({
      where: { idempotencyKey: captureKey },
    });
    if (existingAttempt) {
      if (
        ['PENDING', 'INITIATED', 'PROCESSING', 'REQUIRES_ACTION'].includes(existingAttempt.status)
      ) {
        return { attemptId: null, captured: false, reasonCode: 'CAPTURE_IN_PROGRESS' };
      }
      if (existingAttempt.status === 'CAPTURED' || existingAttempt.status === 'SUCCEEDED') {
        return { attemptId: null, captured: true, reasonCode: undefined };
      }
      const retried = await tx.paymentAttempt.update({
        where: { id: existingAttempt.id },
        data: {
          status: 'INITIATED',
          amount: fare.amount,
          currency: payment.currency,
          failureCode: null,
          failureMessage: null,
          failureRetryable: null,
          nextRetryAt: null,
          completedAt: null,
          retryCount: { increment: 1 },
        },
      });
      await applyPaymentTransition(tx, payment, 'PROCESSING', {
        operationType: 'CAPTURE',
        actorId: options.actor?.userId ?? null,
        actorType: options.actor?.role ?? null,
        correlationId: options.actor?.correlationId ?? null,
        reasonCode: 'CAPTURE_INITIATED',
        metadata: { attemptId: retried.id, finalPayableAmount: amountToString(fare.amount) },
        paymentAttemptId: retried.id,
        publishEvent: false,
      });
      return { attemptId: retried.id, captured: false, reasonCode: undefined };
    }

    const attemptNumber = (await tx.paymentAttempt.count({ where: { paymentId } })) + 1;
    const attempt = await tx.paymentAttempt.create({
      data: {
        paymentId: payment.id,
        attemptNumber,
        provider: payment.provider,
        paymentMethodId: payment.paymentMethodId,
        operationType: 'CAPTURE',
        amount: fare.amount,
        currency: payment.currency,
        status: 'INITIATED',
        idempotencyKey: captureKey,
      },
    });
    await applyPaymentTransition(tx, payment, 'PROCESSING', {
      operationType: 'CAPTURE',
      actorId: options.actor?.userId ?? null,
      actorType: options.actor?.role ?? null,
      correlationId: options.actor?.correlationId ?? null,
      reasonCode: 'CAPTURE_INITIATED',
      metadata: {
        attemptId: attempt.id,
        finalPayableAmount: amountToString(fare.amount),
        fareReference: fare.fareReference,
      },
      paymentAttemptId: attempt.id,
      publishEvent: false,
    });
    return { attemptId: attempt.id, captured: false, reasonCode: undefined };
  });

  if (result.attemptId) {
    await executeAttempt(paymentId, result.attemptId, options.actor);
  }
  const detail = await loadPaymentDetail(paymentId);
  return {
    payment: presentDetail(detail),
    captured: detail.status === 'CAPTURED' || detail.status === 'SUCCEEDED',
    reasonCode: result.reasonCode,
  };
};

export const retrievePaymentStatus = async (
  paymentId: string,
  options: { actor?: PaymentActor } = {},
): Promise<PaymentDetailView> => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: { id: true },
  });
  if (!payment) throw PaymentErrors.paymentNotFound();
  await reconcilePayment(paymentId, {
    operation: 'retrieve',
    trigger: 'RETRIEVE_STATUS',
    actorId: options.actor?.userId ?? null,
    correlationId: options.actor?.correlationId ?? null,
    recordMatched: false,
  });
  return presentDetail(await loadPaymentDetail(paymentId));
};

export const cancelPayment = async (
  paymentId: string,
  reason: string,
  options: { actor?: PaymentActor } = {},
): Promise<PaymentDetailView> => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { attempts: { select: { attemptNumber: true } } },
  });
  if (!payment) throw PaymentErrors.paymentNotFound();
  if (payment.status === 'CANCELLED') return presentDetail(await loadPaymentDetail(paymentId));
  if (
    payment.status === 'CAPTURED' ||
    payment.status === 'SUCCEEDED' ||
    payment.status === 'REFUND_PENDING' ||
    payment.status === 'PARTIALLY_REFUNDED' ||
    payment.status === 'REFUNDED'
  ) {
    throw PaymentErrors.alreadyPaid();
  }
  if (payment.status === 'DISPUTED') throw PaymentErrors.notRetryable();
  const gateway = getPaymentGateway(payment.provider);
  if (!gateway.capabilities.cancelPayment) {
    throw PaymentErrors.capabilityUnsupported('cancelPayment');
  }
  const attemptNumber =
    (payment.attempts.reduce((max, attempt) => Math.max(max, attempt.attemptNumber), 0) || 0) + 1;
  const idempotencyKey = `payment:${payment.id}:cancel`;
  const attempt = await prisma.paymentAttempt.upsert({
    where: { idempotencyKey },
    create: {
      paymentId: payment.id,
      attemptNumber,
      provider: payment.provider,
      paymentMethodId: payment.paymentMethodId,
      operationType: 'CANCEL',
      amount: payment.amount,
      currency: payment.currency,
      status: 'INITIATED',
      idempotencyKey,
    },
    update: {
      status: 'INITIATED',
      failureCode: null,
      failureMessage: null,
      completedAt: null,
    },
  });

  const result = await gateway.cancelPayment({
    paymentReference: payment.paymentReference,
    rideId: payment.rideId,
    customerId: payment.customerId,
    amount: amountToString(payment.amount),
    currency: payment.currency,
    method: payment.method,
    idempotencyKey,
    providerIntentId: payment.providerIntentId,
    providerSessionId: payment.providerSessionId,
    providerTransactionId: payment.transactionRef,
    correlationId: options.actor?.correlationId ?? null,
    reason,
  });
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await lockPaymentRow(tx, paymentId);
    const fresh = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const freshAttempt = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
    if (result.ok && isPaymentStatus(result.data.status)) {
      await tx.paymentAttempt.update({
        where: { id: freshAttempt.id },
        data: {
          status: 'CANCELLED',
          completedAt: now,
          failureCode: null,
          failureMessage: null,
          providerTransactionId:
            result.data.providerTransactionId ?? freshAttempt.providerTransactionId,
        },
      });
      await upsertAttemptTransaction(tx, fresh, freshAttempt, {
        status: 'CANCELLED',
        providerReference: result.data.providerTransactionId ?? null,
        completedAt: now,
      });
      if (fresh.status !== 'CANCELLED' && canTransitionPayment(fresh.status, 'CANCELLED')) {
        await applyPaymentTransition(tx, fresh, 'CANCELLED', {
          operationType: 'CANCEL',
          actorId: options.actor?.userId ?? null,
          actorType: options.actor?.role ?? null,
          correlationId: options.actor?.correlationId ?? null,
          reasonCode: 'CANCELLED',
          metadata: { attemptId: freshAttempt.id, reason },
          paymentAttemptId: freshAttempt.id,
        });
      }
    } else {
      const error = result.ok
        ? {
            code: 'INVALID_RESPONSE',
            message: 'Provider returned an invalid cancel response.',
            retryable: false,
          }
        : result.error;
      await tx.paymentAttempt.update({
        where: { id: freshAttempt.id },
        data: {
          status: 'FAILED',
          completedAt: now,
          failureCode: error.code,
          failureMessage: safeMessage(error.message),
          failureRetryable: error.retryable,
        },
      });
      await upsertAttemptTransaction(tx, fresh, freshAttempt, {
        status: 'FAILED',
        failureCode: error.code,
        completedAt: now,
      });
      await recordPaymentHistory(tx, {
        paymentId: fresh.id,
        paymentAttemptId: freshAttempt.id,
        previousStatus: fresh.status,
        newStatus: fresh.status,
        operationType: 'CANCEL',
        actorId: options.actor?.userId ?? null,
        reasonCode: error.code,
        amount: fresh.amount,
        currency: fresh.currency,
        metadata: { attemptId: freshAttempt.id, reason },
        correlationId: options.actor?.correlationId ?? null,
      });
      throw PaymentErrors.gatewayFailure(error.code, safeMessage(error.message));
    }
  });
  return presentDetail(await loadPaymentDetail(paymentId));
};

export const retryFailedAttempt = async (
  attemptId: string,
  actor?: PaymentActor,
  options: { now?: Date } = {},
): Promise<PaymentDetailView | null> => {
  const referenceNow = options.now ?? new Date();
  const started = await prisma.$transaction(async (tx) => {
    const attempt = await tx.paymentAttempt.findUnique({
      where: { id: attemptId },
      include: { payment: true },
    });
    if (!attempt) return null;
    if (attempt.status !== 'FAILED' || attempt.failureRetryable !== true) return null;
    if (attempt.retryCount >= config.payment.maxRetries) return null;
    if (attempt.nextRetryAt && attempt.nextRetryAt.getTime() > referenceNow.getTime()) return null;

    await lockPaymentRow(tx, attempt.paymentId);
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: attempt.paymentId } });
    const freshAttempt = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    if (freshAttempt.status !== 'FAILED' || freshAttempt.failureRetryable !== true) return null;
    if (freshAttempt.retryCount >= config.payment.maxRetries) return null;
    if (freshAttempt.nextRetryAt && freshAttempt.nextRetryAt.getTime() > referenceNow.getTime()) {
      return null;
    }
    if (freshAttempt.operationType === 'CAPTURE') {
      if (payment.status === 'EXPIRED') return null;
      if (payment.status !== 'AUTHORIZED' && payment.status !== 'PROCESSING') return null;
      if (
        payment.authorizationExpiresAt &&
        payment.authorizationExpiresAt.getTime() <= referenceNow.getTime()
      ) {
        return null;
      }
      if (payment.status === 'AUTHORIZED') {
        await applyPaymentTransition(tx, payment, 'PROCESSING', {
          operationType: 'RETRY',
          actorId: actor?.userId ?? null,
          actorType: actor?.role ?? null,
          correlationId: actor?.correlationId ?? null,
          reasonCode: 'CAPTURE_RETRY',
          metadata: { attemptId: freshAttempt.id },
          paymentAttemptId: freshAttempt.id,
          publishEvent: false,
        });
      }
    } else {
      if (payment.status !== 'FAILED' && payment.status !== 'EXPIRED') return null;
      if (payment.status === 'FAILED') {
        await applyPaymentTransition(tx, payment, 'INITIATED', {
          operationType: 'RETRY',
          actorId: actor?.userId ?? null,
          actorType: actor?.role ?? null,
          correlationId: actor?.correlationId ?? null,
          reasonCode: 'AUTOMATIC_RETRY',
          metadata: { attemptId: freshAttempt.id },
          paymentAttemptId: freshAttempt.id,
          eventName: PAYMENT_EVENT_NAMES.INITIATED,
          eventExtra: { attemptId: freshAttempt.id, retry: true },
          update: { failureCode: null, failureMessage: null },
        });
      }
    }

    await tx.paymentAttempt.update({
      where: { id: freshAttempt.id },
      data: {
        status: 'INITIATED',
        failureCode: null,
        failureMessage: null,
        failureRetryable: null,
        nextRetryAt: null,
        completedAt: null,
        retryCount: { increment: 1 },
      },
    });
    return { paymentId: freshAttempt.paymentId, attemptId: freshAttempt.id };
  });
  if (!started) return null;
  await executeAttempt(started.paymentId, started.attemptId, actor);
  PaymentMetrics.increment('automaticRetries');
  return presentDetail(await loadPaymentDetail(started.paymentId));
};

const captureForCompletedRide = async (rideId: string): Promise<void> => {
  const payment = await prisma.payment.findUnique({
    where: { rideId },
    select: {
      id: true,
      status: true,
      paymentType: true,
      attempts: { select: { id: true } },
    },
  });
  if (!payment) return;
  const systemActor: PaymentActor = {
    userId: null,
    role: 'SYSTEM',
    correlationId: `ride:${rideId}`,
  };

  if (payment.status === 'AUTHORIZED') {
    const outcome = await capturePayment(payment.id, { actor: systemActor });
    if (!outcome.captured) {
      logPayment('warn', {
        operation: 'capture:ride-completed',
        paymentId: payment.id,
        rideId,
        code: outcome.reasonCode ?? 'CAPTURE_NOT_COMPLETED',
      });
    }
    return;
  }

  if (
    payment.status === 'PENDING' &&
    payment.paymentType === 'IMMEDIATE' &&
    payment.attempts.length === 0
  ) {
    const gateway = getPaymentGateway(
      (
        await prisma.payment.findUnique({
          where: { id: payment.id },
          select: { provider: true },
        })
      )?.provider,
    );
    if (!gateway.capabilities.createPayment) return;
    const updated = await prisma.$transaction(async (tx) => {
      await lockPaymentRow(tx, payment.id);
      const fresh = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
      if (fresh.status !== 'PENDING') return false;
      const attemptCount = await tx.paymentAttempt.count({ where: { paymentId: payment.id } });
      if (attemptCount > 0) return false;
      if (!fresh.rideId) return false;
      const fare = await resolveAuthoritativeRideFare(tx, fresh.rideId);
      if (fare.currency !== fresh.currency) {
        await recordOpenDiscrepancy(tx, {
          paymentId: fresh.id,
          provider: fresh.provider,
          providerReference: fresh.transactionRef,
          internalStatus: fresh.status,
          providerStatus: null,
          internalAmount: fresh.amount,
          providerAmount: null,
          currency: fresh.currency,
          discrepancyType: 'CURRENCY_MISMATCH',
          resolutionNote: `Final fare currency ${fare.currency} differs from payment currency ${fresh.currency}.`,
        });
        return false;
      }
      await tx.payment.update({
        where: { id: fresh.id },
        data: {
          amount: fare.amount,
          fareReference: fare.fareReference ?? fresh.fareReference,
        },
      });
      return true;
    });
    if (updated) {
      await initiateAttempt(payment.id, { mode: 'initial', actor: systemActor });
    }
  }
};

export const handleRideCompletedEvent = async (rideId: string): Promise<void> => {
  await captureForCompletedRide(rideId);
};

export const handleFinalFareEvent = async (payload: Record<string, unknown>): Promise<void> => {
  const rideId = typeof payload.rideId === 'string' ? payload.rideId : null;
  if (!rideId) return;
  await captureForCompletedRide(rideId);
};

export const listMyPayments = async (
  userId: string,
  query: ListPaymentsQueryDto,
): Promise<{ payments: PaymentView[]; meta: ReturnType<typeof buildPaginationMeta> }> => {
  const customerId = await resolveCustomerId(userId);
  const where: Prisma.PaymentWhereInput = {
    customerId,
    ...(query.status ? { status: query.status } : {}),
    ...(query.rideId ? { rideId: query.rideId } : {}),
    ...(query.from || query.to
      ? {
          createdAt: {
            ...(query.from ? { gte: new Date(query.from) } : {}),
            ...(query.to ? { lte: new Date(query.to) } : {}),
          },
        }
      : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.payment.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      include: { attempts: { orderBy: { attemptNumber: 'desc' }, take: 1 } },
    }),
    prisma.payment.count({ where }),
  ]);
  return {
    payments: rows.map((row) => presentPayment(row, row.attempts)),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const assertPaymentAccess = async (
  userId: string,
  role: string | undefined,
  payment: PaymentAccessRow,
  operatorIdHeader: string | undefined,
): Promise<'CUSTOMER_FULL' | 'SCOPED_SUMMARY'> => {
  if (!role) throw PaymentErrors.accessDenied();
  if (role === 'CUSTOMER') {
    const customerId = await resolveCustomerId(userId);
    if (payment.customerId !== customerId) throw PaymentErrors.paymentNotFound();
    return 'CUSTOMER_FULL';
  }
  if (role === 'DRIVER') {
    const driver = await prisma.driverProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!driver || !payment.ride || payment.ride.driverProfileId !== driver.id) {
      throw PaymentErrors.accessDenied();
    }
    return 'SCOPED_SUMMARY';
  }
  if (role === 'TVDE_OPERATOR') {
    const operator = await prisma.tvdeOperator.findUnique({
      where: { userId },
      select: { id: true, status: true },
    });
    if (
      !operator ||
      operator.status !== 'APPROVED' ||
      !payment.ride ||
      payment.ride.operatorId !== operator.id
    ) {
      throw PaymentErrors.accessDenied();
    }
    return 'SCOPED_SUMMARY';
  }
  if (role === 'FLEET_MANAGER') {
    const requestedOperatorId = operatorIdHeader?.trim() || undefined;
    const memberships = await prisma.operatorMember.findMany({
      where: {
        userId,
        status: 'ACTIVE',
        ...(requestedOperatorId ? { tvdeOperatorId: requestedOperatorId } : {}),
      },
      select: {
        tvdeOperatorId: true,
        permissions: true,
        tvdeOperator: { select: { status: true } },
      },
      take: 2,
    });
    if (memberships.length === 0) throw PaymentErrors.accessDenied();
    if (memberships.length > 1) {
      throw PaymentErrors.accessDenied();
    }
    const membership = memberships[0];
    if (
      membership.tvdeOperator.status !== 'APPROVED' ||
      !payment.ride ||
      payment.ride.operatorId !== membership.tvdeOperatorId
    ) {
      throw PaymentErrors.accessDenied();
    }
    if (!membership.permissions.includes('DRIVER_VIEW')) {
      throw PaymentErrors.accessDenied();
    }
    return 'SCOPED_SUMMARY';
  }
  throw PaymentErrors.accessDenied();
};

export const getPaymentForViewer = async (
  userId: string,
  role: string | undefined,
  paymentId: string,
  options: { operatorIdHeader?: string; detail?: boolean } = {},
): Promise<{ payment: PaymentDetailView | Record<string, unknown>; scoped: boolean }> => {
  const payment = await loadPaymentAccess(paymentId);
  const access = await assertPaymentAccess(userId, role, payment, options.operatorIdHeader);
  if (access === 'CUSTOMER_FULL') {
    return { payment: presentDetail(payment), scoped: false };
  }
  return { payment: presentScopedPaymentSummary(payment), scoped: true };
};

export const getPaymentStatusForViewer = async (
  userId: string,
  role: string | undefined,
  paymentId: string,
  options: { operatorIdHeader?: string } = {},
): Promise<{ payment: PaymentView | Record<string, unknown>; scoped: boolean }> => {
  return getPaymentForViewer(userId, role, paymentId, options);
};

export const listAdminPayments = async (
  query: AdminListPaymentsQueryDto,
): Promise<{ payments: PaymentView[]; meta: ReturnType<typeof buildPaginationMeta> }> => {
  const where: Prisma.PaymentWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.rideId ? { rideId: query.rideId } : {}),
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.paymentReference
      ? { paymentReference: { equals: query.paymentReference, mode: 'insensitive' } }
      : {}),
    ...(query.provider ? { provider: query.provider } : {}),
    ...(query.from || query.to
      ? {
          createdAt: {
            ...(query.from ? { gte: new Date(query.from) } : {}),
            ...(query.to ? { lte: new Date(query.to) } : {}),
          },
        }
      : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.payment.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      include: { attempts: { orderBy: { attemptNumber: 'desc' }, take: 1 } },
    }),
    prisma.payment.count({ where }),
  ]);
  return {
    payments: rows.map((row) => presentPayment(row, row.attempts)),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

export const getAdminPaymentDetail = async (paymentId: string): Promise<PaymentDetailView> =>
  presentDetail(await loadPaymentDetail(paymentId));

export const getAdminPaymentHistory = async (
  paymentId: string,
  limit = 200,
): Promise<PaymentStatusHistoryView[]> => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: { id: true },
  });
  if (!payment) throw PaymentErrors.paymentNotFound();
  const rows = await prisma.paymentStatusHistory.findMany({
    where: { paymentId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  return rows.map(presentHistory);
};

export const listReconciliationRecords = async (
  query: ReconciliationListQueryDto,
): Promise<{
  records: PaymentReconciliationView[];
  meta: ReturnType<typeof buildPaginationMeta>;
}> => {
  const where: Prisma.PaymentReconciliationRecordWhereInput = {
    ...(query.paymentId ? { paymentId: query.paymentId } : {}),
    ...(query.status ? { reconciliationStatus: query.status } : {}),
    ...(query.discrepancyType ? { discrepancyType: query.discrepancyType } : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.paymentReconciliationRecord.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.paymentReconciliationRecord.count({ where }),
  ]);
  return {
    records: rows.map(presentReconciliation),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

export const listUnresolvedDiscrepancies = async (
  query: ReconciliationListQueryDto,
): Promise<{
  records: PaymentReconciliationView[];
  meta: ReturnType<typeof buildPaginationMeta>;
}> => {
  return listReconciliationRecords({
    ...query,
    status: query.status ?? 'DISCREPANCY',
  });
};

export const PaymentService = {
  createWalletTopUpPayment,
  recordWalletPayment,
  createPayment,
  initiatePayment,
  authorizePayment,
  capturePayment,
  retrievePaymentStatus,
  cancelPayment,
  retryPayment,
  reconcilePayment,
  refundPayment: PaymentRefundService.refundPayment,
  verifyWebhook: PaymentWebhookService.verifyWebhook,
  processWebhookEvent: PaymentWebhookService.processWebhookEvent,
  publishPaymentEvents,
  retryFailedAttempt,
  confirmPayment,
  handleRideCompletedEvent,
  handleFinalFareEvent,
  listMyPayments,
  getPaymentForViewer,
  getPaymentStatusForViewer,
  listAdminPayments,
  getAdminPaymentDetail,
  getAdminPaymentHistory,
  listReconciliationRecords,
  listUnresolvedDiscrepancies,
  presentPayment,
  presentDetail,
  presentScopedPaymentSummary,
  presentSavedMethod,
  presentReconciliation,
  presentHistory,
  presentRefund,
};

export { loadPaymentDetail };
