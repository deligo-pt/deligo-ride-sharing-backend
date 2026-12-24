import type { CancellationSource, PaymentStatus, RefundStatus, RideStatus } from '@prisma/client';

export const CANCELLATION_CURRENCY = 'EUR';

export const CANCELLATION_EVENTS = { RECORDED: 'cancellation.recorded' } as const;

export const REFUND_EVENTS = {
  REQUESTED: 'refund.requested',
  APPROVED: 'refund.approved',
  SUCCEEDED: 'refund.succeeded',
  FAILED: 'refund.failed',
  REQUIRES_REVIEW: 'refund.requires_review',
  CANCELLED: 'refund.cancelled',
} as const;

/** §5. The lists for people are defaults: Global Settings can change them. */
export const CUSTOMER_REASONS = [
  'CHANGE_OF_PLANS',
  'BOOKED_BY_MISTAKE',
  'WRONG_PICKUP_LOCATION',
  'LONG_WAITING_TIME',
  'OTHER',
] as const;
export const DRIVER_REASONS = [
  'CUSTOMER_NOT_REACHABLE',
  'CUSTOMER_NO_SHOW',
  'VEHICLE_ISSUE',
  'UNSAFE_PICKUP',
  'EMERGENCY',
  'OTHER',
] as const;
export const ADMIN_REASONS = [
  'SAFETY_CONCERN',
  'FRAUD_SUSPECTED',
  'OPERATIONAL_ISSUE',
  'CUSTOMER_SUPPORT',
  'COMPLIANCE_REQUIREMENT',
  'OTHER',
] as const;
export const SYSTEM_REASONS = [
  'NO_DRIVER_FOUND',
  'REQUEST_EXPIRED',
  'PAYMENT_FAILED',
  'SYSTEM_ERROR',
  'OPERATIONAL_TIMEOUT',
] as const;
export type SystemReason = (typeof SYSTEM_REASONS)[number];
export const OTHER_REASON = 'OTHER';

/** Reasons that say something about how a case was handled: people outside support see `null`. */
export const INTERNAL_ONLY_REASONS: readonly string[] = [
  'FRAUD_SUSPECTED',
  'COMPLIANCE_REQUIREMENT',
];

export const REASON_SETTING = {
  CUSTOMER: 'cancellation.reasons.customer',
  DRIVER: 'cancellation.reasons.driver',
  ADMIN: 'cancellation.reasons.admin',
} as const satisfies Record<Exclude<CancellationSource, 'SYSTEM'>, string>;

/** §9 */
export const REFUND_REASONS = [
  'CUSTOMER_CANCELLATION',
  'DRIVER_CANCELLATION',
  'NO_DRIVER_FOUND',
  'SYSTEM_CANCELLATION',
  'ADMIN_CANCELLATION',
  'DUPLICATE_PAYMENT',
  'INCORRECT_CHARGE',
  'CUSTOMER_SUPPORT_REQUEST',
  'SERVICE_FAILURE',
  'EMERGENCY_TERMINATION',
  'CANCELLATION_FEE_REVERSAL',
  'DISPUTE_RESOLUTION',
  'OTHER',
] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];
/** What a Customer may name. The others follow from an event or an administrator's decision. */
export const CUSTOMER_REFUND_REASONS = [
  'DUPLICATE_PAYMENT',
  'INCORRECT_CHARGE',
  'SERVICE_FAILURE',
  'OTHER',
] as const satisfies readonly RefundReason[];

/** §11.2 */
export const REFUND_TRANSITIONS: Record<RefundStatus, readonly RefundStatus[]> = {
  PENDING: ['PROCESSING', 'CANCELLED', 'REQUIRES_REVIEW'],
  PROCESSING: ['SUCCEEDED', 'FAILED', 'REQUIRES_REVIEW'],
  REQUIRES_REVIEW: ['SUCCEEDED', 'FAILED', 'CANCELLED'],
  SUCCEEDED: [],
  FAILED: [],
  CANCELLED: [],
};
/** The money stays reserved while the result is open (§23.3). */
export const ACTIVE_REFUND_STATUSES: readonly RefundStatus[] = [
  'PENDING',
  'PROCESSING',
  'REQUIRES_REVIEW',
];

export const ENDED_WITHOUT_TRIP: readonly RideStatus[] = [
  'CANCELLED',
  'NO_DRIVER_FOUND',
  'EXPIRED',
];

/** No money has moved yet, so the payment is voided instead of refunded (§2.6). */
export const VOIDABLE_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'PENDING',
  'INITIATED',
  'REQUIRES_ACTION',
  'PROCESSING',
  'AUTHORIZED',
];

export const PERMISSION = {
  CANCELLATION_VIEW: 'admin:cancellation:view',
  CANCELLATION_REVIEW: 'admin:cancellation:review',
  POLICY_MANAGE: 'admin:cancellation-policy:manage',
  FEE_ADJUST: 'admin:cancellation-fee:adjust',
  NO_SHOW_REVIEW: 'admin:no-show:review',
  REFUND_VIEW: 'admin:refund:view',
  REFUND_INITIATE: 'admin:refund:initiate',
  REFUND_APPROVE: 'admin:refund:approve',
  REFUND_REJECT: 'admin:refund:reject',
  DISPUTE_RESOLVE: 'admin:refund-dispute:resolve',
  FINANCIAL_ADJUSTMENT: 'admin:financial-adjustment:create',
} as const;

export const REFUND_REFERENCE_PREFIX = 'RFD';
export const MAINTENANCE_LOCK = 'cancellation-refund-maintenance';
