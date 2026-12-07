import 'dotenv/config';
import { z } from 'zod';

const PLACEHOLDER_SECRET_MARKERS = [
  'your_',
  'change_in_production',
  'changeme',
  // Also covers the defaults that docker-compose.yml used to commit ("..._change_in_prod_32ch").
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

/** "true" turns it on; unset, empty or anything else leaves it off. */
const boolOptIn = z.preprocess(
  (val) =>
    typeof val === 'string' && val.trim() !== '' ? val.trim().toLowerCase() === 'true' : undefined,
  z.boolean().optional(),
);

const envObject = z.object({
  // Unset means production: development behaviour has to be asked for.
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
  /** @deprecated No longer used: the legacy access-token lifetime. Kept so existing .env files load. */
  JWT_EXPIRES_IN: z.string().default('7d'),
  JWT_ACCESS_SECRET: z.string().min(32).optional(),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  JWT_REFRESH_EXPIRES_IN_DEFAULT: z.string().default('1d'),
  JWT_REFRESH_EXPIRES_IN_REMEMBER: z.string().default('30d'),
  BCRYPT_SALT_ROUNDS: z.coerce.number().min(10).max(14).default(12),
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
  /** Private bucket for Driver Documents. Unset (or blank): that upload answers 503. */
  RUSTFS_PRIVATE_BUCKET: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z.string().trim().optional(),
  ),
  /**
   * Storage address as CLIENTS reach it; download links are signed for this host. There is no
   * fallback to RUSTFS_ENDPOINT. Unset (or blank): private downloads answer 503.
   */
  RUSTFS_SIGNING_ENDPOINT: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z.string().url('RUSTFS_SIGNING_ENDPOINT must be a valid URL').optional(),
  ),
  /** How long an upload no document refers to is kept before the cleanup may delete it. */
  DRIVER_DOCUMENT_ORPHAN_RETENTION_HOURS: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z.coerce.number().int().min(2).max(8760).default(24),
  ),
  /** Lifetime of a private download link. */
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
  /**
   * LOCAL TESTING ONLY. Skips the Operator rules of driver eligibility (an active association with
   * an approved Operator, and a vehicle owned by that Operator) so a developer can try the ride
   * flow without setting an Operator up. It is never implied by NODE_ENV: eligibility is strict in
   * every environment unless this is explicitly set to "true", and the app refuses to start with
   * it set when NODE_ENV is not "development" or "test".
   */
  LOCAL_TEST_BYPASS_OPERATOR_RULES: boolOptIn,
  /**
   * Whether a vehicle with no registration/insurance document on file is not dispatchable.
   * Expiry dates that are on file are always enforced. Off by default: which vehicle documents
   * are legally required is a pending compliance decision.
   */
  REQUIRE_VEHICLE_DOCUMENTS_FOR_DISPATCH: boolOptIn,
  /**
   * Whether a vehicle document on file WITHOUT an expiry date blocks dispatch. Off by default
   * (the API treats these dates as optional); the gap is reported as an eligibility warning.
   */
  REQUIRE_VEHICLE_DOCUMENT_EXPIRY_FOR_DISPATCH: boolOptIn,
  /**
   * Whether an Operator without a licence expiry date (`licenceExpiresAt`) is not dispatchable.
   * Off by default: nothing collects that date yet. An expiry date that IS set is always enforced.
   */
  REQUIRE_OPERATOR_LICENCE_EXPIRY_FOR_DISPATCH: boolOptIn,
  /**
   * Whether a Driver may ask to be associated with an Operator (instead of waiting for an
   * invitation). Off by default: it is a business/legal decision, not an implementation default.
   */
  ALLOW_DRIVER_INITIATED_ASSOCIATION: boolOptIn,
  /**
   * Whether a termination request must be confirmed by the other party. On by default: a Driver
   * cannot end an Operator's association unilaterally, and vice versa. An administrator can still
   * force-terminate.
   */
  ASSOCIATION_TERMINATION_REQUIRES_CONFIRMATION: boolOptIn,
  /**
   * Whether a NEW association needs a signed contract (type, reference, start date, document and
   * SIGNED status) before it can be activated. On by default. Existing ACTIVE associations are
   * never re-validated against this rule.
   */
  ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION: boolOptIn,
  /** A scheduled ride may still be dispatched this long after its pickup time, never later. */
  SCHEDULED_RIDE_DISPATCH_GRACE_MINUTES: z.coerce.number().int().min(0).max(120).default(10),
  /** Wait between attempts while the customer still has another open ride. */
  SCHEDULED_RIDE_BUSY_RETRY_SECONDS: z.coerce.number().int().min(1).max(3600).default(120),
  /** Upper bound on those attempts, whatever the window. */
  SCHEDULED_RIDE_MAX_BUSY_RETRIES: z.coerce.number().int().min(0).max(100).default(30),
  ENABLE_WORKER: z
    .preprocess((val) => String(val).toLowerCase() !== 'false', z.boolean())
    .default(true),
  BULKGATE_APPLICATION_ID: z.string().optional(),
  BULKGATE_APPLICATION_TOKEN: z.string().optional(),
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
});

