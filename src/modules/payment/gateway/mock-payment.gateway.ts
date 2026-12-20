import crypto from 'node:crypto';
import type { PaymentStatus } from '@prisma/client';
import { config } from '../../../config';
import {
  PAYMENT_MOCK_WEBHOOK_HEADER,
  PAYMENT_MOCK_WEBHOOK_TIMESTAMP_HEADER,
} from '../payment.constant';
import { mockWebhookPayloadSchema } from '../payment.validation';
import { normalizeWebhookEventType } from '../payment.util';
import {
  gatewayErr,
  gatewayOk,
  mapProviderStatus,
  type GatewayCancelRequest,
  type GatewayCaptureRequest,
  type GatewayDeactivateMethodRequest,
  type GatewayDeactivateMethodResult,
  type GatewayPaymentMethodResult,
  type GatewayPaymentRequest,
  type GatewayPaymentResult,
  type GatewayPaymentSnapshot,
  type GatewayRefundRequest,
  type GatewayRefundResult,
  type GatewayRefundSnapshot,
  type GatewayResult,
  type GatewayRetrieveRequest,
  type GatewayTokenizeRequest,
  type GatewayTransactionSnapshot,
  type GatewayWebhookEvent,
  type GatewayWebhookInput,
  type GatewayWebhookVerification,
  type PaymentGateway,
  type PaymentGatewayCapabilities,
  type PaymentGatewayInfo,
} from './payment.gateway';

type MockOperation =
  | 'createPayment'
  | 'authorizePayment'
  | 'capturePayment'
  | 'cancelPayment'
  | 'refundPayment'
  | 'retrievePayment'
  | 'reconcilePayment'
  | 'verifyWebhook'
  | 'tokenizePaymentMethod'
  | 'retrievePaymentMethod'
  | 'deactivatePaymentMethod';

interface MockProviderPayment {
  paymentReference: string;
  status: PaymentStatus;
  providerStatus: string;
  providerTransactionId: string | null;
  providerSessionId: string | null;
  providerIntentId: string | null;
  amount: string;
  currency: string;
  authorizedAmount: string | null;
  capturedAmount: string | null;
  expiresAt: string | null;
  refunds: Map<string, GatewayRefundSnapshot>;
  transactions: GatewayTransactionSnapshot[];
}

interface MockCall {
  operation: MockOperation;
  input: unknown;
  at: string;
}

const ALL_CAPABILITIES: PaymentGatewayCapabilities = {
  createPayment: true,
  authorizePayment: true,
  capturePayment: true,
  cancelPayment: true,
  refundPayment: true,
  partialRefund: true,
  retrievePayment: true,
  reconcilePayment: true,
  tokenizePaymentMethod: true,
  retrievePaymentMethod: true,
  deactivatePaymentMethod: true,
  webhookVerification: true,
};

const copyResult = <T>(result: GatewayResult<T>): GatewayResult<T> =>
  JSON.parse(JSON.stringify(result)) as GatewayResult<T>;

let globalSequence = 0;
let globalRefundSequence = 0;
let globalMethodSequence = 0;

/**
 * Deterministic in-memory payment gateway for automated tests and local simulation.
 * Makes no network calls, stores no real card data and supports scripted responses per operation.
 */
export class MockPaymentGateway implements PaymentGateway {
  readonly provider = 'MOCK';
  readonly capabilities: PaymentGatewayCapabilities = { ...ALL_CAPABILITIES };

  private readonly queues = new Map<MockOperation, unknown[]>();
  private readonly providerPayments = new Map<string, MockProviderPayment>();
  private readonly idempotentResults = new Map<string, GatewayResult<unknown>>();
  private readonly calls: MockCall[] = [];

  getInfo(): PaymentGatewayInfo {
    return {
      provider: this.provider,
      environment: config.env,
      merchantAccountReference: 'mock-merchant',
      supportedCurrencies: config.payment.supportedCurrencies,
      supportedPaymentMethods: ['CARD', 'SAVED_CARD', 'CREDIT_CARD', 'DEBIT_CARD'],
      capabilities: { ...this.capabilities },
      webhookConfigured: true,
      timeoutMs: 5_000,
      maxRetries: config.payment.maxRetries,
    };
  }

