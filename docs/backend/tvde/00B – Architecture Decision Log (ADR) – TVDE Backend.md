# 00B – Architecture Decision Log (ADR) – TVDE Backend

**Platform:** Portugal TVDE Ride-Sharing Platform
**Priority:** P0
**Status:** Decisions ADR-001 to ADR-015 approved by the project owner. Items in §4 are recorded recommendations and are not yet approved.
**Source:** Phase 3 Cross-Document Architecture Audit (ISSUE-001 to ISSUE-048) and the Phase 4 Architecture Decision Pack (D1–D15).
**Companion document:** [00C – Platform Event Catalogue – TVDE Backend](<00C – Platform Event Catalogue – TVDE Backend.md>)

---

## 1. How to Read This Log

- **ADR-nnn** is the number of a decision in this log. ADR-001 to ADR-015 correspond to D1–D15 of the Decision Pack.
- **ISSUE-nnn** is the Phase 3 audit issue number. The mapping is in §2.
- A decision is **Accepted** only when the project owner approved it. Everything in §4 stays **Proposed**.
- Every decision lists the documents changed to apply it. "Changed" means the edit has been made in `docs/backend/tvde/`. Edits are marked in each document with the text "ADR-nnn".
- This log does not change any business rule that was not approved. Where a decision leaves a business question open, the question is listed under "Still open".
- Application code and the database were not inspected. Statements about existing schema are assumptions and are covered by the Phase 5 code reconciliation (ADR-001).

### Decision index

| ADR | Issue | Title | Status |
| --- | --- | --- | --- |
| ADR-001 | ISSUE-001 | `customerId` means `Customer.id` | Accepted |
| ADR-002 | ISSUE-002 | `driverId` means `Driver.id`. `Driver.userId` is nullable and unique | Accepted |
| ADR-003 | ISSUE-003 | Refund ownership split between Part 21 and Part 17 | Accepted |
| ADR-004 | ISSUE-004 | `lowercase.dotted` events and a central Platform Event Catalogue | Accepted |
| ADR-005 | ISSUE-005 | Suspension never cancels an in-progress ride | Accepted |
| ADR-006 | ISSUE-006 | Admin `MakerCheckerRequest` is the only approval engine | Accepted |
| ADR-007 | ISSUE-007 | Part 18 Wallet and Part 21 Refund are P0 / Release 1 | Accepted |
| ADR-008 | ISSUE-008 | Admin approval completes Driver registration | Accepted |
| ADR-009 | ISSUE-009 | Adopt the Driver Account Status addendum | Accepted |
| ADR-010 | ISSUE-010 | Dependency order `PricingConfig → FareQuote → Ride` | Accepted |
| ADR-011 | ISSUE-011 | Admin primitives are P0, per Part 24 (Admin) §1.5 | Accepted |
| ADR-012 | ISSUE-012 | Seeded read-only `ConfigProvider` ships first | Accepted |
| ADR-013 | ISSUE-027 | Part 18 owns the single ledger | Accepted |
| ADR-014 | ISSUE-030 | One active association and one active assignment per Driver in R1 | Accepted |
| ADR-015 | ISSUE-037 | No self-cancel once `IN_PROGRESS`. Admin exceptional path only | Accepted |

---

## 2. Accepted Decisions

### ADR-001 — `customerId` means `Customer.id`

- **Context.** Part 13 §10.1 and Part 17 §5.2 and §16.1 define `customerId` as "Customer User ID". Part 26 (Customer) §1.5 defines it as `Customer.id`, which differs from `User.id`. Parts 16, 18, 21, Part 29 (Promo) and Part 30 (Rating) gave no type.
- **Decision.** `customerId` is `Customer.id` in every document, API, event payload and table. `userId` is the identity of the account. Actor attribution stays `User.id`.
- **Assumption.** The existing database may store `User.id` in customer references. The project owner decided it will be migrated and aligned to `Customer.id` during Phase 5 code reconciliation. This log does not verify the current schema.
- **Consequences.** Every consumer resolves `Customer.id` from `userId` through the Customer module. Part 17 saved payment methods and Part 18 wallet ownership reference `Customer.id`.
- **Still open.** Part 26 (Customer) Q-CU-1 (migration of existing data) is now a Phase 5 task.
- **Documents changed.** Part 13, Part 16, Part 17, Part 18, Part 21, Part 29 (Promo Code & Discount), Part 30 (Rating & Review), Part 31 (Support & Dispute), Part 26 (Customer Management), Part 28 (Notification Management), Platform Event Catalogue.

