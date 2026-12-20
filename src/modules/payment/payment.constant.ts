import type {
  PaymentMethodKind,
  PaymentOperationType,
  PaymentRefundStatus,
  PaymentStatus,
  PaymentType,
} from '@prisma/client';

export const PAYMENT_MODULE = 'payment';

export const PAYMENT_EVENT_NAMES = {
  INITIATED: 'payment.initiated',
  AUTHORIZED: 'payment.authorized',
  CAPTURED: 'payment.captured',
  SUCCEEDED: 'payment.succeeded',
  FAILED: 'payment.failed',
  CANCELLED: 'payment.cancelled',
  REFUND_REQUESTED: 'payment.refund.requested',
  REFUND_SUCCEEDED: 'payment.refund.succeeded',
  REFUND_FAILED: 'payment.refund.failed',
  DISPUTED: 'payment.disputed',
} as const;

export const PAYMENT_AUDIT_EVENTS = {
  REFUND_INITIATED: 'payment.refund.initiated',
  RECONCILIATION_RESOLVED: 'payment.reconciliation.resolved',
} as const;

export const PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'PENDING',
  'INITIATED',
  'REQUIRES_ACTION',
  'AUTHORIZED',
  'PROCESSING',
  'CAPTURED',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'DISPUTED',
];

export const PAID_STATUSES: readonly PaymentStatus[] = [
  'CAPTURED',
  'SUCCEEDED',
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
];

export const REFUNDABLE_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'CAPTURED',
  'SUCCEEDED',
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
];

export const REFUND_DERIVED_STATUSES: readonly PaymentStatus[] = [
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
];

export const TERMINAL_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'CAPTURED',
  'SUCCEEDED',
  'CANCELLED',
  'REFUNDED',
  'DISPUTED',
];

export const PAYMENT_STATUS_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  PENDING: [
    'INITIATED',
    'REQUIRES_ACTION',
    'AUTHORIZED',
    'PROCESSING',
    'CAPTURED',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'EXPIRED',
  ],
  INITIATED: [
    'REQUIRES_ACTION',
    'AUTHORIZED',
    'PROCESSING',
    'CAPTURED',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'EXPIRED',
  ],
  REQUIRES_ACTION: [
    'PROCESSING',
    'AUTHORIZED',
    'CAPTURED',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'EXPIRED',
  ],
  AUTHORIZED: ['PROCESSING', 'CAPTURED', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED'],
  PROCESSING: [
    'REQUIRES_ACTION',
    'AUTHORIZED',
    'CAPTURED',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'EXPIRED',
  ],
  CAPTURED: ['REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'],
  SUCCEEDED: ['REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'],
  FAILED: [
    'INITIATED',
    'REQUIRES_ACTION',
    'PROCESSING',
    'AUTHORIZED',
    'CAPTURED',
    'SUCCEEDED',
    'CANCELLED',
    'EXPIRED',
  ],
  CANCELLED: [],
  EXPIRED: [
    'INITIATED',
    'REQUIRES_ACTION',
    'PROCESSING',
    'AUTHORIZED',
    'CAPTURED',
    'SUCCEEDED',
    'FAILED',
  ],
  REFUND_PENDING: [
    'CAPTURED',
    'SUCCEEDED',
    'PARTIALLY_REFUNDED',
    'REFUNDED',
    'REFUND_PENDING',
    'DISPUTED',
  ],
  PARTIALLY_REFUNDED: [
    'CAPTURED',
    'SUCCEEDED',
    'REFUND_PENDING',
    'PARTIALLY_REFUNDED',
    'REFUNDED',
    'DISPUTED',
  ],
  REFUNDED: ['DISPUTED'],
  DISPUTED: ['REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED'],
};

export const PAYMENT_STATUS_PROGRESS: Record<PaymentStatus, number> = {
  PENDING: 0,
  INITIATED: 1,
  REQUIRES_ACTION: 2,
  PROCESSING: 2,
  AUTHORIZED: 3,
  CAPTURED: 4,
  SUCCEEDED: 4,
  FAILED: 4,
  CANCELLED: 4,
  EXPIRED: 4,
  REFUND_PENDING: 5,
  PARTIALLY_REFUNDED: 6,
  REFUNDED: 7,
  DISPUTED: 5,
};

export const PAYMENT_REFUND_STATUS_TRANSITIONS: Record<
  PaymentRefundStatus,
  readonly PaymentRefundStatus[]
> = {
  PENDING: ['PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED'],
  PROCESSING: ['SUCCEEDED', 'FAILED', 'CANCELLED'],
  SUCCEEDED: [],
  FAILED: [],
  CANCELLED: [],
};

export const PAYMENT_EVENT_STATUS_MAP: Record<string, PaymentStatus> = {
  'payment.initiated': 'INITIATED',
  'payment.requires_action': 'REQUIRES_ACTION',
  'payment.authorized': 'AUTHORIZED',
  'payment.processing': 'PROCESSING',
  'payment.captured': 'CAPTURED',
  'payment.succeeded': 'SUCCEEDED',
  'payment.failed': 'FAILED',
  'payment.cancelled': 'CANCELLED',
  'payment.expired': 'EXPIRED',
  'payment.disputed': 'DISPUTED',
};

export const PAYMENT_REFUND_EVENT_STATUS_MAP: Record<string, PaymentRefundStatus> = {
  'refund.pending': 'PENDING',
  'refund.processing': 'PROCESSING',
  'refund.succeeded': 'SUCCEEDED',
  'refund.failed': 'FAILED',
  'refund.cancelled': 'CANCELLED',
};

export const PAYMENT_EVENT_BY_STATUS: Partial<Record<PaymentStatus, string>> = {
  INITIATED: PAYMENT_EVENT_NAMES.INITIATED,
  AUTHORIZED: PAYMENT_EVENT_NAMES.AUTHORIZED,
  CAPTURED: PAYMENT_EVENT_NAMES.CAPTURED,
  SUCCEEDED: PAYMENT_EVENT_NAMES.SUCCEEDED,
  FAILED: PAYMENT_EVENT_NAMES.FAILED,
  CANCELLED: PAYMENT_EVENT_NAMES.CANCELLED,
  DISPUTED: PAYMENT_EVENT_NAMES.DISPUTED,
};

export const PAYMENT_METHOD_SUPPORTED_TYPES = [
  'CREDIT_CARD',
  'DEBIT_CARD',
  'CARD',
  'SAVED_CARD',
] as const;

export const PAYMENT_LEGACY_METHOD_BY_TYPE: Record<string, PaymentMethodKind> = {
  CREDIT_CARD: 'CARD',
  DEBIT_CARD: 'CARD',
  CARD: 'CARD',
  SAVED_CARD: 'CARD',
  DIGITAL_WALLET: 'WALLET',
  OTHER: 'CARD',
};

export const PAYMENT_DEFAULT_OPERATION_BY_TYPE: Record<PaymentType, PaymentOperationType> = {
  IMMEDIATE: 'INITIATE',
  AUTHORIZATION: 'AUTHORIZE',
  CAPTURE: 'CAPTURE',
};

export const PAYMENT_MOCK_WEBHOOK_HEADER = 'x-mock-signature';
export const PAYMENT_MOCK_WEBHOOK_TIMESTAMP_HEADER = 'x-mock-timestamp';
export const PAYMENT_MOCK_WEBHOOK_SECRET = 'deligo-local-mock-webhook-secret';

export const PAYMENT_MAX_MESSAGE_LENGTH = 500;