  reset(): void {
    this.queues.clear();
    this.providerPayments.clear();
    this.idempotentResults.clear();
    this.calls.length = 0;
  }

  queueResponse<T>(
    operation: MockOperation,
    result: GatewayResult<T> | GatewayWebhookVerification,
  ): void {
    const queue = this.queues.get(operation) ?? [];
    queue.push(result);
    this.queues.set(operation, queue);
  }

  clearQueues(): void {
    this.queues.clear();
  }

  getCalls(operation?: MockOperation): MockCall[] {
    return operation ? this.calls.filter((call) => call.operation === operation) : [...this.calls];
  }

  getProviderPayment(paymentReference: string): MockProviderPayment | undefined {
    return this.providerPayments.get(paymentReference);
  }

  setProviderPayment(
    paymentReference: string,
    patch: Partial<Omit<MockProviderPayment, 'paymentReference' | 'refunds'>> & {
      refunds?: GatewayRefundSnapshot[];
      transactions?: GatewayTransactionSnapshot[];
    },
  ): void {
    const existing =
      this.providerPayments.get(paymentReference) ?? this.blankPayment(paymentReference);
    const next: MockProviderPayment = {
      ...existing,
      ...patch,
      paymentReference,
      refunds: existing.refunds,
      transactions: patch.transactions ?? existing.transactions,
    };
    if (patch.refunds) {
      next.refunds = new Map(patch.refunds.map((refund) => [refund.providerRefundId, refund]));
    }
    this.providerPayments.set(paymentReference, next);
  }

  signWebhook(rawBody: Buffer | string, timestamp?: string | number): string {
    const secret = config.payment.mockWebhookSecret;
    if (!secret) {
      throw new Error('PAYMENT_MOCK_WEBHOOK_SECRET is not set; the mock webhook cannot be signed.');
    }
    const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
    const payload = timestamp !== undefined ? `${timestamp}.${body}` : body;
    return crypto.createHmac('sha256', secret).update(payload).digest('hex');
  }

  buildWebhookEventPayload(fields: {
    providerEventId: string;
    eventType: string;
    paymentReference?: string;
    amount?: string | number;
    currency?: string;
    status?: string;
    providerTransactionId?: string;
    providerRefundId?: string;
    refundReference?: string;
    occurredAt?: string;
  }): Record<string, unknown> {
    return {
      providerEventId: fields.providerEventId,
      eventType: fields.eventType,
      ...(fields.paymentReference ? { paymentReference: fields.paymentReference } : {}),
      ...(fields.providerTransactionId
        ? { providerTransactionId: fields.providerTransactionId }
        : {}),
      ...(fields.providerRefundId ? { providerRefundId: fields.providerRefundId } : {}),
      ...(fields.refundReference ? { refundReference: fields.refundReference } : {}),
      ...(fields.amount !== undefined ? { amount: fields.amount } : {}),
      ...(fields.currency ? { currency: fields.currency } : {}),
      ...(fields.status ? { status: fields.status } : {}),
      ...(fields.occurredAt ? { occurredAt: fields.occurredAt } : {}),
    };
  }

  private blankPayment(paymentReference: string): MockProviderPayment {
    return {
      paymentReference,
      status: 'PENDING',
      providerStatus: 'PENDING',
      providerTransactionId: null,
      providerSessionId: null,
      providerIntentId: null,
      amount: '0.00',
      currency: 'EUR',
      authorizedAmount: null,
      capturedAmount: null,
      expiresAt: null,
      refunds: new Map(),
      transactions: [],
    };
  }

  private nextRef(prefix: string): string {
    globalSequence += 1;
    return `${prefix}_${String(globalSequence).padStart(6, '0')}_${crypto
      .randomBytes(2)
      .toString('hex')}`;
  }

