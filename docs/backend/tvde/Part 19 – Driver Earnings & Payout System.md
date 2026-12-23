# Part 19 – Driver Earnings & Payout System

# Part 19 – Driver Earnings & Payout System

**Priority:** P1 — Financial Operations and Driver Settlement (Release 2, ADR-007)  
**Module:** Driver Earnings & Payout  
**Platform:** Portugal TVDE Ride-Sharing Platform  
**Document Type:** Backend Functional & Technical Specification  
**Status:** Specification — Pending Existing Codebase Audit and Business Decisions

> **Implementation note (2026-12-23).** Where this specification differs, the code is as follows.
>
> - Part 19 consumes `payment.refund.succeeded` (using the refunded amount) and `fare.adjusted`.
> - Cash rides get no earning.
> - Operators activate or deactivate policies only when the Operator is responsible for paying the
>   Driver; otherwise an administrator does.
>
> Details: `docs/backend/modules/Part-19/`.

---

# 1\. Introduction

The Driver Earnings & Payout module manages Driver income generated from completed Rides, calculates Driver entitlement, maintains Driver payable records, and manages the payout of eligible earnings.

The module is responsible for determining how much a Driver is entitled to receive under the applicable earning policy and for managing the lifecycle of transferring eligible payable amounts to the approved payout destination.

It must maintain accurate earning records, prevent duplicate earning generation, protect payable balances, and provide complete earning and payout history.

Driver earnings, Customer payments, Platform revenue, Operator revenue, and Driver payouts are separate financial concepts. They must not be treated as the same balance.

## 1.1 Primary Objectives

- Calculate Driver earnings from eligible completed Rides.
- Apply approved Driver earning policies.
- Apply approved platform commission and deductions.
- Maintain Driver earning records.
- Maintain Driver payable balances.
- Manage pending, available, and on-hold earnings.
- Manage payout requests.
- Reserve payable amounts during payout processing.
- Process approved Driver payouts.
- Track payout history.
- Handle failed and uncertain payouts.
- Support payout reversals and earning adjustments.
- Integrate with Wallet & Transaction Management.
- Integrate with Operator Revenue & Settlement.
- Reconcile earnings and payout transactions.
- Maintain complete financial audit history.

## 1.2 Architectural Position

Part 19 is the authoritative owner of:

- Driver earning calculation.
- Driver earning policies.
- Driver earning records.
- Driver earning lifecycle.
- Driver payable subledger.
- Driver payout eligibility.
- Payout requests.
- Payout reservations.
- Payout approval workflow.
- Payout processing lifecycle.
- Payout history.
- Driver earning adjustments.
- Driver payout reconciliation.

Part 19 must not independently own:

- Ride lifecycle or completion.
- Final Ride fare calculation.
- Customer payment processing.
- Customer wallet balances.
- Operator revenue calculation.
- Operator settlement.
- VAT determination or accounting recognition.

These responsibilities belong to their respective modules.

---

# 2\. Relationship with Previous Modules

Part 19 depends on the operational and financial architecture established by Parts 13–18.

## 2.1 Part 13 – Ride Management

Part 13 owns:

- Ride lifecycle.
- Ride status transitions.
- Ride assignment integrity.
- Ride completion orchestration.
- Ride cancellation orchestration.
- Ride status history.
- Authoritative Ride state.

Part 19 consumes an authoritative Ride completion event or an authorized Ride completion reference.

Part 19 must not:

- Change Ride status.
- Complete or cancel a Ride.
- Assign or reassign a Driver.
- Independently decide that a Ride is completed.
- Generate earnings from an unverified Ride state.

### Integration Flow

1. Part 13 completes the Ride through its authorized lifecycle.
2. Part 13 publishes a reliable Ride completion event (`ride.completed`, ADR-004).
3. Part 19 consumes the event.
4. Part 19 retrieves the authoritative Ride and final fare references.
5. Part 19 validates Driver and Operator association information.
6. Part 19 resolves the applicable earning policy.
7. Part 19 calculates and records Driver entitlement.

### Reliability Requirement

Ride completion events must be delivered reliably.

Part 19 must not assume that a Ride completion event will be delivered exactly once.

Duplicate delivery must be handled through idempotency.

The implementation must also account for Part 13's outbox reliability requirements. A missing or delayed event must be recoverable without generating duplicate earnings.

## 2.2 Part 14 – Ride Matching & Dispatch

Part 14 owns:

- Driver availability.
- Driver discovery.
- Candidate selection.
- Matching and ranking.
- Ride offers.
- Dispatch.
- Authorized reassignment.

Part 19 must not use dispatch eligibility as a substitute for payout eligibility.

A Driver may have financial records requiring processing even if the Driver is currently unavailable, suspended, or no longer eligible for new Ride assignments.

Financial processing must follow the approved legal and business rules independently of dispatch eligibility.

## 2.3 Part 15 – Real-Time Location Tracking

Part 15 owns:

- GPS ingestion and validation.
- Latest Driver location.
- Location freshness.
- Location history.
- Live tracking.
- Geofence verification.

Part 19 must not calculate Driver earnings directly from unverified GPS data.

If an earning policy requires distance or duration, the system must use the authoritative final fare or approved trip data provided through the relevant modules.

Part 19 must not independently recalculate Ride distance or duration.

## 2.4 Part 16 – Fare Calculation & Pricing

Part 16 is the authoritative owner of:

- Pricing configuration.
- Fare estimation.
- Final fare calculation.
- Fare breakdown.
- Pricing snapshots.
- Approved fare adjustments.

Part 19 must consume the authoritative final fare snapshot.

Part 19 must not:

- Recalculate the Customer fare.
- Recalculate distance or duration.
- Modify the final fare.
- Apply Part 16 pricing rules independently.
- Assume every Customer fare component belongs to the Driver.

### Fare and Earning Separation

Customer final fare and Driver earning are different financial amounts.

Example:

| Component | Illustrative Amount |
| --- | ---: |
| Final eligible Ride amount | €20.00 |
| Platform commission | €3.00 |
| Driver gross entitlement before other adjustments | €17.00 |

This is an illustrative example only.

The actual earning base, commission, deductions, and accounting treatment must follow the approved Driver earning policy and business model.

## 2.5 Part 17 – Payment Management

Part 17 owns:

- Customer external payment processing.
- Payment sessions.
- Payment attempts.
- Payment authorization and capture where supported.
- Payment confirmation.
- Payment webhooks.
- External payment reconciliation.
- Customer payment failure handling.
- External gateway refund execution.

Part 19 owns Driver earning and payout.

### Important Separation

A successful Customer payment does not automatically mean that the Driver has been paid.

A successful Driver payout does not mean that the Customer payment was processed by Part 19.

Part 19 may consume trusted payment-related financial information when the approved earning policy requires it.

However, whether Driver earnings become available only after Customer payment confirmation is a business decision, not a hardcoded assumption.

### Payout Provider Integration

Driver payout processing may require a bank transfer provider or another supported payout service.

The existing Part 17 RedUniq integration must not automatically be assumed to support Driver payouts.

Before implementing payout processing:

