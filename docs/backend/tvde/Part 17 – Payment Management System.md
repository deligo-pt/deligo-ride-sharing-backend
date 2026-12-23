# Part 17 – Payment Management System

# Part 17 – Payment Management System

**Priority:** P0  
**Module:** Payment Management  
**Platform:** Portugal TVDE Ride-Sharing Platform  
**Document Type:** Backend Functional & Technical Specification  
**Status:** Specification — Requires Existing Codebase Audit Before Implementation

> **Implementation note (2026-12-23).** Where this specification differs, the code is as follows.
>
> - Rides are prepaid: the payment is taken (or authorized) before dispatch, from the estimate. Cash is
>   not accepted.
> - A paid ride that ends without a trip is refunded or voided automatically, without maker-checker.
> - An ended ride accepts no payment (`409 PAYMENT_RIDE_NOT_PAYABLE`).
>
> Details: `docs/backend/modules/Part-17/06-WORKFLOWS.md`.

---

# 1\. Introduction

The Payment Management module is responsible for processing, tracking, and reconciling payments associated with Customer rides.

It acts as the payment coordination layer between:

- Ride Management (Part 13)
- Ride Matching & Dispatch (Part 14), indirectly where operational payment state is relevant
- Real-Time Location Tracking (Part 15), indirectly through completed trip data
- Fare Calculation & Pricing (Part 16)
- Wallet & Transaction Management (Part 18)
- External Payment Gateway providers
- Part 28 (Notification Management)
- Part 24 (Admin Management)

The module must ensure that payment operations are secure, reliable, idempotent, traceable, and financially consistent.

Payment Management must reuse the existing payment infrastructure wherever possible rather than introducing duplicate payment services or gateway integrations.

## 1.1 Primary Objectives

- Support Customer ride payments.
- Integrate with external payment gateways.
- Create and manage payment intents or sessions.
- Support authorization and capture when the selected gateway permits them.
- Support immediate payment flows where authorization and capture are not separate.
- Process payment success and failure responses.
- Handle payment gateway webhooks securely.
- Support tokenized saved payment methods where permitted.
- Coordinate full and partial refunds.
- Handle payment retries safely.
- Prevent duplicate financial operations.
- Maintain complete payment transaction history.
- Reconcile internal payment records with gateway records.
- Publish reliable payment-related domain events.
- Provide accurate payment status information.
- Maintain a clear separation between payment processing and financial accounting.

## 1.2 Existing Payment Infrastructure

The existing Deligo backend already contains payment-related functionality.

Known existing flow:

1. `POST /checkout` creates a `CheckoutSummary` with `PENDING` status.
2. RedUniq `initPayment` creates a hosted payment session.
3. When payment starts, the checkout status changes to `PROCESSING`.
4. Payment reconciliation checks RedUniq payment statuses.
5. The saved-card flow stores a `savedCardToken` in the checkout summary.

These existing implementations must be audited before introducing new models, services, endpoints, or workflows.

### Mandatory Reuse Rules

- Inspect the existing RedUniq integration before designing a replacement.
- Reuse existing payment gateway clients and service abstractions where appropriate.
- Reuse existing checkout/payment records when they already represent the required domain concepts.
- Do not introduce a second payment initialization flow without a documented architectural reason.
- Do not duplicate existing reconciliation logic.
- Preserve existing saved-card functionality where it is compatible with the approved payment architecture.
- Identify whether `CheckoutSummary` should remain the payment coordination record or whether a separate Payment aggregate is required.
- Avoid creating duplicate payment status enums or transaction history models.
- Do not assume that RedUniq supports authorization, capture, refunds, or saved-card operations without verifying its official API documentation and existing integration.

The final implementation design must be based on the actual codebase audit, not assumptions.

---

# 2\. Architecture Boundaries & Module Ownership

Payment Management must have clearly defined ownership boundaries with Parts 13–16 and future financial modules.

## 2.1 Part 13 – Ride Management

Part 13 owns:

- Ride creation.
- Ride lifecycle.
- Ride status transitions.
- Ride assignment.
- Ride completion orchestration.
- Ride cancellation orchestration.
- Authorization of Ride state changes.

Payment Management must not independently modify Ride status.

When a Ride reaches the appropriate lifecycle state, Part 13 or its domain event flow may trigger the required payment operation.

Payment Management processes the financial operation and publishes payment events.

## 2.2 Part 14 – Ride Matching & Dispatch

Part 14 owns:

- Driver availability.
- Driver discovery.
- Matching.
- Offer management.
- Dispatch.
- Assignment and reassignment coordination.

Payment Management must not implement Driver matching or dispatch logic.

Payment status must not become an alternative source of truth for Driver availability.

## 2.3 Part 15 – Real-Time Location Tracking

Part 15 owns:

- GPS ingestion.
- Location validation.
- Latest Driver location.
- Location freshness.
- Location history.
- Geofence verification.
- Live tracking.

Payment Management does not independently collect GPS data or calculate trip distance.

## 2.4 Part 16 – Fare Calculation & Pricing

Part 16 is the authoritative source for:

- Estimated fare.
- Final fare.
- Fare breakdown.
- Pricing configuration.
- Pricing snapshots.
- Discounts and pricing adjustments.

Payment Management must consume the final payable amount produced by Part 16.

It must never independently recalculate the ride fare.

The payment record must preserve the amount and currency used for the actual payment operation.

## 2.5 Part 17 – Payment Management

Part 17 owns:

- Payment lifecycle.
- Payment intent/session coordination.
- Payment attempts.
- Gateway communication.
- Authorization and capture where supported.
- Immediate payment processing.
- Payment status synchronization.
- Webhook processing.
- Payment transaction history.
- Payment reconciliation.
- Payment-related refund execution.
- Payment-related audit records.
- Payment domain events.

## 2.6 Part 18 – Wallet & Transaction Management

Part 18 owns:

- Wallet accounts.
- Wallet balances.
- Wallet ledger.
- Wallet credits and debits.
- Wallet transaction history.
- Wallet-to-wallet operations where applicable.

Part 17 may integrate with Part 18 when wallet-based payment is approved.

However, Part 17 must not maintain a second wallet balance or duplicate wallet ledger.

## 2.7 Future Financial Modules

| Module | Responsibility |
| --- | --- |
| Part 17 – Payment Management | Gateway payment processing and payment lifecycle |
| Part 18 – Wallet & Transaction Management | Wallet balances and wallet ledger |
| Driver Earnings & Payout | Driver earnings, payable balances and payouts |
| Operator Revenue & Settlement | Operator financial balances and settlement |
| Cancellation & Refund Management | Cancellation policy, refund eligibility and refund orchestration |

Payment Management must publish reliable events for dependent financial modules. It must not directly modify their internal records.

---

# 3\. User Roles & Responsibilities

## 3.1 CUSTOMER

Customers can:

- View available payment methods.
- Select a payment method.
- Initiate ride payments.
- Complete hosted payment authentication when required.
- Resume an eligible payment session.
- View payment status.
- View their payment history.
- View payment receipts.
- Request payment-related support.
- View refund status.

Customers must only access their own payment records and payment methods.

## 3.2 DRIVER

Drivers can:

- View relevant ride payment status where operationally necessary.
- View authorized payment summaries for their rides.
- View relevant payment-related information for completed rides.

Drivers must not:

- Access Customer card details.
- Access saved payment tokens.
- Initiate Customer payments.
- Modify payment records.
- Initiate unauthorized refunds.

