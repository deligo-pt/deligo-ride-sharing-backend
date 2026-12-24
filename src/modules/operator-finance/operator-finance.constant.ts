import type {
  OperatorAdjustmentType,
  OperatorAgreementStatus,
  OperatorChargebackStage,
  OperatorDestinationStatus,
  OperatorFinanceCheck,
  OperatorRevenueStatus,
  OperatorSettlementStatus,
  PaymentStatus,
} from '@prisma/client';

export const OPERATOR_FINANCE_CURRENCY = 'EUR';
export const OPERATOR_FINANCE_TIME_ZONE = 'Europe/Lisbon';
export const OPERATOR_FINANCE_MAINTENANCE_LOCK = 'operator-finance:maintenance';

export const REFERENCE_PREFIX = {
  REVENUE: 'OPR',
  ADJUSTMENT: 'OAD',
  SETTLEMENT: 'OST',
} as const;

export const OPERATOR_FINANCE_EVENTS = {
  REVENUE_RECORDED: 'operator.revenue.recorded',
  REVENUE_REVERSED: 'operator.revenue.reversed',
  SETTLEMENT_CREATED: 'operator.settlement.created',
  SETTLEMENT_APPROVED: 'operator.settlement.approved',
  SETTLEMENT_SUCCEEDED: 'operator.settlement.succeeded',
  SETTLEMENT_FAILED: 'operator.settlement.failed',
} as const;

export const LEDGER_SOURCE = {
  REVENUE: 'OPERATOR_REVENUE',
  ADJUSTMENT: 'OPERATOR_ADJUSTMENT',
  SETTLEMENT: 'OPERATOR_SETTLEMENT',
} as const;

export const SUBJECT = {
  AGREEMENT: 'OPERATOR_AGREEMENT',
  REVENUE: 'OPERATOR_REVENUE',
  ADJUSTMENT: 'OPERATOR_ADJUSTMENT',
  SETTLEMENT: 'OPERATOR_SETTLEMENT',
  CONFIGURATION: 'OPERATOR_SETTLEMENT_CONFIGURATION',
  DESTINATION: 'OPERATOR_SETTLEMENT_DESTINATION',
  HOLD: 'OPERATOR_FINANCIAL_HOLD',
} as const;

export const AGREEMENT_TRANSITIONS: Record<
  OperatorAgreementStatus,
  readonly OperatorAgreementStatus[]
> = {
  DRAFT: ['PENDING_APPROVAL', 'ACTIVE'],
  PENDING_APPROVAL: ['ACTIVE', 'DRAFT'],
  ACTIVE: ['EXPIRED', 'SUSPENDED', 'TERMINATED'],
  SUSPENDED: ['ACTIVE', 'TERMINATED'],
  EXPIRED: [],
  TERMINATED: [],
};

export const REVENUE_TRANSITIONS: Record<OperatorRevenueStatus, readonly OperatorRevenueStatus[]> =
  {
    PENDING: ['PROCESSING', 'ON_HOLD', 'REVERSED'],
    PROCESSING: ['PENDING', 'CONFIRMED', 'ON_HOLD', 'REVERSED'],
    CONFIRMED: ['AVAILABLE_FOR_SETTLEMENT', 'ON_HOLD', 'REVERSED'],
    AVAILABLE_FOR_SETTLEMENT: ['ON_HOLD', 'PARTIALLY_SETTLED', 'SETTLED', 'ADJUSTED', 'REVERSED'],
    ON_HOLD: [
      'PENDING',
      'PROCESSING',
      'CONFIRMED',
      'AVAILABLE_FOR_SETTLEMENT',
      'PARTIALLY_SETTLED',
      'SETTLED',
      'ADJUSTED',
      'REVERSED',
    ],
    PARTIALLY_SETTLED: ['SETTLED', 'ON_HOLD', 'ADJUSTED', 'REVERSED'],
    SETTLED: ['ADJUSTED', 'REVERSED'],
    ADJUSTED: ['SETTLED', 'ON_HOLD', 'REVERSED'],
    /** Only when the chargeback that reversed it is reversed too. */
    REVERSED: ['PENDING', 'CONFIRMED', 'ADJUSTED'],
  };

