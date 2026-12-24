import 'dotenv/config';
import { z } from 'zod';

const PLACEHOLDER_SECRET_MARKERS = [
  'your_',
  'change_in_production',
  'changeme',
  'change_in_prod',
  'deligo_dev_',
  'deligo_development',
  'mock_',
] as const;

const looksLikePlaceholder = (value: string): boolean => {
  const lower = value.toLowerCase();
  return PLACEHOLDER_SECRET_MARKERS.some((marker) => lower.includes(marker));
};

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);

const boolOptIn = z.preprocess(
  (val) =>
    typeof val === 'string' && val.trim() !== '' ? val.trim().toLowerCase() === 'true' : undefined,
  z.boolean().optional(),
);

const upperEnum = <const T extends readonly [string, ...string[]]>(
  values: T,
  fallback: T[number],
) =>
  z.preprocess(
    (val) => (typeof val === 'string' && val.trim() !== '' ? val.trim().toUpperCase() : fallback),
    z.enum(values),
  );

const envObject = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  /** Which deployment this is. NODE_ENV only says how the code runs. Derived from it when unset. */
  APP_ENV: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() !== '' ? val.trim().toUpperCase() : undefined),
    z.enum(['LOCAL', 'DEVELOPMENT', 'TEST', 'STAGING', 'PRODUCTION']).optional(),
  ),
  RELEASE_VERSION: z.string().trim().max(100).default('dev'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  LOG_FORMAT: z.enum(['json', 'pretty']).optional(),
  HTTP_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(120_000),
  HTTP_KEEP_ALIVE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(65_000),
  HTTP_MAX_CONNECTIONS: z.coerce.number().int().min(0).default(0),
  SHUTDOWN_DRAIN_SECONDS: z.coerce.number().int().min(0).max(120).optional(),
  SHUTDOWN_TIMEOUT_SECONDS: z.coerce.number().int().min(10).max(300).default(30),
  /** At least 2: the startup lock holds one connection while the startup data uses another. */
  DATABASE_POOL_MAX: z.coerce.number().int().min(2).max(200).default(10),
  DATABASE_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(0).max(120_000).default(10_000),
  DATABASE_SLOW_QUERY_MS: z.coerce.number().int().min(0).default(500),
  INTERNAL_PORT: z.coerce.number().int().min(0).max(65_535).default(0),
  INTERNAL_HOST: z.string().trim().min(1).default('127.0.0.1'),
  TRACING_ENABLED: boolOptIn,
  JOB_TIMEOUT_SECONDS: z.coerce.number().int().min(0).max(86_400).default(600),
  CIRCUIT_BREAKER_FAILURE_THRESHOLD: z.coerce.number().int().min(0).max(1_000).default(5),
  CIRCUIT_BREAKER_OPEN_SECONDS: z.coerce.number().int().min(1).max(3_600).default(30),
  SAMESITE_COOKIE: z.enum(['lax', 'strict', 'none']).default('lax'),
  PORT: z.coerce.number().positive().default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL must be set'),
  SUPER_ADMIN_EMAIL: z.string().optional(),
  SUPER_ADMIN_PASSWORD: z.string().optional(),
  SUPER_ADMIN_FIRST_NAME: z.string().optional(),
  SUPER_ADMIN_LAST_NAME: z.string().optional(),
  SUPER_ADMIN_PHONE: z.string().optional(),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  JWT_ACCESS_SECRET: z.string().min(32).optional(),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  JWT_REFRESH_EXPIRES_IN_DEFAULT: z.string().default('1d'),
  JWT_REFRESH_EXPIRES_IN_REMEMBER: z.string().default('30d'),
  BCRYPT_SALT_ROUNDS: z.coerce.number().min(10).max(14).default(12),

  ARGON2_MEMORY_KIB: z.coerce.number().int().min(19_456).max(1_048_576).default(19_456),
  ARGON2_ITERATIONS: z.coerce.number().int().min(2).max(20).default(2),
  ARGON2_PARALLELISM: z.coerce.number().int().min(1).max(16).default(1),

  ADMIN_SESSION_IDLE_TIMEOUT_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
  ADMIN_SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(12).default(8),
  CORS_ORIGIN: z.string().optional(),
  ALLOWED_ORIGINS: z.string().optional(),
  OTP_EXPIRES_IN_SECONDS: z.coerce.number().default(300),
  SIGNUP_SESSION_TTL_SECONDS: z.coerce.number().default(900),
  SMTP_HOST: z.string().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_SECURE: z.preprocess((val) => val === 'true' || val === true, z.boolean()).default(false),
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  EMAIL_FROM_NAME: z.string().default('Deligo Ride'),
  EMAIL_FROM_ADDRESS: z.string().default('noreply@deligo.com'),
  RUSTFS_ENDPOINT: z
    .string()
    .url('RUSTFS_ENDPOINT must be a valid URL (e.g. http://localhost:9000)'),
  RUSTFS_REGION: z.string().min(1).default('us-east-1'),
  RUSTFS_ACCESS_KEY: z.string().min(1, 'RUSTFS_ACCESS_KEY must be set'),
  RUSTFS_SECRET_KEY: z.string().min(1, 'RUSTFS_SECRET_KEY must be set'),
  RUSTFS_BUCKET: z.string().min(1, 'RUSTFS_BUCKET must be set'),
  RUSTFS_PRIVATE_BUCKET: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z.string().trim().optional(),
  ),

  RUSTFS_SIGNING_ENDPOINT: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z.string().url('RUSTFS_SIGNING_ENDPOINT must be a valid URL').optional(),
  ),
  DRIVER_DOCUMENT_ORPHAN_RETENTION_HOURS: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z.coerce.number().int().min(2).max(8760).default(24),
  ),
  RUSTFS_SIGNED_URL_TTL_SECONDS: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z.coerce.number().int().min(1).max(300).default(120),
  ),
  UPLOAD_ALLOWED_URL_HOSTS: z.string().optional(),
  RUSTFS_PUBLIC_URL: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z.string().url('RUSTFS_PUBLIC_URL must be a valid URL').optional(),
  ),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  FIREBASE_SERVICE_ACCOUNT_PATH: z.string().default('./firebase-service-account.json'),
  RESEND_API_KEY: z.string().optional(),
  MAPBOX_ACCESS_TOKEN: z.string().optional(),

  LOCAL_TEST_BYPASS_OPERATOR_RULES: boolOptIn,
  PRISMA_LOG_QUERIES: boolOptIn,
  DATA_ENCRYPTION_KEY: z
    .string()
    .optional()
    .refine(
      (value) => !value || Buffer.from(value, 'base64').length === 32,
      'DATA_ENCRYPTION_KEY must be 32 bytes, base64 encoded',
    ),

  ADMIN_STEP_UP_ENFORCED: boolOptIn,

  // On unless the value is the literal "false" (a typo keeps MFA on). Allowed in every environment.
  ADMIN_MFA_ENABLED: z
    .preprocess(
      (val) =>
        val === false || (typeof val === 'string' && val.trim().toLowerCase() === 'false')
          ? false
          : true,
      z.boolean(),
    )
    .default(true),

  REQUIRE_VEHICLE_DOCUMENTS_FOR_DISPATCH: boolOptIn,

  REQUIRE_VEHICLE_DOCUMENT_EXPIRY_FOR_DISPATCH: boolOptIn,

  REQUIRE_OPERATOR_LICENCE_EXPIRY_FOR_DISPATCH: boolOptIn,

  ALLOW_DRIVER_INITIATED_ASSOCIATION: boolOptIn,

  ASSOCIATION_TERMINATION_REQUIRES_CONFIRMATION: boolOptIn,

  ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION: boolOptIn,

  RIDE_IDEMPOTENCY_RETENTION_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  RIDE_SERVICE_AREA_ENFORCED: boolOptIn,
  RIDE_SUPPORTED_SERVICE_AREAS: z.string().optional(),
  RIDE_REQUIRE_PAYMENT_METHOD: boolOptIn,
  RIDE_DRIVER_ARRIVAL_RADIUS_KM: z.coerce.number().min(0.01).max(50).default(0.2),
  RIDE_REQUIRE_ARRIVAL_LOCATION: z
    .preprocess(
      (val) =>
        val === undefined
          ? true
          : !(val === false || (typeof val === 'string' && val.toLowerCase() === 'false')),
      z.boolean(),
    )
    .default(true),
  RIDE_DISPATCH_EXPIRY_MINUTES: z.coerce.number().int().min(1).max(120).default(5),
  SCHEDULED_RIDE_DISPATCH_GRACE_MINUTES: z.coerce.number().int().min(0).max(120).default(10),
  SCHEDULED_RIDE_BUSY_RETRY_SECONDS: z.coerce.number().int().min(1).max(3600).default(120),
  SCHEDULED_RIDE_MAX_BUSY_RETRIES: z.coerce.number().int().min(0).max(100).default(30),

  DISPATCH_INITIAL_RADIUS_KM: z.coerce.number().min(0.1).max(100).default(5),
  DISPATCH_RADIUS_STEP_KM: z.coerce.number().min(0.1).max(100).default(5),
  DISPATCH_MAX_RADIUS_KM: z.coerce.number().min(0.1).max(200).default(15),
  DISPATCH_MAX_ROUNDS: z.coerce.number().int().min(1).max(50).default(3),
  DISPATCH_OFFER_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(3600).default(20),
  DISPATCH_RETRY_DELAY_SECONDS: z.coerce.number().int().min(0).max(3600).default(15),
  DISPATCH_MAX_DURATION_SECONDS: z.coerce.number().int().min(10).max(86_400).optional(),
  DISPATCH_MAX_SEARCH_ROUNDS: z.coerce.number().int().min(1).max(100).default(5),
  DISPATCH_OFFER_BATCH_SIZE: z.coerce.number().int().min(1).max(20).default(1),
  DISPATCH_MAX_OFFERS_PER_DRIVER: z.coerce.number().int().min(1).max(10).default(1),
  DISPATCH_LOCATION_FRESHNESS_SECONDS: z.coerce.number().int().min(10).max(3600).default(120),
  DISPATCH_RESERVATION_TTL_SECONDS: z.coerce.number().int().min(5).max(3600).optional(),
  DISPATCH_RESERVATION_GRACE_SECONDS: z.coerce.number().int().min(0).max(300).default(5),
  DISPATCH_RANKING_MODE: z.enum(['DISTANCE', 'DISTANCE_ETA']).default('DISTANCE'),
  DISPATCH_AUTO_REASSIGN_CASES: z.string().default(''),
  DISPATCH_REDIS_FAILURE_MODE: z.enum(['FAIL_CLOSED']).default('FAIL_CLOSED'),
  DISPATCH_PUSH_FALLBACK_ENABLED: boolOptIn,
  DISPATCH_OFFER_DISCLOSURE: z.enum(['MINIMAL', 'STANDARD']).default('MINIMAL'),
  DISPATCH_PERSISTENT_RESERVATIONS_ENABLED: boolOptIn,
  DISPATCH_MAINTENANCE_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(3600).default(15),
  DISPATCH_STUCK_SESSION_GRACE_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
  DISPATCH_OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(3),
  DISPATCH_OUTBOX_RETRY_BASE_MS: z.coerce.number().int().min(100).max(86_400_000).default(30_000),
  DISPATCH_OUTBOX_RETRY_MAX_MS: z.coerce.number().int().min(100).max(86_400_000).default(900_000),
  DISPATCH_OUTBOX_FAILED_REQUEUE_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(86_400_000)
    .default(1_800_000),

  PAYMENT_DEFAULT_PROVIDER: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() !== '' ? val.trim().toUpperCase() : undefined),
    z.string().max(40).default('STRIPE'),
  ),
  PAYMENT_CURRENCY_SUPPORTED: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() !== '' ? val.trim().toUpperCase() : undefined),
    z.string().default('EUR'),
  ),
  PAYMENT_MAX_AMOUNT: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() !== '' ? val.trim() : undefined),
    z
      .string()
      .regex(
        /^\d+(\.\d{1,2})?$/,
        'PAYMENT_MAX_AMOUNT must be a positive amount with at most 2 decimals',
      )
      .default('9999999999.99'),
  ),
  // Signs/verifies the offline MOCK gateway's webhooks. Optional, and ignored in production,
  // where the MOCK gateway is never registered. There is no built-in default on purpose.
  PAYMENT_MOCK_WEBHOOK_SECRET: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() !== '' ? val.trim() : undefined),
    z.string().min(16, 'PAYMENT_MOCK_WEBHOOK_SECRET must be at least 16 characters').optional(),
  ),
  PAYMENT_SESSION_TTL_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
  PAYMENT_AUTHORIZATION_TTL_MINUTES: z.coerce.number().int().min(1).max(43_200).default(1440),
  PAYMENT_MAX_RETRIES: z.coerce.number().int().min(0).max(20).default(3),
  PAYMENT_RETRY_BASE_MS: z.coerce.number().int().min(100).max(86_400_000).default(60_000),
  PAYMENT_RETRY_MAX_MS: z.coerce.number().int().min(100).max(86_400_000).default(3_600_000),
  PAYMENT_STUCK_THRESHOLD_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  PAYMENT_REFUND_STUCK_THRESHOLD_MINUTES: z.coerce.number().int().min(1).max(10_080).default(30),
  PAYMENT_RECONCILIATION_BATCH_SIZE: z.coerce.number().int().min(1).max(1000).default(100),
  PAYMENT_MAINTENANCE_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
  PAYMENT_WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().min(1).max(3600).default(300),
  STRIPE_SECRET_KEY: z.preprocess(
    (val) => (typeof val === 'string' ? (val.trim() === '' ? undefined : val.trim()) : val),
    z
      .string()
      .regex(/^(sk|rk)_(test|live)_/, 'STRIPE_SECRET_KEY must be a Stripe secret or restricted key')
      .optional(),
  ),
  STRIPE_PUBLISHABLE_KEY: z.preprocess(
    (val) => (typeof val === 'string' ? (val.trim() === '' ? undefined : val.trim()) : val),
    z
      .string()
      .regex(/^pk_(test|live)_/, 'STRIPE_PUBLISHABLE_KEY must be a Stripe publishable key')
      .optional(),
  ),
  STRIPE_WEBHOOK_SECRET: z.preprocess(
    (val) => (typeof val === 'string' ? (val.trim() === '' ? undefined : val.trim()) : val),
    z
      .string()
      .regex(/^whsec_/, 'STRIPE_WEBHOOK_SECRET must be a Stripe webhook signing secret')
      .optional(),
  ),

  // Part 18 — wallet features stay disabled until the business and accountant approve them (§10, §11).
  WALLET_TOP_UP_ENABLED: boolOptIn,
  WALLET_PAYMENT_ENABLED: boolOptIn,
  WALLET_SPLIT_PAYMENT_ENABLED: boolOptIn,
  WALLET_TOP_UP_MIN_AMOUNT: z.coerce.number().positive().max(1_000_000).default(5),
  WALLET_TOP_UP_MAX_AMOUNT: z.coerce.number().positive().max(1_000_000).default(500),
  WALLET_MAX_BALANCE: z.coerce.number().positive().max(1_000_000).default(1000),
  WALLET_RESERVATION_TTL_MINUTES: z.coerce.number().int().min(1).max(10_080).default(30),
  WALLET_PENDING_TOP_UP_STUCK_MINUTES: z.coerce.number().int().min(1).max(10_080).default(60),
  WALLET_STUCK_TRANSACTION_MINUTES: z.coerce.number().int().min(1).max(10_080).default(15),
  WALLET_MAINTENANCE_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
  WALLET_RECONCILIATION_INTERVAL_MINUTES: z.coerce.number().int().min(1).max(10_080).default(60),
  WALLET_RECONCILIATION_BATCH_SIZE: z.coerce.number().int().min(1).max(5000).default(500),
  WALLET_RECONCILIATION_ESCALATE_AFTER_RUNS: z.coerce.number().int().min(1).max(100).default(3),

  // Part 19 — every open business or legal decision (§28) stays off or unconfirmed by default.
  DRIVER_PAYOUT_RESPONSIBILITY: upperEnum(['UNCONFIRMED', 'PLATFORM', 'OPERATOR'], 'UNCONFIRMED'),
  DRIVER_EARNING_AVAILABILITY_ENABLED: boolOptIn,
  DRIVER_EARNING_AVAILABILITY_DELAY_HOURS: z.coerce.number().int().min(0).max(8760).default(0),
  DRIVER_EARNING_REQUIRE_PAYMENT_CONFIRMATION: z
    .preprocess((val) => String(val).toLowerCase() !== 'false', z.boolean())
    .default(true),
  DRIVER_EARNING_REFUND_ADJUSTMENT_ENABLED: boolOptIn,
  DRIVER_EARNING_HOLD_ON_ACCOUNT_SUSPENSION: boolOptIn,
  OPERATOR_EARNING_POLICY_MANAGEMENT_ENABLED: boolOptIn,
  DRIVER_PAYOUTS_ENABLED: boolOptIn,
  DRIVER_PAYOUT_PROVIDER: upperEnum(['NONE', 'MOCK'], 'NONE'),
  DRIVER_PAYOUT_WEBHOOK_SECRET: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() !== '' ? val.trim() : undefined),
    z.string().min(16).optional(),
  ),
  DRIVER_PAYOUT_APPROVAL_MODE: upperEnum(['ADMIN', 'THRESHOLD', 'AUTOMATIC'], 'ADMIN'),
  DRIVER_PAYOUT_AUTO_APPROVAL_MAX_AMOUNT: z.coerce.number().min(0).max(1_000_000).default(0),
  DRIVER_PAYOUT_OPERATOR_REVIEW_ENABLED: boolOptIn,
  DRIVER_PAYOUT_CANCELLATION_ENABLED: boolOptIn,
  DRIVER_PARTIAL_PAYOUTS_ENABLED: boolOptIn,
  DRIVER_PAYOUT_MIN_AMOUNT: z.coerce.number().positive().max(1_000_000).default(0.01),
  /** 0 means no upper limit. */
  DRIVER_PAYOUT_MAX_AMOUNT: z.coerce.number().min(0).max(1_000_000).default(0),
  DRIVER_PAYOUT_MAX_OPEN_REQUESTS: z.coerce.number().int().min(1).max(20).default(1),
  DRIVER_PAYOUT_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(15_000),
  DRIVER_PAYOUT_STUCK_MINUTES: z.coerce.number().int().min(1).max(10_080).default(30),
  DRIVER_EARNING_RECOVERY_LOOKBACK_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  DRIVER_EARNINGS_MAINTENANCE_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .min(5)
    .max(3600)
    .default(60),
  DRIVER_EARNINGS_RECONCILIATION_INTERVAL_MINUTES: z.coerce
    .number()
    .int()
    .min(1)
    .max(10_080)
    .default(60),
  DRIVER_EARNINGS_ESCALATE_AFTER_RUNS: z.coerce.number().int().min(1).max(100).default(3),
  DRIVER_EARNINGS_BATCH_SIZE: z.coerce.number().int().min(1).max(5000).default(200),

  // Part 20 — every open business, legal or accounting decision (§30) stays off by default.
  OPERATOR_REVENUE_ENABLED: boolOptIn,
  OPERATOR_PAYABLE_RECOGNITION: upperEnum(['UNCONFIRMED', 'ON_CONFIRMATION'], 'UNCONFIRMED'),
  OPERATOR_REVENUE_AVAILABILITY_ENABLED: boolOptIn,
  OPERATOR_REVENUE_AVAILABILITY_DELAY_HOURS: z.coerce.number().int().min(0).max(8760).default(0),
  OPERATOR_AGREEMENT_APPROVAL_REQUIRED: z
    .preprocess((val) => String(val).toLowerCase() !== 'false', z.boolean())
    .default(true),
  OPERATOR_REFUND_ADJUSTMENT_ENABLED: boolOptIn,
  OPERATOR_CHARGEBACK_ADJUSTMENT_ENABLED: boolOptIn,
  OPERATOR_SETTLEMENTS_ENABLED: boolOptIn,
  OPERATOR_SETTLEMENT_PROVIDER: upperEnum(['NONE', 'MOCK'], 'NONE'),
  OPERATOR_SETTLEMENT_WEBHOOK_SECRET: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() !== '' ? val.trim() : undefined),
    z.string().min(16).optional(),
  ),
  OPERATOR_SETTLEMENT_SELF_SERVICE_ENABLED: boolOptIn,
  OPERATOR_SETTLEMENT_AUTOMATIC_ENABLED: boolOptIn,
  OPERATOR_SETTLEMENT_PARTIAL_ENABLED: boolOptIn,
  OPERATOR_SETTLEMENT_INACTIVE_OPERATOR_ENABLED: boolOptIn,
  OPERATOR_SETTLEMENT_APPROVAL_MODE: upperEnum(
    ['ADMIN', 'SUPER_ADMIN', 'THRESHOLD', 'CONTRACT', 'AUTOMATIC'],
    'ADMIN',
  ),
  OPERATOR_SETTLEMENT_AUTO_APPROVAL_MAX_AMOUNT: z.coerce.number().min(0).max(10_000_000).default(0),
  /** From this amount on a SUPER_ADMIN must approve. 0 means never. */
  OPERATOR_SETTLEMENT_SUPER_ADMIN_MIN_AMOUNT: z.coerce.number().min(0).max(10_000_000).default(0),
  OPERATOR_SETTLEMENT_PROVIDER_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(120_000)
    .default(15_000),
  OPERATOR_SETTLEMENT_STUCK_MINUTES: z.coerce.number().int().min(1).max(10_080).default(30),
  OPERATOR_FINANCE_RECOVERY_LOOKBACK_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  OPERATOR_FINANCE_MAINTENANCE_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .min(5)
    .max(3600)
    .default(60),
  OPERATOR_FINANCE_RECONCILIATION_INTERVAL_MINUTES: z.coerce
    .number()
    .int()
    .min(1)
    .max(10_080)
    .default(60),
  OPERATOR_FINANCE_ESCALATE_AFTER_RUNS: z.coerce.number().int().min(1).max(100).default(3),
  OPERATOR_FINANCE_BATCH_SIZE: z.coerce.number().int().min(1).max(5000).default(200),

  // Part 21 — every open business or legal decision (§30) stays off by default.
  CANCELLATION_FEES_ENABLED: boolOptIn,
  CANCELLATION_COMPENSATION_ENABLED: boolOptIn,
  /** Up to this amount a Customer's request needs no administrator. 0 means it always does. */
  REFUND_AUTO_APPROVAL_MAX_AMOUNT: z.coerce.number().min(0).max(1_000_000).default(0),
  /** From this amount on a SUPER_ADMIN must approve. 0 means never. */
  REFUND_SUPER_ADMIN_MIN_AMOUNT: z.coerce.number().min(0).max(1_000_000).default(0),
  REFUND_COMPLETED_RIDE_REQUESTS_ENABLED: boolOptIn,
  REFUND_TO_WALLET_ENABLED: boolOptIn,
  NO_SHOW_CUSTOMER_ENABLED: boolOptIn,
  NO_SHOW_DRIVER_ENABLED: boolOptIn,
  NO_SHOW_DRIVER_DETECTION_ENABLED: boolOptIn,
  NO_SHOW_DISPUTES_ENABLED: boolOptIn,
  /** Open disputes older than this are escalated. 0 means no deadline. */
  REFUND_DISPUTE_DEADLINE_DAYS: z.coerce.number().int().min(0).max(365).default(0),
  REFUND_STUCK_MINUTES: z.coerce.number().int().min(1).max(10_080).default(30),
  CANCELLATION_REFUND_LOOKBACK_DAYS: z.coerce.number().int().min(1).max(365).default(7),
  CANCELLATION_REFUND_MAINTENANCE_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .min(5)
    .max(3600)
    .default(60),
  CANCELLATION_REFUND_BATCH_SIZE: z.coerce.number().int().min(1).max(5000).default(100),

  LOCATION_UPDATE_INTERVAL_ONLINE_SECONDS: z.coerce.number().int().min(1).max(300).default(8),
  LOCATION_UPDATE_INTERVAL_RESERVED_SECONDS: z.coerce.number().int().min(1).max(300).default(4),
  LOCATION_UPDATE_INTERVAL_ASSIGNED_SECONDS: z.coerce.number().int().min(1).max(300).default(4),
  LOCATION_UPDATE_INTERVAL_ARRIVING_SECONDS: z.coerce.number().int().min(1).max(300).default(3),
  LOCATION_UPDATE_INTERVAL_ARRIVED_SECONDS: z.coerce.number().int().min(1).max(300).default(3),
  LOCATION_UPDATE_INTERVAL_IN_PROGRESS_SECONDS: z.coerce.number().int().min(1).max(300).default(3),
  LOCATION_CACHE_TTL_SECONDS: z.coerce.number().int().min(5).max(3600).default(120),
  LOCATION_ACCURACY_MAX_METERS: z.coerce.number().int().min(1).max(5000).default(50),
  LOCATION_UPDATE_MAX_AGE_SECONDS: z.coerce.number().int().min(5).max(3600).default(120),
  LOCATION_MAX_SPEED_KMH: z.coerce.number().int().min(50).max(1000).default(240),
  LOCATION_SUSPICION_ENABLED: boolOptIn,
  LOCATION_SUSPICION_MAX_SPEED_KMH: z.coerce.number().int().min(50).max(1000).default(180),
  LOCATION_SUSPICION_MAX_JUMP_METERS: z.coerce.number().int().min(100).max(100_000).default(2000),
  LOCATION_HISTORY_STORAGE_STRATEGY: z
    .enum(['ALL_VALID', 'SAMPLED', 'RIDE_ONLY', 'OFF'])
    .default('SAMPLED'),
  LOCATION_HISTORY_SAMPLE_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(3600).default(10),
  LOCATION_HISTORY_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  LOCATION_MAINTENANCE_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(3600).default(30),
  LOCATION_HISTORY_CLEANUP_BATCH_SIZE: z.coerce.number().int().min(1).max(10_000).default(1000),

  PRICING_QUOTE_EXPIRY_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  PRICING_MAX_BILLABLE_DISTANCE_KM: z.coerce.number().int().min(1).max(100_000).default(1000),
  PRICING_MAX_BILLABLE_DURATION_MINUTES: z.coerce.number().int().min(1).max(10_080).default(1440),
  PRICING_SURGE_ENABLED: boolOptIn,
  PRICING_SURGE_MAX_MULTIPLIER: z.coerce.number().min(1).max(10).default(3),
  PRICING_MAINTENANCE_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
  PRICING_TRIP_DATA_MIN_ACCURACY_METERS: z.coerce.number().int().min(1).max(5000).default(100),
  PRICING_TRIP_DATA_MAX_GAP_SECONDS: z.coerce.number().int().min(5).max(3600).default(120),
  PRICING_TRIP_DATA_MIN_COVERAGE_PERCENT: z.coerce.number().int().min(0).max(100).default(50),
  ENABLE_WORKER: z
    .preprocess((val) => String(val).toLowerCase() !== 'false', z.boolean())
    .default(true),

  ENABLE_EXPIRY_REMINDERS: boolOptIn,
  EXPIRY_REMINDER_RECIPIENTS: z.string().optional(),
  BULKGATE_APPLICATION_ID: z.string().optional(),
  BULKGATE_APPLICATION_TOKEN: z.string().optional(),

  SMS_ANDROID_APP_HASH: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9+/]{11}$/, 'SMS_ANDROID_APP_HASH must be the 11-character app hash')
      .optional(),
  ),
  SMS_WEB_OTP_DOMAIN: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z
      .string()
      .trim()
      .toLowerCase()
      .max(100)
      .regex(
        /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/,
        'SMS_WEB_OTP_DOMAIN must be a bare host name, such as app.example.com',
      )
      .optional(),
  ),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_ANDROID_CLIENT_ID: z.string().optional(),
  GOOGLE_IOS_CLIENT_ID: z.string().optional(),
  FACEBOOK_APP_ID: z.string().optional(),
  FACEBOOK_APP_SECRET: z.string().optional(),
  META_APP_ID: z.string().optional(),
  META_APP_SECRET: z.string().optional(),
  APPLE_CLIENT_ID: z.string().optional().default(''),
  APPLE_BUNDLE_ID: z.string().optional().default(''),
  ADMIN_FRONTEND_URL: z.string().optional().default('http://localhost:3000/admin'),
  INVITATION_BASE_URL: z.string().optional().default('http://localhost:3000'),
});

