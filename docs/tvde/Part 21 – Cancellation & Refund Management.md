# Part 21 – Cancellation & Refund Management

# Part 21 – Cancellation & Refund Management

**Priority:** P0 — Core Ride Lifecycle and Financial Reliability

**Module:** Cancellation & Refund Management

**Architecture Status:** Aligned with Parts 13–20

> **Implementation note (2026-12-23).** Part 21 is not built. The ride module already refunds paid rides
> that end without a trip (full refund, no cancellation fee, no maker-checker), and Part 17 publishes
> `payment.refund.succeeded`. The `refund.*` events below have no publisher yet; Part 21 must take over
> or reuse the existing refund so that no ride is refunded twice.

---

# 1\. Introduction

The Cancellation & Refund Management module handles:

- Ride cancellation policies.
- Customer-initiated cancellations.
- Driver-initiated cancellation requests.
- Admin-initiated cancellations.
- System-initiated cancellations.
- Cancellation fee calculation.
- Customer and Driver no-show cases.
- Refund eligibility.
- Refund approval and orchestration.
- Full and partial refunds.
- Cancellation-related financial adjustments.
- Cancellation and refund disputes.

The module must maintain a clear distinction between:

- Ride cancellation.
- Ride termination.
- Payment authorization release.
- Payment reversal.
- Payment refund.
- Wallet refund.
- Driver earning adjustment.
- Operator revenue adjustment.
- Financial settlement.

A Ride cancellation does not automatically mean that a payment must be refunded.

Similarly, a refund does not mean that the Ride lifecycle should be changed or that an existing financial settlement should be silently modified.

## 1.1 Module Objectives

The module must:

- Provide configurable cancellation policies.
- Validate cancellation eligibility.
- Coordinate cancellation with Ride Management.
- Coordinate dispatch cleanup.
- Support customer and Driver no-show workflows.
- Calculate applicable cancellation fees.
- Determine refund eligibility.
- Support full and partial refunds.
- Orchestrate gateway and wallet refunds.
- Integrate with Driver Earnings and Operator Revenue.
- Maintain immutable cancellation and refund records.
- Prevent duplicate financial operations.
- Support Admin review and dispute handling.
- Provide reliable refund reconciliation.
- Maintain complete audit history.

## 1.2 Related Modules

This module integrates with:

- Part 1: Backend Foundation
- Part 13: Ride Management
- Part 14: Ride Matching & Dispatch
- Part 15: Real-Time Location Tracking
- Part 16: Fare Calculation & Pricing
- Part 17: Payment Management
- Part 18: Wallet & Transaction Management
- Part 19: Driver Earnings & Payout
- Part 20: Operator Revenue & Settlement
- Driver Management
- Part 26 (Customer Management)
- TVDE Operator Management
- Part 28 (Notification Management)
- Part 24 (Admin Management)

---

# 2\. Module Ownership and Architecture Boundaries

Cancellation and refund processing crosses multiple modules. Each module must retain its own authoritative responsibilities.

## 2.1 Part 21 Owns

Part 21 is the authoritative owner of:

- Cancellation policy configuration.
- Cancellation eligibility evaluation.
- Cancellation request orchestration.
- Cancellation reason classification.
- Cancellation fee policy and calculation.
- No-show business rules.
- No-show review and dispute workflow.
- Refund eligibility evaluation.
- Refund request lifecycle.
- Refund approval workflow.
- Refund calculation and allocation instructions.
- Full and partial refund orchestration.
- Cancellation and refund history.
- Cancellation-related business audit records.
- Coordination of financial impacts across related modules.

Part 21 determines what cancellation or refund action is permitted under the approved business policy.

It does not independently modify another module's authoritative records.

## 2.2 Part 13 – Ride Management

Part 13 is the authoritative owner of:

- Ride lifecycle.
- Ride status.
- Ride status transitions.
- Ride cancellation state within the Ride lifecycle.
- Ride completion.
- Ride assignment records.
- Ride cancellation authorization at the lifecycle level.
- Ride status history.
- Final authorization of Ride state changes.

Part 21 must request cancellation through the approved Part 13 service or command interface.

Part 21 must not:

- Directly update Ride status in the database.
- Implement a separate Ride lifecycle.
- Create duplicate Ride status history.
- Mark a Ride as cancelled without Part 13 authorization.
- Bypass the central Ride transition service.
- Modify Ride assignments directly.

The final Ride status transition must be validated and executed by Part 13.

### Existing Part 13 Audit Considerations

The Part 13 audit identified several cancellation-related issues that must be considered during implementation:

- Customer in-progress cancellation configuration exists, but the corresponding transition is not supported consistently.
- Cancellation does not fully withdraw pending RideOffer records.
- Offered Drivers may not receive appropriate cancellation notifications.
- Cancellation and dispatch cleanup need reliable coordination.
- Cancellation-related internal information may be exposed through inappropriate response fields.
- Admin cancellation audit operations require stronger transactional consistency.

Part 21 implementation must not assume these issues are already resolved.

They must be addressed through coordinated changes to the owning modules.

## 2.3 Part 14 – Ride Matching & Dispatch

Part 14 owns:

- Driver availability.
- Candidate discovery.
- Ride offers.
- Driver reservations.
- Dispatch attempts.
- Matching and ranking.
- Authorized reassignment.
- Dispatch cleanup.

When a Ride is cancelled, Part 21 must request the appropriate dispatch cancellation or cleanup operation from Part 14.

Part 14 must:

- Withdraw active RideOffer records.
- Prevent further acceptance of the cancelled Ride.
- Release applicable Driver reservations.
- Remove the Ride from active dispatch processing.
- Update relevant Redis GEO or dispatch state where applicable.
- Preserve dispatch history.
- Notify affected Drivers through the appropriate notification mechanism.

Part 21 must not implement a second dispatch cleanup system.

The database and dispatch state must remain consistent under concurrent cancellation and Driver acceptance.

## 2.4 Part 15 – Real-Time Location Tracking

Part 15 owns:

- GPS ingestion and validation.
- Verified Driver location.
- Location freshness.
- Location history.
- Geofence verification.
- Arrival evidence.
- Real-time tracking.

Part 21 may consume verified location and geofence evidence for:

- Driver arrival validation.
- Customer no-show evaluation.
- Driver no-show investigation.
- Cancellation disputes.

Part 21 must not:

- Trust an unverified client coordinate as proof of arrival.
- Implement a second GPS ingestion system.
- Create a separate geofence engine.
- Independently determine Driver location validity.

Where arrival evidence is required, Part 13 must rely on the approved Part 15 verification interface.

## 2.5 Part 16 – Fare Calculation & Pricing

Part 16 owns:

- Pricing configuration.
- Fare calculation.
- Fare breakdown.
- Final fare.
- Pricing snapshots.
- Approved fare adjustments.

Part 21 may use Part 16 pricing information as an input to cancellation fee calculation.

Part 21 must not:

- Recalculate Ride fares.
- Implement another pricing engine.
- Modify finalized Ride fare.
- Calculate normal distance or time charges independently.
- Treat Driver-reported fare as authoritative.

Cancellation fees must follow a separate approved cancellation policy.

If a cancellation policy uses estimated fare or final fare as an input, Part 21 must consume the appropriate pricing snapshot from Part 16.

The cancellation fee calculation must preserve its own policy and calculation snapshot.

## 2.6 Part 17 – Payment Management

Part 17 owns:

- External payment gateway integration.
- Payment attempts.
- Payment authorization and capture where supported.
- Payment confirmation.
- Payment state reconciliation.
- External gateway refund execution.
- Authorization void or release where supported.
- Refund gateway webhooks.
- External refund reconciliation.

Part 21 owns refund eligibility and refund orchestration.

Part 21 must request the appropriate operation through Part 17.

Part 21 must not:

- Call payment gateway APIs directly.
- Implement another payment provider integration.
- Modify payment records directly.
- Treat a successful refund API request as proof that the customer received the money.
- Retry an uncertain refund without checking the gateway's actual state.

Part 17 must provide authoritative payment and refund status.

**ADR-003.** Part 21 `Refund` owns the decision and the customer-facing refund lifecycle. Part 17 `PaymentRefund` owns gateway execution and provider reconciliation, and covers gateway refunds only. Wallet refunds are executed by Part 18. The status mapping is in §11.4.

