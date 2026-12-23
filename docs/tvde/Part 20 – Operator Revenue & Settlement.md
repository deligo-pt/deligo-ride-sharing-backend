# Part 20 – Operator Revenue & Settlement

# Part 20 – Operator Revenue & Settlement

**Priority:** P1 — Operator Financial Operations and Settlement (Release 2, ADR-007)

**Module:** Operator Revenue & Settlement

**Architecture Status:** Specification aligned with Parts 13–19

---

# 1\. Introduction

The Operator Revenue & Settlement module manages the financial relationship between the platform and TVDE Operators.

It is responsible for calculating Operator-related revenue, applying approved commercial agreements, maintaining Operator payable records, managing settlement eligibility, processing settlement requests, and reconciling Operator settlements.

The module must provide financial transparency between:

- Platform
- TVDE Operator
- Fleet Manager
- Driver
- Customer

Operator revenue, Driver earnings, platform revenue, customer payments, and settlement amounts are separate financial concepts.

The system must not assume:

- All customer payments belong to the platform.
- All completed ride fares are Operator revenue.
- All Driver earnings are payable by the platform.
- Operator payable and Driver payable are the same financial liability.
- A successful customer payment automatically means an Operator can be settled.
- A settlement request means that money has been transferred.

The actual financial responsibility must follow the approved commercial agreement and accounting model.

## 1.1 Module Objectives

The module must:

- Manage versioned Operator commercial agreements.
- Calculate Operator revenue using finalized financial information.
- Calculate platform commissions and applicable contractual deductions.
- Maintain Operator financial records and payable positions.
- Support Operator-specific settlement configurations.
- Generate settlement requests.
- Reserve payable amounts atomically.
- Support settlement approval workflows.
- Integrate with approved bank transfer or payout providers.
- Handle failed and uncertain settlements.
- Support refunds and financial adjustments through the appropriate modules.
- Provide Operator and Admin financial reports.
- Maintain an auditable financial history.
- Support reconciliation between internal records and external settlement providers.

## 1.2 Related Modules

This module integrates with:

- Part 1: Backend Foundation
- TVDE Operator Management
- Fleet Manager Management
- Driver Management
- Part 13: Ride Management
- Part 14: Ride Matching & Dispatch
- Part 15: Real-Time Location Tracking
- Part 16: Fare Calculation & Pricing
- Part 17: Payment Management
- Part 18: Wallet & Transaction Management
- Part 19: Driver Earnings & Payout
- Part 21: Cancellation & Refund Management
- Part 28 (Notification Management)
- Part 24 (Admin Management)

---

# 2\. Module Ownership and Architecture Boundaries

This module must have clear ownership boundaries with the other financial and operational modules.

## 2.1 Part 20 Owns

Part 20 is the authoritative owner of:

- Operator commercial agreements.
- Operator revenue calculation.
- Operator revenue records and lifecycle.
- Platform commission allocation under Operator agreements.
- Operator-specific contractual fees and deductions.
- Operator payable business records.
- Operator settlement eligibility.
- Operator settlement requests.
- Operator settlement reservations.
- Operator settlement approval workflow.
- Operator settlement processing orchestration.
- Operator settlement history.
- Operator settlement adjustments.
- Operator settlement reconciliation.
- Operator financial statements and reports.

## 2.2 Part 13 – Ride Management

Part 13 remains the authoritative owner of:

- Ride lifecycle.
- Ride completion.
- Ride cancellation.
- Ride status transitions.
- Ride assignment history.
- Final authorization of Ride state changes.

Part 20 must consume reliable Ride completion events.

Part 20 must not:

- Change Ride status.
- Mark a Ride as completed.
- Create or modify Ride assignments.
- Implement a separate Ride lifecycle.
- Assume that a Driver-reported completion is sufficient for financial finalization.

A Ride completion event must be processed idempotently.

## 2.3 Part 14 – Ride Matching & Dispatch

Part 14 owns:

- Driver availability.
- Candidate discovery.
- Matching and ranking.
- Ride offers.
- Driver reservations.
- Dispatch and authorized reassignment.

Part 20 does not own Driver dispatch eligibility or availability.

## 2.4 Part 15 – Real-Time Location Tracking

Part 15 owns:

- GPS ingestion and validation.
- Verified trip-location data.
- Location freshness.
- Location history.
- Geofence verification.
- Real-time tracking.

Part 20 must not calculate Operator revenue from raw GPS data.

It must consume finalized financial information produced using the appropriate verified trip data and Part 16 pricing result.

## 2.5 Part 16 – Fare Calculation & Pricing

Part 16 is the authoritative owner of:

- Pricing configuration.
- Fare calculation.
- Fare breakdown.
- Final fare.
- Pricing snapshots.
- Approved fare adjustments.

Part 20 must consume the finalized fare and its immutable snapshot.

Part 20 must not:

- Recalculate Ride fares.
- Implement another pricing engine.
- Calculate distance or time charges independently.
- Modify the finalized fare.
- Treat the Driver's reported fare as authoritative.

The Operator commercial agreement determines how the finalized financial amount is allocated.

It does not replace Part 16 pricing logic.

## 2.6 Part 17 – Payment Management

Part 17 owns:

- External payment gateway integration.
- Customer payment attempts.
- Payment authorization and capture, where supported.
- Payment confirmation.
- Payment webhooks.
- External payment reconciliation.
- External gateway refund execution.

Part 20 consumes authoritative payment information from Part 17.

Part 20 must not:

- Implement another customer payment gateway integration.
- Assume a frontend redirect proves successful payment.
- Treat a payment initialization response as a confirmed payment.
- Process customer card payments.
- Implement a duplicate payment reconciliation system.

Customer payment status and Operator settlement status are separate lifecycles.

A customer payment may be successful while Operator revenue is still pending validation or held for settlement.

## 2.7 Part 18 – Wallet & Transaction Management

Part 18 owns the shared wallet and transaction infrastructure, including:

- Wallet account lifecycle.
- Wallet balances.
- Wallet reservations and releases.
- Wallet transaction records.
- Shared ledger infrastructure.
- Ledger posting mechanisms.
- Wallet reconciliation.
- Wallet-specific adjustments.

Part 20 owns the Operator payable business records and settlement lifecycle.

Under ADR-013, Part 18 owns the single ledger and the chart of accounts. Part 20 posts to it through account codes.

However:

- Part 20 must not create a duplicate shared ledger.
- Part 20 must not create a second independently mutable representation of the same Operator liability.
- Part 20 must not treat an Operator payable balance as an ordinary wallet balance.
- Part 20 must not create an Operator Wallet automatically.
- Part 20 must not modify Part 18 wallet records directly outside its approved interfaces.

The exact ledger posting and liability-account mapping must be agreed with the accountant during implementation, within the Part 18 chart of accounts (ADR-013).

## 2.8 Part 19 – Driver Earnings & Payout

Part 19 owns:

- Driver earning calculation.
- Driver earning policies.
- Driver earning records.
- Driver payable business records.
- Driver payout eligibility.
- Driver payout requests.
- Driver payout processing.
- Driver payout reconciliation.
- Driver earning adjustments.

Part 20 owns Operator revenue and Operator payable.

The two modules must remain financially separate.

