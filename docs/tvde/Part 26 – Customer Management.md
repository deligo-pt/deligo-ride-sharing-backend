# Part 26 – Customer Management

## 1. Introduction & Architectural Scope

### 1.1 Purpose

The Customer Management module owns the **Customer business profile** of the platform: the `Customer` entity that represents a rider, its own account status and lifecycle, the places and safety contacts a rider saves, and the rider's service preferences.

It is the single place that answers these questions for the rest of the platform:

1. Which `Customer` does this authenticated `User` represent, and what is its `customerId`?
2. Is this Customer allowed to perform a given customer-facing operation right now (book, pay, top up, cancel, receive a refund)?
3. What does the Customer want to be called, in which language, with which accessibility needs?
4. Which saved places and emergency contacts belong to the Customer?
5. What must be true before a Customer account is deactivated or erased, and what must each module do when it happens?

Core responsibilities:

- `Customer` profile (1:1 with a `User` that holds the `CUSTOMER` role) and automatic provisioning.
- `CustomerAccountStatus` and its transitions, including the rule for how it follows the global `UserAccountStatus`.
- `CustomerAddress` (saved places: Home, Work, Favorite).
- `EmergencyContact` (safety contacts for SOS and trip-safety use).
- `CustomerPreference` (language, accessibility, ride and receipt preferences).
- `CustomerValidationService` and `CustomerService` contracts consumed by Rides (Part 13), Pricing (Part 16), Payments (Part 17), Wallet (Part 18) and Cancellations (Part 21).
- The deactivation workflow and the Customer side of the GDPR erasure handshake.
- The resolution rule between `userId` and `customerId` (1.5).

This module does not own credentials, sessions, consent, rides, payments, wallets, ratings or support tickets (see 1.3).

### 1.2 `User` vs. `Customer` Separation

This follows the separation principle in Part 23 (Authentication, Users & RBAC Management) §1.2.

| Concept | `User` | `Customer` |
|---|---|---|
| Represents | An authentication identity (a person who can log in) | The rider role of that person |
| Owner | Part 23 (Authentication, Users & RBAC) | This module |
| Holds | Email, phone, credential hash, `UserAccountStatus`, role bindings | Name, `CustomerAccountStatus`, saved places, emergency contacts, preferences |
| Cardinality | One per person | At most one per `User`. Exactly one for every active `CUSTOMER` role binding |
| Identifier used in business tables | `userId` | `customerId` |
| Status | `UserAccountStatus` (outermost gate) | `CustomerAccountStatus` (customer-scoped) |
| Stores credentials | Yes | Never |

Consequences:

- A person who is both a Customer and a Driver has one `User`, one `Customer` and one `Driver`. A customer-scoped suspension (for example for abusive rider behaviour) does not stop that person from driving. A `User`-level suspension stops both.
- Contact points (email, phone) live on `User`. This module never copies them into `Customer`. It reads them through an Authentication read contract (8.4).
- `CUSTOMER` role binding is necessary but not sufficient. Every customer resource access still requires layer 4 ownership (Part 23 (Authentication) §6.5).

### 1.3 Ownership Boundaries

| Capability | Owner | This module's role |
|---|---|---|
| `Customer` profile, `CustomerAccountStatus` and transitions | **This module** | Owns |
| `CustomerAddress`, `EmergencyContact`, `CustomerPreference` | **This module** | Owns |
| `CustomerValidationService`, `CustomerService` | **This module** | Provides to Parts 13, 16, 17, 18, 21 |
| `User`, credentials, OTPs, password reset, login sessions, MFA | Part 23 (Authentication, Users & RBAC) | Reads status and contact state through a contract. Never writes |
| Global `UserAccountStatus` | Part 23 (Authentication, Users & RBAC) | Consumes `user.status.changed`. Never changes it directly |
| `UserRoleBinding` (`CUSTOMER`), `RoleProfileProvisioner` caller | Part 23 (Authentication, Users & RBAC) | Implements `RoleProfileProvisioner` for `CUSTOMER` |
| `UserConsent` (marketing email, SMS, push), `UserLegalAcceptance`, `LegalDocumentVersion` | Part 27 (Security & GDPR) §12, §13, §23.2–23.4 | Never stores consent. Reads through a contract where a consent gates a feature (5.4) |
| `PrivacyRequest` workflow, `DataRetentionPolicy`, erasure decision | Part 27 (Security & GDPR) §14–§16, §23.5–23.6 | Executes the Customer step of erasure (7.5) |
| `SecurityAuditLog`, `DataAccessLog` | Part 27 (Security & GDPR) §21, §23.8–23.9 | Writes entries. Does not define the tables |
| Ride records and Ride history | Part 13 | Provides ownership and status gates. Stores no ride data |
| Fare quotes and final fare | Part 16 | Provides ownership and status gates |
| Payments, payment methods, payment intents | Part 17 | Provides ownership and status gates |
| Wallet and ledger balances | Part 18 | Provides ownership and status gates. Never touches balances |
| Cancellation and refund records | Part 21 | Provides ownership and status gates |
| Ratings and reviews | Part 30 (Rating & Review Management) | Provides ownership. Stores nothing |
| Support tickets, disputes, safety incident workflow | Part 31 (Support & Dispute Management) | Provides ownership. Exposes emergency contacts to a safety workflow (4.9) |
| Promotions, promo usage, referral | Part 29 (Promo Code & Discount Management) | Provides ownership. Stores nothing |
| Notification channels, templates, device tokens, `NotificationPreference` | Part 28 (Notification Management) §10, §21.4 | Provides language and display name through a contract. Never stores channel preferences |
| Admin dashboards and Admin provisioning | Part 24 (Admin & Super Admin Management) | Provides the admin Customer endpoints in 9.2 |
| Global configuration values | Part 25 (Global Settings & Platform Configuration) | Reads values through `ConfigProvider` (1.6) |

### 1.4 Consistency Verification Against Existing Documents

The documents listed below were inspected before writing. Existing files were not modified. Where documents disagree, this spec states the rule it follows and records the document that needs alignment.

| # | Source | What the source says | Treatment in this spec |
|---|---|---|---|
| 1 | Part 13 §10.1 (Suggested Ride Model) | `customerId` is "Customer User ID" | **Conflict.** `customerId` is `Customer.id`, linked to `User.id` by `Customer.userId` (1.5). Part 13 §10.1 needs a clarifying edit. **Resolved by ADR-001:** Parts 13 and 17 now say `Customer.id` |
| 2 | Part 13 §4.1 | The Customer ID must be derived from the authenticated session or token, never trusted from the client | Kept. The resolver derives `customerId` from `userId` (6.3, 11.1) |
| 3 | Part 17 (PaymentMethod and Payment suggested fields) | `customerId` is "Customer User ID" | Same conflict as row 1. Part 17 needs the same edit |
| 4 | Part 16 §13 (FareQuote) | `customerId` is "Customer ID", unqualified | Consistent with this spec. **Confirmed by ADR-001** (Part 16 §13 now says `Customer.id`) |
| 5 | Part 18 §6.1, §6.4 | Wallet has `ownerId` and `ownerType`, where `ownerType` is `CUSTOMER` | For `CUSTOMER` wallets, `ownerId` is `Customer.id` (1.5, 6.2) |
| 6 | Part 21 §13 (refund and cancellation fields) | `customerId` is unqualified | Same as row 4 |
| 7 | Roadmap §9 (Customer models) | Models are `Customer`, `CustomerAddress`, `EmergencyContact` | Kept. `CustomerPreference` is added because the Master Development Checklist (Phase 6) requires "Customer preferences" |
| 8 | Master Development Checklist, Phase 6 | Lists registration, profile, verification, addresses, emergency contacts, preferences, account status, **ride history**, deactivation, privacy and deletion | "Customer ride history" is delivered by the Part 13 §13.1 endpoint under the ownership rule. No duplicate endpoint is created (6.1) |
| 9 | Roadmap §5 and §8 (module dependencies and implementation order) | Lists Customer Management as item 14 (P0), depending on User and Authentication | Resolved (ISSUE-045): this specification is Part 26. The Roadmap §8 item number is an implementation order, not a Part number |
| 10 | Part 23 (Authentication) spec §1.3, §3.3, §8.4 | Customer account status is owned by this module. This module implements `RoleProfileProvisioner` and `ErasureBlockerProvider`. A role-specific status never lifts a non-`ACTIVE` User | Followed (2, 3, 7.5). The Part 23 (Authentication) spec's notes about this specification can now point here |
| 11 | Part 23 (Authentication) spec §8.4 | `UserLifecycleService` has no read method for account status or contact verification | **Gap.** This spec proposes a read-only `UserIdentityReader` (8.4). Needed for the status cascade and the booking gate |
| 12 | Part 23 (Authentication) spec §4.8 | `StepUpScope` has no value for deactivation of a normal account | Self-deactivation and reactivation reuse `ACCOUNT_SECURITY_CHANGE` (Q-CU-18) |
| 13 | Part 23 (Authentication) spec §9.1 | `user.anonymization.acknowledged` has no payload definition | This spec proposes `{ userId, module }` (10.1) |
| 14 | Part 22 (System Architecture) §8.2 | Lists `cache:driver:{driverId}` and `cache:operator:{operatorId}` only | `cache:customer:{customerId}` extends the same pattern (9.6). It is never authoritative |
| 15 | Part 22 (System Architecture) §10 | Event examples are PascalCase (`CustomerRegistered`) | `lowercase.dotted` is used (`customer.registered`). Part 28 (Notification Management) §6 also lists `CUSTOMER_REGISTERED` as a trigger name. The platform event naming is still unsettled (Q-CU-16) |
| 16 | Part 22 (System Architecture) §9.3 and Part 15 §9.3 | Socket.IO room `customer:{customerId}` | Consistent. `customerId` is `Customer.id` |
| 17 | Part 27 (Security & GDPR) §8, §16 | Resource-level checks. Deactivation and erasure are separate workflows. Do not delete financial or legal records without review | Followed (7, 11) |
| 18 | Part 27 (Security & GDPR) §12 and Part 28 (Notification Management) §10 | Marketing consent is centralized. Notification channel preferences are separate from promotional consent | `CustomerPreference` stores neither (5.4) |
| 19 | Part 27 (Security & GDPR) (all) | No definition of special-category data, emergency contacts or a consent purpose for accessibility data | Accessibility needs may reveal health information. Handling is proposed in 5.3 and decided in Q-CU-10 |
| 20 | Part 18 Q "What happens to wallet funds when a Customer account is closed?" | Undecided | Policy table in 7.3. Decision in Q-CU-5 |
| 21 | Part 13 Q3 | "Can Customers book Rides for other passengers?" is undecided | Out of scope. No passenger profile is stored here |
| 22 | Part 31 (Support & Dispute) §14, Part 21 (emergency termination), Part 13 (cancellation reason `Emergency`) | A safety and emergency workflow is mentioned. No document defines an SOS trigger, who is notified or what is sent | This module stores and validates contacts and exposes them to a safety workflow. It does not implement SOS (4.9, Q-CU-9) |
| 23 | Part 29 (Promo), Part 30 (Rating), Part 32 (Reporting), Part 31 (Support) specs | Use `customerId` (Part 29 (Promo): also `referrerCustomerId`, `referredCustomerId`) or `reviewerId` without defining the ID | Adopt `Customer.id` for customer actors. Part 30 (Rating) and Part 31 (Support) must state which ID they store (6.2). **ADR-001:** `Customer.id` is now stated in Parts 13, 16, 17, 18, 21, Part 29 (Promo) and Part 30 (Rating) |
| 24 | Parts 13–21 route examples | Part 13 uses `/api/v1/rides`. Parts 17, 18 and 21 omit the `/api/v1` prefix | All routes in this spec are under `/api/v1` (Roadmap §12, Part 22 (System Architecture) §12) |

### 1.5 The `userId` ↔ `customerId` Resolution Rule (Part 13 §10.1)

This rule is mandatory and applies to every module.

1. `User.id` is `userId`. `Customer.id` is `customerId`. They are different values.
2. `Customer.userId` is a unique, immutable foreign key to `User.id`. The relation is 1:1 for the life of the account.
3. Wherever any document or model says `customerId`, it means `Customer.id`. This includes `Ride.customerId`, `FareQuote.customerId`, `Payment.customerId`, `PaymentMethod.customerId`, refund and cancellation records, promotion usage records, and the Wallet `ownerId` when `ownerType = CUSTOMER`.
4. Part 13 §10.1 and Part 17, which describe `customerId` as "Customer User ID", must be read as `Customer.id` once this spec is accepted.
5. A client never supplies `customerId` for a self-service operation. The backend derives it from the authenticated `userId` through the layer 4 resolver (6.3). Routes that take a `customerId` in the path are admin routes only.
6. A module that needs the other identifier calls `CustomerService.resolveByUserId` or `CustomerService.getUserId`. It never assumes the two are equal and never joins `customerId` against a `User` table.
7. The `Customer` row is never deleted. After erasure it stays as an anonymized row, so every foreign key to `customerId` in financial and audit tables stays valid.
8. Audit and security logs may record both identifiers. Business events published by this module carry both `customerId` and `userId`. Events published by other modules carry `customerId` for customer actors.

If any existing implementation already stores a User ID in a `customerId` column, data must be migrated with the 1:1 mapping `Customer.userId → Customer.id` before this rule is relied on. This spec does not inspect code, so that check is Q-CU-1. **ADR-001:** the project owner decided that any existing schema is migrated and aligned to `Customer.id` during Phase 5 code reconciliation.

### 1.6 Configuration Used by This Module

Values that the docs leave undecided are read through `ConfigProvider` (Part 25 (Global Settings & Platform Configuration)). They are never hardcoded. Proposed keys (a `customers` namespace must be added to Part 25 (Global Settings) §2.3):

| Key | Type | Proposed status and value | Used in |
|---|---|---|---|
| `customers.address.max_count` | INTEGER | `PROVISIONAL`, 10 | 4.2 |
| `customers.address.region_check` | ENUM (`PORTUGAL_ENVELOPE`, `GLOBAL_RANGE_ONLY`) | `PROVISIONAL`, `PORTUGAL_ENVELOPE` | 4.3 |
| `customers.emergency_contact.max_count` | INTEGER | `PROVISIONAL`, 3 | 4.6 |
| `customers.emergency_contact.add_cooldown_seconds` | INTEGER | `PROVISIONAL`, 60 | 4.8 |
| `customers.booking.require_verified_phone` | BOOLEAN | `PROVISIONAL`, true | 2.5 |
| `customers.booking.required_profile_fields` | STRING_LIST | `PROVISIONAL`, `["firstName"]` | 2.5 |
| `customers.preferences.default_language` | ENUM | `PROVISIONAL`, `pt-PT` | 5.2 |
| `customers.cache.ttl_seconds` | INTEGER | `PROVISIONAL`, 120 | 9.6 |
| `customers.deactivation.auto_erasure_after_days` | INTEGER | `UNSET` | 7.6, Q-CU-6 |

