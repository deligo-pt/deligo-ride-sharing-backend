# Part 18 – Wallet & Transaction Management System

# Part 18 – Wallet & Transaction Management System

**Priority:** P0 (Release 1, ADR-007)  
**Module:** Wallet & Transaction Management  
**Platform:** Portugal TVDE Ride-Sharing Platform  
**Document Type:** Backend Functional & Technical Specification  
**Status:** Specification — Pending Existing Codebase Audit and Business Decisions

> **Implementation note (2026-12-23).** Where this specification differs, the code is as follows.
>
> - A booked ride can be paid from the wallet upfront, from its estimate.
> - A paid ride that ends without a trip is credited back automatically.
>
> Details: `docs/backend/modules/Part-18/04-WORKFLOWS.md`.

---

# 1\. Introduction

The Wallet & Transaction Management module is responsible for managing approved internal wallet accounts, wallet balances, reservations, and wallet-related financial transactions across the platform.

It provides a reliable and auditable financial transaction infrastructure for recording wallet credits, debits, reservations, releases, refunds, reversals, and authorized adjustments.

The system must maintain accurate financial records, prevent unauthorized financial operations, support concurrent transactions safely, and provide a complete history of wallet-related activities.

The module must follow a ledger-based architecture. Every completed financial movement must be traceable to its originating business operation.

## 1.1 Primary Objectives

- Manage approved Customer wallet accounts.
- Maintain accurate wallet balances.
- Support wallet credits and debits.
- Support wallet top-ups where approved.
- Support Customer wallet payments where enabled.
- Support wallet reservations and releases.
- Record approved wallet refunds.
- Support integration with Driver Earnings & Payout.
- Support authorized financial adjustments.
- Maintain immutable financial transaction history.
- Prevent duplicate financial operations.
- Support financial reconciliation.
- Provide audit-ready financial records.
- Enforce strict financial authorization and access control.

## 1.2 Architectural Position

Part 18 is the authoritative owner of:

- Wallet account lifecycle.
- Wallet balances.
- Available, pending, and reserved wallet amounts.
- Wallet reservations and releases.
- Wallet transaction records.
- Wallet-related ledger postings.
- Wallet balance reconciliation.
- Wallet-specific financial adjustments.

Part 18 must not become the owner of every financial balance across the platform.

Driver earnings, Operator revenue, settlements, payment processing, and ride fare calculation must remain under their respective modules.

---

# 2\. Relationship with Previous Modules

Part 18 depends on the financial and operational infrastructure established by Parts 13–17.

## 2.1 Part 13 – Ride Management

Part 13 owns:

- Ride lifecycle.
- Ride status transitions.
- Ride assignment integrity.
- Ride completion orchestration.
- Ride cancellation orchestration.
- Authoritative Ride state.

Part 18 must not:

- Change Ride status.
- Complete or cancel a Ride.
- Assign or reassign a Driver.
- Independently determine whether a Ride is financially completed.

Part 13 or the appropriate orchestration layer may request a wallet payment or reservation using an authorized payment instruction.

## 2.2 Part 14 – Ride Matching & Dispatch

Part 14 owns:

- Driver availability.
- Driver discovery.
- Candidate selection.
- Matching and ranking.
- Ride offers.
- Dispatch and reassignment.

Part 18 has no responsibility for Driver discovery, availability, matching, or dispatch.

## 2.3 Part 15 – Real-Time Location Tracking

Part 15 owns:

- GPS ingestion and validation.
- Latest Driver location.
- Location freshness.
- Location history.
- Live tracking.
- Geofence verification.

Part 18 does not consume raw GPS data to calculate earnings or wallet balances.

## 2.4 Part 16 – Fare Calculation & Pricing

Part 16 is the authoritative owner of:

- Pricing configuration.
- Fare estimation.
- Final fare calculation.
- Fare breakdown.
- Pricing snapshots.
- Approved fare adjustments.

Part 18 must receive the final payable amount from the appropriate payment orchestration flow.

Part 18 must not:

- Calculate ride fares.
- Recalculate distance or duration.
- Apply pricing rules.
- Calculate Driver entitlement.
- Determine Operator revenue.

## 2.5 Part 17 – Payment Management

Part 17 owns:

- External payment gateway integration.
- Payment sessions.
- Payment attempts.
- Payment authorization and capture where supported.
- Payment confirmation.
- Payment webhooks.
- External payment reconciliation.
- External gateway refund execution.
- Payment failure and retry handling.

Part 18 owns internal wallet transactions.

Examples:

| Operation | Responsible Module |
| --- | --- |
| Customer card payment | Part 17 |
| Customer wallet top-up payment | Part 17 |
| Credit Customer wallet after confirmed top-up | Part 18 |
| Pay ride using external card | Part 17 |
| Reserve Customer wallet balance | Part 18 |
| Record wallet debit | Part 18 |
| External gateway refund | Part 17 |
| Approved refund credited to wallet | Part 18 |

Part 17 and Part 18 must communicate through explicit, idempotent financial instructions or events.

Neither module may independently duplicate the other's transaction ownership.

---

# 3\. Module Ownership Boundaries

Clear ownership is mandatory to prevent duplicate financial logic.

## 3.1 Part 18 Owns

- Wallet creation and lifecycle.
- Wallet account status.
- Wallet balance calculation.
- Available and reserved balance management.
- Wallet reservations.
- Wallet credits and debits.
- Wallet transaction history.
- Wallet ledger postings.
- Wallet transaction reversals.
- Wallet reconciliation.
- Wallet-specific adjustments.

## 3.2 Part 18 Does Not Own

| Responsibility | Owner |
| --- | --- |
| Ride lifecycle and completion | Part 13 |
| Driver availability and dispatch | Part 14 |
| GPS and trip location data | Part 15 |
| Fare calculation | Part 16 |
| External payment processing | Part 17 |
| Driver earning calculation | Part 19 |
| Driver payout calculation and execution | Part 19 |
| Operator revenue and settlement | Part 20 |
| Cancellation/refund policy and orchestration | Part 21 |
| Notification delivery | Notification Module |

## 3.3 Financial Ownership Principle

A wallet account, a payable balance, a settlement record, and a general ledger account are not interchangeable concepts.

The system must distinguish:

- Customer prepaid wallet balance.
- Driver earning entitlement.
- Driver payable balance.
- Operator payable balance.
- Platform revenue.
- Payment gateway clearing.
- Refund liability.
- Promotional credit.
- Other approved accounting accounts.

A financial amount must not be represented as a wallet balance simply because it is owed to someone.

---

# 4\. User Roles & Responsibilities

