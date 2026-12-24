# 00C – Platform Event Catalogue – TVDE Backend

**Platform:** Portugal TVDE Ride-Sharing Platform
**Priority:** P0
**Status:** Proposed. Created by ADR-004 (Phase 4). Event *names* and ownership are fixed by this catalogue. Payload field lists remain the responsibility of each owning specification, as marked below.
**Decision source:** [00B – Architecture Decision Log (ADR) – TVDE Backend](<00B – Architecture Decision Log (ADR) – TVDE Backend.md>), ADR-004.

---

## 1. Purpose and Scope

Phase 3 found four event-naming styles and no shared catalogue. Parts 16–21 described events only in prose ("Ride completed event"), and Part 13 and Part 14 used different names for the same occurrences.

This catalogue is the single index of **domain events** published through the transactional outbox. It does not replace each module's detailed payload contract. It fixes:

1. The naming convention.
2. The publishing owner of every event.
3. The canonical name for events previously named differently.
4. The minimum envelope every event carries.

It does not define Socket.IO transport events, BullMQ job names, or Notification template trigger keys. Those are separate namespaces (§6).

---

## 2. Naming Convention (ADR-004)

| Rule | Detail |
| --- | --- |
| Style | `lowercase.dotted` |
| Shape | `<domain>.<past-tense-event>` or `<domain>.<entity>.<past-tense-event>` |
| Segments | Lowercase letters, digits and underscores only. Maximum four segments |
| Tense | The last segment states something that has already happened (`requested`, `assigned`, `succeeded`, `changed`) |
| Forbidden | `PascalCase` (`RideRequested`), `UPPER_SNAKE` (`RIDE_REQUESTED`), and colon style (`ride:request`) as domain event names |
| Ownership | The module that commits the state change publishes the event. Consumers never publish on the owner's behalf |
| Change control | A new event, a renamed event, or a breaking payload change needs an update to this catalogue in the same change |

Settings keys (for example `dispatch.offer.timeout_seconds`) and permission codes (`admin:*:*`) share the dotted look but are not events. Settings keys end in a unit or type suffix and live in Part 25 (Global Settings).

---

## 3. Minimum Event Envelope

Every event published through the outbox must carry:

| Field | Rule |
| --- | --- |
| `eventId` | Unique and stable across redelivery. Consumers de-duplicate on it |
| `eventName` | A name from this catalogue |
| `eventVersion` | Integer, starting at 1 |
| `occurredAt` | UTC timestamp of the committed state change |
| `correlationId` | Carried from the originating request or job |
| `actor` | `actorType` and `actorId` where a human or service caused the change |
| Entity references | Identifiers per §4 |
| Minimal metadata | No unnecessary personal data |

Delivery rules (from Parts 13, 14 and 19):

- Delivery is at-least-once. Every consumer is idempotent.
- An event is never marked `PUBLISHED` without successful delivery. A `FAILED` event can be retried.
- A missing or delayed event must be recoverable without creating duplicate financial records.

---

## 4. Identifier Rules (ADR-001, ADR-002)

| Field in payloads | Means | Never means |
| --- | --- | --- |
| `customerId` | `Customer.id` | `User.id` |
| `driverId` | `Driver.id` | `User.id` |
| `userId` | `User.id` | — |
| `operatorId` | `Operator.id` as defined by Part 2 | — |
| `actorId` for staff | `User.id` of the acting admin | `AdminProfile.id` (Part 24 (Admin) §2.1 uses `User.id` for attribution) |

A payload that needs both identities carries both fields.

---

## 5. Catalogue

"Spec payload owner" is the document that must list the payload fields. "Status" is **Existing** when the name already appears in that spec, **Reconciled** when ADR-004 chose between conflicting names, and **New** when ADR-004 fixes a name for an event that was previously only described in prose.

### 5.1 Ride lifecycle (publisher: Part 13)

| Event | Trigger | Status | Primary consumers |
| --- | --- | --- | --- |
| `ride.requested` | Ride created in `REQUESTED` | Existing | Part 14 (optional), Notification, Reporting |
| `ride.search.started` | Ride enters `SEARCHING` | Existing | Part 14 starts or resumes the dispatch session |
| `ride.driver.assigned` | Part 13's atomic assignment commits | Existing | Part 14, Part 15, Notification, Part 17 |
| `ride.driver.reassigned` | An authorized reassignment releases and replaces the Driver before pickup | New | Part 14, Notification, Part 15 |
| `ride.driver.arrived` | Ride enters `DRIVER_ARRIVED` | Existing | Notification, Part 21 (no-show timers) |
| `ride.started` | Ride enters `IN_PROGRESS` | Existing | Part 15, Part 17, Notification |
| `ride.completed` | Ride enters `COMPLETED` | Existing | Part 16, Part 17, Part 19, Part 20, Part 21, Rating, Reporting |
| `ride.cancelled` | Ride enters `CANCELLED`. Payload carries `actorType` and a `terminationType` (`NORMAL` or `EXCEPTIONAL`, ADR-015) | Existing | Part 14, Part 21, Part 17, Notification |
| `ride.no_driver_found` | Ride enters `NO_DRIVER_FOUND` | New | Notification, Part 17 (release authorization) |
| `ride.expired` | Ride enters `EXPIRED` | New | Notification, Part 17 (release authorization) |