Part 20 may consume Driver earning summaries from Part 19 when required by the Operator commercial agreement.

It must not:

- Generate Driver earnings.
- Create duplicate Driver payable records.
- Process Driver payouts.
- Modify Driver earning balances directly.
- Assume the platform is responsible for paying Drivers.

If an Operator is legally responsible for paying its Drivers, Part 20 may provide relevant Operator financial reports using Part 19's approved information.

The actual legal and contractual payment responsibility must be confirmed before implementation.

## 2.9 Part 21 – Cancellation & Refund Management

Part 21 owns:

- Cancellation and refund policies.
- Refund eligibility.
- Refund calculation and orchestration.
- Refund-related business decisions.
- Refund allocation instructions.

Part 17 executes external payment refunds.

Part 18 handles approved wallet-related refund postings.

Part 19 applies authorized Driver earning impacts.

Part 20 applies authorized Operator revenue and payable adjustments.

Part 20 must not independently decide whether a customer is eligible for a refund.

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

## 3.1 TVDE_OPERATOR

An authorized Operator user may:

- View its Operator financial summary.
- View Operator revenue records.
- View eligible and available payable amounts.
- View settlement history.
- View deductions and adjustments.
- View settlement statements.
- View associated Driver financial summaries where authorized.
- View relevant financial reports.
- Manage permitted settlement settings.
- Manage permitted payout destination information.
- Submit settlement requests if the business enables self-service requests.

An Operator must only access financial records belonging to its own Operator entity.

## 3.2 FLEET_MANAGER

A Fleet Manager may:

- View financial information for the assigned Operator where permission is granted.
- View relevant Driver earning summaries.
- View Vehicle-related operational financial reports where applicable.
- View permitted settlement information.
- Access reports within the assigned Operator scope.

A Fleet Manager must not:

- Access another Operator's financial records.
- Approve settlements without explicit authorization.
- Modify Operator commercial agreements without authorization.
- Create unauthorized financial adjustments.
- Change settlement destinations without the required permission.

Access must be based on active Operator membership and explicit permissions.

A Fleet Manager role alone does not grant unrestricted financial access.

## 3.3 ADMIN

Authorized Admin users may:

- Monitor Operator financial activities.
- Review Operator revenue records.
- Review settlement records.
- Approve or reject settlements.
- Initiate permitted settlement operations.
- Investigate financial discrepancies.
- Review adjustment requests.
- Perform authorized financial adjustments.
- Review settlement reconciliation results.

All financial actions must be audited.

## 3.4 SUPER_ADMIN

Authorized Super Admin users may:

- Manage platform-wide financial configuration.
- Access platform-wide Operator financial reporting.
- Manage exceptional settlement permissions.
- Approve exceptional financial operations.
- Review high-level financial operations.
- Manage platform-level commercial configuration where authorized.

High-risk financial actions should support additional authorization.

## 3.5 Authorization Rules

Every financial API must enforce:

- Authentication.
- RBAC.
- Operator ownership.
- Active Operator membership where applicable.
- Explicit permission checks.
- Settlement-specific authorization.
- Financial action audit logging.

Never rely only on a client-supplied operatorId.

The server must resolve the user's authorized Operator scope from trusted identity and membership records.

---

# 4\. Operator Commercial Model

The system must support configurable commercial relationships between the platform and TVDE Operators.

Potential commercial models include:

- Commission-based model.
- Fixed service fee model.
- Percentage-based revenue sharing.
- Hybrid model.
- Contract-specific commercial arrangements.

The actual commercial model must be confirmed before implementation.

The software must not assume that one commercial model applies to every Operator.

## 4.1 Potential Revenue Components

Potential Operator-related financial components include:

- Eligible Ride revenue.
- Contractually agreed Operator share.
- Additional approved revenue.
- Incentives or bonuses.
- Approved commercial credits.
- Financial adjustments.

Potential deductions include:

- Platform commission.
- Contractually agreed service fees.
- Approved penalties or deductions.
- Refund-related adjustments.
- Chargeback-related adjustments.
- Other authorized contractual adjustments.

The system must not automatically treat the complete customer fare as Operator revenue.

## 4.2 Financial Concepts

The system must distinguish:

| Concept | Meaning |
| --- | --- |
| Customer Fare | Final amount calculated for the customer under Part 16 |
| Customer Payment | Amount collected or processed through Part 17 |
| Driver Gross Earnings | Gross Driver earning calculated by Part 19 |
| Driver Net Earnings | Driver earning after applicable deductions |
| Platform Commission | Platform compensation under the approved commercial agreement |
| Operator Revenue | Revenue allocated to the Operator under its agreement |
| Operator Payable | Amount owed to the Operator under the approved accounting model |
| Driver Payable | Amount owed to a Driver, owned by Part 19 |
| Operator Settlement | Transfer of an approved Operator payable amount |
| Platform Revenue | Platform's recognized revenue under the approved accounting model |

These concepts must not be represented by one generic balance.

## 4.3 Illustrative Example

The following example demonstrates a possible revenue-sharing arrangement only.

| Component | Amount |
| --- | ---: |
| Eligible Ride revenue | €30.00 |
| Driver earning | €20.00 |
| Platform commission | €3.00 |
| Operator share | €7.00 |

These values are illustrative and do not represent an approved commercial or accounting policy.

The actual allocation must follow the applicable agreement and accounting rules.

---

# 5\. Operator Commercial Agreement

The system must support configurable and versioned Operator Commercial Agreements.

A commercial agreement defines the financial relationship between the platform and an Operator.

## 5.1 Suggested Model

### OperatorCommercialAgreement

Suggested fields:

- id
- operatorId
- agreementName
- agreementType
- revenueModel
- platformCommissionType
- platformCommissionValue
- operatorShareType
- operatorShareValue
- fixedServiceFee
- applicableRideTypes
- currency
- effectiveFrom
- effectiveUntil
- agreementStatus
- version
- createdBy
- approvedBy
- updatedBy
- createdAt
- updatedAt

Exact fields must be reconciled with existing Prisma models and financial architecture before implementation.

## 5.2 Agreement Types

Potential agreement types:

- COMMISSION_BASED
- FIXED_FEE
- REVENUE_SHARE
- HYBRID
- CUSTOM

These are proposed values and must be finalized with the business.

## 5.3 Agreement Statuses

Suggested statuses:

- DRAFT
- PENDING_APPROVAL
- ACTIVE
- EXPIRED
- SUSPENDED
- TERMINATED

## 5.4 Agreement Rules

The system must:

- Support multiple agreement versions.
- Prevent overlapping active agreements where not explicitly allowed.
- Validate effective dates.
- Require approval before activation where configured.
- Preserve historical agreements.
- Record who created, approved, suspended, or terminated an agreement.
- Store the agreement version used for each financial calculation.
- Preserve an immutable agreement snapshot in finalized revenue records.

Changing an agreement must not automatically recalculate previously finalized financial records.

A new agreement version should apply only according to its approved effective date and business rules.

---

# 6\. Operator Revenue Calculation

Operator revenue must be calculated using:

1. The finalized financial information from Part 16.
2. The applicable Operator Commercial Agreement.
3. Relevant Driver earning information from Part 19, where required.
4. Authoritative payment information from Part 17.
5. Approved adjustments and financial policies.