- Verify the actual payout capabilities of the selected provider.
- Confirm whether outbound transfers are supported.
- Confirm payout status and reconciliation capabilities.
- Confirm supported currencies and destination types.
- Confirm webhook or status-query capabilities.
- Confirm provider requirements for Driver identity and payout destinations.

If the existing Part 17 payment infrastructure provides reusable provider abstractions, reuse them where appropriate.

Do not assume that Customer payment and Driver payout are the same provider operation.

## 2.6 Part 18 – Wallet & Transaction Management

Part 18 owns:

- Wallet accounts.
- Wallet balances.
- Wallet reservations.
- Wallet credits and debits.
- Wallet transaction records.
- Shared ledger infrastructure where approved.
- Wallet reconciliation.

Part 19 owns:

- Driver earning calculation.
- Driver earning records.
- Driver payable balance.
- Earning availability.
- Payout reservations.
- Payout lifecycle.
- Driver payout records.

### Critical Ownership Rule

Part 19 must maintain the authoritative Driver earning and payable records.

Part 18 must not create a second independent Driver payable balance.

Under ADR-013, Part 18's ledger is the single ledger:

- Part 19 remains responsible for calculating Driver entitlement.
- Part 19 issues an approved financial posting instruction.
- Part 18 records the corresponding shared ledger movement where applicable.
- Part 19 retains the authoritative Driver earning and payout lifecycle.
- Both modules use the same stable source references and idempotency keys.

A Driver Wallet must not be created automatically.

The business and accounting team must explicitly decide whether Driver funds are represented as:

1. A Driver payable subledger owned by Part 19.
2. A genuine internal Driver wallet managed through Part 18.
3. Another approved accounting structure.

The implementation must not maintain two independently mutable balances representing the same Driver payable amount.

## 2.7 Part 20 – Operator Revenue & Settlement

Part 20 owns:

- Operator revenue calculation.
- Operator payable.
- Platform and Operator financial allocation.
- Operator settlement.
- Fleet commission and settlement rules where applicable.
- Operator settlement lifecycle.

Part 19 owns individual Driver earning entitlement and Driver payout lifecycle.

The commercial model must determine whether the platform or Operator is legally responsible for paying each Driver.

Part 19 must not assume that the platform directly owes every Driver.

If the Operator is responsible for paying its Drivers:

- Part 19 must calculate and maintain the relevant Driver earning records.
- Part 20 must manage the Operator-level financial and settlement relationship.
- The system must avoid recording the same financial liability twice.
- Driver payout execution must follow the approved responsibility model.

If the platform pays Drivers directly, the corresponding financial relationship and accounting treatment must be explicitly approved.

## 2.8 Part 21 – Cancellation & Refund Management

Part 21 owns:

- Cancellation policy.
- Refund eligibility.
- Refund orchestration.
- Cancellation-related financial decisions.

Part 17 executes external gateway refunds.

Part 18 processes approved Customer wallet credits.

Part 19 handles the corresponding Driver earning impact.

Examples:

- Cancellation before earning generation.
- Cancellation after provisional earning generation.
- Refund after Driver earning has been recorded.
- Partial refund affecting the eligible earning base.
- Approved earning correction.
- Chargeback or disputed payment.

Part 19 must not independently determine Customer refund eligibility.

It must process authorized earning adjustment or reversal instructions from the appropriate financial workflow.

---

# 3\. User Roles & Responsibilities

The platform currently supports six roles:

1. CUSTOMER
2. DRIVER
3. TVDE_OPERATOR
4. FLEET_MANAGER
5. ADMIN
6. SUPER_ADMIN

TVDE_OPERATOR represents a business entity in the platform architecture. Operator financial ownership must be associated with the separate Operator entity.

## 3.1 DRIVER

Drivers may:

- View personal earning summaries.
- View completed Ride earnings.
- View earning breakdowns.
- View pending earnings.
- View available payable balance.
- View on-hold earnings.
- View approved deductions and adjustments.
- Manage permitted payout destinations.
- Submit payout requests where enabled.
- View payout history.
- View payout failure information where appropriate.

Drivers must not:

- Modify earning calculations.
- Modify payable balances.
- Approve their own payout requests.
- Directly create financial adjustments.
- Access another Driver's financial records.

## 3.2 TVDE_OPERATOR

Depending on the confirmed commercial model and granted permissions, an Operator may:

- View earnings of associated Drivers.
- View Driver payout information within its authorized scope.
- Review Operator-related earning reports.
- Manage permitted Operator-specific earning policies.
- Participate in Driver payout approval workflows where approved.
- Review Driver earning discrepancies.

An Operator must not access another Operator's financial information.

## 3.3 FLEET_MANAGER

Depending on granted permissions, a Fleet Manager may:

- View earning summaries for Drivers under the assigned Operator.
- View payout statuses.
- Assist with payout-related operational issues.
- Access authorized financial reports.
- Review relevant earning records.

Access must respect active Operator membership and explicit permissions.

Suspending or removing a Fleet Manager must not affect historical financial records.

## 3.4 ADMIN

Authorized Admin users may:

- Monitor Driver earnings.
- Review payout requests.
- Approve or reject payout requests.
- Investigate discrepancies.
- Place earnings on hold.
- Release eligible earnings.
- Request authorized earning adjustments.
- Monitor failed payouts.
- Review payout reconciliation.
- Manage approved earning policies.

Every privileged financial action must be auditable.

## 3.5 SUPER_ADMIN

Super Admins may:

- Manage global earning configuration.
- Manage sensitive payout permissions.
- Review platform-wide earning and payout operations.
- Authorize exceptional financial operations.
- Review audit and reconciliation records.

Sensitive operations must follow explicit authorization and separation-of-duties rules.

---

# 4\. Driver Earning Calculation

Driver earnings must be calculated after an authoritative Ride completion event is received and validated.

The system must use the final approved fare snapshot from Part 16 and the applicable versioned Driver Earning Policy.

## 4.1 Earning Components

Potential earning components include:

- Base Ride earning.
- Distance-based earning.
- Time-based earning.
- Waiting-time compensation.
- Additional approved charges.
- Driver incentives.
- Bonuses.
- Tips, if supported.

Potential deductions include:

- Platform commission.
- Approved service fees.
- Contractually permitted deductions.
- Approved penalties.
- Other authorized adjustments.

Not every Customer fare component belongs to the Driver.

VAT, pass-through charges, taxes, Operator commission, and other accounting components must follow the approved commercial and accounting model.

## 4.2 Earning Calculation Example

Illustrative example only:

| Component | Amount |
| --- | ---: |
| Eligible Ride amount | €20.00 |
| Platform commission (illustrative 15%) | €3.00 |
| Driver earning | €17.00 |

Actual commission percentages, earning bases, deductions, and incentives must be configurable and confirmed by the business.

## 4.3 Calculation Rules

The system must:

- Use the authoritative final fare snapshot.
- Apply the correct earning policy.
- Use the correct Driver and Operator context.
- Use decimal-safe or integer minor-unit calculations.
- Never use floating-point arithmetic for financial calculations.
- Store a complete earning breakdown.
- Record the applied policy version.
- Preserve the original fare reference.
- Prevent duplicate earnings for the same Ride.
- Keep historical calculations unchanged when future policies change.
- Support authorized earning adjustments without overwriting the original record.

