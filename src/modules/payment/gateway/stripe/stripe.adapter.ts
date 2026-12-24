import Stripe from 'stripe';
import type { PaymentRefundStatus, PaymentStatus } from '@prisma/client';
import { config } from '../../../../config';
import { callProvider, isOutageError } from '../../../../infrastructure/providers/provider.client';
import {
  gatewayErr,
  gatewayOk,
  mapProviderStatus,
  type GatewayCancelRequest,
  type GatewayCaptureRequest,
  type GatewayClientSecret,
  type GatewayDeactivateMethodRequest,
  type GatewayDeactivateMethodResult,
  type GatewayError,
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
} from '../payment.gateway';

type StripeClient = ReturnType<typeof Stripe>;

const PROVIDER = 'STRIPE';
/** Cards only. Stripe rejects this parameter together with `automatic_payment_methods`. */
const CARD_ONLY = {
  allowed_payment_method_types: ['card' as const],
};
const TIMEOUT_MS = 20_000;
const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'JPY',
  'KMF',
  'KRW',
  'MGA',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);

const CAPABILITIES: PaymentGatewayCapabilities = {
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

const normalizeCurrency = (currency: string | null | undefined): string =>
  (currency ?? '').trim().toUpperCase();

const minorUnitFactor = (currency: string): number =>
  ZERO_DECIMAL_CURRENCIES.has(normalizeCurrency(currency)) ? 1 : 100;

const toMinorUnits = (amount: string, currency: string): number | null => {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (!match) return null;
  const whole = Number(match[1]);
  const fraction = (match[2] ?? '').padEnd(2, '0');
  const factor = minorUnitFactor(currency);
  if (factor === 1 && fraction !== '00') return null;
  const minor = factor === 1 ? whole : whole * 100 + Number(fraction);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
};

const fromMinorUnits = (amount: number, currency: string): string => {
  if (!Number.isFinite(amount)) return '0.00';
  if (minorUnitFactor(currency) === 1) return String(Math.trunc(amount));
  return (amount / 100).toFixed(2);
};

const expandableId = (value: unknown): string | null => {
  if (typeof value === 'string' && value.length > 0) return value;
  if (value && typeof value === 'object') {
    const id = (value as { id?: unknown }).id;
    if (typeof id === 'string' && id.length > 0) return id;
  }
  return null;
};

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

const readString = (value: Record<string, unknown>, key: string): string | null => {
  const raw = value[key];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
};

const readNumber = (value: Record<string, unknown>, key: string): number | null => {
  const raw = value[key];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
};

const metadataString = (metadata: Record<string, unknown>, key: string): string | null => {
  const raw = metadata[key];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
};

const mapRefundStatus = (status: string | null): PaymentRefundStatus => {
  switch ((status ?? '').toLowerCase()) {
    case 'succeeded':
      return 'SUCCEEDED';
    case 'failed':
      return 'FAILED';
    case 'canceled':
    case 'cancelled':
      return 'CANCELLED';
    case 'pending':
      return 'PENDING';
    default:
      return 'PROCESSING';
  }
};

const refundEventType = (status: string | null): string => {
  const mapped = mapRefundStatus(status);
  if (mapped === 'SUCCEEDED') return 'refund.succeeded';
  if (mapped === 'FAILED') return 'refund.failed';
  if (mapped === 'CANCELLED') return 'refund.cancelled';
  if (mapped === 'PENDING') return 'refund.pending';
  return 'refund.processing';
};

const mapIntentStatus = (
  intent: Stripe.PaymentIntent,
  options: { capture?: boolean } = {},
): PaymentStatus => {
  if (options.capture && intent.status === 'succeeded') return 'CAPTURED';
  switch (intent.status) {
    case 'succeeded':
      return intent.capture_method === 'manual' ? 'CAPTURED' : 'SUCCEEDED';
    case 'requires_capture':
      return 'AUTHORIZED';
    case 'requires_action':
    case 'requires_confirmation':
      return 'REQUIRES_ACTION';
    case 'processing':
      return 'PROCESSING';
    case 'canceled':
      // `abandoned` is only used by expireIntent: the payment session ran out.
      return intent.cancellation_reason === 'abandoned' ? 'EXPIRED' : 'CANCELLED';
    case 'requires_payment_method':
      // Waiting for the app to supply a card. A rejected server-side confirmation is FAILED
      // instead; see mapIntentResult.
      return 'REQUIRES_ACTION';
    default:
      return 'PROCESSING';
  }
};

type IntentError =
  | {
      code?: string | null;
      decline_code?: string | null;
      message?: string | null;
    }
  | null
  | undefined;

const lastFailureOf = (value: unknown): { code: string; message: string } | null => {
  const error = value as IntentError;
  if (!error) return null;
  return {
    code: (error.code ?? 'PAYMENT_FAILED').toUpperCase(),
    message: error.message ?? 'The payment method was rejected.',
  };
};

const mapIntentResult = (
  intent: Stripe.PaymentIntent,
  options: { capture?: boolean; serverConfirmed?: boolean } = {},
): GatewayPaymentResult => {
  const currency = normalizeCurrency(intent.currency);
  const declined = Boolean(options.serverConfirmed) && intent.status === 'requires_payment_method';
  const status = declined ? 'FAILED' : mapIntentStatus(intent, options);
  const lastError = intent.last_payment_error as IntentError;
  const redirectUrl = intent.next_action?.redirect_to_url?.url ?? null;
  const amountMinor =
    status === 'CAPTURED' || status === 'SUCCEEDED'
      ? intent.amount_received > 0
        ? intent.amount_received
        : intent.amount
      : intent.amount;
  const result: GatewayPaymentResult = {
    providerStatus: intent.status,
    status,
    providerTransactionId: intent.id,
    providerIntentId: intent.id,
    providerSessionId: null,
    hostedPaymentUrl: redirectUrl,
    expiresAt: null,
    requiredAction:
      intent.status === 'requires_action'
        ? (intent.next_action?.type ?? 'AUTHENTICATE')
        : status === 'REQUIRES_ACTION'
          ? 'CONFIRM_PAYMENT'
          : null,
    authorizedAmount:
      intent.amount_capturable > 0 ? fromMinorUnits(intent.amount_capturable, currency) : null,
    capturedAmount:
      intent.amount_received > 0 ? fromMinorUnits(intent.amount_received, currency) : null,
    amount: fromMinorUnits(amountMinor, currency),
    currency,
  };
  if (declined) {
    result.metadata = {
      failureCode: (lastError?.code ?? 'PAYMENT_FAILED').toUpperCase(),
      failureMessage: lastError?.message ?? 'The payment method was rejected.',
      retryable: lastError?.decline_code === 'processing_error',
    };
  }
  return result;
};

const mapRefundResult = (
  refund: Stripe.Refund,
  fallbackAmount: string,
  fallbackCurrency: string,
): GatewayRefundResult => {
  const currency = normalizeCurrency(refund.currency) || normalizeCurrency(fallbackCurrency);
  const status = mapRefundStatus(refund.status);
  const result: GatewayRefundResult = {
    providerRefundId: refund.id,
    providerStatus: refund.status ?? 'unknown',
    status,
    amount: refund.amount > 0 ? fromMinorUnits(refund.amount, currency) : fallbackAmount,
    currency,
  };
  if (status === 'FAILED') {
    result.failureCode = refund.failure_reason ?? 'REFUND_FAILED';
  }
  return result;
};

const isNotAttachedError = (error: unknown): boolean => {
  const record = asRecord(error);
  const message = typeof record.message === 'string' ? record.message.toLowerCase() : '';
  const code = typeof record.code === 'string' ? record.code : '';
  return (
    code === 'resource_missing' ||
    message.includes('not attached to a customer') ||
    message.includes('does not have a customer')
  );
};

const isStripeOutage = (error: unknown): boolean =>
  ['StripeConnectionError', 'StripeTimeoutError', 'StripeAPIError'].includes(
    String(asRecord(error).type),
  ) || isOutageError(error);

const mapStripeError = (error: unknown, operation: string): GatewayError => {
  const record = asRecord(error);
  const raw = asRecord(record.raw);
  const type = typeof record.type === 'string' ? record.type : '';
  const rawCode =
    typeof record.code === 'string'
      ? record.code
      : typeof raw.code === 'string'
        ? raw.code
        : undefined;
  const rawDecline =
    typeof record.decline_code === 'string'
      ? record.decline_code
      : typeof raw.decline_code === 'string'
        ? raw.decline_code
        : undefined;
  const statusCode = typeof record.statusCode === 'number' ? record.statusCode : undefined;
  const message =
    typeof record.message === 'string' && record.message.trim().length > 0
      ? record.message
      : 'Stripe request failed.';
  const providerCode = rawCode ?? rawDecline;
  const intentId = expandableId(record.payment_intent) ?? expandableId(raw.payment_intent);

  const build = (code: string, finalMessage: string, retryable: boolean): GatewayError => {
    const result: GatewayError = { code, message: finalMessage, retryable, operation };
    if (providerCode) result.providerCode = providerCode;
    if (intentId) result.providerIntentId = intentId;
    return result;
  };

  if (type === 'StripeCardError') {
    const retryable =
      rawDecline === 'processing_error' ||
      rawDecline === 'try_again_later' ||
      rawCode === 'processing_error' ||
      rawCode === 'try_again_later';
    return build((rawCode ?? rawDecline ?? 'PAYMENT_DECLINED').toUpperCase(), message, retryable);
  }
  if (
    type === 'StripeConnectionError' ||
    type === 'StripeTimeoutError' ||
    /timeout|timed out/i.test(message)
  ) {
    return build('TIMEOUT', message, false);
  }
  if (type === 'StripeRateLimitError') {
    return build('PROVIDER_RATE_LIMITED', message, true);
  }
  if (type === 'StripeAPIError' || (statusCode !== undefined && statusCode >= 500)) {
    return build('PROCESSING_UNCERTAIN', message, false);
  }
  if (type === 'StripeAuthenticationError' || type === 'StripePermissionError') {
    return build('PROVIDER_UNAVAILABLE', 'Stripe is not configured correctly.', false);
  }
  if (type === 'StripeInvalidRequestError') {
    return build('INVALID_REQUEST', message, false);
  }
  if (type === 'StripeIdempotencyError') {
    return build('IDEMPOTENCY_ERROR', message, false);
  }
  return build(rawCode ? rawCode.toUpperCase() : 'PROVIDER_ERROR', message, false);
};

const stripeEventToGatewayEvent = (event: Stripe.Event): GatewayWebhookEvent => {
  const object = asRecord(event.data?.object);
  const metadata = asRecord(object.metadata);
  const occurredAt =
    typeof event.created === 'number' ? new Date(event.created * 1_000).toISOString() : null;
  const base = {
    providerEventId: event.id,
    occurredAt,
    payload: event as unknown as Record<string, unknown>,
  };
  const currency = normalizeCurrency(readString(object, 'currency'));
  const amountFromMinor = (minor: number | null): string | null =>
    minor !== null ? fromMinorUnits(minor, currency || 'EUR') : null;

  switch (event.type) {
    case 'payment_intent.succeeded': {
      const received = readNumber(object, 'amount_received');
      const total = readNumber(object, 'amount');
      const manual = readString(object, 'capture_method') === 'manual';
      return {
        ...base,
        eventType: manual ? 'payment.captured' : 'payment.succeeded',
        paymentReference: metadataString(metadata, 'paymentReference'),
        providerTransactionId: readString(object, 'id'),
        amount: amountFromMinor(received !== null && received > 0 ? received : total),
        currency: currency || null,
        status: readString(object, 'status'),
      };
    }
    case 'payment_intent.amount_capturable_updated': {
      const capturable = readNumber(object, 'amount_capturable');
      return {
        ...base,
        eventType: 'payment.authorized',
        paymentReference: metadataString(metadata, 'paymentReference'),
        providerTransactionId: readString(object, 'id'),
        amount: amountFromMinor(capturable ?? readNumber(object, 'amount')),
        currency: currency || null,
        status: readString(object, 'status'),
      };
    }
    case 'payment_intent.payment_failed': {
      const failure = lastFailureOf(object.last_payment_error);
      return {
        ...base,
        eventType: 'payment.failed',
        awaitingClient: readString(object, 'status') === 'requires_payment_method',
        failureCode: failure?.code ?? null,
        failureMessage: failure?.message ?? null,
        paymentReference: metadataString(metadata, 'paymentReference'),
        providerTransactionId: readString(object, 'id'),
        amount: amountFromMinor(readNumber(object, 'amount')),
        currency: currency || null,
        status: readString(object, 'status'),
      };
    }
    case 'payment_intent.canceled': {
      const reason = readString(object, 'cancellation_reason');
      return {
        ...base,
        // `duplicate`: we replaced the intent. `abandoned`: its payment session ran out.
        eventType:
          reason === 'duplicate'
            ? 'payment.superseded'
            : reason === 'abandoned'
              ? 'payment.expired'
              : 'payment.cancelled',
        paymentReference: metadataString(metadata, 'paymentReference'),
        providerTransactionId: readString(object, 'id'),
        amount: amountFromMinor(readNumber(object, 'amount')),
        currency: currency || null,
        status: readString(object, 'status'),
      };
    }
    case 'payment_intent.processing':
      return {
        ...base,
        eventType: 'payment.processing',
        paymentReference: metadataString(metadata, 'paymentReference'),
        providerTransactionId: readString(object, 'id'),
        amount: amountFromMinor(readNumber(object, 'amount')),
        currency: currency || null,
        status: readString(object, 'status'),
      };
    case 'payment_intent.requires_action':
      return {
        ...base,
        eventType: 'payment.requires_action',
        paymentReference: metadataString(metadata, 'paymentReference'),
        providerTransactionId: readString(object, 'id'),
        amount: amountFromMinor(readNumber(object, 'amount')),
        currency: currency || null,
        status: readString(object, 'status'),
      };
    case 'charge.refunded': {
      const refunds = asRecord(object.refunds);
      const refundList = Array.isArray(refunds.data) ? refunds.data.map(asRecord) : [];
      const latest = refundList.length > 0 ? refundList[refundList.length - 1] : {};
      const latestMetadata = asRecord(latest.metadata);
      const refundCurrency = normalizeCurrency(readString(latest, 'currency')) || currency || null;
      const status = readString(latest, 'status') ?? 'succeeded';
      const amountMinor = readNumber(latest, 'amount') ?? readNumber(object, 'amount_refunded');
      return {
        ...base,
        eventType: refundEventType(status),
        paymentReference:
          metadataString(latestMetadata, 'paymentReference') ??
          metadataString(metadata, 'paymentReference'),
        providerTransactionId: expandableId(object.payment_intent) ?? readString(object, 'id'),
        providerRefundId: readString(latest, 'id'),
        amount: amountMinor !== null ? fromMinorUnits(amountMinor, refundCurrency || 'EUR') : null,
        currency: refundCurrency,
        status,
      };
    }
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed': {
      const status =
        readString(object, 'status') ?? (event.type === 'refund.failed' ? 'failed' : 'pending');
      const amount = readNumber(object, 'amount');
      return {
        ...base,
        eventType: refundEventType(status),
        paymentReference: metadataString(metadata, 'paymentReference'),
        providerTransactionId: expandableId(object.payment_intent),
        providerRefundId: readString(object, 'id'),
        amount: amount !== null ? fromMinorUnits(amount, currency || 'EUR') : null,
        currency: currency || null,
        status,
      };
    }
    case 'charge.dispute.created':
    case 'charge.dispute.closed': {
      const amount = readNumber(object, 'amount');
      return {
        ...base,
        eventType: 'payment.disputed',
        paymentReference: metadataString(metadata, 'paymentReference'),
        providerTransactionId: expandableId(object.payment_intent) ?? expandableId(object.charge),
        amount: amount !== null ? fromMinorUnits(amount, currency || 'EUR') : null,
        currency: currency || null,
        status: readString(object, 'status'),
      };
    }
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const paymentStatus = readString(object, 'payment_status');
      const total = readNumber(object, 'amount_total');
      const paid =
        paymentStatus === 'paid' || event.type === 'checkout.session.async_payment_succeeded';
      return {
        ...base,
        eventType: paid ? 'payment.succeeded' : event.type,
        paymentReference: metadataString(metadata, 'paymentReference'),
        providerTransactionId: expandableId(object.payment_intent),
        providerSessionId: readString(object, 'id'),
        amount: amountFromMinor(total),
        currency: currency || null,
        status: paymentStatus ?? readString(object, 'status'),
      };
    }
    case 'checkout.session.async_payment_failed':
    case 'checkout.session.expired': {
      const total = readNumber(object, 'amount_total');
      return {
        ...base,
        eventType: event.type === 'checkout.session.expired' ? 'payment.expired' : 'payment.failed',
        paymentReference: metadataString(metadata, 'paymentReference'),
        providerTransactionId: expandableId(object.payment_intent),
        providerSessionId: readString(object, 'id'),
        amount: amountFromMinor(total),
        currency: currency || null,
        status: readString(object, 'payment_status') ?? readString(object, 'status'),
      };
    }
    default:
      return {
        ...base,
        eventType: event.type,
        paymentReference: metadataString(metadata, 'paymentReference'),
        providerTransactionId: readString(object, 'id'),
        amount: amountFromMinor(readNumber(object, 'amount')),
        currency: currency || null,
        status: readString(object, 'status'),
      };
  }
};