A `PROVISIONAL` value is a proposal for the business to approve (Q-CU-2, Q-CU-3, Q-CU-7, Q-CU-8). An `UNSET` value makes the dependent behaviour inactive and never falls back to an invented number.

The release of customer self-deactivation is governed by a Part 25 (Global Settings) feature flag `customers.self_deactivation` (category `RELEASE`). It declares `requiredCapabilities` for the Rides, Payments and Wallet lifecycle participants (7.2), so it cannot be enabled before those modules can report obligations (Part 21 L535 principle).

---

## 2. Customer Onboarding & Registration Flows

### 2.1 Entry Paths

A `Customer` exists only for a `User` that holds the `CUSTOMER` role binding. There are three ways the binding appears. All three end in the same provisioning contract.

| Path | Trigger | Authentication endpoint |
|---|---|---|
| Self-registration as a Customer | A new person registers | `POST /api/v1/auth/register` with `role = CUSTOMER` |
| Existing user adds the Customer role | A Driver or Operator owner also wants to ride | `POST /api/v1/users/me/roles` with `role = CUSTOMER` |
| Administrator grants the role | Support or Admin action | `RoleBindingService.grant` through the Admin module |

Customers are never created by invitation. This module exposes no registration endpoint of its own. Registration, credentials, OTP and verification belong to Authentication.

### 2.2 Self-Registration Handshake With Authentication

```
Client ── POST /auth/register {role: CUSTOMER, identifier, password?, legal acceptance,
                               profile: {firstName?, lastName?, language?}} ──▶ Authentication
Authentication (one transaction)
  1. create User (PENDING_VERIFICATION) and VerificationToken
  2. create UserRoleBinding(CUSTOMER)
  3. RoleProfileProvisioner[CUSTOMER].provision(tx, { userId, context })   ◀── this module
        a. INSERT Customer (PENDING_VERIFICATION) ... ON CONFLICT (userId) DO NOTHING
        b. INSERT CustomerPreference with defaults
        c. write outbox: customer.registered
  4. record legal acceptance through Part 27 (Security & GDPR)
  5. write outbox: user.registered
Authentication ── 202 Accepted (same body whether or not the identifier exists)
Client ── verifies contact (OTP or link) ──▶ Authentication
Authentication: User PENDING_VERIFICATION → ACTIVE (T4), emits user.status.changed
This module (consumes user.status.changed): Customer PENDING_VERIFICATION → ACTIVE (C3), emits customer.status.changed
```

Rules:

1. Provisioning runs **inside the Authentication transaction** through the `tx` handle. If provisioning fails, the whole registration rolls back. There is never a `CUSTOMER` binding without a `Customer`.
2. Provisioning is idempotent (2.3).
3. `context` is validated against a strict schema. Unknown keys are dropped. Invalid values fail provisioning with `CUSTOMER_PROFILE_INVALID`, and Authentication returns a validation error.

```ts
interface CustomerProvisionContext {
  firstName?: string;                    // 1–80 chars after trim (2.4)
  lastName?: string;                     // 1–80 chars after trim
  language?: 'pt-PT' | 'en';             // else customers.preferences.default_language
}
```

4. The Customer is created with `accountStatus = PENDING_VERIFICATION` if the User is `PENDING_VERIFICATION`, and with `ACTIVE` if the User is already `ACTIVE` (2.3).
5. Self-registration does not collect addresses, emergency contacts or accessibility data. Those are collected later, from an authenticated session.
6. Legal acceptance (terms, privacy) is recorded by Part 27 (Security & GDPR) during registration. This module neither stores nor checks it.
7. The welcome message is the concern of Part 28 (Notification Management). Because `customer.registered` fires while the account is still unverified, the welcome message should be keyed to `customer.status.changed` to `ACTIVE` (Q-CU-16).

### 2.3 Automatic vs. Explicit Provisioning

| Part | Rule |
|---|---|
| **Skeleton profile (automatic)** | Created by `RoleProfileProvisioner` whenever a `CUSTOMER` binding is granted, by any of the three paths. It holds identity links, status, reference and default preferences. No manual call exists |
| **Profile completion (explicit)** | Name and preferences are filled in later through `PATCH /customers/me` and `/customers/me/preferences`. Missing fields show up in booking readiness (2.5) |
| **Lazy creation** | **Forbidden.** No endpoint creates a Customer on first use. A missing Customer for an active `CUSTOMER` binding is a data integrity error, repaired by `customer.status.reconcile` (10.3) |

Invariant I1: for every `UserRoleBinding` with `role = CUSTOMER` and `revokedAt IS NULL` there is exactly one `Customer` with that `userId`, and exactly one `CustomerPreference` for it.

Provisioning algorithm (`provision(tx, { userId, context })`):

1. Read the current `UserAccountStatus` through `UserIdentityReader` (8.4), using the same `tx`.
2. `INSERT INTO "Customer" (...) VALUES (...) ON CONFLICT ("userId") DO NOTHING`, then `SELECT ... FOR UPDATE`.
3. If a row already exists, apply this table:

| Existing `Customer.accountStatus` | `statusSource` | Action |
|---|---|---|
| `ACTIVE` or `PENDING_VERIFICATION` | any | No change (idempotent) |
| `SUSPENDED` | any | No change. A role re-grant never lifts a suspension |
| `DEACTIVATED` | `ROLE_REVOKED` | Reinstate to `ACTIVE` if the User is `ACTIVE` (C14). Otherwise `PENDING_VERIFICATION` |
| `DEACTIVATED` | `SELF`, `ADMIN`, `USER_CASCADE`, `ERASURE` | No change. The person uses the reactivation flow (3.4) |
| `DELETED_ANONYMIZED` | any | Fail with `CUSTOMER_ANONYMIZED`. Never resurrect an anonymized profile |

4. Insert `CustomerPreference` if missing, with `language` from `context.language` or `customers.preferences.default_language`.
5. Write the outbox event in the same transaction (`customer.registered` for a new row).

### 2.4 Profile Fields and Validation

| Field | Rule |
|---|---|
| `firstName`, `lastName` | 1–80 characters after trimming. Unicode NFC. Letters from any script, spaces, hyphen and apostrophe. No digits, no control characters, no markup |
| `customerReference` | System generated at provisioning. Immutable. Non-sequential. Safe to show to support staff |
| Email and phone | Not stored here. Owned by `User` |
| Date of birth, national ID, tax number, photo | **Not collected.** Not defined in any document. No personal field is added without a documented need. See Q-CU-14 and Q-CU-15 |

Changing the name is a normal profile update. It needs no step-up (Q-CU-18).

### 2.5 Contact Verification and Booking Readiness

Contact verification belongs to Authentication. This module only reads the result.

- A `Customer` becomes `ACTIVE` only after the `User` becomes `ACTIVE`, which requires at least one verified contact (Part 23 (Authentication) T4, Q-AU-6).
- Part 13 §4.3 requires "Customer account is active" and "required customer information is available". This module turns those into one readiness check.

```ts
type BookingBlockReason =
  | 'CUSTOMER_NOT_ACTIVE'        // accountStatus is not ACTIVE
  | 'USER_NOT_ACTIVE'            // UserAccountStatus is not ACTIVE
  | 'PROFILE_INCOMPLETE'         // a field in customers.booking.required_profile_fields is missing
  | 'PHONE_NOT_VERIFIED';        // customers.booking.require_verified_phone is true and no verified phone

interface BookingReadiness {
  customerId: string;
  canBook: boolean;
  accountStatus: CustomerAccountStatus;
  reasons: BookingBlockReason[];
  missingProfileFields: string[];          // field names only
}
```

Rules:

1. The readiness check always reads authoritative database state. It never uses `cache:customer:{customerId}` (9.6).
2. `PHONE_NOT_VERIFIED` is a proposal. Drivers may need to call the Customer, and Part 13 Q10 raises a pickup PIN or OTP. The business decides (Q-CU-7).
3. `required_profile_fields` is a proposal. The default requires only a first name, which is the only personal field a Driver should need to see (Q-CU-8).
4. Readiness never decides eligibility for a promotion, a payment method or a pricing zone. Those belong to their modules.

### 2.6 Registration Rate Limiting and Abuse

Rate limiting for registration and OTP is defined by Authentication. This module adds none. It only rejects provisioning for a `User` that is not in `PENDING_VERIFICATION` or `ACTIVE`.

---

## 3. Customer Account Status & Lifecycle

### 3.1 `CustomerAccountStatus`

```ts
enum CustomerAccountStatus {
  PENDING_VERIFICATION   // profile exists, the User is not yet verified
  ACTIVE                 // may use customer features
  SUSPENDED              // blocked by an administrator or by the User-level suspension
  DEACTIVATED            // closed by the customer or by an administrator, reversible
  DELETED_ANONYMIZED     // terminal, personal data erased or anonymized
}

enum CustomerStatusSource {
  SELF            // the customer acted
  ADMIN           // an administrator acted on the Customer
  USER_CASCADE    // the User status changed and this module followed
  SYSTEM          // a job or provisioning rule
  ROLE_REVOKED    // the CUSTOMER role binding was revoked
  ERASURE         // locked as part of the GDPR erasure handshake
}
```

`statusSource` records **why** the current status holds. It controls who may reverse it (3.4) and whether a `User` status change may lift it (3.3).

### 3.2 State Transition Matrix

Actors: **Customer**, **Admin** (`ADMIN` with the permission shown, or `SUPER_ADMIN`), **System** (provisioner, event consumer, job).

| # | From → To | Actor | Preconditions | Side effects |
|---|---|---|---|---|
| C1 | none → `PENDING_VERIFICATION` | System (provisioner during Part 23 (Authentication) T1) | `User` is `PENDING_VERIFICATION`. `CUSTOMER` binding is being granted | Create `Customer` and `CustomerPreference`. Emit `customer.registered` |
| C2 | none → `ACTIVE` | System (provisioner for an existing `ACTIVE` User) | `User` is `ACTIVE`. `CUSTOMER` binding is being granted | Same as C1 |
| C3 | `PENDING_VERIFICATION` → `ACTIVE` | System (consumes `user.status.changed`) | The `User` is **currently** `ACTIVE` (re-read, 3.3) | Emit `customer.status.changed` |
| C4 | `ACTIVE`, `PENDING_VERIFICATION` → `SUSPENDED` | Admin with `admin:customer:suspend` | Reason code required. Not the actor's own Customer. `statusSource = ADMIN` | Block new rides, payments and top-ups (3.6). Do not revoke sessions. Emit `customer.status.changed`. Notify the customer. Audit |
| C5 | `ACTIVE`, `PENDING_VERIFICATION` → `SUSPENDED` | System (consumes `user.status.changed` to `SUSPENDED`) | `User` is **currently** `SUSPENDED`. Customer is not already `SUSPENDED` | `statusSource = USER_CASCADE`. Emit `customer.status.changed` |
| C6 | `ACTIVE`, `PENDING_VERIFICATION` → `DEACTIVATED` | System (consumes `user.status.changed` to `DEACTIVATED`) | `User` is **currently** `DEACTIVATED`. The reason is not `ERASURE_PENDING` (C15 handles that) | `statusSource = USER_CASCADE`. Emit `customer.status.changed` |
| C7 | `SUSPENDED` → `ACTIVE` | Admin with `admin:customer:reactivate` | `statusSource = ADMIN`. `User` is `ACTIVE`. Reason code required | Emit `customer.status.changed`. Notify the customer |
| C8 | `SUSPENDED` or `DEACTIVATED` → `ACTIVE` | System (consumes `user.status.changed` to `ACTIVE`) | `statusSource = USER_CASCADE`. `User` is **currently** `ACTIVE` | Emit `customer.status.changed` |
| C9 | `ACTIVE` → `DEACTIVATED` | Customer (step-up) | No `BLOCKING` deactivation obligation (7.2). Optimistic version matches | `statusSource = SELF`. Emit `customer.status.changed`. Revoke customer socket rooms. Optionally deactivate the `User` (7.1, step 6) |
| C10 | `ACTIVE`, `SUSPENDED` → `DEACTIVATED` | Admin with `admin:customer:deactivate` | Reason code required. No `BLOCKING` deactivation obligation | `statusSource = ADMIN`. Emit `customer.status.changed` |
| C11 | `DEACTIVATED` → `ACTIVE` | Customer (step-up) | `statusSource = SELF`. `User` is `ACTIVE`. `CUSTOMER` binding is active | Emit `customer.status.changed` |
| C12 | `DEACTIVATED` → `ACTIVE` | Admin with `admin:customer:reactivate` | `statusSource = ADMIN`. `User` is `ACTIVE`. Reason code required | Emit `customer.status.changed`. Notify the customer |
| C13 | `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED` → `DEACTIVATED` | System (consumes `user.role.revoked` for `CUSTOMER`) | The binding is revoked | `statusSource = ROLE_REVOKED`. Emit `customer.status.changed`. Data kept |
| C14 | `DEACTIVATED` → `ACTIVE` | System (provisioner on re-grant) | `statusSource = ROLE_REVOKED`. `User` is `ACTIVE` | Emit `customer.status.changed` |
| C15 | `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DEACTIVATED` → `DEACTIVATED` | System (consumes `user.anonymization.requested`) | Authentication already cleared blockers (7.5) | `statusSource = ERASURE`. Revoke socket rooms. Enqueue `customer.data.anonymize`. Emit `customer.status.changed` |
| C16 | any non-terminal → `DELETED_ANONYMIZED` | System (job `customer.data.anonymize`) | Erasure handshake reached the Customer step. Or `user.anonymized` was received | Anonymization routine (7.7). Emit `customer.erasure.completed` and `user.anonymization.acknowledged` |

Forbidden transitions return `CUSTOMER_STATUS_TRANSITION_INVALID`. In particular:

- `DELETED_ANONYMIZED` is terminal.
- A Customer cannot suspend themself or lift their own suspension.
- A `SUSPENDED` Customer cannot deactivate themself. An administrator resolves the suspension first.
- An administrator cannot reactivate a Customer whose `statusSource` is `USER_CASCADE` while the `User` is not `ACTIVE`. The `User` must be reactivated first (Part 23 (Authentication) T7, T9).
- A `DEACTIVATED` Customer with `statusSource = ERASURE` cannot be reactivated by anyone.

Every transition uses a compare-and-swap on `Customer.version`. A stale write returns `CUSTOMER_VERSION_CONFLICT`. Every transition writes `statusChangedAt`, `statusChangedByUserId`, `statusSource`, `statusReasonCode`, one audit entry (11.6) and one outbox event (10.1) in the same transaction.

### 3.3 Interaction With the Global `UserAccountStatus`

`UserAccountStatus` is the outermost gate (Part 23 (Authentication) §3.1). `CustomerAccountStatus` is a second, customer-scoped gate.

Rules (these restate Part 23 (Authentication) §3.3):