Spec payload owner: Part 13 §17.4. Part 13 is the only publisher of terminal Ride status (ADR-004, with Part 14 §10).

### 5.2 Dispatch (publisher: Part 14)

| Event | Trigger | Status | Previous name (Part 14 §13) |
| --- | --- | --- | --- |
| `dispatch.started` | Dispatch session created or resumed | Existing | `dispatch.started` |
| `dispatch.offer.created` | Offer persisted | Reconciled | `driver.offer.created` |
| `dispatch.offer.sent` | Offer delivered to the Driver | Reconciled | `driver.offer.sent` |
| `dispatch.offer.accepted` | Driver accepted | Reconciled | `driver.offer.accepted` |
| `dispatch.offer.rejected` | Driver rejected | Reconciled | `driver.offer.rejected` |
| `dispatch.offer.expired` | Offer timed out | Reconciled | `driver.offer.expired` |
| `dispatch.offer.withdrawn` | Offer withdrawn (Ride cancelled or assigned elsewhere) | New | — |
| `dispatch.assigned` | Part 13 confirmed the assignment and the session closed | Reconciled | `driver.assigned` |
| `dispatch.failed` | Search exhausted or session failed | Existing | `dispatch.failed` |
| `dispatch.restarted` | New search round after reassignment or recovery | Existing | `dispatch.restarted` |
| `driver.availability.changed` | Driver availability changed (Part 14 §6) | Existing | `driver.availability.changed` |

`ride.requested` is listed in Part 14 §13 as a consumed event, not a Part 14 publication.

### 5.3 Driver, eligibility and registration

| Event | Publisher | Status | Spec payload owner |
| --- | --- | --- | --- |
| `driver.registration.status.changed` | Part 4 | Existing | Part 4 addendum §4A.9 |
| `driver.account.status.changed` | Part 4 addendum | Existing (ADR-009: single event, `from` and `to` in payload) | Part 4 addendum §4A.9 |
| `driver.profile.updated`, `driver.profile.change.requested`, `driver.profile.change.decided`, `driver.profile.reverified` | Part 4 addendum | Existing | Part 4 addendum §4A.9 |
| `driver.erasure.completed` | Part 4 addendum | Existing | Part 4 addendum §4A.9 |
| `driver.eligibility.changed` | Part 9 | Reconciled (Part 9 now names it) | Part 9 |
| `driver.document.verified`, `driver.document.expiring`, `driver.document.expired` | Part 5 | New names (Notification trigger `DRIVER_DOCUMENT_EXPIRING` maps to `driver.document.expiring`) | Part 5 |
| `vehicle.document.verified` | Part 7 | New name (Part 24 (Admin) §6.2 lists it as an audit entry type) | Part 7 |

Part 24 (Admin) §6.2 listed the audit entry types `driver.account.suspended` and `.reactivated`. ADR-009 replaces both with `driver.account.status.changed`, which is the only Driver account event. Consumers filter on the target status (`toStatus`).

### 5.4 Fare (publisher: Part 16)

| Event | Trigger | Status |
| --- | --- | --- |
| `fare.quote.created` | A fare quote is issued | New |
| `fare.final.calculated` | Final fare calculated after `ride.completed` | New |
| `fare.adjusted` | An authorized fare adjustment is recorded | New (Part 24 (Admin) §6.2 lists the audit entry type `pricing.fare.adjusted`) |

### 5.5 Payment (publisher: Part 17)

