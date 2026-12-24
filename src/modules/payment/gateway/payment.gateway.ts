import type { PaymentRefundStatus, PaymentStatus } from '@prisma/client';

export interface PaymentGatewayCapabilities {
  createPayment: boolean;
  authorizePayment: boolean;
  capturePayment: boolean;
  cancelPayment: boolean;
  refundPayment: boolean;
  partialRefund: boolean;
  retrievePayment: boolean;
  reconcilePayment: boolean;
  tokenizePaymentMethod: boolean;
  retrievePaymentMethod: boolean;
  deactivatePaymentMethod: boolean;
  webhookVerification: boolean;
}

export interface PaymentGatewayInfo {
  provider: string;
  environment: string;
  merchantAccountReference: string | null;
  supportedCurrencies: readonly string[];
  supportedPaymentMethods: readonly string[];
  capabilities: PaymentGatewayCapabilities;
  webhookConfigured: boolean;
  timeoutMs: number;
  maxRetries: number;
}

export interface GatewayPaymentRequest {
  paymentReference: string;
  /** Absent for a wallet top-up, which pays for no ride. */
  rideId?: string | null;
  customerId: string;
  amount: string;
  currency: string;
  method: string;
  paymentMethodType?: string | null;
  providerMethodId?: string | null;
  /** The provider's customer record for this Customer (Stripe `cus_...`). */
  providerCustomerId?: string | null;
  idempotencyKey: string;
  providerIntentId?: string | null;
  providerSessionId?: string | null;
  providerTransactionId?: string | null;
  returnUrl?: string | null;
  correlationId?: string | null;
}

export interface GatewayCancelRequest extends GatewayPaymentRequest {
  reason?: string | null;
}

export interface GatewayCaptureRequest extends GatewayPaymentRequest {
  authorizedAmount?: string | null;
}

export interface GatewayRefundRequest {
  paymentReference: string;
  providerTransactionId?: string | null;
  providerMethodId?: string | null;
  providerRefundId?: string | null;
  amount: string;
  currency: string;
  idempotencyKey: string;
  reasonCode?: string | null;
  correlationId?: string | null;
}

export interface GatewayPaymentResult {
  providerStatus: string;
  status: PaymentStatus;
  providerTransactionId?: string | null;
  providerSessionId?: string | null;
  providerIntentId?: string | null;
  hostedPaymentUrl?: string | null;
  expiresAt?: string | null;
  requiredAction?: string | null;
  authorizedAmount?: string | null;
  capturedAmount?: string | null;
  amount?: string | null;
  currency?: string | null;
  metadata?: Record<string, unknown>;
}

export interface GatewayRefundResult {
  providerRefundId?: string | null;
  providerStatus: string;
  status: PaymentRefundStatus;
  amount?: string | null;
  currency?: string | null;
  failureCode?: string | null;
  metadata?: Record<string, unknown>;
}

export interface GatewayRefundSnapshot {
  providerRefundId: string;
  status: PaymentRefundStatus;
  providerStatus: string;
  amount: string;
  currency: string;
}

export interface GatewayTransactionSnapshot {
  providerReference: string;
  operationType: string;
  status: PaymentStatus;
  providerStatus?: string;
  amount: string;
  currency: string;
}

export interface GatewayPaymentSnapshot {
  status: PaymentStatus;
  providerStatus: string;
  providerTransactionId?: string | null;
  providerSessionId?: string | null;
  providerIntentId?: string | null;
  amount?: string | null;
  authorizedAmount?: string | null;
  capturedAmount?: string | null;
  currency?: string | null;
  /** Why the last card was rejected, while the payment still waits for another one. */
  lastFailure?: { code: string; message: string } | null;
  refunds?: GatewayRefundSnapshot[];
  transactions?: GatewayTransactionSnapshot[];
}

export interface GatewayRetrieveRequest {
  paymentReference: string;
  providerTransactionId?: string | null;
  providerSessionId?: string | null;
  providerMethodId?: string | null;
}

export interface GatewayWebhookInput {
  provider: string;
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
}

export interface GatewayWebhookEvent {
  providerEventId: string;
  eventType: string;
  paymentReference?: string | null;
  providerTransactionId?: string | null;
  providerSessionId?: string | null;
  providerRefundId?: string | null;
  refundReference?: string | null;
  amount?: string | null;
  currency?: string | null;
  status?: string | null;
  occurredAt?: string | null;
  /** A declined card on an intent the app can still confirm: not a failure of the payment. */
  awaitingClient?: boolean;
  failureCode?: string | null;
  failureMessage?: string | null;
  payload: Record<string, unknown>;
}

export interface GatewayTokenizeRequest {
  customerId: string;
  token: string;
  idempotencyKey: string;
}

export interface GatewayPaymentMethodResult {
  providerMethodId: string;
  type?: string | null;
  brand?: string | null;
  lastFourDigits?: string | null;
  expiryMonth?: number | null;
  expiryYear?: number | null;
  status?: string | null;
  /** The provider customer the method is attached to, if any. */
  providerCustomerId?: string | null;
}

export interface GatewayDeactivateMethodRequest {
  providerMethodId: string;
}

export interface GatewayDeactivateMethodResult {
  deactivated: boolean;
  providerMethodId?: string | null;
}

export interface GatewayError {
  code: string;
  message: string;
  retryable: boolean;
  providerCode?: string;
  operation?: string;
  /** The intent a rejected confirmation belongs to, so that a retry can reuse it. */
  providerIntentId?: string;
}