## 4.4 Earning Base

The earning policy must explicitly define which fare components are eligible for Driver earning calculation.

Do not assume that the total Customer payable amount is the Driver earning base.

Possible exclusions may include:

- Taxes.
- VAT.
- Platform-only charges.
- Pass-through charges.
- Customer payment fees.
- Other amounts not contractually attributable to the Driver.

The actual treatment must be confirmed by the business and accounting team.

---

# 5\. Driver Earning Policy

The platform must support configurable and versioned Driver Earning Policies.

Policies may vary based on:

- Operator.
- Ride type.
- Driver contract or commercial arrangement.
- Effective date.
- Approved business rules.

## 5.1 Suggested DriverEarningPolicy Fields

- id
- name
- description
- earningType
- commissionType
- commissionValue
- fixedDeduction
- applicableRideTypes
- applicableOperators
- effectiveFrom
- effectiveUntil
- currency
- status
- version
- createdBy
- updatedBy
- createdAt
- updatedAt

## 5.2 Earning Types

Possible earning types:

- FIXED
- PERCENTAGE
- DISTANCE_BASED
- TIME_BASED
- HYBRID

## 5.3 Commission Types

Possible commission types:

- FIXED
- PERCENTAGE
- NONE

## 5.4 Policy Resolution

When generating an earning:

1. Identify the Driver.
2. Identify the Ride.
3. Resolve the relevant Operator association at the applicable business reference time.
4. Determine the applicable earning policy.
5. Validate policy effective dates.
6. Validate Ride type applicability.
7. Calculate the earning.
8. Store a complete policy snapshot.

The exact reference time used for policy resolution must be defined by the business.

The system must not silently apply a newly created policy to historical Ride earnings.

## 5.5 Policy Versioning

- Policy changes must create a new version or immutable historical snapshot.
- Existing earnings must retain their original policy snapshot.
- Policy deactivation must not delete historical records.
- Overlapping policies must have deterministic resolution rules.
- Policy changes must be auditable.
- Retroactive recalculation must require an explicit authorized workflow.

---

# 6\. Ride Earning Generation

When a Ride is completed:

1. Part 13 confirms the authoritative Ride completion.
2. A reliable Ride completion event is published.
3. Part 19 consumes the event.
4. Part 19 validates the Ride reference and completion state.
5. Part 19 retrieves the authoritative final fare from Part 16.
6. Part 19 identifies the assigned Driver.
7. Part 19 resolves the relevant Operator association.
8. Part 19 resolves the applicable earning policy.
9. Part 19 calculates Driver entitlement.
10. Part 19 stores the earning breakdown and policy snapshot.
11. Part 19 creates the corresponding Driver payable record or ledger instruction.
12. Part 19 publishes an earning-generated event through reliable event delivery.
13. The notification system informs the Driver and authorized users where appropriate.

## 6.1 Earning Generation Requirements

- Earning generation must be idempotent.
- A Ride must not generate multiple original Driver earning records.
- Duplicate Ride completion events must be safe.
- Missing final fare must not result in a guessed earning.
- Invalid Driver or Operator association data must be handled explicitly.
- Policy resolution failures must be recorded.
- Failed earning generation must be recoverable.
- Financial posting and event publication must not leave inconsistent records.

## 6.2 Unique Constraints

The database must prevent duplicate original Ride earnings.

A unique constraint should be designed around the actual business rule, such as:

- Ride ID.
- Earning type or earning generation version.
- Relevant Driver identity where required.

Adjustments and reversals must be separate linked records rather than duplicate original earning records.

---

# 7\. Driver Earnings Lifecycle

Suggested earning statuses:

| Status | Description |
| --- | --- |
| PENDING | Earning generated but not yet eligible for payout |
| PROCESSING | Earning undergoing financial validation or posting |
| AVAILABLE | Earning eligible for payout |
| ON_HOLD | Earning temporarily restricted |
| PAID | Earning fully settled or paid under the approved model |
| PARTIALLY_PAID | Part of the earning has been paid, if supported |
| REVERSED | Earning reversed through an authorized financial transaction |
| ADJUSTED | An adjustment has been applied; original record remains traceable |

## 7.1 Status Meanings

**PENDING**

Earning has been generated but is not yet available for payout.

**PROCESSING**

Earning is undergoing financial validation, posting, or another configured workflow.

**AVAILABLE**

Earning is eligible for payout under the approved policy.

**ON_HOLD**

Earning is temporarily restricted due to a review, dispute, compliance restriction, or authorized decision.

**PAID**

The earning has been fully settled according to the approved payment responsibility model.

**PARTIALLY_PAID**

A portion of the earning has been paid, where partial settlement is supported.

**REVERSED**

The earning has been reversed through an authorized financial operation.

**ADJUSTED**

An adjustment has been recorded. The original earning must remain traceable.

## 7.2 Status Transition Rules

- Status transitions must follow an explicit state machine.
- Unauthorized transitions must be rejected.
- Every transition must be recorded in history.
- A paid earning must not silently return to AVAILABLE.
- A reversed earning must retain its original record.
- A held earning must not be included in payout eligibility.
- Partial payout support must not be enabled without an explicit accounting and business design.

---

# 8\. Driver Payable Balance

Part 19 is the authoritative owner of the Driver payable subledger.

It must maintain a clear and traceable view of how much the Driver is entitled to receive and how much remains unpaid.

## 8.1 Balance Categories

Suggested categories:

- Pending Earnings.
- Available Earnings.
- On-Hold Earnings.
- Reserved Payout Amount.
- Processing Payout Amount.
- Paid Earnings.
- Reversed Earnings.
- Authorized Adjustments.

## 8.2 Balance Calculation

Conceptually:

```
Available Payable Balance =
    Eligible Earnings
    - Authorized Deductions
    - Reserved Payout Amounts
    - Other Approved Restrictions
```

The exact calculation must follow the approved financial model.

## 8.3 Balance Management Rules

- Do not directly edit Driver payable balances.
- All financial movements must be recorded.
- Balance updates must be atomic.
- Prevent double payout.
- Maintain earning-to-payout traceability.
- Reconcile payable balances against earning and payout records.
- Preserve historical payable movements.
- Prevent concurrent payout requests from reserving the same funds.

## 8.4 Relationship with Part 18

Part 19 must not maintain a second independent balance if Part 18 already maintains the same Driver payable amount.

Under ADR-013:

- Part 19 owns the Driver payable business subledger.
- Part 18 provides the approved shared ledger posting infrastructure.
- Every posting must include the earning or payout source reference.
- Part 19 remains responsible for Driver earning and payout status.
- Reconciliation must compare both representations without treating them as separate liabilities.

A genuine Driver Wallet must only be implemented after explicit business and accounting approval.

---

# 9\. Payout Management

Payout Management handles transferring eligible Driver earnings to the approved payout destination.

Part 19 owns the payout lifecycle and business orchestration.