let cachedStripe: StripeClient | null = null;
let cachedStripeKey: string | null = null;

const resolveStripeClient = (override?: StripeClient): StripeClient | null => {
  if (override) return override;
  const key = config.payment.stripe.secretKey;
  if (!key) return null;
  if (!cachedStripe || cachedStripeKey !== key) {
    cachedStripe = new Stripe(key, { maxNetworkRetries: 0, timeout: TIMEOUT_MS });
    cachedStripeKey = key;
  }
  return cachedStripe;
};

export class StripeAdapter implements PaymentGateway {
  readonly provider = PROVIDER;
  readonly capabilities: PaymentGatewayCapabilities = { ...CAPABILITIES };

  constructor(
    private readonly clientOverride?: StripeClient,
    private readonly webhookSecretOverride?: string,
  ) {}

  private client(): StripeClient | null {
    return resolveStripeClient(this.clientOverride);
  }

  private webhookSecret(): string | undefined {
    return this.webhookSecretOverride ?? config.payment.stripe.webhookSecret;
  }

  private async withClient<T>(
    operation: string,
    run: (client: StripeClient) => Promise<GatewayResult<T>>,
  ): Promise<GatewayResult<T>> {
    const client = this.client();
    if (!client) {
      return gatewayErr('PROVIDER_UNAVAILABLE', 'Stripe is not configured.', {
        retryable: false,
        operation,
      });
    }
    try {
      return await callProvider(
        { provider: PROVIDER, operation, protect: false, isOutage: isStripeOutage },
        () => run(client),
      );
    } catch (error) {
      return { ok: false, error: mapStripeError(error, operation) };
    }
  }