The platform currently supports the following roles:

- CUSTOMER
- DRIVER
- TVDE_OPERATOR
- FLEET_MANAGER
- ADMIN
- SUPER_ADMIN

TVDE_OPERATOR represents a business entity in the platform architecture. Operator financial records must be associated with the appropriate Operator entity, not treated as an ordinary User wallet by default.

## 4.1 CUSTOMER

Customers may:

- View their own wallet balance.
- View their own wallet transaction history.
- Initiate wallet top-ups where enabled.
- Use available wallet balance for eligible payments.
- Receive approved wallet refunds.
- View wallet credit and debit details.

Customers must only access their own wallet.

## 4.2 DRIVER

Drivers may:

- View permitted earning summaries.
- View permitted financial transaction history.
- View available payout information.
- View approved deductions and adjustments.
- View payout-related transaction references.

Driver earnings and payout balances are owned by Part 19.

A Driver must not directly modify financial balances.

Part 18 must not automatically create a DRIVER_WALLET until the Driver Earnings & Payout accounting model confirms that an actual wallet account is required.

## 4.3 TVDE_OPERATOR

TVDE Operators may:

- View authorized Operator financial summaries.
- View permitted settlement information.
- View authorized financial transaction records.
- View relevant Driver financial summaries where permitted.

Operator revenue and settlement are owned by Part 20.

An Operator must not automatically receive an OPERATOR_WALLET.

## 4.4 FLEET_MANAGER

Fleet Managers may:

- View permitted financial summaries for their assigned Operator.
- View authorized Driver financial summaries.
- Access permitted financial transaction information.

Access must respect Operator membership and permissions.

A Fleet Manager must not access another Operator's financial records or independently modify financial balances.

## 4.5 ADMIN

Authorized Admin users may:

- View permitted wallet records.
- Investigate wallet discrepancies.
- Review financial transaction failures.
- Review adjustment requests.
- Perform approved wallet adjustments.
- View reconciliation results.

Sensitive operations must require explicit permissions.

## 4.6 SUPER_ADMIN

Super Admins may:

- Manage approved global wallet configuration.
- Review platform-wide wallet operations.
- Manage sensitive financial permissions.
- Authorize exceptional wallet operations.
- Review audit and reconciliation records.

All privileged financial actions must be recorded in the audit log.

---

# 5\. Wallet Architecture

The system must use a ledger-based architecture.

The financial ledger is the authoritative record of wallet-related financial movements.

A cached wallet balance may be maintained for performance, but it must remain verifiable against the ledger.

## 5.1 Main Components

### Wallet Service

Responsible for:

- Wallet creation.
- Wallet retrieval.
- Wallet status management.
- Wallet ownership validation.
- Balance retrieval.

### Wallet Transaction Service

Responsible for:

- Wallet credits.
- Wallet debits.
- Wallet transaction lifecycle.
- Transaction idempotency.
- Transaction history.

### Ledger Service

Responsible for:

- Ledger transaction creation.
- Ledger entry creation.
- Double-entry validation where configured.
- Immutable financial records.
- Ledger balance calculation.

### Wallet Reservation Service

Responsible for:

- Reserving available wallet balance.
- Releasing reserved balance.
- Finalizing reservations.
- Preventing duplicate reservation operations.

### Wallet Integration Service

Responsible for processing approved instructions from:

- Part 17 Payment Management.
- Part 19 Driver Earnings & Payout, if the approved financial design uses Part 18 ledger posting.
- Part 21 Cancellation & Refund Management.
- Other explicitly authorized financial workflows.

### Reconciliation Service

Responsible for:

- Comparing cached balances against ledger balances.
- Detecting inconsistent transactions.
- Detecting incomplete wallet operations.
- Recording reconciliation results.

### Financial Adjustment Service

Responsible for authorized wallet-specific financial corrections.

## 5.2 Wallet Types

The platform may support the following wallet types, subject to business and accounting approval.

| Wallet Type | Purpose | Initial Position |
| --- | --- | --- |
| CUSTOMER_WALLET | Customer prepaid balance | Candidate |
| DRIVER_WALLET | Driver-held wallet balance | Not approved by default |
| OPERATOR_WALLET | Operator-held wallet balance | Not approved by default |
| PLATFORM_WALLET | Internal platform financial account | Not automatically a wallet |

Important:

A LedgerAccount is not necessarily a Wallet.

Platform Revenue, Driver Payable, Operator Payable, Payment Gateway Clearing, and Refund Clearing should normally be represented as accounting ledger accounts rather than user-facing wallet accounts.

The final wallet types must follow the approved financial model.

---

# 6\. Wallet Creation & Management

A wallet may be created automatically when an eligible account is registered or when the wallet feature is first used.

Wallet creation must follow an approved wallet policy.

## 6.1 Wallet Model

Suggested fields:

| Field | Description |
| --- | --- |
| id  | Wallet ID |
| walletReference | Unique wallet reference |
| ownerId | Wallet owner ID. For `ownerType` CUSTOMER this is `Customer.id`, not `User.id` (ADR-001) |
| ownerType | CUSTOMER or another explicitly approved owner type |
| walletType | Wallet category |
| currency | Wallet currency |
| availableBalance | Cached available balance |
| pendingBalance | Cached pending amount, if supported |
| reservedBalance | Cached reserved amount |
| status | Wallet status |
| createdAt | Creation timestamp |
| updatedAt | Last update timestamp |

The actual schema must be reconciled with the existing Prisma models before implementation.

## 6.2 Wallet Statuses

| Status | Description |
| --- | --- |
| ACTIVE | Wallet can perform permitted operations |
| FROZEN | Wallet operations are temporarily restricted |
| SUSPENDED | Wallet is suspended pending review |
| CLOSED | Wallet is permanently closed for normal operations |

## 6.3 Wallet Status Rules

- Only ACTIVE wallets may perform normal wallet operations.
- FROZEN wallets must reject restricted operations.
- SUSPENDED wallets require authorized review.
- CLOSED wallets must reject new normal transactions.
- Historical transactions must remain accessible according to retention policy.
- Wallet closure must not delete financial history.
- Existing reservations must be resolved according to an authorized closure workflow.

## 6.4 Wallet Ownership

- Every wallet must have a valid owner.
- Wallet ownership must be immutable after creation unless an explicit migration or correction workflow is approved.
- A wallet must not be shared between unrelated Customers.
- Duplicate wallets for the same owner, wallet type, and currency must be prevented where the business model requires a single wallet.
- Wallet ownership must be validated for every operation.

---

# 7\. Wallet Balance Management

