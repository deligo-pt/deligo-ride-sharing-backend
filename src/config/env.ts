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

const envObject = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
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
  // Argon2id password hashing. The defaults are the OWASP minimum.
  ARGON2_MEMORY_KIB: z.coerce.number().int().min(19_456).max(1_048_576).default(19_456),
  ARGON2_ITERATIONS: z.coerce.number().int().min(2).max(20).default(2),
  ARGON2_PARALLELISM: z.coerce.number().int().min(1).max(16).default(1),
  // Administrator session limits (Admin spec 11.3).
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
  /** Print every SQL query Prisma runs. Off unless "true"; for debugging only. */
  PRISMA_LOG_QUERIES: boolOptIn,
  /** 32 random bytes, base64. Encrypts stored emergency-contact numbers. */
  DATA_ENCRYPTION_KEY: z
    .string()
    .optional()
    .refine(
      (value) => !value || Buffer.from(value, 'base64').length === 32,
      'DATA_ENCRYPTION_KEY must be 32 bytes, base64 encoded',
    ),
  /**
   * Require a step-up proof for Tier 2 / Tier 3 admin actions. On unless explicitly "false", which
   * is refused in production.
   */
  ADMIN_STEP_UP_ENFORCED: boolOptIn,

  REQUIRE_VEHICLE_DOCUMENTS_FOR_DISPATCH: boolOptIn,

  REQUIRE_VEHICLE_DOCUMENT_EXPIRY_FOR_DISPATCH: boolOptIn,

  REQUIRE_OPERATOR_LICENCE_EXPIRY_FOR_DISPATCH: boolOptIn,

  ALLOW_DRIVER_INITIATED_ASSOCIATION: boolOptIn,

  ASSOCIATION_TERMINATION_REQUIRES_CONFIRMATION: boolOptIn,

  ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION: boolOptIn,
  // Part 13 — Ride Management.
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
  // Part 14 — Ride Matching & Dispatch System. Every business value is configurable; see
  // docs/Part-14 and .env.example for the meaning of each key.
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
  // Part 15 — Real-Time Location Tracking System. Runtime rules are stored in Global Settings
  // (`location.*`); these environment values are the seed defaults and maintenance infrastructure
  // values.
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
  // Part 16 — Fare Calculation & Pricing. Runtime rules live in Global Settings (`pricing.*` and
  // `location.trip_data.*`); these values are seed defaults and maintenance infrastructure values.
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
  // OTP autofill in texted codes. Unset leaves the message as it is; a malformed value stops startup,
  // because it would otherwise break autofill silently.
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
  /** Web base URL of the Driver and Fleet Manager invitation pages. */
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

  if (data.NODE_ENV !== 'production') return;

  const fail = (path: keyof typeof data, message: string): void => {
    ctx.addIssue({ code: 'custom', path: [path], message });
  };

  if (data.ADMIN_STEP_UP_ENFORCED === false) {
    fail('ADMIN_STEP_UP_ENFORCED', 'ADMIN_STEP_UP_ENFORCED cannot be disabled in production');
  }
  // Administrators must use MFA, and their TOTP secrets are stored encrypted with this key.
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
if (env.ADMIN_STEP_UP_ENFORCED === false) {
  console.warn(
    '⚠️  ADMIN_STEP_UP_ENFORCED is off: sensitive Admin actions do not require a fresh identity ' +
      'verification.',
  );
}
if (env.LOCAL_TEST_BYPASS_OPERATOR_RULES) {
  console.warn(
    '⚠️  LOCAL_TEST_BYPASS_OPERATOR_RULES is ON: Operator eligibility rules are skipped. Local testing only.',
  );
}

export const isExplicitDevelopment = process.env.NODE_ENV === 'development';

export type Env = typeof env;