### ADR-002 — `driverId` means `Driver.id`. `Driver.userId` is nullable and unique

- **Context.** Parts 13, 14, 15, 19, 20 and Part 30 (Rating) never define `driverId`. The Part 4 addendum fixed it as `Driver.id`. Part 23 (Authentication) `InvitationToken.targetEntityId` allows a `Driver` to exist before a `User`.
- **Decision.** `driverId` is `Driver.id` everywhere. `Driver.userId` is nullable until the invited Driver accepts the invitation, and unique when set. A Driver with a null `userId` has no login and is never eligible.
- **Consequences.** Consumers must tolerate a null `userId` on a Driver read. Invitation expiry must clean up or retain the pre-account `Driver` row according to Part 4 Q-DA-13.
- **Still open.** Part 4 Q-DA-13 (what happens to a `Driver` row whose invitation expires).
- **Documents changed.** Part 4, Part 5, Part 6, Part 8, Part 9, Part 10, Part 12, Part 13, Part 14, Part 15, Part 19, Part 20, Part 30 (Rating & Review), Part 31 (Support & Dispute), Part 28 (Notification Management), Part 23 (Authentication), Platform Event Catalogue.

### ADR-003 — Refund ownership split

- **Context.** Part 21 `Refund` has six statuses including `REQUIRES_REVIEW`. Part 17 `PaymentRefund` has five. Each document called the other the status authority.
- **Decision.**
  1. Part 21 `Refund` owns the decision: eligibility, amount, approval, and the customer-facing refund lifecycle.
  2. Part 17 `PaymentRefund` owns gateway execution and provider reconciliation. It covers gateway refunds only. Wallet refunds are executed by Part 18.
  3. Part 21 sends one idempotent instruction to Part 17. `PaymentRefund` carries a reference to `Refund.id`. `Refund` stores the `PaymentRefund` reference as `gatewayRefundReference`.
  4. Refund state on `Payment` (`REFUND_PENDING`, `PARTIALLY_REFUNDED`, `REFUNDED`) is derived by Part 17 from its `PaymentRefund` records. It is never set directly by another module.
  5. The status mapping below is binding.

| Part 21 `Refund` | Part 17 `PaymentRefund` | Rule |
| --- | --- | --- |
| `PENDING` | no record yet | Eligible, awaiting approval or execution |
| `PROCESSING` | `PENDING` or `PROCESSING` | Instruction accepted by Part 17 |
| `SUCCEEDED` | `SUCCEEDED` | Set only after the provider confirmation reaches Part 17 |
| `FAILED` | `FAILED` | Set only after confirmed failure |
| `CANCELLED` | `CANCELLED` | Authorized cancellation before success |
| `REQUIRES_REVIEW` | `PROCESSING` | Part 17 reports an uncertain or unreconciled provider result. No new refund request until resolved |

- **Consequences.** Part 17 §14.5 and Part 21 §2.6 and §18.3 carry the same split. `RefundAttempt` in Part 21 §12.5 stays a Part 21 trace of its calls unless Part 17 already has a suitable attempt model.
- **Still open.** Whether `RefundAttempt` can be reused from Part 17 depends on the Phase 5 code reconciliation.
- **Documents changed.** Part 17, Part 21, Part 18, Platform Event Catalogue (events).

### ADR-004 — Event naming and the Platform Event Catalogue