The actual transfer must use a provider or banking integration whose payout capabilities have been verified.

## 9.1 Potential Payout Methods

- Bank transfer.
- Supported payout provider.
- Other explicitly approved payout methods.

Actual supported methods depend on:

- Provider capabilities.
- Business requirements.
- Legal requirements.
- Supported currencies.
- Driver payout destination requirements.

## 9.2 Payout Eligibility

Before creating a payout request, validate:

- Driver account status.
- Driver payout eligibility.
- Applicable Operator or commercial restrictions.
- Payout destination verification.
- Available payable balance.
- Minimum payout threshold.
- Maximum payout limits.
- Applicable financial restrictions.
- Existing processing payout requests.
- Any required approval.
- Any applicable hold or dispute.

Payout eligibility must be separate from Ride dispatch eligibility.

A Driver's current dispatch eligibility must not automatically determine whether historical earnings can be paid.

## 9.3 Payout Responsibility

The business must confirm who is legally responsible for paying the Driver:

- Platform.
- TVDE Operator.
- Another approved party.

Part 19 must support the approved responsibility model.

Do not assume that every Driver payout is necessarily a direct platform-to-Driver bank transfer.

---

# 10\. Payout Request Workflow

Suggested workflow:

1. Driver opens the earnings section.
2. System displays available payable balance.
3. Driver submits a payout request where permitted.
4. Part 19 validates payout eligibility.
5. Part 19 validates the payout destination.
6. Part 19 atomically reserves the requested amount.
7. Payout request is created.
8. Request enters the configured approval or processing workflow.
9. Authorized processing begins.
10. The selected payout provider or bank transfer process is initiated.
11. Provider reference and processing details are recorded.
12. Provider response or status confirmation is processed.
13. Payout status is updated.
14. Payable records and the approved ledger are finalized.
15. Driver receives notification.

The system must not allow the same available amount to be reserved for multiple payout requests.

## 10.1 Reservation Rules

- Payout reservation must be atomic.
- Reservation must reference the payout request.
- Reserved amounts must not be available for another payout.
- Reservation must be released only after an authorized failure, cancellation, or rejection.
- A successful payout must consume the reservation.
- An uncertain provider response must retain the reservation until reconciliation determines the outcome.
- Duplicate processing must not create another transfer.

---

# 11\. Payout Status Lifecycle

Suggested payout statuses:

| Status | Description |
| --- | --- |
| REQUESTED | Driver submitted a payout request |
| PENDING_REVIEW | Request requires approval or review |
| APPROVED | Request approved for processing |
| PROCESSING | Transfer has been initiated |
| SUCCEEDED | Transfer confirmed successful |
| FAILED | Transfer confirmed unsuccessful |
| REJECTED | Payout request rejected |
| CANCELLED | Request cancelled before successful completion |
| REQUIRES_REVIEW | Transfer result is uncertain or requires investigation |

## 11.1 Status Rules

**REQUESTED**

Driver submitted a payout request.

**PENDING_REVIEW**

Request requires authorized review.

**APPROVED**

Request is approved for processing.

**PROCESSING**

Transfer has been submitted or initiated.

**SUCCEEDED**

Transfer has been confirmed successful through trusted provider information or the approved banking confirmation process.

**FAILED**

Transfer has been confirmed unsuccessful.

**REJECTED**

Request has been rejected by an authorized actor or policy.

**CANCELLED**

Request was cancelled while still in a permitted cancellable state.

**REQUIRES_REVIEW**

Transfer outcome is uncertain or requires manual investigation.

## 11.2 Important Timeout Rule

A network timeout must not automatically mark a payout as FAILED.

The system must:

1. Preserve the provider reference.
2. Mark the payout as REQUIRES_REVIEW or the appropriate uncertain state.
3. Query the provider status where supported.
4. Reconcile the actual transfer result.
5. Retry only when the previous transfer is confirmed unsuccessful and retry is safe.

Never create a second transfer merely because the first request timed out.

---

# 12\. Payout Approval Management

The platform may support different approval workflows:

- Automatic payout approval.
- Admin approval.
- Operator review.
- Threshold-based approval.
- Contract-specific approval.

Approval permissions must be configurable.

## 12.1 Approval Rules

- A Driver cannot approve their own payout request.
- Fleet Managers may access payout requests only within their assigned Operator and granted permissions.
- Operators may access only their own business scope.
- Admin approval actions must be audited.
- Exceptional payout adjustments require appropriate authorization.
- Approval must not directly modify payable balances.
- Approval must not trigger duplicate transfers.
- Approval and payout execution must remain separate state transitions.

## 12.2 Operator Approval Decision

Whether an Operator must approve payouts for associated Drivers is a pending business decision.

The system must not assume Operator approval is mandatory for all payout workflows.

---

# 13\. Payout Destination Management

The system should support secure management of Driver payout destinations.

## 13.1 Potential Destination Information

- Account holder name.
- Bank name.
- IBAN.
- BIC/SWIFT, where applicable.
- Payment provider account reference.
- Destination currency, where relevant.
- Verification status.

## 13.2 Destination Statuses

| Status | Description |
| --- | --- |
| PENDING_VERIFICATION | Destination submitted but not verified |
| VERIFIED | Destination verified |
| REJECTED | Destination rejected |
| SUSPENDED | Destination temporarily suspended |
| DEACTIVATED | Destination deactivated |

## 13.3 Destination Requirements

- Validate payout destination information.
- Verify ownership where required.
- Encrypt sensitive banking information.
- Mask account information in the UI.
- Restrict access to authorized users.
- Maintain destination change history.
- Require additional verification for sensitive changes where appropriate.
- Prevent payout to unverified destinations.
- Preserve historical payout destination references.

A payout must retain the destination reference used when it was initiated, even if the Driver later changes the default destination.

Do not store unnecessary payment credentials or provider secrets.

---

# 14\. Payout Processing

Payout processing must use a dedicated payout integration or verified provider capability.

The system must support asynchronous payout processing.

## 14.1 Processing Flow

1. Validate approved payout request.
2. Verify that the payable reservation is active.
3. Validate the payout destination.
4. Create a payout processing record.
5. Submit the transfer request using a stable idempotency reference.
6. Store the provider reference.
7. Process provider response or webhook.
8. Update payout status.
9. Finalize or release the payable reservation as appropriate.
10. Record the corresponding financial ledger movement.
11. Notify the Driver.

## 14.2 Provider Integration Requirements

Before implementation, verify:

- Outbound transfer support.
- Provider account requirements.
- Supported currencies.
- Supported destinations.
- Transfer status query.
- Webhook verification.
- Provider idempotency support.
- Transfer cancellation capability.
- Reconciliation capabilities.
- Provider fees.
- Failure response semantics.

Do not assume that the existing Customer payment gateway supports Driver payouts.

## 14.3 Payout Provider Abstraction

If multiple payout providers are expected, use a provider-independent integration boundary.

Possible operations:

- Create payout.
- Retrieve payout status.
- Verify payout webhook.
- Cancel payout where supported.
- Reconcile payout.
- Retrieve provider reference.

