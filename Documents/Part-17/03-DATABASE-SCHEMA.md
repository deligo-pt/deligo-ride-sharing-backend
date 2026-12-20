# Part 17 — Database Schema

Schema file: `prisma/schema/payment.prisma`. Migration: `prisma/migrations/20261218120000_part17_payment_management`.

## Enums

| Enum | Values |
|---|---|
| `PaymentMethod` (kept) | `CASH`, `CARD`, `WALLET` (legacy Ride/Payment field) |
| `PaymentStatus` | `PENDING`, `INITIATED`, `REQUIRES_ACTION`, `AUTHORIZED`, `PROCESSING`, `CAPTURED`, `SUCCEEDED`, `FAILED`, `CANCELLED`, `EXPIRED`, `REFUND_PENDING`, `PARTIALLY_REFUNDED`, `REFUNDED`, `DISPUTED` |
| `PaymentType` | `IMMEDIATE`, `AUTHORIZATION`, `CAPTURE` |
| `PaymentOperationType` | `CREATE`, `INITIATE`, `AUTHORIZE`, `CAPTURE`, `CANCEL`, `REFUND`, `RETRIEVE`, `RECONCILE`, `TOKENIZE`, `SESSION`, `VERIFY_WEBHOOK`, `RETRY` |
| `PaymentMethodType` | `CREDIT_CARD`, `DEBIT_CARD`, `CARD`, `SAVED_CARD`, `DIGITAL_WALLET`, `OTHER` |
| `PaymentMethodStatus` | `ACTIVE`, `INACTIVE`, `EXPIRED`, `REMOVED` |
| `PaymentRefundStatus` | `PENDING`, `PROCESSING`, `SUCCEEDED`, `FAILED`, `CANCELLED` |
| `PaymentWebhookStatus` | `RECEIVED`, `PROCESSED`, `FAILED`, `SKIPPED` |
| `PaymentReconciliationStatus` | `MATCHED`, `DISCREPANCY`, `RESOLVED`, `ESCALATED` |

`PaymentAttempt.status`, `PaymentTransaction.status` reuse `PaymentStatus` (no duplicate status
enums). Part 17 has no `REQUIRES_REVIEW` refund status (ADR-003).

## Models

### Payment (evolved from `rides.prisma`)

| Field | Type | Notes |
|---|---|---|
| `id` | `String @id @default(uuid())` | |
| `paymentReference` | `String @unique` | `PAY-YYYYMMDD-XXXXXXXX` |
| `customerId` | `String` | → `CustomerProfile.id` (ADR-001, onDelete Restrict) |
| `rideId` | `String @unique` | → `Ride.id` (onDelete Restrict) |
| `fareReference` | `String?` | Part 16 `RideFare.id` / `FareQuote.id` |
| `provider` | `String @default("REDUNIQ")` | Gateway provider key (`STRIPE`, `MOCK`, `REDUNIQ`); Stripe uses existing string columns without a schema migration |
| `amount` | `Decimal @db.Decimal(12, 2)` | Evolved from `Float`; Part 16 compatible |
| `currency` | `String @default("EUR")` | |
| `status` | `PaymentStatus @default(PENDING)` | Validated transitions only |
| `paymentType` | `PaymentType @default(IMMEDIATE)` | |
| `method` | `PaymentMethod @default(CARD)` | Legacy field kept |
| `paymentMethodId` | `String?` | → `PaymentMethod.id` (onDelete SetNull) |
| `transactionRef` | `String? @unique` | Provider transaction reference |
| `providerIntentId`, `providerSessionId` | `String?` | Gateway references |
| `idempotencyKey` | `String? @unique` | Scoped create key |
| `authorizedAt`, `authorizationExpiresAt`, `capturedAt`, `paidAt` | `DateTime?` | Lifecycle timestamps |
| `failureCode`, `failureMessage` | `String?` | Sanitized failure |
| `createdAt`, `updatedAt` | `DateTime` | |

Indexes: `(customerId, createdAt)`, `(status, createdAt)`, `(provider, providerSessionId)`.

### PaymentAttempt

`id`, `paymentId` (→ Payment, Cascade), `attemptNumber`, `provider`, `providerTransactionId`,
`providerSessionId`, `paymentMethodId` (→ PaymentMethod, SetNull), `operationType`,
`amount Decimal(12,2)`, `currency`, `status PaymentStatus`, `idempotencyKey @unique`,
`failureCode`, `failureMessage`, `failureRetryable Boolean?`, `retryCount Int @default(0)`,
`nextRetryAt DateTime?`, `hostedPaymentUrl String?`, `expiresAt DateTime?`, `requiredAction String?`,
`metadata Json?` (sanitized), `initiatedAt`, `completedAt`, timestamps.
Constraints: `@@unique([paymentId, attemptNumber])`, `@@index([paymentId, createdAt])`,
`@@index([status, nextRetryAt])`.

