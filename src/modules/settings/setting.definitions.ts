import { config } from '../../config';
import {
  ADMIN_REASONS,
  CUSTOMER_REASONS,
  DRIVER_REASONS,
} from '../cancellation-refund/cancellation-refund.constant';

/**
 * Setting definitions (Global Settings spec §2). A definition is the authority for a key's type,
 * bounds, visibility and criticality; the database holds its current value.
 *
 * `defaultValue` is what a missing row is seeded with. It comes from the environment-derived
 * configuration, so a deployment that overrides an environment variable keeps its behaviour on the
 * first start. After that the database row is authoritative and the variable no longer changes it
 * (ADR-012).
 */

export type SettingValueTypeName =
  | 'STRING'
  | 'INTEGER'
  | 'BOOLEAN'
  | 'ENUM'
  | 'STRING_LIST'
  | 'JSON';

export interface SettingDefinition<T extends SettingValueTypeName = SettingValueTypeName> {
  valueType: T;
  ownerModule: string;
  description: string;
  defaultValue?: unknown;
  isPublic?: boolean;
  isCritical: boolean;
  /** A change needs a second administrator. */
  requiresApproval?: boolean;
  /** Serve the last value read for this long when the database and Redis cannot answer. */
  maxStaleSeconds?: number;
  min?: number;
  max?: number;
  allowedValues?: readonly string[];
  maxItems?: number;
}

/** Tunables may be served briefly stale during an outage. Everything else fails closed. */
const TUNABLE_STALE_SECONDS = 300;

type Extra = Partial<Omit<SettingDefinition, 'valueType' | 'ownerModule' | 'description'>>;

const define = <T extends SettingValueTypeName>(
  valueType: T,
  ownerModule: string,
  description: string,
  defaultValue: unknown,
  extra: Extra = {},
): SettingDefinition<T> => ({
  valueType,
  ownerModule,
  description,
  defaultValue,
  isCritical: true,
  ...extra,
});

const int = (
  owner: string,
  description: string,
  value: number,
  min: number,
  max: number,
  extra: Extra = {},
) => define('INTEGER', owner, description, value, { min, max, ...extra });

const bool = (owner: string, description: string, value: boolean, extra: Extra = {}) =>
  define('BOOLEAN', owner, description, value, extra);

const meters = (km: number): number => Math.round(km * 1_000);

const dispatchTunable = { maxStaleSeconds: TUNABLE_STALE_SECONDS } as const;

