# Part 34 – External API & Third-Party Integrations

## 1\. Introduction

The External API Integration Management module provides a centralized architecture for integrating third-party services with the TVDE ride-sharing platform.

The platform may depend on external providers for:

- Maps and geolocation.
- Distance and route calculation.
- Payment processing.
- Identity verification.
- SMS delivery.
- Email delivery.
- Push notifications.
- File storage.
- Address autocomplete.
- Analytics and monitoring.
- Other business services.

The purpose of this module is to ensure that all external integrations are secure, reliable, maintainable, observable, and replaceable without tightly coupling business modules to individual providers.

Core responsibilities:

- Provider configuration.
- API client management.
- Credential management.
- Request and response handling.
- Timeout management.
- Retry policies.
- Circuit breakers.
- Rate limiting.
- Webhook management.
- Provider health monitoring.
- Integration logging.
- Error normalization.
- Usage and cost monitoring.
- Provider fallback strategies.
- Integration testing.

## 2\. Integration Architecture

The platform should use a centralized integration layer.

Recommended architecture:

Business Module → Integration Service → Provider Adapter → External Provider

Example:

Ride Management → Maps Integration Service → Google Maps Adapter → Google Maps API

Payment Management → Payment Integration Service → Payment Gateway Adapter → Payment Provider

Part 28 (Notification Management) → Notification Integration Service → Email/SMS/Push Provider

### 2.1 Architecture Principles

- Business modules must not directly depend on provider-specific SDKs.
- External providers must be accessed through dedicated adapters.
- Provider-specific response formats must be normalized.
- Credentials must be stored securely.
- All external requests must have timeout policies.
- Retry policies must be configured per operation.
- Webhooks must be verified and processed idempotently.
- External service failures must not unnecessarily interrupt unrelated business operations.
- Provider changes should require minimal changes to business modules.

## 3\. Provider Categories

The platform may support the following integration categories.

| Category | Purpose | Example Provider |
| --- | --- | --- |
| Maps | Maps and geolocation | Google Maps |
| Routing | Distance and route calculation | Google Routes API |
| Payments | Payment processing | RedUniq or another approved gateway |
| SMS | OTP and SMS delivery | Twilio or another provider |
| Email | Transactional email | AWS SES |
| Push | Mobile push notifications | FCM / APNs |
| Storage | File and document storage | S3-compatible storage |
| Identity | Identity verification | Approved verification provider |
| Monitoring | Error and performance monitoring | Sentry or equivalent |

These are possible integrations, not confirmed provider commitments. Actual provider capabilities, pricing, regional availability, and contractual terms must be verified before implementation.

## 4\. Provider Management

The platform should maintain centralized provider configuration.

### 4.1 Provider Information

Suggested fields:

- providerId
- providerName
- providerCategory
- providerCode
- environment
- providerStatus
- baseUrl
- timeoutMs
- rateLimitConfig
- retryPolicy
- isPrimary
- createdAt
- updatedAt

### 4.2 Provider Status

Suggested statuses:

- ACTIVE
- INACTIVE
- DEGRADED
- MAINTENANCE
- DISABLED

A provider being marked ACTIVE must not be treated as proof that the external service is currently healthy.

### 4.3 Provider Configuration

Configuration may include:

- API endpoint.
- API version.
- Authentication method.
- Timeout.
- Retry configuration.
- Rate limits.
- Webhook configuration.
- Environment.
- Supported operations.

Sensitive credentials must not be stored directly in ordinary configuration records.

## 5\. Provider Adapter Architecture

Each provider should have a dedicated adapter.

Suggested interface:

```
interface ExternalProviderAdapter {
  initialize(): Promise<void>;

  healthCheck(): Promise<ProviderHealthResult>;

  execute<TInput, TOutput>(
    input: TInput
  ): Promise<TOutput>;
}
```

The actual interface should be specialized for each provider category.

### Example Provider Structure