- **Context.** Four styles were in use. Parts 16–21 named no events. Part 13 and Part 14 disagreed on names.
- **Decision.** Domain events use `lowercase.dotted`. A central catalogue lists every domain event, its publisher and its consumers. Socket.IO colon events, Notification `UPPER_SNAKE` triggers and BullMQ job names are separate namespaces. Part 13 is the only publisher of terminal Ride status events.
- **Reconciliations made.** Part 14 offer events move to the `dispatch.*` prefix. `driver.assigned` becomes `dispatch.assigned`. Part 17 events move from `UPPER_SNAKE` to `payment.*`. The Notification triggers map to domain events through a table in the catalogue.
- **Consequences.** New events need a catalogue change in the same edit. Payload field lists remain with the owning spec.
- **Still open.** Part 30 (Rating) and Part 31 (Support) events, the Part 27 (Security & GDPR) event catalogue (ISSUE-024), and payload field lists for Parts 16–21.
- **Documents changed.** Platform Event Catalogue (new), Part 22 (System Architecture) §10, Part 9, Part 13, Part 14, Part 15, Part 16, Part 17, Part 18, Part 19, Part 20, Part 21, Part 28 (Notification Management), Part 24 (Admin) (audit types note), Part 29 (Promo), Part 30 (Rating), Part 31 (Support).

### ADR-005 — Suspension during an active ride

- **Context.** Part 13 open question 13 was unanswered. Parts 10 and 14 say blocking new dispatch must not cancel an ongoing ride. Part 26 (Customer) §3.6 and §12.3 deferred the Customer case to Parts 13 and 21.
- **Decision.**
  1. A Ride in `IN_PROGRESS` is never cancelled or reassigned automatically because the Driver, Vehicle, Operator or Customer is suspended. It finishes through the normal completion and payment flow.
  2. A suspended Driver, Vehicle or Operator is excluded from new offers and new assignments.
  3. A Ride before `IN_PROGRESS` (`DRIVER_ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED`) whose assigned Driver, Vehicle or Operator is suspended is released through Part 13's authorized reassignment and returned to dispatch (Part 14 §9). Part 13 §6.3 governs the outcome if no replacement is found.
  4. A suspended Customer cannot request new rides. A Ride before `IN_PROGRESS` may still be cancelled by that Customer under the normal cancellation policy. Payment and refund settle normally.
- **Consequences.** The Driver and Customer capability matrices point to Part 13 §6.5.
- **Still open.** The business rule for what notice and compensation applies when a reassignment is caused by a suspension. Not decided here.
- **Documents changed.** Part 13, Part 14, Part 21, Part 26 (Customer Management), Part 4 addendum, Part 9, Part 10.

### ADR-006 — One maker-checker engine

- **Context.** Part 25 (Global Settings) used `SettingChangeHistory` as an approval record with its own expiry job. Part 24 (Admin) §5.9 defines `MakerCheckerRequest`.
- **Decision.** Admin `MakerCheckerRequest` is the only approval record and state machine for every governed change. `SettingChangeHistory` remains the immutable change ledger and links to the approval request. Approval expiry runs as the single job `admin.approval.expire`. `config.change.expire` is removed.
- **Consequences.** A governed Part 25 (Global Settings) change creates a `MakerCheckerRequest` with the action type `SETTING_CHANGE` (or `FEATURE_FLAG_RELEASE` for a flag release). The step-up scope stays `PLATFORM_CONFIG_CHANGE`. The endpoints `/admin/settings/changes/:changeId/approve|reject|cancel` become facades over the Admin engine.
- **Documents changed.** Part 25 (Global Settings), Part 24 (Admin), Part 33 (Background Jobs) (registers `admin.approval.expire`).

### ADR-007 — Release scope for Wallet and Refund

- **Context.** Part 18 is P0 in its own file but P1 in Roadmap §8 and Release 2. P0 Parts 17 and 21 depend on it.
- **Decision.** Part 18 Wallet and Part 21 Cancellation & Refund are P0 and Release 1. Parts 19 and 20 stay P1 and Release 2, as event consumers of `ride.completed` and `refund.*`.
- **Consequences.** Part 21 integrates with Parts 19 and 20 through catalogue events and does not require them to be deployed.
- **Documents changed.** Roadmap §8 and §14, Master Development Checklist, Part 17, Part 18, Part 19, Part 20, Part 21.

### ADR-008 — Driver registration completion