The system must maintain accurate wallet balances.

## 7.1 Balance Types

### Ledger Balance

The total balance represented by completed ledger movements.

### Available Balance

The amount currently available for permitted wallet operations.

### Pending Balance

An amount awaiting confirmation or release where the approved financial model requires it.

### Reserved Balance

An amount temporarily locked for an operation, such as a wallet payment.

## 7.2 Balance Calculation

A simplified wallet balance calculation:

```
Ledger Balance = Total Credits - Total Debits
```

For wallets supporting reservations:

```
Available Balance = Ledger Balance - Reserved Balance - Restricted Amount
```

The exact treatment of pending balances must be defined by the approved accounting model.

Pending amounts must not automatically be treated as available funds.

## 7.3 Balance Update Rules

- Every completed balance movement must have corresponding ledger entries.
- Direct balance updates without a financial transaction are prohibited.
- Balance updates must be atomic.
- Negative balances must be prevented unless explicitly approved.
- Concurrent operations must not produce incorrect balances.
- Every movement must reference its originating business operation.
- Cached balances must be rebuildable from authoritative ledger records.
- Other modules must not directly update wallet balance fields.

## 7.4 Monetary Representation

All financial calculations must use safe monetary arithmetic.

Requirements:

- Never use JavaScript floating-point arithmetic for financial amounts.
- Use integer minor units or an appropriate exact decimal representation.
- Store currency explicitly.
- Validate currency consistency.
- Define rounding rules centrally.
- Do not assume all future wallet accounts will use EUR.
- Do not introduce multi-currency conversion without an approved exchange-rate model.

EUR is the expected primary currency for the Portugal platform, but the final currency configuration must follow existing platform settings and business approval.

---

# 8\. Ledger-Based Transaction Architecture

The system must implement an immutable financial ledger.

Every completed wallet movement must be traceable to a ledger transaction.

## 8.1 Ledger Principles

- Ledger entries must not be silently edited or deleted.
- Corrections must use reversal or adjustment entries.
- Every financial transaction must have a unique reference.
- Every transaction must identify its source.
- Every transaction must record its currency.
- Related financial entries must be processed atomically.
- Historical records must remain traceable.
- Completed financial records must be immutable.
- Duplicate business events must not create duplicate ledger postings.

## 8.2 Transaction Types

Suggested wallet transaction types:

| Type | Description |
| --- | --- |
| CREDIT | Increase wallet balance |
| DEBIT | Decrease wallet balance |
| TOP_UP | Customer wallet funding |
| RIDE_PAYMENT | Wallet payment for an eligible Ride |
| REFUND | Approved refund credit |
| ADJUSTMENT | Authorized wallet correction |
| REVERSAL | Reversal of an earlier transaction |
| RESERVATION | Temporary wallet balance reservation |
| RELEASE | Release of reserved wallet balance |

The following financial concepts may appear in the wider accounting ledger but must not automatically be treated as wallet transaction types:

- DRIVER_EARNING
- DRIVER_PAYOUT
- OPERATOR_SETTLEMENT
- PLATFORM_COMMISSION
- FLEET_COMMISSION
- VAT
- PLATFORM_REVENUE

Their financial ownership belongs to the relevant modules and approved accounting model.

## 8.3 Transaction Statuses

Suggested statuses:

| Status | Description |
| --- | --- |
| PENDING | Transaction created |
| PROCESSING | Transaction is being processed |
| COMPLETED | Transaction successfully completed |
| FAILED | Transaction failed |
| CANCELLED | Transaction cancelled |
| REVERSED | Transaction reversed through a separate financial operation |

A completed transaction must never be silently changed to FAILED.

A reversal must preserve the original transaction.

## 8.4 Transaction Source

Every financial transaction should identify its source.

Possible source types:

- WALLET_TOP_UP
- WALLET_PAYMENT
- PAYMENT_CONFIRMATION
- APPROVED_REFUND
- FINANCIAL_ADJUSTMENT
- WALLET_RESERVATION
- WALLET_RELEASE
- APPROVED_EXTERNAL_FINANCIAL_EVENT

The final source types must follow the existing application conventions.

---

# 9\. Double-Entry Ledger

The platform should use a double-entry ledger for financial accounting where supported by the approved accounting architecture.

Each completed financial journal must satisfy:

```
Total Debits = Total Credits
```

## 9.1 Illustrative Example

A Customer uses €15 from their wallet for a Ride.

Illustrative journal:

| Account | Debit | Credit |
| --- | ---: | ---: |
| Customer Wallet Liability | €15 | —   |
| Ride Payment Clearing | —   | €15 |

This is an architectural illustration only.

The final accounting treatment, account ownership, and chart of accounts must be approved by the Portugal-qualified accountant.

## 9.2 Possible Ledger Accounts

Possible internal accounts include:

- Customer Wallet Liability.
- Driver Payable.
- Operator Payable.
- Platform Revenue.
- Payment Gateway Clearing.
- Refund Clearing.
- Promotional Credit.
- Financial Adjustment Account.

These accounts are not automatically wallet accounts.

The actual chart of accounts must be defined with the accounting team.

## 9.3 Ledger Models

### LedgerAccount

Suggested fields:

- id
- accountCode
- accountName
- accountType
- currency
- status
- createdAt
- updatedAt

### LedgerTransaction

Suggested fields:

- id
- transactionReference
- sourceType
- sourceId
- description
- currency
- status
- idempotencyKey
- createdAt
- completedAt

### LedgerEntry

Suggested fields:

- id
- ledgerTransactionId
- accountId
- debitAmount
- creditAmount
- currency
- createdAt

Every completed journal must satisfy the configured balancing rules.

The final data model must avoid duplicate representations of the same financial fact.

---

# 10\. Customer Wallet Top-up

The platform may allow Customers to add funds to their wallet.

This feature must remain disabled until the business and relevant legal/accounting requirements have been reviewed and approved.

Customer prepaid funds may have regulatory and accounting implications in Portugal and the EU. The software architecture must not independently assume that wallet top-ups can be offered without further review.

## 10.1 Top-up Ownership

- Part 17 owns the external payment process.
- Part 18 owns the internal wallet credit.
- A trusted payment confirmation must authorize the wallet credit.
- A frontend success response is never sufficient proof of payment.

## 10.2 Top-up Flow