## 3.3 TVDE_OPERATOR

TVDE Operators can:

- View permitted payment summaries.
- Monitor relevant ride payment activity.
- Access payment-related reports according to their permissions.

Operators must not access sensitive Customer payment credentials.

## 3.4 FLEET_MANAGER

Fleet Managers can:

- View permitted payment summaries.
- Monitor relevant ride payment activity.
- Access payment information according to their OperatorMember permissions.

A Fleet Manager must not gain access to payment information outside their authorized Operator scope.

## 3.5 ADMIN

Admins can:

- Monitor platform payment activity.
- Investigate payment failures.
- View payment transaction records.
- Review refund requests.
- Perform explicitly authorized payment operations.
- Monitor reconciliation discrepancies.
- Investigate disputed or inconsistent payment records.

## 3.6 SUPER_ADMIN

Super Admins can:

- Manage global payment configuration.
- Manage payment gateway configuration through secure configuration management.
- Manage payment policies.
- Review platform-wide payment activity.
- Authorize sensitive payment operations.

Sensitive financial actions must be recorded in the audit log.

Role names alone must not automatically grant unrestricted access to payment operations. Explicit permissions must be enforced.

---

# 4\. Payment Architecture

The Payment Management module should use a provider-independent internal architecture.

The architecture must separate:

1. Internal payment records.
2. Individual payment attempts.
3. Gateway transactions.
4. Payment methods.
5. Gateway webhook events.
6. Refund operations.
7. Payment status history.
8. Reconciliation records.

These concepts may reuse existing database models where appropriate.

## 4.1 Main Components

### Payment Service

Responsible for:

- Creating payment records.
- Managing payment state transitions.
- Initiating payment operations.
- Coordinating authorization and capture.
- Managing payment attempts.
- Publishing payment events.

### Payment Gateway Adapter

Responsible for:

- Communicating with the selected payment provider.
- Mapping provider-specific requests and responses.
- Retrieving payment status.
- Initiating supported payment operations.
- Handling provider-specific errors.

### Payment Method Service

Responsible for:

- Managing tokenized payment method references.
- Verifying Customer ownership.
- Managing saved payment method status.
- Removing or deactivating payment methods.

### Payment Webhook Handler

Responsible for:

- Receiving gateway notifications.
- Verifying authenticity.
- Deduplicating events.
- Validating provider references.
- Processing allowed payment transitions.

### Refund Service

Responsible for:

- Executing authorized refund operations.
- Tracking refund requests and results.
- Preventing duplicate refunds.
- Synchronizing refund status with the gateway.

Refund eligibility and cancellation policy must be owned by the appropriate business workflow, not independently invented by the Payment Service.

### Payment Reconciliation Service

Responsible for:

- Detecting missing webhook events.
- Retrieving gateway transaction status.
- Identifying internal/gateway mismatches.
- Recovering uncertain payment operations.
- Generating reconciliation records.

### Payment Event Publisher

Responsible for publishing payment-related domain events reliably.

It should reuse the existing event/outbox architecture where suitable.

---

# 5\. Supported Payment Methods

The platform may support multiple payment methods depending on the selected provider and business requirements.

## 5.1 Initial Payment Methods

Potential payment methods:

- Credit Card.
- Debit Card.
- Saved Card.
- Digital Wallet.
- Other payment methods supported by the selected gateway.

The initial production payment methods must be explicitly confirmed.

Do not implement a payment method merely because the internal architecture supports it.

## 5.2 Payment Method Information

Suggested conceptual fields:

| Field | Description |
| --- | --- |
| id  | Internal payment method ID |
| customerId | Customer ID. This is `Customer.id`, not `User.id` (ADR-001) |
| provider | Payment gateway |
| providerMethodId | Provider-issued payment method reference |
| type | Card or supported method type |
| brand | Card brand, if available |
| lastFourDigits | Last four digits, if available |
| expiryMonth | Expiry month, if available |
| expiryYear | Expiry year, if available |
| isDefault | Whether this is the default method |
| status | Payment method status |
| createdAt | Creation timestamp |
| updatedAt | Last update timestamp |

The actual schema must be reconciled with the existing saved-card implementation.

## 5.3 Payment Credential Security

The platform must never store:

- Full card numbers.
- CVV/CVC.
- Raw card authentication credentials.
- Sensitive authentication secrets.

Card information must be handled by the gateway or its approved tokenization mechanism.

Store only provider-issued tokens or payment method references where permitted.

PCI DSS obligations must be assessed according to the selected integration model.

## 5.4 Saved Card Token Handling

The existing backend stores a `savedCardToken` in the checkout summary.

Before reusing or expanding this behavior:

- Determine exactly what the token represents.
- Confirm whether it is a reusable provider token or a temporary payment reference.
- Confirm its Customer ownership.
- Confirm its expiration and revocation behavior.
- Confirm whether it can be used for future off-session payments.
- Confirm whether additional Customer authentication is required.
- Avoid exposing the token to frontend clients.
- Avoid logging the token.
- Store it only according to provider and security requirements.

Do not assume that every provider token can be reused for every payment scenario.

---

# 6\. Payment Lifecycle

Payment status must remain separate from Ride status.

A Ride can be completed while payment remains pending, processing, or failed.

A successful Ride completion must not automatically imply successful payment.

## 6.1 Suggested Payment Statuses

The following is a conceptual status model. It must be reconciled with the existing implementation and actual provider capabilities before adding or changing enums.

| Status | Description |
| --- | --- |
| PENDING | Internal payment record created |
| INITIATED | Payment operation started |
| REQUIRES_ACTION | Customer authentication or action required |
| AUTHORIZED | Payment authorized but not necessarily captured |
| PROCESSING | Gateway is processing the payment |
| CAPTURED | Payment successfully captured |
| SUCCEEDED | Payment successfully completed |
| FAILED | Payment failed |
| CANCELLED | Payment cancelled |
| EXPIRED | Payment session or authorization expired |
| REFUND_PENDING | Refund requested |
| PARTIALLY_REFUNDED | Part of the payment refunded |
| REFUNDED | Fully refunded |
| DISPUTED | Payment disputed or charged back |

### Status Design Rules

- `AUTHORIZED` must not be treated as captured or paid.
- `CAPTURED` and `SUCCEEDED` must be mapped consistently.
- Do not maintain two statuses with identical meanings unless the provider or business flow requires the distinction.
- Refund status should preferably be tracked independently from the original payment status.
- **ADR-003:** `REFUND_PENDING`, `PARTIALLY_REFUNDED` and `REFUNDED` are derived by Part 17 from its `PaymentRefund` records. No other module sets them, and a refund event never writes them directly.
- Disputes and chargebacks should preserve the original payment record.
- Status transitions must be explicitly validated.
- A delayed webhook must not blindly overwrite a newer verified state.

## 6.2 Payment Attempt vs Payment

A Payment represents the platform's logical obligation to collect a defined amount.

A Payment Attempt represents an individual attempt to collect that amount.

Example:

1. Customer initiates a payment.
2. First gateway attempt fails.
3. Customer selects another payment method.
4. Second attempt succeeds.

The system must preserve both attempts without creating duplicate successful charges.

The exact relationship between Payment and PaymentAttempt must be reconciled with existing models.

## 6.3 Primary Payment Flow