1. A `Customer` status never lifts a `User` that is not `ACTIVE`. Booking is allowed only if `User` is `ACTIVE` **and** `Customer` is `ACTIVE`.
2. A `User` being `ACTIVE` never implies the `Customer` is `ACTIVE`.
3. This module never writes to `User`. It changes `User` only through `UserLifecycleService.changeStatus` and only in the account-closure case in 7.1.
4. The status events are hints. The consumer of `user.status.changed` **re-reads** the current `UserAccountStatus` through `UserIdentityReader` and acts on that value, not on `toStatus` in the payload. This makes the handler safe against late, duplicated or reordered events.

Cascade table (what the consumer does after re-reading the `User` status):

| Current `User` status | Customer is | `statusSource` | Result |
|---|---|---|---|
| `ACTIVE` | `PENDING_VERIFICATION` | any | → `ACTIVE` (C3) |
| `ACTIVE` | `SUSPENDED` or `DEACTIVATED` | `USER_CASCADE` | → `ACTIVE` (C8) |
| `ACTIVE` | `SUSPENDED` or `DEACTIVATED` | other | No change. The Customer-scoped status stands |
| `SUSPENDED` | `ACTIVE` or `PENDING_VERIFICATION` | any | → `SUSPENDED`, `USER_CASCADE` (C5) |
| `SUSPENDED` | `SUSPENDED` or `DEACTIVATED` | any | No change |
| `DEACTIVATED` | `ACTIVE` or `PENDING_VERIFICATION` | any | → `DEACTIVATED`, `USER_CASCADE` (C6), unless erasure is pending (C15) |
| `DEACTIVATED` | `SUSPENDED` or `DEACTIVATED` | any | No change |
| `DELETED_ANONYMIZED` | any | any | Run C16 if not already done |

Layer 1 of Authentication already blocks every request from a non-`ACTIVE` `User`. The cascade exists for **internal consumers and background work** that do not pass through layer 1 (a payment retry job, a refund job, a dispatch worker). Those consumers call `CustomerValidationService`, which checks both statuses (9.4).

If an event is lost, the daily job `customer.status.reconcile` repairs the drift (10.3).

### 3.4 Who May Reverse a Status

| Current state | May be reversed by |
|---|---|
| `SUSPENDED`, source `ADMIN` | Administrator with `admin:customer:reactivate` |
| `SUSPENDED` or `DEACTIVATED`, source `USER_CASCADE` | The `User` becoming `ACTIVE` again (Part 23 (Authentication) T7, T9). Nobody reverses it at Customer level |
| `DEACTIVATED`, source `SELF` | The Customer (`POST /customers/me/reactivate`, step-up) |
| `DEACTIVATED`, source `ADMIN` | Administrator only |
| `DEACTIVATED`, source `ROLE_REVOKED` | Re-grant of the `CUSTOMER` role |
| `DEACTIVATED`, source `ERASURE` | Nobody |
| `DELETED_ANONYMIZED` | Nobody |

### 3.5 Role Revocation

When the `CUSTOMER` role binding is revoked (administrator action), the Customer moves to `DEACTIVATED` with `statusSource = ROLE_REVOKED` (C13). Nothing is deleted. Open obligations (an active ride, a payment in progress, a wallet balance) continue under their owners' rules. If an obligation is open, the Rides, Payments and Wallet participants (7.2) are notified and handle it. Whether role revocation should be blocked by open obligations is Q-CU-13.

### 3.6 Status-to-Capability Matrix

This matrix is the contract behind `CustomerValidationService` (9.4). `Y` means the operation is allowed for a Customer in that status. It is evaluated **in addition to** the `User` gate.

| `CustomerOperation` | `PENDING_VERIFICATION` | `ACTIVE` | `SUSPENDED` | `DEACTIVATED` | `DELETED_ANONYMIZED` |
|---|---|---|---|---|---|
| `REQUEST_RIDE` (Part 13) | N | Y | N | N | N |
| `GET_FARE_ESTIMATE` (Part 16) | N | Y | N | N | N |
| `CANCEL_OWN_RIDE` (an existing ride, Part 13 and 21) | N | Y | Y | Y | N |
| `SETTLE_EXISTING_PAYMENT` (a ride already created, Part 17) | N | Y | Y | Y | N |
| `ADD_PAYMENT_METHOD` (Part 17) | N | Y | N | N | N |
| `REMOVE_PAYMENT_METHOD` (Part 17) | N | Y | Y | Y | N |
| `WALLET_TOP_UP` (Part 18) | N | Y | N | N | N |
| `WALLET_SPEND` (Part 18) | N | Y | N | N | N |
| `WALLET_VIEW` (Part 18) | N | Y | Y | Y | N |
| `RECEIVE_REFUND` (Part 21 and 18, system initiated) | N | Y | Y | Y | N |
| `VIEW_OWN_HISTORY` (Part 13, 17, 21) | N | Y | Y | Y | N |
| `OPEN_SUPPORT_REQUEST` (Part 31 (Support & Dispute)) | N | Y | Y | N | N |
| `SUBMIT_RATING` (Part 30 (Rating & Review)) | N | Y | N | N | N |

**ADR-005 and ADR-015.** `CANCEL_OWN_RIDE` applies only to a ride before `IN_PROGRESS`. A Customer in any status cannot cancel a ride once it is `IN_PROGRESS`. A suspended Customer cannot request new rides, and an `IN_PROGRESS` ride finishes normally (Part 13 §6.5).

Design reasoning:

- A suspension or deactivation must never strand money. Refunds, settlement of an already created ride and wallet visibility continue for `SUSPENDED` and `DEACTIVATED` Customers.
- Removing a stored payment method is always allowed for a live Customer (privacy and safety).
- `DELETED_ANONYMIZED` is refused for every operation. A refund that targets an anonymized Customer is a Part 21 and Part 17 decision (the original payment method), and this module only returns `CUSTOMER_ANONYMIZED`.
- This matrix is a proposal. The owners of Parts 13, 16, 17, 18 and 21 and Part 31 (Support & Dispute) must confirm each row (Q-CU-12).
- A `User`-level suspension blocks login entirely, so a suspended person cannot use any in-app appeal. The off-platform appeal channel is outside this module (Q-CU-12).

---

## 4. Saved Addresses (`CustomerAddress`) & Emergency Contacts (`EmergencyContact`) Rules

### 4.1 Saved Address Types

```ts
enum AddressLabelType {
  HOME
  WORK
  FAVORITE
}
```

| Type | Rule |
|---|---|
| `HOME` | At most one per Customer. `label` is not used |
| `WORK` | At most one per Customer. `label` is not used |
| `FAVORITE` | Many, up to the limit. `label` is required (1–40 characters), for example "Gym" |

Adding a second `HOME` or `WORK` replaces nothing. It returns `CUSTOMER_ADDRESS_LABEL_CONFLICT`. The client updates the existing entry instead.

### 4.2 Limits

- The total number of saved addresses per Customer is limited by `customers.address.max_count` (proposed 10, Q-CU-2).
- The limit counts all types together.
- Exceeding it returns `CUSTOMER_ADDRESS_LIMIT_REACHED`.
- The limit is checked while the `Customer` row is locked (12.2), so concurrent requests cannot exceed it.
- Lowering the configured limit never deletes existing addresses. It only blocks new ones.

### 4.3 Address and Coordinate Validation

Part 13 §4.2 and §4.3 require an address, latitude and longitude, optional place reference and metadata, and valid coordinate ranges. A saved address uses the same shape so it can be copied into a ride request without conversion.

| Field | Rule |
|---|---|
| `formattedAddress` | Required. 1–300 characters. No control characters |
| `locality` | Optional. 1–100 characters |
| `postalCode` | Optional. If present, must match `^\d{4}-\d{3}$` (Portuguese format `NNNN-NNN`) |
| `countryCode` | ISO 3166-1 alpha-2. Only `PT` is accepted until the business approves another country |
| `latitude` | Required. Finite number from -90 to 90 |
| `longitude` | Required. Finite number from -180 to 180 |
| `placeReference` | Optional. Opaque provider place ID. 1–255 characters. No credentials |
| `additionalInfo` | Optional. Up to 200 characters (floor, door code, notes) |

Coordinate precision is limited to 6 decimal places on storage (`Decimal(9,6)`).

**Portugal region check.** When `customers.address.region_check = PORTUGAL_ENVELOPE`, coordinates must fall inside at least one of three coarse rectangles. These are approximate sanity bounds, not a service-area test, and the exact values must be confirmed by a geographic review before release:

| Region | Latitude range (approx.) | Longitude range (approx.) |
|---|---|---|
| Mainland Portugal | 36.8 to 42.2 | -9.6 to -6.1 |
| Azores | 36.9 to 39.8 | -31.3 to -25.0 |
| Madeira | 32.3 to 33.2 | -17.3 to -16.2 |

- A saved address is **not** proof that a ride can be served there. Part 13 §4.3 requires its own service-area check at booking (item 10).
- A coordinate outside the envelope returns `CUSTOMER_ADDRESS_OUTSIDE_SUPPORTED_REGION`.
- `GLOBAL_RANGE_ONLY` removes the envelope check. The business decides (Q-CU-4).
- Geocoding or place lookup is not done here. If a provider is used, it is an Part 34 (External API Integration) concern, and this module stores only the result.

### 4.4 Default Address

- At most one address per Customer has `isDefault = true` (partial unique index).
- The default address is the suggested pickup. It is a convenience and never overrides what the client sends in a ride request.
- `POST .../addresses/:addressId/default` makes one address the default and clears the previous one in a single statement.
- The first address a Customer saves does not become default automatically. This keeps behaviour explicit.
- Deleting the default address leaves the Customer with no default. No other address is promoted automatically.

### 4.5 Duplicates and History

- A new address with the same `labelType` for `HOME` or `WORK` is rejected (4.1).
- A `FAVORITE` with the same `formattedAddress` and the same coordinates (rounded to 6 places) as an existing one is rejected with `CUSTOMER_ADDRESS_DUPLICATE`.
- Saved addresses are **hard-deleted** on request. There is no soft delete. A ride never refers to a saved address by ID. It stores its own pickup and destination snapshot (Part 13 §4.2), so deleting a saved address cannot change ride history.
- Whether a Customer's recently used places are tracked is not defined by any document and is out of scope.

### 4.6 Emergency Contacts

```ts
enum EmergencyContactRelationship {
  SPOUSE_OR_PARTNER
  PARENT
  CHILD
  SIBLING
  FRIEND
  COLLEAGUE
  OTHER
}
```

| Rule | Detail |
|---|---|
| Limit | Up to `customers.emergency_contact.max_count` (proposed 3, Q-CU-3). Exceeding returns `CUSTOMER_EMERGENCY_CONTACT_LIMIT_REACHED` |
| Required fields | `fullName` (1–100 characters), `phoneNumber`, `relationship` |
| Primary contact | At most one `isPrimary = true`. If the Customer has exactly one contact, it is primary |
| Duplicates | The same normalized phone number cannot be saved twice for one Customer (`CUSTOMER_EMERGENCY_CONTACT_DUPLICATE`) |
| Own number | The number cannot equal the Customer's own verified phone (`CUSTOMER_EMERGENCY_CONTACT_SELF_NUMBER`). Checked through `UserIdentityReader` |
| Removal | Hard delete. No history of removed contacts is kept |

### 4.7 SOS Contact Validation

1. `phoneNumber` is normalized to E.164 with a standard phone-number library. Any internationally valid number is accepted unless the business restricts to Portuguese numbers (Q-CU-9).
2. Premium-rate and shared-cost number ranges are rejected (`CUSTOMER_EMERGENCY_CONTACT_INVALID_PHONE`).
3. `phoneNumberHash` is an HMAC of the normalized number. It is used only for duplicate detection and rate limiting. The key is managed under Part 27 (Security & GDPR) §23.10 (`EncryptionKeyMetadata`).
4. `phoneNumberEncrypted` stores the number encrypted at the application level, with the same pattern Part 23 (Authentication) §5 uses for invitation contacts. `phoneLast4` is stored so list views and admin views can show a masked number without decrypting.
5. The Customer must confirm that the contact knows they are listed and agrees to be contacted. The confirmation time is stored as `attestedAt`. The API rejects a request with `attestation = false` (`CUSTOMER_EMERGENCY_CONTACT_ATTESTATION_REQUIRED`).
6. Verifying the contact's phone by OTP is **not** part of the baseline. It would need a new verification purpose in Part 23 (Authentication) §5 and is raised as Q-CU-9.

### 4.8 Notification Eligibility

A contact is **eligible to be notified** when all of these hold:

- The row exists (not removed).
- `phoneNumber` passes the validation in 4.7.
- `attestedAt` is set.
- The owning Customer is not `DELETED_ANONYMIZED`.

Eligibility is evaluated at the moment a safety workflow asks (4.9). It is not cached.

**Enrolment notice.** A contact is a third party who has not agreed to anything inside the platform. The platform should tell the contact, once, that they were listed. The module publishes `customer.emergency_contact.added`. Part 28 (Notification Management) sends a transactional message, and this module records `notifiedAt`. The wording, the legal basis and whether to send at all need legal review (Q-CU-9). The event never contains the phone number. The sender reads it through the safety contract at send time.

**Abuse protection.** A malicious Customer could use "add contact" to send messages to arbitrary numbers. Therefore:

- At most one successful add per `customers.emergency_contact.add_cooldown_seconds` per Customer.
- At most one enrolment notice per phone hash per 30 days (Redis key `ratelimit:customer-ec:{phoneNumberHash}`, Part 22 (System Architecture) §8.2 `ratelimit:` namespace).
- Both limits return `429` with `Retry-After`.

### 4.9 What This Module Does Not Do for SOS

No document defines an SOS button, an emergency-services call, a trip-sharing link or a message template. Part 22 (System Architecture) and the Roadmap do not name an owner for it. Part 31 (Support & Dispute) §14 says safety incidents follow a "designated emergency workflow" that is not defined.

This module therefore provides only data and an access contract:

```ts
interface SafetyContactProvider {
  getNotifiableContacts(input: {
    customerId: string;
    purpose: 'SOS' | 'TRIP_SAFETY';
    requestedBy: { module: string; actorUserId?: string; rideId?: string };
  }): Promise<NotifiableContact[]>;
}

interface NotifiableContact {
  emergencyContactId: string;
  fullName: string;
  phoneNumber: string;            // E.164, decrypted only here
  relationship: EmergencyContactRelationship;
  isPrimary: boolean;
}
```

- Only registered safety modules may call it (module allow-list). Every call writes a `DataAccessLog` entry with the purpose and `rideId`.
- It returns at most `max_count` contacts and never returns contacts of another Customer.
- It does not send anything. Sending is Part 28 (Notification Management) with a critical priority (Part 28 (Notification Management) §5).
- Who owns the SOS workflow, and what is shared with the contact, is Q-CU-9. Part 31 (Support & Dispute) §14 or a new safety module must define it before the contract is used.

---

## 5. Customer Preferences & Accessibility Settings

### 5.1 Scope

`CustomerPreference` holds the Customer's **service preferences**. It does not hold marketing consent, channel switches or legal acceptance (5.4). It exists for every Customer (1:1), created with defaults at provisioning (2.3).

### 5.2 Language and Locale