| Event | Trigger | Status | Former Part 17 §20.4 name |
| --- | --- | --- | --- |
| `payment.initiated` | Payment operation started | Reconciled | `PAYMENT_INITIATED` |
| `payment.authorized` | Authorization confirmed | Reconciled | `PAYMENT_AUTHORIZED` |
| `payment.captured` | Capture confirmed | Reconciled | `PAYMENT_CAPTURED` |
| `payment.succeeded` | Payment completed | Reconciled | `PAYMENT_SUCCEEDED` |
| `payment.failed` | Payment failed | Reconciled | `PAYMENT_FAILED` |
| `payment.cancelled` | Payment cancelled or authorization released | Reconciled | `PAYMENT_CANCELLED` |
| `payment.disputed` | Chargeback or dispute opened | Reconciled | `PAYMENT_DISPUTED` |
| `payment.refund.requested` | Part 17 accepted a gateway refund instruction and created a `PaymentRefund` | Reconciled | `PAYMENT_REFUND_REQUESTED` |
| `payment.refund.succeeded` | Provider refund confirmed | Reconciled | `PAYMENT_REFUND_SUCCEEDED` |
| `payment.refund.failed` | Provider refund confirmed failed | Reconciled | `PAYMENT_REFUND_FAILED` |

### 5.6 Refund and cancellation (publisher: Part 21)

| Event | Trigger | Status |
| --- | --- | --- |
| `cancellation.recorded` | A `RideCancellation` is recorded after Part 13 confirms the transition | Existing |
| `refund.requested` | A `Refund` is created in `PENDING` (Part 24 (Admin) §6.2 lists the audit entry type `refund.initiated`) | Existing |
| `refund.approved` | An approval required by policy or Maker-Checker is granted | Existing |
| `refund.succeeded` | Part 21 sets `SUCCEEDED` after `payment.refund.succeeded` or a wallet credit | Existing |
| `refund.failed` | Part 21 sets `FAILED` after confirmation | Existing |
| `refund.requires_review` | Part 21 sets `REQUIRES_REVIEW` (uncertain or unresolved provider result) | Existing |
| `refund.cancelled` | An authorized process cancels the refund | Existing |

Notification trigger `REFUND_SUCCEEDED` maps to `refund.succeeded`.

Published since 2026-12-24. `refund.requested` carries no `destination`: Part 21 credits the wallet
through Part 18 itself. Consumers that need confirmed money (Parts 19 and 20) use
`payment.refund.succeeded`, which also covers refunds started in Part 17.

### 5.7 Wallet and ledger (publisher: Part 18)

| Event | Trigger | Status |
| --- | --- | --- |
| `wallet.transaction.completed` | A wallet transaction reaches `COMPLETED` | New |
| `wallet.transaction.failed` | A wallet transaction reaches `FAILED` | New |
| `wallet.transaction.reversed` | A wallet transaction reaches `REVERSED` | New |
| `wallet.status.changed` | Wallet status changed (`ACTIVE`, `FROZEN`, `SUSPENDED`, `CLOSED`) | New |
| `wallet.adjustment.requested`, `wallet.adjustment.approved` | Manual adjustment lifecycle | New names (Part 24 (Admin) §6.2 lists them as audit entry types) |
| `ledger.entry.posted` | A `LedgerEntry` is posted, including entries posted for Parts 19 and 20 (ADR-013) | New |

### 5.8 Driver earnings and payouts (publisher: Part 19)

| Event | Trigger | Status |
| --- | --- | --- |
| `earning.created` | Driver entitlement recorded after `ride.completed` | New |
| `earning.available`, `earning.held`, `earning.reversed`, `earning.adjusted` | Earning status changed | New |
| `payout.requested`, `payout.approved`, `payout.rejected`, `payout.succeeded`, `payout.failed` | Payout lifecycle | New |

Notification trigger `PAYOUT_SUCCEEDED` maps to `payout.succeeded`.

### 5.9 Operator revenue and settlement (publisher: Part 20)

Published as of 2026-12-24 (`src/modules/operator-finance/`).

| Event | Trigger | Status |
| --- | --- | --- |
| `operator.revenue.recorded`, `operator.revenue.reversed` | Revenue entry created or reversed | Implemented |
| `operator.settlement.created`, `operator.settlement.approved`, `operator.settlement.succeeded`, `operator.settlement.failed` | Settlement lifecycle | Implemented (Part 24 (Admin) §6.2 lists the audit entry type `settlement.approved`) |

Notification trigger `OPERATOR_SETTLEMENT_SUCCEEDED` maps to `operator.settlement.succeeded`.

### 5.10 Events already named in their owning specs

These specs already define lowercase dotted names that stay unchanged. This catalogue indexes them and does not repeat them.