1. Customer creates a Ride request.
2. Part 13 creates and manages the Ride.
3. Part 16 generates the estimated fare.
4. Customer selects an available payment method.
5. Part 17 creates or retrieves the appropriate internal payment record.
6. Part 17 initiates the payment through the gateway.
7. Gateway creates a payment session or equivalent operation.
8. Customer completes any required authentication.
9. Gateway processes the payment.
10. Backend receives a trusted gateway response or verified webhook.
11. Part 17 updates the payment state.
12. Part 17 publishes the appropriate payment event.
13. Customer is notified where appropriate.

The actual collection timing must follow the approved business flow.

## 6.4 Post-Ride Payment Flow

For payment methods requiring final collection after the Ride:

1. Part 13 completes the Ride through its authorized lifecycle transition.
2. Part 16 calculates and persists the final fare.
3. Part 17 receives the final payable amount and pricing reference.
4. Part 17 validates the payment amount and currency.
5. Part 17 checks whether an authorization already exists.
6. Part 17 initiates capture or the provider-supported payment operation.
7. Gateway processes the operation.
8. Part 17 processes the verified result.
9. Part 17 publishes the payment result.

Part 17 must not calculate the final fare itself.

---

# 7\. Payment Intent & Session Management

The platform should use an internal Payment Intent or equivalent abstraction.

This provides a consistent internal interface even when different gateways have different API structures.

## 7.1 Payment Intent

A Payment Intent represents the platform's intention to collect a specific amount from a Customer.

Suggested conceptual fields:

- id
- paymentReference
- customerId
- rideId
- fareReference
- amount
- currency
- paymentMethodId
- provider
- providerIntentId
- providerSessionId
- status
- idempotencyKey
- createdAt
- updatedAt

The final data model must avoid duplicating an existing CheckoutSummary or Payment model.

## 7.2 Payment Session

A Payment Session represents a gateway-hosted payment process.

It may contain:

- Internal session reference.
- Provider session reference.
- Hosted payment URL.
- Expiration timestamp.
- Required Customer action.
- Sanitized gateway response metadata.

Hosted payment URLs must be exposed only to the authorized Customer.

Sensitive provider response data must not be returned directly.

## 7.3 Payment Intent Rules

- One payment intent must represent one clearly defined payment obligation.
- Repeated requests must not create duplicate charges.
- Payment amount and currency must be validated.
- Ride and Customer ownership must be verified.
- Payment method ownership must be verified.
- Gateway references must be stored.
- Every logical payment operation must have an idempotency mechanism.
- The same operation must not be recreated because a frontend request timed out.
- Existing pending payment sessions should be retrieved or resumed where supported.

---

# 8\. Payment Authorization

Authorization reserves or verifies an amount through the payment gateway without necessarily collecting the funds immediately.

This capability depends on the gateway and selected payment method.

## 8.1 Authorization Flow

1. Create an authorization operation.
2. Send the request through the gateway adapter.
3. Process required Customer authentication.
4. Receive the trusted gateway result.
5. Store the authorization reference.
6. Update payment status to AUTHORIZED.
7. Continue the approved Ride workflow.

## 8.2 Authorization Rules

- Authorization amount must be validated.
- Authorization expiration must be tracked.
- Authorization must not be treated as successful capture.
- Failed authorization must not be marked as paid.
- Gateway response must be verified.
- Duplicate authorization requests must be prevented.
- Authorization references must be preserved.

## 8.3 Authorization Expiration

If authorization expires before capture:

- Mark the authorization operation as expired or invalid.
- Determine whether a new authorization is required.
- Do not capture against an expired authorization.
- Record the outcome.
- Avoid creating a new charge without checking the existing provider transaction.

---

# 9\. Payment Capture

Capture collects funds against a previously authorized payment.

## 9.1 Capture Flow

1. Part 13 completes the Ride.
2. Part 16 calculates and persists the final fare.
3. Part 17 retrieves the authoritative final fare.
4. Part 17 validates the amount and currency.
5. Existing authorization is checked.
6. Capture is initiated through the gateway adapter.
7. Gateway response is processed.
8. Payment status is updated.
9. Relevant payment events are published.

## 9.2 Capture Rules

- Capture must not exceed the authorized amount unless the provider and approved business flow explicitly support the required adjustment.
- Capture requests must be idempotent.
- Duplicate capture attempts must be prevented.
- Gateway capture references must be stored.
- Failed captures must be recoverable.
- Capture must not be considered successful based only on a frontend response.

## 9.3 Final Fare Exceeds Authorized Amount

If the final fare exceeds the authorized amount:

- Do not silently capture more than the authorized amount.
- Do not modify the Part 16 final fare.
- Determine whether an additional authorization is supported.
- Otherwise, initiate an approved additional payment collection flow.
- Preserve the relationship between the original authorization and subsequent payment operation.
- Record the complete financial history.

The business team must approve the applicable policy.

## 9.4 Gateways Without Separate Authorization and Capture

Some providers may support immediate payment without separate authorization and capture.

The internal architecture must support:

- Immediate payment.
- Authorization followed by capture.
- Other provider-supported collection flows.

Only capabilities verified through the provider's official documentation and actual integration may be implemented.

---

# 10\. Payment Authentication & Customer Actions

Some payment methods require additional Customer authentication.

Examples include 3-D Secure or other provider-required authentication.

## 10.1 Required Customer Actions

The system may need to:

- Redirect Customer to a hosted payment page.
- Display an authentication challenge.
- Resume an existing payment session.
- Verify payment completion.
- Handle abandoned authentication sessions.

## 10.2 Authentication Rules

- Authentication must follow the gateway's approved flow.
- Backend must not trust frontend success callbacks.
- Redirecting to a success page does not prove payment success.
- Final payment status must be verified through trusted gateway information.
- Authentication failures must be recorded.
- Expired authentication sessions must not be reused.

## 10.3 Payment Session Resume

If a Customer closes the payment page or loses connectivity:

- Retrieve the existing payment session where supported.
- Check the current gateway status.
- Resume authentication if the session is still valid.
- Do not create another payment merely because the frontend did not receive a response.
- Reconcile uncertain payment outcomes before allowing another attempt.

---

# 11\. Saved Payment Methods

The platform may allow Customers to save payment methods using gateway tokenization.

## 11.1 Saved Method Registration

1. Customer requests to save a payment method.
2. Gateway performs secure tokenization.
3. Gateway returns a payment method reference.
4. Backend validates and stores the reference.
5. Customer can select the saved method for future payments.

## 11.2 Saved Method Usage

Before using a saved method:

- Verify that it belongs to the Customer.
- Verify that it is active.
- Verify that the provider reference is valid.
- Check whether additional authentication is required.
- Confirm that the token supports the intended payment operation.
- Create the payment operation using the approved provider flow.

## 11.3 Saved Method Removal

When a Customer removes a saved method:

- Validate ownership.
- Remove or deactivate the gateway token according to provider requirements.
- Prevent future use.
- Preserve historical payment records.
- Record the removal operation.

Removing a saved method must not delete historical payment records.

---

# 12\. Payment Gateway Integration

The system should use a provider-independent payment integration layer.

## 12.1 Gateway Adapter

Suggested conceptual operations:

- createPayment
- authorizePayment
- capturePayment
- cancelPayment
- refundPayment
- retrievePayment
- verifyWebhook
- tokenizePaymentMethod
- retrievePaymentMethod
- reconcilePayment

Only operations supported by the selected provider should be implemented.