  private metadataFor(input: {
    paymentReference: string;
    rideId?: string | null;
    customerId: string;
    correlationId?: string | null;
  }): Record<string, string> {
    const metadata: Record<string, string> = {
      paymentReference: input.paymentReference,
      customerId: input.customerId,
    };
    if (input.rideId) metadata.rideId = input.rideId;
    if (input.correlationId) metadata.correlationId = input.correlationId.slice(0, 500);
    return metadata;
  }

  private async resolveIntentId(
    client: StripeClient,
    input: {
      providerIntentId?: string | null;
      providerTransactionId?: string | null;
      providerSessionId?: string | null;
    },
  ): Promise<string | null> {
    if (input.providerIntentId?.startsWith('pi_')) return input.providerIntentId;
    const reference = input.providerTransactionId;
    if (reference?.startsWith('pi_')) return reference;
    if (reference?.startsWith('ch_')) {
      const charge = await client.charges.retrieve(reference);
      return expandableId(charge.payment_intent);
    }
    if (input.providerSessionId?.startsWith('cs_')) {
      const session = await client.checkout.sessions.retrieve(input.providerSessionId);
      return expandableId(session.payment_intent);
    }
    return null;
  }

  private async createStripeCustomer(
    client: StripeClient,
    customerId: string,
    idempotencyKey: string,
  ): Promise<string> {
    const customer = await client.customers.create(
      {
        metadata: { deligoCustomerId: customerId },
        description: `Deligo customer ${customerId}`.slice(0, 500),
      },
      { idempotencyKey: idempotencyKey.slice(0, 255) },
    );
    return customer.id;
  }