### Payment Action Distinction

The system must distinguish:

**Authorization Release / Void**

Used when a payment has been authorized but not captured, where the provider supports this operation.

**Payment Refund**

Used when an amount has already been captured.

**Payment Failure**

A failed or declined payment is not a refund.

The appropriate action must depend on the authoritative payment state and actual provider capabilities.

## 2.7 Part 18 – Wallet & Transaction Management

Part 18 owns:

- Wallet account lifecycle.
- Wallet balances.
- Wallet reservations and releases.
- Wallet transaction records.
- Wallet ledger postings.
- Wallet reconciliation.
- Wallet-specific adjustments.

Part 21 determines whether a wallet refund is permitted and creates an approved refund instruction.

Part 18 executes the actual wallet credit through its wallet and ledger infrastructure.

Part 21 must not:

- Directly modify wallet balances.
- Create wallet ledger entries independently.
- Implement a second wallet transaction system.
- Treat a database balance update as a completed refund.
- Create duplicate wallet credits.

Wallet refunds must use immutable ledger transactions and idempotency protection.

## 2.8 Part 19 – Driver Earnings & Payout

Part 19 is P1 and Release 2 (ADR-007). Part 21 reaches it only through catalogue events, so Part 21 works without Part 19 deployed.

Part 19 owns:

- Driver earning calculation.
- Driver earning records.
- Driver payable records.
- Driver earning lifecycle.
- Driver earning adjustments.
- Driver payout eligibility.
- Driver payout processing.

Part 21 determines whether a cancellation or refund creates a potential Driver earning impact.

It must send an authorized adjustment instruction to Part 19.

Part 19 validates and applies the Driver earning impact according to its own financial rules.

Part 21 must not:

- Calculate Driver earnings independently.
- Directly modify Driver earning records.
- Create duplicate Driver payable records.
- Process Driver payouts.
- Automatically deduct Driver earnings without an approved policy.

Examples of potential Driver earning impacts:

- Customer cancellation compensation.
- Customer no-show compensation.
- Driver cancellation.
- Ride termination.
- Refund after a completed Ride.

The actual earning treatment must follow the approved Driver earning policy.

## 2.9 Part 20 – Operator Revenue & Settlement

Part 20 is P1 and Release 2 (ADR-007). Part 21 reaches it only through catalogue events, so Part 21 works without Part 20 deployed.

Part 20 owns:

- Operator commercial agreements.
- Operator revenue.
- Operator payable.
- Operator revenue adjustments.
- Operator settlement.
- Operator settlement reconciliation.

Part 21 determines whether a cancellation or refund creates a potential Operator financial impact.

It must send an authorized adjustment instruction to Part 20.

Part 20 validates and applies the Operator financial impact under the applicable commercial agreement.

Part 21 must not:

- Recalculate Operator revenue.
- Directly modify Operator payable.
- Create duplicate Operator financial transactions.
- Reverse completed settlements independently.
- Assume every refund must be deducted from the Operator.

A refund must not automatically reduce Operator payable without an approved commercial and legal basis.

---

# 3\. User Roles and Permissions

The platform supports six user roles:

1. CUSTOMER
2. DRIVER
3. TVDE_OPERATOR
4. FLEET_MANAGER
5. ADMIN
6. SUPER_ADMIN

Cancellation and refund permissions must be enforced through:

- Authentication.
- Role-based access control.
- Resource ownership.
- Ride participation.
- Operator membership where applicable.
- Explicit financial permissions.
- Configured business rules.

## 3.1 CUSTOMER

A Customer may:

- Request cancellation of their own Ride.
- View their cancellation information.
- View applicable cancellation fees.
- View refund status.
- Submit a refund request where permitted.
- Raise a cancellation or refund dispute.

A Customer must not access another Customer's cancellation or refund records.

## 3.2 DRIVER

A Driver may:

- Request cancellation of an assigned Ride.
- Report a Customer no-show.
- Report operational problems.
- Submit relevant evidence.
- View their own cancellation history where permitted.
- View relevant cancellation-related earning information.

A Driver must not:

- Cancel another Driver's Ride.
- Directly apply cancellation fees.
- Directly issue refunds.
- Modify financial records.
- Submit an unauthorized cancellation for a Ride they do not own or are not assigned to.

## 3.3 TVDE_OPERATOR

An authorized Operator user may:

- View relevant Operator-level cancellation reports.
- View applicable financial adjustments.
- Review Driver cancellation summaries where authorized.
- View Operator financial impacts through Part 20.

Operator users must not independently issue customer refunds or modify platform cancellation policies unless explicitly authorized.

## 3.4 FLEET_MANAGER

A Fleet Manager may:

- View relevant cancellation reports within the assigned Operator.
- Review Driver-related incidents where authorized.
- View relevant financial adjustment summaries.
- Submit permitted operational information.

A Fleet Manager must not access another Operator's records or perform unauthorized financial operations.

## 3.5 ADMIN

Authorized Admin users may:

- Review cancellation requests.
- Perform permitted administrative cancellations.
- Review no-show reports.
- Review refund requests.
- Approve or reject refunds.
- Investigate disputes.
- Apply authorized cancellation or refund adjustments.
- Review cancellation and refund history.

## 3.6 SUPER_ADMIN

Authorized Super Admin users may:

- Manage platform-wide cancellation configuration.
- Manage exceptional refund permissions.
- Review high-value or exceptional refund cases.
- Approve exceptional financial operations where authorized.
- Review platform-wide cancellation and refund reports.

High-risk financial operations should support additional authorization.

---

# 4\. Ride Cancellation Management

Ride cancellation must be coordinated with Part 13.

The system must evaluate:

- Current Ride status.
- Requesting actor.
- Ride ownership.
- Current Driver assignment.
- Cancellation policy.
- Payment state where relevant.
- Applicable operational restrictions.
- Whether a cancellation request is already being processed.

## 4.1 Customer-Initiated Cancellation

Customers may request cancellation depending on the current Ride status and applicable policy.

Potential statuses include:

- REQUESTED
- SEARCHING
- DRIVER_ASSIGNED
- DRIVER_ARRIVING
- DRIVER_ARRIVED

The exact supported statuses must match the authoritative Part 13 Ride status enum and transition rules.

The system must not assume that every listed status is cancellable.

Cancellation eligibility must be evaluated by Part 21, and the final lifecycle transition must be authorized by Part 13.

### In-Progress Ride

Cancellation during IN_PROGRESS must follow a separate emergency or trip-termination workflow.

It must not use the normal pre-pickup cancellation flow.

The workflow must define:

- Who can request termination.
- Which reasons are permitted.
- Whether Driver and Customer confirmation is required.
- How actual trip progress is recorded.
- How the final fare is calculated.
- How payment is reconciled.
- Whether a refund or additional charge applies.
- How Driver earnings are calculated.
- How Operator revenue is adjusted.

The business must approve this workflow before implementation.

**ADR-015.** Customers and Drivers cannot cancel a Ride once it is `IN_PROGRESS`. The only termination path is an exceptional Admin action (force-cancel or force-complete) behind a Maker-Checker approval (`RIDE_EXCEPTIONAL_TERMINATION`, Part 24 (Admin) §5.5). The "Who can request termination" question above is answered: an authorized Admin. The remaining questions (permitted reasons, fare, payment reconciliation, refund or additional charge, Driver earnings, Operator revenue) still need business and legal approval.

Part 13 must explicitly support the relevant lifecycle transitions.

A Part 21 feature flag must not enable an in-progress cancellation unless the corresponding Part 13 transition and financial handling are implemented. The flag (`rides.in_progress_cancellation.enabled` in Part 25 (Global Settings)) governs only the exceptional Admin path. It never enables Customer or Driver self-cancellation in `IN_PROGRESS`.

**Customer account suspension (ADR-005).** A suspended Customer cannot request new rides. A Ride before `IN_PROGRESS` may still be cancelled by that Customer under the normal policy, and payment and refund settle normally. An `IN_PROGRESS` Ride finishes normally.

## 4.2 Driver-Initiated Cancellation

Drivers may request cancellation when legitimate operational circumstances prevent them from completing a Ride.

Possible reasons include:

- Customer not reachable.
- Unsafe pickup location.
- Vehicle issue.
- Emergency.
- Customer did not arrive.
- Other approved reasons.

Driver cancellation must not automatically be treated as Customer cancellation.

The system must distinguish:

- Driver cancellation request.
- Authorized Ride cancellation.
- Dispatch reassignment.
- Driver no-show.
- Emergency trip termination (an exceptional Admin action only, ADR-015).

The final Ride lifecycle action must be coordinated with Part 13.

## 4.3 Admin-Initiated Cancellation

Authorized Admin users may request cancellation for:

- Operational reasons.
- Safety concerns.
- Suspected fraud.
- Customer support.
- Regulatory or compliance requirements.
- Other approved reasons.

Every administrative cancellation must include:

- Admin ID.
- Cancellation reason.
- Internal note.
- Timestamp.
- Ride reference.
- Relevant approval information where required.

Internal notes must not be exposed to Customers or Drivers.

## 4.4 System-Initiated Cancellation

The system may automatically request cancellation when:

- No Driver is found within the configured search period.
- Ride request expires.
- Required payment is not completed within the configured period.
- An operational rule requires cancellation.
- An approved automated process determines that the Ride cannot proceed.

System cancellations must have identifiable cancellation sources and reasons.

The system must not bypass Part 13 lifecycle validation.

---

# 5\. Cancellation Reason Management

Maintain standardized cancellation reasons.

## 5.1 Customer Reasons

Suggested reasons:

- CHANGE_OF_PLANS
- BOOKED_BY_MISTAKE
- WRONG_PICKUP_LOCATION
- LONG_WAITING_TIME
- OTHER

## 5.2 Driver Reasons

Suggested reasons:

- CUSTOMER_NOT_REACHABLE
- CUSTOMER_NO_SHOW
- VEHICLE_ISSUE
- UNSAFE_PICKUP
- EMERGENCY
- OTHER

## 5.3 System Reasons

Suggested reasons:

- NO_DRIVER_FOUND
- REQUEST_EXPIRED
- PAYMENT_FAILED
- SYSTEM_ERROR
- OPERATIONAL_TIMEOUT

## 5.4 Admin Reasons

Suggested reasons:

- SAFETY_CONCERN
- FRAUD_SUSPECTED
- OPERATIONAL_ISSUE
- CUSTOMER_SUPPORT
- COMPLIANCE_REQUIREMENT
- OTHER

Reasons should be configurable where practical.

## 5.5 Reason Validation

The system must:

- Validate the reason against the allowed category.
- Require additional explanation for OTHER where configured.
- Preserve the original reason.
- Record any authorized reason correction as a separate history event.
- Avoid exposing internal-only reason descriptions to Customers or Drivers.

---

# 6\. Cancellation Policy

The platform must support configurable cancellation rules.

Potential policy conditions:

- Cancellation before Driver assignment.
- Cancellation after Driver assignment.
- Cancellation while Driver is approaching.
- Cancellation after Driver arrival.
- Cancellation after the waiting period.
- Driver-initiated cancellation.
- System-initiated cancellation.
- Emergency trip termination.
- Customer no-show.
- Driver no-show.

Each policy may define:

- Whether cancellation is allowed.
- Applicable Ride statuses.
- Applicable actor.
- Cancellation fee applicability.
- Fee amount or calculation method.
- Who pays the fee.
- Who receives the fee.
- Whether a refund is applicable.
- Applicable waiting period.
- Effective date range.
- Approval requirements.
- Applicable Ride types.

Cancellation fees and waiting periods must not be hardcoded.

They must be configurable and approved by the business.

## 6.1 Policy Versioning

Cancellation policies must support versioning.

Each cancellation record must preserve:

- Policy ID.
- Policy version.
- Policy snapshot.
- Applicable conditions.
- Effective date.
- Calculation inputs.

Changing a policy must not automatically modify historical cancellations or fees.

---

# 7\. Cancellation Fee Management

The system must calculate cancellation fees using the applicable cancellation policy.

Potential fee calculation methods:

- FIXED_AMOUNT
- PERCENTAGE_OF_ESTIMATED_FARE
- PERCENTAGE_OF_FINAL_FARE
- TIME_BASED
- DISTANCE_BASED
- NO_FEE

The actual calculation method must be approved by the business.

## 7.1 Calculation Inputs

Potential inputs:

- Ride ID.
- Ride status at cancellation.
- Cancellation actor.
- Cancellation timestamp.
- Driver assignment information.
- Verified Driver arrival information.
- Waiting period.
- Applicable Part 16 pricing snapshot.
- Cancellation policy version.
- Currency.

## 7.2 Calculation Rules

The calculation must:

- Use the applicable policy version.
- Use the correct pricing snapshot where required.
- Use exact decimal arithmetic or integer minor units.
- Store a complete calculation breakdown.
- Record the calculation timestamp.
- Prevent duplicate fee creation.
- Preserve historical calculations.
- Support authorized fee adjustments.

Part 21 must not recalculate the original Ride fare.

## 7.3 Fee Allocation

The system must distinguish:

- Fee charged to Customer.
- Fee allocated to Driver.
- Fee allocated to Operator.
- Platform commission or revenue.
- Other approved allocations.

The system must not assume that the party charged is automatically the party entitled to receive the fee.

The actual allocation must follow the approved commercial and accounting model.

## 7.4 Fee Collection

A cancellation fee may require:

- An additional payment.
- Capture of an existing authorization.
- Deduction from an eligible wallet balance.
- Another approved financial operation.

The appropriate operation must be handled by Part 17 or Part 18.

Part 21 determines the fee and its allocation instructions; it does not directly collect money.

A fee calculation is not proof that the fee has been successfully collected.

---

# 8\. No-Show Management

A no-show occurs when a Customer or Driver fails to appear as required under the configured operational policy.

No-show handling must be evidence-based and auditable.

## 8.1 Customer No-Show

Possible workflow:

1. Driver reaches the pickup location.
2. Part 15 verifies arrival evidence according to the configured geofence rules.
3. Part 13 records or authorizes the Driver arrival transition.
4. Waiting period begins.
5. Driver attempts to contact the Customer.
6. Waiting period expires.
7. Driver submits a no-show request.
8. Part 21 validates the Ride status and waiting conditions.
9. Relevant evidence is recorded.
10. The cancellation request is submitted to Part 13.
11. Part 13 authorizes the Ride lifecycle transition.
12. Applicable cancellation fee is calculated.
13. Applicable financial instructions are generated.
14. Relevant users are notified.

The waiting period must be configurable.

## 8.2 Driver No-Show

The platform may support a Driver no-show process when the assigned Driver fails to arrive within configured operational rules.

The system should support:

- Customer reporting.
- Automatic detection where reliable.
- Part 15 location evidence.
- Dispatch reassignment through Part 14.
- Cancellation where required.
- Driver incident recording.
- Admin review where appropriate.

A Driver no-show must not automatically be treated as a Customer no-show.

## 8.3 No-Show Evidence

Potential evidence:

- Verified arrival location.
- Arrival timestamp.
- Waiting start timestamp.
- Waiting end timestamp.
- Contact attempt records.
- Customer or Driver reports.
- Relevant dispatch history.
- Admin review notes.

Evidence must be stored according to privacy and retention requirements.

Do not treat a client-submitted coordinate alone as verified arrival evidence.

## 8.4 No-Show Disputes

Customers and Drivers may dispute a no-show decision where the business enables this workflow.

The system must preserve:

- Original no-show report.
- Evidence.
- Dispute reason.
- Review decision.
- Reviewer identity.
- Decision timestamp.
- Any resulting financial adjustment.

A dispute must not silently overwrite the original no-show record.

---

# 9\. Refund Management

Refund Management handles returning eligible amounts to Customers after cancellation or other approved circumstances.

Potential refund reasons:

- Customer cancellation with refundable payment.
- Driver cancellation.
- No Driver found.
- System cancellation.
- Duplicate payment.
- Incorrect charge.
- Admin-approved Customer support request.
- Ride service failure.
- Approved emergency termination.
- Other approved reasons.

Refund eligibility must be determined using:

- Applicable cancellation policy.
- Ride lifecycle state.
- Authoritative payment state.
- Original payment amount.
- Previous refunds.
- Cancellation fee.
- Existing refund reservations.
- Approved support or dispute decisions.
- Applicable legal and commercial rules.