- **Context.** Part 4 defined no trigger for `REGISTRATION_SUBMITTED → REGISTRATION_COMPLETED`.
- **Decision.** An authorized Admin reviewer's approval moves the registration to `REGISTRATION_COMPLETED` and emits `driver.registration.status.changed`. There is no automatic completion.
- **Consequences.** Driver activation (addendum transition D2) waits for this approval. The reviewer holds the new permission `admin:driver:registration-review` (tier and step-up scope follow `admin:operator:approve` and are a proposal). The `DRIVER_VERIFIER` template gains it.
- **Still open.** The status after a rejection or a request for more information (Q-DA-2).
- **Documents changed.** Part 4 and its addendum, Part 5, Part 24 (Admin), Master Development Checklist.

### ADR-009 — Adopt the Driver Account Status addendum

- **Context.** The addendum in Part 4 (§4A.1–§4A.13) had not been adopted by dependent documents.
- **Decision.** Accept it. Apply its 14 alignment items. Publish one `driver.account.status.changed` event with `from` and `to` in the payload. Part 24 (Admin) §6.2's audit entry types `driver.account.suspended` and `.reactivated` are replaced by it.
- **Consequences.** The Admin catalogue gains `admin:driver:deactivate` and `admin:driver:profile-correct`. Part 9 adds `USER_ACCOUNT_INACTIVE` and `PROFILE_REVERIFICATION_REQUIRED` next to `DRIVER_ACCOUNT_INACTIVE`. Parts 13 and 14 read `DriverAccountReader.accountGateOpen`.
- **Note.** The addendum is part of the uncommitted working-tree change to Part 4. No commit was made.
- **Documents changed.** Part 4, Part 23 (Authentication), Part 24 (Admin), Part 5, Part 6, Part 8, Part 9, Part 10, Part 12, Part 13, Part 14, Part 15, Part 28 (Notification), Part 31 (Support), Part 30 (Rating), Part 27 (Security & GDPR), Part 33 (Background Jobs), Master Development Checklist. Alignment items 1 to 14 are mapped in §3.

### ADR-010 — Dependency order

- **Context.** Roadmap §5 listed Ride Management depending on Pricing and Fare Calculation depending on Ride. It also listed Location Tracking depending on Ride while §8 builds it first.
- **Decision.** The order is `PricingConfig → FareQuote → Ride`. Final fare calculation follows ride completion, triggered by an event. Location Tracking depends on Driver and Redis and is linked to Ride through events.
- **Documents changed.** Roadmap §5, §6 and §8, Part 15, Part 16, Master Development Checklist.

### ADR-011 — Admin primitives in P0

- **Decision.** Adopt Part 24 (Admin) §1.5. The audit log and permission checks ship in Phase 1. The approval gate ships before any financial go-live. Everything else in Admin stays P1.
- **Documents changed.** Roadmap §5, §8 and §9.2, Part 24 (Admin) §1.5, Master Development Checklist.

### ADR-012 — Settings bootstrap

- **Decision.** A read-only `ConfigProvider` with seeded values ships first, before Part 14. Until the approval engine exists, governed keys keep their seeded values and changes need a controlled seed or migration, not an ad-hoc write.
- **Documents changed.** Part 25 (Global Settings), Part 24 (Admin) §1.5, Roadmap §6 and §8, Master Development Checklist.

### ADR-013 — One shared ledger

- **Context.** Parts 18, 19 and 20 treated ledger ownership as conditional.
- **Decision.** Part 18 owns one `LedgerEntry` model and one chart of accounts. Parts 19 and 20 keep their operational tables and post to the ledger through account codes. No second ledger is created.
- **Still open.** Whether Driver funds are modelled as a Part 19 payable or a Driver wallet (Part 18 §13.4 and Q28) stays an accounting decision. This ADR fixes the posting path, not that accounting treatment.
- **Documents changed.** Part 18, Part 19, Part 20, Part 21, Roadmap §5.

### ADR-014 — Multiplicity in Release 1

- **Decision.** In Release 1 a Driver has at most one active Operator association and one active Vehicle assignment, and a Vehicle has at most one active Driver at a time. A Fleet Manager (`OperatorMember`) may belong to multiple Operators. The rule is revisited for Release 2.
- **Documents changed.** Part 3, Part 4, Part 6, Part 8, Part 9, Part 23 (Authentication).

### ADR-015 — Cancellation while `IN_PROGRESS`