  private popQueued<T>(
    operation: MockOperation,
  ): GatewayResult<T> | GatewayWebhookVerification | undefined {
    const queue = this.queues.get(operation);
    if (!queue || queue.length === 0) return undefined;
    return queue.shift() as GatewayResult<T> | GatewayWebhookVerification;
  }

  private recordCall(operation: MockOperation, input: unknown): void {
    this.calls.push({ operation, input, at: new Date().toISOString() });
  }

  private markStateFromResult(
    paymentReference: string,
    input: { amount: string; currency: string },
    data: GatewayPaymentResult,
  ): void {
    const state =
      this.providerPayments.get(paymentReference) ?? this.blankPayment(paymentReference);
    state.status = data.status;
    state.providerStatus = data.providerStatus;
    state.amount = data.amount ?? input.amount ?? state.amount;
    state.currency = data.currency ?? input.currency ?? state.currency;
    if (data.providerTransactionId !== undefined)
      state.providerTransactionId = data.providerTransactionId;
    if (data.providerSessionId !== undefined) state.providerSessionId = data.providerSessionId;
    if (data.providerIntentId !== undefined) state.providerIntentId = data.providerIntentId;
    if (data.expiresAt !== undefined) state.expiresAt = data.expiresAt;
    if (data.authorizedAmount) state.authorizedAmount = data.authorizedAmount;
    if (data.capturedAmount) state.capturedAmount = data.capturedAmount;
    if (data.providerTransactionId) {
      state.transactions.push({
        providerReference: data.providerTransactionId,
        operationType:
          data.status === 'AUTHORIZED'
            ? 'AUTHORIZE'
            : data.status === 'CAPTURED'
              ? 'CAPTURE'
              : 'INITIATE',
        status: data.status,
        providerStatus: data.providerStatus,
        amount: data.amount ?? input.amount,
        currency: data.currency ?? input.currency,
      });
    }
    this.providerPayments.set(paymentReference, state);
  }

  private paymentOperation<T extends GatewayPaymentRequest>(
    operation: MockOperation,
    input: T,
    buildDefault: () => GatewayResult<GatewayPaymentResult>,
  ): Promise<GatewayResult<GatewayPaymentResult>> {
    this.recordCall(operation, input);
    const idempotencyKey = `${operation}:${input.idempotencyKey}`;
    const earlier = this.idempotentResults.get(idempotencyKey);
    if (earlier) return Promise.resolve(copyResult(earlier as GatewayResult<GatewayPaymentResult>));

    const queued = this.popQueued<GatewayPaymentResult>(operation) as
      GatewayResult<GatewayPaymentResult> | undefined;
    const result = queued ?? buildDefault();
    if (result.ok) {
      this.markStateFromResult(input.paymentReference, input, result.data);
      this.idempotentResults.set(idempotencyKey, copyResult(result));
    }
    return Promise.resolve(copyResult(result));
  }

  createPayment(input: GatewayPaymentRequest): Promise<GatewayResult<GatewayPaymentResult>> {
    return this.paymentOperation('createPayment', input, () => {
      const providerTransactionId = this.nextRef('mock_txn');
      const data: GatewayPaymentResult = {
        providerStatus: 'SUCCEEDED',
        status: 'SUCCEEDED',
        providerTransactionId,
        providerSessionId: this.nextRef('mock_sess'),
        providerIntentId: this.nextRef('mock_intent'),
        amount: input.amount,
        currency: input.currency,
        authorizedAmount: input.amount,
        capturedAmount: input.amount,
      };
      const state = this.providerPayments.get(input.paymentReference);
      if (state) {
        state.capturedAmount = input.amount;
        state.authorizedAmount = input.amount;
      }
      return gatewayOk(data);
    });
  }