  /**
   * The customer a saved card must be charged under. A card saved before the single-customer
   * change stays with the customer it was attached to: Stripe does not let it move.
   */
  private async ensureCustomerForMethod(
    client: StripeClient,
    providerMethodId: string,
    customerId: string,
    providerCustomerId: string | null,
  ): Promise<string> {
    const method = await client.paymentMethods.retrieve(providerMethodId);
    const existing = expandableId(method.customer);
    if (existing) return existing;
    const target =
      providerCustomerId ??
      (await this.createStripeCustomer(client, customerId, `stripe-customer:${providerMethodId}`));
    await client.paymentMethods.attach(
      providerMethodId,
      { customer: target },
      { idempotencyKey: `stripe-attach:${providerMethodId}`.slice(0, 255) },
    );
    return target;
  }

  /** The intent a retry can carry on with, so that one Ride never has two payable intents. */
  private async reusableIntent(
    client: StripeClient,
    input: GatewayPaymentRequest,
    captureMethod: 'automatic' | 'manual',
  ): Promise<Stripe.PaymentIntent | null> {
    if (!input.providerIntentId?.startsWith('pi_')) return null;
    const intent = await client.paymentIntents.retrieve(input.providerIntentId);
    if (intent.status === 'canceled' || intent.capture_method !== captureMethod) return null;
    return intent;
  }