const envSchema = envObject.superRefine((data, ctx) => {
  if (data.LOCAL_TEST_BYPASS_OPERATOR_RULES && data.NODE_ENV === 'production') {
    ctx.addIssue({
      code: 'custom',
      path: ['LOCAL_TEST_BYPASS_OPERATOR_RULES'],
      message:
        'LOCAL_TEST_BYPASS_OPERATOR_RULES is for local testing and must not be set in production',
    });
  }

  if (data.RUSTFS_PRIVATE_BUCKET === data.RUSTFS_BUCKET) {
    ctx.addIssue({
      code: 'custom',
      path: ['RUSTFS_PRIVATE_BUCKET'],
      message: 'RUSTFS_PRIVATE_BUCKET must differ from RUSTFS_BUCKET',
    });
  }

  if (data.SHUTDOWN_TIMEOUT_SECONDS <= (data.SHUTDOWN_DRAIN_SECONDS ?? 0)) {
    ctx.addIssue({
      code: 'custom',
      path: ['SHUTDOWN_TIMEOUT_SECONDS'],
      message: 'SHUTDOWN_TIMEOUT_SECONDS includes SHUTDOWN_DRAIN_SECONDS and must be longer',
    });
  }

  if (data.APP_ENV === 'STAGING' || data.APP_ENV === 'PRODUCTION') {
    if (data.NODE_ENV !== 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['APP_ENV'],
        message: `APP_ENV=${data.APP_ENV} needs NODE_ENV=production`,
      });
    }
  }
  if (
    data.APP_ENV &&
    data.APP_ENV !== 'PRODUCTION' &&
    /^[sr]k_live_/.test(data.STRIPE_SECRET_KEY ?? '')
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['STRIPE_SECRET_KEY'],
      message: `A live Stripe key must not be used when APP_ENV=${data.APP_ENV}`,
    });
  }

  if (data.NODE_ENV !== 'production') return;

  const fail = (path: keyof typeof data, message: string): void => {
    ctx.addIssue({ code: 'custom', path: [path], message });
  };

  if (data.ADMIN_MFA_ENABLED && data.ADMIN_STEP_UP_ENFORCED === false) {
    fail('ADMIN_STEP_UP_ENFORCED', 'ADMIN_STEP_UP_ENFORCED cannot be disabled in production');
  }

  if (!data.DATA_ENCRYPTION_KEY) {
    fail('DATA_ENCRYPTION_KEY', 'DATA_ENCRYPTION_KEY must be set in production');
  }

  if (data.RUSTFS_SIGNING_ENDPOINT && !/^https:\/\//i.test(data.RUSTFS_SIGNING_ENDPOINT)) {
    fail('RUSTFS_SIGNING_ENDPOINT', 'RUSTFS_SIGNING_ENDPOINT must use https in production');
  }

  for (const key of [
    'SMTP_USER',
    'SMTP_PASS',
    'BULKGATE_APPLICATION_ID',
    'BULKGATE_APPLICATION_TOKEN',
  ] as const) {
    if (!data[key]?.trim()) {
      fail(key, `${key} must be set in production`);
    }
  }

  for (const key of [
    'REQUIRE_VEHICLE_DOCUMENTS_FOR_DISPATCH',
    'REQUIRE_VEHICLE_DOCUMENT_EXPIRY_FOR_DISPATCH',
    'REQUIRE_OPERATOR_LICENCE_EXPIRY_FOR_DISPATCH',
  ] as const) {
    if (data[key] === false) {
      fail(key, `${key} cannot be disabled in production; remove it or set it to true`);
    }
  }

  if (data.ENABLE_EXPIRY_REMINDERS && !data.RESEND_API_KEY?.trim()) {
    fail('RESEND_API_KEY', 'RESEND_API_KEY must be set in production when expiry reminders are on');
  }

  if (!data.JWT_ACCESS_SECRET) {
    fail('JWT_ACCESS_SECRET', 'JWT_ACCESS_SECRET must be set explicitly in production');
  }
  for (const key of ['JWT_SECRET', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'] as const) {
    const value = data[key];
    if (value && looksLikePlaceholder(value)) {
      fail(key, `${key} looks like a placeholder/dev value; generate a real random secret`);
    }
  }

  if (data.JWT_ACCESS_SECRET && data.JWT_ACCESS_SECRET === data.JWT_REFRESH_SECRET) {
    fail('JWT_REFRESH_SECRET', 'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET');
  }

  if (data.DRIVER_PAYOUT_PROVIDER === 'MOCK') {
    fail('DRIVER_PAYOUT_PROVIDER', 'DRIVER_PAYOUT_PROVIDER cannot be MOCK in production');
  }
  if (data.DRIVER_PAYOUTS_ENABLED && data.DRIVER_PAYOUT_PROVIDER === 'NONE') {
    fail('DRIVER_PAYOUTS_ENABLED', 'DRIVER_PAYOUTS_ENABLED needs a verified payout provider');
  }
  if (data.OPERATOR_SETTLEMENT_PROVIDER === 'MOCK') {
    fail(
      'OPERATOR_SETTLEMENT_PROVIDER',
      'OPERATOR_SETTLEMENT_PROVIDER cannot be MOCK in production',
    );
  }
  if (data.OPERATOR_SETTLEMENTS_ENABLED && data.OPERATOR_SETTLEMENT_PROVIDER === 'NONE') {
    fail(
      'OPERATOR_SETTLEMENTS_ENABLED',
      'OPERATOR_SETTLEMENTS_ENABLED needs a verified settlement provider',
    );
  }

  if (!process.env.PAYMENT_DEFAULT_PROVIDER?.trim()) {
    fail(
      'PAYMENT_DEFAULT_PROVIDER',
      'PAYMENT_DEFAULT_PROVIDER must be set explicitly in production (for example STRIPE)',
    );
  } else if (data.PAYMENT_DEFAULT_PROVIDER === 'MOCK') {
    fail(
      'PAYMENT_DEFAULT_PROVIDER',
      'PAYMENT_DEFAULT_PROVIDER cannot be MOCK in production; the mock gateway is not available there',
    );
  }

  if (data.PAYMENT_DEFAULT_PROVIDER === 'STRIPE') {
    if (!data.STRIPE_SECRET_KEY) {
      fail(
        'STRIPE_SECRET_KEY',
        'STRIPE_SECRET_KEY must be set in production when Stripe is the default provider',
      );
    } else if (looksLikePlaceholder(data.STRIPE_SECRET_KEY)) {
      fail('STRIPE_SECRET_KEY', 'STRIPE_SECRET_KEY looks like a placeholder value');
    }
    if (!data.STRIPE_WEBHOOK_SECRET) {
      fail(
        'STRIPE_WEBHOOK_SECRET',
        'STRIPE_WEBHOOK_SECRET must be set in production when Stripe is the default provider',
      );
    } else if (looksLikePlaceholder(data.STRIPE_WEBHOOK_SECRET)) {
      fail('STRIPE_WEBHOOK_SECRET', 'STRIPE_WEBHOOK_SECRET looks like a placeholder value');
    }
    if (!data.STRIPE_PUBLISHABLE_KEY) {
      fail(
        'STRIPE_PUBLISHABLE_KEY',
        'STRIPE_PUBLISHABLE_KEY must be set in production: the mobile apps are given it',
      );
    } else if (looksLikePlaceholder(data.STRIPE_PUBLISHABLE_KEY)) {
      fail('STRIPE_PUBLISHABLE_KEY', 'STRIPE_PUBLISHABLE_KEY looks like a placeholder value');
    } else if (
      data.STRIPE_SECRET_KEY &&
      data.STRIPE_PUBLISHABLE_KEY.split('_')[1] !== data.STRIPE_SECRET_KEY.split('_')[1]
    ) {
      fail(
        'STRIPE_PUBLISHABLE_KEY',
        'STRIPE_PUBLISHABLE_KEY and STRIPE_SECRET_KEY must both be test or both be live keys',
      );
    }
  }

  try {
    const { hostname } = new URL(data.ADMIN_FRONTEND_URL);
    if (LOCAL_HOSTNAMES.has(hostname.toLowerCase())) {
      fail('ADMIN_FRONTEND_URL', 'ADMIN_FRONTEND_URL must not point to localhost in production');
    }
  } catch {
    fail('ADMIN_FRONTEND_URL', 'ADMIN_FRONTEND_URL must be a valid absolute URL');
  }
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  console.error('❌ Invalid environment variables detected:');
  console.error(z.flattenError(parsedEnv.error).fieldErrors);
  process.exit(1);
}