Unsupported operations must return a controlled capability or validation error.

## 12.2 Gateway Configuration

Suggested configuration:

- provider
- environment
- merchantAccountReference
- API credentials reference
- webhook endpoint configuration
- supported currencies
- supported payment methods
- timeout configuration
- retry configuration
- provider status mapping

Secrets must be stored in secure environment or secrets management infrastructure.

They must never be:

- Exposed to frontend clients.
- Included in API responses.
- Printed in logs.
- Included in exception messages.
- Stored in ordinary audit metadata.

## 12.3 Existing RedUniq Integration

RedUniq is the existing payment gateway integration in the Deligo backend.

The implementation must audit and reuse this integration.

### Required Audit

Inspect:

- Existing RedUniq client/service.
- Existing `initPayment` flow.
- Existing hosted payment session handling.
- Existing CheckoutSummary lifecycle.
- Existing `PENDING` and `PROCESSING` transitions.
- Existing payment reconciliation.
- Existing saved-card token handling.
- Existing payment webhook routes, if any.
- Existing provider transaction/reference storage.
- Existing payment-related tests.

### RedUniq Integration Rules

- Follow official RedUniq API documentation.
- Preserve existing working integration behavior unless a documented issue requires change.
- Map internal payment states to actual RedUniq states.
- Store RedUniq transaction and session references.
- Verify webhooks using RedUniq's documented authentication mechanism.
- Handle hosted payment sessions.
- Support saved-card tokens only according to provider rules.
- Implement payment status reconciliation.
- Handle provider-specific errors through the RedUniq adapter.
- Do not invent RedUniq API endpoints, request fields, response fields, or signature algorithms.
- Do not assume support for separate authorization and capture.
- Do not assume support for partial refunds or reusable saved-card tokens without verification.

### Provider Credentials

No RedUniq credentials are assumed to be available in the local development environment.

Tests must use mocked provider responses.

No real payment operation should be initiated during automated testing.

---

# 13\. Webhook Management

Payment webhooks are essential for asynchronous gateway communication.

## 13.1 Webhook Processing Flow

1. Gateway sends a webhook.
2. Backend receives the event.
3. Verify webhook authenticity.
4. Validate required event fields.
5. Check event duplication.
6. Identify the internal payment.
7. Validate gateway transaction references.
8. Validate amount and currency where supplied.
9. Validate the allowed status transition.
10. Persist the webhook event.
11. Update payment state safely.
12. Record payment history.
13. Publish relevant domain events.
14. Return the provider-required acknowledgment.

The exact acknowledgment behavior must follow the provider's official requirements.

## 13.2 Webhook Security

The backend must:

- Verify signatures or provider-approved authentication.
- Reject invalid authentication.
- Validate event origin where supported.
- Prevent replay attacks.
- Avoid trusting unverified webhook payloads.
- Avoid exposing sensitive payment information.
- Avoid logging secrets or card credentials.

If the provider requires the raw request body for signature verification, the implementation must preserve it using the existing backend middleware conventions.

Do not assume every provider uses the same verification algorithm.

## 13.3 Idempotent Webhook Processing

The same webhook may be delivered more than once.

The system must:

- Store provider event IDs.
- Enforce event deduplication.
- Prevent duplicate financial operations.
- Allow safe webhook retries.
- Handle events arriving out of order.
- Record processing failures.
- Support safe recovery.

A duplicate webhook must never cause another charge, capture, or refund.

## 13.4 Webhook Event Storage

Suggested conceptual model:

### PaymentWebhookEvent

| Field | Description |
| --- | --- |
| id  | Internal event ID |
| provider | Payment provider |
| providerEventId | Provider event ID |
| paymentId | Internal Payment ID |
| eventType | Provider event type |
| sanitizedPayload | Sanitized event payload |
| signatureVerified | Verification result |
| processingStatus | Processing status |
| receivedAt | Received timestamp |
| processedAt | Processing timestamp |
| failureReason | Sanitized processing error |

A unique constraint should prevent duplicate provider event processing within the appropriate provider/account scope.

Raw sensitive card information must never be stored in webhook logs.

---

# 14\. Refund Management

Part 17 is responsible for executing and tracking gateway refund operations.

Refund eligibility, cancellation policy, and business approval rules must be defined by the appropriate business workflow.

Cancellation & Refund Management (Part 21) owns refund policy, eligibility and orchestration. Part 17 owns gateway execution and provider reconciliation (ADR-003).

## 14.1 Refund Scenarios

Possible scenarios include:

- Ride cancellation.
- Failed Ride.
- Customer complaint.
- Fare adjustment.
- Duplicate payment.
- Authorized Customer support resolution.
- Payment dispute resolution.

The business workflow must determine whether a refund is permitted.

## 14.2 Refund Workflow

1. Receive an authorized refund instruction.
2. Validate the original payment.
3. Validate the payment status.
4. Validate the refundable amount.
5. Check previous refunds.
6. Validate authorization and approval.
7. Create an internal refund record.
8. Initiate the provider refund operation.
9. Process the provider response.
10. Update refund status.
11. Record payment history.
12. Publish the refund event.
13. Notify the Customer where appropriate.

## 14.3 Refund Statuses

| Status | Description |
| --- | --- |
| PENDING | Refund request created |
| PROCESSING | Gateway is processing refund |
| SUCCEEDED | Refund completed |
| FAILED | Refund failed |
| CANCELLED | Refund cancelled where supported |

Refund status must be maintained separately from the original payment status where appropriate.

**ADR-003 status mapping.** Part 21 `Refund` is the customer-facing refund record. Part 17 `PaymentRefund` is the gateway execution record and covers gateway refunds only. Wallet refunds are executed by Part 18.

| Part 21 `Refund` | Part 17 `PaymentRefund` | Rule |
| --- | --- | --- |
| `PENDING` | no record yet | Eligible, awaiting approval or execution |
| `PROCESSING` | `PENDING` or `PROCESSING` | Part 17 accepted the instruction |
| `SUCCEEDED` | `SUCCEEDED` | Set only after the provider confirmation reaches Part 17 |
| `FAILED` | `FAILED` | Set only after confirmed failure |
| `CANCELLED` | `CANCELLED` | Authorized cancellation before success |
| `REQUIRES_REVIEW` | `PROCESSING` | Part 17 reports an uncertain or unreconciled provider result. No new refund request until it is resolved |

Part 17 has no `REQUIRES_REVIEW` status. It keeps the `PaymentRefund` in `PROCESSING` and reports the uncertainty to Part 21.

## 14.4 Refund Rules

- Refund amount must not exceed the remaining refundable balance.
- Multiple refunds must be supported only within the remaining refundable amount.
- Refund requests must be idempotent.
- Original payment history must remain preserved.
- Refund history must be retained.
- Refund status must be reconciled with the gateway.
- Concurrent refund requests must be handled safely.
- A timeout must not automatically trigger another refund request.

## 14.5 Refund Ownership Boundary

Part 17:

- Validates the payment-side constraints.
- Executes supported provider refund operations.
- Tracks refund processing.
- Reconciles refund status.
- Publishes refund events.

Cancellation & Refund Management:

- Determines cancellation-related refund eligibility.
- Applies approved business refund policies.
- Coordinates the broader cancellation/refund workflow.

Part 17 must not independently invent cancellation penalties or refund percentages.