```
integrations/
  core/
    integration-manager.ts
    provider-registry.ts
    provider-health.service.ts
    integration-error.ts

  maps/
    maps.interface.ts
    maps.service.ts
    providers/
      google-maps.adapter.ts

  payments/
    payment-gateway.interface.ts
    payment.service.ts
    providers/
      reduinq.adapter.ts

  email/
    email.interface.ts
    email.service.ts
    providers/
      aws-ses.adapter.ts

  sms/
    sms.interface.ts
    sms.service.ts
    providers/
      twilio.adapter.ts

  push/
    push.interface.ts
    push.service.ts
    providers/
      fcm.adapter.ts
      apns.adapter.ts

  webhooks/
    webhook.service.ts
    webhook-verification.service.ts
    webhook-processing.service.ts
```

Provider names and folders should reflect the integrations actually selected for production.

## 6\. Maps and Geolocation Integration

Maps integration supports core ride-sharing functionality.

### 6.1 Potential Features

- Address autocomplete.
- Place details.
- Geocoding.
- Reverse geocoding.
- Distance calculation.
- Route calculation.
- Estimated travel duration.
- Pickup location validation.
- Drop-off location validation.
- Map-related operational features.

### 6.2 Maps Integration Interface

Suggested methods:

```
interface MapsProvider {
  autocomplete(input: AutocompleteInput): Promise<PlaceSuggestion[]>;

  getPlaceDetails(
    placeId: string
  ): Promise<PlaceDetails>;

  geocode(address: string): Promise<Coordinates>;

  reverseGeocode(
    coordinates: Coordinates
  ): Promise<AddressDetails>;

  calculateDistance(
    origin: Coordinates,
    destination: Coordinates
  ): Promise<DistanceResult>;

  calculateRoute(
    origin: Coordinates,
    destination: Coordinates
  ): Promise<RouteResult>;
}
```

### 6.3 Distance Calculation

The integration layer should normalize distance and duration results.

Suggested response:

```
interface DistanceResult {
  distanceMeters: number;
  durationSeconds: number;
  provider: string;
  calculatedAt: Date;
}
```

### 6.4 Maps Security and Cost Management

- Restrict API keys by application and API.
- Use server-side credentials for backend operations.
- Avoid exposing server-side API secrets to mobile applications.
- Apply request quotas.
- Cache eligible responses.
- Avoid unnecessary repeated route calculations.
- Monitor API usage and billing.
- Track provider-specific errors.
- Validate returned coordinates.

### Important Rules

- Maps provider results must not automatically become the final fare.
- Fare Calculation & Pricing owns fare calculation.
- Ride Management owns ride lifecycle.
- Dispatch owns Driver matching.
- Location Tracking owns live location management.
- Maps integration only provides normalized external map-related data.

## 7\. Payment Gateway Integration

Payment providers must be accessed through a standardized Payment Gateway Adapter.

### 7.1 Payment Integration Responsibilities

- Payment session creation.
- Payment authorization.
- Payment capture.
- Payment status retrieval.
- Refund processing.
- Saved payment method operations where supported.
- Webhook processing.
- Payment reconciliation.
- Authentication flows such as 3DS where supported.

### 7.2 Payment Gateway Interface

Suggested interface:

```
interface PaymentGateway {
  createPaymentSession(
    input: CreatePaymentInput
  ): Promise<PaymentSessionResult>;

  getPaymentStatus(
    providerPaymentId: string
  ): Promise<PaymentStatusResult>;

  authorizePayment(
    input: AuthorizePaymentInput
  ): Promise<AuthorizationResult>;

  capturePayment(
    input: CapturePaymentInput
  ): Promise<CaptureResult>;

  refundPayment(
    input: RefundPaymentInput
  ): Promise<RefundResult>;
}
```

The interface must be adapted to the actual capabilities of the selected gateway.

### 7.3 Payment Provider Rules

- Do not assume all providers support authorization and capture separately.
- Do not assume all providers support saved cards or tokenization.
- Never store raw card numbers or CVV.
- Use provider-approved tokenization.
- Verify webhook signatures.
- Implement idempotency for financial operations.
- Reconcile uncertain payment results before retrying.
- Never treat frontend redirect success as confirmed payment success.

### 7.4 RedUniq Integration

If RedUniq is selected as the payment provider, implement a dedicated RedUniq adapter.

The adapter should handle:

- Payment session initialization.
- Hosted payment flow.
- Provider payment references.
- Authentication or verification requirements.
- Payment status lookup.
- Refund requests.
- Webhook verification.
- Provider-specific error mapping.
- Reconciliation.