1. Customer requests a wallet top-up.
2. Backend validates the Customer and wallet.
3. Backend validates the amount and currency.
4. Part 18 creates a pending top-up instruction or transaction reference.
5. Part 17 initiates the external payment.
6. The payment provider processes the payment.
7. Part 17 verifies the payment result through its trusted confirmation workflow.
8. Part 17 publishes or invokes an authenticated, idempotent wallet credit instruction.
9. Part 18 validates the instruction and checks for duplicate processing.
10. Part 18 creates the wallet credit and ledger entries atomically.
11. Wallet balance is updated.
12. Customer receives confirmation through the notification system.

## 10.3 Top-up Validation

Validate:

- Customer account status.
- Wallet ownership.
- Wallet status.
- Minimum top-up amount.
- Maximum top-up amount.
- Currency.
- Payment reference.
- Approved payment method.
- Applicable business limits.
- Duplicate request prevention.

## 10.4 Top-up Rules

- Never credit a wallet based only on a frontend callback.
- Never credit a wallet based only on a payment session being created.
- Require trusted confirmation from Part 17.
- Duplicate webhooks must not create duplicate credits.
- Failed payments must not increase wallet balance.
- Delayed payment confirmation must be handled safely.
- Top-up refunds must follow the approved refund workflow.
- Every top-up must be traceable to its Part 17 payment reference.

---

# 11\. Customer Wallet Payment

Customers may use available wallet balance to pay for eligible Rides if this feature is approved.

Part 16 supplies the final payable amount.

Part 17 owns external payment processing.

Part 18 owns the internal wallet reservation and debit.

## 11.1 Wallet Payment Flow

1. Part 13 or the appropriate orchestration layer initiates the payment workflow.
2. Part 16 supplies the authoritative payable amount.
3. The payment workflow determines the permitted payment sources.
4. Part 18 validates Customer wallet ownership and status.
5. Part 18 checks available balance.
6. Part 18 reserves the required amount or performs an approved atomic debit.
7. Part 17 processes any external payment amount, if required.
8. The orchestration layer determines the final payment outcome.
9. Part 18 finalizes the wallet debit or releases the reservation.
10. Part 18 records the final ledger entries.
11. The Customer receives the appropriate transaction confirmation.

The exact order of reservation, external payment, and finalization must be designed to avoid charging the Customer twice or leaving funds permanently reserved.

## 11.2 Insufficient Balance

If the available balance is insufficient:

- Reject the wallet-only payment.
- Allow another approved payment method if available.
- Support split payment only if explicitly approved.
- Do not create an incomplete debit.
- Do not allow concurrent requests to spend the same available balance.

## 11.3 Split Payment

The platform may support a combination of wallet balance and external payment.

Illustrative example:

- Final Ride payable amount: €25.
- Customer wallet balance: €10.
- Wallet contribution: €10.
- External payment: €15.

The system must ensure:

```
Wallet Contribution + External Payment = Final Payable Amount
```

Requirements:

- Each payment source must have its own traceable reference.
- The total collected amount must not exceed the final payable amount.
- Duplicate payment processing must be prevented.
- Failed external payment must not leave an inconsistent wallet debit.
- Reservation release or debit reversal must follow the approved failure workflow.

Split payment must remain disabled until the business confirms its rules.

---

# 12\. Wallet Reservations

Wallet reservations temporarily prevent reserved funds from being spent by another operation.

Reservations are useful when an operation requires a multi-step payment process.

## 12.1 Reservation Lifecycle

Suggested statuses:

| Status | Description |
| --- | --- |
| ACTIVE | Funds are reserved |
| CONSUMED | Reserved funds have been used |
| RELEASED | Reserved funds have been returned to available balance |
| EXPIRED | Reservation expired and was safely released |

## 12.2 Reservation Rules

- A reservation must have a unique reference.
- A reservation must identify its source operation.
- Reserved funds must not be available for another debit.
- Reservation creation must be atomic.
- A reservation must not exceed the available balance.
- A reservation must be consumed or released only once.
- Expiration must be safe for repeated job execution.
- Reservation history must remain auditable.

## 12.3 WalletReservation Model

Suggested fields:

- id
- reservationReference
- walletId
- amount
- currency
- sourceType
- sourceId
- status
- expiresAt
- consumedAt
- releasedAt
- createdAt
- updatedAt

The actual schema must be reconciled with existing models.

---

# 13\. Driver Earnings Integration

Driver earning calculation and entitlement belong to Part 19 – Driver Earnings & Payout.

Part 18 must not independently calculate how much a Driver earns from a Ride.

## 13.1 Responsibility Separation

| Responsibility | Owner |
| --- | --- |
| Final Ride fare | Part 16 |
| Driver earning calculation | Part 19 |
| Driver earning approval and availability rules | Part 19 |
| Driver payout calculation and execution | Part 19 |
| Wallet transaction posting, if applicable | Part 18 |
| General ledger posting infrastructure (single ledger, ADR-013) | Part 18 |

## 13.2 Integration Flow

If the approved financial design uses Part 18 ledger posting:

1. Ride is completed through Part 13.
2. Final fare is calculated by Part 16.
3. Part 19 calculates Driver entitlement.
4. Part 19 determines the earning status and payable amount.
5. Part 19 publishes an approved, idempotent financial instruction.
6. Part 18 validates the instruction.
7. Part 18 records the relevant ledger movement where its ledger is the approved posting owner.
8. The originating earning reference is preserved.
9. Part 19 remains responsible for Driver earning and payout status.

## 13.3 Driver Financial Balance

The Driver Earnings module may expose:

- Pending earnings.
- Available earnings.
- Reserved payout amount.
- Paid-out amount.
- Deductions.
- Adjustments.

These values must be calculated and owned by Part 19.

Part 18 must not create a duplicate Driver balance or a second source of truth.

## 13.4 Driver Wallet Decision

A DRIVER_WALLET must not be implemented by default.

The business and accounting team must decide whether Driver funds are represented as:

- An earning/payable subledger managed by Part 19.
- A genuine internal wallet managed by Part 18.
- Another approved financial account structure.

The decision must be made before implementing Driver wallet functionality.

---

# 14\. Operator & Fleet Financial Integration

Operator revenue and settlement belong to Part 20 – Operator Revenue & Settlement.

Part 18 must not calculate:

- Operator revenue.
- Platform commission.
- Fleet commission.
- Driver entitlement.
- Operator settlement amount.
- VAT allocation.
- Fleet payout.
- Operator payout.

## 14.1 Operator Financial Information

Part 20 may manage:

- Operator payable.
- Operator settlement.
- Platform commission.
- Fleet commission.
- Driver payable.
- Financial adjustments.
- Settlement history.

## 14.2 Part 18 Integration

**ADR-013.** Part 18 owns the single `LedgerEntry` model and the chart of accounts. Part 20 posts to it through account codes and keeps its own Operator payable and settlement records. No second ledger exists.