An instruction from Part 21 carries `refundId` (`Refund.id`) and an idempotency key. Part 17 stores `refundId` on the `PaymentRefund`, and Part 21 stores the `PaymentRefund` reference as `gatewayRefundReference` (ADR-003).

---

# 15\. Payment Retry Management

Payment failures may be temporary or permanent.

## 15.1 Retryable Failures

Possible retryable scenarios:

- Temporary gateway unavailability.
- Network timeout.
- Temporary processing error.
- Gateway rate limiting.
- Temporary provider service interruption.

## 15.2 Non-Retryable Failures

Possible non-retryable scenarios:

- Invalid payment method.
- Card declined.
- Expired payment method.
- Authentication failure.
- Invalid transaction.
- Unsupported payment operation.

The provider's official error classification must be used where available.

## 15.3 Retry Strategy

The system should:

- Classify provider errors.
- Retry only eligible operations.
- Use bounded retries.
- Apply exponential backoff where appropriate.
- Avoid duplicate charges.
- Use the same idempotency key for retries of the same logical operation.
- Require a new payment attempt only when the previous operation is conclusively unsuccessful and business policy permits it.
- Record every attempt.

## 15.4 Ambiguous Payment Results

A network timeout must not automatically be treated as a failed charge.

When a gateway request times out:

1. Mark the operation as having an uncertain result or equivalent internal state.
2. Preserve the provider request reference and idempotency key.
3. Retrieve the provider transaction status.
4. Reconcile the result.
5. Retry only when it is safe to do so.

The backend must never create a second charge simply because the first gateway response was delayed.

---

# 16\. Payment Data Model

The final schema must be designed after auditing the existing Prisma schema and payment-related models.

Do not create duplicate models where an existing model already serves the required purpose.

## 16.1 Payment

Represents the logical payment obligation.

Suggested conceptual fields:

| Field | Description |
| --- | --- |
| id  | Internal Payment ID |
| paymentReference | Unique payment reference |
| customerId | Customer ID. This is `Customer.id`, not `User.id` (ADR-001) |
| rideId | Associated Ride ID |
| fareReference | Part 16 final fare reference |
| provider | Gateway provider |
| amount | Payment amount |
| currency | Payment currency |
| status | Current payment status |
| paymentType | Immediate, authorization, or capture flow |
| paidAt | Successful payment timestamp |
| createdAt | Creation timestamp |
| updatedAt | Last update timestamp |

The exact fields and relationships must be reconciled with CheckoutSummary and existing payment models.

## 16.2 PaymentAttempt

Represents an individual attempt to collect payment.

Suggested fields:

- id
- paymentId
- attemptNumber
- provider
- providerTransactionId
- providerSessionId
- paymentMethodId
- operationType
- amount
- currency
- status
- idempotencyKey
- failureCode
- failureMessage
- initiatedAt
- completedAt
- createdAt
- updatedAt

## 16.3 PaymentTransaction

Stores individual gateway operations.

Suggested fields:

- id
- paymentId
- paymentAttemptId
- operationType
- providerReference
- amount
- currency
- status
- requestReference
- responseReference
- idempotencyKey
- failureCode
- createdAt
- completedAt

Do not store unrestricted raw provider request/response data.

Store sanitized metadata and references required for investigation.

## 16.4 PaymentMethod

Stores tokenized Customer payment method references.

## 16.5 PaymentRefund

Stores refund requests and results.

Suggested fields:

- id
- paymentId
- providerRefundId
- refundId (Part 21 `Refund.id`. Present when the instruction came from Part 21, ADR-003)
- amount
- currency
- status
- reasonCode
- initiatedBy
- idempotencyKey
- createdAt
- completedAt

## 16.6 PaymentWebhookEvent

Stores provider webhook events and processing information.

## 16.7 PaymentStatusHistory

Stores all payment status transitions.

Suggested fields:

- id
- paymentId
- previousStatus
- newStatus
- operationType
- actorId
- providerReference
- amount
- currency
- reasonCode
- metadata
- createdAt

## 16.8 PaymentReconciliationRecord

Stores reconciliation results.

Suggested fields:

- id
- paymentId
- provider
- providerReference
- internalStatus
- providerStatus
- internalAmount
- providerAmount
- currency
- discrepancyType
- reconciliationStatus
- resolutionNote
- resolvedBy
- createdAt
- resolvedAt

## 16.9 Data Integrity Rules

The implementation should enforce:

- Unique payment references.
- Unique provider transaction references within the appropriate provider/account scope.
- Unique provider webhook event references within the appropriate provider/account scope.
- Unique idempotency keys within the correct operation scope.
- Valid Customer and Ride relationships.
- Valid payment amount and currency.
- Refund amount not exceeding the remaining refundable balance.
- Atomic payment state transitions.
- Immutable financial operation history.

The final database design must follow existing Prisma naming and relation conventions.

---

# 17\. Suggested API Endpoints

The following endpoints are proposals only.

They must follow the existing Express routing, controller, validation, response, and authorization conventions.

Do not introduce duplicate endpoints if equivalent functionality already exists.

## 17.1 Customer APIs

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | /payments | Create or initiate a payment |
| GET | /payments | Get Customer payment history |
| GET | /payments/:paymentId | Get payment details |
| POST | /payments/:paymentId/confirm | Confirm or resume payment where supported |
| POST | /payments/:paymentId/retry | Retry an eligible failed payment |
| GET | /payments/:paymentId/status | Get payment status |
| GET | /payment-methods | List saved payment methods |
| POST | /payment-methods | Register a tokenized payment method |
| DELETE | /payment-methods/:methodId | Remove a saved payment method |

## 17.2 Gateway Webhook APIs

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | /webhooks/payments/:provider | Receive payment gateway webhooks |

Webhook routes must use provider-specific verification and processing rules.

## 17.3 Admin APIs

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | /admin/payments | Search platform payments |
| GET | /admin/payments/:paymentId | View payment details |
| GET | /admin/payments/:paymentId/history | View payment history |
| POST | /admin/payments/:paymentId/refund | Initiate an authorized refund |
| GET | /admin/payments/reconciliation | View reconciliation results |
| GET | /admin/payments/discrepancies | View unresolved discrepancies |

Admin operations must enforce explicit permissions.

## 17.4 Internal Service Operations

Suggested internal operations:

- createPayment
- initiatePayment
- authorizePayment
- capturePayment
- retrievePaymentStatus
- cancelPayment
- refundPayment
- verifyWebhook
- processWebhookEvent
- retryPayment
- reconcilePayment
- publishPaymentEvents

Internal operations must not be exposed publicly without authentication and authorization.

---

# 18\. Payment Status History & Audit

Every important payment action must be traceable.

The system should record:

- Payment ID.
- Payment attempt ID, where applicable.
- Previous status.
- New status.
- Operation type.
- Actor ID, where applicable.
- Gateway reference.
- Amount.
- Currency.
- Timestamp.
- Reason or failure code.
- Correlation ID.
- Relevant sanitized metadata.

Examples:

- Payment initiated.
- Payment session created.
- Authentication required.
- Payment authorized.
- Payment captured.
- Payment succeeded.
- Payment failed.
- Payment retry initiated.
- Refund requested.
- Refund completed.
- Payment reconciliation performed.
- Admin action performed.

Sensitive card credentials, gateway secrets, and reusable tokens must not be included in audit logs.

Financial history must not be silently overwritten or deleted.

---

# 19\. Payment Reconciliation