```ts
enum SupportedLocale {
  PT_PT     // API value "pt-PT"
  EN        // API value "en"
}
```

- The API accepts and returns the strings `pt-PT` and `en`. They map to `PT_PT` and `EN` in storage.
- The initial list matches Part 28 (Notification Management) §9 ("English", "Portuguese"), which still needs business confirmation (Q-CU-11). Adding a language is a migration of this enum plus a template set in Part 28 (Notification Management).
- The default comes from the registration `language` value, then from `customers.preferences.default_language`.
- This is the **only** place a Customer's preferred language is stored. Part 28 (Notification Management) resolves a recipient's language through `CustomerService.getLanguage(customerId)` and applies its own fallback language (Part 28 (Notification Management) §9).
- Language affects message and receipt text only. It never changes pricing, currency or business rules.

### 5.3 Accessibility Needs

```ts
enum AccessibilityNeed {
  WHEELCHAIR_USER
  MOBILITY_ASSISTANCE
  ASSISTANCE_ANIMAL
  VISUAL_IMPAIRMENT
  HEARING_IMPAIRMENT
  OTHER_SUPPORT_NEEDED
}
```

This list is proposed. The business confirms it (Q-CU-10).

Rules:

1. Accessibility needs may reveal health information. Under GDPR that can be special-category data. No document handles this. This module therefore treats the field as **restricted personal data**: it is classified as Confidential or higher (Part 27 (Security & GDPR) §9), is never logged, is never returned to a Driver, an Operator or an administrator without the specific permission and `DataAccessLog` entry in 11.4, and is erased in full (7.7).
2. Saving a non-empty list requires an active consent for a purpose such as `ACCESSIBILITY_DATA_PROCESSING`. That purpose does not exist in Part 27 (Security & GDPR) §12 and must be registered there. The check goes through a read contract (`ConsentReader.hasActiveConsent(userId, purpose)`, proposed). Without it the API returns `CUSTOMER_ACCESSIBILITY_CONSENT_REQUIRED`. Clearing the list never needs consent. Withdrawing the consent clears the list.
3. Whether a need is copied into a ride request is decided by the Ride request, not by this module. A Customer's saved need is a **pre-fill suggestion** sent with the request. The Ride module snapshots it (Part 13 owns that data).
4. No document defines how a need affects matching, vehicle category or dispatch. This module makes no promise that a need is honoured (Q-CU-10).

### 5.4 Separation From Consent and Notification Preferences

| Item | Owner | Where it is read or written |
|---|---|---|
| Marketing email, SMS and push **consent** | Part 27 (Security & GDPR) (`UserConsent`, §12, §23.2) | Part 27 (Security & GDPR) consent endpoints |
| Terms and privacy acceptance | Part 27 (Security & GDPR) (`UserLegalAcceptance`) | Part 27 (Security & GDPR) |
| Channel switches (push, email, SMS, in-app), promotional switch, category preferences | Part 28 (Notification Management) (`NotificationPreference`, §10, §21.4) | `/notifications/preferences` |
| Preferred language | **This module** (`CustomerPreference.language`) | `/customers/me/preferences` |
| Accessibility needs | **This module** (consent-gated, 5.3) | `/customers/me/preferences` |
| Ride and receipt preferences | **This module** | `/customers/me/preferences` |
| Default payment method | Part 17 (`PaymentMethod`) | Part 17 endpoints. Not stored here |

Rules:

- This module never stores a marketing flag, never reads `UserConsent` to decide a preference, and never blocks a customer-facing feature because marketing consent is missing (Part 27 (Security & GDPR) §12: declining marketing consent must not prevent essential ride services).
- A change to a preference here never changes consent or channel switches, and the reverse.
- The mobile client reads three places for one settings screen. A backend aggregate is out of scope (Q-CU-17).

### 5.5 Ride and Receipt Preferences

```ts
enum ReceiptDeliveryChannel {
  EMAIL
  IN_APP_ONLY
}
```

| Field | Rule |
|---|---|
| `preferredVehicleCategory` | Optional string. The allowed values come from the Vehicle category list used by Part 13. Validated at booking, never as an enum here |
| `defaultRideInstructions` | Optional. Up to 200 characters. Pre-fills Part 13 `customerInstructions` |
| `receiptDelivery` | Default `EMAIL`. If `EMAIL` is chosen but the User has no verified email, delivery falls back to `IN_APP_ONLY` |

Receipt delivery is a **channel preference only**. It never removes, hides or delays a receipt or invoice record. Legal receipt and invoice content, numbering and tax data are owned by Part 17 and the finance specifications and are not defined here.

### 5.6 Update Rules

- `PATCH /customers/me/preferences` is a partial update. Unknown keys are rejected.
- Each preference change emits `customer.preferences.updated` with the **field names** changed, never the values.
- Last write wins on separate fields. The row carries a `version`, and a request that sends `version` gets compare-and-swap (`CUSTOMER_VERSION_CONFLICT`).

---

## 6. Ride History, Financial & Cross-Module Ownership Boundaries

### 6.1 Principle

The Customer owns the **right to see and use** their rides, payments, wallet, promotions, ratings and support requests. Those records are owned by other modules and stored in their tables. This module provides three things only:

1. The ownership predicate: `resource.customerId === auth.customer.customerId` (layer 4).
2. The status gate: `CustomerValidationService` (3.6, 9.4).
3. Lifecycle hooks: events and the `CustomerLifecycleParticipant` contract (7.2).

It adds no table and no endpoint that duplicates another module's data. In particular there is no `/customers/me/rides`, `/customers/me/payments` or `/customers/me/wallet`. The Master Development Checklist item "Customer ride history" is delivered by `GET /api/v1/rides` in Part 13 §13.1, protected by the ownership predicate.

### 6.2 Cross-Module Access Table

| Capability | Owner | Customer entry points (from the owning spec) | `customerId` stored as | Customer-status gate |
|---|---|---|---|---|
| Request a ride, ride history, ride details, cancel | Part 13 | `POST /rides`, `GET /rides`, `GET /rides/:rideId`, `POST /rides/:rideId/cancel` | `Ride.customerId` = `Customer.id` | `REQUEST_RIDE`, `VIEW_OWN_HISTORY`, `CANCEL_OWN_RIDE` |
| Live tracking | Part 15 | `GET /rides/:rideId/tracking`, room `customer:{customerId}` | Room key = `Customer.id` | `VIEW_OWN_HISTORY` plus Part 15 session rules |
| Fare estimate and quote | Part 16 | Part 16 §18.2 customer APIs | `FareQuote.customerId` = `Customer.id` | `GET_FARE_ESTIMATE` |
| Payments, payment methods | Part 17 | `/payments`, `/payment-methods` | `Payment.customerId`, `PaymentMethod.customerId` = `Customer.id` | `SETTLE_EXISTING_PAYMENT`, `ADD_PAYMENT_METHOD`, `REMOVE_PAYMENT_METHOD` |
| Wallet and top-up | Part 18 | `/wallet`, `/wallet/transactions`, `/wallet/top-up`, `/wallet/payments` | `Wallet.ownerId` = `Customer.id` when `ownerType = CUSTOMER` | `WALLET_VIEW`, `WALLET_TOP_UP`, `WALLET_SPEND` |
| Cancellation and refund | Part 21 | `/rides/:rideId/cancellation`, `/refunds`, `/rides/:rideId/refund-requests` | `customerId` = `Customer.id` | `CANCEL_OWN_RIDE`, `RECEIVE_REFUND` |
| Promotions and referral | Part 29 (Promo Code & Discount Management) | Promo customer endpoints | `customerId`, `referrerCustomerId`, `referredCustomerId` = `Customer.id` | A Customer-status check by Promo through `CustomerValidationService` |
| Ratings | Part 30 (Rating & Review Management) | Rating endpoints | The module must state whether `reviewerId` is a `userId` or a `customerId`. For a Customer reviewer, `Customer.id` is recommended | `SUBMIT_RATING` |
| Support tickets and disputes | Part 31 (Support & Dispute Management) | Support endpoints | Requester ID must be stated by that spec. `Customer.id` for a Customer requester | `OPEN_SUPPORT_REQUEST` |
| Notifications | Part 28 (Notification Management) | `/notifications/*` | Recipient is `userId` | Language and display name through `CustomerService` |
| Privacy requests and consent | Part 27 (Security & GDPR) | Privacy and consent endpoints | `userId` | None |

### 6.3 Resolving the Customer for a Request

The Customer resolver is the layer 4 ownership resolver for the `CUSTOMER` role (Part 23 (Authentication) §6.5). It runs once per request:

1. Read `userId` from the validated token (layer 1).
2. Load the `Customer` by `userId` (unique index, one query). If none exists, fail with `CUSTOMER_NOT_FOUND` (a violation of invariant I1 that is also logged as an error).
3. Attach `req.auth.customer = { customerId, accountStatus, version }`.
4. Enforce the allowed `CustomerAccountStatus` set declared by the route (9.1 says which routes allow which statuses).
5. For routes with a path parameter, check that the resource's `customerId` equals the resolved `customerId`. A mismatch returns `404`, never `403`, so resource existence is not revealed.

```ts
protect({
  roles: ['CUSTOMER'],
  ownership: customerSelfResolver({ allowedStatuses: ['ACTIVE'] }),   // body or path never supplies customerId
})
```

A User with several roles calling a customer route is evaluated as a Customer. The route declares `CUSTOMER`, so the "any accepted role" rule in Part 23 (Authentication) §2 applies.

### 6.4 Integration Rules for Other Modules

1. Never accept `customerId` from a client body, query or header on a customer self-service route. Use `req.auth.customer.customerId`.
2. Never copy name, phone, email or address into your own tables except as a **snapshot** that the owning spec explicitly allows (for example the ride pickup and destination, Part 13 §4.2). Snapshot rows are owned and anonymized by the module that stores them (7.7).
3. For any operation in the matrix in 3.6, call `CustomerValidationService` before acting, inside your own transaction where the operation creates a record (12.3).
4. Do not read `Customer` tables directly. Use `CustomerService` and `CustomerValidationService`.
5. To show the Driver a rider name, use `CustomerService.getDisplayName` (first name only by default). Never expose last name, phone, email, addresses or preferences to a Driver or Operator unless the owning spec and Part 27 (Security & GDPR) §8 allow it for that purpose.

---

## 7. Account Deactivation, Wallet Closure & GDPR Erasure Workflow

### 7.1 Deactivation vs. Erasure

Deactivation and erasure are **separate workflows** (Part 27 (Security & GDPR) §16).

| | Deactivation | Erasure |
|---|---|---|
| Initiator | Customer (self) or administrator | The data subject through a `PrivacyRequest` of type `DATA_ERASURE` |
| Reversible | Yes (3.4) | No |
| Data | Kept | Anonymized (7.7) |
| Scope | The Customer role. The `User` stays unless account closure is requested | The whole `User` and every role profile |
| Orchestrator | This module | Part 27 (Security & GDPR), with Authentication |

Self-service deactivation steps (`POST /customers/me/deactivate`):

1. Check feature flag `customers.self_deactivation` is enabled for the caller (otherwise `CUSTOMER_DEACTIVATION_UNAVAILABLE`).
2. Require step-up (`ACCOUNT_SECURITY_CHANGE`, Q-CU-18).
3. Open a transaction. `SELECT ... FOR UPDATE` the `Customer` row. Verify `accountStatus = ACTIVE` and `version`.
4. Collect obligations from every registered participant (7.2). If any is `BLOCKING` for `DEACTIVATION`, abort with `CUSTOMER_DEACTIVATION_BLOCKED` and the obligation list.
5. Set `DEACTIVATED`, `statusSource = SELF`, `statusReasonCode` (optional enum: `NO_LONGER_NEEDED`, `PRIVACY_CONCERN`, `OTHER`). Write the outbox event.
6. If the request has `deactivateAccount = true` **and** the User has no other active non-admin role binding, call `UserLifecycleService.changeStatus({ targetStatus: DEACTIVATED, actorUserId: userId })` (Part 23 (Authentication) T8). Otherwise return `CUSTOMER_ACCOUNT_HAS_OTHER_ROLES`.
7. After commit, delete `cache:customer:{customerId}` and revoke the customer's Socket.IO rooms. Sessions are revoked only if step 6 ran (Authentication does that).
8. `GET /customers/me/deactivation-check` runs steps 3 to 4 read-only and returns the obligation list without changing anything.

### 7.2 Lifecycle Participants and Obligations

Other modules do not give this module their data. They register a participant that answers one read-only question.

```ts
type CustomerWorkflow = 'DEACTIVATION' | 'ERASURE';

interface Obligation {
  code: ObligationCode;
  severity: 'BLOCKING' | 'ADVISORY';
  resolution: 'WAIT' | 'CUSTOMER_ACTION' | 'ADMIN_ACTION';
  referenceId?: string;                 // for example a rideId or disputeId. Never a name or amount
}

type ObligationCode =
  | 'ACTIVE_RIDE'                 // Part 13: ride in a non-terminal status
  | 'SCHEDULED_RIDE'              // Part 13: only if scheduled rides exist
  | 'PAYMENT_IN_PROGRESS'         // Part 17
  | 'UNPAID_AMOUNT'               // Part 17: an owed amount, if the business model allows one
  | 'REFUND_IN_PROGRESS'          // Part 21 / 17
  | 'WALLET_TOP_UP_PENDING'       // Part 18
  | 'WALLET_FUNDS_RESERVED'       // Part 18
  | 'WALLET_BALANCE_NONZERO'      // Part 18
  | 'OPEN_DISPUTE'                // Part 31 (Support & Dispute)
  | 'PROMOTION_RESERVATION'       // Part 29 (Promo)
  | 'LEGAL_HOLD'                  // Part 27 (Security & GDPR)
  | 'PARTICIPANT_UNAVAILABLE';    // a participant did not answer in time

interface CustomerLifecycleParticipant {
  readonly module: string;
  assess(customerId: string, workflow: CustomerWorkflow): Promise<Obligation[]>;   // read only, fast
  exportCustomerData?(customerId: string): Promise<unknown>;                         // Part 27 (Security & GDPR) §14.5
  onCustomerStatusChanged?(event: { customerId: string; fromStatus: string; toStatus: string }): Promise<void>;
  onCustomerErasure?(customerId: string): Promise<void>;                              // anonymize own snapshots (7.7)
}
```

Rules:

- Participants register at start-up through `CustomerLifecycleRegistry.register`.
- Each `assess` call has a short timeout. A timeout returns `PARTICIPANT_UNAVAILABLE` as `BLOCKING` (fail closed).
- `assess` never changes data and never takes a lock on `Customer`.
- The feature flag `customers.self_deactivation` lists the Rides, Payments and Wallet participants in `requiredCapabilities`, so it cannot be enabled while one is missing.

### 7.3 Obligation Policy Table

The severity per workflow is a proposal. Each cell is a decision for the business (Q-CU-5, Q-CU-6).