  /**
   * Without a saved card the intent is left for the app to confirm (PaymentSheet or
   * confirmPayment). With one it is confirmed here, and 3-D Secure is finished by the SDK
   * (`use_stripe_sdk`), never by a browser redirect.
   */
  private async createIntent(
    client: StripeClient,
    input: GatewayPaymentRequest,
    captureMethod: 'automatic' | 'manual',
  ): Promise<GatewayResult<GatewayPaymentResult>> {
    const currency = normalizeCurrency(input.currency);
    const minor = toMinorUnits(input.amount, currency);
    if (minor === null) {
      return gatewayErr('INVALID_AMOUNT', 'The payment amount is invalid.', {
        retryable: false,
        operation: captureMethod === 'manual' ? 'authorizePayment' : 'createPayment',
      });
    }
    const existing = await this.reusableIntent(client, input, captureMethod);
    // Already paid or being paid: report it, do not charge again.
    if (existing && ['succeeded', 'requires_capture', 'processing'].includes(existing.status)) {
      return gatewayOk(mapIntentResult(existing));
    }
    const providerMethodId = input.providerMethodId;
    if (!providerMethodId) {
      if (existing) return gatewayOk(mapIntentResult(existing));
      const created = await client.paymentIntents.create(
        {
          amount: minor,
          currency: currency.toLowerCase(),
          ...(input.providerCustomerId ? { customer: input.providerCustomerId } : {}),
          ...CARD_ONLY,
          capture_method: captureMethod,
          metadata: this.metadataFor(input),
          description: `Deligo ride payment ${input.paymentReference}`.slice(0, 500),
        },
        { idempotencyKey: input.idempotencyKey },
      );
      return gatewayOk(mapIntentResult(created));
    }

    const customer = await this.ensureCustomerForMethod(
      client,
      providerMethodId,
      input.customerId,
      input.providerCustomerId ?? null,
    );
    if (existing) {
      const owner = expandableId(existing.customer);
      if (!owner || owner === customer) {
        await client.paymentIntents.update(
          existing.id,
          { payment_method: providerMethodId, ...(owner ? {} : { customer }) },
          { idempotencyKey: `${input.idempotencyKey}:update`.slice(0, 255) },
        );
        const confirmed = await client.paymentIntents.confirm(
          existing.id,
          { use_stripe_sdk: true },
          { idempotencyKey: `${input.idempotencyKey}:confirm`.slice(0, 255) },
        );
        return gatewayOk(mapIntentResult(confirmed, { serverConfirmed: true }));
      }
      // Stripe cannot move an intent to another customer: close it before making the next one.
      await client.paymentIntents.cancel(
        existing.id,
        { cancellation_reason: 'duplicate' },
        { idempotencyKey: `${input.idempotencyKey}:replace`.slice(0, 255) },
      );
    }
    const intent = await client.paymentIntents.create(
      {
        amount: minor,
        currency: currency.toLowerCase(),
        customer,
        payment_method: providerMethodId,
        ...CARD_ONLY,
        confirm: true,
        use_stripe_sdk: true,
        capture_method: captureMethod,
        metadata: this.metadataFor(input),
        description: `Deligo ride payment ${input.paymentReference}`.slice(0, 500),
      },
      { idempotencyKey: input.idempotencyKey },
    );
    return gatewayOk(mapIntentResult(intent, { serverConfirmed: true }));
  }

  ensureCustomer(input: {
    customerId: string;
    providerCustomerId: string | null;
  }): Promise<GatewayResult<{ providerCustomerId: string }>> {
    return this.withClient('ensureCustomer', async (client) => {
      const stored = input.providerCustomerId;
      if (stored) {
        try {
          const customer = await client.customers.retrieve(stored);
          if (!('deleted' in customer && customer.deleted)) {
            return gatewayOk({ providerCustomerId: stored });
          }
        } catch (error) {
          // Unknown to this Stripe account, for example after moving from test to live keys.
          if (asRecord(error).code !== 'resource_missing') throw error;
        }
      }
      const providerCustomerId = await this.createStripeCustomer(
        client,
        input.customerId,
        `stripe-customer:${input.customerId}:${stored ?? 'first'}`,
      );
      return gatewayOk({ providerCustomerId });
    });
  }

  attachPaymentMethod(input: {
    providerMethodId: string;
    providerCustomerId: string;
  }): Promise<GatewayResult<{ attached: boolean }>> {
    return this.withClient('attachPaymentMethod', async (client) => {
      await client.paymentMethods.attach(input.providerMethodId, {
        customer: input.providerCustomerId,
      });
      return gatewayOk({ attached: true });
    });
  }

  createSetupIntent(input: {
    providerCustomerId: string;
  }): Promise<GatewayResult<{ setupIntentId: string; clientSecret: string }>> {
    return this.withClient('createSetupIntent', async (client) => {
      const intent = await client.setupIntents.create({
        customer: input.providerCustomerId,
        ...CARD_ONLY,
        usage: 'off_session',
      });
      if (!intent.client_secret) {
        return gatewayErr('INVALID_RESPONSE', 'Stripe returned no client secret.', {
          retryable: false,
          operation: 'createSetupIntent',
        });
      }
      return gatewayOk({ setupIntentId: intent.id, clientSecret: intent.client_secret });
    });
  }