All RedUniq endpoints, authentication mechanisms, request fields, webhook formats, and supported payment operations must be confirmed from the official provider documentation and credentials.

## 8\. Email Integration

Email integration should support transactional and approved promotional communication.

### 8.1 Email Use Cases

- Account verification.
- OTP delivery.
- Password reset.
- Ride confirmation.
- Ride receipt.
- Payment confirmation.
- Refund notification.
- Operator approval.
- Driver document expiry.
- Payout notification.
- Support ticket updates.

### 8.2 Email Provider Interface

```
interface EmailProvider {
  sendEmail(
    input: SendEmailInput
  ): Promise<EmailSendResult>;
}
```

### 8.3 Email Requirements

- Template-based messages.
- Localization.
- Sender verification.
- Delivery status tracking where supported.
- Bounce handling.
- Complaint handling.
- Retry policies.
- Provider error normalization.

### 8.4 AWS SES

If AWS SES is selected:

- Configure verified sender identities.
- Manage production sending access.
- Configure bounce and complaint handling.
- Use secure IAM permissions.
- Monitor sending quotas.
- Monitor delivery and rejection metrics.

Provider acceptance does not necessarily mean the email reached the recipient's inbox.

## 9\. SMS Integration

SMS integration may support:

- Phone verification.
- OTP delivery.
- Critical ride notifications.
- Security alerts.
- Approved transactional messages.

### Requirements

- International phone number formatting.
- Provider-specific delivery status mapping.
- Rate limiting.
- OTP expiration.
- Resend restrictions.
- Cost monitoring.
- Delivery failure tracking.

SMS provider responses must be normalized.

Do not use SMS as the only security factor for high-risk administrative operations where stronger alternatives are available.

## 10\. Push Notification Integration

Push notifications may use:

- Firebase Cloud Messaging (FCM).
- Apple Push Notification service (APNs).

### Responsibilities

- Device token registration.
- Device token validation.
- Notification delivery.
- Invalid token cleanup.
- Provider response handling.
- Delivery failure tracking.
- Retry management.

### Important Rules

- Push notifications must not be treated as permanent business records.
- Part 28 (Notification Management) owns notification lifecycle and user preferences.
- External push providers only handle delivery.
- Sensitive information should not be exposed in lock-screen notification payloads unless explicitly justified.

## 11\. File Storage Integration

The platform may use an S3-compatible object storage provider.

Potential use cases:

- Driver documents.
- Vehicle documents.
- Operator licence documents.
- Profile images.
- Support attachments.
- Evidence files.
- Exported reports.

### Storage Interface

```
interface FileStorageProvider {
  upload(
    input: UploadFileInput
  ): Promise<UploadResult>;

  delete(
    fileKey: string
  ): Promise<void>;

  createSignedUrl(
    fileKey: string,
    expiresInSeconds: number
  ): Promise<string>;
}
```

### Storage Security

- Private storage by default.
- Validate file types.
- Validate file size.
- Use generated object keys.
- Prevent path traversal.
- Restrict access through backend authorization.
- Use short-lived signed URLs.
- Scan files where supported.
- Apply retention and deletion policies.

Never expose private document storage through permanent public URLs.

## 12\. Identity Verification Integration

The platform may integrate with third-party identity verification services.

Potential use cases:

- Identity verification.
- Document authenticity checks.
- Liveness checks.
- Address verification.
- Business identity verification.

### Requirements

- Provider adapter architecture.
- Secure document transfer.
- Verification status normalization.
- Result tracking.
- Manual review fallback.
- Provider error handling.
- Data retention controls.
- GDPR compliance review.

### Important Rules

- External verification results must not automatically replace the platform's document verification workflow.
- Admin review may still be required.
- Legal acceptance criteria must be confirmed.
- Do not assume an IMT API exists or is available for the required operation.

## 13\. Webhook Management

Webhooks allow external providers to notify the platform about events.

Examples:

- Payment completed.
- Payment failed.
- Refund completed.
- Email bounced.
- SMS delivery status changed.
- Identity verification completed.
- Storage processing completed.

### 13.1 Webhook Processing Flow