- **Context.** Part 13 §5.4 showed "Pending Decision". Part 25 (Global Settings) carries a flag `rides.in_progress_cancellation.enabled`.
- **Decision.** Customers and Drivers cannot cancel a Ride once it is `IN_PROGRESS`. An authorized Admin may force-cancel or force-complete it as an exceptional action behind a `MakerCheckerRequest`. The flag governs only this exceptional Admin path.
- **Consequences.** The Ride transition table gains Admin exceptional rows. `ride.cancelled` carries `terminationType: EXCEPTIONAL`. Admin gains the action type `RIDE_EXCEPTIONAL_TERMINATION` and the permission codes `admin:ride:terminate` and `admin:ride:terminate-approve` (tier T3, scope `ASC`, which follows the precedent of `admin:ride:cancel` and is a proposal). `admin:ride:cancel` is limited to Rides before `IN_PROGRESS`. Part 16 calculates the final fare and Part 21 evaluates refund and fee effects, as Part 21 §17.1 already requires.
- **Still open.** The fare, fee, refund, earnings and revenue treatment of an exceptional termination still needs business and legal approval (Part 21 §4.1).
- **Documents changed.** Part 13, Part 21, Part 24 (Admin), Part 25 (Global Settings), Part 26 (Customer Management), Master Development Checklist.

---

## 3. ADR-009 Alignment Items (Part 4 addendum §4A.13)

| # | Document | Applied as |
| --- | --- | --- |
| 1 | Part 23 (Authentication) | §1.4 item 7, Driver status row, `targetEntityId`, Q-AU-9, alignment note |
| 2 | Part 24 (Admin) | §4.2 codes, §5.5 and §6.2 (audit types), §1.4 rows 33 to 36 |
| 3 | Part 9 | `DriverAccountReader`, reason codes, status mapping, event |
| 4 | Part 10 | Triggers, ADR-005 reference |
| 5 | Parts 13, 14, 15 | `driverId`, `accountGateOpen`, §6.5, Q13 resolved |
| 6 | Part 6 | Authority limited to the association |
| 7 | Part 4 | "Completing a Registration" (ADR-008). Contact ownership stays open (ISSUE-036) |
| 8 | Parts 5 and 12 | Consume `driver.profile.updated` |
| 9 | Parts 19 and 20 | `driverId` and event consumption. Payout continuity rules were not changed |
| 10 | Part 27 (Security & GDPR) | Driver erasure note. Retention stays open |
| 11 | Part 33 (Background Jobs) | `driver.data.anonymize`, `driver.account.reconcile` registered |
| 12 | Part 28 (Notification), Part 31 (Support), Part 30 (Rating) | Templates, support path, rating dispute |
| 13 | Roadmap, Checklist | Driver account status items point to the addendum |
| 14 | All | Event naming settled by ADR-004. Route prefixes remain open (ISSUE-043) |

---

## 4. Recorded Recommendations Not Yet Approved

These come from the Phase 3 report. They are recorded so no decision is lost. **None has been applied, except ISSUE-045.** Each of the others needs approval before editing.

### P1-HIGH