  createEphemeralKey(input: {
    providerCustomerId: string;
    apiVersion?: string | null;
  }): Promise<GatewayResult<{ secret: string }>> {
    return this.withClient('createEphemeralKey', async (client) => {
      const key = await client.ephemeralKeys.create(
        { customer: input.providerCustomerId },
        // The key must match the API version of the app's SDK, not of this server.
        { apiVersion: input.apiVersion || Stripe.API_VERSION },
      );
      if (!key.secret) {
        return gatewayErr('INVALID_RESPONSE', 'Stripe returned no ephemeral key.', {
          retryable: false,
          operation: 'createEphemeralKey',
        });
      }
      return gatewayOk({ secret: key.secret });
    });
  }

  retrieveClientSecret(intentId: string): Promise<GatewayResult<GatewayClientSecret>> {
    return this.withClient('retrieveClientSecret', async (client) => {
      const intent = await client.paymentIntents.retrieve(intentId);
      if (!intent.client_secret) {
        return gatewayErr('INVALID_RESPONSE', 'Stripe returned no client secret.', {
          retryable: false,
          operation: 'retrieveClientSecret',
        });
      }
      return gatewayOk({
        intentId: intent.id,
        clientSecret: intent.client_secret,
        providerCustomerId: expandableId(intent.customer),
        actionable: [
          'requires_payment_method',
          'requires_confirmation',
          'requires_action',
        ].includes(intent.status),
      });
    });
  }

  expireIntent(intentId: string): Promise<GatewayResult<{ expired: boolean }>> {
    return this.withClient('expireIntent', async (client) => {
      try {
        await client.paymentIntents.cancel(intentId, { cancellation_reason: 'abandoned' });
      } catch (error) {
        const intent = await client.paymentIntents.retrieve(intentId);
        if (intent.status !== 'canceled') throw error;
      }
      return gatewayOk({ expired: true });
    });
  }

  getInfo(): PaymentGatewayInfo {
    return {
      provider: this.provider,
      environment: config.env,
      merchantAccountReference: null,
      supportedCurrencies: config.payment.supportedCurrencies,
      supportedPaymentMethods: ['CARD', 'SAVED_CARD', 'CREDIT_CARD', 'DEBIT_CARD'],
      capabilities: { ...this.capabilities },
      webhookConfigured: Boolean(this.webhookSecret()),
      timeoutMs: TIMEOUT_MS,
      maxRetries: config.payment.maxRetries,
    };
  }

  createPayment(input: GatewayPaymentRequest): Promise<GatewayResult<GatewayPaymentResult>> {
    return this.withClient('createPayment', async (client) => {
      return this.createIntent(client, input, 'automatic');
    });
  }

  authorizePayment(input: GatewayPaymentRequest): Promise<GatewayResult<GatewayPaymentResult>> {
    return this.withClient('authorizePayment', async (client) => {
      return this.createIntent(client, input, 'manual');
    });
  }

  capturePayment(input: GatewayCaptureRequest): Promise<GatewayResult<GatewayPaymentResult>> {
    return this.withClient('capturePayment', async (client) => {
      const intentId = await this.resolveIntentId(client, input);
      if (!intentId) {
        return gatewayErr('INVALID_REQUEST', 'The payment intent reference is missing.', {
          retryable: false,
          operation: 'capturePayment',
        });
      }
      const currency = normalizeCurrency(input.currency);
      const minor = toMinorUnits(input.amount, currency);
      if (minor === null) {
        return gatewayErr('INVALID_AMOUNT', 'The capture amount is invalid.', {
          retryable: false,
          operation: 'capturePayment',
        });
      }
      const intent = await client.paymentIntents.capture(
        intentId,
        { amount_to_capture: minor },
        { idempotencyKey: input.idempotencyKey },
      );
      return gatewayOk(mapIntentResult(intent, { capture: true }));
    });
  }

  cancelPayment(input: GatewayCancelRequest): Promise<GatewayResult<GatewayPaymentResult>> {
    return this.withClient('cancelPayment', async (client) => {
      const currency = normalizeCurrency(input.currency);
      if (input.providerSessionId?.startsWith('cs_')) {
        const expired = await client.checkout.sessions
          .expire(input.providerSessionId, {}, { idempotencyKey: input.idempotencyKey })
          .catch(() => null);
        if (expired) {
          return gatewayOk({
            providerStatus: expired.status ?? 'expired',
            status: 'CANCELLED',
            providerTransactionId: null,
            providerSessionId: expired.id,
            providerIntentId: expandableId(expired.payment_intent),
            amount: input.amount,
            currency,
          });
        }
      }
      const intentId = await this.resolveIntentId(client, input);
      if (!intentId) {
        return gatewayErr('INVALID_REQUEST', 'The payment intent reference is missing.', {
          retryable: false,
          operation: 'cancelPayment',
        });
      }
      const intent = await client.paymentIntents.cancel(
        intentId,
        {},
        { idempotencyKey: input.idempotencyKey },
      );
      return gatewayOk({
        ...mapIntentResult(intent),
        status: 'CANCELLED',
        providerStatus: intent.status,
      });
    });
  }