/** What a mobile SDK needs to finish an intent. Fetched on demand, never stored. */
export interface GatewayClientSecret {
  intentId: string;
  clientSecret: string;
  providerCustomerId: string | null;
  /** True while the app can still confirm or authenticate the intent. */
  actionable: boolean;
}

export type GatewayResult<T> = { ok: true; data: T } | { ok: false; error: GatewayError };

export type GatewayWebhookVerification =
  | { ok: true; event: GatewayWebhookEvent }
  | { ok: false; error: GatewayError };

export interface PaymentGateway {
  readonly provider: string;
  readonly capabilities: PaymentGatewayCapabilities;
  getInfo(): PaymentGatewayInfo;
  createPayment(input: GatewayPaymentRequest): Promise<GatewayResult<GatewayPaymentResult>>;
  authorizePayment(input: GatewayPaymentRequest): Promise<GatewayResult<GatewayPaymentResult>>;
  capturePayment(input: GatewayCaptureRequest): Promise<GatewayResult<GatewayPaymentResult>>;
  cancelPayment(input: GatewayCancelRequest): Promise<GatewayResult<GatewayPaymentResult>>;
  refundPayment(input: GatewayRefundRequest): Promise<GatewayResult<GatewayRefundResult>>;
  retrievePayment(input: GatewayRetrieveRequest): Promise<GatewayResult<GatewayPaymentSnapshot>>;
  reconcilePayment(input: GatewayRetrieveRequest): Promise<GatewayResult<GatewayPaymentSnapshot>>;
  verifyWebhook(input: GatewayWebhookInput): Promise<GatewayWebhookVerification>;
  tokenizePaymentMethod(
    input: GatewayTokenizeRequest,
  ): Promise<GatewayResult<GatewayPaymentMethodResult>>;
  retrievePaymentMethod(input: {
    providerMethodId: string;
  }): Promise<GatewayResult<GatewayPaymentMethodResult>>;
  deactivatePaymentMethod(
    input: GatewayDeactivateMethodRequest,
  ): Promise<GatewayResult<GatewayDeactivateMethodResult>>;
  mapProviderStatus(providerStatus: string): PaymentStatus;

  // Native mobile SDK support. A provider without it leaves these out.

  /** Returns the given customer if the provider still has it, otherwise creates one. */
  ensureCustomer?(input: {
    customerId: string;
    providerCustomerId: string | null;
  }): Promise<GatewayResult<{ providerCustomerId: string }>>;
  attachPaymentMethod?(input: {
    providerMethodId: string;
    providerCustomerId: string;
  }): Promise<GatewayResult<{ attached: boolean }>>;
  createSetupIntent?(input: {
    providerCustomerId: string;
  }): Promise<GatewayResult<{ setupIntentId: string; clientSecret: string }>>;
  createEphemeralKey?(input: {
    providerCustomerId: string;
    apiVersion?: string | null;
  }): Promise<GatewayResult<{ secret: string }>>;
  retrieveClientSecret?(intentId: string): Promise<GatewayResult<GatewayClientSecret>>;
  /** Closes an intent nobody may confirm any more (the session ran out). */
  expireIntent?(intentId: string): Promise<GatewayResult<{ expired: boolean }>>;
}

export const gatewayOk = <T>(data: T): GatewayResult<T> => ({ ok: true, data });

export const gatewayError = (
  code: string,
  message: string,
  options: { retryable?: boolean; providerCode?: string; operation?: string } = {},
): GatewayError => ({
  code,
  message,
  retryable: options.retryable === true,
  providerCode: options.providerCode,
  operation: options.operation,
});

export const gatewayErr = <T = never>(
  code: string,
  message: string,
  options: { retryable?: boolean; providerCode?: string; operation?: string } = {},
): GatewayResult<T> => ({ ok: false, error: gatewayError(code, message, options) });

export const capabilityUnsupported = <T = never>(operation: string): GatewayResult<T> =>
  gatewayErr<T>('CAPABILITY_UNSUPPORTED', `The provider does not support ${operation}.`, {
    retryable: false,
    operation,
  });

const PROVIDER_STATUS_MAP: Record<string, PaymentStatus> = {
  PENDING: 'PENDING',
  CREATED: 'PENDING',
  INITIATED: 'INITIATED',
  REQUIRES_ACTION: 'REQUIRES_ACTION',
  REQUIRES_CUSTOMER_ACTION: 'REQUIRES_ACTION',
  AUTHORIZED: 'AUTHORIZED',
  PROCESSING: 'PROCESSING',
  IN_PROGRESS: 'PROCESSING',
  CAPTURED: 'CAPTURED',
  SUCCEEDED: 'SUCCEEDED',
  SUCCESS: 'SUCCEEDED',
  PAID: 'SUCCEEDED',
  COMPLETED: 'SUCCEEDED',
  FAILED: 'FAILED',
  DECLINED: 'FAILED',
  CANCELLED: 'CANCELLED',
  CANCELED: 'CANCELLED',
  EXPIRED: 'EXPIRED',
  REFUND_PENDING: 'REFUND_PENDING',
  PARTIALLY_REFUNDED: 'PARTIALLY_REFUNDED',
  REFUNDED: 'REFUNDED',
  DISPUTED: 'DISPUTED',
  CHARGEBACK: 'DISPUTED',
};

export const mapProviderStatus = (providerStatus: string): PaymentStatus => {
  const key = providerStatus
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return PROVIDER_STATUS_MAP[key] ?? 'PROCESSING';
};