Part 20 remains responsible for Operator financial calculations and settlement lifecycle.

An Operator payable must not automatically become an OPERATOR_WALLET balance.

## 14.3 Fleet Manager Access

Fleet Managers may view authorized financial information for their assigned Operator.

Access must respect:

- Operator ownership.
- OperatorMember permissions.
- Active membership.
- Resource-level authorization.

Fleet Managers must not independently modify Operator financial balances or settlement records unless explicitly authorized by the relevant financial workflow.

## 14.4 Financial Separation

The system must distinguish:

- Platform revenue.
- Operator entitlement.
- Fleet commission.
- Driver entitlement.
- Taxes.
- Pass-through charges.
- Customer wallet liability.

These values must not be combined into a generic wallet balance without an approved accounting model.

---

# 15\. Refund & Reversal Integration

Refund policy and refund orchestration belong to Part 21 – Cancellation & Refund Management.

External gateway refund execution belongs to Part 17.

Part 18 is responsible only for approved internal wallet credits, debits, and ledger corrections.

## 15.1 Refund Ownership

| Responsibility | Owner |
| --- | --- |
| Refund eligibility and policy | Part 21 |
| Refund orchestration | Part 21 |
| External gateway refund execution | Part 17 |
| Customer wallet refund credit | Part 18 |
| Ledger reversal or correction | Relevant ledger owner |

## 15.2 Wallet Refund Flow

When an approved refund is to be credited to the Customer wallet:

1. Part 21 determines refund eligibility and amount.
2. Part 21 issues an authorized refund instruction.
3. Part 18 validates the instruction.
4. Part 18 validates the original transaction.
5. Part 18 checks previously processed refunds.
6. Part 18 validates the remaining refundable amount.
7. Part 18 creates the refund credit.
8. Part 18 records the corresponding ledger entries.
9. Wallet balance is updated atomically.
10. The refund reference is linked to the original transaction.
11. The Customer receives confirmation.

## 15.3 Refund Rules

- Refund instructions must be idempotent.
- Duplicate refund instructions must not create duplicate credits.
- Partial refunds must be supported where approved.
- Total refunds must not exceed the permitted refundable amount.
- Refund currency must match the original transaction unless an approved conversion workflow exists.
- Refund history must remain traceable.
- A refund must not silently modify the original transaction.

## 15.4 Transaction Reversal

When a completed wallet transaction must be corrected:

- Preserve the original transaction.
- Create a separate reversal transaction.
- Link the reversal to the original transaction.
- Record the reason.
- Record the authorized actor or source.
- Record the reversal amount and currency.
- Create replacement entries where necessary.
- Preserve the complete financial history.

A reversal is a ledger correction mechanism. It does not independently determine refund eligibility or cancellation policy.

---

# 16\. Manual Financial Adjustments

Authorized Admin users may need to correct wallet-related financial records.

## 16.1 Adjustment Scenarios

- Verified incorrect wallet debit.
- Verified missing wallet credit.
- Approved Customer compensation.
- Reconciliation correction.
- Authorized operational adjustment.

## 16.2 Adjustment Requirements

Every adjustment must include:

- Wallet ID.
- Original transaction reference, if applicable.
- Adjustment reference.
- Adjustment amount.
- Currency.
- Adjustment type.
- Reason.
- Supporting reference or evidence.
- Requested by.
- Approved by, where required.
- Created timestamp.
- Approval timestamp, where applicable.

## 16.3 Adjustment Security

- Adjustment permissions must be explicit.
- Sensitive adjustments must support maker-checker approval.
- A user must not approve their own adjustment where separation of duties is required.
- Every adjustment must be auditable.
- The original transaction history must remain unchanged.
- Adjustment operations must be idempotent.
- Adjustments must use the same atomic ledger posting rules as other financial operations.

---

# 17\. Transaction History

Customers and authorized internal users must be able to view relevant wallet transaction history.

## 17.1 Transaction Information

A wallet transaction may include:

- Transaction ID.
- Transaction reference.
- Wallet reference.
- Transaction type.
- Direction.
- Amount.
- Currency.
- Transaction status.
- Source type.
- Source reference.
- Related Ride reference, where applicable.
- Related payment reference, where applicable.
- Related refund reference, where applicable.
- Description.
- Created timestamp.
- Completed timestamp.

## 17.2 Transaction History Rules

- Users may access only authorized records.
- Transaction history must support pagination.
- Filtering by date, type, and status should be supported.
- Sensitive payment credentials must never be exposed.
- Internal accounting details must not be exposed to unauthorized users.
- Transaction records must remain consistent with ledger entries.
- Reversed transactions must remain visible with their reversal references.

---

# 18\. Suggested Database Models

The following models are conceptual proposals, not instructions to create duplicate models.

Before implementation, the existing Prisma schema and financial modules must be audited.

## 18.1 Wallet

Stores wallet ownership, type, currency, status, and cached balances.

Possible fields:

- id
- walletReference
- ownerId
- ownerType
- walletType
- currency
- availableBalance
- pendingBalance
- reservedBalance
- status
- createdAt
- updatedAt

## 18.2 WalletTransaction

Stores business-level wallet transaction information.

Possible fields:

- id
- transactionReference
- walletId
- type
- direction
- amount
- currency
- status
- sourceType
- sourceId
- idempotencyKey
- description
- createdAt
- completedAt

## 18.3 LedgerAccount

Stores financial account definitions.

Possible fields:

- id
- accountCode
- accountName
- accountType
- currency
- status
- createdAt
- updatedAt

## 18.4 LedgerTransaction

Stores a balanced financial journal.

Possible fields:

- id
- transactionReference
- sourceType
- sourceId
- currency
- status
- idempotencyKey
- createdAt
- completedAt

## 18.5 LedgerEntry

Stores debit and credit entries.

Possible fields:

- id
- ledgerTransactionId
- accountId
- debitAmount
- creditAmount
- currency
- createdAt

## 18.6 WalletReservation

Stores temporarily reserved wallet balances.

## 18.7 WalletAdjustment

Stores authorized wallet-specific financial adjustments.

## 18.8 Model Design Rules

- Avoid duplicate financial records.
- Avoid storing the same authoritative amount independently in multiple modules.
- Use appropriate unique constraints.
- Use foreign keys and indexes.
- Preserve financial history.
- Ensure wallet balance consistency with ledger records.
- Use database transactions for related financial operations.
- Follow existing Prisma naming and schema conventions.

---

# 19\. Suggested API Endpoints

These endpoints are proposals only.