## 6.1 Calculation Inputs

Potential inputs:

- Ride ID.
- Operator ID.
- Driver ID.
- Finalized fare.
- Fare breakdown.
- Pricing snapshot.
- Customer payment state.
- Driver earning snapshot.
- Commercial agreement version.
- Applicable fees.
- Approved incentives.
- Approved deductions.
- Refund and chargeback instructions.
- Applicable tax configuration, once approved.

## 6.2 Calculation Rules

The calculation service must:

- Use finalized financial records.
- Apply the correct commercial agreement.
- Validate the agreement's effective period.
- Use immutable source snapshots.
- Store a complete calculation breakdown.
- Record the applicable agreement version.
- Use integer minor units or exact decimal arithmetic.
- Prevent duplicate revenue generation.
- Preserve historical calculations.
- Support separate adjustment transactions.
- Avoid recalculating historical revenue when policies change.

Never use floating-point arithmetic for financial amounts.

## 6.3 Revenue Calculation Responsibilities

Part 20 calculates the Operator's contractual allocation.

It must not independently calculate:

- Customer fare.
- Driver earning.
- Customer payment amount.
- External gateway fees unless the approved agreement explicitly requires them and authoritative data is available.
- VAT without approved tax rules.

## 6.4 Missing or Invalid Inputs

If the final fare, payment information, Driver earning information, or commercial agreement is missing or inconsistent:

- Do not generate a finalized Operator revenue record.
- Record the processing failure.
- Preserve the source references.
- Mark the financial processing item for investigation.
- Retry only when the missing information becomes available and the retry is safe.

Do not silently substitute zero values or default commercial rates.

---

# 7\. Operator Revenue Generation Workflow

Operator revenue generation must be event-driven and retry-safe.

Suggested workflow:

1. Part 13 confirms Ride completion.
2. A reliable Ride completion event becomes available.
3. Part 20 consumes the event.
4. Part 16 provides the finalized fare and pricing snapshot.
5. Part 17 provides authoritative payment information.
6. Part 19 provides the relevant Driver earning information where required.
7. The associated Operator is resolved using authoritative Ride and Driver association records.
8. The applicable Operator Commercial Agreement is resolved.
9. Part 20 validates the financial inputs.
10. Operator revenue is calculated.
11. Platform commission and other contractual components are calculated.
12. A revenue calculation snapshot is stored.
13. Appropriate Operator financial records and ledger postings are created.
14. Revenue lifecycle status is updated.
15. Reporting data is updated or made available through financial queries.
16. Relevant notifications are generated asynchronously.

## 7.1 Idempotency

A Ride must not generate duplicate Operator revenue because of:

- Duplicate Ride completion events.
- Background job retries.
- Outbox redelivery.
- Concurrent workers.
- Manual reconciliation.
- Provider webhook duplication.

Use a stable business idempotency key.

For example:

`operator-revenue:{rideId}:{operatorId}:{agreementVersion}`

The exact key must account for the possibility of approved multiple financial allocations for a Ride.

Enforce database-level uniqueness where appropriate.

## 7.2 Transactional Reliability

Financial record creation and required ledger postings must be transactionally consistent.

Where events must be published after financial processing, use the existing reliable event/outbox infrastructure.

Do not mark an event as successfully published before the actual transport operation has completed.

Failed or exhausted outbox events must remain recoverable through an approved retry and recovery mechanism.

## 7.3 Revenue Recognition

The exact point at which Operator revenue becomes:

- Calculated.
- Confirmed.
- Recognized.
- Payable.
- Available for settlement.

must be confirmed with the business and qualified accounting advisors.

The implementation must not assume that Ride completion, customer payment confirmation, or settlement eligibility automatically determines accounting revenue recognition.

---

# 8\. Operator Revenue Lifecycle

Suggested revenue statuses:

- PENDING
- PROCESSING
- CONFIRMED
- AVAILABLE_FOR_SETTLEMENT
- ON_HOLD
- PARTIALLY_SETTLED
- SETTLED
- REVERSED
- ADJUSTED

## 8.1 Status Definitions

**PENDING**

Revenue has been generated but requires additional validation.

**PROCESSING**

Financial validation, payment reconciliation, or allocation processing is ongoing.

**CONFIRMED**

Revenue calculation and required financial validations have been completed.

**AVAILABLE_FOR_SETTLEMENT**

The amount is eligible for settlement under the approved commercial and financial rules.

**ON_HOLD**

Revenue is temporarily restricted because of a financial, contractual, compliance, dispute, or operational reason.

**PARTIALLY_SETTLED**

Part of the revenue has been included in a completed settlement.

**SETTLED**

The relevant amount has been fully settled.

**REVERSED**

A previously recorded financial allocation has been reversed through a compensating transaction.

**ADJUSTED**

A separate authorized adjustment has been applied while preserving the original record.

## 8.2 Lifecycle Rules

- Financial records must not be deleted to represent a reversal.
- Historical calculations must remain immutable.
- Settlement must not overwrite the original revenue record.
- Partial settlement must be represented accurately.
- A settlement failure must not automatically reverse the underlying revenue.
- Holds and releases must be traceable.
- Invalid status transitions must be rejected.

A finalized financial record should be corrected through a compensating transaction or approved adjustment, not by silently changing its original values.

---

# 9\. Operator Payable Management

Part 20 must maintain an authoritative business-level financial position for each Operator.

Operator payable represents the amount owed to an Operator under the approved commercial and accounting model.

## 9.1 Balance Categories

Suggested categories:

- Pending Revenue
- Confirmed Revenue
- Available for Settlement
- On-Hold Amount
- Reserved for Settlement
- Processing Settlement
- Settled Amount
- Adjustments
- Reversed Amount
- Outstanding Balance

These categories must be derived from authoritative financial records.

## 9.2 Conceptual Formula

A conceptual calculation may be:

`Operator Payable = Eligible Operator Revenue - Authorized Deductions - Settled Amounts - Active Settlement Reservations`

The exact formula depends on the approved commercial and accounting model.

The implementation must define whether pending or confirmed amounts are included in the payable balance.

## 9.3 Balance Management Rules

- No direct balance editing.
- All financial movements must be traceable.
- Ledger postings must use the approved shared ledger infrastructure.
- Settlement reservations must be atomic.
- Duplicate settlements must be prevented.
- Historical financial records must remain immutable.
- Balance reconciliation must be supported.
- Adjustments must have an authorized reason and audit history.

A cached balance may be used for performance, but it must be reconcilable against authoritative financial transactions.

## 9.4 Operator Payable vs Driver Payable

Operator payable and Driver payable must remain separate.

Part 20 owns Operator payable business records.

Part 19 owns Driver payable business records.

The system must not:

- Deduct Driver payable from Operator payable automatically without an approved accounting rule.
- Create a second Driver payable balance in Part 20.
- Assume the Operator's share is the amount remaining after Driver payout unless the commercial agreement explicitly defines that calculation.
- Treat Operator settlement as Driver payout.

The actual relationship between Operator and Driver liabilities must be established by the approved commercial model.

---

# 10\. Settlement Configuration

The system must support Operator-specific settlement configuration.

## 10.1 Settlement Frequency

Potential schedules:

- DAILY
- WEEKLY
- BIWEEKLY
- MONTHLY
- ON_DEMAND
- CONTRACT_SPECIFIC

The actual schedule must be confirmed with the business.

## 10.2 Suggested Configuration Model

### OperatorSettlementConfiguration

Suggested fields:

- id
- operatorId
- settlementFrequency
- settlementDay
- minimumSettlementAmount
- currency
- automaticSettlement
- approvalRequired
- effectiveFrom
- effectiveUntil
- isActive
- createdBy
- updatedBy
- createdAt
- updatedAt

## 10.3 Configuration Rules

- Each Operator may have a different settlement schedule.
- Configuration changes must be audited.
- Historical settlement records must preserve the configuration snapshot used.
- Changes must follow effective dates.
- Settlement configuration must not override an existing active reservation.
- Automatic settlement must only run when explicitly enabled and approved.

---

# 11\. Settlement Eligibility

Before creating a settlement, the system must validate:

- Operator exists.
- Operator financial account is valid.
- Operator is eligible for settlement under the approved business rules.
- Applicable commercial agreement is valid where required.
- Settlement destination is verified.
- Available payable balance is sufficient.
- Minimum settlement threshold is satisfied.
- No applicable financial hold exists.
- No conflicting settlement reservation exists.
- Required reconciliation checks have passed.
- Required approval workflow is satisfied.

## 11.1 Operator Status vs Financial Eligibility

Operator licence and operational status must be treated separately from financial settlement eligibility.

For example, a suspended Operator may have outstanding payable amounts.

The system must not automatically erase or confiscate these amounts.

A suspended or deactivated Operator may require:

- A temporary settlement hold.
- Additional review.
- A restricted settlement workflow.
- A final settlement process.

The exact treatment must follow approved legal and contractual rules.

## 11.2 Financial Holds

A financial hold must record:

- Operator ID.
- Hold reason.
- Hold amount or affected financial scope.
- Hold type.
- Created by.
- Approved by, where required.
- Created at.
- Released by.
- Released at.
- Release reason.

A hold must not modify or delete the underlying revenue record.

---

# 12\. Settlement Workflow

Suggested settlement workflow:

1. Settlement period closes or an authorized user submits a request.
2. System identifies eligible Operator revenue.
3. Pending refunds and approved financial adjustments are considered.
4. Existing settlement reservations are excluded.
5. Payable amount is calculated.
6. Settlement calculation snapshot is generated.
7. Settlement request is created.
8. Payable amount is reserved atomically.
9. Settlement enters the approval workflow, if required.
10. Authorized user approves or rejects the settlement.
11. Approved settlement is submitted for processing.
12. Transfer is initiated through the approved provider or financial process.
13. Provider response or webhook is processed.
14. Settlement status is updated.
15. Financial ledger postings are finalized according to the confirmed transfer result.
16. Operator is notified.
17. Reconciliation records are updated.

The system must preserve the complete settlement calculation snapshot.

## 12.1 Settlement Reservation

A reservation prevents the same Operator payable amount from being used by multiple settlement requests.

Reservation creation must be atomic.

The system must prevent:

- Two concurrent settlement requests reserving the same payable amount.
- A settlement exceeding available payable.
- Duplicate settlement processing.
- Unauthorized reservation release.

Reservation release must happen only after a confirmed cancellation, rejection, or transfer failure according to the approved workflow.

An uncertain transfer must retain its reservation until the actual transfer state is established.

---

# 13\. Settlement Status Lifecycle

Suggested statuses:

- DRAFT
- PENDING_REVIEW
- APPROVED
- PROCESSING
- SUCCEEDED
- FAILED
- REJECTED
- CANCELLED
- REQUIRES_REVIEW

## 13.1 Status Definitions

**DRAFT**

Settlement calculation has been prepared but has not entered the approval workflow.

**PENDING_REVIEW**

Settlement requires approval or review.

**APPROVED**

Settlement has been authorized for processing.

**PROCESSING**

The transfer request has been submitted or is being processed.

**SUCCEEDED**

The transfer has been confirmed as successful by an authoritative source.

**FAILED**

The transfer has been confirmed as failed.

**REJECTED**

The settlement request was rejected before successful processing.

**CANCELLED**

The settlement was cancelled through an authorized workflow.

**REQUIRES_REVIEW**

The actual transfer outcome is uncertain or a discrepancy requires investigation.

## 13.2 Transition Rules

Status transitions must be validated.

Examples:

- DRAFT → PENDING_REVIEW
- DRAFT → CANCELLED
- PENDING_REVIEW → APPROVED
- PENDING_REVIEW → REJECTED
- PENDING_REVIEW → CANCELLED
- APPROVED → PROCESSING
- APPROVED → CANCELLED
- PROCESSING → SUCCEEDED
- PROCESSING → FAILED
- PROCESSING → REQUIRES_REVIEW
- REQUIRES_REVIEW → SUCCEEDED
- REQUIRES_REVIEW → FAILED

The exact transition table must be finalized during implementation.

A network timeout must not automatically mark a settlement as FAILED.

The system must reconcile the actual transfer status before another transfer is initiated.

---

# 14\. Settlement Approval

The platform may support:

- Automatic settlement.
- Admin approval.
- Super Admin approval.
- Threshold-based approval.
- Contract-specific approval.

## 14.1 Approval Rules

- Approval permissions must be configurable.
- An Operator cannot approve its own settlement if independent platform approval is required.
- Fleet Manager cannot approve settlements unless explicitly authorized.
- Admin financial actions must be audited.
- High-value settlements may require additional authorization.
- The same user should not bypass configured separation-of-duties rules.
- Approval must be bound to the exact settlement calculation snapshot.
- Material changes to a settlement after approval must invalidate the previous approval and require reapproval.

Whether Operator self-service settlement requests are permitted is a business decision.

---

# 15\. Operator Settlement Destination Management

The system should support secure management of Operator bank account information.

## 15.1 Suggested Information

- Account holder name.
- Legal entity name.
- Bank name.
- IBAN.
- BIC/SWIFT, where applicable.
- Provider account reference.
- Verification status.
- Verification date.
- Default destination indicator.

## 15.2 Suggested Model

### OperatorSettlementDestination

Suggested fields:

- id
- operatorId
- destinationType
- accountHolderName
- encryptedAccountDetails
- maskedAccountDetails
- providerAccountReference
- verificationStatus
- verifiedAt
- isDefault
- createdBy
- updatedBy
- createdAt
- updatedAt

## 15.3 Destination Statuses

- PENDING_VERIFICATION
- VERIFIED
- REJECTED
- SUSPENDED
- DEACTIVATED

## 15.4 Security Requirements

- Verify account ownership where required.
- Encrypt sensitive account information.
- Mask financial information in API responses and UI.
- Maintain destination change history.
- Restrict access to authorized users.
- Require additional verification for sensitive changes where appropriate.
- Prevent destination changes from silently modifying already approved settlements.
- Preserve the destination snapshot used by each settlement.

A settlement must use the verified destination associated with its approved snapshot.

---

# 16\. Settlement Processing

Settlement processing must use a dedicated financial transfer service or an approved provider integration.

The implementation must first verify the capabilities of the selected provider.

Do not assume that an existing customer payment provider supports Operator payouts.