| Obligation | Owner | Deactivation | Erasure | How it clears |
|---|---|---|---|---|
| `ACTIVE_RIDE` | Part 13 | **BLOCKING** | **BLOCKING** | Ride reaches a terminal status |
| `SCHEDULED_RIDE` | Part 13 | ADVISORY (Rides cancels it on `customer.status.changed`) | **BLOCKING** | Cancel or complete |
| `PAYMENT_IN_PROGRESS` | Part 17 | **BLOCKING** | **BLOCKING** | Payment reaches a terminal state |
| `UNPAID_AMOUNT` | Part 17 | **BLOCKING** | **BLOCKING** | Amount settled or written off by an administrator |
| `REFUND_IN_PROGRESS` | Part 21, 17 | ADVISORY (refund continues, 3.6) | **BLOCKING** | Refund confirmed |
| `WALLET_TOP_UP_PENDING` | Part 18 | **BLOCKING** | **BLOCKING** | Top-up confirmed or failed |
| `WALLET_FUNDS_RESERVED` | Part 18 | **BLOCKING** | **BLOCKING** | Reservation released |
| `WALLET_BALANCE_NONZERO` | Part 18 | ADVISORY (wallet kept, no spending, 7.4) | **BLOCKING** | Part 18 disposition completes (7.4) |
| `OPEN_DISPUTE` | Part 31 (Support & Dispute) | ADVISORY (the case continues) | **BLOCKING** | Case closed |
| `PROMOTION_RESERVATION` | Part 29 (Promo) | ADVISORY (Promo releases it) | ADVISORY | Promo releases it |
| `LEGAL_HOLD` | Part 27 (Security & GDPR) | ADVISORY | **BLOCKING** | Hold lifted |
| `PARTICIPANT_UNAVAILABLE` | any | **BLOCKING** | **BLOCKING** | Retry |

An `ADVISORY` obligation is shown to the Customer and recorded. It never stops the workflow.

### 7.4 Wallet Closure and Balance Handling

Part 18 does not define wallet closure, and its open question asks what happens to wallet funds when a Customer account is closed. This module does not touch wallet balances. It defines only the hook and the policy options.

**Deactivation (reversible).**

- The wallet is kept. Part 18 is notified through `customer.status.changed` (and `onCustomerStatusChanged`) and must stop `WALLET_SPEND` and `WALLET_TOP_UP` (3.6).
- The Customer can still view the wallet and receive refunds (3.6).
- A non-zero balance is an `ADVISORY` obligation. The Customer is told that the balance stays but cannot be spent until reactivation.

**Erasure (irreversible).**

- A non-zero balance, a reservation or a pending top-up is a `BLOCKING` obligation. Authentication's `beginErasure` returns it as a blocker and Part 27 (Security & GDPR) decides whether to defer (Part 23 (Authentication) §3.5).
- Part 18 owns the **disposition workflow** (for example refund to the original payment method, or an administrator-approved write-off). Wallet funds may be regulated money. Whether they are refundable, withdrawable or expire is undecided (Part 18 §26.1).
- The wallet record and ledger entries are **never deleted**. They are financial records kept under the retention policy. Only the link to a person is removed, because the `Customer` row is anonymized and keeps its `id`.

**Options for the business (Q-CU-5):**

| Option | Deactivation | Erasure |
|---|---|---|
| A (proposed) | Wallet kept and frozen for spending. Balance does not block | Balance must be zero first through Part 18 disposition |
| B | Balance must be zero first | Same as A |
| C | Wallet auto-closed and balance refunded | Same as A |

### 7.5 GDPR Erasure Handshake (Customer Step)

Part 23 (Authentication) §3.5 defines the whole sequence. The Customer-specific part:

| Step | Who | What |
|---|---|---|
| 1 | Part 27 (Security & GDPR) | Verifies the requester. `PrivacyRequest` of type `DATA_ERASURE` approved |
| 2 | Part 27 (Security & GDPR) to Authentication | `UserLifecycleService.beginErasure(userId, privacyRequestId)` |
| 3 | Authentication to this module | Calls `ErasureBlockerProvider.findBlockers(userId)` on this module. Section 8.4 implementation: resolve the Customer, run `assess(customerId, 'ERASURE')` on every participant, return the codes of `BLOCKING` obligations |
| 4 | Part 23 (Authentication) | If no blockers: `User` → `DEACTIVATED` with `ERASURE_PENDING`. Emits `user.anonymization.requested` |
| 5 | This module | Consumes it. Applies C15 (`DEACTIVATED`, `statusSource = ERASURE`). Enqueues `customer.data.anonymize` |
| 6 | Job | Runs the anonymization routine (7.7). Calls `onCustomerErasure` on every participant. Emits `customer.erasure.completed` and `user.anonymization.acknowledged` |
| 7 | Part 23 (Authentication) | After all acknowledgements or the deadline, `auth.user.anonymize` moves the `User` to `DELETED_ANONYMIZED` |
| 8 | This module | Consumes `user.anonymized` as a safety net. If the Customer is not yet anonymized, runs C16 |

Rules:

- If the `User` has no `Customer` row, `findBlockers` returns an empty list.
- Blockers are evaluated before the access lock, so a blocked request leaves the account fully usable.
- Between step 4 and step 6 the Customer is locked out. If a blocker appears in that window (a payment callback arrives), the job re-checks and defers. It never anonymizes while a `BLOCKING` obligation exists. It retries with backoff and reports the deferral to Part 27 (Security & GDPR).
- Retention periods themselves are not defined in the documents (Part 27 (Security & GDPR) §28). This module hardcodes none.

### 7.6 Grace Period and Automatic Erasure

No document defines a grace period before anonymization, or automatic erasure of long-deactivated accounts.

- The baseline has **no automatic erasure**. A deactivated Customer stays deactivated until reactivated or erased on request.
- `customers.deactivation.auto_erasure_after_days` is `UNSET`. If the business sets it, the retention rule belongs in Part 27 (Security & GDPR) `DataRetentionPolicy`, which would call this module through the erasure handshake. This module will not erase on its own (Q-CU-6).
- Whether the erasure request itself has a cooling-off period is decided by Part 27 (Security & GDPR).

### 7.7 Anonymization Rules

The routine runs in one transaction per owned table set, is idempotent (guarded by `anonymizedAt`) and never deletes the `Customer` row.

| Data | Action |
|---|---|
| `Customer.firstName`, `lastName` | Set to null |
| `Customer.statusReasonCode` | Replace with `ERASED` |
| `Customer.accountStatus`, `anonymizedAt`, `version` | `DELETED_ANONYMIZED`, set, incremented |
| `Customer.id`, `userId`, `customerReference`, `createdAt` | **Kept.** They are pseudonymous keys and keep financial and audit history valid. Legal review of `customerReference` is Q-CU-14 |
| `CustomerAddress` | All rows hard-deleted |
| `EmergencyContact` | All rows hard-deleted (including encrypted number and hash) |
| `CustomerPreference` | Row deleted (accessibility data is erased with it) |
| `cache:customer:{customerId}` | Deleted |
| Customer socket rooms | Revoked |
| Rate-limit keys that contain a contact hash | Left to expire. They hold no number |
| `SecurityAuditLog`, `DataAccessLog` | Kept (Part 27 (Security & GDPR) §16). They contain IDs only |
| Ride, Payment, Wallet, Refund and tax or financial records | Owned and retained by their modules under the retention policy |
| Ride pickup and destination snapshots, support messages, review text | Anonymized or generalized by the owning module in `onCustomerErasure`, subject to Part 13 Q30 and Part 27 (Security & GDPR) §16 |

---

## 8. Data Models

Conceptual Prisma models. `ID` follows the project's identifier convention, which the documents do not define (Q-CU-1). Field names are camelCase, model names are PascalCase singular, enums are UPPER_SNAKE_CASE, and all timestamps are UTC. `@map` and soft-delete rules are not defined in the documents. This spec uses none.

### 8.1 Models Owned by This Module

**Customer**

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK. This is `customerId` (1.5) |
| `userId` | ID | FK `User`. **Unique. Immutable** |
| `customerReference` | String | Unique. Immutable. Non-sequential. System generated |
| `accountStatus` | CustomerAccountStatus | Default `PENDING_VERIFICATION` |
| `statusSource` | CustomerStatusSource | Why the status holds (3.1) |
| `statusReasonCode` | String? | Code only, never free text. Required on suspension and admin deactivation |
| `statusChangedAt` | DateTime | |
| `statusChangedByUserId` | ID? | FK `User`. Null for system actions |
| `firstName` | String? | 1–80 characters. Null after anonymization |
| `lastName` | String? | 1–80 characters. Null after anonymization |
| `profileCompletedAt` | DateTime? | Set when every field in `customers.booking.required_profile_fields` is present |
| `anonymizedAt` | DateTime? | Set with `DELETED_ANONYMIZED` |
| `version` | Int | Optimistic lock. Default 0 |
| `createdAt`, `updatedAt` | DateTime | |

Constraints and indexes:

- Unique `userId`. Unique `customerReference`.
- Indexes: `(accountStatus, createdAt)`, `(statusSource)`.
- `CHECK ("accountStatus" <> 'DELETED_ANONYMIZED' OR ("firstName" IS NULL AND "lastName" IS NULL AND "anonymizedAt" IS NOT NULL))`, added in a raw SQL migration.
- Foreign keys from other modules to `Customer.id` use `ON DELETE RESTRICT`. The row is never deleted.
- `Customer` has no email, phone, password or session field.

**CustomerAddress**

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `customerId` | ID | FK `Customer`. `ON DELETE CASCADE` is not used. The row is deleted by the anonymization routine |
| `labelType` | AddressLabelType | `HOME`, `WORK`, `FAVORITE` |
| `label` | String? | Required when `labelType = FAVORITE`. Null otherwise. 1–40 characters |
| `formattedAddress` | String | 1–300 characters |
| `locality` | String? | |
| `postalCode` | String? | Pattern `^\d{4}-\d{3}$` |
| `countryCode` | String | Default `PT` |
| `latitude` | Decimal(9,6) | -90 to 90 |
| `longitude` | Decimal(9,6) | -180 to 180 |
| `placeReference` | String? | |
| `additionalInfo` | String? | Up to 200 characters |
| `isDefault` | Boolean | Default false |
| `createdAt`, `updatedAt` | DateTime | |

Constraints and indexes:

- Index `(customerId)`.
- Partial unique `(customerId) WHERE "isDefault"` (one default).
- Partial unique `(customerId, "labelType") WHERE "labelType" IN ('HOME','WORK')`.
- `CHECK` for latitude and longitude ranges.
- `CHECK ("labelType" <> 'FAVORITE' OR "label" IS NOT NULL)`.
- Partial unique indexes and `CHECK` constraints are added in raw SQL migrations, because Prisma does not declare them.

**EmergencyContact**

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `customerId` | ID | FK `Customer` |
| `fullName` | String | 1–100 characters |
| `phoneNumberEncrypted` | String | Application-level ciphertext of the E.164 number |
| `phoneNumberHash` | String | HMAC of the normalized number. For duplicate detection only |
| `phoneLast4` | String | Last four digits, for masked display |
| `relationship` | EmergencyContactRelationship | |
| `isPrimary` | Boolean | Default false |
| `attestedAt` | DateTime | Customer confirmed the contact knows and agrees (4.7) |
| `notifiedAt` | DateTime? | When the enrolment notice was sent (4.8) |
| `createdAt`, `updatedAt` | DateTime | |

Constraints and indexes:

- Unique `(customerId, phoneNumberHash)`.
- Partial unique `(customerId) WHERE "isPrimary"`.
- Index `(customerId)`.
- The count limit cannot be declared in the schema. It is enforced under the `Customer` row lock (12.2).

**CustomerPreference**

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `customerId` | ID | FK `Customer`. **Unique** |
| `language` | SupportedLocale | Not null. Set at provisioning |
| `accessibilityNeeds` | AccessibilityNeed[] | Default empty. Restricted data (5.3) |
| `preferredVehicleCategory` | String? | Validated at booking, not as an enum |
| `receiptDelivery` | ReceiptDeliveryChannel | Default `EMAIL` |
| `defaultRideInstructions` | String? | Up to 200 characters |
| `version` | Int | Default 0 |
| `createdAt`, `updatedAt` | DateTime | |

### 8.2 Enums

`CustomerAccountStatus`, `CustomerStatusSource`, `AddressLabelType`, `EmergencyContactRelationship`, `SupportedLocale`, `AccessibilityNeed`, `ReceiptDeliveryChannel` (values in 3.1, 4.1, 4.6, 5.2, 5.3, 5.5).

### 8.3 Models Referenced, Not Redefined

| Model | Owner | Used here for |
|---|---|---|
| `User`, `UserRoleBinding` | Part 23 (Authentication) | `Customer.userId`. Role binding invariant I1 |
| `UserConsent`, `PrivacyRequest`, `DataRetentionPolicy` | Part 27 (Security & GDPR) | Consent gate, erasure, retention (5.3, 7.5) |
| `SecurityAuditLog`, `DataAccessLog` | Part 27 (Security & GDPR) | Audit and data-access records (11.6) |
| `NotificationPreference` | Part 28 (Notification Management) | Channel switches (5.4) |
| `Ride`, `Payment`, `PaymentMethod`, `Wallet`, `FareQuote` | Parts 13, 16, 17, 18 | Foreign keys to `Customer.id` |

### 8.4 Status History

No `CustomerStatusHistory` table is added. Status changes are recorded in `SecurityAuditLog` and in the admin audit trail, and the `Customer` row keeps the latest change. Part 13 keeps a `RideStatusHistory` table for rides, so the business may want the same here (Q-CU-19).

---

## 9. API Endpoints & Internal Module Contracts

All routes are under `/api/v1`. Responses use the `ApiResponse<T>` envelope (Part 22 (System Architecture) §12.2) and the proposed `ApiErrorBody` extension from Part 23 (Authentication) §8 (`{ success: false, message, error: { code, details?, requestId } }`). Pagination uses `meta.page`, `meta.limit`, `meta.total` (Part 22 (System Architecture) §12.3).

Notation follows Part 23 (Authentication) §8: **Role**, **Perm** (permission code), **Step-up**. The "Customer status" column lists which `CustomerAccountStatus` values the layer 4 resolver admits (3.6). `R` means read-only.

### 9.1 Customer Self-Service: `/api/v1/customers`