| Prefix | Owner | Where defined |
| --- | --- | --- |
| `auth.*`, `user.*`, `rbac.*` | Part 23 (Authentication) | Part 23 (Authentication) §9 |
| `operator.status.changed`, `operator.member.status.changed`, `operator.member.removed` | Parts 2 and 3 | Part 23 (Authentication) §9 (consumed), Parts 2 and 3 (owners) |
| `customer.*` | Part 26 (Customer Management) | Part 26 (Customer) §9 |
| `config.*` | Part 25 (Global Settings) | Part 25 (Global Settings) events section |
| `admin.*` | Part 24 (Admin) | Part 24 (Admin) §6 |
| `privacy.*` | Part 27 (Security & GDPR) | Publisher not yet defined (ISSUE-024, pending) |

---

## 6. Separate Namespaces

| Namespace | Style | Examples | Rule |
| --- | --- | --- | --- |
| Admin audit entry types | `lowercase.dotted` | `driver.account.status.changed`, `refund.approved`, `ride.admin.terminated` | `AdminAuditLog` entry types (Part 24 (Admin) §6.2). They are audit records, not outbox events. They may reuse a domain event's name for the same occurrence. They are not governed by this catalogue |
| Socket.IO transport events | `colon:style` | `ride:request`, `driver:eligibility_updated` | Delivery messages to connected clients. Created by a subscriber of a domain event. Never published through the outbox |
| Notification triggers | `UPPER_SNAKE` | `RIDE_COMPLETED`, `PAYMENT_SUCCEEDED` | Template keys. Each maps to exactly one domain event in §7 |
| BullMQ jobs | `lowercase.dotted` | `refund.process`, `payout.process` | Registered in Part 33 (Background Jobs) §7 |

---

## 7. Notification Trigger Mapping

| Notification trigger | Domain event |
| --- | --- |
| `RIDE_REQUESTED` | `ride.requested` (to the offered Driver, through `dispatch.offer.sent`) |
| `DRIVER_ASSIGNED` | `ride.driver.assigned` |
| `DRIVER_ARRIVED` | `ride.driver.arrived` |
| `RIDE_STARTED` | `ride.started` |
| `RIDE_COMPLETED` | `ride.completed` |
| `RIDE_CANCELLED` | `ride.cancelled` |
| `PAYMENT_SUCCEEDED` | `payment.succeeded` |
| `REFUND_SUCCEEDED` | `refund.succeeded` |
| `DRIVER_DOCUMENT_EXPIRING` | `driver.document.expiring` |
| `DRIVER_ELIGIBILITY_CHANGED` | `driver.eligibility.changed` |
| `PAYOUT_SUCCEEDED` | `payout.succeeded` |
| `OPERATOR_SETTLEMENT_SUCCEEDED` | `operator.settlement.succeeded` |
| `CUSTOMER_REGISTERED` | `customer.registered` |
| `OTP_REQUESTED` | Not a domain event. Authentication calls the Notification dispatcher directly |

Triggers `NEW_REVIEW_RECEIVED` and `SUPPORT_REPLY_RECEIVED` have no catalogue entry yet. Rating and Support must name their events (listed as open in the ADR).

---

## 8. Money-Chain Event Flow

```
ride.completed (Part 13)
  ├─> fare.final.calculated (Part 16)
  │     └─> payment.* (Part 17) ─> payment.succeeded
  │           └─> ledger.entry.posted (Part 18)
  ├─> earning.created (Part 19)  ─> ledger.entry.posted (Part 18)
  └─> operator.revenue.recorded (Part 20) ─> ledger.entry.posted (Part 18)

ride.cancelled (Part 13)
  └─> cancellation.recorded (Part 21)
        └─> refund.requested ─> payment.refund.requested (Part 17) ─> payment.refund.succeeded
                            └─> wallet.transaction.completed (Part 18, wallet refund)
        └─> refund.succeeded (Part 21)
              ├─> earning.reversed (Part 19, where applicable)
              └─> operator.revenue.reversed (Part 20, where applicable)
```

Parts 19 and 20 are event consumers (ADR-007). A deployment without Parts 19 and 20 still completes the Part 17 and Part 21 chain.

Whether a ride is paid before or after `ride.completed` follows Part 17 §6.3 and §6.4. This catalogue does not change payment timing.

---

## 9. Open Items

1. Payload field lists for the New events must be written by the owning specs (Parts 16–21) in the follow-up edits.
2. Rating and Support events (`NEW_REVIEW_RECEIVED`, `SUPPORT_REPLY_RECEIVED`) have no domain-event names.
3. Part 27 (Security & GDPR) must define its event catalogue and the publisher of `privacy.erasure.approved` (ISSUE-024).
4. Whether `earning.reversed` and `operator.revenue.reversed` are triggered by `refund.succeeded` or by `ride.cancelled` depends on Part 19 and Part 20 reversal rules, which remain open (Part 19 Q18).