1. Receive webhook request.
2. Validate provider authentication or signature.
3. Validate timestamp and replay protection where supported.
4. Parse payload.
5. Normalize provider event.
6. Check idempotency.
7. Persist the event.
8. Acknowledge the provider according to its requirements.
9. Process the event asynchronously.
10. Record processing outcome.

### 13.2 Webhook Security

- Verify signatures using official provider methods.
- Never trust unverified webhook payloads.
- Apply request size limits.
- Use HTTPS.
- Prevent replay attacks where supported.
- Validate provider event identifiers.
- Maintain idempotency records.
- Avoid logging sensitive payload fields.

### 13.3 Webhook Event Status

Suggested statuses:

- RECEIVED
- VERIFIED
- PROCESSING
- PROCESSED
- FAILED
- IGNORED

A duplicate webhook must not trigger a duplicate financial operation.

## 14\. Retry Management

External API requests may fail due to temporary network or provider problems.

The platform should support controlled retry policies.

### Retryable Errors

Examples:

- Network timeout.
- Temporary connection failure.
- HTTP 429 where retry is allowed.
- HTTP 502.
- HTTP 503.
- HTTP 504.

### Non-Retryable Errors

Examples:

- Invalid credentials.
- Invalid request payload.
- Unsupported operation.
- Validation failure.
- Unauthorized request.
- Business rule rejection.

### Retry Strategy

Use exponential backoff with jitter.

Example:

- First retry: short delay.
- Second retry: longer delay.
- Third retry: longer delay again.

Actual delays and maximum attempts must be configurable.

### Important Rules

- Never blindly retry financial operations.
- Use idempotency keys where supported.
- Reconcile uncertain payment results before retrying.
- Avoid retry storms.
- Respect provider Retry-After headers where applicable.

## 15\. Circuit Breaker Pattern

The platform should implement circuit breakers for unreliable external providers.

Suggested states:

- CLOSED
- OPEN
- HALF_OPEN

### Behavior

**CLOSED**

Requests are allowed normally.

**OPEN**

Requests are temporarily rejected or routed to an approved fallback.

**HALF_OPEN**

A limited number of test requests determine whether the provider has recovered.

Circuit breaker settings should be configurable per provider and operation.

Circuit breakers must not incorrectly report a business operation as successful.

## 16\. Rate Limiting and Quota Management

Each provider may enforce request limits.

The platform should support:

- Provider-level rate limits.
- API operation limits.
- User-level limits.
- Internal concurrency limits.
- Usage quotas.
- Request throttling.

Potential strategies:

- Token bucket.
- Sliding window.
- Fixed window.

The implementation should respect each provider's documented quota and commercial limits.

## 17\. Provider Fallback and Failover

Some integrations may support multiple providers.

Examples:

- Primary SMS provider and secondary SMS provider.
- Primary email provider and secondary email provider.
- Primary maps provider and an approved fallback.

### Fallback Requirements

- Define primary provider.
- Define fallback eligibility.
- Normalize results.
- Prevent duplicate side effects.
- Track provider used.
- Monitor fallback frequency.
- Define business-specific fallback behavior.

### Important Rules

- Do not switch payment providers in the middle of an uncertain transaction without reconciliation.
- Maps fallback results may differ in route and distance.
- Identity verification fallback must follow approved compliance rules.
- Fallback must never bypass business validation.

## 18\. Integration Monitoring

The platform should monitor each provider.

Suggested metrics:

- Total requests.
- Successful requests.
- Failed requests.
- Average response time.
- Timeout count.
- Retry count.
- Rate-limit responses.
- Circuit breaker state.
- Provider availability.
- Webhook processing delay.
- Estimated API cost.

### Provider Health Status

Suggested statuses:

- HEALTHY
- DEGRADED
- UNAVAILABLE
- UNKNOWN

Health status should be based on recent observed results and provider-specific health checks.

A successful health endpoint response does not guarantee every provider operation is functioning correctly.

## 19\. Integration Logging

Every external request should have a correlation reference.

Suggested fields:

- integrationName
- providerName
- operation
- requestId
- correlationId
- idempotencyKey
- responseStatus
- durationMs
- retryCount
- errorCode
- occurredAt

### Logging Rules

Never log:

- API secrets.
- Authorization headers.
- Access tokens.
- Refresh tokens.
- Passwords.
- OTP values.
- CVV.
- Raw payment credentials.
- Unnecessary identity document contents.

Request and response logging must use redaction and data minimization.

## 20\. Integration Error Management

Provider errors should be normalized into an internal error structure.

Suggested interface:

```
interface IntegrationError {
  provider: string;
  operation: string;
  code: string;
  message: string;
  retryable: boolean;
  httpStatus?: number;
  requestId?: string;
}
```

Business modules should receive consistent internal errors rather than depending on provider-specific error formats.

Error handling must distinguish:

- Provider failure.
- Network failure.
- Authentication failure.
- Validation failure.
- Timeout.
- Rate limit.
- Unknown transaction outcome.
- Unsupported operation.

## 21\. Suggested Data Models

### 21.1 IntegrationProvider

Suggested fields:

- providerName
- providerCode
- category
- environment
- providerStatus
- baseUrl
- configuration
- isPrimary
- createdAt
- updatedAt

### 21.2 IntegrationOperationLog

Suggested fields:

- providerId
- operation
- requestId
- correlationId
- idempotencyKey
- responseStatus
- durationMs
- retryCount
- errorCode
- createdAt

### 21.3 IntegrationWebhookEvent

Suggested fields:

- providerId
- providerEventId
- eventType
- payloadReference
- signatureStatus
- processingStatus
- receivedAt
- processedAt
- errorMessage

### 21.4 IntegrationHealth

Suggested fields:

- providerId
- healthStatus
- lastSuccessfulRequestAt
- lastFailedRequestAt
- averageResponseTime
- failureRate
- checkedAt

### 21.5 IntegrationUsage

Suggested fields:

- providerId
- operation
- requestCount
- successCount
- failureCount
- estimatedCost
- reportingPeriod
- calculatedAt

### 21.6 IntegrationCredentialMetadata

Suggested fields:

- providerId
- credentialReference
- credentialVersion
- credentialStatus
- rotatedAt
- expiresAt

Actual credentials and secrets must remain in an approved secrets-management system.

### 21.7 IntegrationRetryJob

Suggested fields:

- providerId
- operation
- payloadReference
- idempotencyKey
- retryCount
- maxRetries
- nextRetryAt
- jobStatus
- lastError
- createdAt

Do not use this generic retry model to blindly replay operations with uncertain financial outcomes.

## 22\. API Endpoints

### Provider Management

- GET /admin/integrations/providers
- GET /admin/integrations/providers/:providerId
- POST /admin/integrations/providers
- PATCH /admin/integrations/providers/:providerId
- PATCH /admin/integrations/providers/:providerId/status

### Provider Health

- GET /admin/integrations/health
- GET /admin/integrations/providers/:providerId/health

### Integration Logs

- GET /admin/integrations/logs
- GET /admin/integrations/logs/:logId

### Webhook Management

- GET /admin/integrations/webhooks
- GET /admin/integrations/webhooks/:eventId
- POST /admin/integrations/webhooks/:eventId/reprocess

### Usage and Cost

- GET /admin/integrations/usage
- GET /admin/integrations/costs

### Provider Configuration

- GET /admin/integrations/configuration
- PATCH /admin/integrations/configuration/:providerId

All administrative endpoints must require appropriate permissions.

Secrets must never be returned through provider configuration APIs.

## 23\. Background Jobs

Suggested jobs:

- Provider health checks.
- Failed request retry processing.
- Webhook event processing.
- Failed webhook recovery.
- Expired credential monitoring.
- Credential rotation reminders.
- Provider usage aggregation.
- API cost calculation.
- Integration log archival.
- Provider degradation alerts.
- Circuit breaker recovery checks.
- Dead-letter queue monitoring.

Jobs must be idempotent and retry-safe.

## 24\. Security and GDPR

Requirements:

- Secure API credentials.
- Encrypt sensitive configuration.
- Use HTTPS.
- Verify webhook signatures.
- Restrict provider configuration access.
- Apply request and response redaction.
- Prevent sensitive information in logs.
- Apply data retention policies.
- Audit provider configuration changes.
- Secure document transfers.
- Review third-party data processing agreements.
- Assess international data transfers.
- Apply GDPR data minimization.
- Maintain provider access records.