| Method | Path | Access | Customer status | Purpose |
|---|---|---|---|---|
| GET | `/customers/me` | Role `CUSTOMER` | `ACTIVE`, `SUSPENDED` (R), `DEACTIVATED` (R) | Own profile and status |
| PATCH | `/customers/me` | Role `CUSTOMER` | `ACTIVE` | Update `firstName`, `lastName`. Body carries `version` |
| GET | `/customers/me/readiness` | Role `CUSTOMER` | `ACTIVE`, `SUSPENDED`, `DEACTIVATED` | Booking readiness (2.5) |
| GET | `/customers/me/addresses` | Role `CUSTOMER` | `ACTIVE`, `SUSPENDED` (R), `DEACTIVATED` (R) | List saved addresses |
| POST | `/customers/me/addresses` | Role `CUSTOMER` | `ACTIVE` | Create an address |
| GET | `/customers/me/addresses/:addressId` | Role `CUSTOMER`, ownership | as GET list | Address detail |
| PATCH | `/customers/me/addresses/:addressId` | Role `CUSTOMER`, ownership | `ACTIVE` | Update an address |
| DELETE | `/customers/me/addresses/:addressId` | Role `CUSTOMER`, ownership | `ACTIVE` | Delete an address |
| POST | `/customers/me/addresses/:addressId/default` | Role `CUSTOMER`, ownership | `ACTIVE` | Make it the default |
| GET | `/customers/me/emergency-contacts` | Role `CUSTOMER` | `ACTIVE`, `SUSPENDED` (R), `DEACTIVATED` (R) | List contacts. Full number to the owner only |
| POST | `/customers/me/emergency-contacts` | Role `CUSTOMER`, rate limited | `ACTIVE` | Add a contact |
| PATCH | `/customers/me/emergency-contacts/:contactId` | Role `CUSTOMER`, ownership | `ACTIVE` | Update a contact |
| DELETE | `/customers/me/emergency-contacts/:contactId` | Role `CUSTOMER`, ownership | `ACTIVE` | Remove a contact |
| POST | `/customers/me/emergency-contacts/:contactId/primary` | Role `CUSTOMER`, ownership | `ACTIVE` | Make it primary |
| GET | `/customers/me/preferences` | Role `CUSTOMER` | `ACTIVE`, `SUSPENDED` (R), `DEACTIVATED` (R) | Read preferences |
| PATCH | `/customers/me/preferences` | Role `CUSTOMER` | `ACTIVE` | Update preferences |
| GET | `/customers/me/deactivation-check` | Role `CUSTOMER` | `ACTIVE` | Dry run. Returns obligations (7.2) |
| POST | `/customers/me/deactivate` | Role `CUSTOMER`, **step-up** `ACCOUNT_SECURITY_CHANGE` | `ACTIVE` | Deactivate (7.1) |
| POST | `/customers/me/reactivate` | Role `CUSTOMER`, **step-up** `ACCOUNT_SECURITY_CHANGE` | `DEACTIVATED` (source `SELF`) | Reactivate (C11) |

Rules:

- No route in this table takes `customerId`. The path or body never selects another customer.
- Erasure and consent requests are **not** here. The client uses the Part 27 (Security & GDPR) privacy endpoints. This module has no `DELETE /customers/me`.
- Route paths that contain `:addressId` or `:contactId` return `404` when the resource belongs to another Customer.

```ts
interface CustomerProfileDto {
  customerId: string;
  customerReference: string;
  accountStatus: CustomerAccountStatus;
  firstName: string | null;
  lastName: string | null;
  profileComplete: boolean;
  createdAt: string;                       // ISO 8601 UTC
  version: number;
}

interface UpdateCustomerProfileRequest {
  firstName?: string;
  lastName?: string;
  version: number;
}

interface CreateAddressRequest {
  labelType: 'HOME' | 'WORK' | 'FAVORITE';
  label?: string;                          // required for FAVORITE
  formattedAddress: string;
  locality?: string;
  postalCode?: string;
  countryCode?: 'PT';
  latitude: number;
  longitude: number;
  placeReference?: string;
  additionalInfo?: string;
  makeDefault?: boolean;
}

interface CreateEmergencyContactRequest {
  fullName: string;
  phoneNumber: string;                     // any format. Normalized to E.164
  relationship: EmergencyContactRelationship;
  isPrimary?: boolean;
  attestation: true;                       // 4.7 item 5
}

interface UpdatePreferencesRequest {
  language?: 'pt-PT' | 'en';
  accessibilityNeeds?: AccessibilityNeed[];
  preferredVehicleCategory?: string | null;
  receiptDelivery?: 'EMAIL' | 'IN_APP_ONLY';
  defaultRideInstructions?: string | null;
  version?: number;
}

interface DeactivateRequest {
  reasonCode?: 'NO_LONGER_NEEDED' | 'PRIVACY_CONCERN' | 'OTHER';
  deactivateAccount?: boolean;             // 7.1 step 6
  version: number;
}

interface DeactivationCheckResponse {
  canDeactivate: boolean;
  obligations: Obligation[];               // 7.2
}
```

### 9.2 Admin: `/api/v1/admin/customers`

Admin routes use `protect({ roles: ['ADMIN','SUPER_ADMIN'], permission, ownership: 'NONE' })`. Reading personal data of a Customer writes a `DataAccessLog` entry (11.4).

| Method | Path | Access (Perm) | Purpose |
|---|---|---|---|
| GET | `/admin/customers` | `admin:customer:view` | List and filter. Masked data only |
| GET | `/admin/customers/:customerId` | `admin:customer:view` | Detail. Masked data only |
| GET | `/admin/customers/:customerId/pii` | `admin:customer:view-pii` (sensitive, step-up) | Unmasked contact and address. Reason required. Always logged |
| POST | `/admin/customers/:customerId/suspend` | `admin:customer:suspend` | C4 |
| POST | `/admin/customers/:customerId/reactivate` | `admin:customer:reactivate` | C7, C12 |
| POST | `/admin/customers/:customerId/deactivate` | `admin:customer:deactivate` | C10 |
| GET | `/admin/customers/:customerId/deactivation-check` | `admin:customer:view` | Obligation list |

Rules:

- List filters: `status`, `statusSource`, `createdFrom`, `createdTo`, and `q` which matches `customerReference` exactly or a `userId`. Searching by email or phone needs an Authentication lookup and is Q-CU-17.
- No admin route lets an administrator edit a Customer's name, addresses, emergency contacts or preferences. Those are the customer's own data. An administrator may only change status.
- Status-changing bodies carry `reasonCode` (required), an optional `note` (up to 500 characters, stored only in the audit log) and `version`.
- Admin permissions are registered through `PermissionService.registerPermissions` (Part 23 (Authentication) §6.7): `admin:customer:view`, `admin:customer:view-pii` (`isSensitive = true`), `admin:customer:suspend`, `admin:customer:reactivate`, `admin:customer:deactivate`.
- An administrator cannot act on their own Customer (`CUSTOMER_SELF_ACTION_FORBIDDEN`).

```ts
interface AdminCustomerSummary {
  customerId: string;
  customerReference: string;
  userId: string;
  accountStatus: CustomerAccountStatus;
  statusSource: CustomerStatusSource;
  displayName: string | null;                 // first name and last initial
  contact: { emailMasked?: string; phoneMasked?: string };   // Part 27 (Security & GDPR) §10.4 masking
  createdAt: string;
  version: number;
}

interface AdminStatusChangeRequest {
  reasonCode: string;
  note?: string;
  version: number;
}
```

### 9.3 Response Conventions

- `201` on create, `200` on read and update, `204` on delete, `409` on conflict, `422` on validation failure, `429` with `Retry-After` when limited.
- Money amounts and ride data are never returned from these endpoints.
- Responses to the owner may include the full emergency-contact number. Responses to anyone else never do.

### 9.4 Internal Contracts: `CustomerService` and `CustomerValidationService`

Modules communicate through TypeScript contracts, not HTTP (Roadmap §12). Neither contract returns a Prisma entity.

```ts
type CustomerOperation =
  | 'REQUEST_RIDE' | 'GET_FARE_ESTIMATE' | 'CANCEL_OWN_RIDE' | 'SETTLE_EXISTING_PAYMENT'
  | 'ADD_PAYMENT_METHOD' | 'REMOVE_PAYMENT_METHOD' | 'WALLET_TOP_UP' | 'WALLET_SPEND'
  | 'WALLET_VIEW' | 'RECEIVE_REFUND' | 'VIEW_OWN_HISTORY' | 'OPEN_SUPPORT_REQUEST' | 'SUBMIT_RATING';

interface CustomerRef {
  customerId: string;
  userId: string;
  accountStatus: CustomerAccountStatus;
}

// Identity resolution and light reads. Used by every module.
interface CustomerService {
  resolveByUserId(userId: string): Promise<CustomerRef | null>;
  getRef(customerId: string): Promise<CustomerRef | null>;
  getUserId(customerId: string): Promise<string | null>;
  getDisplayName(customerId: string): Promise<string | null>;               // first name only
  getLanguage(customerId: string): Promise<'pt-PT' | 'en'>;                 // for Notification
  getRefs(customerIds: string[]): Promise<Map<string, CustomerRef>>;        // batch, no N+1
}

// Status gate. Used by Parts 13, 16, 17, 18, 21 and by Part 29 (Promo), Part 30 (Rating), Part 31 (Support).
interface CustomerValidationService {
  // Reads authoritative state. Evaluates the User gate and the Customer matrix (3.6).
  validate(input: { customerId: string; operation: CustomerOperation; tx?: Tx }):
    Promise<{ allowed: boolean; reasonCode?: CustomerDenyReason }>;

  // Throws a CUSTOMER_* AppError instead of returning a result.
  assertAllowed(input: { customerId: string; operation: CustomerOperation; tx?: Tx }): Promise<void>;

  // For ride creation. Takes a shared row lock on Customer inside the caller's transaction (12.3).
  validateForBooking(tx: Tx, customerId: string): Promise<BookingReadiness>;

  assertOwnership(input: { customerId: string; resourceCustomerId: string }): void;   // pure compare
}

type CustomerDenyReason =
  | 'CUSTOMER_NOT_FOUND' | 'CUSTOMER_NOT_ACTIVE' | 'CUSTOMER_USER_NOT_ACTIVE'
  | 'CUSTOMER_ANONYMIZED' | 'CUSTOMER_OPERATION_NOT_ALLOWED'
  | 'CUSTOMER_PROFILE_INCOMPLETE' | 'CUSTOMER_PHONE_NOT_VERIFIED';
```

| Consumer | Calls | For |
|---|---|---|
| Part 13 Ride Management | `validateForBooking`, `validate` (`CANCEL_OWN_RIDE`, `VIEW_OWN_HISTORY`), `getDisplayName`, `getRef` | Part 13 §4.3 items 1, 2 and 12. Driver view of the rider. Ownership |
| Part 15 Location Tracking | `resolveByUserId` | Room authorization. Rides own the ride link |
| Part 16 Pricing | `validate` (`GET_FARE_ESTIMATE`), `assertOwnership` | Quote ownership (Part 16 §13) |
| Part 17 Payments | `validate` (`SETTLE_EXISTING_PAYMENT`, `ADD_PAYMENT_METHOD`, `REMOVE_PAYMENT_METHOD`), `getRef` | Payment creation and method storage |
| Part 18 Wallet | `validate` (`WALLET_TOP_UP`, `WALLET_SPEND`, `WALLET_VIEW`), `getRef`, `CustomerLifecycleParticipant` | Wallet operations. Wallet ownership uses `Customer.id` |
| Part 21 Cancellation & Refund | `validate` (`CANCEL_OWN_RIDE`, `RECEIVE_REFUND`), `assertOwnership` | Cancellation and refund access |
| Part 28 (Notification Management) | `getLanguage`, `getDisplayName`, `SafetyContactProvider` | Language and recipient name. Safety messages |
| Part 23 (Authentication) | `RoleProfileProvisioner`, `ErasureBlockerProvider` | Provisioning and erasure blockers (2.3, 7.5) |
| Part 27 (Security & GDPR) | `CustomerLifecycleParticipant.exportCustomerData` | Data portability (§14.5) |
| Part 29 (Promo), Part 30 (Rating), Part 31 (Support), Part 32 (Reporting) | `validate`, `getRefs` | Status gate and ID resolution |

The contracts this module **implements** for Authentication:

```ts
// RoleProfileProvisioner (Part 23 (Authentication) §8.4), role = CUSTOMER
const customerProvisioner: RoleProfileProvisioner = {
  role: 'CUSTOMER',
  provision: (tx, { userId, context }) => /* 2.3 */,
};

// ErasureBlockerProvider (Part 23 (Authentication) §8.4)
const customerErasureBlocker: ErasureBlockerProvider = {
  module: 'customer',
  findBlockers: async (userId) => /* 7.5 step 3: codes of BLOCKING obligations for 'ERASURE' */,
};
```

The contract this module **needs** from Authentication (proposed, not yet in the Part 23 (Authentication) spec):

```ts
interface UserIdentityReader {
  getAccountStatus(userId: string, tx?: Tx): Promise<UserAccountStatus>;
  getContactState(userId: string): Promise<{ hasVerifiedEmail: boolean; hasVerifiedPhone: boolean;
                                             verifiedPhoneHash?: string }>;
  getMaskedContacts(userId: string): Promise<{ emailMasked?: string; phoneMasked?: string }>;
}
```

`verifiedPhoneHash` lets this module compare an emergency-contact number with the User's own number without receiving the number. The hashing key and method must match 4.7 (Q-CU-1 follow-up for the Part 23 (Authentication) spec).

### 9.5 Idempotency

Create endpoints do not use an idempotency-key table. Duplicate protection comes from the natural rules in 4.5, 4.6 and 12.1 (unique constraints and `CUSTOMER_*_DUPLICATE`). Ride creation idempotency (Part 13 §4.5) and payment idempotency stay with their modules.

### 9.6 Redis: `cache:customer:{customerId}`

Part 22 (System Architecture) §8.2 says exact keys and TTLs are defined by the owning module. This module defines one:

| Key | Content | TTL | Invalidation |
|---|---|---|---|
| `cache:customer:{customerId}` | `{ customerId, userId, accountStatus, firstName, language, version }` | `customers.cache.ttl_seconds` (proposed 120 s) | Deleted after commit on any status, profile or preference change, and on erasure |

Rules:

1. The cache is **never authoritative** and is **never used** to allow booking, payment, top-up or any decision in 3.6. Those always read the database (Part 22 (System Architecture) §8.3 and Part 14 §6: do not trust stale data).
2. It serves non-critical reads only: display name for ride cards, language for notification rendering, and `getRef` for read-only lookups.
3. A Redis outage falls back to the database. It never blocks a request.
4. The key holds no email, phone, address or accessibility data.
5. `customer:{customerId}` (no `cache:` prefix) remains the Socket.IO room name from Part 15 §9.3. The two names do not collide (Redis key vs. room).

---

## 10. Domain Events & Background Jobs

Names use `lowercase.dotted`. Events go through the transactional outbox in the same transaction as the state change (Part 22 (System Architecture) §10.3). Payloads carry IDs and enums only. They never contain names, phone numbers, addresses, accessibility data or free text (Part 22 (System Architecture) §10.2). Consumers are idempotent and deduplicate by `eventId`.

### 10.1 Published Events

Every event includes `eventId`, `eventType`, `version`, `occurredAt`, `correlationId`, `aggregateType` (`Customer`), `aggregateId` (`customerId`).

