import type { FareComponentType } from './pricing.interface';

/** Stored on every quote, final fare and snapshot; changes only with an explicit calculation update. */
export const CALCULATION_VERSION = '16.1';

export const PRICING_MODULE = 'pricing';

/** The order in which components are applied (Part 16 §13.2 / §14.2). */
export const FARE_COMPONENT_ORDER: readonly FareComponentType[] = [
  'BASE_FARE',
  'DISTANCE_FARE',
  'TIME_FARE',
  'MINIMUM_FARE_ADJUSTMENT',
  'WAITING_CHARGE',
  'ADDITIONAL_CHARGE',
  'SURGE_ADJUSTMENT',
  'DISCOUNT',
  'TAX',
];

export const PRICING_CURRENCY_SUPPORTED = ['EUR'] as const;

export const PRICING_EVENT_NAMES = {
  QUOTE_CREATED: 'fare.quote.created',
  FINAL_CALCULATED: 'fare.final.calculated',
  ADJUSTED: 'fare.adjusted',
  RIDE_COMPLETED: 'ride.completed',
} as const;

export const PRICING_AUDIT_EVENTS = {
  CONFIG_CREATED: 'pricing.config.created',
  CONFIG_UPDATED: 'pricing.config.updated',
  CONFIG_ACTIVATED: 'pricing.config.activated',
  CONFIG_SCHEDULED: 'pricing.config.scheduled',
  CONFIG_DEACTIVATED: 'pricing.config.deactivated',
  FARE_ADJUSTED: 'pricing.fare.adjusted',
} as const;

export const DEFAULT_WAITING_SOURCE = 'RIDE_ARRIVED_TO_STARTED';

export const FARE_ADJUSTMENT_IDEMPOTENCY_HEADER = 'Idempotency-Key';

export const PRICING_CONFIG_SCOPE_NOTE =
  'A pricing configuration used for an existing FareQuote stays identifiable after activation changes.';
