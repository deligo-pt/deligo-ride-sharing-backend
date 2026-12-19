import crypto from 'node:crypto';
import { Prisma, type PaymentRefund, type PaymentRefundStatus } from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { roundMoney, toDecimal } from '../../utils/money';
import { REDACTED } from '../../utils/redact';
import { PaymentErrors } from './payment.errors';

export const jsonValue = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;

export const formatPaymentReference = (now: Date = new Date()): string => {
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `PAY-${day}-${suffix}`;
};

export const amountToString = (value: Prisma.Decimal | string | number): string =>
  roundMoney(value).toFixed(2);

export const amountToNumber = (value: Prisma.Decimal | string | number): number =>
  roundMoney(value).toNumber();

export const parsePositiveAmount = (
  value: unknown,
  options: { max?: string | Prisma.Decimal } = {},
): Prisma.Decimal | null => {
  if (value === null || value === undefined || value === '') return null;
  let decimal: Prisma.Decimal;
  try {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    const raw = typeof value === 'number' ? String(value) : value.trim();
    if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(raw)) return null;
    decimal = new Prisma.Decimal(raw);
  } catch {
    return null;
  }
  if (!decimal.isFinite() || decimal.lessThanOrEqualTo(0)) return null;
  if (decimal.decimalPlaces() > 2) return null;
  const rounded = roundMoney(decimal);
  if (!rounded.equals(decimal)) return null;
  if (options.max !== undefined) {
    const max = new Prisma.Decimal(options.max);
    if (rounded.greaterThan(max)) return null;
  }
  return rounded;
};

export const parseAnyAmount = (value: unknown): Prisma.Decimal => toDecimal(value);

const SENSITIVE_KEY_PATTERN =
  /(cardnumber|card_number|^pan$|cvv|cvc|securitycode|security_code|cardcvc|card_cvc|pin$|cardpin|trackdata|track_data|rawcard|raw_card|secret|token|password|authorization|signature|apikey|api_key|credential)/i;

export const sanitizePaymentPayload = (value: unknown, depth = 0): unknown => {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'object') return value;
  if (depth >= 8) return '[MAX_DEPTH]';
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => sanitizePaymentPayload(item, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = REDACTED;
      continue;
    }
    out[key] = sanitizePaymentPayload(val, depth + 1);
  }
  return out;
};

const FORBIDDEN_CARD_KEYS: ReadonlySet<string> = new Set([
  'cardnumber',
  'pan',
  'cvv',
  'cvc',
  'securitycode',
  'cardcvc',
  'cardpin',
  'trackdata',
  'rawcard',
  'carddata',
  'fullcardnumber',
  'creditcardnumber',
  'debitcardnumber',
]);

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[-_\s]/g, '');

export const containsForbiddenCardFields = (value: unknown, depth = 0): boolean => {
  if (value === null || value === undefined || typeof value !== 'object' || depth > 8) return false;
  if (Array.isArray(value))
    return value.some((item) => containsForbiddenCardFields(item, depth + 1));
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_CARD_KEYS.has(normalizeKey(key))) return true;
    if (containsForbiddenCardFields(val, depth + 1)) return true;
  }
  return false;
};

export const scopedCreateIdempotencyKey = (customerId: string, key: string): string =>
  `payment:create:${customerId}:${key}`;

export const attemptIdempotencyKey = (
  paymentId: string,
  attemptNumber: number,
  scope: string,
): string => `payment:${paymentId}:attempt:${attemptNumber}:${scope}`;

export const captureIdempotencyKey = (paymentId: string): string => `payment:${paymentId}:capture`;

export const retryIdempotencyKey = (paymentId: string, key: string): string =>
  `payment:${paymentId}:retry:${key}`;

export const refundIdempotencyKey = (paymentId: string, key: string): string =>
  `payment:${paymentId}:refund:${key}`;

export const part21RefundIdempotencyKey = (refundId: string): string =>
  `payment:refund:part21:${refundId}`;

export const sumRefundAmounts = (
  refunds: Array<Pick<PaymentRefund, 'amount' | 'status'>>,
  statuses: readonly PaymentRefundStatus[],
): Prisma.Decimal =>
  refunds
    .filter((refund) => statuses.includes(refund.status))
    .reduce((total, refund) => total.plus(roundMoney(refund.amount)), new Prisma.Decimal(0));