A Ride cancellation does not automatically authorize a refund.

## 9.1 Refund Eligibility

The eligibility service must determine:

- Whether a refund is permitted.
- Maximum refundable amount.
- Whether a partial refund is permitted.
- Whether a cancellation fee applies.
- Whether manual approval is required.
- Which refund method is supported.
- Whether the original payment is captured, authorized, failed, or uncertain.

Refund eligibility and refund execution must remain separate.

## 9.2 Refundable Amount

A conceptual calculation may be:

`Refundable Amount = Eligible Captured Amount - Previous Successful Refunds - Active Refund Reservations - Approved Non-refundable Charges`

The exact formula depends on the approved payment and cancellation policies.

The system must never refund more than the authoritative refundable amount.

An authorization release is not a refund and must not be included as a successful refund.

---

# 10\. Refund Methods

The system should support the following methods where enabled.

## 10.1 Payment Gateway Refund

When the original payment was captured through an external payment gateway, Part 21 must request a refund through Part 17.

The workflow must:

1. Verify the original payment.
2. Validate the refundable amount.
3. Create a refund record.
4. Reserve the refundable amount.
5. Submit the refund instruction to Part 17.
6. Part 17 initiates the provider refund.
7. Store the provider refund reference.
8. Process provider webhook updates.
9. Reconcile pending or uncertain refund states.
10. Update the Part 21 refund lifecycle.
11. Notify the Customer after the authoritative status changes.

A successful API request does not necessarily mean that the Customer has received the refund.

## 10.2 Wallet Refund

When the original payment or eligible amount was handled through the platform wallet, Part 21 may request a wallet refund.

Part 18 must execute the wallet credit through its wallet ledger.

Requirements:

- Validate the approved refund instruction.
- Validate the Customer wallet.
- Prevent duplicate credits.
- Create an immutable wallet transaction.
- Preserve the original Ride and payment references.
- Return the authoritative wallet transaction result.
- Update the refund status based on the result.

No direct wallet balance editing is allowed.

## 10.3 Partial Refund

The platform must support partial refunds where the payment provider and business policy allow them.

Examples:

- Refund after deducting an approved cancellation fee.
- Refund of an incorrectly charged amount.
- Refund of a specific portion of a Ride payment.
- Refund of an approved service failure amount.

The system must:

- Preserve the original captured amount.
- Track each refund separately.
- Prevent cumulative successful refunds from exceeding the refundable amount.
- Track active refund reservations.
- Preserve refund allocation details.
- Support multiple authorized partial refunds where permitted.

## 10.4 Refund Method Restrictions

The system must not assume that every payment method supports:

- Partial refunds.
- Multiple refunds.
- Wallet conversion.
- Refund to a different payment method.
- Immediate refund confirmation.

Actual provider and payment-method capabilities must be verified.

Refunds should follow the original payment method unless an alternative is explicitly approved and legally permitted.

---

# 11\. Refund Status Lifecycle

Suggested refund statuses:

- PENDING
- PROCESSING
- SUCCEEDED
- FAILED
- CANCELLED
- REQUIRES_REVIEW

## 11.1 Status Definitions

**PENDING**

Refund eligibility has been established and the refund is awaiting approval or execution.

**PROCESSING**

The refund instruction has been submitted to the relevant payment or wallet system.

**SUCCEEDED**

The refund has been authoritatively confirmed as successful.

**FAILED**

The refund has been confirmed as failed.

**CANCELLED**

The refund was cancelled before successful execution through an authorized process.

**REQUIRES_REVIEW**

The actual refund result is uncertain or requires manual investigation.

## 11.2 Status Transition Rules

Possible transitions:

- PENDING → PROCESSING
- PENDING → CANCELLED
- PENDING → REQUIRES_REVIEW
- PROCESSING → SUCCEEDED
- PROCESSING → FAILED
- PROCESSING → REQUIRES_REVIEW
- REQUIRES_REVIEW → SUCCEEDED
- REQUIRES_REVIEW → FAILED
- REQUIRES_REVIEW → CANCELLED, only when cancellation is confirmed safe

Invalid transitions must be rejected.

## 11.3 Uncertain Refunds

If a provider request times out or returns an uncertain response:

- Do not automatically mark the refund as FAILED.
- Do not immediately submit another refund request.
- Keep the refundable amount reserved.
- Query the authoritative provider state through Part 17.
- Reconcile using the provider reference and idempotency key.
- Set REQUIRES_REVIEW where appropriate.
- Escalate unresolved cases.

A retry must not create a duplicate refund.

## 11.4 Mapping to Part 17 (ADR-003)

| Part 21 `Refund` | Part 17 `PaymentRefund` | Rule |
| --- | --- | --- |
| `PENDING` | no record yet | Eligible, awaiting approval or execution |
| `PROCESSING` | `PENDING` or `PROCESSING` | Part 17 accepted the instruction |
| `SUCCEEDED` | `SUCCEEDED` | Set only after the provider confirmation reaches Part 17 |
| `FAILED` | `FAILED` | Set only after confirmed failure |
| `CANCELLED` | `CANCELLED` | Authorized cancellation before success |
| `REQUIRES_REVIEW` | `PROCESSING` | Part 17 reports an uncertain or unreconciled provider result |

Rules:

- `REQUIRES_REVIEW` exists only in Part 21. Part 17 keeps the `PaymentRefund` in `PROCESSING`.
- Part 21 changes a `Refund` only from a Part 17 result, never from the raw gateway response.
- `Payment` refund states (`REFUND_PENDING`, `PARTIALLY_REFUNDED`, `REFUNDED`) are derived by Part 17. Part 21 never sets them.
- A wallet refund has no `PaymentRefund`. Part 18 returns the wallet transaction, stored as `walletTransactionId`.

---

# 12\. Data Models

The following models are conceptual suggestions.

Before implementation, audit the existing Prisma schema and reuse existing cancellation, refund, payment, and financial models where appropriate.

Do not introduce duplicate ownership or financial records.

## 12.1 RideCancellation

Suggested fields:

- id
- rideId
- initiatedByUserId
- initiatedByRole
- cancellationSource
- cancellationReason
- cancellationDescription
- rideStatusAtCancellation
- cancellationPolicyId
- policyVersion
- policySnapshot
- cancellationFee
- feeCurrency
- feeStatus
- requestedAt
- authorizedAt
- cancelledAt
- createdAt
- updatedAt

Requirements:

- Preserve the original request.
- Record the Part 13 transition reference.
- Store the applied policy snapshot.
- Prevent duplicate cancellation processing.
- Keep internal notes separate from Customer and Driver visible information.

## 12.2 CancellationPolicy

Suggested fields:

- id
- name
- description
- applicableActor
- applicableRideStatuses
- conditions
- feeCalculationType
- feeAmount
- currency
- waitingPeriodSeconds
- requiresApproval
- effectiveFrom
- effectiveUntil
- version
- isActive
- createdBy
- updatedBy
- createdAt
- updatedAt

The exact policy schema must support effective dates and version history.

## 12.3 CancellationFee

Suggested fields:

- id
- rideId
- cancellationId
- policyId
- policyVersion
- feeAmount
- currency
- calculationType
- calculationBreakdown
- allocationSnapshot
- collectionStatus
- paymentReference
- idempotencyKey
- calculatedAt
- createdAt
- updatedAt

A cancellation must not generate duplicate fees.

## 12.4 Refund

Suggested fields:

- id
- rideId
- paymentId
- customerId (`Customer.id`, ADR-001)
- refundAmount
- currency
- refundMethod
- refundReason
- refundStatus
- originalPaymentReference
- gatewayRefundReference (the Part 17 `PaymentRefund` reference, ADR-003)
- walletTransactionId
- initiatedBy
- approvedBy
- failureReason
- idempotencyKey
- eligibilitySnapshot
- refundCalculationSnapshot
- requestedAt
- processedAt
- createdAt
- updatedAt

Requirements:

- Preserve the original payment reference.
- Support partial refunds.
- Track multiple refunds against one payment where allowed.
- Prevent duplicate successful refunds.
- Preserve the refund calculation snapshot.

## 12.5 RefundAttempt

Suggested fields:

- id
- refundId
- attemptNumber
- provider
- providerReference
- idempotencyKey
- requestStatus
- responseStatus
- failureCode
- failureReason
- sanitizedProviderResponse
- requestedAt
- respondedAt
- reconciledAt
- createdAt
- updatedAt

Every external refund attempt must remain traceable.

If Part 17 already owns a suitable provider-attempt model, reuse it and retain only the necessary Part 21 references.

## 12.6 RideNoShow

Suggested fields:

- id
- rideId
- reportedBy
- reportedAgainst
- noShowType
- evidence
- waitingStartedAt
- waitingEndedAt
- status
- reviewedBy
- reviewedAt
- reviewReason
- createdAt
- updatedAt

No-show evidence must follow privacy and retention requirements.

## 12.7 CancellationHistory

Suggested fields:

- id
- rideId
- cancellationId
- action
- previousStatus
- newStatus
- actorId
- actorRole
- reason
- metadata
- createdAt

This history must not duplicate or replace Part 13 RideStatusHistory.

Part 13 remains authoritative for Ride lifecycle history.

Part 21 history records cancellation-specific business actions and decisions.

## 12.8 RefundHistory

Suggested fields:

- id
- refundId
- action
- previousStatus
- newStatus
- actorId
- actorRole
- reason
- metadata
- createdAt

Refund history must be append-only.

## 12.9 RefundDispute

Suggested fields:

- id
- rideId
- cancellationId
- refundId
- submittedBy
- disputeReason
- description
- evidence
- status
- reviewedBy
- reviewDecision
- reviewReason
- resolvedAt
- createdAt
- updatedAt

The dispute workflow must preserve the original refund and cancellation records.

---

# 13\. API Endpoints

The following endpoints are proposed.

Before implementation, inspect existing route conventions and reuse existing Ride, payment, and refund endpoints where appropriate.

## 13.1 Customer APIs

- POST `/rides/:rideId/cancel`
- GET `/rides/:rideId/cancellation`
- POST `/rides/:rideId/refund-requests`
- GET `/refunds`
- GET `/refunds/:refundId`
- POST `/refunds/:refundId/disputes`

Customers may access only their own Ride and refund records.

## 13.2 Driver APIs

- POST `/driver/rides/:rideId/cancel`
- POST `/driver/rides/:rideId/no-show`
- GET `/driver/rides/:rideId/cancellation`

Driver endpoints must verify the Driver's current or historical relationship with the Ride.

## 13.3 Admin APIs

- GET `/admin/cancellations`
- GET `/admin/cancellations/:cancellationId`
- GET `/admin/refunds`
- GET `/admin/refunds/:refundId`
- POST `/admin/refunds/:refundId/approve`
- POST `/admin/refunds/:refundId/reject`
- POST `/admin/rides/:rideId/cancel`
- POST `/admin/rides/:rideId/refund`
- GET `/admin/no-shows`
- POST `/admin/no-shows/:noShowId/review`
- GET `/admin/refund-disputes`
- POST `/admin/refund-disputes/:disputeId/resolve`

All financial write operations must enforce explicit permissions.

## 13.4 Internal APIs and Commands

Potential internal operations:

- Evaluate cancellation eligibility.
- Authorize cancellation through Part 13.
- Request dispatch cleanup through Part 14.
- Evaluate refund eligibility.
- Create approved refund instructions.
- Reconcile pending refunds.
- Apply approved financial adjustment instructions.

Prefer internal service interfaces or authenticated event consumers instead of unrestricted public internal endpoints.

## 13.5 Webhooks

Potential endpoint:

- POST `/webhooks/payment/refund`

The actual external webhook endpoint should be owned by Part 17.

Part 17 should process and verify the provider webhook, then publish an authoritative refund status event for Part 21.

Do not implement a duplicate provider webhook handler in Part 21.

---

# 14\. Integration with Ride Management

Cancellation must update the Ride lifecycle through Part 13.

## 14.1 Cancellation Coordination

The system must:

1. Receive cancellation request.
2. Validate actor and Ride ownership.
3. Evaluate cancellation eligibility.
4. Resolve applicable cancellation policy.
5. Calculate the cancellation fee where applicable.
6. Submit the cancellation command to Part 13.
7. Part 13 validates the current Ride state.
8. Part 13 authorizes and executes the Ride status transition.
9. Part 13 records authoritative Ride status history.
10. Part 21 records cancellation-specific business history.
11. Dispatch cleanup is requested from Part 14.
12. Financial processing is initiated where applicable.
13. Notifications are published asynchronously.

The exact transaction boundary must be designed to avoid inconsistent cancellation records and Ride states.

## 14.2 Atomicity and Reliability

Where cancellation records and Ride state changes share the same database and transaction boundary, use an appropriate transaction.

Where cross-module or asynchronous operations are involved, use reliable events and idempotent processing.

A Ride must not become cancelled while leaving active dispatch operations capable of assigning a new Driver.

If dispatch cleanup cannot complete immediately:

- Preserve the cancellation state.
- Record the pending cleanup operation.
- Prevent new Driver acceptance through authoritative Ride state validation.
- Retry cleanup safely.
- Reconcile stale dispatch state.

## 14.3 Cancellation History

Part 13 remains authoritative for Ride lifecycle history.

Part 21 must preserve additional cancellation details without creating a conflicting Ride history system.

Do not expose internal cancellation notes or sensitive Admin metadata through Customer or Driver APIs.

---

# 15\. Integration with Dispatch System

When a Ride is cancelled, Part 21 must coordinate with Part 14.

Part 14 must:

- Stop pending Driver offers.
- Withdraw active RideOffer records.
- Release active Driver reservations where applicable.
- Remove the Ride from active dispatch processing.
- Prevent additional Drivers from accepting the cancelled Ride.
- Update relevant Redis or real-time dispatch state.
- Preserve dispatch attempt history.
- Notify affected Drivers where appropriate.

## 15.1 Concurrency Protection

Cancellation and Driver acceptance may happen concurrently.

The system must prevent:

- A Driver accepting a Ride after it has been cancelled.
- A cancellation operation deleting an already valid assignment without proper transition handling.
- Multiple active assignments.
- Stale Redis state allowing a cancelled Ride to be offered.
- Duplicate reservation release.

Part 13 must remain authoritative for final Ride assignment integrity.

Part 14 must coordinate dispatch operations using atomic and idempotent mechanisms.

## 15.2 Dispatch Cleanup Failure

If dispatch cleanup fails:

- Keep the Ride cancellation result authoritative if Part 13 has already committed it.
- Record the cleanup failure.
- Retry through reliable background processing.
- Prevent new assignments through Part 13 validation.
- Reconcile Part 14 database and Redis state.

A failed notification must not cause cancellation rollback.

---

# 16\. Integration with Location Tracking and No-Show Verification

Part 15 provides verified location and geofence evidence.

Part 21 consumes this evidence for no-show evaluation.

## 16.1 Arrival Verification

A Driver arrival claim must not be accepted solely because the Driver submitted a coordinate.

The system must use the approved Part 15 geofence verification result.

Part 13 remains responsible for authorizing the DRIVER_ARRIVED lifecycle transition.

## 16.2 Waiting Period

The waiting period must:

- Start from an authoritative arrival event.
- Use server-side timestamps.
- Follow the applicable cancellation policy.
- Be resilient to duplicate events.
- Preserve waiting start and end timestamps.
- Support reconciliation after worker failures.

## 16.3 Location Evidence

Only the minimum required location information should be retained for cancellation and dispute evidence.

Location retention must follow the approved privacy policy.

Part 21 must not independently store an unnecessary copy of the complete GPS history.

---

# 17\. Integration with Fare Calculation & Pricing

Part 21 may use Part 16 data for cancellation fee calculations.

Potential inputs:

- Estimated fare snapshot.
- Final fare snapshot.
- Pricing configuration version.
- Currency.
- Applicable Ride pricing information.

The exact input depends on the cancellation policy.

## 17.1 Fare Integrity

Part 21 must not modify the original fare.

Cancellation fees must be stored separately from the original Ride fare.

If an in-progress Ride is terminated:

- Part 13 coordinates the Ride lifecycle transition.
- Part 15 provides verified trip data.
- Part 16 calculates the applicable final fare.
- Part 21 evaluates refund eligibility and cancellation-related financial adjustments.