The existing backend routes and conventions must be audited before adding new endpoints.

## 19.1 Customer APIs

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | /wallet | Get Customer wallet |
| GET | /wallet/balance | Get available balance |
| GET | /wallet/transactions | Get wallet transaction history |
| POST | /wallet/top-up | Initiate wallet top-up, if enabled |
| POST | /wallet/payments | Initiate wallet payment, if enabled |

## 19.2 Driver APIs

Driver earning and payout endpoints belong to Part 19.

Part 18 should expose only wallet-related information if a genuine Driver wallet is approved.

Do not duplicate Part 19 earning endpoints.

## 19.3 Operator APIs

Operator financial summary and settlement endpoints belong to Part 20.

Part 18 must not create duplicate Operator financial endpoints.

## 19.4 Fleet Manager APIs

Fleet financial information must be exposed through the appropriate Operator/Fleet financial module with membership-based authorization.

## 19.5 Admin APIs

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | /admin/wallets | Search permitted wallets |
| GET | /admin/wallets/:walletId | View wallet details |
| GET | /admin/wallets/:walletId/transactions | View wallet transactions |
| POST | /admin/wallets/:walletId/adjustments | Request or create authorized adjustment |
| GET | /admin/ledger/transactions | View permitted ledger transactions |
| GET | /admin/ledger/reconciliation | View reconciliation results |

All financial endpoints must enforce:

- Authentication.
- Role-based authorization.
- Resource-level authorization.
- Wallet ownership validation.
- Operator ownership validation where applicable.
- Explicit financial permissions.
- Audit logging for privileged actions.

---

# 20\. Transaction Processing & Concurrency

Financial operations must be safe under concurrent requests.

The system must handle:

- Two simultaneous wallet debits.
- Duplicate top-up webhook events.
- Duplicate wallet payment events.
- Concurrent refund instructions.
- Concurrent balance reservations.
- Duplicate earning-related ledger instructions.
- Worker retries.
- Database transaction interruptions.
- Delayed external payment confirmation.
- Partial processing failures.

## 20.1 Required Practices

- Database transactions.
- Atomic balance updates.
- Idempotency keys.
- Unique transaction references.
- Conditional balance checks.
- Immutable ledger entries.
- Transactional Outbox where asynchronous delivery is required.
- Retry-safe background processing.
- Explicit transaction state transitions.
- Database-level concurrency protection.

## 20.2 Preventing Negative Balances

For wallets that do not support overdrafts:

- Check available balance within the same atomic transaction as the reservation or debit.
- Prevent concurrent debits from exceeding available funds.
- Reject insufficient-balance operations.
- Maintain consistency between cached balances and ledger entries.
- Do not rely on a simple read-then-write balance check.

## 20.3 Idempotency

Every externally triggered financial operation must have a stable idempotency reference.

Examples:

- Payment top-up confirmation.
- Wallet payment instruction.
- Refund credit instruction.
- Wallet reservation.
- Reservation release.
- Financial adjustment.

The same instruction must never create multiple completed financial movements.

Idempotency records must remain available for the required financial recovery and audit period.

A short-lived cache must not be the only protection against duplicate financial operations.

---

# 21\. Financial Reconciliation

The system must periodically reconcile wallet balances against ledger entries.

## 21.1 Reconciliation Objectives

- Detect incorrect cached balances.
- Detect missing ledger entries.
- Detect duplicate transactions.
- Detect unbalanced journals.
- Detect incomplete wallet operations.
- Detect inconsistent refund records.
- Detect expired or unresolved reservations.
- Detect discrepancies between payment instructions and wallet credits.

## 21.2 Reconciliation Process

1. Retrieve eligible wallet records.
2. Calculate authoritative ledger balances.
3. Compare ledger balances with cached wallet balances.
4. Identify discrepancies.
5. Record reconciliation results.
6. Generate operational alerts.
7. Investigate unresolved discrepancies.
8. Apply authorized corrections where necessary.

## 21.3 Reconciliation Rules

- Ledger records remain authoritative.
- Cached balances may be rebuilt from ledger data.
- Reconciliation must not silently delete or alter ledger entries.
- Every correction must be recorded.
- Unresolved discrepancies must be escalated.
- Reconciliation must be safe for repeated execution.
- Multiple reconciliation workers must not process the same operation incorrectly.

## 21.4 Reconciliation Scope

Part 18 reconciles wallet and wallet-ledger consistency.

It must not independently reconcile:

- External gateway settlements owned by Part 17.
- Driver earning calculations owned by Part 19.
- Operator settlements owned by Part 20.

Cross-module reconciliation must use explicit references and ownership boundaries.

---

# 22\. Security & Compliance

The system must implement:

- Authenticated wallet access.
- Resource-level authorization.
- Financial transaction authorization.
- Immutable ledger records.
- Secure financial data storage.
- Audit logging.
- Idempotent transaction processing.
- Currency validation.
- Rate limiting.
- Protection against duplicate credits and debits.
- Secure administrative adjustment workflows.
- Protection against unauthorized balance modification.
- Strict separation of Operator financial data.

## 22.1 GDPR & Financial Data

The platform must define:

- Financial record retention periods.
- Access control.
- Data minimization.
- Audit requirements.
- Data subject request handling.
- Secure archival policies.
- Appropriate deletion and anonymization policies.

Financial and accounting retention requirements must be reviewed with the relevant Portugal-qualified accountant and legal professionals.

## 22.2 Portugal/EU Business and Regulatory Review

The following matters must not be assumed by the backend implementation:

- Whether Customer prepaid wallet functionality is permitted under the intended business model.
- Whether wallet top-ups require additional regulatory arrangements.
- Legal ownership of Customer funds.
- Withdrawal and redemption requirements.
- Financial record retention obligations.
- VAT treatment.
- Accounting recognition.
- Treatment of promotional credits.
- Driver and Operator payable classification.

These decisions require appropriate Portugal-qualified legal and accounting review.

---

# 23\. Background Jobs

Suggested background jobs:

## 23.1 Wallet Reconciliation

- Compare wallet balances with ledger records.
- Detect discrepancies.
- Record reconciliation results.
- Generate alerts.

## 23.2 Pending Transaction Recovery

- Identify stuck wallet transactions.
- Retrieve related operation status.
- Complete or safely fail eligible transactions.
- Prevent duplicate processing.

## 23.3 Reservation Expiration

- Identify expired wallet reservations.
- Release reserved balances.
- Record release transactions.
- Ensure repeated execution does not release funds twice.

## 23.4 Financial Event Recovery