The abstraction must reflect actual provider capabilities.

Do not implement unsupported operations as if they were available.

---

# 15\. Failed and Uncertain Payout Handling

A payout may fail because of:

- Invalid bank information.
- Rejected bank transfer.
- Provider failure.
- Insufficient provider balance.
- Compliance restriction.
- Network timeout.
- Provider-side processing delay.
- Other transfer errors.

## 15.1 Confirmed Failure

When a payout failure is confirmed:

- Record the failure reason.
- Preserve relevant provider response metadata.
- Preserve the original payout record.
- Release the reserved payable amount through an authorized financial operation.
- Restore the Driver's payable availability.
- Notify the Driver.
- Allow a new request when permitted.

## 15.2 Uncertain Transfer Result

When transfer outcome is uncertain:

- Do not release the reserved amount automatically.
- Do not mark the payout as FAILED without confirmation.
- Do not create another transfer.
- Query the provider status where supported.
- Reconcile the transfer.
- Escalate unresolved cases for review.

## 15.3 Retry Rules

- Retry only when safe.
- Reuse the appropriate idempotency reference for retries of the same logical transfer.
- Do not create a new logical payout for a retry of the same transfer.
- Preserve all provider attempts and references.
- Record retry history.

---

# 16\. Driver Earnings History

Drivers must have access to a detailed earning history.

## 16.1 Earning Information

- Earning reference.
- Ride reference.
- Ride completion date.
- Gross eligible earning.
- Platform commission.
- Other deductions.
- Bonus or incentive.
- Tips, if supported.
- Net Driver earning.
- Earning status.
- Currency.
- Applied earning policy.
- Policy version.
- Adjustment references.
- Availability timestamp.

## 16.2 Suggested APIs

These endpoints are proposals and must follow existing backend route conventions.

- GET /driver/earnings
- GET /driver/earnings/:earningId
- GET /driver/earnings/summary
- GET /driver/earnings/by-period

## 16.3 Filtering

Support filtering by:

- Date range.
- Earning status.
- Ride reference.
- Earning type.
- Operator, where authorized.

Drivers may access only their own earning records.

---

# 17\. Payout History

Drivers must be able to view their payout history.

## 17.1 Payout Information

- Payout reference.
- Requested amount.
- Approved amount.
- Paid amount.
- Currency.
- Payout method.
- Masked destination summary.
- Request date.
- Approval date.
- Processing date.
- Completion date.
- Payout status.
- Failure reason, where appropriate.
- Provider reference, where safe to expose.

## 17.2 Suggested APIs

- POST /driver/payouts
- GET /driver/payouts
- GET /driver/payouts/:payoutId
- POST /driver/payouts/:payoutId/cancel

Cancellation must only be permitted while the payout is in an explicitly cancellable state.

A payout already submitted to a provider must not be treated as cancellable unless the provider confirms that cancellation is supported and successful.

---

# 18\. Admin APIs

Suggested endpoints:

- GET /admin/earnings
- GET /admin/earnings/:earningId
- GET /admin/payouts
- GET /admin/payouts/:payoutId
- POST /admin/payouts/:payoutId/approve
- POST /admin/payouts/:payoutId/reject
- POST /admin/payouts/:payoutId/retry
- POST /admin/earnings/:earningId/hold
- POST /admin/earnings/:earningId/release
- POST /admin/earnings/:earningId/adjust

All financial actions must:

- Validate permissions.
- Validate current financial state.
- Prevent unauthorized transitions.
- Record audit history.
- Use idempotency where applicable.
- Preserve original financial records.

A retry endpoint must not blindly create another external transfer.

---

# 19\. Operator and Fleet Manager Integration

The platform uses an Operator-centric business model.

A TVDE_OPERATOR User account is linked to a separate Operator business entity.

Driver-Operator relationships must follow the authoritative association model.

## 19.1 Operator Responsibilities

Depending on the confirmed commercial model, an Operator may:

- View earnings of associated Drivers.
- Review Driver payout information.
- Manage permitted Operator-specific earning policies.
- Review Operator-related earning reports.
- Participate in Driver payout workflows.
- Review financial discrepancies.

Operator access must be scoped to its own business entity.

## 19.2 Fleet Manager Responsibilities

Depending on granted permissions, a Fleet Manager may:

- View Driver earning summaries.
- View payout statuses.
- Assist with payout-related operational issues.
- Access financial reports for the assigned Operator.

## 19.3 Authorization Rules

- Fleet Managers must not access another Operator's financial records.
- Operator membership and permission checks are mandatory.
- Active membership must be validated for current access.
- Historical financial records must remain accessible according to authorization and retention rules.
- Suspending a Fleet Manager must not delete historical financial records.
- Financial permissions must be independent of Driver and Vehicle management permissions.
- Operator ownership must be validated against the Driver's relevant association and financial records.

## 19.4 Driver Changes Operator

When a Driver changes Operator:

- Historical earning records must remain associated with their original financial context.
- Existing payout obligations must not be reassigned automatically.
- Pending and unpaid earnings must follow the approved commercial and legal rules.
- New earnings must use the applicable association and earning policy.
- The system must preserve the Operator context used when each earning was generated.

The exact effective-time and financial responsibility rules must be confirmed before implementation.

---

# 20\. Data Models

The following models are conceptual proposals.

Before implementation, audit the existing Prisma schema and financial modules to identify reusable models and avoid duplication.

## 20.1 DriverEarning

Stores the authoritative Driver earning calculation for a completed Ride.

Suggested fields:

- id
- earningReference
- driverId
- operatorId
- rideId
- paymentReference
- finalFareReference
- grossEligibleAmount
- platformCommission
- deductions
- bonuses
- tips
- netEarningAmount
- currency
- earningStatus
- earningPolicyId
- earningPolicyVersion
- earningPolicySnapshot
- calculationBreakdown
- calculatedAt
- availableAt
- createdAt
- updatedAt

Requirements:

- Preserve the final fare reference.
- Preserve the earning policy snapshot.
- Prevent duplicate original Ride earnings.
- Preserve historical Operator context.
- Avoid mutable financial snapshots.

## 20.2 DriverEarningAdjustment

Stores authorized adjustments to Driver earnings.

Suggested fields:

- id
- adjustmentReference
- driverId
- earningId
- adjustmentType
- amount
- currency
- reason
- description
- sourceType
- sourceReference
- createdBy
- approvedBy
- createdAt
- approvedAt

An adjustment must not overwrite the original earning calculation.

## 20.3 DriverPayout

Stores payout requests and processing lifecycle.

Suggested fields:

- id
- driverId
- operatorId
- payoutReference
- requestedAmount
- approvedAmount
- paidAmount
- currency
- payoutMethod
- payoutDestinationId
- payoutStatus
- providerReference
- idempotencyKey
- failureReason
- requestedAt
- approvedAt
- processedAt
- completedAt
- createdAt
- updatedAt

The Operator reference must reflect the approved financial responsibility model.

## 20.4 DriverPayoutDestination

Stores Driver payout destination information.

Suggested fields:

- id
- driverId
- destinationType
- accountHolderName
- encryptedAccountDetails
- providerAccountReference
- verificationStatus
- verifiedAt
- isDefault
- createdAt
- updatedAt

Sensitive information must be encrypted and masked.

## 20.5 DriverPayoutHistory

Stores payout lifecycle history.

Suggested fields:

- id
- payoutId
- action
- previousStatus
- newStatus
- actorId
- actorRole
- reason
- metadata
- createdAt

## 20.6 DriverEarningPolicy

Stores versioned earning policy configuration.

Suggested fields:

- id
- name
- earningType
- commissionType
- commissionValue
- fixedDeduction
- applicableRideTypes
- applicableOperators
- effectiveFrom
- effectiveUntil
- currency
- version
- status
- createdBy
- updatedBy
- createdAt
- updatedAt

## 20.7 DriverPayoutAttempt

A separate payout attempt model may be required when the provider supports multiple attempts or asynchronous status transitions.

Suggested fields:

- id
- payoutId
- attemptReference
- provider
- providerReference
- idempotencyKey
- status
- requestMetadata
- responseMetadata
- failureCode
- failureReason
- initiatedAt
- completedAt
- createdAt

Do not store sensitive provider credentials or unnecessary personal data in request or response metadata.

## 20.8 Payout Reservation

Payout reservation records may be implemented through Part 19's payable subledger or through Part 18's approved shared reservation infrastructure.

Do not create two independent reservation systems for the same payable funds.

## 20.9 Model Design Rules

- Use appropriate unique constraints.
- Use foreign keys and indexes.
- Preserve earning and payout history.
- Use safe monetary types.
- Store currency explicitly.
- Prevent duplicate Ride earning generation.
- Prevent duplicate payout references.
- Preserve payout provider references.
- Keep original earning records immutable.
- Follow existing Prisma schema conventions.

---

# 21\. Wallet & Ledger Integration

Part 19 must integrate with Part 18 without creating duplicate financial balances.

## 21.1 Integration Responsibilities

Part 19:

- Calculates Driver earning entitlement.
- Maintains Driver earning records.
- Maintains Driver payable subledger.
- Determines earning availability.
- Creates payout reservations.
- Manages payout lifecycle.
- Determines when a payout is considered complete.

Part 18:

- Provides shared ledger infrastructure where approved.
- Records approved wallet or ledger movements.
- Maintains genuine wallet balances.
- Provides wallet transaction and reconciliation capabilities.

## 21.2 Earning Posting Flow

Under ADR-013, ledger posting is used:

1. Part 19 calculates the earning.
2. Part 19 creates the authoritative earning record.
3. Part 19 issues an approved financial posting instruction.
4. Part 18 validates the instruction.
5. Part 18 records the corresponding ledger movement.
6. Part 18 returns or publishes the posting result.
7. Part 19 updates its earning processing state.
8. Both modules preserve the same source reference.

## 21.3 Payout Posting Flow

1. Part 19 validates payable availability.
2. Part 19 reserves the payable amount.
3. Payout processing begins.
4. Provider transfer is confirmed.
5. Part 19 finalizes the payout.
6. The corresponding financial ledger entries are posted through the approved ledger owner.
7. The payable reservation is consumed.
8. The payout record is marked SUCCEEDED.

## 21.4 Failed Payout Flow

1. Provider confirms transfer failure.
2. Part 19 records the failure.
3. Part 19 releases the payout reservation.
4. The corresponding payable availability is restored.
5. The ledger records the required financial movement.
6. Driver receives notification.

A timeout or uncertain provider response must not trigger reservation release.

## 21.5 Ledger Ownership

**ADR-013 chooses:** Part 18 owns the single ledger and the chart of accounts, while Part 19 owns the Driver payable business lifecycle (earnings, availability, reservations, payouts). Part 19 posts through account codes.

There must be only one authoritative representation of the Driver payable liability. Whether Driver funds are modelled as a Part 19 payable or a Driver wallet remains an accounting decision (Part 18 §13.4).

---

# 22\. Accounting and Financial Reporting

The system should support reporting for:

- Total Driver gross earnings.
- Total eligible Ride amounts.
- Total platform commission.
- Total Driver net earnings.
- Pending earnings.
- Available payable balance.
- On-hold earnings.
- Reserved payout amounts.
- Processing payouts.
- Successful payouts.
- Failed payouts.
- Outstanding Driver payable liabilities.
- Manual adjustments.
- Earning reversals.
- Payout reconciliation discrepancies.

Reports must distinguish:

- Customer payments.
- Driver earnings.
- Driver payable.
- Platform revenue.
- Operator revenue.
- Fleet commission.
- Taxes and VAT.
- Pass-through charges.
- Actual payout transfers.

Accounting treatment must be confirmed by a qualified Portuguese accountant.

Do not assume that Driver earnings, platform commission, VAT, or Operator revenue have a specific accounting treatment without confirmation.

---

# 23\. Background Jobs

Suggested background jobs:

## 23.1 Missing Earning Recovery

- Detect completed Rides without an earning record.
- Verify the authoritative Ride completion state.
- Retrieve the final fare reference.
- Generate missing earnings safely.
- Prevent duplicate earning generation.

## 23.2 Pending Earning Processing

- Identify pending earnings.
- Apply configured availability conditions.
- Process approved financial validation.
- Update earning status.
- Preserve audit history.

## 23.3 Payout Processing

- Process approved payout requests.
- Validate active reservations.
- Submit provider transfers.
- Record provider references.
- Handle asynchronous processing.

## 23.4 Payout Reconciliation

- Identify processing or uncertain payouts.
- Query provider status where supported.
- Reconcile transfer outcomes.
- Prevent unsafe retries.
- Escalate unresolved transfers.

## 23.5 Stale Reservation Recovery

- Identify stale payout reservations.
- Verify related payout status.
- Release reservations only when safe.
- Prevent duplicate release.

## 23.6 Earnings Reconciliation

- Compare earning records with payable subledger records.
- Detect missing financial postings.
- Detect duplicate earning instructions.
- Detect inconsistent adjustments.

## 23.7 Periodic Reporting

- Generate earnings summaries.
- Generate payout summaries.
- Prepare financial reconciliation reports.

All background jobs must be idempotent and retry-safe.

Multiple worker instances must not process the same financial operation incorrectly.

---

# 24\. Notifications

Notify Drivers about:

- New earning generated.
- Earning becomes available.
- Earning placed on hold.
- Earning released.
- Earning adjustment.
- Earning reversal.
- Payout request received.
- Payout approved.
- Payout rejected.
- Payout processing.
- Payout completed.
- Payout failed.
- Payout requires review.

Notify authorized Operators and Fleet Managers when relevant to their responsibilities.

Notification failure must not affect financial transaction processing.

Financial operations must not depend on successful notification delivery.

---

# 25\. Security and Compliance

The system must implement:

- RBAC.
- Resource ownership validation.
- Operator-level authorization.
- Driver financial data protection.
- Secure payout destination storage.
- Encryption of sensitive banking information.
- Masking of bank information.
- Verified provider webhooks.
- Idempotent payout processing.
- Protection against duplicate transfers.
- Immutable financial history.
- Audit logging.
- Secure administrative adjustment workflows.
- Appropriate GDPR requirements.
- Appropriate financial record retention.