export const SETTING_DEFINITIONS = {
  // ── Dispatch (Part 14)
  'dispatch.search.initial_radius_meters': int(
    'dispatch',
    'Search radius of the first matching round.',
    meters(config.dispatch.initialRadiusKm),
    100,
    100_000,
    dispatchTunable,
  ),
  'dispatch.search.expansion_step_meters': int(
    'dispatch',
    'Radius added by each further round.',
    meters(config.dispatch.radiusStepKm),
    100,
    100_000,
    dispatchTunable,
  ),
  'dispatch.search.max_radius_meters': int(
    'dispatch',
    'Largest search radius.',
    meters(config.dispatch.maxRadiusKm),
    100,
    200_000,
    dispatchTunable,
  ),
  'dispatch.search.max_rounds': int(
    'dispatch',
    'Maximum radius expansion rounds.',
    config.dispatch.maxRounds,
    1,
    50,
    dispatchTunable,
  ),
  'dispatch.session.max_search_rounds': int(
    'dispatch',
    'Matching rounds before a search is exhausted.',
    config.dispatch.maxSearchRounds,
    1,
    100,
    dispatchTunable,
  ),
  'dispatch.session.max_duration_seconds': int(
    'dispatch',
    'Longest time a ride is searched for.',
    config.dispatch.maxDurationSeconds,
    10,
    86_400,
    dispatchTunable,
  ),
  'dispatch.session.retry_delay_seconds': int(
    'dispatch',
    'Pause between matching rounds.',
    config.dispatch.retryDelaySeconds,
    0,
    3_600,
    dispatchTunable,
  ),
  'dispatch.session.stuck_grace_seconds': int(
    'dispatch',
    'Delay before a stalled session is reconciled.',
    config.dispatch.stuckSessionGraceSeconds,
    5,
    3_600,
    dispatchTunable,
  ),
  'dispatch.offer.timeout_seconds': int(
    'dispatch',
    'Time a Driver has to answer an offer.',
    config.dispatch.offerTimeoutSeconds,
    5,
    3_600,
    dispatchTunable,
  ),
  'dispatch.offer.batch_size_count': int(
    'dispatch',
    'Drivers offered a ride at the same time.',
    config.dispatch.offerBatchSize,
    1,
    20,
    dispatchTunable,
  ),
  'dispatch.offer.max_simultaneous_per_driver_count': int(
    'dispatch',
    'Live offers one Driver may hold.',
    config.dispatch.maxOffersPerDriver,
    1,
    10,
    dispatchTunable,
  ),
  'dispatch.offer.disclosure_level': define(
    'ENUM',
    'dispatch',
    'How much of a ride an offer discloses.',
    config.dispatch.offerDisclosure,
    { allowedValues: ['MINIMAL', 'STANDARD'], ...dispatchTunable },
  ),
  'dispatch.offer.push_fallback.enabled': bool(
    'dispatch',
    'Send offers by push as well.',
    config.dispatch.pushFallbackEnabled,
    dispatchTunable,
  ),
  'dispatch.driver.location_freshness_seconds': int(
    'dispatch',
    'Age after which a Driver location is ignored.',
    config.dispatch.locationFreshnessSeconds,
    10,
    3_600,
    dispatchTunable,
  ),
  'dispatch.reservation.ttl_seconds': int(
    'dispatch',
    'Lifetime of a Driver reservation.',
    config.dispatch.reservationTtlSeconds,
    5,
    7_200,
    dispatchTunable,
  ),
  'dispatch.reservation.grace_seconds': int(
    'dispatch',
    'Margin added to the offer timeout for reservations.',
    config.dispatch.reservationGraceSeconds,
    0,
    300,
    dispatchTunable,
  ),
  'dispatch.reservation.persistent.enabled': bool(
    'dispatch',
    'Persist Driver reservations in the database.',
    config.dispatch.persistentReservationsEnabled,
    dispatchTunable,
  ),
  'dispatch.ranking.mode': define(
    'ENUM',
    'dispatch',
    'How candidates are ranked.',
    config.dispatch.rankingMode,
    { allowedValues: ['DISTANCE', 'DISTANCE_ETA'], ...dispatchTunable },
  ),
  'dispatch.reassignment.auto_cases': define(
    'STRING_LIST',
    'dispatch',
    'Cases that reassign a ride automatically.',
    config.dispatch.autoReassignCases,
    { maxItems: 20, ...dispatchTunable },
  ),

  // ── Rides (Part 13)
  'rides.idempotency.retention_hours': int(
    'ride',
    'How long a ride request idempotency key is remembered.',
    config.ride.idempotencyRetentionHours,
    1,
    168,
  ),
  'rides.service_area.enforced': bool(
    'ride',
    'Refuse rides outside the service areas.',
    config.ride.serviceAreaEnforced,
    { isPublic: true },
  ),
  'rides.service_area.supported_list': define(
    'STRING_LIST',
    'ride',
    'Areas the platform serves.',
    config.ride.supportedServiceAreas,
    { isPublic: true, maxItems: 500 },
  ),
  'rides.payment_method.required': bool(
    'ride',
    'A ride request needs a payment method.',
    config.ride.requirePaymentMethod,
    { isPublic: true },
  ),
  'rides.arrival.location_required': bool(
    'ride',
    'A Driver must report a location to mark arrival.',
    config.ride.requireArrivalLocation,
  ),
  'rides.dispatch.expiry_minutes': int(
    'ride',
    'Minutes before an unmatched ride expires.',
    config.ride.dispatchExpiryMinutes,
    1,
    120,
  ),
  'rides.scheduled.dispatch_grace_minutes': int(
    'ride',
    'Latest dispatch of a scheduled ride after its pickup time.',
    config.scheduledRides.dispatchGraceMs / 60_000,
    0,
    120,
  ),
  'rides.scheduled.busy_retry_seconds': int(
    'ride',
    'Retry delay while the Customer is on another ride.',
    config.scheduledRides.busyRetryDelayMs / 1_000,
    1,
    3_600,
  ),
  'rides.scheduled.max_busy_retries_count': int(
    'ride',
    'Retries before a scheduled ride is cancelled.',
    config.scheduledRides.maxBusyRetries,
    0,
    100,
  ),
  'location.arrival.distance_meters': int(
    'location',
    'Distance from the pickup within which arrival is accepted.',
    meters(config.ride.driverArrivalRadiusKm),
    10,
    50_000,
  ),

  // ── Real-Time Location Tracking (Part 15). Runtime tunables use ConfigProvider only.
  'location.update.intervals_seconds': define(
    'JSON',
    'location',
    'Suggested GPS update interval in seconds per Driver state.',
    config.location.updateIntervalsSeconds,
    { ...dispatchTunable },
  ),
  'location.cache.ttl_seconds': int(
    'location',
    'Lifetime of the latest Driver location cache entry.',
    config.location.cacheTtlSeconds,
    5,
    3_600,
    dispatchTunable,
  ),
  'location.accuracy.max_meters': int(
    'location',
    'Largest GPS accuracy in meters accepted as valid.',
    config.location.accuracyMaxMeters,
    1,
    5_000,
    dispatchTunable,
  ),
  'location.update.max_age_seconds': int(
    'location',
    'Oldest accepted device location timestamp age in seconds.',
    config.location.updateMaxAgeSeconds,
    5,
    3_600,
    dispatchTunable,
  ),
  'location.validation.max_speed_kmh': int(
    'location',
    'Largest physically plausible reported speed in km/h.',
    config.location.validationMaxSpeedKmh,
    50,
    1_000,
    dispatchTunable,
  ),
  'location.suspicion.enabled': bool(
    'location',
    'Flag suspicious GPS movement patterns as risk signals.',
    config.location.suspicionEnabled,
    dispatchTunable,
  ),
  'location.suspicion.max_speed_kmh': int(
    'location',
    'Implied movement speed above which an update is suspicious.',
    config.location.suspicionMaxSpeedKmh,
    50,
    1_000,
    dispatchTunable,
  ),
  'location.suspicion.max_jump_meters': int(
    'location',
    'Single-update location jump treated as suspicious.',
    config.location.suspicionMaxJumpMeters,
    100,
    100_000,
    dispatchTunable,
  ),
  'location.history.storage_strategy': define(
    'ENUM',
    'location',
    'Which validated GPS updates are persisted to location history.',
    config.location.historyStorageStrategy,
    { allowedValues: ['ALL_VALID', 'SAMPLED', 'RIDE_ONLY', 'OFF'], ...dispatchTunable },
  ),
  'location.history.sample_interval_seconds': int(
    'location',
    'Minimum interval between sampled history records.',
    config.location.historySampleIntervalSeconds,
    1,
    3_600,
    dispatchTunable,
  ),

  // ── Fare Calculation & Pricing (Part 16). Runtime tunables use ConfigProvider only.
  'pricing.quote.expiry_minutes': int(
    'pricing',
    'Minutes a FareQuote remains valid before it expires.',
    config.pricing.quoteExpiryMinutes,
    1,
    1440,
    dispatchTunable,
  ),
  'pricing.distance.max_billable_km': int(
    'pricing',
    'Largest billable distance accepted for a single Ride.',
    config.pricing.maxBillableDistanceKm,
    1,
    100_000,
    dispatchTunable,
  ),
  'pricing.distance.max_deviation_factor': int(
    'pricing',
    'Largest accepted ratio between final and estimated distance.',
    3,
    1,
    100,
    dispatchTunable,
  ),
  'pricing.distance.deviation_grace_km': int(
    'pricing',
    'Extra kilometres allowed above the estimated route distance.',
    10,
    0,
    10_000,
    dispatchTunable,
  ),
  'pricing.distance.fallback_strategy': define(
    'ENUM',
    'pricing',
    'Approved fallback when Part 15 tracking cannot verify the final distance.',
    'ROUTING',
    { allowedValues: ['ROUTING', 'MANUAL_REVIEW'], ...dispatchTunable },
  ),
  'pricing.distance.max_average_speed_kmh': int(
    'pricing',
    'Largest plausible average speed implied by final distance and Ride duration.',
    240,
    10,
    1000,
    dispatchTunable,
  ),
  'pricing.duration.max_billable_minutes': int(
    'pricing',
    'Largest billable Ride duration in minutes.',
    config.pricing.maxBillableDurationMinutes,
    1,
    10_080,
    dispatchTunable,
  ),
  'pricing.duration.max_deviation_factor': int(
    'pricing',
    'Largest accepted ratio between final and estimated duration.',
    3,
    1,
    100,
    dispatchTunable,
  ),
  'pricing.duration.deviation_grace_minutes': int(
    'pricing',
    'Extra minutes allowed above the estimated duration.',
    30,
    0,
    10_080,
    dispatchTunable,
  ),
  'pricing.waiting.max_minutes': int(
    'pricing',
    'Largest waiting duration accepted for a Ride.',
    180,
    0,
    1440,
    dispatchTunable,
  ),
  'pricing.tolls.max_amount': int(
    'pricing',
    'Largest toll pass-through amount accepted per Ride.',
    200,
    0,
    10_000,
    dispatchTunable,
  ),
  'pricing.surge.enabled': bool(
    'pricing',
    'Whether optional surge pricing may be applied to new estimates and final fares.',
    config.pricing.surgeEnabled,
    { ...dispatchTunable, requiresApproval: true },
  ),
  'pricing.surge.max_multiplier': int(
    'pricing',
    'Largest permitted surge multiplier.',
    config.pricing.surgeMaxMultiplier,
    1,
    10,
    dispatchTunable,
  ),
  'pricing.maintenance.interval_seconds': int(
    'pricing',
    'Interval between pricing maintenance sweep runs in seconds.',
    config.pricing.maintenanceIntervalSeconds,
    5,
    3600,
    dispatchTunable,
  ),
  'pricing.recovery.enabled': bool(
    'pricing',
    'Retry safe final fare calculations for completed Rides without a final fare.',
    true,
    dispatchTunable,
  ),
  'pricing.reconciliation.enabled': bool(
    'pricing',
    'Run pricing reconciliation against payment records and downstream events.',
    true,
    dispatchTunable,
  ),
  'location.trip_data.min_accuracy_meters': int(
    'location',
    'Largest GPS accuracy in meters used for verified trip distance.',
    config.pricing.tripDataMinAccuracyMeters,
    1,
    5000,
    dispatchTunable,
  ),
  'location.trip_data.max_gap_seconds': int(
    'location',
    'Largest gap between consecutive GPS points before a segment is not counted.',
    config.pricing.tripDataMaxGapSeconds,
    5,
    3600,
    dispatchTunable,
  ),
  'location.trip_data.min_coverage_percent': int(
    'location',
    'Minimum tracking coverage percentage required for verified final distance.',
    config.pricing.tripDataMinCoveragePercent,
    0,
    100,
    dispatchTunable,
  ),

  // ── Approvals (Admin spec 5) and the exceptional ride path (ADR-015)
  'admin.approval.expiry_hours': int(
    'admin',
    'Hours a request may wait for its second administrator.',
    72,
    1,
    720,
  ),
  'rides.in_progress_cancellation.enabled': bool(
    'ride',
    'Administrators may request the exceptional termination of a ride in progress.',
    false,
    { requiresApproval: true },
  ),

  // ── Driver-Operator association (Part 6)
  'associations.driver_initiation.enabled': bool(
    'association',
    'Drivers may request an association.',
    config.association.allowDriverInitiated,
    { isPublic: true },
  ),
  'associations.termination.confirmation_required': bool(
    'association',
    'A termination needs the other party to confirm.',
    config.association.requireTerminationConfirmation,
    { isPublic: true },
  ),
  'associations.contract.required_on_activation': bool(
    'association',
    'An association needs a signed contract to become active.',
    config.association.requireContractOnActivation,
    { requiresApproval: true },
  ),

  // ── Eligibility (Part 9). Production forces all three on, whatever is stored.
  'eligibility.vehicle_documents.required': bool(
    'eligibility',
    'Vehicle documents are required for dispatch.',
    config.dispatch.requireVehicleDocuments,
    { requiresApproval: true },
  ),
  'eligibility.vehicle_document_expiry.required': bool(
    'eligibility',
    'Vehicle documents need an expiry date.',
    config.dispatch.requireVehicleDocumentExpiry,
    { requiresApproval: true },
  ),
  'eligibility.operator_licence_expiry.required': bool(
    'eligibility',
    'An Operator licence needs an expiry date.',
    config.dispatch.requireOperatorLicenceExpiry,
    { requiresApproval: true },
  ),

  // ── Customers (Customer Management spec 1.6). Values are PROVISIONAL business proposals.
  'customers.address.max_count': int(
    'customers',
    'Saved addresses one Customer may have.',
    10,
    1,
    100,
  ),
  'customers.address.region_check': define(
    'ENUM',
    'customers',
    'How saved coordinates are sanity checked.',
    'PORTUGAL_ENVELOPE',
    { allowedValues: ['PORTUGAL_ENVELOPE', 'GLOBAL_RANGE_ONLY'] },
  ),
  'customers.emergency_contact.max_count': int(
    'customers',
    'Emergency contacts one Customer may have.',
    3,
    1,
    10,
  ),
  'customers.emergency_contact.add_cooldown_seconds': int(
    'customers',
    'Pause between two emergency contacts being added.',
    60,
    0,
    3_600,
  ),
  'customers.booking.require_verified_phone': bool(
    'customers',
    'Booking readiness asks for a verified phone.',
    true,
  ),
  'customers.booking.required_profile_fields': define(
    'STRING_LIST',
    'customers',
    'Profile fields booking readiness asks for.',
    ['firstName'],
    { allowedValues: ['firstName', 'lastName'], maxItems: 2 },
  ),
  'customers.self_deactivation.enabled': bool(
    'customers',
    'Customers may deactivate their own profile.',
    false,
  ),

  // ── Cancellation reasons (Part 21 §5)
  'cancellation.reasons.customer': define(
    'STRING_LIST',
    'cancellation-refund',
    'Reasons a customer can choose when cancelling a ride.',
    CUSTOMER_REASONS,
    { isPublic: true, maxItems: 30 },
  ),
  'cancellation.reasons.driver': define(
    'STRING_LIST',
    'cancellation-refund',
    'Reasons a driver can choose when cancelling a ride.',
    DRIVER_REASONS,
    { isPublic: true, maxItems: 30 },
  ),
  'cancellation.reasons.admin': define(
    'STRING_LIST',
    'cancellation-refund',
    'Reasons an administrator can choose when cancelling a ride.',
    ADMIN_REASONS,
    { maxItems: 30 },
  ),
  'cancellation.reasons.other_requires_explanation': bool(
    'cancellation-refund',
    'The reason OTHER needs an explanation.',
    false,
    { isPublic: true },
  ),
} as const;