Do not calculate an in-progress Ride's final fare independently in Part 21.

---

# 18\. Integration with Payment Management

Cancellation and refund must integrate with Part 17.

Important rules:

- Cancellation does not automatically mean payment is refunded.
- Refund eligibility must be evaluated separately.
- Do not assume payment capture has occurred.
- If payment is only authorized, use the gateway's supported void or authorization-release operation where applicable.
- If payment is captured, use the supported refund operation.
- If payment status is uncertain, reconcile before initiating another financial action.
- Keep payment and refund histories linked.

## 18.1 Payment State Evaluation

Before requesting a refund, Part 21 must obtain authoritative payment information from Part 17.

Potential states include:

- PENDING
- PROCESSING
- AUTHORIZED
- CAPTURED
- FAILED
- CANCELLED
- REFUNDED
- PARTIALLY_REFUNDED
- REQUIRES_REVIEW

The actual enum must match Part 17.

Part 21 must not introduce conflicting payment statuses.

## 18.2 Refund Execution

Part 21 sends an approved refund instruction to Part 17.

The instruction must contain:

- Original payment reference.
- Ride reference.
- Customer reference.
- Refund amount.
- Currency.
- Refund reason.
- Idempotency key.
- Applicable approval reference.

Part 17 executes the provider operation and returns authoritative status information.

## 18.3 Refund Reconciliation

Part 17 owns provider reconciliation.

Part 21 consumes the reconciled result and updates its own refund lifecycle.

An uncertain provider result must remain unresolved until reconciled.

---

# 19\. Integration with Wallet & Transaction Management

Wallet refunds must be processed through Part 18.

Requirements:

- No direct balance editing.
- Every successful refund creates an immutable wallet ledger transaction.
- Duplicate wallet credits must be prevented.
- Refund reversal must create a compensating transaction.
- Wallet balance updates must be atomic.
- Financial records must remain traceable to the original Ride and payment.

## 19.1 Wallet Refund Workflow

1. Part 21 evaluates refund eligibility.
2. Part 21 creates an approved wallet refund instruction.
3. Part 18 validates the instruction.
4. Part 18 posts the wallet credit.
5. Part 18 returns the authoritative transaction reference.
6. Part 21 updates the refund status.
7. Customer notification is generated.

If wallet posting fails or its outcome is uncertain, the system must reconcile before retrying.

## 19.2 Split Payment

If a Ride was paid through multiple sources, the refund allocation must preserve the original payment composition.

For example, where supported:

- Wallet-funded amount.
- External gateway-funded amount.

The system must not refund the same amount to both sources.

The allocation policy must be approved by the business and implemented using authoritative Part 17 and Part 18 records.

---

# 20\. Driver Earnings and Operator Revenue Adjustments

Cancellation and refund may affect Driver earnings and Operator revenue.

Part 21 must coordinate these financial impacts through Part 19 and Part 20.

## 20.1 Driver Earning Impact

Part 19 owns Driver earning calculations and adjustments.

Potential scenarios:

- Customer cancellation compensation.
- Customer no-show compensation.
- Driver cancellation.
- Driver no-show.
- Emergency termination.
- Refund after a completed Ride.
- Approved service failure adjustment.

Part 21 must send an authorized adjustment instruction with:

- Ride reference.
- Driver reference.
- Cancellation or refund reference.
- Adjustment reason.
- Amount or calculation instruction, where approved.
- Currency.
- Policy reference.
- Idempotency key.

Part 19 validates and applies the adjustment.

Part 21 must not directly modify Driver earning or payable records.

## 20.2 Operator Revenue Impact

Part 20 owns Operator revenue and settlement adjustments.

Potential scenarios:

- Cancellation fee allocation.
- Refund after a completed Ride.
- Customer service compensation.
- Approved chargeback allocation.
- Contractual cancellation-related adjustment.

Part 21 must send an authorized adjustment instruction to Part 20.

Part 20 validates the applicable commercial agreement and accounting rules before applying the adjustment.

## 20.3 Financial Independence

A Customer refund does not automatically mean:

- Driver earnings must be reversed.
- Operator revenue must be reversed.
- Platform commission must be reversed.
- An existing Operator settlement must be modified.

Each financial impact must be independently evaluated under its owning module's rules.

## 20.4 Already Settled Amounts

If the relevant Driver earning or Operator revenue has already been paid or settled:

- Do not silently modify the completed payout or settlement.
- Create an authorized adjustment or outstanding financial item through the owning module.
- Preserve the original financial record.
- Record the relationship to the original Ride and refund.
- Apply the approved contractual and accounting treatment.

---

# 21\. Refund Approval Workflow

The platform may support automatic or manual refund approval.

Suggested workflow:

1. Refund request is created.
2. Part 21 evaluates refund eligibility.
3. Refundable amount is calculated.
4. Active refund reservations are checked.
5. Eligible refunds within configured limits may be approved automatically.
6. Refunds requiring review enter REQUIRES_REVIEW.
7. Authorized Admin reviews the request.
8. Admin approves or rejects.
9. Approved refund amount is reserved.
10. Part 21 submits the instruction to Part 17 or Part 18.
11. Authoritative execution status is received.
12. Refund lifecycle is updated.
13. Relevant Driver and Operator financial impacts are coordinated where applicable.
14. Customer is notified.

## 21.1 Approval Rules

Approval rules must support:

- Automatic approval thresholds.
- Manual Admin approval.
- Super Admin approval.
- High-value refund approval.
- Dispute-based approval.
- Contract-specific rules.

The system must preserve:

- Requested amount.
- Approved amount.
- Approval actor.
- Approval timestamp.
- Approval reason.
- Policy snapshot.

Approval thresholds and permission rules require business confirmation.

---

# 22\. Cancellation and Refund Disputes

The platform should support cancellation and refund disputes.

Potential dispute cases:

- Customer disputes cancellation fee.
- Customer disputes no-show decision.
- Driver disputes cancellation attribution.
- Driver disputes earning adjustment.
- Operator disputes revenue adjustment.
- Customer disputes refund amount.
- Refund is not received despite successful provider processing.
- Duplicate charge or refund.

## 22.1 Dispute Workflow

1. Dispute is submitted.
2. Relevant cancellation, Ride, payment, and refund records are loaded.
3. Evidence is collected.
4. Authorized reviewer investigates.
5. Decision is recorded.
6. Approved financial changes are sent to the relevant owning module.
7. Customer, Driver, or Operator is notified where appropriate.
8. Dispute is closed.

A dispute must not overwrite the original cancellation or refund record.

## 22.2 Financial Adjustments

Dispute resolution may require:

- Cancellation fee reversal.
- Additional refund.
- Refund rejection.
- Driver earning adjustment.
- Operator revenue adjustment.
- No financial change.

Each adjustment must be executed by the module that owns the relevant financial record.

---

# 23\. Concurrency and Idempotency

Cancellation and refund processing must be safe against duplicate and concurrent requests.

Requirements:

- Idempotent cancellation requests.
- Idempotent refund creation.
- Unique refund idempotency keys.
- Atomic Ride status transitions through Part 13.
- Atomic cancellation fee creation.
- Duplicate webhook protection through Part 17.
- Prevention of multiple successful refunds exceeding the refundable amount.
- Atomic refund amount reservation.
- Concurrency control for simultaneous Customer, Driver, and Admin actions.
- Retry-safe financial adjustment instructions.
- Safe dispatch cleanup.

## 23.1 Cancellation Idempotency

Repeated cancellation requests must not:

- Create multiple cancellation records for the same operation.
- Apply duplicate cancellation fees.
- Trigger duplicate dispatch cleanup side effects.
- Trigger duplicate Driver earning adjustments.
- Trigger duplicate Operator revenue adjustments.

The system must return or reference the authoritative existing cancellation result when the same request is replayed.

## 23.2 Refund Idempotency

A refund must have a stable business idempotency key.

For example:

`refund:{originalPaymentId}:{refundRequestReference}`

The exact key must support legitimate multiple partial refunds while preventing duplicate execution of the same refund instruction.

Enforce uniqueness at the database level where appropriate.

## 23.3 Refund Reservations

The system must prevent concurrent refund requests from exceeding the refundable amount.

The reservation operation must be atomic.

Conceptually:

`Available Refundable Amount = Eligible Captured Amount - Successful Refunds - Active Refund Reservations`

A reservation must remain active while the provider result is uncertain.

It may be released only after a confirmed safe outcome.

## 23.4 External Operations

Use reliable event processing for external operations.

Never assume a network timeout means that a payment refund failed.

Before retrying, reconcile the previous attempt.

---

# 24\. Notifications

Notify relevant users about:

- Ride cancellation.
- Cancellation request received.
- Cancellation request rejected.
- Cancellation fee applied.
- Cancellation fee adjusted.
- No-show recorded.
- No-show disputed.
- Refund request created.
- Refund approved.
- Refund rejected.
- Refund processing.
- Refund completed.
- Refund failed.
- Refund requiring review.
- Dispute resolved.

Notify Drivers about:

- Assigned Ride cancellation.
- Withdrawn Ride offers.
- Released reservations where relevant.
- No-show review outcomes.
- Relevant earning adjustments where permitted.

Notify Operators about relevant Operator-level financial adjustments through approved reporting and notification interfaces.

Notification delivery must not determine the success or failure of a cancellation or refund transaction.

Notifications must not expose internal notes or sensitive financial information.

---

# 25\. Audit Logging

Maintain audit records for:

- Cancellation request.
- Cancellation authorization.
- Cancellation reason.
- Cancellation reason correction.
- Cancellation policy evaluation.
- Cancellation fee calculation.
- Cancellation fee adjustment.
- No-show report.
- No-show evidence.
- No-show review.
- Refund request.
- Refund eligibility result.
- Refund approval.
- Refund rejection.
- Refund execution request.
- Gateway response reference.
- Wallet transaction reference.
- Refund reconciliation.
- Dispute decision.
- Driver earning adjustment instruction.
- Operator revenue adjustment instruction.
- Admin action.

Audit records must be append-only.

Do not silently modify or delete historical cancellation and financial audit records.

## 25.1 Privacy

Separate:

- Customer-visible cancellation information.
- Driver-visible cancellation information.
- Operator-visible financial information.
- Internal Admin notes.
- Restricted investigation information.

Internal notes, Admin-only metadata, and sensitive personal information must not be exposed through public Ride responses.

Apply GDPR data minimization and appropriate retention rules.

---

# 26\. Background Jobs

Suggested background jobs:

- Expired Ride cancellation.
- No-driver-found cancellation.
- No-show waiting-period monitoring.
- Pending cancellation coordination recovery.
- Dispatch cleanup retry.
- Pending refund reconciliation.
- Failed refund investigation.
- Payment authorization expiry handling.
- Refund status synchronization.
- Refund reservation recovery.
- Cancellation fee reconciliation.
- Notification retry.
- Financial adjustment delivery retry.
- Dispute deadline monitoring where applicable.

## 26.1 Job Requirements

All jobs must be:

- Idempotent.
- Retry-safe.
- Observable.
- Auditable.
- Safe under concurrent execution.

## 26.2 Recovery Rules

A stale cancellation or refund operation must not be blindly repeated.

Before retrying, the system must determine:

- Whether the Ride transition already occurred.
- Whether dispatch cleanup already completed.
- Whether a cancellation fee was created.
- Whether a refund instruction was submitted.
- Whether the provider completed the refund.
- Whether wallet credit was posted.
- Whether Driver earning adjustment was applied.
- Whether Operator revenue adjustment was applied.

Use stable idempotency references across module boundaries.

---

# 27\. Security and Compliance

Requirements:

- Enforce role-based access control.
- Verify Ride ownership and participation.
- Verify Operator scope where applicable.
- Restrict refund approval to authorized users.
- Protect payment gateway references.
- Verify provider webhooks through Part 17.
- Maintain immutable audit logs.
- Apply GDPR data minimization and retention.
- Prevent unauthorized cancellation.
- Prevent unauthorized refund manipulation.
- Prevent duplicate financial operations.
- Protect internal service interfaces.
- Validate all monetary values.
- Separate internal and user-visible information.
- Apply configured approval and separation-of-duties rules.

The system must not expose:

- Full payment details.
- Sensitive provider responses.
- Internal investigation notes.
- Another Customer's cancellation or refund information.
- Restricted Driver or Operator financial information.

---

# 28\. Testing Requirements

All tests must use:

- An isolated local throwaway PostgreSQL database.
- Local Redis where required.
- Mocked payment providers.
- Mocked wallet operations where appropriate.
- Mocked notification services.
- Deterministic test fixtures.

Never use hosted Supabase, production databases, real payment credentials, live gateway calls, or real financial transactions in automated tests.

Do not expose or print `.env` values.

## 28.1 Cancellation Tests

- Customer cancellation before Driver assignment.
- Customer cancellation after Driver assignment.
- Customer cancellation while Driver is approaching.
- Customer cancellation after Driver arrival.
- Driver cancellation.
- Admin cancellation.
- System cancellation.
- Cancellation after Ride completion must be rejected.
- Normal cancellation during IN_PROGRESS must be rejected unless a separate termination workflow explicitly authorizes it.
- Duplicate cancellation request.
- Concurrent Customer and Driver cancellation.
- Concurrent Admin and Customer cancellation.
- Invalid cancellation reason.
- Invalid Ride status.
- Unauthorized cancellation.
- Cancellation policy version handling.

## 28.2 Cancellation Fee Tests

- Fixed cancellation fee.
- Percentage-based fee.
- No-fee policy.
- Correct estimated fare snapshot usage.
- Correct final fare snapshot usage where applicable.
- Duplicate fee prevention.
- Concurrent fee calculation.
- Fee allocation snapshot.
- Fee adjustment.
- Historical fee snapshot immutability.
- Decimal-safe financial calculation.

## 28.3 No-Show Tests

- Customer no-show.
- Driver no-show.
- Verified arrival evidence.
- Invalid arrival evidence.
- Waiting-period validation.
- Duplicate no-show request.
- Invalid actor or Ride status.
- Missing location evidence.
- No-show dispute.
- No-show review.
- No-show financial impact.

## 28.4 Refund Tests

- Full refund.
- Partial refund.
- Wallet refund.
- Gateway refund.
- Refund after Customer cancellation.
- Refund after Driver cancellation.
- Refund after system cancellation.
- Refund after approved dispute.
- Duplicate refund request.
- Failed refund.
- Pending refund reconciliation.
- Uncertain provider response.
- Refund amount exceeding refundable amount.
- Concurrent refund requests.
- Multiple partial refunds.
- Refund reservation.
- Refund reservation release after confirmed failure.
- Refund cancellation before execution.
- Unauthorized refund approval.

## 28.5 Payment Integration Tests

- Authorized payment uses supported authorization release.
- Captured payment uses refund operation.
- Failed payment does not create a refund.
- Uncertain payment state is reconciled.
- Duplicate provider webhook.
- Out-of-order provider webhook.
- Provider timeout after refund submission.
- Refund status reconciliation.
- Provider reference persistence.

## 28.6 Wallet Integration Tests

- Wallet refund credit.
- Duplicate wallet credit prevention.
- Wallet credit transaction reference.
- Wallet transaction failure.
- Uncertain wallet posting.
- Wallet refund reconciliation.
- Compensating transaction.
- No direct wallet balance modification.

## 28.7 Driver and Operator Financial Integration Tests

- Customer cancellation compensation instruction.
- Driver cancellation earning impact.
- Customer no-show earning impact.
- Driver no-show earning impact.
- Duplicate Driver earning adjustment instruction.
- Operator revenue adjustment instruction.
- Duplicate Operator adjustment instruction.
- Refund after Driver payout.
- Refund after Operator settlement.
- No unauthorized automatic Driver deduction.
- No unauthorized automatic Operator deduction.

## 28.8 Integration Tests

- Cancellation with active dispatch.
- Cancellation with pending RideOffer records.
- Cancellation with active Driver reservation.
- Concurrent cancellation and Driver acceptance.
- Cancellation with authorized payment.
- Cancellation with captured payment.
- Cancellation with wallet payment.
- Cancellation with split payment where supported.
- Cancellation dispatch cleanup recovery.
- Refund webhook processing through Part 17.
- Part 18 wallet refund execution.
- Part 19 Driver earning adjustment.
- Part 20 Operator revenue adjustment.
- Notification failure without transaction failure.
- Duplicate outbox event processing.
- Recovery after worker failure.