## 25.1 Payout Destination Security

- Only authorized users may view payout destinations.
- Sensitive bank information must be encrypted.
- API responses must mask sensitive information.
- Destination changes must be audited.
- Verification must be required where applicable.
- Provider credentials must never be exposed.
- Payout destination data must not be included unnecessarily in logs.

## 25.2 Administrative Security

- Approval permissions must be explicit.
- Sensitive adjustments may require maker-checker approval.
- A user must not approve their own request where separation of duties is required.
- All payout state changes must be audited.
- All manual earning adjustments must preserve the original earning.

## 25.3 Portugal Compliance Review

The following must receive appropriate Portugal-qualified legal and accounting review:

- Legal responsibility for Driver payment.
- Platform-to-Driver versus Operator-to-Driver payment model.
- Driver contract and earning entitlement.
- Tax and VAT treatment.
- Invoice ownership.
- Deduction legality.
- Payment service requirements.
- Financial record retention.
- Driver payout reporting obligations.

The backend must implement approved business and legal decisions rather than independently determining them.

---

# 26\. Concurrency and Reliability

The system must safely handle:

- Multiple simultaneous payout requests.
- Duplicate payout submissions.
- Duplicate Ride completion events.
- Duplicate provider webhooks.
- Concurrent Admin approval actions.
- Payment provider timeouts.
- Delayed provider confirmations.
- Failed background jobs.
- Database transaction failures.
- Duplicate earning instructions.
- Concurrent earning adjustments.

## 26.1 Required Practices

- Database transactions.
- Unique constraints.
- Idempotency keys.
- Atomic payable reservation.
- Transactional Outbox where asynchronous delivery is required.
- Retry-safe background processing.
- Explicit state machines.
- Provider reference tracking.
- Reconciliation jobs.
- Database-level concurrency protection.

## 26.2 Duplicate Earning Prevention

The same Ride completion event must not create multiple original earnings.

Use stable Ride and earning references.

Idempotency must not depend only on a short-lived cache.

## 26.3 Duplicate Payout Prevention

The same payable amount must not be reserved or paid twice.

Use:

- Atomic payable reservation.
- Unique payout references.
- Stable provider idempotency references.
- Provider transfer reconciliation.
- Explicit payout state transitions.

## 26.4 Uncertain Provider Results

Never assume that a timeout means a payout failed.

A transfer must be reconciled before a new logical transfer is created.

---

# 27\. Testing Requirements

All tests must use isolated local infrastructure and mocked external providers.

## 27.1 Earning Tests

- Generate earning after successful Ride completion.
- Reject earning for an invalid Ride state.
- Correct commission calculation.
- Correct deduction calculation.
- Different earning policies.
- Operator-specific policy resolution.
- Duplicate Ride completion event.
- Policy changes must not modify historical earnings.
- Invalid or incomplete final fare.
- Missing final fare recovery.
- Earning generation retry.
- Earning adjustment.
- Earning reversal.

## 27.2 Balance Tests

- Pending earning.
- Available earning.
- On-hold earning.
- Earning reversal.
- Adjustment.
- Concurrent payable reservation.
- Prevent duplicate payable balance.
- Reconcile earning records with ledger postings.

## 27.3 Payout Tests

- Successful payout request.
- Insufficient payable balance.
- Below minimum payout threshold.
- Invalid payout destination.
- Unverified payout destination.
- Approval and rejection.
- Successful transfer.
- Confirmed failed transfer.
- Uncertain provider response.
- Duplicate payout request.
- Concurrent payout requests.
- Payout cancellation.
- Safe retry.
- Duplicate provider webhook.
- Stale reservation recovery.

## 27.4 Authorization Tests

- Driver can access only personal financial records.
- Operator can access only authorized Operator records.
- Fleet Manager access respects Operator membership and permissions.
- Admin financial permissions are enforced.
- Unauthorized users cannot approve payouts.
- Unauthorized users cannot modify earning records.
- Suspended or removed Fleet Manager cannot access restricted financial information.

## 27.5 Integration Tests

- Part 13 Ride completion to earning generation.
- Part 16 final fare to Driver earning calculation.
- Part 17 payment information integration where required.
- Part 18 shared ledger posting.
- Earning generation to Driver payable.
- Payout processing to ledger posting.
- Failed payout to payable reservation release.
- Provider webhook to payout status.
- Uncertain payout reconciliation.
- Part 21 refund-related earning adjustment.
- Part 20 Operator financial integration where approved.

## 27.6 Test Environment Requirements

All implementation tests must use:

- Local throwaway PostgreSQL database.
- Local Redis where required.
- Mocked payout provider.
- Mocked payment provider responses.
- Mocked external financial integrations.
- Isolated test data.

Never use:

- Hosted Supabase or production databases.
- Real payment gateway credentials.
- Real bank transfers.
- Production Driver or Operator records.

Do not read, print, or expose `.env` values or secrets during audit or implementation.

---

# 28\. Pending Business Decisions

The following decisions must be confirmed before final implementation.

## 28.1 Legal Payment Responsibility

1. Who is legally responsible for paying Drivers: the platform, the TVDE Operator, or another party?
2. Does the platform pay Drivers directly or settle funds with Operators?
3. What is the commercial relationship between the platform, Operator, and Driver?
4. Does the platform act as a payment intermediary, or does another approved arrangement apply?

## 28.2 Earning Calculation

5. How is Driver earning calculated?
6. What is the earning base?
7. What is the platform commission?
8. Are commission rates different for different Operators?
9. Are Drivers paid per Ride, hourly, or through another model?
10. Are bonuses, tips, and incentives included?
11. Which deductions are legally and contractually permitted?
12. How should refunds and chargebacks affect Driver earnings?

## 28.3 Earning Availability

13. When do earnings become available?
14. Do earnings become available immediately after Ride completion?
15. Must Customer payment confirmation occur before earning availability?
16. Should disputed Rides place earnings on hold?
17. What happens to unpaid earnings when a Driver changes Operator?
18. What happens when a Driver or Operator is suspended or deactivated?

## 28.4 Payout Rules

19. Is there a minimum payout amount?
20. What is the payout schedule: daily, weekly, monthly, or on demand?
21. Does an Operator need to approve Driver payouts?
22. Which payout providers and bank transfer methods will be supported?
23. Are partial payouts supported?
24. Can Drivers cancel payout requests?
25. What happens when a payout transfer has an uncertain result?
26. Who pays payout provider fees?

## 28.5 Accounting and Compliance

27. What are the applicable Portuguese tax, VAT, invoicing, and accounting requirements?
28. How should Driver payable be represented in the chart of accounts?
29. How should Platform commission and Operator revenue be represented?
30. What financial records must be retained?
31. What are the approved reconciliation requirements?
32. What is the approved treatment of earning reversals and adjustments?

These decisions must be confirmed with the business team and qualified Portuguese legal/accounting advisors.

The system must not hardcode unresolved commercial or accounting assumptions.

---