  authorizePayment(input: GatewayPaymentRequest): Promise<GatewayResult<GatewayPaymentResult>> {
    return this.paymentOperation('authorizePayment', input, () => {
      const expiresAt = new Date(
        Date.now() + config.payment.authorizationTtlMinutes * 60_000,
      ).toISOString();
      const data: GatewayPaymentResult = {
        providerStatus: 'AUTHORIZED',
        status: 'AUTHORIZED',
        providerTransactionId: this.nextRef('mock_auth'),
        providerSessionId: this.nextRef('mock_sess'),
        providerIntentId: this.nextRef('mock_intent'),
        authorizedAmount: input.amount,
        amount: input.amount,
        currency: input.currency,
        expiresAt,
      };
      const state =
        this.providerPayments.get(input.paymentReference) ??
        this.blankPayment(input.paymentReference);
      state.authorizedAmount = input.amount;
      this.providerPayments.set(input.paymentReference, state);
      return gatewayOk(data);
    });
  }

  capturePayment(input: GatewayCaptureRequest): Promise<GatewayResult<GatewayPaymentResult>> {
    return this.paymentOperation('capturePayment', input, () => {
      const state = this.providerPayments.get(input.paymentReference);
      if (state && state.status === 'EXPIRED') {
        return gatewayErr('AUTHORIZATION_EXPIRED', 'Authorization has expired.', {
          retryable: false,
        });
      }
      const data: GatewayPaymentResult = {
        providerStatus: 'CAPTURED',
        status: 'CAPTURED',
        providerTransactionId: this.nextRef('mock_capture'),
        capturedAmount: input.amount,
        amount: input.amount,
        currency: input.currency,
      };
      if (state) {
        state.capturedAmount = input.amount;
        state.status = 'CAPTURED';
        state.providerStatus = 'CAPTURED';
      }
      return gatewayOk(data);
    });
  }

  cancelPayment(input: GatewayCancelRequest): Promise<GatewayResult<GatewayPaymentResult>> {
    return this.paymentOperation('cancelPayment', input, () => {
      const state = this.providerPayments.get(input.paymentReference);
      if (state) {
        state.status = 'CANCELLED';
        state.providerStatus = 'CANCELLED';
      }
      return gatewayOk({
        providerStatus: 'CANCELLED',
        status: 'CANCELLED',
        providerTransactionId: this.nextRef('mock_cancel'),
        amount: input.amount,
        currency: input.currency,
      });
    });
  }

  refundPayment(input: GatewayRefundRequest): Promise<GatewayResult<GatewayRefundResult>> {
    this.recordCall('refundPayment', input);
    const idempotencyKey = `refundPayment:${input.idempotencyKey}`;
    const earlier = this.idempotentResults.get(idempotencyKey);
    if (earlier) return Promise.resolve(copyResult(earlier as GatewayResult<GatewayRefundResult>));

    const queued = this.popQueued<GatewayRefundResult>('refundPayment') as
      GatewayResult<GatewayRefundResult> | undefined;
    let result: GatewayResult<GatewayRefundResult>;
    if (queued) {
      result = queued;
    } else {
      globalRefundSequence += 1;
      const providerRefundId =
        input.providerRefundId ??
        `mock_refund_${String(globalRefundSequence).padStart(6, '0')}_${crypto
          .randomBytes(2)
          .toString('hex')}`;
      result = gatewayOk({
        providerRefundId,
        providerStatus: 'SUCCEEDED',
        status: 'SUCCEEDED',
        amount: input.amount,
        currency: input.currency,
      });
    }
    if (result.ok) {
      globalRefundSequence += 1;
      const providerRefundId =
        result.data.providerRefundId ??
        `mock_refund_${String(globalRefundSequence).padStart(6, '0')}_${crypto
          .randomBytes(2)
          .toString('hex')}`;
      const state =
        this.providerPayments.get(input.paymentReference) ??
        this.blankPayment(input.paymentReference);
      state.refunds.set(providerRefundId, {
        providerRefundId,
        status: result.data.status,
        providerStatus: result.data.providerStatus,
        amount: result.data.amount ?? input.amount,
        currency: result.data.currency ?? input.currency,
      });
      this.providerPayments.set(input.paymentReference, state);
      this.idempotentResults.set(idempotencyKey, copyResult(result));
    }
    return Promise.resolve(copyResult(result));
  }