Payment reconciliation ensures that internal payment records match gateway transaction records.

It is particularly important when webhooks are delayed, missing, or fail to process.

## 19.1 Reconciliation Objectives

- Detect missing webhook events.
- Detect payment status mismatches.
- Identify duplicate charges.
- Identify payments processed by the gateway but not updated internally.
- Identify failed or incomplete refunds.
- Identify transactions stuck in processing.
- Recover ambiguous gateway responses.
- Detect amount or currency discrepancies.

## 19.2 Reconciliation Process

1. Retrieve eligible internal payment records.
2. Identify the corresponding provider transaction.
3. Retrieve provider transaction information.
4. Compare amount and currency.
5. Compare provider references.
6. Compare payment statuses.
7. Identify mismatches.
8. Generate reconciliation records.
9. Synchronize status only when the result is trusted and the transition is valid.
10. Escalate unresolved discrepancies.

## 19.3 Reconciliation Rules

- Internal and provider records must be compared using reliable references.
- Reconciliation must not blindly overwrite payment states.
- Financial discrepancies must be preserved.
- Manual correction must be authorized and audited.
- Reconciliation must be repeatable and idempotent.
- A provider-reported success must be verified against the correct transaction and amount.
- Unknown transactions must be investigated instead of automatically creating another payment.

## 19.4 Existing Reconciliation Reuse

The existing RedUniq reconciliation implementation must be inspected before adding new jobs.

Determine:

- Which payment statuses are currently checked.
- How pending payments are selected.
- How provider references are matched.
- How timeouts are handled.
- Whether multiple workers can process the same payment.
- Whether reconciliation can safely run more than once.
- Whether successful provider payments can be recovered after missed webhooks.

Improve the existing implementation rather than creating a parallel reconciliation system.

---

# 20\. Integration With Other Modules

| Module | Integration |
| --- | --- |
| Part 13 – Ride Management | Ride lifecycle events and completion triggers |
| Part 14 – Ride Matching & Dispatch | No direct ownership; only indirect operational dependencies |
| Part 15 – Real-Time Location Tracking | No direct payment responsibility |
| Part 16 – Fare Calculation & Pricing | Authoritative final payable amount and fare reference |
| Part 18 – Wallet & Transaction Management | Approved wallet payment integration |
| Cancellation & Refund Management | Refund eligibility and orchestration |
| Driver Earnings & Payout | Payment-related financial events |
| Operator Revenue & Settlement | Payment-related financial events |
| Part 28 (Notification Management) | Payment status notifications |
| Part 24 (Admin Management) | Payment investigation and authorized operations |
| External Payment Gateway | Actual payment processing |

## 20.1 Part 16 Integration

Part 17 must consume:

- Final fare reference.
- Final payable amount.
- Currency.
- Relevant pricing snapshot reference.

Rules:

- Part 17 must not recalculate the fare.
- Part 17 must not modify the final fare.
- Payment amount must match the authoritative Part 16 result.
- Any amount discrepancy must be rejected or escalated.
- A fare adjustment must be processed through the authorized Part 16 workflow before a new payment operation is initiated.

## 20.2 Part 13 Integration

Part 13 owns Ride lifecycle and completion.

Part 17 must:

- React to the authorized Ride completion flow.
- Process the appropriate payment operation.
- Publish payment results.
- Avoid direct Ride status mutation.
- Handle repeated completion events idempotently.

A failed payment must not silently reverse or rewrite the Ride lifecycle.

The business team must define the operational handling of completed Rides with unpaid balances.

## 20.3 Part 18 Integration

When wallet payments are approved (Part 18 is P0 and Release 1, ADR-007):

- Part 17 may coordinate payment using the wallet.
- Part 18 must perform wallet balance validation and ledger operations.
- Part 17 must not directly change wallet balances.
- Wallet transactions must be idempotent.
- Mixed payment methods require an explicitly approved business flow.

## 20.4 Financial Event Integration

Part 17 publishes reliable events through the outbox. The names follow the Platform Event Catalogue (ADR-004):

- payment.initiated
- payment.authorized
- payment.captured
- payment.succeeded
- payment.failed
- payment.cancelled
- payment.refund.requested
- payment.refund.succeeded
- payment.refund.failed
- payment.disputed

The `UPPER_SNAKE` names used in earlier drafts are replaced. Part 21 consumes `payment.refund.succeeded` and `payment.refund.failed` and publishes `refund.*`.

Driver Earnings and Operator Revenue modules must consume their relevant financial events and maintain their own records.

Payment Management must not directly calculate Driver earnings or Operator revenue.

---

# 21\. Security & Compliance

The system must implement:

- Secure API authentication.
- Resource-level payment authorization.
- Gateway credential protection.
- Secure webhook verification.
- Idempotency for financial operations.
- Encryption in transit.
- Sensitive data minimization.
- PCI DSS-aware integration design.
- Audit logging.
- Secure payment method token handling.
- Rate limiting for payment operations.
- Protection against replay attacks.
- Protection against unauthorized refunds.
- Protection against cross-Customer payment access.

## 21.1 Customer Access

Customers can access only their own:

- Payments.
- Payment attempts.
- Payment history.
- Payment methods.
- Refund information.

## 21.2 Driver Access

Drivers must not access:

- Customer payment credentials.
- Saved-card tokens.
- Gateway secrets.
- Unauthorized payment operations.

## 21.3 Operator & Fleet Manager Access

Financial information must be limited to the relevant Operator and granted permissions.

Cross-Operator access must be prevented.

## 21.4 Admin Access

Refund and payment adjustment permissions must be explicit.

Sensitive operations may require additional approval according to business policy.

## 21.5 Logging

Never log:

- Full card numbers.
- CVV/CVC.
- Gateway API secrets.
- Webhook secrets.
- Raw reusable payment tokens.
- Authentication credentials.

Error messages returned to Customers must be sanitized.

---

# 22\. Reliability, Concurrency & Idempotency

Payment processing is financially sensitive and must be concurrency-safe.

The system must handle:

- Duplicate payment creation.
- Duplicate payment confirmation.
- Duplicate webhook delivery.
- Webhook events arriving out of order.
- Gateway timeout.
- Customer retry during processing.
- Concurrent refund requests.
- Duplicate capture requests.
- Worker crashes.
- Payment reconciliation.
- Late gateway responses.
- Payment success after frontend timeout.
- Multiple workers processing the same payment.

## 22.1 Idempotency

Every financial operation must have a stable idempotency strategy.

Examples:

- Payment creation.
- Payment initialization.
- Authorization.
- Capture.
- Cancellation.
- Refund.
- Webhook processing.

Idempotency keys must be scoped by the logical operation and relevant payment identity.

The same logical operation must not create a new gateway operation simply because the original HTTP request was repeated.

## 22.2 Atomic State Transitions

Payment state transitions must:

- Validate the current state.
- Validate the requested transition.
- Prevent concurrent invalid updates.
- Preserve status history.
- Avoid duplicate financial operations.

## 22.3 Transactional Outbox

Payment events must use the existing transactional outbox architecture where available.

The implementation must ensure:

- Payment state and corresponding outbox event are committed atomically.
- Events are not marked as published before actual successful delivery.
- Failed events can be retried.
- Retry exhaustion does not silently lose financial events.
- Recovery is possible after worker crashes.
- Duplicate delivery is safe for consumers.

Reuse the existing outbox implementation and its reliability improvements.

Do not introduce another independent event publishing mechanism.