## 16.1 Processing Steps

1. Validate the approved settlement.
2. Confirm the settlement reservation.
3. Validate the payout destination snapshot.
4. Create a settlement attempt.
5. Generate or reuse a stable provider idempotency key where supported.
6. Initiate the transfer.
7. Store the provider reference.
8. Process provider response or webhook.
9. Update settlement status.
10. Finalize the appropriate financial ledger postings.
11. Reconcile the settlement.
12. Notify the Operator.

## 16.2 Provider Integration

The provider adapter should expose only capabilities that have been verified.

Potential capabilities:

- Create transfer.
- Query transfer status.
- Receive transfer status webhook.
- Support idempotency.
- Return provider transaction reference.
- Support cancellation where available.
- Support transfer reconciliation.

If a provider does not support a capability, the system must use an explicitly approved alternative process.

## 16.3 Provider Independence

The module should avoid coupling business logic directly to one bank or payment provider.

A provider-independent adapter may be used when the selected provider's actual capabilities are understood.

Do not build speculative provider functionality before the business selects a provider.

---

# 17\. Failed and Uncertain Settlement Handling

Possible failure reasons:

- Invalid IBAN.
- Incorrect account holder information.
- Bank rejection.
- Provider failure.
- Compliance restriction.
- Network timeout.
- Insufficient provider funds.
- Provider-side processing error.
- Unknown transfer status.
- Other transfer errors.

## 17.1 Confirmed Failure

When a transfer is confirmed as failed:

- Record the failure reason.
- Preserve the provider response.
- Update the settlement attempt.
- Update settlement status.
- Release the reservation through the approved process.
- Restore the Operator's payable availability through appropriate ledger entries.
- Notify authorized users.
- Allow retry when permitted.

The original failed settlement record must never be deleted or overwritten.

A retry should create a new settlement attempt or a new settlement request according to the approved retry policy.

## 17.2 Uncertain Transfer

When the provider response is uncertain:

- Do not mark the settlement as FAILED.
- Do not release the reserved amount.
- Do not immediately create another transfer.
- Set settlement to REQUIRES_REVIEW where appropriate.
- Query the provider for the authoritative transfer state.
- Reconcile using the provider reference and idempotency key.
- Escalate unresolved discrepancies for manual investigation.

Never assume a timeout means that the bank transfer did not happen.

## 17.3 Settlement Attempt History

Every processing attempt must preserve:

- Attempt number.
- Provider name.
- Provider reference.
- Idempotency key.
- Request timestamp.
- Response timestamp.
- Response status.
- Failure reason.
- Sanitized provider response.
- Reconciliation result.

Sensitive information must not be stored in unredacted logs.

---

# 18\. Refund and Chargeback Integration

Refunds and chargebacks may affect Operator revenue and payable balances.

Part 21 owns refund policy and orchestration.

Part 17 executes external payment refunds.

Part 18 handles approved wallet refund postings.

Part 19 applies authorized Driver earning impacts.

Part 20 applies authorized Operator financial impacts.

## 18.1 Refund Integration Rules

Part 20 must:

- Receive an authoritative refund or adjustment instruction.
- Link the instruction to the original Ride and payment.
- Identify the relevant Operator financial allocation.
- Validate the instruction and its idempotency key.
- Apply only contractually and legally permitted adjustments.
- Record the adjustment separately.
- Preserve the original revenue record.
- Recalculate future settlement eligibility where applicable.
- Maintain a complete audit trail.

## 18.2 Chargeback Integration

Chargebacks must be handled using authoritative payment and dispute information.

The system must distinguish:

- Chargeback opened.
- Chargeback under review.
- Chargeback won.
- Chargeback lost.
- Chargeback reversed.
- Final financial allocation.

Do not apply a permanent Operator deduction merely because a chargeback was opened.

The financial impact must follow the approved commercial agreement and accounting policy.

## 18.3 No Automatic Deduction

A refund or chargeback must not automatically deduct money from an Operator without an approved commercial and legal basis.

If the Operator payable has already been settled, the system must record an approved outstanding adjustment or other authorized financial treatment rather than silently changing a completed settlement.

---

# 19\. Driver Earnings Integration

Operator Revenue & Settlement must integrate with Part 19 – Driver Earnings & Payout.

The system must distinguish:

- Driver gross earnings.
- Driver net earnings.
- Driver payable.
- Driver payout.
- Operator revenue.
- Operator payable.
- Platform commission.
- Operator settlement.

## 19.1 Integration Rules

Part 20 may consume:

- Driver earning summaries.
- Driver earning calculation snapshots.
- Driver earning status.
- Relevant Driver earning adjustments.
- Relevant payout status where explicitly required.

Part 20 must not create or maintain a duplicate Driver payable balance.

## 19.2 Driver Payment Responsibility

The platform must not assume that it is legally responsible for paying Drivers.

Possible arrangements include:

- Platform pays Drivers.
- Operator pays Drivers.
- Another approved contractual arrangement.

If the Operator is responsible for paying Drivers, Part 20 may provide relevant Driver financial summaries for Operator reporting.

The actual payout process remains subject to the agreed ownership and Part 19 responsibilities.

The legal and contractual payment responsibility must be confirmed before implementation.

## 19.3 Driver Changes Operator

When a Driver changes Operator:

- Historical Driver earnings must remain associated with their original financial context.
- Existing Operator revenue records must not be reassigned automatically.
- Outstanding liabilities must remain traceable.
- Any transfer or adjustment of financial responsibility must follow an approved business rule.
- Historical settlements must remain unchanged.

The exact treatment must be confirmed with the business and accounting team.

---

# 20\. Data Models

The following models are conceptual suggestions.

Before implementation, audit existing Prisma models, financial services, and ledger structures.

Reuse existing models where possible.

Do not create duplicate financial records or balances.

## 20.1 OperatorCommercialAgreement

Suggested fields:

- id
- operatorId
- agreementName
- agreementType
- revenueModel
- platformCommissionType
- platformCommissionValue
- operatorShareType
- operatorShareValue
- fixedServiceFee
- applicableRideTypes
- currency
- effectiveFrom
- effectiveUntil
- agreementStatus
- version
- createdBy
- approvedBy
- createdAt
- updatedAt

## 20.2 OperatorRevenue

Suggested fields:

- id
- operatorId
- rideId
- paymentId
- driverId
- grossEligibleAmount
- driverEarningAmount
- platformCommission
- operatorRevenue
- deductions
- adjustments
- currency
- revenueStatus
- commercialAgreementId
- agreementVersion
- agreementSnapshot
- fareSnapshot
- driverEarningSnapshot
- calculationBreakdown
- calculatedAt
- confirmedAt
- createdAt
- updatedAt

Requirements:

- Unique business reference for the relevant Ride and Operator allocation.
- Immutable finalized calculation snapshot.
- Idempotent creation.
- Explicit status transitions.

The exact unique key depends on whether the business permits multiple Operator allocations for one Ride.

## 20.3 OperatorPayableTransaction

Suggested fields:

- id
- operatorId
- operatorRevenueId
- transactionType
- direction
- amount
- currency
- referenceType
- referenceId
- description
- idempotencyKey
- createdAt

This model represents the Operator payable business transaction history.