  private snapshotFor(input: GatewayRetrieveRequest): GatewayResult<GatewayPaymentSnapshot> {
    const state = this.providerPayments.get(input.paymentReference);
    if (!state) {
      return gatewayErr('INVALID_RESPONSE', 'Payment not found at provider.', { retryable: false });
    }
    return gatewayOk({
      status: state.status,
      providerStatus: state.providerStatus,
      providerTransactionId: state.providerTransactionId,
      providerSessionId: state.providerSessionId,
      providerIntentId: state.providerIntentId,
      amount: state.amount,
      authorizedAmount: state.authorizedAmount,
      capturedAmount: state.capturedAmount,
      currency: state.currency,
      refunds: [...state.refunds.values()].map((refund) => ({ ...refund })),
      transactions: state.transactions.map((tx) => ({ ...tx })),
    });
  }

  retrievePayment(input: GatewayRetrieveRequest): Promise<GatewayResult<GatewayPaymentSnapshot>> {
    this.recordCall('retrievePayment', input);
    const queued = this.popQueued<GatewayPaymentSnapshot>('retrievePayment') as
      GatewayResult<GatewayPaymentSnapshot> | undefined;
    if (queued) return Promise.resolve(copyResult(queued));
    return Promise.resolve(this.snapshotFor(input));
  }

  reconcilePayment(input: GatewayRetrieveRequest): Promise<GatewayResult<GatewayPaymentSnapshot>> {
    this.recordCall('reconcilePayment', input);
    const queued = this.popQueued<GatewayPaymentSnapshot>('reconcilePayment') as
      GatewayResult<GatewayPaymentSnapshot> | undefined;
    if (queued) return Promise.resolve(copyResult(queued));
    return Promise.resolve(this.snapshotFor(input));
  }