/** Statuses whose outstanding amount may be settled. */
export const SETTLEABLE_STATUSES: readonly OperatorRevenueStatus[] = [
  'AVAILABLE_FOR_SETTLEMENT',
  'PARTIALLY_SETTLED',
  'ADJUSTED',
];
export const UNCONFIRMED_STATUSES: readonly OperatorRevenueStatus[] = ['PENDING', 'PROCESSING'];
export const HOLDABLE_STATUSES: readonly OperatorRevenueStatus[] = [
  ...UNCONFIRMED_STATUSES,
  'CONFIRMED',
  ...SETTLEABLE_STATUSES,
];

export const SETTLEMENT_TRANSITIONS: Record<
  OperatorSettlementStatus,
  readonly OperatorSettlementStatus[]
> = {
  DRAFT: ['PENDING_REVIEW', 'CANCELLED'],
  PENDING_REVIEW: ['APPROVED', 'REJECTED', 'CANCELLED'],
  /** Back to review when something it was approved for changed. */
  APPROVED: ['PROCESSING', 'CANCELLED', 'PENDING_REVIEW'],
  PROCESSING: ['SUCCEEDED', 'FAILED', 'REQUIRES_REVIEW'],
  /** PROCESSING only after the provider confirmed that it never received the transfer. */
  REQUIRES_REVIEW: ['SUCCEEDED', 'FAILED', 'PROCESSING'],
  /** A retry of the same approved calculation, after its funds were reserved again. */
  FAILED: ['APPROVED'],
  SUCCEEDED: [],
  REJECTED: [],
  CANCELLED: [],
};
export const UNSENT_SETTLEMENT_STATUSES: OperatorSettlementStatus[] = [
  'DRAFT',
  'PENDING_REVIEW',
  'APPROVED',
];
export const IN_FLIGHT_SETTLEMENT_STATUSES: OperatorSettlementStatus[] = [
  'PROCESSING',
  'REQUIRES_REVIEW',
];
export const OPEN_SETTLEMENT_STATUSES: OperatorSettlementStatus[] = [
  ...UNSENT_SETTLEMENT_STATUSES,
  ...IN_FLIGHT_SETTLEMENT_STATUSES,
];

export const DESTINATION_TRANSITIONS: Record<
  OperatorDestinationStatus,
  readonly OperatorDestinationStatus[]
> = {
  PENDING_VERIFICATION: ['VERIFIED', 'REJECTED', 'DEACTIVATED'],
  VERIFIED: ['PENDING_VERIFICATION', 'SUSPENDED', 'DEACTIVATED'],
  SUSPENDED: ['PENDING_VERIFICATION', 'VERIFIED', 'REJECTED', 'DEACTIVATED'],
  REJECTED: ['PENDING_VERIFICATION', 'DEACTIVATED'],
  DEACTIVATED: [],
};

/** Payment outcomes that prove the money was collected. Refunds are taken into account separately. */
export const COLLECTED_PAYMENT_STATUSES: PaymentStatus[] = [
  'CAPTURED',
  'SUCCEEDED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
];
export const FAILED_PAYMENT_STATUSES: PaymentStatus[] = ['FAILED', 'CANCELLED', 'EXPIRED'];

/** Whether an administrator's adjustment adds to or takes from what the Operator is owed. */
export const ADJUSTMENT_SIGN: Record<
  Exclude<OperatorAdjustmentType, 'REVENUE_REVERSAL' | 'SETTLEMENT_REVERSAL'>,
  1 | -1
> = {
  BONUS: 1,
  INCENTIVE: 1,
  COMMERCIAL_CREDIT: 1,
  CORRECTION_CREDIT: 1,
  CORRECTION_DEBIT: -1,
  PENALTY: -1,
  DEDUCTION: -1,
  REFUND: -1,
  CHARGEBACK: -1,
};

/** A later stage is never replaced by an earlier one that arrives late. */
export const CHARGEBACK_STAGE_ORDER: Record<OperatorChargebackStage, number> = {
  OPENED: 0,
  UNDER_REVIEW: 1,
  WON: 2,
  LOST: 2,
  FINAL_ALLOCATION: 3,
  REVERSED: 4,
};

export const HOLD_REFERENCE = { REFUND: 'PAYMENT_REFUND', DISPUTE: 'PAYMENT_DISPUTE' } as const;

/** Findings that must be cleared before anything else is settled. The others hold their own subject. */
export const BLOCKING_CHECKS: OperatorFinanceCheck[] = [
  'MISSING_LEDGER_POSTING',
  'LEDGER_AMOUNT_MISMATCH',
  'PAYABLE_BALANCE_MISMATCH',
  'ADJUSTMENT_MISMATCH',
  'SETTLEMENT_LEDGER_MISMATCH',
  'STALE_RESERVATION',
];