It must not duplicate the shared ledger infrastructure from Part 18.

If the existing shared ledger already provides the required authoritative transaction representation, reuse it and retain only the necessary Operator-specific references.

## 20.4 OperatorSettlement

Suggested fields:

- id
- operatorId
- settlementReference
- settlementPeriodStart
- settlementPeriodEnd
- grossRevenue
- platformCommission
- deductions
- adjustments
- previousOutstandingBalance
- settlementAmount
- currency
- settlementStatus
- payoutDestinationId
- destinationSnapshot
- calculationSnapshot
- providerReference
- idempotencyKey
- requestedAt
- approvedAt
- processedAt
- completedAt
- createdAt
- updatedAt

Requirements:

- Immutable calculation snapshot after approval.
- Stable settlement reference.
- Unique idempotency protection.
- Auditable status lifecycle.

## 20.5 OperatorSettlementAdjustment

Suggested fields:

- id
- operatorId
- settlementId
- operatorRevenueId
- adjustmentType
- amount
- currency
- reason
- description
- reference
- createdBy
- approvedBy
- createdAt

Adjustments must be separately recorded and must not overwrite original revenue or settlement records.

## 20.6 OperatorSettlementDestination

Suggested fields:

- id
- operatorId
- destinationType
- accountHolderName
- encryptedAccountDetails
- maskedAccountDetails
- providerAccountReference
- verificationStatus
- verifiedAt
- isDefault
- createdBy
- updatedBy
- createdAt
- updatedAt

## 20.7 OperatorSettlementHistory

Suggested fields:

- id
- settlementId
- action
- previousStatus
- newStatus
- actorId
- actorRole
- reason
- metadata
- createdAt

History must be append-only.

## 20.8 OperatorSettlementAttempt

Suggested fields:

- id
- settlementId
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

Each transfer attempt must remain traceable.

## 20.9 OperatorFinancialHold

Suggested fields:

- id
- operatorId
- holdType
- amount
- currency
- reason
- status
- referenceType
- referenceId
- createdBy
- approvedBy
- releasedBy
- releaseReason
- createdAt
- releasedAt

The exact hold model should be reconciled with existing financial and compliance models.

---

# 21\. API Endpoints

The following endpoints are proposed.

Before implementation, check existing route conventions and avoid duplicating existing financial endpoints.

## 21.1 Operator Financial APIs

- GET `/operator/finance/summary`
- GET `/operator/finance/revenue`
- GET `/operator/finance/revenue/:revenueId`
- GET `/operator/finance/settlements`
- GET `/operator/finance/settlements/:settlementId`
- GET `/operator/finance/adjustments`
- GET `/operator/finance/reports`
- GET `/operator/finance/destinations`
- POST `/operator/finance/destinations`
- PATCH `/operator/finance/destinations/:destinationId`
- POST `/operator/finance/settlements`
- POST `/operator/finance/settlements/:settlementId/cancel`

The settlement creation and cancellation endpoints must only be enabled if the business permits Operator self-service.

## 21.2 Fleet Manager APIs

Potential endpoints:

- GET `/fleet/finance/summary`
- GET `/fleet/finance/revenue`
- GET `/fleet/finance/driver-earnings`
- GET `/fleet/finance/settlements`
- GET `/fleet/finance/reports`

All endpoints must enforce active Operator membership and explicit financial permissions.

## 21.3 Admin APIs

- GET `/admin/operators/finance`
- GET `/admin/operators/:operatorId/finance`
- GET `/admin/operator-revenue`
- GET `/admin/operator-revenue/:revenueId`
- GET `/admin/operator-settlements`
- GET `/admin/operator-settlements/:settlementId`
- POST `/admin/operator-settlements/:settlementId/approve`
- POST `/admin/operator-settlements/:settlementId/reject`
- POST `/admin/operator-settlements/:settlementId/retry`
- POST `/admin/operators/:operatorId/finance/adjustments`
- POST `/admin/operators/:operatorId/finance/holds`
- POST `/admin/operators/:operatorId/finance/holds/:holdId/release`

All write operations must require explicit financial authorization and audit logging.

## 21.4 Internal APIs and Events

Potential internal operations:

- POST `/internal/operator-revenue/process`
- POST `/internal/operator-settlements/:settlementId/process`
- POST `/internal/operator-settlements/:settlementId/reconcile`

These routes must not be exposed as unrestricted public endpoints.

Prefer internal service calls or authenticated event consumers where appropriate.

## 21.5 Webhooks

Potential endpoint:

- POST `/webhooks/operator-settlements/status`

Requirements:

- Verify provider signature.
- Validate provider identity.
- Prevent replay attacks.
- Enforce webhook idempotency.
- Store sanitized webhook data.
- Reconcile out-of-order events.
- Never trust client-supplied settlement status.

---

# 22\. Operator Financial Reports

The system should provide financial reports for Operators.

Suggested reports:

- Daily revenue.
- Weekly revenue.
- Monthly revenue.
- Ride-based revenue.
- Driver-based earning summaries.
- Platform commission.
- Operator payable balance.
- Available settlement amount.
- Reserved settlement amount.
- Settlement history.
- Pending settlements.
- Failed settlements.
- Refund adjustments.
- Chargeback adjustments.
- Financial holds.
- Outstanding liabilities.

## 22.1 Filtering

Support filtering by:

- Date range.
- Driver.
- Ride.
- Revenue status.
- Settlement status.
- Agreement.
- Currency.
- Financial transaction type.

## 22.2 Fleet Manager Reporting

Fleet Managers may view reports only within their assigned Operator and granted permissions.

Sensitive financial details must be restricted according to the permission model.

## 22.3 Financial Statements

Operator statements should clearly distinguish:

- Opening balance.
- New Operator revenue.
- Platform commission.
- Contractual deductions.
- Approved adjustments.
- Settlement reservations.
- Completed settlements.
- Closing balance.
- Outstanding payable.

Reports must be derived from authoritative financial records.

Cached reporting data must be reconcilable.

---

# 23\. Accounting, VAT and Compliance Considerations

The financial system must support the approved accounting model without hardcoding unverified assumptions.

The following decisions require confirmation:

- Who legally owns the customer fare?
- Is the platform acting as an agent, marketplace, or principal?
- Who invoices the customer?
- Who invoices the platform?
- Who is responsible for Driver payments?
- How is platform commission recognized?
- How is Operator revenue recognized?
- When does an Operator payable become a liability?
- How should VAT apply to each component?
- How are refunds and chargebacks allocated?
- What is the accounting treatment of outstanding Operator payables?
- What is the treatment of financial holds?
- How should settlement fees be allocated?

## 23.1 Portugal-Specific Requirements

The implementation must be reviewed against applicable Portuguese and EU requirements.

The software must not independently determine:

- VAT rates.
- VAT ownership.
- Invoice issuer.
- Revenue recognition.
- Legal payment responsibility.
- Tax reporting treatment.
- Whether an Operator or platform is the principal.

VAT must not be calculated or allocated based only on software assumptions.

Qualified Portuguese accounting and legal advice is required.

## 23.2 Financial Separation

The system must preserve separate financial components so that the approved accounting model can be applied correctly.

Do not combine:

- Customer payment.
- Platform revenue.
- Operator revenue.
- Driver earnings.
- Operator payable.
- Driver payable.
- Settlement transfer.

The accounting design must map these components to the approved chart of accounts and ledger structure.

---

# 24\. Background Jobs

Suggested background jobs:

- Process pending Operator revenue events.
- Retry recoverable revenue processing failures.
- Finalize eligible revenue.
- Generate settlement periods.
- Calculate settlement amounts.
- Generate settlement requests.
- Process approved settlements.
- Reconcile pending settlements.
- Investigate uncertain transfers.
- Detect stale settlement reservations.
- Detect inconsistent Operator payable records.
- Generate periodic financial reports.
- Notify Operators about settlement updates.

## 24.1 Job Requirements

All jobs must be:

- Idempotent.
- Retry-safe.
- Observable.
- Auditable.
- Safe under concurrent execution.

A job must not assume that a previous worker failed simply because its lease expired.

Before retrying an external transfer, verify the previous attempt's actual state.

## 24.2 Stale Reservation Recovery

A stale reservation must not be released solely because it is old.

The recovery process must first determine:

- Whether a transfer was initiated.
- Whether the provider has a known transaction reference.
- Whether the transfer is still processing.
- Whether the transfer succeeded.
- Whether the transfer definitively failed.

Only confirmed safe conditions may release the reservation.

---

# 25\. Notifications

Notify authorized Operator users about:

- New revenue records.
- Revenue becoming available for settlement.
- Settlement period closing.
- Settlement request generated.
- Settlement approval.
- Settlement rejection.
- Settlement processing.
- Settlement completed.
- Settlement failed.
- Settlement requiring review.
- Financial adjustments.
- Financial holds.
- Settlement destination verification changes.

Notify Admin users about:

- Settlement failures.
- Uncertain transfers.
- Reconciliation discrepancies.
- Unexpected payable changes.
- Failed revenue processing.
- Stale settlement reservations.
- Unauthorized financial actions.

Notification failure must not affect financial transaction processing.

Notifications must not expose sensitive bank details or restricted financial information.

---

# 26\. Security and Compliance

Requirements:

- Enforce RBAC.
- Enforce Operator resource ownership.
- Validate active Operator membership.
- Restrict financial access to authorized users.
- Encrypt sensitive bank account details.
- Mask financial information.
- Verify settlement provider webhooks.
- Prevent duplicate settlements.
- Maintain immutable financial records.
- Audit all financial administrative actions.
- Apply GDPR data minimization.
- Apply appropriate financial record retention.
- Protect internal endpoints.
- Validate all monetary inputs.
- Prevent unauthorized settlement destination changes.
- Apply separation-of-duties rules where required.

Never expose:

- Full IBAN unnecessarily.
- Provider credentials.
- Sensitive provider responses.
- Internal financial notes to unauthorized users.
- Another Operator's financial records.

---

# 27\. Concurrency and Reliability

The system must safely handle:

- Multiple settlement requests.
- Concurrent Admin approvals.
- Duplicate settlement jobs.
- Duplicate Ride completion events.
- Duplicate provider webhooks.
- Out-of-order provider events.
- Payment provider timeouts.
- Bank transfer timeouts.
- Failed background jobs.
- Concurrent revenue adjustments.
- Settlement reservation conflicts.
- Concurrent destination changes.
- Concurrent Operator agreement updates.

Use:

- Database transactions.
- Unique constraints.
- Idempotency keys.
- Atomic payable balance reservation.
- Transactional outbox where appropriate.
- Retry-safe background processing.
- Provider status reconciliation.
- Append-only financial history.
- Explicit settlement state transitions.

## 27.1 Financial Consistency

The following operations must be atomic where they affect the same financial state:

- Revenue record creation and required financial posting.
- Settlement reservation and settlement creation.
- Settlement approval and approval history.
- Confirmed settlement completion and financial posting.
- Confirmed settlement failure and reservation release.
- Financial adjustment and corresponding ledger posting.

Do not allow a settlement to become SUCCEEDED while its required financial posting remains silently incomplete.

If a cross-system operation cannot be atomic, use a reliable state machine and reconciliation process.

## 27.2 Outbox Reliability

Financial events must use the existing reliable event/outbox infrastructure where appropriate.

The implementation must:

- Publish only after successful transport.
- Preserve failed events.
- Support retry and recovery.
- Prevent permanently abandoned failed records.
- Track attempts and error details.
- Avoid duplicate financial processing through idempotency.

---

# 28\. Testing Requirements

All tests must use:

- An isolated local throwaway PostgreSQL database.
- Local Redis where required.
- Mocked external providers.
- Mocked bank transfer responses.
- Deterministic test fixtures.

Never use hosted Supabase, production databases, real bank transfers, real payment credentials, or live provider calls in automated tests.

Do not expose or print `.env` values.

## 28.1 Commercial Agreement Tests

- Create a draft agreement.
- Approve an agreement.
- Activate an agreement.
- Reject an agreement.
- Suspend an agreement.
- Expire an agreement.
- Agreement effective-date validation.
- Overlapping agreement validation.
- Agreement version history.
- Agreement changes do not modify historical revenue.
- Unauthorized agreement modification.

## 28.2 Revenue Calculation Tests

- Completed Ride generates Operator revenue.
- Correct Operator is resolved.
- Correct commercial agreement is applied.
- Correct commission calculation.
- Correct Operator share calculation.
- Multiple agreement versions.
- Agreement changes do not modify historical records.
- Duplicate Ride completion event.
- Concurrent revenue processing.
- Refund adjustment.
- Chargeback adjustment.
- Invalid or incomplete payment record.
- Missing Driver earning information where required.
- Missing commercial agreement.
- Invalid financial input.
- Decimal-safe calculation.
- Historical snapshot immutability.

## 28.3 Payable Tests

- Pending revenue.
- Confirmed revenue.
- Available settlement amount.
- On-hold amount.
- Reserved settlement amount.
- Settlement reservation.
- Settlement reservation release.
- Settlement reversal.
- Partial settlement.
- Full settlement.
- Manual adjustment.
- Duplicate financial transaction prevention.
- Reconciliation against authoritative records.
- Operator payable and Driver payable separation.

## 28.4 Settlement Tests

- Successful settlement request.
- Insufficient payable balance.
- Below minimum threshold.
- Invalid settlement destination.
- Unverified settlement destination.
- Approval and rejection.
- Unauthorized approval.
- Successful transfer.
- Confirmed failed transfer.
- Uncertain provider response.
- Duplicate settlement request.
- Concurrent settlement requests.
- Settlement cancellation.
- Settlement reservation conflict.
- Partial settlement where supported.
- Destination changed after approval.
- Settlement retry.
- Provider status reconciliation.

## 28.5 Authorization Tests

- Operator accesses only its own financial records.
- Operator cannot access another Operator's records.
- Fleet Manager access respects Operator membership.
- Fleet Manager access respects financial permissions.
- Admin permissions are enforced.
- Super Admin permissions are enforced.
- Unauthorized users cannot approve settlements.
- Unauthorized users cannot create adjustments.
- Unauthorized users cannot change settlement destinations.
- Internal endpoints reject unauthorized access.

## 28.6 Integration Tests