- Retry failed wallet ledger instructions.
- Retry approved refund credit instructions.
- Retry other authorized financial event processing.
- Ensure idempotent ledger posting.

## 23.5 Transaction Reporting

- Generate periodic wallet transaction summaries.
- Prepare wallet records for accounting review.
- Provide reconciliation reports.

All jobs must be safe for multiple worker instances and repeated execution.

Job execution must use reliable locking, idempotency, and recovery mechanisms consistent with the existing backend architecture.

---

# 24\. Monitoring & Analytics

The platform should monitor:

- Total active Customer wallets.
- Total Customer wallet balances.
- Total available wallet balances.
- Total reserved wallet balances.
- Wallet top-up volume.
- Wallet payment volume.
- Total wallet refunds.
- Total wallet adjustments.
- Failed wallet transactions.
- Pending wallet transactions.
- Expired reservations.
- Ledger balancing failures.
- Wallet reconciliation discrepancies.
- Negative balance attempts.
- Duplicate transaction attempts.
- Transaction processing latency.
- Financial event processing failures.

Reports must distinguish:

- Customer wallet liabilities.
- Driver payable balances.
- Operator payable balances.
- Platform revenue.
- Payment gateway clearing.
- Refund liabilities.
- Promotional credits.

A wallet balance report must not be presented as a complete platform financial statement.

---

# 25\. Testing Requirements

All financial functionality must have automated tests.

## 25.1 Wallet Creation

- Automatic wallet creation where enabled.
- Duplicate wallet prevention.
- Wallet currency validation.
- Wallet ownership validation.
- Wallet status validation.
- Wallet closure behavior.

## 25.2 Balance Management

- Correct ledger balance calculation.
- Available balance calculation.
- Credit operation.
- Debit operation.
- Insufficient balance.
- Negative balance prevention.
- Concurrent debit handling.
- Cached balance reconciliation.
- Currency mismatch rejection.

## 25.3 Top-up

- Successful confirmed top-up.
- Failed external payment.
- Duplicate payment confirmation.
- Duplicate webhook.
- Delayed webhook.
- Duplicate credit prevention.
- Invalid payment reference.
- Currency mismatch.
- Wallet suspended during confirmation.

## 25.4 Wallet Payment

- Full wallet payment.
- Insufficient balance.
- Split payment, if approved.
- Duplicate payment instruction.
- Concurrent wallet payment attempts.
- Failed external payment.
- Reservation release after failure.
- Successful reservation consumption.
- Payment reversal.

## 25.5 Wallet Reservations

- Successful reservation.
- Insufficient available balance.
- Concurrent reservation attempts.
- Duplicate reservation request.
- Successful reservation consumption.
- Reservation release.
- Duplicate release prevention.
- Reservation expiration.
- Worker retry behavior.

## 25.6 Driver Earnings Integration

Ledger posting follows ADR-013 (Part 18 is the single ledger):

- Valid earning instruction.
- Duplicate earning instruction.
- Failed ledger posting.
- Invalid source reference.
- Earning reversal instruction.
- Part 19 remains authoritative for earning status.

## 25.7 Refunds & Adjustments

- Full wallet refund.
- Partial wallet refund.
- Duplicate refund instruction.
- Refund exceeding the permitted amount.
- Invalid original transaction.
- Authorized adjustment.
- Unauthorized adjustment.
- Maker-checker approval.
- Reversal of completed transaction.

## 25.8 Ledger

- Balanced journal.
- Unbalanced journal rejection.
- Immutable transaction history.
- Ledger balance calculation.
- Cached balance reconciliation.
- Duplicate ledger posting prevention.
- Atomic rollback after transaction failure.

## 25.9 Security

- Customer accessing another Customer wallet.
- Driver accessing unauthorized financial records.
- Fleet Manager cross-Operator access.
- Unauthorized Admin adjustment.
- Unauthorized ledger modification.
- Unauthorized wallet status change.
- Unauthorized financial instruction.
- Invalid or replayed idempotency key.

## 25.10 Test Environment Requirements

All implementation tests must use:

- Local throwaway PostgreSQL database.
- Local Redis where required.
- Mocked payment provider responses.
- Mocked external financial integrations.
- Isolated test data.

Never use:

- Hosted Supabase or production databases.
- Real payment gateway credentials.
- Real financial transactions.
- Production customer or Driver records.

Do not read, print, or expose `.env` values or secrets during the audit or implementation.

---

# 26\. Pending Business & Accounting Decisions

The following decisions must be confirmed before enabling the relevant wallet features.

## 26.1 Customer Wallet

1. Will Customer Wallet be available at launch?
2. Will wallet top-up be supported?
3. Can Customers pay for Rides using wallet balance?
4. Will split payment be supported?
5. Can Customer wallet funds be withdrawn?
6. What are the minimum and maximum top-up amounts?
7. What are the maximum wallet balance limits?
8. Are wallet balances refundable?
9. Will wallet funds expire?
10. What happens to wallet funds when a Customer account is closed?

## 26.2 Driver Financial Model

11. Will Drivers have an actual internal wallet or only an earnings/payable ledger?
12. Will Driver earnings become available immediately after Ride completion?
13. Will earnings remain pending until payment confirmation or settlement?
14. Which module owns Driver payable balances?
15. Will Driver payouts be recorded in a shared ledger? *Resolved by ADR-013: yes, through the single Part 18 ledger. The accounting treatment of Driver funds (question 11) stays open.*

## 26.3 Operator & Fleet Financial Model

16. Will Operators have an actual internal wallet?
17. Will Fleet Managers have any independent financial balance?
18. How will Operator payable and Fleet commission be represented?
19. How will Driver payable be represented?
20. Which module owns Operator settlement?

## 26.4 Accounting & Ledger

21. Is double-entry accounting required for all wallet operations?
22. What is the approved chart of accounts?
23. What is the approved financial treatment for promotional credits?
24. How should platform revenue, Operator payable, Fleet commission, and Driver payable be represented?
25. How will VAT and other applicable taxes be represented?
26. What are the financial record retention requirements?
27. What is the approved reconciliation frequency?
28. Which adjustments require maker-checker approval?

## 26.5 Currency & Limits

29. Will wallets support multiple currencies?
30. Will negative balances be permitted for any account type?
31. What are the approved transaction limits?
32. What are the approved withdrawal and payout rules?

These decisions must be confirmed with the business team and a Portugal-qualified accountant.

The backend architecture must not independently determine legal ownership of funds, payment institution requirements, VAT treatment, or accounting recognition.

---

# 27\. Implementation Strategy

Implementation must begin with a read-only audit of the existing backend.