  refundPayment(input: GatewayRefundRequest): Promise<GatewayResult<GatewayRefundResult>> {
    return this.withClient('refundPayment', async (client) => {
      const currency = normalizeCurrency(input.currency);
      const minor = toMinorUnits(input.amount, currency);
      if (minor === null) {
        return gatewayErr('INVALID_AMOUNT', 'The refund amount is invalid.', {
          retryable: false,
          operation: 'refundPayment',
        });
      }
      const reference = input.providerTransactionId;
      if (!reference || !(reference.startsWith('pi_') || reference.startsWith('ch_'))) {
        return gatewayErr('INVALID_REQUEST', 'The payment transaction reference is missing.', {
          retryable: false,
          operation: 'refundPayment',
        });
      }
      const metadata: Record<string, string> = {
        paymentReference: input.paymentReference,
      };
      if (input.correlationId) metadata.correlationId = input.correlationId.slice(0, 500);
      if (input.reasonCode) metadata.reasonCode = input.reasonCode.slice(0, 500);
      const reasonCode = (input.reasonCode ?? '').trim().toLowerCase();
      const reason =
        reasonCode === 'duplicate' ||
        reasonCode === 'fraudulent' ||
        reasonCode === 'requested_by_customer'
          ? reasonCode
          : undefined;
      const refund = await client.refunds.create(
        {
          amount: minor,
          metadata,
          ...(reason ? { reason } : {}),
          ...(reference.startsWith('pi_') ? { payment_intent: reference } : { charge: reference }),
        },
        { idempotencyKey: input.idempotencyKey },
      );
      return gatewayOk(mapRefundResult(refund, input.amount, input.currency));
    });
  }

  private async retrieveSnapshot(
    client: StripeClient,
    input: GatewayRetrieveRequest,
    operation: string,
  ): Promise<GatewayResult<GatewayPaymentSnapshot>> {
    if (
      input.providerSessionId?.startsWith('cs_') &&
      !input.providerTransactionId?.startsWith('pi_')
    ) {
      const session = await client.checkout.sessions.retrieve(input.providerSessionId);
      const currency = normalizeCurrency(session.currency);
      const intentId = expandableId(session.payment_intent);
      if (session.status === 'expired') {
        return gatewayOk({
          status: 'EXPIRED',
          providerStatus: session.status ?? 'expired',
          providerTransactionId: null,
          providerSessionId: session.id,
          providerIntentId: intentId,
          amount:
            typeof session.amount_total === 'number'
              ? fromMinorUnits(session.amount_total, currency || 'EUR')
              : null,
          currency: currency || null,
          refunds: [],
          transactions: [],
        });
      }
      if (session.status !== 'complete' || !intentId) {
        return gatewayOk({
          status: 'REQUIRES_ACTION',
          providerStatus: session.status ?? 'open',
          providerTransactionId: null,
          providerSessionId: session.id,
          providerIntentId: intentId,
          amount:
            typeof session.amount_total === 'number'
              ? fromMinorUnits(session.amount_total, currency || 'EUR')
              : null,
          currency: currency || null,
          refunds: [],
          transactions: [],
        });
      }
    }
    const intentId = await this.resolveIntentId(client, input);
    if (!intentId) {
      return gatewayErr('INVALID_REQUEST', 'The payment intent reference is missing.', {
        retryable: false,
        operation,
      });
    }
    const [intent, refundList] = await Promise.all([
      client.paymentIntents.retrieve(intentId),
      client.refunds.list({ payment_intent: intentId, limit: 100 }),
    ]);
    const currency = normalizeCurrency(intent.currency);
    const status = mapIntentStatus(intent);
    const lastFailure =
      intent.status === 'requires_payment_method' ? lastFailureOf(intent.last_payment_error) : null;
    const refunds: GatewayRefundSnapshot[] = refundList.data.map((refund) => {
      const refundCurrency = normalizeCurrency(refund.currency) || currency;
      return {
        providerRefundId: refund.id,
        status: mapRefundStatus(refund.status),
        providerStatus: refund.status ?? 'unknown',
        amount: fromMinorUnits(refund.amount, refundCurrency),
        currency: refundCurrency,
      };
    });
    const transactions: GatewayTransactionSnapshot[] = [
      {
        providerReference: intent.id,
        operationType:
          status === 'AUTHORIZED' ? 'AUTHORIZE' : status === 'CAPTURED' ? 'CAPTURE' : 'INITIATE',
        status,
        providerStatus: intent.status,
        amount: fromMinorUnits(intent.amount, currency),
        currency,
      },
    ];
    return gatewayOk({
      status,
      providerStatus: intent.status,
      providerTransactionId: intent.id,
      providerSessionId: input.providerSessionId ?? null,
      providerIntentId: intent.id,
      amount: fromMinorUnits(intent.amount, currency),
      authorizedAmount:
        intent.amount_capturable > 0 ? fromMinorUnits(intent.amount_capturable, currency) : null,
      capturedAmount:
        intent.amount_received > 0 ? fromMinorUnits(intent.amount_received, currency) : null,
      currency,
      lastFailure,
      refunds,
      transactions,
    });
  }

  retrievePayment(input: GatewayRetrieveRequest): Promise<GatewayResult<GatewayPaymentSnapshot>> {
    return this.withClient('retrievePayment', (client) =>
      this.retrieveSnapshot(client, input, 'retrievePayment'),
    );
  }

  reconcilePayment(input: GatewayRetrieveRequest): Promise<GatewayResult<GatewayPaymentSnapshot>> {
    return this.withClient('reconcilePayment', (client) =>
      this.retrieveSnapshot(client, input, 'reconcilePayment'),
    );
  }