### PaymentTransaction

`id`, `paymentId`, `paymentAttemptId?`, `provider`, `operationType`, `providerReference?`,
`amount Decimal(12,2)`, `currency`, `status PaymentStatus`, `requestReference?`,
`responseReference?`, `idempotencyKey @unique`, `failureCode?`, `metadata Json?`, `createdAt`,
`completedAt?`. Constraints: `@@unique([provider, providerReference])`,
`@@index([paymentId, createdAt])`.

### PaymentMethod

`id`, `customerId` (→ CustomerProfile, Restrict), `provider`, `providerMethodId`,
`type PaymentMethodType`, `brand?`, `lastFourDigits?`, `expiryMonth?`, `expiryYear?`,
`isDefault Boolean @default(false)`, `status PaymentMethodStatus @default(ACTIVE)`, timestamps.
Constraints: `@@unique([provider, providerMethodId])`, `@@index([customerId, status])`.
`providerMethodId` is never returned by any API response or log. For Stripe it stores the
`pm_...` PaymentMethod reference; the gateway attaches that PaymentMethod to a Stripe Customer on
first use and retrieves the Customer reference from Stripe rather than storing extra card data.
Stripe provider sessions (`cs_...`), PaymentIntent references (`pi_...`), charge/refund references
and webhook event IDs (`evt_...`) use the existing `providerSessionId`, `providerIntentId`,
`transactionRef`, `providerRefundId` and `providerEventId` columns. No Stripe schema migration is
required; `Payment.provider` remains a string and existing rows default to `REDUNIQ`.

### PaymentRefund

`id`, `paymentId` (→ Payment, Restrict), `provider`, `providerRefundId?`, `refundId? @unique`
(Part 21 `Refund.id`), `amount Decimal(12,2)`, `currency`, `status PaymentRefundStatus @default(PENDING)`,
`reasonCode?`, `initiatedBy?`, `idempotencyKey? @unique`, `failureCode?`, `failureMessage?`,
`createdAt`, `updatedAt`, `completedAt?`.
Constraints: `@@unique([provider, providerRefundId])`, `@@index([paymentId, status])`,
`@@index([refundId])`.

### PaymentWebhookEvent

`id`, `provider`, `providerEventId`, `paymentId?` (→ Payment, SetNull), `eventType`,
`sanitizedPayload Json`, `signatureVerified Boolean @default(false)`,
`processingStatus PaymentWebhookStatus @default(RECEIVED)`, `receivedAt`, `processedAt?`,
`failureReason?`, `attempts Int @default(0)`, `nextAttemptAt DateTime?`.
Constraints: `@@unique([provider, providerEventId])`,
`@@index([processingStatus, nextAttemptAt])`, `@@index([paymentId])`.

### PaymentStatusHistory

`id`, `paymentId` (→ Payment, Cascade), `paymentAttemptId?` (→ PaymentAttempt, SetNull),
`previousStatus PaymentStatus?`, `newStatus PaymentStatus`, `operationType PaymentOperationType`,
`actorId?`, `providerReference?`, `amount Decimal(12,2)?`, `currency?`, `reasonCode?`,
`metadata Json?`, `correlationId?`, `createdAt`. Append-only (never updated/deleted by the app).
Indexes: `(paymentId, createdAt)`, `(newStatus, createdAt)`.

### PaymentReconciliationRecord

`id`, `paymentId` (→ Payment, Cascade), `provider`, `providerReference?`,
`internalStatus PaymentStatus`, `providerStatus?`, `internalAmount Decimal(12,2)`,
`providerAmount Decimal(12,2)?`, `currency`, `discrepancyType?`,
`reconciliationStatus PaymentReconciliationStatus`, `resolutionNote?`, `resolvedBy?`,
`createdAt`, `resolvedAt?`. Indexes: `(reconciliationStatus, createdAt)`, `(paymentId, createdAt)`.

## Migration notes

- Existing `PaymentStatus.COMPLETED` values are migrated to `SUCCEEDED`; legacy `COMPLETED` is
  removed from the enum (no duplicate paid statuses).
- `payments.amount` is converted `DOUBLE PRECISION` → `NUMERIC(12,2)`.
- `Payment.customerId` is backfilled from `rides.customerId` for any existing rows before `NOT NULL`.
- Part 16 `pricing.maintenance.service.ts` compares `Payment.amount` with `RideFare.finalPayableAmount`
  and remains compatible with Decimal values.