Do not immediately create new Wallet, Ledger, Transaction, or Financial services based only on this specification.

## Phase 1 — Existing Architecture Audit

Inspect:

- Existing Prisma schema.
- Existing wallet-related models.
- Existing payment models.
- Existing CheckoutSummary implementation.
- Existing Part 17 payment flow.
- Existing RedUniq integration.
- Existing financial transaction models.
- Existing Driver earnings and payout implementation, if present.
- Existing Operator payable and settlement implementation, if present.
- Existing audit log infrastructure.
- Existing Transactional Outbox implementation.
- Existing idempotency implementation.
- Existing background jobs.
- Existing financial APIs and permissions.

Audit objectives:

- Identify reusable models and services.
- Identify duplicated financial responsibilities.
- Identify ownership conflicts.
- Identify missing wallet capabilities.
- Identify schema and migration risks.
- Identify existing financial invariants.
- Identify integration dependencies.

The audit must produce a report containing:

1. Existing implementation.
2. Reusable components.
3. Missing functionality.
4. Conflicting or duplicated ownership.
5. Required changes.
6. Risks.
7. Recommended implementation sequence.

No code should be modified during this initial audit.

## Phase 2 — Wallet & Ledger Foundation

After audit approval:

- Implement or reconcile Wallet model.
- Implement wallet ownership rules.
- Implement wallet status lifecycle.
- Implement wallet transaction records.
- Implement ledger accounts and entries where required.
- Implement atomic financial posting.
- Implement idempotency.
- Implement balance calculation.
- Implement cached balance reconciliation.

## Phase 3 — Wallet Operations

Implement approved operations:

- Wallet credit.
- Wallet debit.
- Wallet reservation.
- Wallet release.
- Wallet transaction history.
- Wallet-specific adjustments.
- Transaction reversal.

## Phase 4 — Part 17 Payment Integration

Implement only approved integrations:

- Customer wallet top-up.
- Confirmed payment-to-wallet credit.
- Wallet-funded Ride payment.
- Split payment, if approved.
- Failure recovery.
- Duplicate event protection.

Do not duplicate Part 17 gateway logic.

## Phase 5 — Part 19 and Part 20 Integration

Integrate with Driver Earnings and Operator Revenue only after their ownership and accounting models are finalized.

Do not create Driver or Operator wallets before approval.

## Phase 6 — Reconciliation, Monitoring & Hardening

Implement:

- Wallet reconciliation.
- Pending transaction recovery.
- Reservation expiration.
- Financial event recovery.
- Audit reporting.
- Security hardening.
- Concurrency testing.
- Operational monitoring.

---

# 28\. Definition of Done

Part 18 is considered complete only when:

- Existing financial architecture has been audited.
- Wallet ownership is clearly defined.
- Wallet types are approved.
- Ledger architecture is implemented.
- Financial operations are atomic.
- Completed ledger entries are immutable.
- Duplicate financial operations are prevented.
- Negative balances are prevented where prohibited.
- Reservations are concurrency-safe.
- Wallet balances are reconcilable.
- Part 17 integration is idempotent.
- Refund integration respects Part 21 ownership.
- Driver earning ownership remains with Part 19.
- Operator settlement ownership remains with Part 20.
- Resource-level authorization is enforced.
- Financial audit records are complete.
- Automated tests pass.
- All tests use isolated local infrastructure.
- No production or hosted database is used for testing.
- No real payment transactions are executed during development tests.
- Documentation reflects the actual implementation.

---

# 29\. Final Architecture Principles

The Wallet & Transaction Management module must follow these principles:

1. Wallet management and financial ledger posting must have clear ownership.
2. The ledger must remain the authoritative financial record.
3. Completed financial entries must be immutable.
4. Corrections must use reversal or adjustment entries.
5. Every financial movement must have a traceable source.
6. Duplicate financial operations must be prevented.
7. All financial operations must be atomic.
8. Wallet reservations must be concurrency-safe.
9. Unauthorized negative balances must be prevented.
10. Cached balances must be reconcilable against ledger records.
11. Financial calculations must use safe monetary arithmetic.
12. Currency must be explicit.
13. Other modules must not directly mutate wallet balances.
14. Driver earnings must remain owned by Part 19.
15. Operator revenue and settlement must remain owned by Part 20.
16. External payment processing must remain owned by Part 17.
17. Refund policy must remain owned by Part 21.
18. Wallet accounts must not be confused with accounting ledger accounts.
19. Financial access must use strict resource-level authorization.
20. Portugal-specific legal and accounting decisions must receive appropriate professional approval.

---

# 30\. Related Implementation Documents

This module depends on:

1. Basic Backend Setup
2. Part 26 (Customer Management)
3. Ride Management — Part 13
4. Ride Matching & Dispatch — Part 14
5. Real-Time Location Tracking — Part 15
6. Fare Calculation & Pricing — Part 16
7. Payment Management — Part 17
8. Driver Earnings & Payout — Part 19
9. Operator Revenue & Settlement — Part 20
10. Cancellation & Refund Management — Part 21
11. Part 28 (Notification Management)
12. Part 24 (Admin Management)

## Next Recommended Specifications

- Part 19 – Driver Earnings & Payout
- Part 20 – Operator Revenue & Settlement
- Part 21 – Cancellation & Refund Management
- Part 30 (Rating & Review Management)

---

# 31\. ADR Alignment (Phase 4)

**Ledger (ADR-013).** `LedgerEntry` and the chart of accounts belong to Part 18. Parts 19 and 20 keep their operational tables (earnings, payouts, Operator revenue, settlements) and post movements through account codes. Every posting carries the source reference and idempotency key. The chart of accounts and the accounting treatment of Driver and Operator liabilities still need approval by the Portugal-qualified accountant (§26 Q22).

**Events (ADR-004).** Part 18 publishes `wallet.transaction.completed`, `wallet.transaction.failed`, `wallet.transaction.reversed`, `wallet.status.changed` and `ledger.entry.posted` (Platform Event Catalogue §5.7). It consumes `refund.requested` instructions for wallet refunds from Part 21 and `payment.*` outcomes from Part 17 where a wallet payment is used.

| Decision | Change in this document |
| --- | --- |
| ADR-001 | `ownerId` for a customer wallet is `Customer.id` (§6.1) |
| ADR-003 | Wallet refunds are executed here, not through `PaymentRefund` (§15) |
| ADR-004 | Events (this section) |
| ADR-007 | Part 18 is P0 and Release 1 (header) |
| ADR-013 | Single ledger (§13.1, §14.2, §25.6, §26 Q15) |
