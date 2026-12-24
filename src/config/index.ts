import { env, isExplicitDevelopment } from './env';

const DEV_FALLBACK_ORIGINS = ['http://localhost:3000', 'http://localhost:5173'];

function resolveAllowedOrigins(): string[] {
  const raw = env.CORS_ORIGIN ?? env.ALLOWED_ORIGINS ?? '';
  const configured = raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (configured.length > 0) return configured;
  return env.NODE_ENV === 'production' ? [] : DEV_FALLBACK_ORIGINS;
}

const DEFAULT_APP_ENV = {
  development: 'LOCAL',
  test: 'TEST',
  production: 'PRODUCTION',
} as const;

export const config = {
  env: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  isDevelopment: env.NODE_ENV === 'development',
  isExplicitDevelopment,
  isTest: env.NODE_ENV === 'test',
  /** LOCAL, DEVELOPMENT, TEST, STAGING or PRODUCTION (Part 22 §16). */
  release: env.RELEASE_VERSION,
  appEnv: env.APP_ENV ?? DEFAULT_APP_ENV[env.NODE_ENV],
  port: env.PORT,
  sameSiteCookie: env.SAMESITE_COOKIE,

  database: {
    url: env.DATABASE_URL,
    logQueries: env.PRISMA_LOG_QUERIES === true,
    poolMax: env.DATABASE_POOL_MAX,
    connectionTimeoutMs: env.DATABASE_CONNECTION_TIMEOUT_MS,
    slowQueryMs: env.DATABASE_SLOW_QUERY_MS,
  },

  http: {
    requestTimeoutMs: env.HTTP_REQUEST_TIMEOUT_MS,
    keepAliveTimeoutMs: env.HTTP_KEEP_ALIVE_TIMEOUT_MS,
    maxConnections: env.HTTP_MAX_CONNECTIONS,
  },

  shutdown: {
    drainSeconds: env.SHUTDOWN_DRAIN_SECONDS ?? (env.NODE_ENV === 'production' ? 5 : 0),
    timeoutSeconds: env.SHUTDOWN_TIMEOUT_SECONDS,
  },

  logging: {
    level: env.LOG_LEVEL,
    format: env.LOG_FORMAT ?? (env.NODE_ENV === 'production' ? 'json' : 'pretty'),
  },

  /** Internal listener for metrics and health. Port 0 keeps it closed. */
  internal: {
    port: env.INTERNAL_PORT,
    host: env.INTERNAL_HOST,
  },

  tracing: {
    enabled: env.TRACING_ENABLED === true,
  },

  circuitBreaker: {
    /** 0 turns every breaker off. */
    failureThreshold: env.CIRCUIT_BREAKER_FAILURE_THRESHOLD,
    openMs: env.CIRCUIT_BREAKER_OPEN_SECONDS * 1_000,
  },

  superAdmin: {
    email: env.SUPER_ADMIN_EMAIL,
    password: env.SUPER_ADMIN_PASSWORD,
    firstName: env.SUPER_ADMIN_FIRST_NAME,
    lastName: env.SUPER_ADMIN_LAST_NAME,
    phone: env.SUPER_ADMIN_PHONE,
  },

  redis: {
    url: env.REDIS_URL,
  },

  worker: {
    embedded: env.ENABLE_WORKER,
    jobTimeoutMs: env.JOB_TIMEOUT_SECONDS * 1_000,
  },

  expiryReminders: {
    enabled: env.ENABLE_EXPIRY_REMINDERS === true,
    recipients: env.EXPIRY_REMINDER_RECIPIENTS,
  },

  dispatch: {
    requireApprovedOperator: env.LOCAL_TEST_BYPASS_OPERATOR_RULES !== true,
    requireVehicleDocuments:
      env.NODE_ENV === 'production' || env.REQUIRE_VEHICLE_DOCUMENTS_FOR_DISPATCH === true,
    requireVehicleDocumentExpiry:
      env.NODE_ENV === 'production' || env.REQUIRE_VEHICLE_DOCUMENT_EXPIRY_FOR_DISPATCH === true,
    requireOperatorLicenceExpiry:
      env.NODE_ENV === 'production' || env.REQUIRE_OPERATOR_LICENCE_EXPIRY_FOR_DISPATCH === true,
    initialRadiusKm: env.DISPATCH_INITIAL_RADIUS_KM,
    radiusStepKm: env.DISPATCH_RADIUS_STEP_KM,
    maxRadiusKm: env.DISPATCH_MAX_RADIUS_KM,
    maxRounds: env.DISPATCH_MAX_ROUNDS,
    offerTimeoutSeconds: env.DISPATCH_OFFER_TIMEOUT_SECONDS,
    retryDelaySeconds: env.DISPATCH_RETRY_DELAY_SECONDS,
    maxDurationSeconds: env.DISPATCH_MAX_DURATION_SECONDS ?? env.RIDE_DISPATCH_EXPIRY_MINUTES * 60,
    maxSearchRounds: env.DISPATCH_MAX_SEARCH_ROUNDS,
    offerBatchSize: env.DISPATCH_OFFER_BATCH_SIZE,
    maxOffersPerDriver: env.DISPATCH_MAX_OFFERS_PER_DRIVER,
    locationFreshnessSeconds: env.DISPATCH_LOCATION_FRESHNESS_SECONDS,
    reservationTtlSeconds:
      env.DISPATCH_RESERVATION_TTL_SECONDS ??
      env.DISPATCH_OFFER_TIMEOUT_SECONDS + env.DISPATCH_RESERVATION_GRACE_SECONDS,
    reservationGraceSeconds: env.DISPATCH_RESERVATION_GRACE_SECONDS,
    rankingMode: env.DISPATCH_RANKING_MODE,
    autoReassignCases: (env.DISPATCH_AUTO_REASSIGN_CASES ?? '')
      .split(',')
      .map((value) => value.trim().toUpperCase())
      .filter(Boolean),
    redisFailureMode: env.DISPATCH_REDIS_FAILURE_MODE,
    pushFallbackEnabled: env.DISPATCH_PUSH_FALLBACK_ENABLED === true,
    offerDisclosure: env.DISPATCH_OFFER_DISCLOSURE,
    persistentReservationsEnabled: env.DISPATCH_PERSISTENT_RESERVATIONS_ENABLED === true,
    maintenanceIntervalSeconds: env.DISPATCH_MAINTENANCE_INTERVAL_SECONDS,
    stuckSessionGraceSeconds: env.DISPATCH_STUCK_SESSION_GRACE_SECONDS,
    outboxMaxAttempts: env.DISPATCH_OUTBOX_MAX_ATTEMPTS,
    outboxRetryBaseMs: env.DISPATCH_OUTBOX_RETRY_BASE_MS,
    outboxRetryMaxMs: env.DISPATCH_OUTBOX_RETRY_MAX_MS,
    outboxFailedRequeueMs: env.DISPATCH_OUTBOX_FAILED_REQUEUE_MS,
  },

  location: {
    updateIntervalsSeconds: {
      OFFLINE: 0,
      ONLINE: env.LOCATION_UPDATE_INTERVAL_ONLINE_SECONDS,
      RESERVED: env.LOCATION_UPDATE_INTERVAL_RESERVED_SECONDS,
      DRIVER_ASSIGNED: env.LOCATION_UPDATE_INTERVAL_ASSIGNED_SECONDS,
      DRIVER_ARRIVING: env.LOCATION_UPDATE_INTERVAL_ARRIVING_SECONDS,
      DRIVER_ARRIVED: env.LOCATION_UPDATE_INTERVAL_ARRIVED_SECONDS,
      IN_PROGRESS: env.LOCATION_UPDATE_INTERVAL_IN_PROGRESS_SECONDS,
    },
    cacheTtlSeconds: env.LOCATION_CACHE_TTL_SECONDS,
    accuracyMaxMeters: env.LOCATION_ACCURACY_MAX_METERS,
    updateMaxAgeSeconds: env.LOCATION_UPDATE_MAX_AGE_SECONDS,
    validationMaxSpeedKmh: env.LOCATION_MAX_SPEED_KMH,
    suspicionEnabled: env.LOCATION_SUSPICION_ENABLED !== false,
    suspicionMaxSpeedKmh: env.LOCATION_SUSPICION_MAX_SPEED_KMH,
    suspicionMaxJumpMeters: env.LOCATION_SUSPICION_MAX_JUMP_METERS,
    historyStorageStrategy: env.LOCATION_HISTORY_STORAGE_STRATEGY,
    historySampleIntervalSeconds: env.LOCATION_HISTORY_SAMPLE_INTERVAL_SECONDS,
    historyRetentionDays: env.LOCATION_HISTORY_RETENTION_DAYS,
    maintenanceIntervalSeconds: env.LOCATION_MAINTENANCE_INTERVAL_SECONDS,
    historyCleanupBatchSize: env.LOCATION_HISTORY_CLEANUP_BATCH_SIZE,
  },

  payment: {
    defaultProvider: env.PAYMENT_DEFAULT_PROVIDER,
    supportedCurrencies: env.PAYMENT_CURRENCY_SUPPORTED.split(',')
      .map((value) => value.trim().toUpperCase())
      .filter(Boolean),
    maxAmount: env.PAYMENT_MAX_AMOUNT,
    sessionTtlMinutes: env.PAYMENT_SESSION_TTL_MINUTES,
    authorizationTtlMinutes: env.PAYMENT_AUTHORIZATION_TTL_MINUTES,
    maxRetries: env.PAYMENT_MAX_RETRIES,
    retryBaseMs: env.PAYMENT_RETRY_BASE_MS,
    retryMaxMs: env.PAYMENT_RETRY_MAX_MS,
    stuckThresholdMinutes: env.PAYMENT_STUCK_THRESHOLD_MINUTES,
    refundStuckThresholdMinutes: env.PAYMENT_REFUND_STUCK_THRESHOLD_MINUTES,
    reconciliationBatchSize: env.PAYMENT_RECONCILIATION_BATCH_SIZE,
    maintenanceIntervalSeconds: env.PAYMENT_MAINTENANCE_INTERVAL_SECONDS,
    webhookToleranceSeconds: env.PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
    mockWebhookSecret: env.NODE_ENV === 'production' ? undefined : env.PAYMENT_MOCK_WEBHOOK_SECRET,
    stripe: {
      secretKey: env.STRIPE_SECRET_KEY,
      publishableKey: env.STRIPE_PUBLISHABLE_KEY,
      webhookSecret: env.STRIPE_WEBHOOK_SECRET,
    },
  },

  wallet: {
    topUpEnabled: env.WALLET_TOP_UP_ENABLED === true,
    paymentEnabled: env.WALLET_PAYMENT_ENABLED === true,
    splitPaymentEnabled: env.WALLET_SPLIT_PAYMENT_ENABLED === true,
    topUpMinAmount: env.WALLET_TOP_UP_MIN_AMOUNT,
    topUpMaxAmount: env.WALLET_TOP_UP_MAX_AMOUNT,
    maxBalance: env.WALLET_MAX_BALANCE,
    reservationTtlMinutes: env.WALLET_RESERVATION_TTL_MINUTES,
    pendingTopUpStuckMinutes: env.WALLET_PENDING_TOP_UP_STUCK_MINUTES,
    stuckTransactionMinutes: env.WALLET_STUCK_TRANSACTION_MINUTES,
    maintenanceIntervalSeconds: env.WALLET_MAINTENANCE_INTERVAL_SECONDS,
    reconciliationIntervalMinutes: env.WALLET_RECONCILIATION_INTERVAL_MINUTES,
    reconciliationBatchSize: env.WALLET_RECONCILIATION_BATCH_SIZE,
    reconciliationEscalateAfterRuns: env.WALLET_RECONCILIATION_ESCALATE_AFTER_RUNS,
  },

  driverEarnings: {
    payoutResponsibility: env.DRIVER_PAYOUT_RESPONSIBILITY,
    availabilityEnabled: env.DRIVER_EARNING_AVAILABILITY_ENABLED === true,
    availabilityDelayHours: env.DRIVER_EARNING_AVAILABILITY_DELAY_HOURS,
    requirePaymentConfirmation: env.DRIVER_EARNING_REQUIRE_PAYMENT_CONFIRMATION,
    refundAdjustmentEnabled: env.DRIVER_EARNING_REFUND_ADJUSTMENT_ENABLED === true,
    holdOnAccountSuspension: env.DRIVER_EARNING_HOLD_ON_ACCOUNT_SUSPENSION === true,
    operatorPolicyManagementEnabled: env.OPERATOR_EARNING_POLICY_MANAGEMENT_ENABLED === true,
    recoveryLookbackDays: env.DRIVER_EARNING_RECOVERY_LOOKBACK_DAYS,
    maintenanceIntervalSeconds: env.DRIVER_EARNINGS_MAINTENANCE_INTERVAL_SECONDS,
    reconciliationIntervalMinutes: env.DRIVER_EARNINGS_RECONCILIATION_INTERVAL_MINUTES,
    escalateAfterRuns: env.DRIVER_EARNINGS_ESCALATE_AFTER_RUNS,
    batchSize: env.DRIVER_EARNINGS_BATCH_SIZE,
  },

  driverPayouts: {
    enabled: env.DRIVER_PAYOUTS_ENABLED === true,
    provider: env.DRIVER_PAYOUT_PROVIDER,
    webhookSecret: env.DRIVER_PAYOUT_WEBHOOK_SECRET,
    approvalMode: env.DRIVER_PAYOUT_APPROVAL_MODE,
    autoApprovalMaxAmount: env.DRIVER_PAYOUT_AUTO_APPROVAL_MAX_AMOUNT,
    operatorReviewEnabled: env.DRIVER_PAYOUT_OPERATOR_REVIEW_ENABLED === true,
    cancellationEnabled: env.DRIVER_PAYOUT_CANCELLATION_ENABLED === true,
    partialPayoutsEnabled: env.DRIVER_PARTIAL_PAYOUTS_ENABLED === true,
    minAmount: env.DRIVER_PAYOUT_MIN_AMOUNT,
    maxAmount: env.DRIVER_PAYOUT_MAX_AMOUNT,
    maxOpenRequests: env.DRIVER_PAYOUT_MAX_OPEN_REQUESTS,
    providerTimeoutMs: env.DRIVER_PAYOUT_PROVIDER_TIMEOUT_MS,
    stuckMinutes: env.DRIVER_PAYOUT_STUCK_MINUTES,
  },

  operatorFinance: {
    revenueEnabled: env.OPERATOR_REVENUE_ENABLED === true,
    payableRecognition: env.OPERATOR_PAYABLE_RECOGNITION,
    availabilityEnabled: env.OPERATOR_REVENUE_AVAILABILITY_ENABLED === true,
    availabilityDelayHours: env.OPERATOR_REVENUE_AVAILABILITY_DELAY_HOURS,
    agreementApprovalRequired: env.OPERATOR_AGREEMENT_APPROVAL_REQUIRED,
    refundAdjustmentEnabled: env.OPERATOR_REFUND_ADJUSTMENT_ENABLED === true,
    chargebackAdjustmentEnabled: env.OPERATOR_CHARGEBACK_ADJUSTMENT_ENABLED === true,
    recoveryLookbackDays: env.OPERATOR_FINANCE_RECOVERY_LOOKBACK_DAYS,
    maintenanceIntervalSeconds: env.OPERATOR_FINANCE_MAINTENANCE_INTERVAL_SECONDS,
    reconciliationIntervalMinutes: env.OPERATOR_FINANCE_RECONCILIATION_INTERVAL_MINUTES,
    escalateAfterRuns: env.OPERATOR_FINANCE_ESCALATE_AFTER_RUNS,
    batchSize: env.OPERATOR_FINANCE_BATCH_SIZE,
  },

  operatorSettlements: {
    enabled: env.OPERATOR_SETTLEMENTS_ENABLED === true,
    provider: env.OPERATOR_SETTLEMENT_PROVIDER,
    webhookSecret: env.OPERATOR_SETTLEMENT_WEBHOOK_SECRET,
    selfServiceEnabled: env.OPERATOR_SETTLEMENT_SELF_SERVICE_ENABLED === true,
    automaticEnabled: env.OPERATOR_SETTLEMENT_AUTOMATIC_ENABLED === true,
    partialEnabled: env.OPERATOR_SETTLEMENT_PARTIAL_ENABLED === true,
    inactiveOperatorEnabled: env.OPERATOR_SETTLEMENT_INACTIVE_OPERATOR_ENABLED === true,
    approvalMode: env.OPERATOR_SETTLEMENT_APPROVAL_MODE,
    autoApprovalMaxAmount: env.OPERATOR_SETTLEMENT_AUTO_APPROVAL_MAX_AMOUNT,
    superAdminMinAmount: env.OPERATOR_SETTLEMENT_SUPER_ADMIN_MIN_AMOUNT,
    providerTimeoutMs: env.OPERATOR_SETTLEMENT_PROVIDER_TIMEOUT_MS,
    stuckMinutes: env.OPERATOR_SETTLEMENT_STUCK_MINUTES,
  },

  cancellationRefund: {
    feesEnabled: env.CANCELLATION_FEES_ENABLED === true,
    compensationEnabled: env.CANCELLATION_COMPENSATION_ENABLED === true,
    autoApprovalMaxAmount: env.REFUND_AUTO_APPROVAL_MAX_AMOUNT,
    superAdminMinAmount: env.REFUND_SUPER_ADMIN_MIN_AMOUNT,
    completedRideRequestsEnabled: env.REFUND_COMPLETED_RIDE_REQUESTS_ENABLED === true,
    refundToWalletEnabled: env.REFUND_TO_WALLET_ENABLED === true,
    customerNoShowEnabled: env.NO_SHOW_CUSTOMER_ENABLED === true,
    driverNoShowEnabled: env.NO_SHOW_DRIVER_ENABLED === true,
    driverNoShowDetectionEnabled: env.NO_SHOW_DRIVER_DETECTION_ENABLED === true,
    noShowDisputesEnabled: env.NO_SHOW_DISPUTES_ENABLED === true,
    disputeDeadlineDays: env.REFUND_DISPUTE_DEADLINE_DAYS,
    stuckMinutes: env.REFUND_STUCK_MINUTES,
    lookbackDays: env.CANCELLATION_REFUND_LOOKBACK_DAYS,
    maintenanceIntervalSeconds: env.CANCELLATION_REFUND_MAINTENANCE_INTERVAL_SECONDS,
    batchSize: env.CANCELLATION_REFUND_BATCH_SIZE,
  },

  pricing: {
    quoteExpiryMinutes: env.PRICING_QUOTE_EXPIRY_MINUTES,
    maxBillableDistanceKm: env.PRICING_MAX_BILLABLE_DISTANCE_KM,
    maxBillableDurationMinutes: env.PRICING_MAX_BILLABLE_DURATION_MINUTES,
    surgeEnabled: env.PRICING_SURGE_ENABLED === true,
    surgeMaxMultiplier: env.PRICING_SURGE_MAX_MULTIPLIER,
    maintenanceIntervalSeconds: env.PRICING_MAINTENANCE_INTERVAL_SECONDS,
    tripDataMinAccuracyMeters: env.PRICING_TRIP_DATA_MIN_ACCURACY_METERS,
    tripDataMaxGapSeconds: env.PRICING_TRIP_DATA_MAX_GAP_SECONDS,
    tripDataMinCoveragePercent: env.PRICING_TRIP_DATA_MIN_COVERAGE_PERCENT,
  },

  association: {
    allowDriverInitiated: env.ALLOW_DRIVER_INITIATED_ASSOCIATION ?? false,
    requireTerminationConfirmation: env.ASSOCIATION_TERMINATION_REQUIRES_CONFIRMATION ?? true,
    requireContractOnActivation: env.ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION ?? true,
  },

  ride: {
    idempotencyRetentionHours: env.RIDE_IDEMPOTENCY_RETENTION_HOURS,
    serviceAreaEnforced: env.RIDE_SERVICE_AREA_ENFORCED ?? false,
    supportedServiceAreas: (env.RIDE_SUPPORTED_SERVICE_AREAS ?? '')
      .split(',')
      .map((area) => area.trim())
      .filter(Boolean),
    requirePaymentMethod: env.RIDE_REQUIRE_PAYMENT_METHOD ?? false,
    dispatchExpiryMinutes: env.RIDE_DISPATCH_EXPIRY_MINUTES,
    driverArrivalRadiusKm: env.RIDE_DRIVER_ARRIVAL_RADIUS_KM,
    requireArrivalLocation: env.RIDE_REQUIRE_ARRIVAL_LOCATION,
  },

  scheduledRides: {
    dispatchGraceMs: env.SCHEDULED_RIDE_DISPATCH_GRACE_MINUTES * 60_000,
    busyRetryDelayMs: env.SCHEDULED_RIDE_BUSY_RETRY_SECONDS * 1_000,
    maxBusyRetries: env.SCHEDULED_RIDE_MAX_BUSY_RETRIES,
  },

  security: {
    adminStepUpEnforced: env.ADMIN_MFA_ENABLED && env.ADMIN_STEP_UP_ENFORCED !== false,
    adminMfaEnabled: env.ADMIN_MFA_ENABLED,
    adminSessionIdleTimeoutMs: env.ADMIN_SESSION_IDLE_TIMEOUT_MINUTES * 60_000,
    adminSessionAbsoluteMs: env.ADMIN_SESSION_ABSOLUTE_HOURS * 3_600_000,
    dataEncryptionKey: env.DATA_ENCRYPTION_KEY,
  },

  jwt: {
    accessSecret: env.JWT_ACCESS_SECRET || env.JWT_SECRET,
    accessExpiresIn: env.JWT_ACCESS_EXPIRES_IN,
    refreshSecret: env.JWT_REFRESH_SECRET,
    refreshExpiresInDefault: env.JWT_REFRESH_EXPIRES_IN_DEFAULT,
    refreshExpiresInRemember: env.JWT_REFRESH_EXPIRES_IN_REMEMBER,
  },

  otp: {
    expiresInSeconds: env.OTP_EXPIRES_IN_SECONDS,
    signupSessionTtlSeconds: env.SIGNUP_SESSION_TTL_SECONDS,
  },

  smtp: {
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
  },

  email: {
    fromName: env.EMAIL_FROM_NAME,
    fromAddress: env.EMAIL_FROM_ADDRESS,
  },

  resend: {
    apiKey: env.RESEND_API_KEY,
  },

  rustfs: {
    endpoint: env.RUSTFS_ENDPOINT,
    region: env.RUSTFS_REGION,
    accessKey: env.RUSTFS_ACCESS_KEY,
    secretKey: env.RUSTFS_SECRET_KEY,
    bucket: env.RUSTFS_BUCKET,
    privateBucket: env.RUSTFS_PRIVATE_BUCKET,
    signingEndpoint: env.RUSTFS_SIGNING_ENDPOINT,
    signedUrlTtlSeconds: env.RUSTFS_SIGNED_URL_TTL_SECONDS,
    orphanRetentionHours: env.DRIVER_DOCUMENT_ORPHAN_RETENTION_HOURS,
    publicUrl: env.RUSTFS_PUBLIC_URL,
    allowedUrlHosts: (env.UPLOAD_ALLOWED_URL_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  },

  bulkgate: {
    applicationId: env.BULKGATE_APPLICATION_ID,
    applicationToken: env.BULKGATE_APPLICATION_TOKEN,
  },

  smsAutofill: {
    androidAppHash: env.SMS_ANDROID_APP_HASH,
    webOtpDomain: env.SMS_WEB_OTP_DOMAIN,
  },

  mapbox: {
    accessToken: env.MAPBOX_ACCESS_TOKEN,
  },

  firebase: {
    serviceAccountPath: env.FIREBASE_SERVICE_ACCOUNT_PATH,
  },

  bcrypt: {
    saltRounds: env.BCRYPT_SALT_ROUNDS,
  },

  argon2: {
    memoryKib: env.ARGON2_MEMORY_KIB,
    iterations: env.ARGON2_ITERATIONS,
    parallelism: env.ARGON2_PARALLELISM,
  },

  cors: {
    allowedOrigins: resolveAllowedOrigins(),
  },

  google: {
    clientId: env.GOOGLE_CLIENT_ID,
    androidClientId: env.GOOGLE_ANDROID_CLIENT_ID,
    iosClientId: env.GOOGLE_IOS_CLIENT_ID,
    audiences: [
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_ANDROID_CLIENT_ID,
      env.GOOGLE_IOS_CLIENT_ID,
    ].filter((id): id is string => typeof id === 'string' && id.length > 0),
  },

  facebook: {
    appId: env.FACEBOOK_APP_ID || env.META_APP_ID || '',
    appSecret: env.FACEBOOK_APP_SECRET || env.META_APP_SECRET || '',
  },

  apple: {
    clientId: env.APPLE_CLIENT_ID,
    bundleId: env.APPLE_BUNDLE_ID,
    audiences: [env.APPLE_CLIENT_ID, env.APPLE_BUNDLE_ID].filter((id) => id.length > 0),
  },

  frontend: {
    adminUrl: env.ADMIN_FRONTEND_URL,
    invitationUrl: env.INVITATION_BASE_URL,
  },
} as const;

export type AppConfig = typeof config;
