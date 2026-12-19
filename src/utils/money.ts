import { Prisma } from '@prisma/client';

/**
 * Part 16 §17 — safe monetary arithmetic.
 *
 * Every financial total is computed with `Prisma.Decimal` (decimal.js) and rounded half-up at the
 * defined currency precision. Ordinary JavaScript floating-point math is never used for money.
 * Component amounts are rounded individually to cents, and the final payable amount is the sum of
 * the displayed rounded components so the breakdown always matches the stored total.
 */

export type MoneyInput = unknown;

export const MONEY_SCALE = 2;
export const QUANTITY_SCALE = 2;
export const RATE_SCALE = 4;

export const D = Prisma.Decimal;
export const ROUND_HALF_UP = Prisma.Decimal.ROUND_HALF_UP;

export const ZERO = new Prisma.Decimal(0);
export const ONE = new Prisma.Decimal(1);
export const HUNDRED = new Prisma.Decimal(100);

export const toDecimal = (value: MoneyInput, fallback = ZERO): Prisma.Decimal => {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? new Prisma.Decimal(value) : fallback;
  }
  if (typeof value === 'string') {
    try {
      const parsed = new Prisma.Decimal(value);
      return parsed.isFinite() ? parsed : fallback;
    } catch {
      return fallback;
    }
  }
  if (value instanceof Prisma.Decimal) return value.isFinite() ? value : fallback;
  if (
    typeof value === 'object' &&
    typeof (value as { toString?: unknown }).toString === 'function'
  ) {
    try {
      const parsed = new Prisma.Decimal((value as { toString(): string }).toString());
      return parsed.isFinite() ? parsed : fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
};

export const roundMoney = (value: MoneyInput): Prisma.Decimal =>
  toDecimal(value).toDecimalPlaces(MONEY_SCALE, ROUND_HALF_UP);

export const roundQuantity = (value: MoneyInput, scale = QUANTITY_SCALE): Prisma.Decimal =>
  toDecimal(value).toDecimalPlaces(scale, ROUND_HALF_UP);

export const roundRate = (value: MoneyInput): Prisma.Decimal =>
  toDecimal(value).toDecimalPlaces(RATE_SCALE, ROUND_HALF_UP);

export const add = (...values: MoneyInput[]): Prisma.Decimal =>
  values.reduce<Prisma.Decimal>((acc, value) => acc.plus(toDecimal(value)), ZERO);

export const subtract = (left: MoneyInput, right: MoneyInput): Prisma.Decimal =>
  toDecimal(left).minus(toDecimal(right));

export const multiply = (left: MoneyInput, right: MoneyInput): Prisma.Decimal =>
  toDecimal(left).times(toDecimal(right));

export const divide = (left: MoneyInput, right: MoneyInput): Prisma.Decimal => {
  const divisor = toDecimal(right);
  if (divisor.isZero()) return ZERO;
  return toDecimal(left).div(divisor);
};

export const maxDecimal = (left: MoneyInput, right: MoneyInput): Prisma.Decimal => {
  const a = toDecimal(left);
  const b = toDecimal(right);
  return a.greaterThanOrEqualTo(b) ? a : b;
};

export const minDecimal = (left: MoneyInput, right: MoneyInput): Prisma.Decimal => {
  const a = toDecimal(left);
  const b = toDecimal(right);
  return a.lessThanOrEqualTo(b) ? a : b;
};

export const clampZero = (value: MoneyInput): Prisma.Decimal => {
  const amount = toDecimal(value);
  return amount.isNegative() ? ZERO : amount;
};

export const toMoneyNumber = (value: MoneyInput): number => roundMoney(value).toNumber();

export const toFixedMoney = (value: MoneyInput): string => roundMoney(value).toFixed(MONEY_SCALE);

export const isSameMoney = (left: MoneyInput, right: MoneyInput): boolean =>
  roundMoney(left).equals(roundMoney(right));