# 29\. Implementation Strategy

Implementation must begin with a read-only audit of the existing backend.

Do not immediately create new earning, payout, ledger, or balance models based only on this specification.

## Phase 1 — Existing Architecture Audit

Inspect:

- Existing Prisma schema.
- Existing Ride and RideAssignment models.
- Existing Ride completion flow.
- Existing RideEventOutbox implementation.
- Existing final fare and pricing snapshot models.
- Existing PricingService.
- Existing Payment and CheckoutSummary models.
- Existing RedUniq integration.
- Existing wallet and ledger models.
- Existing financial transaction models.
- Existing Operator and Driver association models.
- Existing payout destination models.
- Existing earning or payout implementation, if any.
- Existing audit log infrastructure.
- Existing idempotency implementation.
- Existing background jobs.
- Existing notification infrastructure.

### Audit Objectives

- Identify reusable earning and payout components.
- Identify existing financial ownership boundaries.
- Identify duplicate payable balances.
- Identify missing earning functionality.
- Identify payout provider capabilities.
- Identify existing payout or banking integrations.
- Identify integration dependencies.
- Identify database migration risks.
- Identify accounting and business decisions that block implementation.

### Audit Report

The audit must produce:

1. Existing implementation.
2. Reusable models and services.
3. Missing functionality.
4. Conflicting or duplicated financial ownership.
5. Part 13–18 integration gaps.
6. Required changes.
7. Risks.
8. Pending business decisions.
9. Recommended implementation sequence.

No code should be modified during this initial audit.

## Phase 2 — Earning Foundation

After audit approval:

- Implement or reconcile DriverEarning.
- Implement DriverEarningPolicy.
- Implement policy versioning.
- Implement earning calculation.
- Implement earning breakdown snapshots.
- Implement idempotent Ride earning generation.
- Implement Driver payable subledger.
- Implement earning history.

## Phase 3 — Earning Lifecycle

Implement:

- Pending earnings.
- Available earnings.
- On-hold earnings.
- Earning release.
- Earning adjustments.
- Earning reversals.
- Earning reconciliation.
- Reliable event processing.

## Phase 4 — Payout Foundation

Implement:

- Payout request.
- Payout eligibility.
- Payout destination management.
- Payout reservation.
- Payout approval workflow.
- Payout state machine.
- Payout history.

## Phase 5 — Payout Provider Integration

Only after provider capabilities are verified:

- Provider abstraction where required.
- Transfer initiation.
- Provider reference management.
- Webhook verification.
- Payout status reconciliation.
- Failed payout handling.
- Uncertain payout recovery.
- Safe retry.

## Phase 6 — Part 18 and Part 20 Integration

Implement approved integration with:

- Part 18 shared ledger infrastructure.
- Part 20 Operator revenue and settlement.

Do not create duplicate Driver payable or Operator payable balances.

## Phase 7 — Reconciliation, Monitoring & Hardening

Implement:

- Earning reconciliation.
- Payout reconciliation.
- Stale reservation recovery.
- Background job recovery.
- Financial audit reporting.
- Security hardening.
- Concurrency testing.
- Operational monitoring.

---

# 30\. Definition of Done

Part 19 is considered complete only when:

- Existing financial architecture has been audited.
- Driver earning ownership is clearly defined.
- Driver payable ownership is clearly defined.
- Earning policies are configurable and versioned.
- Earnings are generated from authoritative completed Rides.
- Final fare references are preserved.
- Duplicate Ride earnings are prevented.
- Historical earnings remain immutable.
- Adjustments and reversals are traceable.
- Payable balances are ledger-backed.
- Payout reservations are atomic.
- Duplicate payouts are prevented.
- Payout status transitions are enforced.
- Uncertain transfers are reconciled before retry.
- Failed payouts release reservations safely.
- Payout destination information is protected.
- Operator and Fleet Manager access is properly scoped.
- Part 18 integration does not create duplicate payable balances.
- Part 20 integration follows approved financial ownership.
- Audit records are complete.
- Automated tests pass.
- All tests use isolated local infrastructure.
- No production or hosted database is used for testing.
- No real bank transfer is executed during development tests.
- Documentation reflects the actual implementation.

---

# 31\. Final Architecture Principles

1. Driver earning calculation belongs exclusively to Part 19.
2. Driver earnings must originate from authoritative completed Ride records.
3. Part 13 remains the authority for Ride lifecycle and completion.
4. Part 16 remains the authority for final Ride fare.
5. Customer payment and Driver earning are separate financial processes.
6. Driver payable must have one authoritative source of truth.
7. Part 18 must not create a duplicate Driver payable balance.
8. A Driver Wallet must not be assumed without approval.
9. Historical earning calculations must remain immutable.
10. Earning policies must be versioned.
11. Payout requests must reserve payable funds atomically.
12. Payout processing must be idempotent.
13. Uncertain payout results must be reconciled before retrying.
14. Failed payouts must release reserved funds safely.
15. Operator and Fleet Manager access must respect Operator ownership and permissions.
16. Operator revenue and settlement must remain owned by Part 20.
17. External Customer payment processing must remain owned by Part 17.
18. Cancellation and refund policy must remain owned by Part 21.
19. Accounting, VAT, invoicing, and legal payment responsibility must follow approved professional guidance.
20. All financial operations must be auditable and recoverable.

---

# 32\. Related Backend Modules

This module depends on:

1. Part 1 – Basic Backend Setup
2. Driver Management
3. Operator Management
4. Part 6 – Driver–Operator Association
5. Part 13 – Ride Management
6. Part 14 – Ride Matching & Dispatch
7. Part 15 – Real-Time Location Tracking
8. Part 16 – Fare Calculation & Pricing
9. Part 17 – Payment Management
10. Part 18 – Wallet & Transaction Management
11. Part 20 – Operator Revenue & Settlement
12. Part 21 – Cancellation & Refund Management
13. Part 28 (Notification Management)
14. Part 24 (Admin Management)

## Next Recommended Specifications

- Part 20 – Operator Revenue & Settlement
- Part 21 – Cancellation & Refund Management
- Part 30 (Rating & Review Management)

---

# 33\. ADR Alignment (Phase 4)

**Release (ADR-007).** Part 19 is P1 and Release 2. It consumes catalogue events and is not required for Release 1. Part 21 and Part 17 work without it.

**Events (ADR-004).** Part 19 consumes `ride.completed` (Part 13), `fare.final.calculated` and `fare.adjusted` (Part 16), `payment.refund.succeeded` (Part 17) and `driver.account.status.changed` (Part 4). It publishes `earning.created`, `earning.available`, `earning.held`, `earning.reversed`, `earning.adjusted`, `payout.requested`, `payout.approved`, `payout.rejected`, `payout.succeeded` and `payout.failed` (Platform Event Catalogue §5.8).

| Decision | Change in this document |
| --- | --- |
| ADR-002 | `driverId` is `Driver.id` in every earning, payout and reservation record |
| ADR-004 | Events (this section and §2.1) |
| ADR-007 | Release 2 consumer |
| ADR-013 | Single ledger owned by Part 18 (§21.5, §21.2) |