  async verifyWebhook(input: GatewayWebhookInput): Promise<GatewayWebhookVerification> {
    await Promise.resolve();
    const secret = this.webhookSecret();
    if (!secret) {
      return {
        ok: false,
        error: {
          code: 'CAPABILITY_UNSUPPORTED',
          message: 'Stripe webhook verification is not configured.',
          retryable: false,
          operation: 'verifyWebhook',
        },
      };
    }
    const client = this.client();
    if (!client) {
      return {
        ok: false,
        error: {
          code: 'CAPABILITY_UNSUPPORTED',
          message: 'Stripe is not configured.',
          retryable: false,
          operation: 'verifyWebhook',
        },
      };
    }
    const header = input.headers['stripe-signature'];
    const signature = Array.isArray(header) ? header[0] : header;
    if (!signature) {
      return {
        ok: false,
        error: {
          code: 'INVALID_SIGNATURE',
          message: 'Missing Stripe signature header.',
          retryable: false,
          operation: 'verifyWebhook',
        },
      };
    }
    let event: Stripe.Event;
    try {
      event = client.webhooks.constructEvent(input.rawBody, signature, secret);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const invalidPayload =
        error instanceof SyntaxError || /unexpected token|is not valid json/i.test(message);
      return {
        ok: false,
        error: {
          code: invalidPayload ? 'INVALID_PAYLOAD' : 'INVALID_SIGNATURE',
          message: invalidPayload
            ? 'Stripe webhook payload is invalid.'
            : 'Stripe webhook signature verification failed.',
          retryable: false,
          operation: 'verifyWebhook',
        },
      };
    }
    if (!event || typeof event.id !== 'string' || typeof event.type !== 'string') {
      return {
        ok: false,
        error: {
          code: 'INVALID_PAYLOAD',
          message: 'Stripe webhook event is invalid.',
          retryable: false,
          operation: 'verifyWebhook',
        },
      };
    }
    return { ok: true, event: stripeEventToGatewayEvent(event) };
  }

  tokenizePaymentMethod(
    input: GatewayTokenizeRequest,
  ): Promise<GatewayResult<GatewayPaymentMethodResult>> {
    return this.withClient('tokenizePaymentMethod', async (client) => {
      const method = await client.paymentMethods.create(
        { type: 'card', card: { token: input.token } },
        { idempotencyKey: input.idempotencyKey },
      );
      if (method.type !== 'card' || !method.card) {
        return gatewayErr(
          'UNSUPPORTED_PAYMENT_METHOD',
          'Only card payment methods are supported.',
          {
            retryable: false,
            operation: 'tokenizePaymentMethod',
          },
        );
      }
      return gatewayOk({
        providerMethodId: method.id,
        type:
          method.card.funding === 'debit'
            ? 'DEBIT_CARD'
            : method.card.funding === 'credit'
              ? 'CREDIT_CARD'
              : 'CARD',
        brand: (method.card.brand ?? 'UNKNOWN').toUpperCase(),
        lastFourDigits: method.card.last4 ?? null,
        expiryMonth: method.card.exp_month ?? null,
        expiryYear: method.card.exp_year ?? null,
        status: 'ACTIVE',
      });
    });
  }

  retrievePaymentMethod(input: {
    providerMethodId: string;
  }): Promise<GatewayResult<GatewayPaymentMethodResult>> {
    return this.withClient('retrievePaymentMethod', async (client) => {
      if (!input.providerMethodId.startsWith('pm_')) {
        return gatewayErr(
          'INVALID_PAYMENT_METHOD',
          'A valid Stripe payment method reference is required.',
          { retryable: false, operation: 'retrievePaymentMethod' },
        );
      }
      const method = await client.paymentMethods.retrieve(input.providerMethodId);
      if (method.type !== 'card' || !method.card) {
        return gatewayErr(
          'UNSUPPORTED_PAYMENT_METHOD',
          'Only card payment methods are supported.',
          {
            retryable: false,
            operation: 'retrievePaymentMethod',
          },
        );
      }
      return gatewayOk({
        providerMethodId: method.id,
        type:
          method.card.funding === 'debit'
            ? 'DEBIT_CARD'
            : method.card.funding === 'credit'
              ? 'CREDIT_CARD'
              : 'CARD',
        brand: (method.card.brand ?? 'UNKNOWN').toUpperCase(),
        lastFourDigits: method.card.last4 ?? null,
        expiryMonth: method.card.exp_month ?? null,
        expiryYear: method.card.exp_year ?? null,
        status: 'ACTIVE',
        providerCustomerId: expandableId(method.customer),
      });
    });
  }

  deactivatePaymentMethod(
    input: GatewayDeactivateMethodRequest,
  ): Promise<GatewayResult<GatewayDeactivateMethodResult>> {
    return this.withClient('deactivatePaymentMethod', async (client) => {
      if (!input.providerMethodId.startsWith('pm_')) {
        return gatewayOk({ deactivated: true, providerMethodId: input.providerMethodId });
      }
      try {
        await client.paymentMethods.detach(input.providerMethodId);
      } catch (error) {
        if (!isNotAttachedError(error)) throw error;
      }
      return gatewayOk({ deactivated: true, providerMethodId: input.providerMethodId });
    });
  }

  mapProviderStatus(providerStatus: string): PaymentStatus {
    const normalized = providerStatus
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    if (normalized === 'requires_payment_method') return 'PENDING';
    if (normalized === 'requires_confirmation' || normalized === 'requires_action') {
      return 'REQUIRES_ACTION';
    }
    if (normalized === 'requires_capture') return 'AUTHORIZED';
    if (normalized === 'succeeded') return 'SUCCEEDED';
    if (normalized === 'canceled') return 'CANCELLED';
    if (normalized === 'processing') return 'PROCESSING';
    return mapProviderStatus(providerStatus);
  }
}

export const stripeAdapter = new StripeAdapter();