| Event | Trigger | Payload |
|---|---|---|
| `customer.registered` | C1, C2 | `customerId`, `userId`, `accountStatus`, `source` (`SELF_SIGNUP`, `ROLE_ADDED`, `ADMIN_ASSIGNMENT`) |
| `customer.profile.updated` | Profile update | `customerId`, `changedFields` (names only) |
| `customer.status.changed` | Any transition in 3.2 | `customerId`, `userId`, `fromStatus`, `toStatus`, `statusSource`, `reasonCode`, `actorUserId?` |
| `customer.preferences.updated` | Preference update | `customerId`, `changedFields` (names only) |
| `customer.emergency_contact.added` | Contact created | `customerId`, `emergencyContactId` |
| `customer.erasure.completed` | C16 finished | `customerId`, `userId`, `privacyRequestId?` |
| `user.anonymization.acknowledged` | C16 finished (Authentication's event, emitted by this module) | `userId`, `module = 'CUSTOMER'` |

Notes:

- Address and contact changes other than the one above are audited (11.6) but not published. Nobody consumes them.
- Part 13, Part 17 and Part 18 consume `customer.status.changed` to stop or continue their own flows. They must not treat `toStatus` as the only truth. They call `CustomerValidationService`.
- Part 32 (Reporting & Analytics) reads the Customer counts from `customer.registered` and `customer.status.changed`. No raw profile data is exported (Part 32 (Reporting & Analytics) pending decision 20 on anonymization is Q-CU-14).

### 10.2 Consumed Events

Event names from other modules are **proposed** where the owning spec has not defined them.

| Event | Owner | Reaction |
|---|---|---|
| `user.status.changed` | Part 23 (Authentication) §9.1 | Re-read the `User` status and apply the cascade (3.3) |
| `user.role.revoked` (role `CUSTOMER`) | Part 23 (Authentication) §9.1 | C13 |
| `user.anonymization.requested` | Part 23 (Authentication) §9.1 | C15, enqueue `customer.data.anonymize` |
| `user.anonymized` | Part 23 (Authentication) §9.1 | Safety net. Run C16 if not done |
| `user.contact.verified` | Part 23 (Authentication) §9.1 | Delete `cache:customer:{customerId}`. No state change |

`user.role.granted` is **not** consumed. Authentication calls the provisioner directly in the same transaction (2.3). Consuming the event as well would create two provisioning paths.

### 10.3 Background Jobs (BullMQ)

Jobs follow Part 33 (Background Jobs & Scheduler) §7–§8: `BaseJobPayload { jobId; jobType; correlationId?; requestedAt; sourceModule; version }`, IDs in payloads, no personal data, idempotent, authoritative data re-read at run time. These names must be registered in the Part 33 (Background Jobs) specification.

| Job | Trigger and proposed schedule | Payload | Behaviour |
|---|---|---|---|
| `customer.data.anonymize` | Event driven (from `user.anonymization.requested`). Retries with backoff | `AnonymizeCustomerJob { customerId: string; userId: string; privacyRequestId?: string }` | Re-check obligations. If a `BLOCKING` one appeared, defer and report. Otherwise run 7.7. Idempotent on `anonymizedAt` |
| `customer.status.reconcile` | Repeatable, daily | `ReconcileCustomerStatusJob { batchSize: number; cursor?: string }` | Repair drift: (a) active `CUSTOMER` bindings without a `Customer` or `CustomerPreference` are provisioned. (b) A `Customer` that disagrees with the cascade table in 3.3 is corrected. (c) `DELETED_ANONYMIZED` Users whose Customer is not anonymized are queued. Emits a metric, never PII |

```ts
interface AnonymizeCustomerJob extends BaseJobPayload { customerId: string; userId: string; privacyRequestId?: string }
interface ReconcileCustomerStatusJob extends BaseJobPayload { batchSize: number; cursor?: string }
```

Not defined here:

- Session, OTP and token cleanup belong to Authentication and Part 27 (Security & GDPR) §25.
- A job that anonymizes long-deactivated accounts automatically is **not** registered. It would exist only if Q-CU-6 sets `auto_erasure_after_days`, and it would be owned by the retention policy.
- Message delivery. The enrolment notice is scheduled by Part 28 (Notification Management) after `customer.emergency_contact.added`.

---

## 11. Security, Privacy & Resource-Level Authorization

### 11.1 Ownership Enforcement (Part 27 (Security & GDPR) §8)

Part 27 (Security & GDPR) §8 says a Customer may access only their own profile, ride history, payment history, wallet and support tickets.

1. Self-service routes never carry `customerId`. It comes from the verified token through the resolver (6.3).
2. Every `:addressId` and `:contactId` lookup is scoped `WHERE id = $1 AND customerId = $2`. A foreign ID returns `404`, with the same body and timing as a missing ID.
3. Admin routes carry `customerId` and use a permission, never a role alone (Part 23 (Authentication) §6).
4. Request bodies use allow-listed DTOs. Fields such as `accountStatus`, `userId`, `customerReference`, `statusSource`, `version` of another resource, `isDefault` on creation of a second default, and `attestedAt` can never be set by mass assignment.
5. Internal calls through `CustomerValidationService` must pass the `customerId` the module derived from its own authenticated context or its own record, never a client value.

### 11.2 Data Classification (Part 27 (Security & GDPR) §9)

| Data | Class | Notes |
|---|---|---|
| `firstName`, `lastName`, `customerReference` | Confidential | Personal data |
| `CustomerAddress` (home, work, favorite) | Confidential, location-sensitive | Reveals residence and habits |
| `EmergencyContact` | Confidential, **third-party** personal data | Name and phone of a person who is not a user |
| `accessibilityNeeds` | Restricted (possible special category) | 5.3 |
| `accountStatus`, `statusSource` | Internal | |
| `language`, `receiptDelivery`, `defaultRideInstructions` | Confidential | |

### 11.3 PII Masking (Part 27 (Security & GDPR) §10.4)

Masking applies in logs, errors, admin dashboards, exports and support interfaces. Masking does not replace access control.

| Where | Rule |
|---|---|
| Application logs and traces | Log `customerId` and `userId` only. Never log names, addresses, coordinates of saved places, emergency-contact data, preferences or request bodies of these routes |
| Error `details` | Never echo submitted values. Use field names and codes |
| Admin list and detail | `displayName` is first name and last initial. Contact shown as `e***@example.com` and `+351 9******123`. Addresses shown as locality only |
| Admin PII view | Only with `admin:customer:view-pii`, a reason, step-up, and a `DataAccessLog` entry |
| Emergency contacts | Admin sees count and `phoneLast4` only. Full numbers go only to the owner and to `SafetyContactProvider` |
| Driver and Operator views | First name only, from `getDisplayName`, and only for an assigned ride (owned by Part 13) |
| Exports and reports | IDs and aggregates only. No names, addresses or contacts |

### 11.4 Emergency Contact and Accessibility Protection

- Phone numbers are encrypted at application level and hashed (HMAC) for lookup. Keys are tracked in Part 27 (Security & GDPR) §23.10.
- The decrypting code path exists only in the owner-read path and in `SafetyContactProvider`.
- Every `SafetyContactProvider` call and every admin PII view writes a `DataAccessLog` entry with actor, purpose, `customerId` and `rideId` if any.
- Accessibility needs are never returned to Drivers, Operators or Reporting. A future dispatch use needs its own legal review and an explicit contract (Q-CU-10).
- Emergency contacts and accessibility data are included in privacy exports (Part 27 (Security & GDPR) §14.5) and erased in 7.7.

### 11.5 Abuse and Rate Limiting

- Mutation routes use a per-Customer write limit through the `ratelimit:{scope}:{identifier}` namespace (Part 22 (System Architecture) §8.2). Values are defined with the platform limits (Q-CU-3).
- Emergency-contact add has the stricter limits in 4.8.
- Registration and OTP limits belong to Authentication.
- Error responses on admin routes do not reveal whether a Customer exists to a caller lacking `admin:customer:view`.

### 11.6 Audit

Each of these writes a `SecurityAuditLog` entry in the same transaction (`actorUserId`, `actorRole`, `eventType`, `resourceType = Customer`, `resourceId = customerId`, `action`, `result`, `requestId`). Entries hold IDs and codes only:

- Every status transition (3.2), with `statusSource` and `reasonCode`.
- Admin suspend, reactivate, deactivate and PII view.
- Deactivation, reactivation and obligation lists returned.
- Creation and deletion of an emergency contact, and every `SafetyContactProvider` call.
- Accessibility consent check failures.
- Anonymization start and finish.

Admin status changes also write to the admin audit trail (Roadmap §9.2, `AdminAuditLog`, which no document defines).

### 11.7 GDPR Rights Map

| Right (Part 27 (Security & GDPR) §14) | Customer module's part |
|---|---|
| Access | Customer reads own data through `/customers/me/*`. `exportCustomerData` feeds the privacy export |
| Rectification | `PATCH` endpoints for profile, addresses, contacts and preferences |
| Erasure | Handshake in 7.5 and anonymization in 7.7 |
| Restriction | Not defined in any document. Q-CU-14 |
| Portability | `exportCustomerData` |
| Object, automated decisions | No profiling is performed here. Customer-status changes by an administrator are human decisions |

---

## 12. Concurrency, Idempotency & Error Handling

### 12.1 Error Codes

All errors are thrown as `AppError` with these codes. The central error handler formats the response (Part 23 (Authentication) §8).

| Code | HTTP | Meaning |
|---|---|---|
| `CUSTOMER_NOT_FOUND` | 404 | No Customer for the caller or ID |
| `CUSTOMER_NOT_ACTIVE` | 403 | Customer status does not permit the operation (`details.status`) |
| `CUSTOMER_USER_NOT_ACTIVE` | 403 | The `User` is not `ACTIVE` |
| `CUSTOMER_ANONYMIZED` | 410 | The Customer is `DELETED_ANONYMIZED` |
| `CUSTOMER_OPERATION_NOT_ALLOWED` | 403 | The matrix in 3.6 denies the operation |
| `CUSTOMER_PROFILE_INVALID` | 422 | Profile field validation failed |
| `CUSTOMER_PROFILE_INCOMPLETE` | 422 | A required profile field is missing for booking |
| `CUSTOMER_PHONE_NOT_VERIFIED` | 403 | A verified phone is required |
| `CUSTOMER_STATUS_TRANSITION_INVALID` | 409 | Transition not allowed (3.2) |
| `CUSTOMER_VERSION_CONFLICT` | 409 | Stale `version` |
| `CUSTOMER_SELF_ACTION_FORBIDDEN` | 403 | An administrator acting on their own Customer |
| `CUSTOMER_REACTIVATION_NOT_ALLOWED` | 403 | `statusSource` forbids this actor (3.4) |
| `CUSTOMER_DEACTIVATION_UNAVAILABLE` | 403 | Feature flag off |
| `CUSTOMER_DEACTIVATION_BLOCKED` | 409 | `BLOCKING` obligations (`details.obligations`) |
| `CUSTOMER_ACCOUNT_HAS_OTHER_ROLES` | 409 | Account closure requested while other roles are active |
| `CUSTOMER_ADDRESS_NOT_FOUND` | 404 | Unknown or foreign address |
| `CUSTOMER_ADDRESS_LIMIT_REACHED` | 409 | At `customers.address.max_count` |
| `CUSTOMER_ADDRESS_LABEL_CONFLICT` | 409 | `HOME` or `WORK` already exists |
| `CUSTOMER_ADDRESS_DUPLICATE` | 409 | Same favorite place already saved |
| `CUSTOMER_ADDRESS_INVALID_COORDINATES` | 422 | Not finite or out of range |
| `CUSTOMER_ADDRESS_OUTSIDE_SUPPORTED_REGION` | 422 | Outside the Portugal envelope |
| `CUSTOMER_ADDRESS_POSTAL_CODE_INVALID` | 422 | Not `NNNN-NNN` |
| `CUSTOMER_EMERGENCY_CONTACT_NOT_FOUND` | 404 | Unknown or foreign contact |
| `CUSTOMER_EMERGENCY_CONTACT_LIMIT_REACHED` | 409 | At `customers.emergency_contact.max_count` |
| `CUSTOMER_EMERGENCY_CONTACT_DUPLICATE` | 409 | Same number already saved |
| `CUSTOMER_EMERGENCY_CONTACT_INVALID_PHONE` | 422 | Not a valid or allowed number |
| `CUSTOMER_EMERGENCY_CONTACT_SELF_NUMBER` | 422 | The Customer's own number |
| `CUSTOMER_EMERGENCY_CONTACT_ATTESTATION_REQUIRED` | 422 | `attestation` was not `true` |
| `CUSTOMER_PREFERENCE_INVALID` | 422 | Invalid preference value |
| `CUSTOMER_LANGUAGE_UNSUPPORTED` | 422 | Language not in `SupportedLocale` |
| `CUSTOMER_ACCESSIBILITY_CONSENT_REQUIRED` | 403 | No active consent for accessibility data (5.3) |
| `CUSTOMER_CONFIG_NOT_SET` | 503 | A required `UNSET` setting blocks the operation (fail safe) |

Authentication codes are reused for step-up (`AUTH_STEP_UP_REQUIRED`, `AUTH_STEP_UP_INVALID`) and rate limits.

### 12.2 Concurrency and Race Conditions

| # | Race | Defence |
|---|---|---|
| R1 | Registration and `POST /users/me/roles` provision the same Customer at once | `INSERT ... ON CONFLICT ("userId") DO NOTHING`, then `SELECT ... FOR UPDATE`. The loser sees the winner's row. Both end with one Customer |
| R2 | Two address creations push the Customer past the limit | The service runs `SELECT ... FROM "Customer" WHERE id = $1 FOR UPDATE`, counts, then inserts. The lock serializes all count-limited writes (addresses and emergency contacts) |
| R3 | Two requests set a default address at once | One statement unsets the old default and sets the new one. The partial unique index blocks a second default and the loser retries |
| R4 | Two emergency-contact adds with the same number | Unique `(customerId, phoneNumberHash)`. The loser gets `CUSTOMER_EMERGENCY_CONTACT_DUPLICATE` |
| R5 | Two primary-contact changes | Same lock as R2, plus the partial unique index |
| R6 | Admin suspends while the Customer deactivates | Both use compare-and-swap on `version`. One gets `CUSTOMER_VERSION_CONFLICT`. The loser reloads and the matrix decides |
| R7 | `user.status.changed` events arrive late, twice or out of order | The handler re-reads the current `User` status (3.3 rule 4), updates with compare-and-swap, and is idempotent by `eventId`. `customer.status.reconcile` repairs the rest |
| R8 | Anonymization job runs twice, or runs while a payment callback arrives | Guarded by `anonymizedAt`. The job re-checks obligations before it starts and defers on a `BLOCKING` one (7.5) |
| R9 | Concurrent preference updates | Per-field last write wins unless `version` is sent, then compare-and-swap |
| R10 | Deactivation races with ride booking | 12.3 |

### 12.3 Concurrent Deactivation vs. Ride Booking

Part 13 creates a ride in its own transaction. Deactivation and booking must not both succeed with a ride left on a deactivated Customer. Both sides take a lock on the same `Customer` row.

| Side | Sequence |
|---|---|
| Booking (Part 13) | In the ride-creation transaction call `validateForBooking(tx, customerId)`. It runs `SELECT ... FROM "Customer" WHERE id = $1 FOR SHARE`, checks status and readiness, then Part 13 inserts the `Ride` and commits |
| Deactivation | In its transaction run `SELECT ... FOR UPDATE` on the same row, then `assess(customerId, 'DEACTIVATION')`. The Rides participant counts rides that exist **after** the lock is granted (the default `READ COMMITTED` level shows rows committed before each statement) |

Outcomes:

- Booking gets the shared lock first: deactivation waits for the booking commit, then sees the new ride and fails with `CUSTOMER_DEACTIVATION_BLOCKED` (`ACTIVE_RIDE`).
- Deactivation gets the lock first: booking waits, then sees `DEACTIVATED` and fails with `CUSTOMER_NOT_ACTIVE`.
- Many bookings run in parallel (shared locks do not block each other). Deactivation of that Customer waits for them.

The same rule applies to admin suspension. A ride already created before the suspension is not cancelled by this module. Part 13 and Part 21 decide what happens to it (3.6, `CANCEL_OWN_RIDE`).

Locks are held only inside short transactions. Participants called during deactivation are read-only and time-limited (7.2).

### 12.4 Transactions

| Operation | Boundary |
|---|---|
| Provisioning | Authentication's transaction (2.2) |
| Status transition | One transaction: row update, audit entry, outbox event |
| Address and contact writes | One transaction under the Customer row lock |
| Deactivation | One transaction under the row lock (7.1) |
| Anonymization | One transaction per owned table set, idempotent |
| Cache invalidation | After commit. A failure to delete a key is logged and the TTL expires it |

### 12.5 Failure Behaviour

- If `ConfigProvider` cannot supply a required `UNSET` value (for example the address limit), the operation fails safe with `CUSTOMER_CONFIG_NOT_SET`. It does not use a hidden default.
- If a lifecycle participant is not registered yet, its obligations are not assessed. This is why `customers.self_deactivation` is gated by `requiredCapabilities` (1.6).
- If Redis is down, requests fall back to the database (9.6).

---

## 13. Testing Requirements & Acceptance Criteria

Tests must run only against an isolated throwaway database and Redis, never against hosted or production data. Test data contains no real personal data.

### 13.1 Identity and Provisioning

- Registering as `CUSTOMER` creates a `User`, a `UserRoleBinding`, a `Customer` and a `CustomerPreference` in one transaction, and rolls back all of them when any step fails.
- An existing `ACTIVE` Driver who adds `CUSTOMER` gets a Customer in status `ACTIVE` without a second `User`.
- Provisioning twice (including two concurrent calls) leaves one `Customer`.
- A `DELETED_ANONYMIZED` Customer cannot be re-provisioned.
- `customerId` is never equal to `userId` in fixtures, and no module under test accepts a `userId` where a `customerId` is expected.
- A client-supplied `customerId` is ignored or rejected on every self-service route.
- Invariant I1 holds after every flow. `customer.status.reconcile` repairs a missing Customer.

### 13.2 Status and Lifecycle

- Every allowed transition C1–C16 works, and every forbidden transition returns `CUSTOMER_STATUS_TRANSITION_INVALID`.
- The cascade table in 3.3 is exercised for each row, including late and reordered events.
- A customer-scoped suspension does not block the same person's Driver role.
- A `User` suspension followed by reactivation restores a `USER_CASCADE` suspension and leaves an `ADMIN` suspension in place.
- An administrator cannot reactivate a `USER_CASCADE` suspension while the `User` is not `ACTIVE`.
- The matrix in 3.6 is tested cell by cell through `CustomerValidationService`.
- Suspension or deactivation never blocks `RECEIVE_REFUND`, `SETTLE_EXISTING_PAYMENT` or `WALLET_VIEW`.

### 13.3 Addresses and Emergency Contacts

- Limits: the (N+1)th address and contact are rejected. Concurrent adds never exceed the limit.
- `HOME` and `WORK` uniqueness. `FAVORITE` requires `label`. Duplicate favorite is rejected.
- Coordinates: NaN, infinity, out-of-range, and (with the envelope on) outside-Portugal values are rejected. Points inside mainland, Azores and Madeira rectangles are accepted.
- Postal code `1000-001` is accepted. `1000001` and `1000-01` are rejected.
- At most one default address under concurrent requests. Deleting the default leaves none.
- Emergency contacts: invalid, premium-rate and own numbers rejected. Duplicate rejected. Attestation required. Primary uniqueness.
- The stored number is ciphertext. Lists show `phoneLast4`. Admin responses never contain a full number.
- Rate limits for contact adds return `429` with `Retry-After`.
- `SafetyContactProvider` refuses an unregistered module and writes a `DataAccessLog` entry on every call.

### 13.4 Preferences

- `pt-PT` and `en` round-trip. An unsupported language is rejected.
- A non-empty `accessibilityNeeds` without consent is rejected. Clearing it needs no consent. Withdrawing consent clears it.
- Preferences never read or write `UserConsent` or `NotificationPreference`. A missing marketing consent never blocks a customer feature.
- `receiptDelivery = EMAIL` falls back to in-app when the User has no verified email, and no receipt record is ever removed.

### 13.5 Deactivation and Erasure

- Deactivation fails with an active ride, a payment in progress or reserved wallet funds, and returns the obligation list.
- A non-zero wallet balance does not block deactivation (Option A) and does block erasure.
- A participant timeout blocks (fail closed).
- Deactivation concurrent with booking (12.3) never leaves a ride on a deactivated Customer, tested in both lock orders.
- Self-deactivation requires step-up. `deactivateAccount = true` is refused when another role is active.
- Self-deactivated Customers can reactivate. Admin-deactivated ones cannot.
- Erasure: `findBlockers` returns blocker codes. Anonymization nulls every field in 7.7, deletes addresses, contacts and preferences, keeps `id`, `userId` and `customerReference`, emits `customer.erasure.completed` and the acknowledgement, and is idempotent.
- The anonymization job defers when a blocker appears after the lock.
- Audit and financial records survive. Foreign keys to `Customer.id` stay valid.

### 13.6 Security and Authorization

- A Customer cannot read, update or delete another Customer's address, contact or preferences (`404`).
- A Driver, Operator or Fleet Manager token is rejected on `/customers/me/*`.
- An administrator without the permission is rejected. Admin responses are masked. `view-pii` requires step-up and writes a `DataAccessLog` entry.
- An administrator cannot act on their own Customer.
- Mass assignment of `accountStatus`, `userId`, `statusSource` and `customerReference` is ignored or rejected.
- Logs, error bodies and events contain no name, address, phone or accessibility data (scan test).

### 13.7 Integration

- Part 13 booking uses `validateForBooking` and is refused for `SUSPENDED`, `DEACTIVATED` and `PENDING_VERIFICATION` Customers.
- Part 16, 17, 18 and 21 call the validation service for the operations in 3.6.
- Part 28 (Notification Management) resolves language and display name through `CustomerService`.
- Socket.IO rooms use `Customer.id`, and a deactivated Customer loses room access.
- The Redis cache never decides booking, a Redis outage falls back cleanly, and `cache:customer:{customerId}` holds no contact or address data.

### 13.8 Acceptance Criteria

1. Every active `CUSTOMER` binding has exactly one `Customer` and one `CustomerPreference`.
2. `customerId` always means `Customer.id` in every module that uses this contract.
3. No self-service route accepts a `customerId`.
4. A `User` that is not `ACTIVE`, or a `Customer` that is not `ACTIVE`, cannot book, pay for a new ride, top up or spend.
5. Refunds, settlement of existing rides and wallet visibility keep working for suspended and deactivated Customers.
6. Deactivation is blocked by an active ride and fails closed when a participant is unavailable.
7. Erasure anonymizes this module's personal data and keeps financial and audit integrity.
8. Marketing consent and channel switches are neither stored nor required here.
9. Emergency-contact numbers are encrypted, masked in every non-owner view, and read only through the owner path and `SafetyContactProvider`.
10. All limits come from `ConfigProvider` or are marked provisional. None is hardcoded.
11. Every state change writes an audit entry and an outbox event in the same transaction.

---

## 14. Pending Business Decisions

| ID | Decision needed | Proposal in this spec |
|---|---|---|
| Q-CU-1 | Which ID type does the project use? Does any existing or planned code store a User ID in a `customerId` column (Part 13 §10.1, Part 17)? If so, how is it migrated? | `Customer.id` is the meaning everywhere. Backfill with the 1:1 `Customer.userId` mapping before relying on it. This needs a code check that this documentation task did not do |
| Q-CU-2 | Maximum number of saved addresses | 10 (provisional) |
| Q-CU-3 | Maximum number of emergency contacts, and the write rate limits | 3 (provisional). Cooldown 60 s |
| Q-CU-4 | Must saved addresses be inside Portugal? Is another country ever allowed? | Portugal envelope on, `PT` only. Exact rectangles need a geographic review |
| Q-CU-5 | Wallet balance rule on deactivation and on erasure (Part 18 §26.1 question 10) | Option A: frozen on deactivation, must be zero (through Part 18 disposition) before erasure |
| Q-CU-6 | Grace period before permanent anonymization, and automatic erasure of long-deactivated accounts | None. No automatic erasure. `auto_erasure_after_days` stays `UNSET` |
| Q-CU-7 | Is a verified phone required to book? | Yes (provisional) |
| Q-CU-8 | Which profile fields are required to book? | First name only (provisional) |
| Q-CU-9 | Emergency contacts: who owns the SOS workflow? Verify the contact by OTP? Send an enrolment notice to the contact and with what wording and legal basis? Allow non-Portuguese numbers? | Store and expose only. No OTP. One enrolment notice, subject to legal review. Any valid international number |
| Q-CU-10 | Accessibility needs: is this special-category data? Which consent purpose? Does it affect matching or vehicle category? Final list of needs | Consent-gated, restricted, never shared. No effect on matching until another spec defines it |
| Q-CU-11 | Final language list and fallback; who owns the preferred language | `pt-PT` and `en`. Owned here. Part 28 (Notification Management) supplies fallback |
| Q-CU-12 | Confirm each row of the status-to-capability matrix with the owners of Parts 13, 16, 17, 18, 21, Part 29 (Promo), Part 30 (Rating) and Part 31 (Support). How does a `User`-suspended person appeal? | Matrix in 3.6 as proposed. Appeal channel is off-platform |
| Q-CU-13 | Should revoking the `CUSTOMER` role be blocked by open obligations? | Not blocked. The Customer is deactivated (`ROLE_REVOKED`) and participants handle obligations |
| Q-CU-14 | Is `customerReference` acceptable after erasure? What is the restriction right for customer data? Analytics anonymization rules (Part 32 (Reporting) Q20) | Kept as a pseudonymous key. Legal review needed. Restriction not designed |
| Q-CU-15 | Minimum age, minors, guardian accounts | Not collected or enforced. No date of birth is stored |
| Q-CU-16 | Platform event naming (`customer.registered` vs `CustomerRegistered` vs `CUSTOMER_REGISTERED`). When is the welcome message sent? | Dotted names. Welcome on `customer.status.changed` to `ACTIVE` |
| Q-CU-17 | Admin search by email or phone. A backend aggregate for the customer settings screen. Invoice details such as a Portuguese tax number are not in any document | Not provided. Search by reference or `userId` only. Invoice data belongs with Part 17 and finance |
| Q-CU-18 | Step-up scope for self-deactivation, reactivation and profile changes. Should emergency-contact changes need step-up? | `ACCOUNT_SECURITY_CHANGE` for deactivation and reactivation. No step-up for profile or contacts |
| Q-CU-19 | Add a `CustomerStatusHistory` table, like `RideStatusHistory`? | No. Audit log only |
| Q-CU-20 | Should a payment method default be a Customer preference? Should booking for other passengers (Part 13 Q3) add a passenger profile? | No. Part 17 owns the default method. Passengers are out of scope |

---

## 15. Final Architecture Rules

1. `Customer` is a business profile. `User` is identity. They are separate and linked 1:1 by an immutable `Customer.userId`.
2. `customerId` always means `Customer.id`. It never means `User.id`. No client supplies it on a self-service route.
3. Every active `CUSTOMER` role binding has exactly one `Customer` and one `CustomerPreference`. Provisioning is automatic, idempotent and part of the Authentication transaction. Lazy creation is forbidden.
4. A `Customer` is never deleted. Erasure anonymizes it and keeps `id`, `userId` and `customerReference`.
5. `User` must be `ACTIVE` and `Customer` must be `ACTIVE` for any operation the matrix in 3.6 marks as requiring an active customer. A Customer status never lifts a `User` that is not `ACTIVE`.
6. Suspension and deactivation must never strand money. Refunds, settlement of existing rides and wallet visibility continue.
7. Handlers of status events re-read the authoritative `User` status. Events are hints.
8. This module stores no credentials, contact points, consent, marketing flags, channel switches, rides, payments, wallet balances, ratings or tickets.
9. Preferences are not consent. Declining marketing never blocks essential ride services.
10. Accessibility needs and emergency contacts are restricted personal data: encrypted or consent-gated, masked everywhere except the owner, never logged and fully erased.
11. This module does not implement SOS. It stores contacts and exposes them to a registered safety workflow through an audited contract.
12. Deactivation and erasure are separate. Deactivation is reversible and kept, erasure is irreversible and orchestrated by Part 27 (Security & GDPR).
13. Other modules report obligations through read-only participants. They never hand over their data. A participant failure blocks the workflow.
14. Deactivation and ride booking serialize on the `Customer` row lock.
15. Redis is a non-authoritative cache. It never decides eligibility or booking.
16. Every limit and tunable is read through `ConfigProvider`. Nothing undecided is hardcoded.
17. Events and jobs use `lowercase.dotted` names, carry IDs only and are idempotent.
18. Every status change writes an audit entry and an outbox event in the same transaction.

---

## 16. Related Backend Modules

This module integrates with:

- Basic Backend Setup (Part 1).
- Part 23 (Authentication, Users & RBAC Management).
- Driver Registration (Part 4). The same person may be a Customer and a Driver.
- Ride Management (Part 13).
- Ride Matching & Dispatch (Part 14).
- Real-Time Location Tracking (Part 15).
- Fare Calculation & Pricing (Part 16).
- Payment Management (Part 17).
- Wallet & Transaction Management (Part 18).
- Cancellation & Refund Management (Part 21).
- Part 30 (Rating & Review Management).
- Part 28 (Notification Management).
- Part 29 (Promo Code & Discount Management).
- Part 31 (Support & Dispute Management).
- Part 32 (Reporting & Analytics).
- Part 25 (Global Settings & Platform Configuration).
- Part 27 (Security & GDPR Management).
- Part 22 (System Architecture & Infrastructure).
- Part 33 (Background Jobs & Scheduler Management).
- Part 34 (External API Integration Management).
- Part 24 (Admin & Super Admin Management).

**Priority:** P0 – Customer Identity, Profile, and Lifecycle Foundation