## 22.4 Provider Timeout Handling

When the provider result is unknown:

- Preserve the operation reference.
- Keep the payment in an appropriate pending or uncertain state.
- Retrieve provider status.
- Reconcile before retrying.
- Do not create another charge automatically.

---

# 23\. Background Jobs

Suggested background jobs:

## 23.1 Payment Status Recovery

- Find payments stuck in INITIATED or PROCESSING.
- Retrieve provider status.
- Update internal records safely.
- Trigger appropriate events.
- Escalate unresolved transactions.

## 23.2 Payment Retry

- Retry eligible temporary failures.
- Respect retry limits.
- Use idempotency protection.
- Avoid retrying ambiguous operations before reconciliation.

## 23.3 Refund Recovery

- Retrieve pending refund status.
- Synchronize provider responses.
- Escalate unresolved refund failures.

## 23.4 Webhook Recovery

- Retry failed webhook processing.
- Reprocess safely after correcting temporary issues.
- Prevent duplicate financial operations.

## 23.5 Payment Reconciliation

- Compare internal and provider transactions.
- Detect discrepancies.
- Generate reconciliation records.
- Recover missing status updates.

## 23.6 Payment Session Expiration

- Identify expired sessions.
- Retrieve provider status before marking the payment expired.
- Avoid treating an expired frontend session as proof that payment failed.
- Preserve historical session information.

All jobs must be idempotent and safe for multiple worker instances.

Job scheduling and execution must follow the existing backend job infrastructure.

---

# 24\. Monitoring & Analytics

The platform should monitor:

- Total payment attempts.
- Successful payment rate.
- Failed payment rate.
- Authorization success rate.
- Capture success rate.
- Refund success rate.
- Average payment processing time.
- Gateway response time.
- Webhook processing delay.
- Payments stuck in processing.
- Duplicate operation prevention.
- Reconciliation discrepancies.
- Payment retry count.
- Gateway availability.
- Failed webhook processing.
- Unresolved payment operations.
- Unresolved refund operations.

Operational dashboards should allow investigation by:

- Payment reference.
- Ride reference.
- Customer reference.
- Provider transaction reference.
- Refund reference.
- Correlation ID.

Monitoring must not expose sensitive payment credentials.

---

# 25\. Testing Requirements

All payment tests must use mocked gateway responses.

No real RedUniq credentials or real payment transactions should be required.

## 25.1 Payment Creation

- Successful payment creation.
- Invalid Customer.
- Invalid Ride.
- Incorrect payment amount.
- Invalid payment method.
- Payment method belonging to another Customer.
- Duplicate request.
- Existing pending payment session.
- Repeated payment initialization.

## 25.2 Payment Gateway

- Successful payment.
- Failed payment.
- Gateway timeout.
- Authentication required.
- Hosted payment session.
- Saved payment method.
- Unsupported gateway operation.
- Invalid provider response.
- Provider unavailable.

## 25.3 Authorization & Capture

- Successful authorization.
- Failed authorization.
- Authorization expiration.
- Successful capture.
- Capture failure.
- Duplicate capture.
- Final fare exceeding authorized amount.
- Capture against expired authorization.
- Repeated Ride completion event.

## 25.4 Webhooks

- Valid webhook.
- Invalid signature.
- Duplicate webhook.
- Out-of-order events.
- Unknown payment reference.
- Amount mismatch.
- Currency mismatch.
- Gateway event processing failure.
- Delayed webhook.
- Webhook replay.
- Concurrent duplicate webhook processing.

## 25.5 Refunds

- Full refund.
- Partial refund.
- Refund exceeding refundable balance.
- Duplicate refund request.
- Concurrent refund requests.
- Failed refund.
- Pending refund reconciliation.
- Refund timeout with unknown provider result.

## 25.6 Reliability

- Gateway timeout with unknown transaction result.
- Customer retry during processing.
- Worker failure.
- Reconciliation mismatch.
- Duplicate financial event.
- Concurrent payment operations.
- Payment success after frontend timeout.
- Late provider response.
- Outbox delivery failure.
- Recovery after retry exhaustion.

## 25.7 Security

- Customer accessing another Customer's payment.
- Unauthorized payment method access.
- Unauthorized refund.
- Webhook replay.
- Sensitive credential exposure.
- Operator cross-access.
- Fleet Manager permission enforcement.
- Unauthorized Admin operation.
- Manipulated payment amount.
- Unauthorized payment confirmation.

## 25.8 Test Environment Rules

All tests must use:

- Local throwaway PostgreSQL database.
- Local Redis where required.
- Mocked RedUniq client.
- Mocked external gateway responses.
- Isolated test data.

Never use:

- Hosted Supabase database.
- Production database.
- Real RedUniq credentials.
- Real payment transactions.
- Production customer payment methods.

Tests must not read or print `.env` secrets.

---

# 26\. Existing Codebase Audit Requirements

Before implementation, perform a focused audit of the existing payment architecture.

The audit must be read-only.

No code changes should be made during the audit.

## 26.1 Required Areas to Inspect

### Existing Checkout Flow

- Checkout creation.
- CheckoutSummary model.
- Checkout status transitions.
- Payment initialization.
- Checkout completion behavior.
- Relationship between CheckoutSummary and Ride.

### Existing RedUniq Integration

- Provider client.
- Payment initialization.
- Hosted payment URL handling.
- Provider transaction references.
- Response mapping.
- Error handling.
- Webhook handling, if implemented.
- Reconciliation behavior.

### Saved Card Flow

- `savedCardToken` creation.
- Token storage.
- Token usage.
- Customer ownership validation.
- Token exposure.
- Token deletion or revocation behavior.

### Existing Payment Data

- Payment-related Prisma models.
- Payment status enums.
- Checkout/payment relationships.
- Transaction records.
- Refund records.
- Payment history.
- Unique constraints and indexes.

### Existing Background Processing

- Reconciliation jobs.
- Payment retry jobs.
- Webhook processing.
- Outbox integration.
- Worker recovery behavior.

### Existing Tests

- Payment unit tests.
- Checkout tests.
- RedUniq adapter tests.
- Reconciliation tests.
- Webhook tests.
- Idempotency tests.
- Refund tests, if any.

## 26.2 Audit Output

The audit report must classify each requirement as:

- PASS
- PARTIAL
- FAIL
- NOT IMPLEMENTED
- BLOCKED
- NOT APPLICABLE

For each finding, include:

- Requirement.
- Existing implementation.
- Relevant file paths.
- Evidence.
- Gap.
- Risk.
- Recommended action.
- Priority.

The audit must identify what can be reused and what genuinely needs implementation.

## 26.3 Audit Restrictions

- Do not modify source files.
- Do not modify Prisma schema.
- Do not create migrations.
- Do not stage or commit Git changes.
- Do not change branches.
- Do not read or print `.env` values.
- Do not access hosted or production databases.
- Do not call real payment providers.

---

# 27\. Pending Business & Technical Decisions

The following decisions must be confirmed before final implementation.

## 27.1 Payment Provider

1. Is RedUniq the only production payment gateway?
2. Will additional providers be supported?
3. Which provider capabilities are confirmed by official documentation?
4. Which currencies and payment methods are enabled?

## 27.2 Payment Collection Flow

5. Will payment be collected before the Ride or after completion?
6. Will estimated fare be authorized before the Ride?
7. Does the selected provider support separate authorization and capture?
8. What happens when the final fare exceeds the authorized amount?
9. What happens when the final fare is lower than the authorized amount?
10. How long should payment sessions remain valid?

