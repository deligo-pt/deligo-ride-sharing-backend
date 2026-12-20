import type {
  PaymentMethodStatus,
  PaymentMethodType,
  PaymentOperationType,
  PaymentPurpose,
  PaymentReconciliationStatus,
  PaymentRefundStatus,
  PaymentStatus,
  PaymentType,
} from '@prisma/client';

export interface PaymentActor {
  userId?: string | null;
  role?: string | null;
  sessionId?: string | null;
  requestId?: string | null;
  correlationId?: string | null;
  ipAddress?: string | null;
  stepUp?: { scope: string; verifiedAt: Date } | null;
}

export interface PaymentSessionView {
  hostedPaymentUrl: string | null;
  expiresAt: string | null;
  requiredAction: string | null;
  providerSessionId: string | null;
  canResume: boolean;
}

export interface PaymentView {
  id: string;
  paymentReference: string;
  customerId: string;
  /** Null only for a wallet top-up payment. */
  rideId: string | null;
  purpose: PaymentPurpose;
  walletTransactionReference: string | null;
  fareReference: string | null;
  provider: string;
  amount: number;
  amountFormatted: string;
  currency: string;
  status: PaymentStatus;
  paymentType: PaymentType;
  method: string;
  paymentMethodId: string | null;
  paidAt: string | null;
  authorizedAt: string | null;
  authorizationExpiresAt: string | null;
  capturedAt: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  createdAt: string;
  updatedAt: string;
  session?: PaymentSessionView | null;
}

export interface PaymentAttemptView {
  id: string;
  attemptNumber: number;
  provider: string;
  providerTransactionId: string | null;
  providerSessionId: string | null;
  paymentMethodId: string | null;
  operationType: PaymentOperationType;
  amount: number;
  currency: string;
  status: PaymentStatus;
  failureCode: string | null;
  failureMessage: string | null;
  failureRetryable: boolean | null;
  retryCount: number;
  expiresAt: string | null;
  requiredAction: string | null;
  initiatedAt: string;
  completedAt: string | null;
}

export interface PaymentTransactionView {
  id: string;
  paymentAttemptId: string | null;
  provider: string;
  operationType: PaymentOperationType;
  providerReference: string | null;
  amount: number;
  currency: string;
  status: PaymentStatus;
  failureCode: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface PaymentRefundView {
  id: string;
  paymentId: string;
  provider: string;
  providerRefundId: string | null;
  refundId: string | null;
  amount: number;
  currency: string;
  status: PaymentRefundStatus;
  reasonCode: string | null;
  initiatedBy: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  replayed?: boolean;
}

export interface PaymentStatusHistoryView {
  id: string;
  paymentId: string;
  paymentAttemptId: string | null;
  previousStatus: PaymentStatus | null;
  newStatus: PaymentStatus;
  operationType: PaymentOperationType;
  actorId: string | null;
  providerReference: string | null;
  amount: number | null;
  currency: string | null;
  reasonCode: string | null;
  createdAt: string;
}

export interface PaymentDetailView extends PaymentView {
  attempts: PaymentAttemptView[];
  transactions: PaymentTransactionView[];
  refunds: PaymentRefundView[];
}

export interface PaymentSavedMethodView {
  id: string;
  provider: string;
  type: PaymentMethodType;
  brand: string | null;
  lastFourDigits: string | null;
  expiryMonth: number | null;
  expiryYear: number | null;
  isDefault: boolean;
  status: PaymentMethodStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentReconciliationView {
  id: string;
  paymentId: string;
  provider: string;
  providerReference: string | null;
  internalStatus: PaymentStatus;
  providerStatus: string | null;
  internalAmount: number;
  providerAmount: number | null;
  currency: string;
  discrepancyType: string | null;
  reconciliationStatus: PaymentReconciliationStatus;
  resolutionNote: string | null;
  resolvedBy: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface PaymentWebhookAck {
  received: boolean;
  eventId: string;
  duplicate: boolean;
  processingStatus: string;
  failureReason?: string | null;
}

export interface CustomerSummaryView {
  paymentId: string;
  paymentReference: string | null;
  rideId: string | null;
  status: PaymentStatus;
  amount: number | null;
  currency: string | null;
}