Third-party integrations must not introduce uncontrolled personal data sharing.

## 25\. Testing Requirements

### Provider Adapter Tests

- Successful requests.
- Invalid responses.
- Timeout handling.
- Authentication failures.
- Provider errors.
- Response normalization.

### Retry Tests

- Retryable errors.
- Non-retryable errors.
- Maximum retry count.
- Exponential backoff.
- Retry-After handling.
- Idempotency protection.

### Webhook Tests

- Valid signature.
- Invalid signature.
- Duplicate event.
- Replay attempt.
- Malformed payload.
- Delayed processing.
- Failed processing recovery.

### Payment Integration Tests

- Payment session creation.
- Payment status lookup.
- Authorization.
- Capture.
- Refund.
- Authentication-required flow.
- Unknown transaction outcome.
- Duplicate webhook prevention.

### Maps Integration Tests

- Geocoding.
- Reverse geocoding.
- Distance calculation.
- Route calculation.
- Invalid coordinates.
- Provider timeout.
- Quota exceeded.

### Notification Integration Tests

- Email sending.
- SMS sending.
- Push delivery.
- Invalid device token.
- Provider rejection.
- Delivery status update.

### Security Tests

- Credential leakage prevention.
- Unauthorized configuration access.
- Webhook forgery prevention.
- Request log redaction.
- Rate limiting.
- Secret rotation.

### Reliability Tests

- Provider downtime.
- Circuit breaker behavior.
- Fallback behavior.
- Recovery after outage.
- Dead-letter queue processing.

## 26\. Pending Business and Technical Decisions

The following decisions must be confirmed:

1. Which Maps provider will be used?
2. Which Maps APIs are required?
3. What is the expected Maps API usage and budget?
4. Which Payment Gateway will be used in production?
5. What are the confirmed RedUniq API capabilities?
6. Which SMS provider will be used?
7. Will AWS SES be the primary email provider?
8. Will FCM and APNs be used for push notifications?
9. Which object storage provider will be selected?
10. Is third-party identity verification required?
11. Is a secondary provider required for critical integrations?
12. Which providers support idempotency?
13. Which providers support signed webhooks?
14. What are the timeout and retry policies per operation?
15. What are the provider rate limits?
16. What are the API usage and cost limits?
17. Which provider health checks are available?
18. What is the integration log retention policy?
19. Which webhooks must be processed synchronously versus asynchronously?
20. What is the approved secrets-management solution?
21. Which providers process personal data outside the EEA?
22. What data processing agreements are required?
23. Which integrations are mandatory for the initial release?

## 27\. Final Architecture Rules

- All external providers must be accessed through dedicated adapters.
- Business modules must not depend directly on provider-specific SDKs.
- Provider responses must be normalized.
- Secrets must be stored in secure secret-management infrastructure.
- All requests must have appropriate timeout policies.
- Retry policies must be operation-specific.
- Financial operations must use idempotency and reconciliation.
- Webhooks must be verified and processed idempotently.
- Provider failures must be observable.
- Circuit breakers must prevent uncontrolled repeated failures.
- Fallback behavior must be explicitly defined.
- API usage and cost must be monitored.
- Sensitive information must never appear in logs.
- Provider changes must not require unnecessary changes to business logic.
- Third-party data processing must follow approved privacy and legal requirements.

## 28\. Related Backend Modules

This module integrates with:

- Basic Backend Setup.
- Part 23 (Authentication & Authorization).
- Part 26 (Customer Management).
- Driver Management.
- TVDE Operator Management.
- Fleet Manager Management.
- Vehicle Management.
- Driver Eligibility Management.
- Ride Management.
- Ride Matching & Dispatch.
- Real-Time Location Tracking.
- Fare Calculation & Pricing.
- Payment Management.
- Wallet & Transaction Management.
- Cancellation & Refund Management.
- Driver Earnings & Payout.
- Operator Revenue & Settlement.
- Part 28 (Notification Management).
- Part 31 (Support & Dispute Management).
- Part 24 (Admin & Super Admin Management).
- Part 32 (Reporting & Analytics).
- Part 27 (Security & GDPR Management).

**Priority:** P0 – Core External Service Connectivity and Reliability