const envSchema = envObject.superRefine((data, ctx) => {
  // A test-only switch must never be enabled where real rides could be dispatched.
  if (data.LOCAL_TEST_BYPASS_OPERATOR_RULES && data.NODE_ENV === 'production') {
    ctx.addIssue({
      code: 'custom',
      path: ['LOCAL_TEST_BYPASS_OPERATOR_RULES'],
      message:
        'LOCAL_TEST_BYPASS_OPERATOR_RULES is for local testing and must not be set in production',
    });
  }

  // In every environment: private documents must never land in the shared, public bucket.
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

  // A download link is a bearer credential for an identity document: never over plain HTTP.
  if (data.RUSTFS_SIGNING_ENDPOINT && !/^https:\/\//i.test(data.RUSTFS_SIGNING_ENDPOINT)) {
    fail('RUSTFS_SIGNING_ENDPOINT', 'RUSTFS_SIGNING_ENDPOINT must use https in production');
  }

  // Without these, sign-in codes and admin invitations cannot be delivered.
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

  if (!data.JWT_ACCESS_SECRET) {
    fail('JWT_ACCESS_SECRET', 'JWT_ACCESS_SECRET must be set explicitly in production');
  }
  for (const key of ['JWT_SECRET', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'] as const) {
    const value = data[key];
    if (value && looksLikePlaceholder(value)) {
      fail(key, `${key} looks like a placeholder/dev value; generate a real random secret`);
    }
  }

  // An access token must never double as a refresh token, or the other way round.
  if (data.JWT_ACCESS_SECRET && data.JWT_ACCESS_SECRET === data.JWT_REFRESH_SECRET) {
    fail('JWT_REFRESH_SECRET', 'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET');
  }

  // for (const key of ['APPLE_CLIENT_ID', 'APPLE_BUNDLE_ID'] as const) {
  //   if (!data[key] || data[key].toLowerCase().includes('.demo')) {
  //     fail(
  //       key,
  //       `${key} must be set to your real Apple identifier in production (not the demo value)`,
  //     );
  //   }
  // }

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
if (env.LOCAL_TEST_BYPASS_OPERATOR_RULES) {
  console.warn(
    '⚠️  LOCAL_TEST_BYPASS_OPERATOR_RULES is ON: Operator eligibility rules are skipped. Local testing only.',
  );
}

/**
 * True only when NODE_ENV was actually set to "development". Read from the raw variable so that no
 * default in the schema above can ever unlock development-only sign-in shortcuts.
 */
export const isExplicitDevelopment = process.env.NODE_ENV === 'development';

export type Env = typeof env;