  async verifyWebhook(input: GatewayWebhookInput): Promise<GatewayWebhookVerification> {
    await Promise.resolve();
    this.recordCall('verifyWebhook', { headers: input.headers, bytes: input.rawBody.length });
    const queued = this.popQueued<GatewayWebhookEvent>('verifyWebhook') as
      GatewayWebhookVerification | undefined;
    if (queued) return queued;

    // Fail closed: with no secret configured (or in production) nothing can be verified.
    if (config.isProduction || !config.payment.mockWebhookSecret) {
      return {
        ok: false,
        error: {
          code: 'CAPABILITY_UNSUPPORTED',
          message: 'Mock webhook verification is not configured.',
          retryable: false,
        },
      };
    }
    const headerValue = input.headers[PAYMENT_MOCK_WEBHOOK_HEADER];
    const signature = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    if (!signature) {
      return {
        ok: false,
        error: {
          code: 'INVALID_SIGNATURE',
          message: 'Missing webhook signature.',
          retryable: false,
        },
      };
    }
    const timestampHeader = input.headers[PAYMENT_MOCK_WEBHOOK_TIMESTAMP_HEADER];
    const timestampValue = Array.isArray(timestampHeader) ? timestampHeader[0] : timestampHeader;
    if (timestampValue) {
      const timestampMs =
        Number(timestampValue) > 1e12 ? Number(timestampValue) : Number(timestampValue) * 1_000;
      if (!Number.isFinite(timestampMs)) {
        return {
          ok: false,
          error: {
            code: 'INVALID_SIGNATURE',
            message: 'Invalid webhook timestamp.',
            retryable: false,
          },
        };
      }
      if (Math.abs(Date.now() - timestampMs) > config.payment.webhookToleranceSeconds * 1_000) {
        return {
          ok: false,
          error: {
            code: 'INVALID_SIGNATURE',
            message: 'Webhook timestamp outside tolerance.',
            retryable: false,
          },
        };
      }
    }
    const expected = this.signWebhook(input.rawBody, timestampValue);
    const expectedBuffer = Buffer.from(expected);
    const providedBuffer = Buffer.from(signature);
    if (
      expectedBuffer.length !== providedBuffer.length ||
      !crypto.timingSafeEqual(expectedBuffer, providedBuffer)
    ) {
      return {
        ok: false,
        error: {
          code: 'INVALID_SIGNATURE',
          message: 'Webhook signature mismatch.',
          retryable: false,
        },
      };
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(input.rawBody.toString('utf8'));
    } catch {
      return {
        ok: false,
        error: {
          code: 'INVALID_PAYLOAD',
          message: 'Webhook body is not valid JSON.',
          retryable: false,
        },
      };
    }
    const parsed = mockWebhookPayloadSchema.safeParse(parsedBody);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: 'INVALID_PAYLOAD',
          message: 'Webhook payload is invalid.',
          retryable: false,
        },
      };
    }
    const body = parsed.data;
    const event: GatewayWebhookEvent = {
      providerEventId: body.providerEventId,
      eventType: normalizeWebhookEventType(body.eventType),
      paymentReference: body.paymentReference ?? null,
      providerTransactionId: body.providerTransactionId ?? null,
      providerSessionId: body.providerSessionId ?? null,
      providerRefundId: body.providerRefundId ?? null,
      refundReference: body.refundReference ?? null,
      amount: body.amount !== undefined ? String(body.amount) : null,
      currency: body.currency ? body.currency.toUpperCase() : null,
      status: body.status ?? null,
      occurredAt: body.occurredAt ?? null,
      payload: body,
    };
    return { ok: true, event };
  }

  tokenizePaymentMethod(
    input: GatewayTokenizeRequest,
  ): Promise<GatewayResult<GatewayPaymentMethodResult>> {
    this.recordCall('tokenizePaymentMethod', input);
    const queued = this.popQueued<GatewayPaymentMethodResult>('tokenizePaymentMethod') as
      GatewayResult<GatewayPaymentMethodResult> | undefined;
    if (queued) return Promise.resolve(copyResult(queued));
    globalMethodSequence += 1;
    return Promise.resolve(
      gatewayOk({
        providerMethodId: `mock_pm_${String(globalMethodSequence).padStart(6, '0')}`,
        type: 'CARD',
        brand: 'VISA',
        lastFourDigits: '4242',
        expiryMonth: 12,
        expiryYear: new Date().getFullYear() + 2,
        status: 'ACTIVE',
      }),
    );
  }

  retrievePaymentMethod(input: {
    providerMethodId: string;
  }): Promise<GatewayResult<GatewayPaymentMethodResult>> {
    this.recordCall('retrievePaymentMethod', input);
    const queued = this.popQueued<GatewayPaymentMethodResult>('retrievePaymentMethod') as
      GatewayResult<GatewayPaymentMethodResult> | undefined;
    if (queued) return Promise.resolve(copyResult(queued));
    if (!input.providerMethodId.trim()) {
      return Promise.resolve(
        gatewayErr('INVALID_PAYMENT_METHOD', 'Invalid payment method reference.', {
          retryable: false,
        }),
      );
    }
    return Promise.resolve(
      gatewayOk({
        providerMethodId: input.providerMethodId,
        type: 'CARD',
        brand: 'VISA',
        lastFourDigits: '4242',
        expiryMonth: 12,
        expiryYear: new Date().getFullYear() + 2,
        status: 'ACTIVE',
      }),
    );
  }

  deactivatePaymentMethod(
    input: GatewayDeactivateMethodRequest,
  ): Promise<GatewayResult<GatewayDeactivateMethodResult>> {
    this.recordCall('deactivatePaymentMethod', input);
    const queued = this.popQueued<GatewayDeactivateMethodResult>('deactivatePaymentMethod') as
      GatewayResult<GatewayDeactivateMethodResult> | undefined;
    if (queued) return Promise.resolve(copyResult(queued));
    return Promise.resolve(
      gatewayOk({ deactivated: true, providerMethodId: input.providerMethodId }),
    );
  }

  mapProviderStatus(providerStatus: string): PaymentStatus {
    return mapProviderStatus(providerStatus);
  }
}

export const mockPaymentGateway = new MockPaymentGateway();