export const env = parsedEnv.data;

if (process.env.REQUIRE_OPERATOR_FOR_DISPATCH !== undefined) {
  console.warn(
    '⚠️  REQUIRE_OPERATOR_FOR_DISPATCH is no longer supported and is ignored: Operator rules are always on. ' +
      'For local testing only, use LOCAL_TEST_BYPASS_OPERATOR_RULES=true.',
  );
}
if (process.env.RIDE_ALLOW_CUSTOMER_CANCEL_IN_PROGRESS !== undefined) {
  console.warn(
    '⚠️  RIDE_ALLOW_CUSTOMER_CANCEL_IN_PROGRESS is no longer supported and is ignored: an in-progress ' +
      'Ride cannot be cancelled by the Customer or the Driver (ADR-015).',
  );
}
if (env.ADMIN_MFA_ENABLED && env.ADMIN_STEP_UP_ENFORCED === false) {
  console.warn(
    '⚠️  ADMIN_STEP_UP_ENFORCED is off: sensitive Admin actions do not require a fresh identity ' +
      'verification.',
  );
}
if (!env.ADMIN_MFA_ENABLED) {
  console.warn(
    '⚠️  ADMIN_MFA_ENABLED is off: Admins and Super Admins sign in with a password only (no MFA), ' +
      'and sensitive Admin actions do not require step-up verification.',
  );
}
if (env.LOCAL_TEST_BYPASS_OPERATOR_RULES) {
  console.warn(
    '⚠️  LOCAL_TEST_BYPASS_OPERATOR_RULES is ON: Operator eligibility rules are skipped. Local testing only.',
  );
}

export const isExplicitDevelopment = process.env.NODE_ENV === 'development';

export type Env = typeof env;