| Issue | Topic | Recommended resolution |
| --- | --- | --- |
| ISSUE-013 | Operator and Vehicle expiry status | Define expiry the same way for both. Add Operator transitions |
| ISSUE-014 | `OperatorMember` rejected, expired or revoked | Extend the enum or document that `InvitationToken` carries it. Rename the "Fleet Manager Status" section |
| ISSUE-015 | Part 8 assignment status enum | Define statuses including suspended |
| ISSUE-016 | Expiry monitoring has three owners | One owner. Part 11 becomes a Notification client. Add the Operator licence expiry job |
| ISSUE-017 | Parts 10 and 14 duplicate Redis cleanup | Part 14 owns Redis. Part 10 becomes the eligibility-change handler contract |
| ISSUE-018 | Part 22 (System Architecture) §8.2 vs Parts 14/15 Redis keys | Update §8.2 to the Part 14/15 keys and add missing namespaces |
| ISSUE-019 | Unregistered BullMQ jobs | Register 14 job names and assign queues |
| ISSUE-020 | Step-up scope lists differ | Ratify the combined list. Map financial approvals to scopes. Thresholds stay unset |
| ISSUE-021 | Domain specs define no permission codes | Each domain spec confirms its codes |
| ISSUE-022 | Part 23 (Auth) needs Part 28 (Notification) in P0 | Define a minimal Notification dispatcher interface early |
| ISSUE-023 | Auth admin contracts lack `tx` and atomic tier change | Apply Part 24 (Admin) §9.8's requested extensions |
| ISSUE-024 | `privacy.erasure.approved` has no publisher | Part 27 (Security & GDPR) defines an event catalogue and one trigger |
| ISSUE-025 | `UserSession` ownership split | Part 27 (Security & GDPR) adopts the additive fields |
| ISSUE-026 | Part 16 §16.2 vs §16.4 discount boundary | Part 29 (Promo) owns validation and redemption. Part 16 applies the amount |
| ISSUE-028 | Part 17 `CAPTURED` vs `SUCCEEDED` | Define each or remove one. Refund state is already derived (ADR-003) |
| ISSUE-029 | "Reconcile with existing schema" notes | Run a code and schema reconciliation (Phase 5) |
| ISSUE-031 | Two payment gateway adapter definitions | Part 34 (External API) owns adapters. Part 17 consumes them |
| ISSUE-032 | Competing terminal Ride transitions | Part 13 is the only writer of terminal Ride status (already stated in ADR-004) |
| ISSUE-033 | Part 31 (Support) and Part 30 (Rating) assignee key types | Reference `AdminProfile.id` |
| ISSUE-034 | No safety or SOS workflow owner | Assign an owner and write a contract |
| ISSUE-035 | Retention periods undecided | Privacy professional and accountant decide |
| ISSUE-036 | Part 4 stores contacts that Part 23 (Authentication) owns | Part 4 reads contacts from Part 23 (Authentication) |
| ISSUE-038 | No startup check for role provisioners | Add a startup validation |
| ISSUE-039 | Part 9 reason codes have no owner | Part 9 owns the registry. Split `DRIVER_ACCOUNT_INACTIVE` (ADR-009 applies the split) |

### P2-CLEANUP

| Issue | Topic | Recommended resolution |
| --- | --- | --- |
| ISSUE-040 | Status naming drift | Glossary of standard terms, applied at enum reconciliation |
| ISSUE-041 | `/reports` vs `/analytics` | Pick one |
| ISSUE-042 | Stale Part 13 §6.1 note | Remove it and cite Part 14 §3 and §8 |
| ISSUE-043 | Missing `/api/v1` and mixed role prefixes | One route convention decision |
| ISSUE-044 | Socket event style | Documented as a separate namespace (done in the catalogue §6) |
| ISSUE-045 | Roadmap numbering vs Part numbering, file-name dashes | **Applied 2026-12-16.** Standalone specifications are Part 22 to Part 34. Master documents are 00, 00A, 00B and 00C. File names use one en-dash separator. Roadmap §8 item numbers remain an implementation order |
| ISSUE-046 | Reports needing export approval | Part 32 (Reporting) names them. Part 24 (Admin) applies the gate |
| ISSUE-047 | Roadmap and Checklist ignore standalone P0/P1 splits | Update after ADR-011 |
| ISSUE-048 | One Operator per owner user assumed | Confirm or extend |

---

## 5. Files Changed in Phase 4

**Created (2):** this log, and the Platform Event Catalogue.

**Modified (30):**

- Foundation and core: Roadmap, Master Development Checklist, Part 22 (System Architecture & Infrastructure).
- Supply and compliance: Parts 3, 4, 5, 6, 8, 9, 10, 12.
- Ride execution: Parts 13, 14, 15.
- Financial: Parts 16, 17, 18, 19, 20, 21.
- Cross-cutting: Part 23 (Authentication), Part 24 (Admin), Part 33 (Background Jobs), Part 26 (Customer), Part 25 (Global Settings), Part 28 (Notification), Part 29 (Promo), Part 30 (Rating), Part 27 (Security & GDPR), Part 31 (Support).

**Not touched (6):** Part 1, Part 2, Part 7, Part 11, Part 34 (External API Integration), Part 32 (Reporting & Analytics).

Part 4 also carries the earlier uncommitted Driver Account Status addendum. Nothing was committed, staged or pushed.