## 27.3 Saved Payment Methods

11. Will saved cards be supported in the initial release?
12. Are saved-card tokens reusable for future payments?
13. Is additional Customer authentication required?
14. What is the token expiration and revocation policy?

## 27.4 Payment Failure Handling

15. What is the payment retry policy?
16. Which gateway failures are retryable?
17. What happens when payment remains pending?
18. What happens when the gateway reports success but the webhook is delayed?
19. What happens when payment succeeds but the Customer closes the application?
20. How should unresolved gateway transactions be escalated?

## 27.5 Refunds

21. What are the refund approval rules?
22. Will partial refunds be supported?
23. Which roles can initiate refunds?
24. Which roles can approve refunds?
25. Will refunds be handled by a separate Cancellation & Refund Management module?
26. What happens when a refund request times out?

## 27.6 Financial & Compliance

27. Which currency and settlement configuration will be used?
28. What are the gateway transaction fees?
29. How will payment-related fees be represented in financial reporting?
30. What payment and financial records must be retained?
31. What PCI DSS scope applies to the selected integration?
32. Which payment information should be visible to Drivers and Operators?

These decisions must be confirmed with the business team, payment provider, and relevant financial/compliance stakeholders.

Do not assume VAT treatment, revenue recognition, Driver earnings, or Operator settlement rules in this module.

---

# 28\. Implementation Phases

Implementation must begin only after the existing codebase audit and architecture decisions.

## Phase 0 — Existing Payment Architecture Audit

- Inspect existing checkout flow.
- Inspect CheckoutSummary.
- Inspect RedUniq integration.
- Inspect saved-card flow.
- Inspect reconciliation.
- Inspect payment models and enums.
- Inspect webhook and outbox infrastructure.
- Identify reusable services.
- Produce audit report.
- Identify blockers and decisions.

No source code changes during this phase.

## Phase 1 — Payment Architecture Foundation

- Finalize Payment aggregate design.
- Finalize PaymentAttempt design where required.
- Finalize payment status model.
- Define provider adapter contract.
- Define idempotency strategy.
- Define payment event contracts.
- Reconcile schema with existing models.
- Add required validation and authorization rules.

## Phase 2 — Gateway Integration

- Reuse or improve RedUniq adapter.
- Implement payment initialization.
- Implement hosted session handling.
- Implement provider status retrieval.
- Implement payment response mapping.
- Implement timeout handling.
- Implement saved-card integration only if approved and supported.

## Phase 3 — Webhook & Payment Lifecycle

- Implement provider webhook verification.
- Implement webhook deduplication.
- Implement safe payment transitions.
- Implement payment status history.
- Implement event publishing.
- Implement webhook recovery.

## Phase 4 — Authorization & Capture

Only implement operations supported by the selected provider.

- Implement authorization where supported.
- Implement capture where supported.
- Implement immediate payment flow where required.
- Integrate with Part 16 final fare.
- Handle authorization expiration.
- Handle final fare differences.

## Phase 5 — Refund Management

- Implement refund records.
- Implement provider refund operations.
- Implement partial refund support if approved.
- Implement refund idempotency.
- Integrate with authorized refund workflows.
- Implement refund reconciliation.

## Phase 6 — Reconciliation & Recovery

- Improve existing RedUniq reconciliation.
- Implement stuck-payment recovery.
- Implement uncertain-operation recovery.
- Implement refund recovery.
- Implement discrepancy tracking.
- Implement safe retry handling.

## Phase 7 — Admin, Reporting & Operational Readiness

- Implement payment investigation APIs.
- Implement refund authorization controls.
- Implement reconciliation reporting.
- Implement payment monitoring.
- Implement audit reporting.
- Complete security tests.
- Complete integration tests.
- Verify recovery scenarios.

---

# 29\. Definition of Done

Part 17 can be considered complete only when:

- Existing payment infrastructure has been audited.
- Existing working RedUniq functionality has been reused or its replacement justified.
- Payment lifecycle is separate from Ride lifecycle.
- Part 16 remains the authoritative source of final fare.
- Payment amount and currency are validated.
- Duplicate payment operations are prevented.
- Provider operations use stable idempotency.
- Webhook authenticity is verified.
- Duplicate webhook processing is prevented.
- Out-of-order webhook events are handled safely.
- Ambiguous gateway results can be reconciled.
- Payment status history is preserved.
- Refund operations are safe and auditable.
- Payment reconciliation is operational.
- Payment events are reliably published.
- Customer and Operator authorization boundaries are enforced.
- Sensitive payment information is protected.
- Automated tests use isolated local infrastructure and mocked providers.
- No production payment operation is required for testing.
- All critical business decisions are documented.
- No duplicate wallet, fare, Driver earnings, or Operator settlement logic has been introduced.

---

# 30\. Final Architecture Principles

The Payment Management module must follow these principles:

1. Payment lifecycle must remain separate from Ride lifecycle.
2. Part 16 remains the authoritative source of fare calculation.
3. Payment amount must be based on the authoritative fare result.
4. Existing payment infrastructure must be audited before implementation.
5. Existing RedUniq integration must be reused where appropriate.
6. Payment gateway operations must use a provider adapter.
7. Only verified provider capabilities may be implemented.
8. Payment status must be based on trusted gateway information.
9. Frontend redirect success must never be treated as proof of payment.
10. Webhooks must be authenticated and idempotent.
11. Payment operations must use idempotency protection.
12. Authorization and capture must remain distinct where supported.
13. Refunds must preserve original payment history.
14. Payment retries must not cause duplicate charges.
15. Gateway timeouts must be reconciled before another charge is created.
16. Financial records must be traceable and auditable.
17. Payment reconciliation must be implemented.
18. Wallet and payout operations must remain separate modules.
19. Sensitive payment credentials must never be stored directly.
20. All financial events must be published reliably.
21. Payment Management must not directly modify Ride, Wallet, Driver Earnings, or Operator Settlement records.
22. All automated tests must use mocked payment providers.

---

# 31\. Related Implementation Documents

This module depends on:

1. Basic Backend Setup
2. Part 26 (Customer Management)
3. Part 13 – Ride Management
4. Part 14 – Ride Matching & Dispatch
5. Part 15 – Real-Time Location Tracking
6. Part 16 – Fare Calculation & Pricing
7. Part 18 – Wallet & Transaction Management
8. Cancellation & Refund Management
9. Driver Earnings & Payout
10. Operator Revenue & Settlement
11. Part 28 (Notification Management)
12. Part 24 (Admin Management)

## Next Recommended Specifications

1. Part 18 – Wallet & Transaction Management
2. Driver Earnings & Payout
3. Operator Revenue & Settlement
4. Cancellation & Refund Management

The exact numbering and dependency sequence of the remaining financial modules should be finalized before implementation.

---

# 32\. ADR Alignment (Phase 4)

| Decision | Change in this document |
| --- | --- |
| ADR-001 | `customerId` is `Customer.id` (§5.2 and §16.1). Saved payment methods belong to a `Customer.id` |
| ADR-003 | Refund split and status mapping (§6.1 rules, §14.3, §14.5, §16.5) |
| ADR-004 | Event names (§20.4) |
| ADR-007 | Wallet payment depends on Part 18, which is P0 and Release 1 (§20.3) |