export type SettingKey = keyof typeof SETTING_DEFINITIONS;

type Definitions = typeof SETTING_DEFINITIONS;

export type KeyOfType<T extends SettingValueTypeName> = {
  [K in SettingKey]: Definitions[K]['valueType'] extends T ? K : never;
}[SettingKey];

export const SETTING_KEYS = Object.keys(SETTING_DEFINITIONS) as SettingKey[];

export const settingDefinition = (key: SettingKey): SettingDefinition => SETTING_DEFINITIONS[key];

export const SETTING_KEY_PATTERN =
  /^[a-z][a-z0-9]*(_[a-z0-9]+)*(\.[a-z][a-z0-9]*(_[a-z0-9]+)*){1,4}$/;

/** Returns why a value is not acceptable for a definition, or null when it is. */
export const settingValueProblem = (def: SettingDefinition, value: unknown): string | null => {
  if (value === null || value === undefined) return 'no value';
  switch (def.valueType) {
    case 'INTEGER':
      if (typeof value !== 'number' || !Number.isInteger(value)) return 'must be an integer';
      if (def.min !== undefined && value < def.min) return `must be at least ${def.min}`;
      if (def.max !== undefined && value > def.max) return `must be at most ${def.max}`;
      return null;
    case 'BOOLEAN':
      return typeof value === 'boolean' ? null : 'must be a boolean';
    case 'STRING':
      return typeof value === 'string' ? null : 'must be a string';
    case 'ENUM':
      return typeof value === 'string' && (def.allowedValues ?? []).includes(value)
        ? null
        : `must be one of ${(def.allowedValues ?? []).join(', ')}`;
    case 'STRING_LIST':
      if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
        return 'must be a list of strings';
      }
      return def.maxItems !== undefined && value.length > def.maxItems
        ? `must hold at most ${def.maxItems} items`
        : null;
    case 'JSON':
      return typeof value === 'object' ? null : 'must be a JSON object or array';
  }
};