## 28.9 Authorization and Privacy Tests

- Customer accesses only own cancellation.
- Customer accesses only own refund.
- Driver accesses only relevant Ride cancellation.
- Operator accesses only permitted financial information.
- Fleet Manager access respects Operator membership.
- Admin permissions are enforced.
- Unauthorized refund approval is rejected.
- Internal notes are not exposed to Customers.
- Restricted evidence is not exposed to unauthorized users.

---

# 29\. Implementation and Codebase Audit Requirements

Before implementing this module, perform a read-only audit of the existing codebase.

Do not immediately create new models, services, routes, or financial records.

The audit must identify:

- Existing Ride cancellation logic in Part 13.
- Existing Ride transition service.
- Existing cancellation fields and history.
- Existing Driver cancellation flow.
- Existing Admin cancellation flow.
- Existing system cancellation jobs.
- Existing RideOffer withdrawal logic in Part 14.
- Existing Driver reservation release logic.
- Existing Part 15 arrival and geofence verification.
- Existing Part 16 fare and pricing snapshots.
- Existing Part 17 payment and refund services.
- Existing authorization release or void capabilities.
- Existing Part 18 wallet refund functionality.
- Existing Part 19 Driver earning adjustment services.
- Existing Part 20 Operator revenue adjustment services.
- Existing outbox and event processing infrastructure.
- Existing notification and audit infrastructure.
- Existing refund and cancellation tests.

## 29.1 Audit Output

The audit report must classify findings as:

- Already Implemented.
- Partially Implemented.
- Missing.
- Needs Modification.
- Conflict or Duplication.
- Blocked by Business Decision.
- Blocked by Provider Capability.
- Blocked by Accounting or Legal Decision.

The audit must include:

- Existing file paths.
- Existing models and services.
- Reusable components.
- Missing functionality.
- Ownership conflicts.
- Duplicate cancellation or refund logic.
- Financial consistency risks.
- Concurrency risks.
- Migration risks.
- Privacy and security risks.
- Recommended implementation sequence.

## 29.2 Implementation Rules

- Reuse existing code where appropriate.
- Do not duplicate Part 13 Ride lifecycle.
- Do not duplicate Part 14 dispatch cleanup.
- Do not duplicate Part 15 location verification.
- Do not duplicate Part 16 pricing logic.
- Do not duplicate Part 17 payment and gateway refund processing.
- Do not duplicate Part 18 wallet and ledger infrastructure.
- Do not duplicate Part 19 Driver payable records.
- Do not duplicate Part 20 Operator payable records.
- Do not introduce unapproved cancellation fees.
- Do not introduce unapproved VAT or accounting assumptions.
- Do not modify code during the initial read-only audit.
- Do not run migrations against hosted or production databases.
- Use only isolated local throwaway databases for implementation testing.

---

# 30\. Pending Business Decisions

The following decisions must be confirmed before final implementation.

## 30.1 Cancellation Policy

1. What is the cancellation fee policy?
2. At which Ride statuses can Customers cancel without a fee?
3. What is the Driver arrival waiting period?
4. What is the Customer no-show fee?
5. Should Drivers receive compensation for Customer cancellations?
6. Should Driver cancellation affect Driver performance or account status?
7. Which cancellation cases require Admin approval?
8. What is the policy for emergency Ride termination?
9. What happens when a Driver and Customer both request cancellation?

## 30.2 Refund Policy

10. What is the automatic refund threshold?
11. Which refund methods are supported?
12. Are partial refunds allowed for every payment method?
13. What is the expected refund processing timeline?
14. Can Customers request refunds after a completed Ride?
15. What evidence is required for no-show disputes?
16. How are duplicate payments handled?
17. What is the process for refunds after completed settlements?

## 30.3 Financial Allocation

18. Who bears cancellation fees?
19. Who receives cancellation fees?
20. How are cancellation fees allocated between Platform, Operator, and Driver?
21. How do refunds affect Driver earnings?
22. How do refunds affect Operator revenue?
23. What happens when Driver earnings have already been paid?
24. What happens when Operator revenue has already been settled?
25. Who is responsible for chargeback losses?

## 30.4 Payment Provider

26. Which payment methods support partial refunds?
27. Which authorization release or void operations are supported?
28. What are the provider's refund status and reconciliation capabilities?
29. What is the retry policy for uncertain refund results?

## 30.5 Portugal Compliance

30. What are the applicable Portuguese legal and consumer-protection requirements?
31. What are the approved VAT and invoicing treatments?
32. What are the legal requirements for cancellation fees?
33. What are the data retention requirements for location and no-show evidence?

These decisions should be confirmed with the business team and qualified Portuguese legal/accounting advisors where applicable.

---

# 31\. Final Architecture Rules

- Part 21 owns cancellation policy, refund eligibility, and cancellation/refund orchestration.
- Part 13 remains authoritative for Ride lifecycle and status transitions.
- Part 14 remains authoritative for dispatch, RideOffer withdrawal, and Driver reservations.
- Part 15 remains authoritative for verified location and geofence evidence.
- Part 16 remains authoritative for fare calculation and pricing snapshots.
- Part 17 remains authoritative for external payment and gateway refund execution.
- Part 18 remains authoritative for wallet balances and wallet ledger postings.
- Part 19 remains authoritative for Driver earnings and payout adjustments.
- Part 20 remains authoritative for Operator revenue and settlement adjustments.
- Cancellation and refund are separate processes.
- Ride cancellation does not automatically mean a refund.
- Payment authorization release, payment refund, and wallet refund must remain distinct.
- Cancellation policies must be configurable and versioned.
- Cancellation fees must be calculated from approved policy snapshots.
- No-show handling must be evidence-based and auditable.
- Refunds must be idempotent and traceable.
- Cumulative successful refunds must never exceed the refundable amount.
- Refund reservations must be atomic.
- Uncertain payment operations must be reconciled before retrying.
- Dispatch reservations and RideOffers must be cleaned up safely.
- In-progress Ride termination must use a separate authorized workflow.
- Driver earning and Operator revenue impacts must be handled by their owning modules.
- Historical financial records must remain immutable.
- Admin actions must be permission-controlled and audited.
- Internal notes and sensitive evidence must not be exposed to unauthorized users.
- Existing codebase functionality must be audited before introducing new models or services.
- No duplicate financial ownership or independently mutable balance representation may be introduced.

---

# 32\. Related Backend Modules

This module depends on:

- Part 1: Backend Foundation
- Part 13: Ride Management
- Part 14: Ride Matching & Dispatch
- Part 15: Real-Time Location Tracking
- Part 16: Fare Calculation & Pricing
- Part 17: Payment Management
- Part 18: Wallet & Transaction Management
- Part 19: Driver Earnings & Payout
- Part 20: Operator Revenue & Settlement
- Driver Management
- Part 26 (Customer Management)
- TVDE Operator Management
- Part 28 (Notification Management)
- Part 24 (Admin Management)

**Priority:** P0 — Core Ride Lifecycle and Financial Reliability

---

# 33\. ADR Alignment (Phase 4)

**Events (ADR-004).** Part 21 publishes these events through the outbox (names from the Platform Event Catalogue §5.6): `cancellation.recorded`, `refund.requested`, `refund.approved`, `refund.succeeded`, `refund.failed`, `refund.requires_review`, `refund.cancelled`. It consumes `ride.cancelled` and `ride.completed` (Part 13), `payment.refund.succeeded` and `payment.refund.failed` (Part 17), and wallet results from Part 18. Parts 19 and 20 consume the refund events they need.

| Decision | Change in this document |
| --- | --- |
| ADR-001 | `customerId` is `Customer.id` (§12.4) |
| ADR-003 | Refund split (§2.6), mapping (§11.4), references (§12.4) |
| ADR-004 | Event names (this section) |
| ADR-005 | Customer suspension rule (§4.1) |
| ADR-007 | Parts 19 and 20 are optional event consumers (§2.8, §2.9). Part 18 and this module are P0 and Release 1 |
| ADR-013 | Refund-related ledger postings use the Part 18 ledger and its account codes |
| ADR-015 | In-progress termination is an Admin-only exceptional path (§4.1) |