- Part 13 Ride completion to Operator revenue.
- Part 16 finalized fare to Operator revenue.
- Part 17 payment status reconciliation.
- Part 19 Driver earning integration.
- Part 18 shared ledger posting.
- Part 21 refund instruction to Operator adjustment.
- Settlement processing to financial ledger.
- Failed settlement to payable reservation release.
- Provider webhook to settlement status.
- Reconciliation of uncertain transfers.
- Duplicate outbox event processing.
- Recovery after a worker failure.

## 28.7 Reliability Tests

- Duplicate background job execution.
- Concurrent settlement approval.
- Concurrent settlement creation.
- Provider timeout after transfer initiation.
- Provider webhook duplication.
- Out-of-order provider webhook.
- Worker crash after provider request.
- Worker crash after provider response but before database update.
- Stale reservation recovery.
- Failed outbox event recovery.
- Financial reconciliation after partial processing.

---

# 29\. Implementation and Codebase Audit Requirements

Before implementing this module, perform a read-only audit of the existing codebase.

Do not immediately create new models, services, routes, or ledger tables.

The audit must identify:

- Existing Operator financial models.
- Existing Operator Commercial Agreement models.
- Existing revenue calculation services.
- Existing Operator payable records.
- Existing ledger infrastructure from Part 18.
- Existing Driver payable and earning models from Part 19.
- Existing settlement or payout functionality.
- Existing payment provider integrations from Part 17.
- Existing financial adjustment services.
- Existing Ride completion events from Part 13.
- Existing final fare snapshots from Part 16.
- Existing refund events and instructions from Part 21.
- Existing outbox and background job infrastructure.
- Existing notification infrastructure.
- Existing authorization and Operator membership rules.

## 29.1 Audit Output

The audit report must classify findings as:

- Already Implemented.
- Partially Implemented.
- Missing.
- Needs Modification.
- Conflict or Duplication.
- Blocked by Business Decision.
- Blocked by Accounting or Legal Decision.

The audit must include:

- Existing file paths.
- Existing models and services.
- Reusable components.
- Missing functionality.
- Duplicate or conflicting ownership.
- Schema migration risks.
- Data integrity risks.
- Financial consistency risks.
- Recommended implementation sequence.

## 29.2 Implementation Rules

- Reuse existing code where appropriate.
- Do not duplicate Part 18 shared ledger infrastructure.
- Do not duplicate Part 19 Driver payable records.
- Do not duplicate Part 17 payment processing.
- Do not duplicate Part 16 pricing logic.
- Do not create a second Ride completion lifecycle.
- Do not introduce unapproved VAT or accounting assumptions.
- Do not modify code during the initial read-only audit.
- Do not run migrations against hosted or production databases.
- Use only isolated local throwaway databases for implementation testing.

---

# 30\. Pending Business Decisions

The following decisions must be confirmed before final implementation:

1. What is the exact commercial relationship between the platform and TVDE Operators?
2. Is the platform acting as an agent, marketplace, or principal?
3. Who legally owns the customer fare?
4. Who invoices the customer?
5. Who invoices the platform?
6. Who is legally responsible for paying the Driver?
7. What percentage or fixed fee does the platform charge Operators?
8. Does every Operator have an individual commercial agreement?
9. How is Operator revenue calculated?
10. What is the exact Operator revenue recognition point?
11. When does Operator revenue become payable?
12. What is the settlement frequency?
13. Is settlement automatic or manually approved?
14. Is there a minimum settlement amount?
15. Which bank transfer or payment provider will be used?
16. Does the selected provider support Operator payouts?
17. How are refunds and chargebacks allocated?
18. How are disputed Rides handled financially?
19. How are Driver earnings represented in Operator financial reports?
20. What happens to outstanding Operator payables when an Operator is suspended or deactivated?
21. How are VAT and invoicing obligations handled?
22. What is the treatment of delivery or service-related charges, if applicable?
23. What happens financially when a Driver changes Operator?
24. What financial reports and statements must be available to Operators?
25. What are the rules for settlement holds and exceptional releases?
26. What are the approval thresholds and separation-of-duties requirements?
27. How should provider fees be allocated?
28. What is the approved chart-of-accounts mapping for Operator revenue and payable?

These decisions must be confirmed with the business team and qualified Portuguese legal/accounting advisors.

---

# 31\. Final Architecture Rules

- Part 20 is the authoritative owner of Operator revenue and Operator settlement business logic.
- Operator revenue and Driver earnings must remain separate.
- Operator payable and Driver payable must remain separate.
- Platform commission must follow the approved commercial agreement.
- Part 16 remains the authoritative source of finalized Ride fare.
- Part 17 remains the authoritative source of customer payment status.
- Part 18 remains the owner of shared wallet and ledger infrastructure.
- Part 19 remains the owner of Driver earnings and payout.
- Part 21 remains the owner of refund policy and orchestration.
- Operator payable records must be ledger-backed or traceably integrated with the approved shared ledger.
- Settlement amounts must be reserved atomically.
- Historical revenue calculations must remain immutable.
- Refunds and chargebacks must use traceable, authorized adjustments.
- Settlement processing must be idempotent.
- Uncertain transfers must be reconciled before retrying.
- Operator financial access must respect ownership and permissions.
- Financial holds must not erase existing liabilities.
- Provider capabilities must be verified before implementation.
- VAT and accounting treatment must follow confirmed professional guidance.
- The platform must not assume it is legally responsible for paying Drivers or Operators without confirming the commercial model.
- Existing codebase functionality must be audited before introducing new models or services.
- No duplicate financial ownership or independently mutable balance representation may be introduced.

---

# 32\. Related Backend Modules

This module depends on:

- Part 1: Backend Foundation
- TVDE Operator Management
- Fleet Manager Management
- Driver Management
- Part 13: Ride Management
- Part 14: Ride Matching & Dispatch
- Part 15: Real-Time Location Tracking
- Part 16: Fare Calculation & Pricing
- Part 17: Payment Management
- Part 18: Wallet & Transaction Management
- Part 19: Driver Earnings & Payout
- Part 21: Cancellation & Refund Management
- Part 28 (Notification Management)
- Part 24 (Admin Management)

**Priority:** P1 — Operator Financial Operations and Settlement

---

# 33\. ADR Alignment (Phase 4)

**Release (ADR-007).** Part 20 is P1 and Release 2. It consumes catalogue events and is not required for Release 1.

**Events (ADR-004).** Part 20 consumes `ride.completed` (Part 13), `fare.final.calculated` (Part 16), `earning.created` (Part 19) and `refund.succeeded` (Part 21; not built yet, so only `payment.refund.succeeded` from Part 17 is published today). It publishes `operator.revenue.recorded`, `operator.revenue.reversed`, `operator.settlement.created`, `operator.settlement.approved`, `operator.settlement.succeeded` and `operator.settlement.failed` (Platform Event Catalogue §5.9). The idempotency key `operator-revenue:{rideId}:{operatorId}:{agreementVersion}` is unchanged.

| Decision | Change in this document |
| --- | --- |
| ADR-002 | `driverId` is `Driver.id` (§20.2) |
| ADR-004 | Events (this section) |
| ADR-007 | Release 2 consumer |
| ADR-013 | Single ledger owned by Part 18 (§2.7) |
