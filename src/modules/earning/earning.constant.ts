import type {
  DriverEarningAdjustmentType,
  DriverEarningStatus,
  PaymentStatus,
} from '@prisma/client';

export const EARNING_CURRENCY = 'EUR';
export const EARNING_REFERENCE_PREFIX = 'ERN';
export const EARNING_ADJUSTMENT_REFERENCE_PREFIX = 'EAD';

export const EARNING_EVENT_NAMES = {
  CREATED: 'earning.created',
  AVAILABLE: 'earning.available',
  HELD: 'earning.held',
  REVERSED: 'earning.reversed',
  ADJUSTED: 'earning.adjusted',
} as const;

export const EARNING_TRANSITIONS: Record<DriverEarningStatus, readonly DriverEarningStatus[]> = {
  PENDING: ['PROCESSING', 'ON_HOLD', 'REVERSED'],
  PROCESSING: ['PENDING', 'AVAILABLE', 'ON_HOLD', 'REVERSED'],
  AVAILABLE: ['ON_HOLD', 'PARTIALLY_PAID', 'PAID', 'ADJUSTED', 'REVERSED'],
  ON_HOLD: ['PENDING', 'PROCESSING', 'AVAILABLE', 'PARTIALLY_PAID', 'ADJUSTED', 'REVERSED'],
  PARTIALLY_PAID: ['AVAILABLE', 'PAID', 'ON_HOLD', 'ADJUSTED', 'REVERSED'],
  /** Leaves PAID for a payable status only when the bank returned the transfer (`PAYOUT_REVERSED`). */
  PAID: ['AVAILABLE', 'PARTIALLY_PAID', 'ADJUSTED', 'REVERSED'],
  ADJUSTED: ['PAID', 'ON_HOLD', 'REVERSED'],
  REVERSED: [],
};

/** Statuses a payout may draw from. */
export const PAYABLE_EARNING_STATUSES: readonly DriverEarningStatus[] = [
  'AVAILABLE',
  'PARTIALLY_PAID',
  'ADJUSTED',
];

/** Statuses whose owed amount counts towards the available balance; a reversed one can only be a debt. */
export const BALANCE_EARNING_STATUSES: readonly DriverEarningStatus[] = [
  ...PAYABLE_EARNING_STATUSES,
  'REVERSED',
];

export const HOLDABLE_EARNING_STATUSES: readonly DriverEarningStatus[] = [
  'PENDING',
  'PROCESSING',
  ...PAYABLE_EARNING_STATUSES,
];

export const CONFIRMED_PAYMENT_STATUSES: PaymentStatus[] = ['CAPTURED', 'SUCCEEDED'];

/** Whether an administrator's adjustment adds to or takes from what the Driver is owed. */
export const ADJUSTMENT_SIGN: Record<
  Exclude<DriverEarningAdjustmentType, 'REVERSAL' | 'REFUND_ADJUSTMENT'>,
  1 | -1
> = {
  BONUS: 1,
  INCENTIVE: 1,
  CORRECTION_CREDIT: 1,
  CORRECTION_DEBIT: -1,
  PENALTY: -1,
  DEDUCTION: -1,
};

/** Part 16 component and charge types a policy may count in its earning base. */
export const EARNING_BASE_COMPONENTS = [
  'BASE_FARE',
  'DISTANCE_FARE',
  'TIME_FARE',
  'MINIMUM_FARE_ADJUSTMENT',
  'WAITING_CHARGE',
  'ADDITIONAL_CHARGE',
  'SURGE_ADJUSTMENT',
  'DISCOUNT',
  'TAX',
  'BOOKING_FEE',
  'AIRPORT_SURCHARGE',
  'SPECIAL_SERVICE_FEE',
  'ADDITIONAL_STOP',
  'TOLL',
  'ZONE_SURCHARGE',
  'OTHER',
] as const;

export const LEDGER_SOURCE = {
  EARNING: 'DRIVER_EARNING',
  ADJUSTMENT: 'DRIVER_EARNING_ADJUSTMENT',
  PAYOUT: 'DRIVER_PAYOUT',
} as const;

export const EARNING_MAINTENANCE_LOCK = 'driver-earnings:maintenance';
export const EARNING_REPORT_TIME_ZONE = 'Europe/Lisbon';