export const refundStatusesReservingBalance: readonly PaymentRefundStatus[] = [
  'PENDING',
  'PROCESSING',
  'SUCCEEDED',
];

export const basePaidStatus = (paymentType: string): 'CAPTURED' | 'SUCCEEDED' =>
  paymentType === 'IMMEDIATE' ? 'SUCCEEDED' : 'CAPTURED';

export const deriveRefundStatus = (
  payment: { paymentType: string; amount: Prisma.Decimal },
  refunds: Array<Pick<PaymentRefund, 'amount' | 'status'>>,
): 'REFUND_PENDING' | 'PARTIALLY_REFUNDED' | 'REFUNDED' | 'CAPTURED' | 'SUCCEEDED' => {
  const succeeded = sumRefundAmounts(refunds, ['SUCCEEDED']);
  const pending = sumRefundAmounts(refunds, ['PENDING', 'PROCESSING']);
  const total = roundMoney(payment.amount);
  if (succeeded.greaterThanOrEqualTo(total) && total.greaterThan(0)) return 'REFUNDED';
  if (succeeded.greaterThan(0)) return 'PARTIALLY_REFUNDED';
  if (pending.greaterThan(0)) return 'REFUND_PENDING';
  return basePaidStatus(payment.paymentType);
};

export const normalizeWebhookEventType = (type: string): string =>
  type.trim().toLowerCase().replace(/_/g, '.').replace(/\s+/g, '.');

export const isPaymentStatus = (value: string): boolean =>
  [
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
  ].includes(value);

export const safeMessage = (value: unknown): string => {
  const text =
    value instanceof Error ? value.message : typeof value === 'string' ? value : 'Unknown error';
  return text.split('\n')[0].slice(0, 500);
};

export const parseDateOrNull = (value: string | null | undefined): Date | null => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export interface AuthoritativeRideFare {
  rideId: string;
  customerId: string;
  amount: Prisma.Decimal;
  currency: string;
  fareReference: string | null;
  source: 'FINAL' | 'ESTIMATE';
  paymentMethodReference: string | null;
  ridePaymentMethod: string | null;
}

type FareDb = Pick<TransactionClient, 'ride' | 'rideFare' | 'fareAdjustment'>;

export const resolveAuthoritativeRideFare = async (
  db: FareDb,
  rideId: string,
): Promise<AuthoritativeRideFare> => {
  const ride = await db.ride.findFirst({
    where: { id: rideId, isDeleted: false },
    select: {
      id: true,
      customerId: true,
      currency: true,
      estimatedFare: true,
      fareQuoteId: true,
      paymentMethod: true,
      paymentMethodReference: true,
    },
  });
  if (!ride) throw PaymentErrors.rideNotFound();

  const rideFare = await db.rideFare.findUnique({
    where: { rideId: ride.id },
    select: { id: true, finalPayableAmount: true, currency: true },
  });
  if (rideFare) {
    const latestAdjustment = await db.fareAdjustment.findFirst({
      where: { rideFareId: rideFare.id, approvalStatus: 'APPROVED' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { adjustedAmount: true },
    });
    const amount = roundMoney(latestAdjustment?.adjustedAmount ?? rideFare.finalPayableAmount);
    return {
      rideId: ride.id,
      customerId: ride.customerId,
      amount,
      currency: (rideFare.currency || ride.currency || 'EUR').toUpperCase(),
      fareReference: rideFare.id,
      source: 'FINAL',
      paymentMethodReference: ride.paymentMethodReference,
      ridePaymentMethod: ride.paymentMethod,
    };
  }

  const amount = roundMoney(ride.estimatedFare);
  if (!amount.isFinite() || amount.lessThanOrEqualTo(0)) {
    throw PaymentErrors.fareNotAvailable();
  }
  return {
    rideId: ride.id,
    customerId: ride.customerId,
    amount,
    currency: (ride.currency || 'EUR').toUpperCase(),
    fareReference: ride.fareQuoteId ?? null,
    source: 'ESTIMATE',
    paymentMethodReference: ride.paymentMethodReference,
    ridePaymentMethod: ride.paymentMethod,
  };
};
