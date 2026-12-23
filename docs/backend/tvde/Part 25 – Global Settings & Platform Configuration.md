# Part 25 – Global Settings & Platform Configuration

## 1. Introduction & Architectural Scope

### 1.1 Purpose

The Global Settings & Platform Configuration module is the single owner of **platform-wide runtime settings** and **feature flags**. It gives every backend module one typed, validated, versioned, audited and cached way to read operational values that the business may need to change without a deployment, and one governed way for authorized administrators to change them.

Parts 13–21 and the standalone specifications repeatedly require values to be "configurable" and "not hardcoded" (Part 14 §17, Part 15 §6.3 and §14.1, Part 11, Part 21 §6, Part 18 §7.4). Parts 15 and 16 also refer to an "existing Global Settings" implementation. No document defines it. This specification defines it.

Core responsibilities:

- Setting definitions, key and namespace conventions, typed value validation.
- Current values with optimistic-lock versions and a full change history.
- Feature flags: boolean, percentage rollout, role and Operator allowlist, and kill switches.
- Safe evaluation rules so flags never corrupt in-flight rides, payments, cancellations or refunds.
- Read scopes (public, authenticated, internal, admin) and governed write access (permission, step-up, maker-checker).
- Redis caching, propagation, reconciliation and startup validation.
- The internal typed `ConfigProvider` contract used by all modules.

### 1.2 Global Settings vs. Domain-Owned Configuration

A value belongs in Global Settings only if it is a **platform-wide scalar or small structured knob** that no domain module already owns as a versioned business record. Anything that is a versioned policy, a business rule set or a record with its own lifecycle stays with its owning module.

| Question | If yes |
|---|---|
| Is it a secret, key, token, password, signing key or provider credential? | **Never** a setting. Environment variables or key management only (Part 22 (System Architecture) §16, §25). See 9.1 |
| Is it a versioned business policy that must be snapshotted onto financial records (pricing, cancellation fees, earning policies, commercial agreements)? | Domain-owned table. Not here |
| Is it a retention period or deletion rule? | Part 27 (Security & GDPR) `DataRetentionPolicy`. Not here |
| Is it a per-provider integration setting (endpoint, timeout, retry, circuit breaker, webhook)? | Part 34 (External API Integration Management). Not here |
| Is it infrastructure tuning (worker concurrency, pool sizes, ports)? | Environment configuration. Not here |
| Is it a platform-wide tunable that several modules read and nobody else owns? | **Here** (a `SystemSetting`) |
| Is it an on/off or gradual-rollout decision for a behaviour? | **Here** (a `FeatureFlag`) |

### 1.3 Ownership Table

| Concern | Owner | Relationship to this module |
|---|---|---|
| `SystemSetting`, `SettingChangeHistory`, `FeatureFlag` | **This module** | Defines and mutates |
| Setting and flag definition registry (code) | **This module** (framework). Each module contributes its own definitions | Registers, validates and seeds |
| Key and namespace conventions, value-type validation | **This module** | Enforces |
| Flag evaluation, kill switches, pinning helper | **This module** | Provides |
| Redis cache, invalidation, reconciliation, public snapshot | **This module** | Provides |
| `ConfigProvider` contract | **This module** | Provides to all modules |
| `PricingConfig` and pricing versions, effective dates, activation | Part 16 | **Not owned.** Part 16 §5.4 and §18 own it |
| Cancellation policies, fees, waiting periods, no-show rules | Part 21 §6 | **Not owned** |
| Driver earning policies, Operator commercial agreements, approval thresholds | Parts 19, 20 | **Not owned** |
| `DataRetentionPolicy`, retention periods | Part 27 (Security & GDPR) §23.6 | **Not owned** (includes location history retention, Part 15) |
| Provider configuration and credentials | Part 34 (External API Integration Management) §4 | **Not owned** |
| Secrets, signing keys, KMS keys | Environment / key management | **Never stored here** |
| Notification templates, categories, preferences | Part 28 (Notification Management) | **Not owned** |
| Rating scale, tags, support categories and SLAs, promo eligibility | Part 30 (Rating), Part 31 (Support), Part 29 (Promo) modules | **Not owned** (see 2.6) |
| Roles, permissions, step-up, `protect()` pipeline | Part 23 (Authentication, Users & RBAC) spec | Consumed. Registers new permission codes there |
| `SecurityAuditLog`, `AdminAuditLog` | Part 27 (Security & GDPR) §21, Part 24 (Admin & Super Admin Management) | Written to on every change |
| Admin UI and dashboards | Part 24 (Admin & Super Admin Management) | Calls this module's endpoints |

### 1.4 Consistency Verification Against Existing Documents

References inspected across `docs/backend/tvde/`: Parts 11, 13, 14, 15, 16, 18, 19, 20, 21, Part 27 (Security & GDPR), Part 22 (System Architecture), Part 34 (External API Integration), Notification, Rating, Support, Roadmap, Checklist and the Part 23 (Authentication, Users & RBAC) specification. No existing file was modified.

| # | Source | What it says | How this spec treats it |
|---|---|---|---|
| 1 | Part 15 §23.1 and §23.3 item 10. Part 16 §20 and §29.1 | Refer to "Global Settings" and an "Existing Global Settings implementation". No document defines it | This spec is the definition. **If an implementation already exists in the codebase, it must be reconciled with this contract and not duplicated.** The implementation audit in Part 15 §23.3 must record that finding. This spec did not inspect source code |
| 2 | Part 16 §20 table | "Global Settings: Approved pricing-related configuration" | Ambiguous next to `PricingConfig` (Part 16 §23.1). Resolved in 1.2: `PricingConfig` stays with Part 16. Settings may hold only pricing-linked scalars that Part 16 explicitly designates (Q-GS-4). Every `pricing.*` key is sensitive (4.4) |
| 3 | Part 16 §23.5 | `PricingHistory` "if not already handled through versioned configuration records and audit logs" | `SettingChangeHistory` covers settings and flags only. It does not replace `PricingConfig` versioning |
| 4 | Part 14 §17 | Radius, offer timeout, dispatch duration, round count, freshness and reservation TTL are undecided. "Do not hardcode unapproved values" | Definitions may be `UNSET` (no value) and consumers must fail safe (2.5) |
| 5 | Part 14 §6 | "Redis outage/restart must fail safely or use an explicitly approved fallback; never assume stale cached data is valid" | Per-definition fallback policy with bounded staleness (5.5) |
| 6 | Part 21 §4.1 (L535) | "A Part 21 feature flag must not enable an in-progress cancellation unless the corresponding Part 13 transition and financial handling are implemented" | Flags declare required capabilities that must be registered by deployed code before the flag can be enabled (3.5) |
| 7 | Part 21 §6, Part 16 §5.4 | Policies are versioned and snapshotted | Settings are **not** snapshot mechanisms for financial records. Consumers that need consistency pin the value and version (7.3) |
| 8 | Part 18 §7.4 | Currency "must follow existing platform settings and business approval" | `platform.default_currency` (2.4). Financial records still store currency explicitly (Part 16, Part 18) |
| 9 | Part 15 §6.3, §14.1 | Update intervals and accuracy thresholds "configurable from backend settings or application configuration" | Keys in 2.4. Geofence records stay with Part 15 |
| 10 | Part 15 §13.5 | Geofence rules are configurable records | Domain-owned geofence records. Only the arrival-distance threshold is a setting |
| 11 | Part 15 L1070, L1468 | "Configurable retention" for location history | Retention belongs to `DataRetentionPolicy` (Part 27 (Security & GDPR) §16, §23.6). Not a setting |
| 12 | Part 27 (Security & GDPR) §5 | Step-up list includes "Changing global pricing configuration" and "Changing account security settings". No generic configuration scope | Reuses `GLOBAL_PRICING_CONFIG_CHANGE` and `ACCOUNT_SECURITY_CHANGE`. **Proposes one additive scope `PLATFORM_CONFIG_CHANGE`** for other sensitive keys. The Part 23 (Authentication) spec §4.8 `StepUpScope` and Part 27 (Security & GDPR) §5 must adopt it |
| 13 | Part 27 (Security & GDPR) §21 | "Security configuration changes" are audited events | `auth.*` changes also write `SecurityAuditLog` (9.3) |
| 14 | Roadmap §9.2 and §10.6 | `AdminAuditLog` is a model, and "Admin configuration changes" are audited | Every change writes `SettingChangeHistory` and an `AdminAuditLog` entry. `AdminAuditLog` has no definition in the docs. Its shape belongs to Part 24 (Admin & Super Admin Management) |
| 15 | Part 22 (System Architecture) §6.1, §16 | Configuration records are stored in PostgreSQL. "Configuration must be validated at application startup" | Section 5.6 |
| 16 | Part 22 (System Architecture) §8 | Redis namespaces, "exact key formats and TTLs should be defined by the owning modules" | `config:*` keys in 5.2 |
| 17 | Part 22 (System Architecture) §16, §25 | Separate environments, separate secrets, secrets never in images | Settings are per environment. No cross-environment sync of values. Secrets never here |
| 18 | Part 34 (External API Integration) §4 | "Sensitive credentials must not be stored directly in ordinary configuration records" | Hard prohibition in 9.1 |
| 19 | Part 23 (Authentication) spec Q-AU-8, §10.1, §4.8 | OTP, invitation and rate-limit values are proposals. `admin:pricing-config:manage` exists | `auth.*` keys in 2.4 host those values. The Part 23 (Authentication) spec reads them through `ConfigProvider`. Its defaults become the seed defaults only after approval |
| 20 | Part 23 (Authentication) spec §6.1, Q-AU-14 | No authorization cache in the baseline | **No authorization data (status, roles, permissions, membership) is ever stored as a setting or served from the config cache** |
| 21 | Roadmap §8, Checklist Phase 19 | Part 24 (Admin & Super Admin Management) is item 31, P1. "Implement platform configuration" sits in that phase | This module is P1. But Parts 14, 15 and 18 depend on configurable values earlier. Sequencing: the read-side `ConfigProvider` with seeded values must exist before Part 14 implementation. The admin write endpoints can follow (Q-GS-12). **Accepted (ADR-012):** the read-only `ConfigProvider` with seeded values ships first in P0, before Part 14 and before the approval engine. Until then, governed keys keep their seeded values and a change needs a controlled seed or migration |
| 22 | Part 13 §3.6, Part 14 §4 | SUPER_ADMIN manages "authorized global ride configurations" and "global dispatch settings" | `rides.*` and `dispatch.*` writes: `SUPER_ADMIN`, or `ADMIN` with an explicitly granted permission (4.3) |

---

## 2. Configuration Taxonomy & Key/Namespace Conventions

### 2.1 Key Format

Keys are lowercase, dotted, namespaced:

```
<namespace>.<group>[.<subgroup>].<name>
```

- Regex: `^[a-z][a-z0-9]*(_[a-z0-9]+)*(\.[a-z][a-z0-9]*(_[a-z0-9]+)*){1,4}$`. That is 2 to 5 segments. Words inside a segment use `snake_case`, segments are separated by dots.
- The first segment is the **namespace**. Namespaces are reserved and registered (2.3).
- Names carry the unit as a suffix: `_seconds`, `_millis`, `_meters`, `_days`, `_hours`, `_bytes`, `_count`, `_percent`, `_basis_points`. A value without a unit suffix must be unitless (boolean, enum, text).
- Boolean settings read as predicates: `...enabled`, `...required`.
- Examples: `dispatch.search.radius_meters`, `documents.expiry.warning_days`, `platform.default_currency`, `auth.otp.ttl_seconds`.
- Keys are never renamed. A renamed concept gets a new key and the old one is deactivated (`isActive = false`) so history stays valid.
- A key cannot exist in both `SystemSetting` and `FeatureFlag`.

### 2.2 Value Types

```ts
enum SettingValueType {
  STRING, INTEGER, DECIMAL, BOOLEAN, ENUM, STRING_LIST, INTEGER_LIST, JSON
}
```

| Type | Storage in `value` (JSON) | Rules |
|---|---|---|
| `STRING` | JSON string | `maxLength` mandatory |
| `INTEGER` | JSON number, integer | `min` and `max` mandatory |
| `DECIMAL` | JSON **string** (for example `"0.15"`) | Never a floating-point number (Part 22 (System Architecture) §6.3). Precision and scale in the definition |
| `BOOLEAN` | JSON boolean | |
| `ENUM` | JSON string from `allowedValues` | |
| `STRING_LIST`, `INTEGER_LIST` | JSON array | `maxItems`, element bounds, uniqueness and ordering rules in the definition |
| `JSON` | Object validated by a strict schema | Allowed only when a structure is unavoidable. `additionalProperties` is rejected. Not allowed for `CONFIDENTIAL` keys |

Money: a setting that carries an amount must declare how it is stored (decimal string or integer minor units, which is still undecided in Part 22 (System Architecture) §6.3) and which currency it is in. Money-valued settings need explicit owner approval (Q-GS-4).

### 2.3 Namespaces

| Namespace | Scope | Typical writer | Sensitivity floor |
|---|---|---|---|
| `platform` | Platform-wide basics (currency) | `SUPER_ADMIN` | `INTERNAL` |
| `auth` | Authentication tunables (OTP, invitation, token lifetimes, rate limits) | `SUPER_ADMIN` | `CONFIDENTIAL` |
| `dispatch` | Matching and offers (Part 14) | `SUPER_ADMIN` | `INTERNAL` |
| `location` | Tracking intervals and thresholds (Part 15) | `SUPER_ADMIN` | `INTERNAL` |
| `rides` | Ride lifecycle tunables (Part 13) | `SUPER_ADMIN` | `INTERNAL` |
| `documents` | Expiry monitoring (Parts 5, 11) | `ADMIN` with permission | `INTERNAL` |
| `financial` | Cross-cutting financial conventions (Part 18) | `SUPER_ADMIN`, maker-checker | `CONFIDENTIAL` |
| `pricing` | Pricing-linked scalars designated by Part 16 | `SUPER_ADMIN`, step-up | `CONFIDENTIAL` |
| `notifications` | Platform notification switches | `ADMIN` with permission | `INTERNAL` |
| `support` | Reserved. Support configuration is domain-owned (2.6) | n/a | n/a |
| `ratings` | Reserved. Open (2.6) | n/a | n/a |
| `associations` | Driver-Operator association rules (Part 6). Added in M3 | `SUPER_ADMIN` | `INTERNAL`, or `PUBLIC` where clients need it |
| `eligibility` | Dispatch eligibility switches (Part 9). Added in M3 | `SUPER_ADMIN`, maker-checker | `INTERNAL` |
| `customers` | Customer limits and booking readiness (Part 26 (Customer Management) 1.6). Added in M5 | `SUPER_ADMIN` | `INTERNAL` |

New namespaces require a change to this specification.

### 2.4 Documented Candidate Keys

Every key below has a basis in an existing document. Values, bounds and defaults are **not decided in the docs**. Where a document says the value is undecided or unapproved, the definition is `UNSET` and the dependent feature must fail safe (2.5). Bounds shown are structural guards proposed here, not business values.

| Key | Type | Basis | Notes |
|---|---|---|---|
| `platform.default_currency` | ENUM | Part 18 §7.4, Part 16 | EUR is "expected" but needs business approval. Applies to new records only. Maker-checker (Q-GS-5) |
| `financial.money.rounding_mode` | ENUM | Part 18 §7 ("Define rounding rules centrally") | Open whether rounding lives here or in the financial core (Q-GS-9). `NEW_ENTITIES_ONLY` |
| `dispatch.search.initial_radius_meters` | INTEGER | Part 14 §7, §17.1 | `UNSET` until approved |
| `dispatch.search.max_radius_meters` | INTEGER | Part 14 §7, §17.1 | `UNSET` |
| `dispatch.search.expansion_step_meters` | INTEGER | Part 14 §7, §17.1 | `UNSET` |
| `dispatch.search.max_rounds` | INTEGER | Part 14 §7, §17.2 | `UNSET` |
| `dispatch.offer.timeout_seconds` | INTEGER | Part 14 §17.2, Part 13 §16 and Q24 ("What is the Dispatch timeout?") | `UNSET`. `NEW_ENTITIES_ONLY` (pin on the dispatch session) |
| `dispatch.session.max_duration_seconds` | INTEGER | Part 14 §17.2, Part 13 (`SEARCHING` → `EXPIRED`) | `UNSET`. Whether this is also the Ride request expiry is Q-GS-8 |
| `dispatch.offer.max_simultaneous_per_driver_count` | INTEGER | Part 14 §17.4 | `UNSET` |
| `dispatch.driver.location_freshness_seconds` | INTEGER | Part 14 §6, §17.5 | `UNSET` |
| `dispatch.reservation.ttl_seconds` | INTEGER | Part 14 §6, §17.5 | `UNSET` |
| `location.update.intervals_seconds` | JSON (map of Driver state → seconds) | Part 15 §6.1, §6.3 | Part 15 gives only "suggested" ranges, "not confirmed business requirements" |
| `location.cache.ttl_seconds` | INTEGER | Part 15 §8.4 | |
| `location.accuracy.max_meters` | INTEGER | Part 15 §14.1 | |
| `location.update.max_age_seconds` | INTEGER | Part 15 §14.1 ("Timestamp is too old") | |
| `location.arrival.distance_meters` | INTEGER | Part 15 §13, Part 13 L509 ("configurable distance threshold through Part 15") | Never the only arrival signal (Part 15 §13.4) |
| `documents.expiry.warning_days` | INTEGER_LIST | Part 11 "Notification Schedule" (example 30, 15, 7, 3, 0) | Example schedule only, not approved |
| `auth.otp.ttl_seconds` | INTEGER | Part 23 (Authentication) spec §5.1, Q-AU-8 | Hard bounds enforced even for `SUPER_ADMIN` |
| `auth.otp.max_attempts_count` | INTEGER | Part 23 (Authentication) spec §5.1 | |
| `auth.otp.resend_cooldown_seconds` | INTEGER | Part 23 (Authentication) spec §5.1 | |
| `auth.invitation.ttl_seconds` | INTEGER | Part 23 (Authentication) spec §5.2, Q-AU-8 | Applies to new invitations only |
| `auth.invitation.max_resends_count` | INTEGER | Part 23 (Authentication) spec §5.2 | |
| `auth.invitation.max_lifetime_seconds` | INTEGER | Part 23 (Authentication) spec §5.2 | |
| `auth.access_token.ttl_seconds` | INTEGER | Part 23 (Authentication) spec §4.6, Q-AU-1 | Applies to newly issued tokens |
| `auth.refresh_token.ttl_seconds` | INTEGER | Part 23 (Authentication) spec §4.6, Q-AU-2 | |
| `auth.refresh.grace_seconds` | INTEGER | Part 23 (Authentication) spec §11.2, Q-AU-2 | |
| `auth.password.min_length_count` | INTEGER | Part 23 (Authentication) spec §4.3, Q-AU-5 | |
| `auth.ratelimit.*` | INTEGER | Part 23 (Authentication) spec §10.1 | Limits per scope, each its own key |

Signing algorithms, key identifiers, peppers and any key material are **not settings** (9.1).

### 2.5 Unset, Provisional and Approved Values

The docs say repeatedly that unapproved values must not be hardcoded (Part 14 §17, Part 21 §6). Each definition declares an approval state:

```ts
enum SettingApprovalState {
  APPROVED     // a code default is approved and may be seeded
  PROVISIONAL  // a development default exists, flagged in admin UI and in startup logs
  UNSET        // no value until an authorized actor sets one
}
```

- `UNSET` definitions are stored with `value = null` and `isConfigured = false`.
- `ConfigProvider.get` on an unset setting throws `CONFIG_VALUE_NOT_SET`. The consuming module must **fail safe**: the dependent capability stays disabled or refuses the operation. It must not invent its own default.
- `PROVISIONAL` values are allowed only in `LOCAL`, `DEVELOPMENT` and `TEST`. Starting `PRODUCTION` or `STAGING` with a `PROVISIONAL`-only value fails startup validation for keys marked `critical` (5.6).
- Moving a value from unset to set is itself a governed change (4.4), recorded in `SettingChangeHistory`.

### 2.6 Documented "Configurable" Items and Where They Live

| Item | Source | Home |
|---|---|---|
| Pricing rules, base fare, minimum fare, surge, fare-quote expiry, effective dates | Part 16 §5, §6, L887 | `PricingConfig` (Part 16). Only designated scalars may be `pricing.*` settings (Q-GS-4) |
| Cancellation policies, fees, waiting period, no-show windows | Part 21 §6, §8.1 ("The waiting period must be configurable") | Part 21 versioned policy |
| Earning policies, approval permissions | Part 19 L514, L925 | Part 19 |
| Commercial agreements, approval rules | Part 20 L463, L1049 | Part 20 |
| Retention periods incl. location history | Part 15 L1070, Part 27 (Security & GDPR) §16 | `DataRetentionPolicy` |
| Geofence definitions and service areas | Part 15 §13.5 | Part 15 records |
| Notification intervals for documents | Part 11 | `documents.expiry.warning_days` (here) |
| Notification channels, templates, categories, retry policy | Part 28 (Notification) L141, L194, L558 | Part 28 (Notification Management). A platform-wide SMS switch is a flag (3.7) |
| Provider timeout, retry, circuit breaker, rate limits | Part 34 (External API) L632, L666 | Part 34 (External API Integration) |
| Worker concurrency, backoff defaults | Part 33 (Background Jobs) §23, L499 | Environment / job definitions |
| Rating scale, tags, submission window | Part 30 (Rating) L87, L151, L171 | **Open.** Part 30 (Rating) spec says "configurable" without naming a store (Q-GS-10) |
| Support categories, priority rules, SLAs | Part 31 (Support) L110, L291, L527 | Support module. Categories "configurable through Part 24 (Admin Management)" |
| Promo eligibility | Part 29 (Promo) L227 | Part 29 (Promo) module |

### 2.7 Sensitivity and Exposure

Sensitivity reuses the Part 27 (Security & GDPR) §9 classes. Settings must never hold Highly Sensitive data.

```ts
enum SettingSensitivity { PUBLIC, INTERNAL, CONFIDENTIAL }
enum SettingExposure    { PUBLIC, AUTHENTICATED, INTERNAL, ADMIN }
```

| Sensitivity | Meaning | Handling |
|---|---|---|
| `PUBLIC` | Safe for anyone | Can be exposed |
| `INTERNAL` | Operational. Not secret but not for clients | Admin and server reads only |
| `CONFIDENTIAL` | Weakening it would help an attacker, or it has financial impact (rate limits, OTP bounds, financial and pricing knobs) | Masked in admin lists without permission. Never in events, logs or client payloads |

| Exposure | Who can read through HTTP |
|---|---|
| `PUBLIC` | Anyone, through `GET /config/public` |
| `AUTHENTICATED` | Any authenticated User, through `GET /config/public` |
| `INTERNAL` | No HTTP. Server modules through `ConfigProvider` only |
| `ADMIN` | Admin endpoints only, with `admin:setting:view` |

Rules:

1. Exposure and sensitivity are fixed **in the code definition** and mirrored to the database at startup. No API can change them (`CONFIG_DEFINITION_IMMUTABLE`).
2. `PUBLIC` and `AUTHENTICATED` exposure requires `PUBLIC` sensitivity.
3. A key whose name or value could weaken security (anything in `auth.*`, `*.ratelimit.*`) can never be `PUBLIC` or `AUTHENTICATED`.
4. Changing a definition's exposure is a code change that needs review. It is not an operational action.

### 2.8 Definition Contract

Definitions live in code, beside the owning module, and are registered at startup. The code definition is the authority for the existence, type, bounds, sensitivity and governance of a key. The database holds the current value and history.

```ts
interface SettingDefinition<T> {
  key: string;                                   // matches 2.1
  ownerModule: string;
  description: string;
  valueType: SettingValueType;
  validator: SettingValidator<T>;                // framework-neutral (Zod or class-validator, Q-GS-11)
  constraints: { min?: number; max?: number; maxLength?: number; allowedValues?: string[];
                 maxItems?: number; unit?: string };       // mirrored for admin forms
  approvalState: SettingApprovalState;
  defaultValue?: T;                              // present only when APPROVED or PROVISIONAL
  sensitivity: SettingSensitivity;
  exposure: SettingExposure;
  effectTiming: 'IMMEDIATE' | 'NEW_ENTITIES_ONLY' | 'RESTART_REQUIRED';
  critical: boolean;                             // must be set for startup in STAGING and PRODUCTION
  fallbackPolicy: 'FAIL_CLOSED' | 'USE_DEFAULT' | 'USE_LAST_KNOWN_GOOD';
  maxStaleSeconds?: number;                      // bound for USE_LAST_KNOWN_GOOD
  governance: {
    requiredPermission?: string;                 // overrides the default permission
    stepUpScope?: StepUpScope | 'PLATFORM_CONFIG_CHANGE';
    makerChecker: boolean;
  };
}
```

`effectTiming`:

| Value | Meaning | Consumer duty |
|---|---|---|
| `IMMEDIATE` | The new value applies to the next read | None |
| `NEW_ENTITIES_ONLY` | Applies only to entities created after the change. In-flight entities keep the value they started with | Pin value and version on the entity (7.3) |
| `RESTART_REQUIRED` | Read once at process start | Admin UI warns. Change history shows "applied on next deploy or restart" |

---

## 3. Feature Flags & Kill-Switch Governance

### 3.1 What a Flag Is

A feature flag selects between **already implemented, already approved code paths**. It is never a way to bypass an invariant. Flags are defined in code, seeded into `FeatureFlag`, and changed by authorized administrators.

```ts
enum FeatureFlagType     { BOOLEAN, PERCENTAGE, ALLOWLIST }
enum FeatureFlagCategory { RELEASE, OPERATIONAL, KILL_SWITCH }
enum FlagLifecycleImpact { STATELESS, NEW_ENTITIES_ONLY }
enum FlagSubjectKind     { USER, OPERATOR, ENTITY }
```

| Category | Purpose | Lifetime |
|---|---|---|
| `RELEASE` | Gradual or gated release of a new capability | Temporary. A review date is mandatory |
| `OPERATIONAL` | Long-lived operating switch (for example a channel that can be disabled for cost) | Long-lived |
| `KILL_SWITCH` | Emergency stop of **new** initiations of a behaviour | Long-lived. Always present |

### 3.2 Flag Types and Evaluation

| Type | Rule |
|---|---|
| `BOOLEAN` | `enabled` is the answer |
| `PERCENTAGE` | Enabled for a deterministic share of subjects. `rolloutBasisPoints` 0–10000 |
| `ALLOWLIST` | Enabled only for listed roles and/or listed Operator IDs |

Evaluation order (first match wins):

```
1. flag definition unknown or row missing           → safeValue            (reason: NOT_FOUND)
2. killSwitchActive                                  → safeValue            (reason: KILL_SWITCH)
3. master `enabled` = false                          → false                (reason: DISABLED)
4. type = BOOLEAN                                    → true                 (reason: ENABLED)
5. type = ALLOWLIST: ctx.role ∈ allowedRoles OR ctx.operatorId ∈ allowedOperatorIds
                                                      → true / false        (reason: ALLOWLIST_MATCH / NO_MATCH)
6. type = PERCENTAGE: bucket(subjectId) < rolloutBasisPoints
                                                      → true / false        (reason: ROLLOUT_IN / ROLLOUT_OUT)
7. evaluation error or provider unavailable          → safeValue            (reason: ERROR)
```

- `safeValue` is the value returned when a flag is killed, missing or unevaluable. It is declared in the definition. For a new capability it is `false`.
- Percentage bucketing is deterministic and sticky: `bucket = uint32(first 4 bytes of SHA-256(rolloutSalt ‖ ":" ‖ flagKey ‖ ":" ‖ subjectId)) mod 10000`. Raising the percentage only adds subjects. Lowering it only removes subjects. The salt is fixed for the life of the flag.
- A `PERCENTAGE` flag requires a subject (`FlagSubjectKind`). If the context has no subject for that kind, the result is `false` with reason `NO_SUBJECT`.
- `ALLOWLIST` by role uses the **acting role** resolved by the authorization pipeline (Part 23 (Authentication) spec §2.3), not a client-supplied role. An allowlist never grants authorization. It only gates a behaviour for callers who already passed the authorization pipeline.
- Allowlisting individual User IDs is not supported by default (Q-GS-7).
- Evaluation is pure and side-effect free. Reasons are returned for diagnostics and are never shown to end users.

### 3.3 Kill Switches

- A kill switch is a flag with `category = KILL_SWITCH` and an independent `killSwitchActive` boolean. Activating it overrides every other rule (evaluation step 2).
- Activation is **immediate**. It requires `admin:feature-flag:kill-switch`, a step-up, and a reason. It is not subject to maker-checker, because speed matters in an incident. Every activation is audited and notifies Security administrators.
- Release (turning the kill switch off) is a normal governed change. For flags marked `financial` in the definition it requires maker-checker (Q-GS-1).
- A kill switch **stops new initiations only**. See 3.4.
- Kill-switch reads use the shortest cache bound (5.3) and publish an invalidation immediately.
- A kill switch can be activated while the flag is `enabled = true`, and enabling a killed flag is rejected (`CONFIG_FLAG_KILL_SWITCH_ACTIVE`). The kill switch must be released first.

### 3.4 Safe Evaluation: Protecting In-Flight Lifecycles

Rides, payments, refunds, cancellations, payouts and settlements are multi-step lifecycles with financial consequences. Flags must never change the rules of a lifecycle that has already started.

1. **Decide once, at the start.** A flag that changes behaviour inside a multi-step lifecycle must have `lifecycleImpact = NEW_ENTITIES_ONLY`. The consumer evaluates it **once**, when the aggregate is created (or when it first commits to the flagged path), and **persists the decision** on the aggregate through `evaluateAndPin` (7.3). Later steps read the pinned decision and never re-evaluate.
2. **Turning a flag off does not abort anything.** Disabling a flag or activating its kill switch stops *new* entities from taking the flagged path. In-flight entities complete under their pinned decision, or through the owning module's own failure and reconciliation flows (Parts 17, 19, 20, 21 forbid treating timeouts as automatic failures).
3. **Flags never skip invariants.** A flag may select among implemented paths. It must not skip idempotency, ledger entries, outbox events, audit logging, eligibility checks, authorization or refund-cap checks (Part 21: cumulative refunds never exceed the refundable amount).
4. **Flags never decide eligibility or authorization.** Driver eligibility is fail-closed and central (Part 9). RBAC, ownership and step-up are not flaggable. A flag must not be used to weaken a security control.
5. **No mixed states.** If a flagged feature spans several modules (for example a cancellation path that needs the Ride state machine and the refund engine), the flag is evaluated once and the same pinned decision is passed along. Modules must not each evaluate it independently.
6. **Flag-dependent schema is additive.** A flag may enable a path that writes new data only if the schema and consumers for that data already exist in the deployed version (3.5).
7. **Stateless flags** (`STATELESS`) are limited to behaviour with no persisted lifecycle, such as client display options or a notification channel switch. They may be re-evaluated on every call.
8. A flag that governs financial movement is **never** a percentage flag by `rideId` or `paymentId` unless the owning specification approves it. Percentage rollouts of money-moving paths are by Operator or by cohort chosen at start (Q-GS-7).

### 3.5 Required Capabilities and Prerequisites

Part 21 (L535) forbids enabling an in-progress cancellation flag before the Part 13 transition and financial handling exist. This is generalized:

- Each code deployment registers the **capabilities** it provides (for example `rides.transition.in_progress_cancellation`, `cancellation.financial_handling`) in a `CapabilityRegistry`.
- A flag definition lists `requiredCapabilities` (strings) and optionally `prerequisiteFlagKeys`.
- Enabling a flag (`enabled = true`, or raising a rollout above 0) is rejected with `CONFIG_FLAG_PREREQUISITE_UNMET` unless **every** required capability is registered by **every running application version** (the registry is read from a deployment-time table or Redis set that each instance contributes to) and every prerequisite flag is already enabled.
- Capability names are owned by the module that provides them. This module only stores and compares them.
- During a rolling deployment, evaluation by an instance that lacks the capability returns `safeValue`, and the flag is reported as `CAPABILITY_MISSING` in diagnostics.

### 3.6 Flag Lifecycle Governance

- Every `RELEASE` flag has an owner module, a description, and a `reviewByDate`. A flag that is fully rolled out is removed from code and deactivated (`isActive = false`) once its review date passes. A report of overdue flags is available through `GET /admin/feature-flags?overdue=true`.
- Flags are never deleted. History remains.
- Toggle, rollout change and allowlist change are all changes in `SettingChangeHistory` (6.2).
- Flags whose definition says `requiresMakerChecker` (every flag on a money-moving or ride-state path, as the definition declares) go through the approval flow in 4.5.

### 3.7 Documented and Illustrative Flags

| Flag key | Type | Category | Basis |
|---|---|---|---|
| `rides.in_progress_cancellation.enabled` | BOOLEAN | RELEASE | Part 21 §4.1. Name is illustrative. `NEW_ENTITIES_ONLY`. Required capabilities: Part 13 transition and financial handling. **ADR-015:** the flag governs only the exceptional Admin force-cancel or force-complete path. It never enables Customer or Driver self-cancellation in `IN_PROGRESS` |
| `notifications.sms.enabled` | BOOLEAN | OPERATIONAL | Part 28 (Notification Management) ("SMS delivery should be configurable because of provider cost and regional availability"). `STATELESS` |

Other flags and kill switches are registered by the owning modules as they are specified. Names above are proposals until those specifications adopt them.

---

## 4. Access Control, Step-Up Auth & Approval Governance

### 4.1 Read Scopes

| Scope | Channel | What can be read |
|---|---|---|
| **Public** | `GET /api/v1/config/public`, no authentication | Settings with `exposure = PUBLIC`. Client-visible flags evaluated as unauthenticated |
| **Authenticated** | Same endpoint with a valid access token | Public settings plus `exposure = AUTHENTICATED`. Client-visible flags evaluated for the caller's roles and Operator context |
| **Internal** | `ConfigProvider` in-process | Any setting and flag, for server modules only. No HTTP |
| **Admin** | `/api/v1/admin/settings`, `/api/v1/admin/feature-flags` | All keys. `CONFIDENTIAL` values masked unless `admin:setting:view-confidential` |

The public endpoint never returns `INTERNAL`, `ADMIN` or `CONFIDENTIAL` values, internal flags, flag reasons, rollout percentages, allowlists, or kill-switch state of non-client flags.

### 4.2 Authorization Pipeline

All admin routes use `protect()` from the Part 23 (Authentication, Users & RBAC) specification (§6.8):

```ts
protect({ roles: ['ADMIN', 'SUPER_ADMIN'], permission: '<code>', ownership: 'NONE', stepUp: '<scope>' })
```

- `ownership: 'NONE'` is declared explicitly because these are platform-level resources.
- Layer 1 requires an `ACTIVE` account, layer 2 requires role plus permission code, and `ADMIN` accounts need an explicit `UserPermission` grant. `SUPER_ADMIN` passes layer 2 for any code but remains subject to step-up on sensitive codes (Part 23 (Authentication) spec §6.3).
- Authorization is never read from the config cache.

### 4.3 Permission Codes

New codes registered through `PermissionService.registerPermissions` (Part 23 (Authentication) spec §6.6). All have `scopeType = PLATFORM`.

| Code | Purpose | Sensitive |
|---|---|---|
| `admin:setting:view` | List and read settings and history (confidential values masked) | No |
| `admin:setting:view-confidential` | Unmask `CONFIDENTIAL` values and history | Yes |
| `admin:setting:update` | Change non-sensitive settings | No |
| `admin:setting:update-sensitive` | Change settings with `CONFIDENTIAL` sensitivity or `makerChecker = true` | Yes |
| `admin:setting:approve` | Approve or reject pending changes (the checker role) | Yes |
| `admin:feature-flag:view` | List and read flags and history | No |
| `admin:feature-flag:toggle` | Enable, disable, change rollout and allowlist (non-money flags) | Yes |
| `admin:feature-flag:kill-switch` | Activate and release kill switches | Yes |
| `admin:pricing-config:manage` | Already defined. Required for every `pricing.*` setting | Yes |

Default grant: `SUPER_ADMIN` implicitly. `ADMIN` accounts only through explicit grants (Part 23 (Authentication) spec §6.7). A definition's `governance.requiredPermission` overrides the default for its key (for example `pricing.*` uses `admin:pricing-config:manage`).

### 4.4 Step-Up Authentication

| Change | Step-up scope |
|---|---|
| `pricing.*` setting | `GLOBAL_PRICING_CONFIG_CHANGE` (Part 27 (Security & GDPR) §5) |
| `auth.*` setting | `ACCOUNT_SECURITY_CHANGE` (Part 27 (Security & GDPR) §5, "changing account security settings") |
| `financial.*`, `platform.*`, any `CONFIDENTIAL` key | `PLATFORM_CONFIG_CHANGE` (**proposed new scope**, 1.4 item 12) |
| Any flag toggle, rollout or allowlist change | `PLATFORM_CONFIG_CHANGE` |
| Kill switch activate or release | `PLATFORM_CONFIG_CHANGE` |
| Approving or rejecting a pending change | The same scope as the underlying change |
| Non-sensitive `INTERNAL` settings (for example `documents.expiry.warning_days`) | None required. MFA is already mandatory for admin accounts (Part 23 (Authentication) spec Q-AU-3) |

Step-up is verified through `requireStepUp(scope)` and `X-Step-Up-Token`. Step-up fails closed if Redis is unavailable (Part 23 (Authentication) spec §4.8).

### 4.5 Maker-Checker Approval

When a change targets a key whose governance has `makerChecker = true`:

1. The maker submits `PUT /admin/settings/:key`. The server validates it fully (type, bounds, secret scan, expected version) but **does not apply it**.
2. A `SettingChangeHistory` row is created with `status = PENDING_APPROVAL` and returned as `202`.
3. A checker with `admin:setting:approve` and a step-up approves or rejects it. **The checker must not be the maker** (`CONFIG_SELF_APPROVAL_FORBIDDEN`), following Part 18 §16.3 ("A user must not approve their own adjustment where separation of duties is required").
4. On approval, the change is applied in one transaction (10.3). If the setting's version moved since submission, the approval fails with `CONFIG_CHANGE_STALE` and the maker must resubmit.
5. A key can have only one pending change at a time (`CONFIG_CHANGE_ALREADY_PENDING`).
6. A pending change expires after a configurable period (Q-GS-1) and moves to `EXPIRED`.
7. If fewer than two eligible, active, MFA-enrolled administrators exist, a maker-checker change cannot be submitted (`CONFIG_APPROVER_UNAVAILABLE`). There is no "approve your own change" fallback.
8. Which keys are maker-checker is a **business decision** (Q-GS-1). Proposed initial set: `platform.default_currency`, `financial.*`, `pricing.*`, and release of money-moving kill switches.

**Accepted (ADR-006).** Admin `MakerCheckerRequest` (Part 24 (Admin) §5.5, §5.9) is the only approval record and state machine. Steps 2 to 6 above are performed by that engine:

- Submitting a governed change creates a `MakerCheckerRequest` with action type `SETTING_CHANGE` (or `FEATURE_FLAG_RELEASE` for a flag) and a linked `SettingChangeHistory` row.
- The endpoints `/admin/settings/changes/:changeId/approve|reject|cancel` are facades that call `MakerCheckerService`.
- The checker, self-approval, stale-snapshot and expiry rules are those of Part 24 (Admin) §5. Expiry runs as `admin.approval.expire`. This module's error codes `CONFIG_SELF_APPROVAL_FORBIDDEN`, `CONFIG_CHANGE_STALE` and `CONFIG_APPROVER_UNAVAILABLE` stay as aliases of `ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN`, `ADMIN_APPROVAL_STALE` and `ADMIN_APPROVER_UNAVAILABLE`.
- The step-up scope stays `PLATFORM_CONFIG_CHANGE` (§4.4).

### 4.6 Reasons and Audit Trail

Every write requires a human-readable `reason` (3–500 characters). Missing reason returns `CONFIG_REASON_REQUIRED`. Reasons must not contain personal data and are not displayed to end users.

---

## 5. Caching, Propagation & Startup Validation

### 5.1 Layers

| Layer | Content | Authority |
|---|---|---|
| L1 | In-process map per application instance. Entry: `{ value, version, loadedAt }` | No |
| L2 | Redis `config:setting:{key}` and `config:flag:{key}` | No |
| L3 | PostgreSQL `SystemSetting` and `FeatureFlag` | **Yes** |

Redis is never the authority (Part 22 (System Architecture) §8.3). Authorization data is never cached here (1.4 item 20).

### 5.2 Redis Keys and Channel

| Key | Content | TTL |
|---|---|---|
| `config:setting:{key}` | JSON `{ value, version, valueType, updatedAt }` | Backstop TTL (proposed 1 hour, Q-GS-2). Normally refreshed by write-through |
| `config:flag:{key}` | JSON `{ enabled, killSwitchActive, safeValue, type, rolloutBasisPoints, rolloutSalt, allowedRoles, allowedOperatorIds, lifecycleImpact, version }` | Same |
| `config:public:snapshot` | JSON `{ etag, generatedAt, settings: { public: {...}, authenticated: {...} }, clientFlags: [...] }` | No TTL. Rebuilt on change and by reconciliation |
| Pub/Sub channel `config:invalidate` | Messages `{ type: 'SETTING' \| 'FLAG' \| 'SNAPSHOT', key, version }` | n/a (not a key) |

Keys contain only the setting key, never values or identifiers of people. `CONFIDENTIAL` values live in Redis because Redis is a private, internal store (Part 22 (System Architecture) §25), but they are excluded from the public snapshot.

### 5.3 Read Path

```
get(key):
  L1 hit and (now - loadedAt) <= l1TtlSeconds           → return
  L2 hit                                                 → fill L1, return
  L3 read, fill L2 (version-guarded) and L1              → return
  all unavailable                                        → apply fallbackPolicy (5.5)
```

- **L1 TTL** (proposed): 30 seconds for settings, 5 seconds for flags in `KILL_SWITCH` category (Q-GS-2).
- Strong read: `ConfigProvider.get(key, { consistency: 'STRONG' })` bypasses L1 and L2 and reads PostgreSQL. It is used where a stale value could cause harm, such as before enabling money-moving behaviour.
- Minimum-version read: `get(key, { minVersion })` is used by event consumers: when a `config.setting.updated` event carries `newVersion`, the consumer reads with `minVersion = newVersion` and falls through the layers until it sees at least that version.

### 5.4 Write Path and Invalidation

After the database transaction commits (10.3):

1. **Write-through**: set the Redis key using a version-guarded script, so an older version can never overwrite a newer one.
2. **Publish** `config:invalidate` with `{ key, version }`. Every instance drops or refreshes its L1 entry.
3. **Rebuild** `config:public:snapshot` if the key has `exposure` `PUBLIC` or `AUTHENTICATED`, or the flag is client-visible.
4. The transactional outbox event (`config.setting.updated` or `config.feature_flag.toggled`) is the **durable** signal for modules that need to react.

Redis Pub/Sub is fire-and-forget and can be lost. It is an optimization, not a guarantee. The guarantees come from three bounds:

- the L1 TTL,
- the Redis backstop TTL,
- the reconciliation job `config.cache.sync` (8.3), which compares database versions with Redis and repairs differences.

**Worst-case staleness** for a healthy system is the L1 TTL. After a Pub/Sub loss, it is the L1 TTL plus one reconciliation interval. Kill-switch flags are bounded by their 5-second L1 TTL. Consumers that need tighter bounds use strong reads.

### 5.5 Failure and Fallback

Part 14 requires that Redis failure "fail safely or use an explicitly approved fallback; never assume stale cached data is valid". Each definition therefore declares its `fallbackPolicy`:

| Policy | Behaviour when L2 and L3 are unavailable | Proposed use |
|---|---|---|
| `FAIL_CLOSED` | Throw `CONFIG_UNAVAILABLE`. The consumer refuses the operation | `auth.*`, `financial.*`, `pricing.*`, `platform.*`, money-moving flags |
| `USE_LAST_KNOWN_GOOD` | Serve the last L1 value for at most `maxStaleSeconds`, then behave as `FAIL_CLOSED` | Tunables such as `dispatch.*` and `location.*`, where a brief stale value is acceptable and approved |
| `USE_DEFAULT` | Use the approved code default | Non-critical display options |

Rules:

- Redis down but PostgreSQL up: read PostgreSQL directly. This is the normal degraded path.
- PostgreSQL down: the whole platform is degraded. Config follows the fallback policy.
- Flags: a failed evaluation returns `safeValue` (3.2 step 7). It never throws into the caller.
- Every fallback use increments a metric and writes a rate-limited warning.
- `USE_LAST_KNOWN_GOOD` for a key requires that its owning specification approves it explicitly. This module does not infer approval.

### 5.6 Startup Validation

Part 22 (System Architecture) §16: "Configuration must be validated at application startup." Two distinct kinds of configuration are validated:

**A. Bootstrap (environment) configuration.** Database URL, Redis URL, key-management references, provider credentials and so on come from environment variables or key management. They are validated by the application's config loader with a typed schema (Zod or class-validator, Q-GS-11). This module does not store or manage them. Startup fails on any missing or malformed required value.

**B. Runtime settings and flags (this module).** At startup:

1. Load every `SettingDefinition` and `FlagDefinition` from the registry. Fail startup on duplicate keys, bad key format, a key in both registries, a secret-like name (9.1), `CONFIDENTIAL` plus `PUBLIC` exposure, missing bounds, or a `DECIMAL` that is not a string.
2. Upsert definition metadata into the database (`sensitivity`, `exposure`, `constraints`, `definitionVersion`, governance). Never overwrite `value`.
3. Seed rows for new keys: `APPROVED` defaults are written with `isConfigured = true`. `PROVISIONAL` defaults only in non-production environments. `UNSET` keys are created with `value = null`.
4. Validate every stored `value` against its current validator. An invalid stored value is a startup **error** for `critical` keys and a startup **warning** (value ignored, fallback applied) for others.
5. Fail startup in `STAGING` and `PRODUCTION` if any `critical` key is `UNSET` or `PROVISIONAL`.
6. Mark database keys that are no longer in the registry `isActive = false`. Never delete them. Log a warning.
7. Warm L1 and L2 for all `critical` keys and all flags.
8. Register this instance's capabilities (3.5).
9. Expose the result on the readiness endpoint (Part 22 (System Architecture) §23): configuration state is ready, degraded (non-critical warnings) or failed.

Type changes to an existing key require a new `definitionVersion` and a migration step. Startup refuses a type change that would invalidate the stored value.

### 5.7 Environments

Settings live in each environment's own database. There is no automatic copy between environments (Part 22 (System Architecture) §16). Promotion of a value from staging to production is a deliberate governed change in production (Q-GS-13).

---

## 6. Data Models

Conceptual Prisma models. Names are PascalCase singular, fields are `camelCase`, enums are `UPPER_SNAKE_CASE`, timestamps are UTC. The docs define no ID type or `@map` convention, so `id` means "primary key per the project's ID convention" (Part 23 (Authentication) spec Q-AU-1). Nothing here claims these models already exist.

### 6.1 SystemSetting

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `key` | String | Unique. Format per 2.1 |
| `namespace` | String | First segment of `key`. Indexed |
| `valueType` | SettingValueType | Mirrored from the definition |
| `value` | Json? | Null when `UNSET`. Validated by the definition |
| `isConfigured` | Boolean | False while `UNSET` |
| `approvalState` | SettingApprovalState | Mirrored |
| `sensitivity` | SettingSensitivity | Mirrored |
| `exposure` | SettingExposure | Mirrored |
| `effectTiming` | SettingEffectTiming | `IMMEDIATE`, `NEW_ENTITIES_ONLY`, `RESTART_REQUIRED` |
| `critical` | Boolean | Mirrored |
| `fallbackPolicy` | SettingFallbackPolicy | Mirrored |
| `maxStaleSeconds` | Int? | |
| `requiredPermission` | String? | Mirrored |
| `stepUpScope` | String? | Mirrored |
| `makerChecker` | Boolean | Mirrored |
| `constraints` | Json | Mirrored bounds for admin forms |
| `ownerModule` | String | |
| `description` | String | |
| `definitionVersion` | Int | Bumped on a definition type or bounds change |
| `isActive` | Boolean | False when the key is no longer in code |
| `version` | Int | Optimistic lock. Starts at 0. Incremented on every value change |
| `lastChangeId` | ID? | FK `SettingChangeHistory` |
| `updatedByUserId` | ID? | FK `User` (null for seed and system) |
| `createdAt`, `updatedAt` | DateTime | |

Constraints and indexes:

- Unique `key`. Indexes `(namespace)`, `(exposure, isActive)`, `(isActive)`.
- `CHECK (isConfigured = false OR value IS NOT NULL)`.
- `CHECK (key ~ '<regex from 2.1>')`, as a raw SQL migration.
- Mirrored columns are written only by the startup sync. No API writes them.

### 6.2 SettingChangeHistory

Append-only ledger of **every attempted and applied change** to a setting or a flag. **ADR-006:** it is no longer the maker-checker request record. It links to the Admin `MakerCheckerRequest` through a new field `makerCheckerRequestId` (ID, nullable, set when the change needs approval). The only columns that change after insert are the approval and status columns on a `PENDING_APPROVAL` row, and they mirror the request: `PENDING_APPROVAL` is `PENDING`, `APPLIED` is `APPROVED`, `REJECTED` is `REJECTED`, `EXPIRED` is `EXPIRED`, `CANCELLED` is `CANCELLED`. Both rows change in the same transaction (Part 24 (Admin) §5.9).

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `targetType` | ConfigTargetType | `SETTING` or `FEATURE_FLAG` |
| `targetKey` | String | Key of the setting or flag. Not an FK (history survives deactivation) |
| `changeKind` | ConfigChangeKind | See below |
| `status` | ConfigChangeStatus | `PENDING_APPROVAL`, `APPLIED`, `REJECTED`, `CANCELLED`, `EXPIRED` |
| `previousValue` | Json? | Prior value or flag state. `CONFIDENTIAL` values are stored and masked on read |
| `newValue` | Json? | |
| `previousVersion` | Int | Version the maker saw |
| `newVersion` | Int? | Set when applied |
| `reason` | String | 3–500 characters, required |
| `requestedByUserId` | ID | FK `User` |
| `requestedAt` | DateTime | |
| `approvedByUserId` | ID? | FK `User`. Different from the requester |
| `decidedAt` | DateTime? | |
| `decisionNote` | String? | |
| `appliedAt` | DateTime? | |
| `expiresAt` | DateTime? | For `PENDING_APPROVAL` |
| `stepUpScope` | String? | Scope verified |
| `stepUpVerifiedAt` | DateTime? | |
| `idempotencyKey` | String? | Optional client key |
| `requestId`, `correlationId` | String | |
| `sourceModule` | String? | Set when a system actor applies a change (for example startup seeding) |
| `createdAt` | DateTime | |

```ts
enum ConfigChangeKind {
  SETTING_VALUE_SET, SETTING_VALUE_UPDATED, SETTING_RESET_TO_DEFAULT,
  FLAG_ENABLED, FLAG_DISABLED, FLAG_ROLLOUT_CHANGED, FLAG_ALLOWLIST_CHANGED,
  FLAG_KILL_SWITCH_ACTIVATED, FLAG_KILL_SWITCH_RELEASED, SEED
}
```

Constraints and indexes:

- Partial unique index on `(targetType, targetKey) WHERE status = 'PENDING_APPROVAL'`. Raw SQL migration, because Prisma cannot declare partial indexes.
- Unique `(requestedByUserId, idempotencyKey)` where the key is present.
- `CHECK (approvedByUserId IS NULL OR approvedByUserId <> requestedByUserId)`.
- Indexes: `(targetType, targetKey, createdAt DESC)`, `(status, requestedAt)`, `(requestedByUserId)`, `(expiresAt) WHERE status = 'PENDING_APPROVAL'`.
- Rows are never deleted by application code. Retention is governed by the audit-log retention decision in Part 27 (Security & GDPR) §28.

### 6.3 FeatureFlag

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `key` | String | Unique. Same format as 2.1 |
| `namespace` | String | Indexed |
| `flagType` | FeatureFlagType | |
| `category` | FeatureFlagCategory | |
| `lifecycleImpact` | FlagLifecycleImpact | |
| `enabled` | Boolean | Master switch. Default false |
| `safeValue` | Boolean | Returned when killed, missing or unevaluable. Default false |
| `killSwitchActive` | Boolean | Default false |
| `killSwitchReason` | String? | |
| `killSwitchActivatedAt` | DateTime? | |
| `killSwitchActivatedByUserId` | ID? | FK `User` |
| `rolloutBasisPoints` | Int | 0–10000. Used by `PERCENTAGE` |
| `rolloutSalt` | String | Fixed after creation |
| `rolloutSubjectKind` | FlagSubjectKind? | Required for `PERCENTAGE` |
| `allowedRoles` | UserRole[] | Used by `ALLOWLIST`. Never includes `ADMIN` or `SUPER_ADMIN` unless the definition says so |
| `allowedOperatorIds` | String[] | Used by `ALLOWLIST` |
| `requiredCapabilities` | String[] | 3.5 |
| `prerequisiteFlagKeys` | String[] | 3.5 |
| `isClientVisible` | Boolean | Included in `/config/public`. Mirrored from the definition |
| `makerChecker` | Boolean | Mirrored |
| `ownerModule` | String | |
| `description` | String | |
| `reviewByDate` | DateTime? | Mandatory for `RELEASE` |
| `isActive` | Boolean | |
| `version` | Int | Optimistic lock |
| `lastChangeId` | ID? | FK `SettingChangeHistory` |
| `updatedByUserId` | ID? | FK `User` |
| `createdAt`, `updatedAt` | DateTime | |

Constraints and indexes:

- Unique `key`. Indexes `(category, isActive)`, `(enabled, killSwitchActive)`, `(reviewByDate)`.
- `CHECK (rolloutBasisPoints BETWEEN 0 AND 10000)`.
- `CHECK (flagType <> 'PERCENTAGE' OR rolloutSubjectKind IS NOT NULL)`.
- `CHECK (category <> 'RELEASE' OR reviewByDate IS NOT NULL)`.
- `CHECK (killSwitchActive = false OR killSwitchReason IS NOT NULL)`.

### 6.4 Enums

`SettingValueType`, `SettingApprovalState`, `SettingSensitivity`, `SettingExposure`, `SettingEffectTiming`, `SettingFallbackPolicy`, `ConfigTargetType`, `ConfigChangeKind`, `ConfigChangeStatus`, `FeatureFlagType`, `FeatureFlagCategory`, `FlagLifecycleImpact`, `FlagSubjectKind`. Values are defined in sections 2 and 3 and in 6.2.

### 6.5 Models Referenced, Not Redefined

| Model | Owner |
|---|---|
| `User`, `UserRole` | Part 23 (Authentication, Users & RBAC) §7 |
| `Permission`, `UserPermission` | Part 23 (Authentication, Users & RBAC) §7 |
| `SecurityAuditLog` | Part 27 (Security & GDPR) §23.8 |
| `AdminAuditLog` | Roadmap §9.2. Definition belongs to Part 24 (Admin & Super Admin Management) |
| `PricingConfig` | Part 16 §23.1 |
| `DataRetentionPolicy` | Part 27 (Security & GDPR) §23.6 |

---

## 7. API Endpoints & Internal Service Contracts

All routes are under `/api/v1` and use the `ApiResponse<T>` envelope (Part 22 (System Architecture) §12.2; error shape proposed in Part 23 (Authentication) spec §8):

```ts
interface ApiResponse<T> { success: boolean; message?: string; data?: T;
                           meta?: { page?: number; limit?: number; total?: number } }
```

### 7.1 Public Configuration

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/config/public` | Public. Optional access token. Rate limited | Client configuration snapshot |

```ts
interface PublicConfigResponse {
  etag: string;
  generatedAt: string;                         // ISO 8601 UTC
  settings: Record<string, string | number | boolean | string[] | number[] | object>;
  featureFlags: Record<string, boolean>;       // only client-visible flags, evaluated for the caller
}
```

- Unauthenticated callers receive `exposure = PUBLIC` settings. Authenticated callers also receive `AUTHENTICATED` settings.
- Flags are evaluated for the caller (acting role and Operator context if present). Percentage flags with no subject are `false`.
- Supports `If-None-Match` with the snapshot `etag` and returns `304`. Settings are cached with `Cache-Control: public, max-age=60` for anonymous callers, and `private, must-revalidate` for authenticated callers.
- Rate limit key follows the Part 23 (Authentication) spec pattern: `ratelimit:config-public:{ipHash}`.
- The endpoint never returns reasons, percentages, allowlists, kill-switch internals, `CONFIDENTIAL` or `INTERNAL` values.

### 7.2 Admin Settings

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/admin/settings` | `admin:setting:view`. Filters: `namespace`, `exposure`, `sensitivity`, `isConfigured`, `q`. Paginated | List with current values (confidential masked) |
| GET | `/admin/settings/:key` | `admin:setting:view` | Detail including constraints, effect timing and governance |
| POST | `/admin/settings/:key/validate` | `admin:setting:view` | Dry-run validation of a candidate value. No change |
| PUT | `/admin/settings/:key` | `admin:setting:update` or the key's required permission. Step-up per 4.4 | Change a value. `200` when applied, `202` when pending approval |
| POST | `/admin/settings/:key/reset` | Same as update | Reset to the approved code default |
| GET | `/admin/settings/:key/history` | `admin:setting:view` | Change history for one key |
| GET | `/admin/settings/changes` | `admin:setting:view`. Filters: `status`, `targetType`, `requestedBy` | Pending and past changes for settings and flags |
| POST | `/admin/settings/changes/:changeId/approve` | `admin:setting:approve` + step-up | Approve and apply |
| POST | `/admin/settings/changes/:changeId/reject` | `admin:setting:approve` | Reject |
| POST | `/admin/settings/changes/:changeId/cancel` | The original requester | Cancel own pending change |

```ts
interface UpdateSettingRequest {
  value: unknown;
  expectedVersion: number;        // optimistic lock
  reason: string;                 // 3–500 characters
}
// 200: { key, value, version, changeId, status: 'APPLIED' }
// 202: { key, changeId, status: 'PENDING_APPROVAL', expiresAt }

interface SettingView {
  key: string; namespace: string; valueType: SettingValueType;
  value: unknown | null;          // "***" when masked
  isConfigured: boolean; approvalState: SettingApprovalState;
  sensitivity: SettingSensitivity; exposure: SettingExposure;
  effectTiming: SettingEffectTiming; constraints: Record<string, unknown>;
  makerChecker: boolean; version: number; updatedAt: string; updatedByUserId?: string;
  pendingChangeId?: string;
}
```

Optional header `Idempotency-Key` makes a retried write return the original result.

### 7.3 Admin Feature Flags

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/admin/feature-flags` | `admin:feature-flag:view`. Filters: `category`, `enabled`, `overdue`, `q` | List |
| GET | `/admin/feature-flags/:key` | `admin:feature-flag:view` | Detail, prerequisites, capability status |
| PATCH | `/admin/feature-flags/:key` | `admin:feature-flag:toggle` + step-up | Change `enabled`, `rolloutBasisPoints`, `allowedRoles`, `allowedOperatorIds`. `200` or `202` |
| POST | `/admin/feature-flags/:key/kill-switch/activate` | `admin:feature-flag:kill-switch` + step-up | Activate immediately |
| POST | `/admin/feature-flags/:key/kill-switch/release` | `admin:feature-flag:kill-switch` + step-up | Release. Maker-checker where the definition requires it |
| POST | `/admin/feature-flags/:key/evaluate` | `admin:feature-flag:view` | Dry-run evaluation for a supplied context. Returns reason |
| GET | `/admin/feature-flags/:key/history` | `admin:feature-flag:view` | Change history |

```ts
interface UpdateFeatureFlagRequest {
  enabled?: boolean;
  rolloutBasisPoints?: number;
  allowedRoles?: UserRole[];
  allowedOperatorIds?: string[];
  expectedVersion: number;
  reason: string;
}
interface KillSwitchRequest { expectedVersion: number; reason: string }
```

Flag definitions (type, category, impact, safe value, prerequisites) cannot be edited through the API.

### 7.4 Internal Service Contract

All modules read configuration only through `ConfigProvider` (Roadmap §12: modules communicate through contracts, not HTTP). Keys are typed through a registry map so that a wrong key or wrong type fails at compile time.

```ts
// Each module augments the registry with its own keys
interface SettingRegistry {
  'platform.default_currency': 'EUR';                    // literal union per approved values
  'dispatch.offer.timeout_seconds': number;
  'documents.expiry.warning_days': number[];
  'auth.otp.ttl_seconds': number;
  // ...
}
interface FlagRegistry {
  'rides.in_progress_cancellation.enabled': true;
  'notifications.sms.enabled': true;
}
type SettingKey = keyof SettingRegistry;
type FlagKey = keyof FlagRegistry;

interface ReadOptions {
  consistency?: 'CACHED' | 'STRONG';
  minVersion?: number;
}

interface Versioned<T> { value: T; version: number }

interface EvaluationContext {
  userId?: string;
  role?: UserRole;                 // acting role from AuthContext, never from the client
  operatorId?: string;
  entityId?: string;               // for FlagSubjectKind.ENTITY, for example a rideId
}

interface FlagEvaluation {
  enabled: boolean;
  reason: 'NOT_FOUND' | 'KILL_SWITCH' | 'DISABLED' | 'ENABLED' | 'ALLOWLIST_MATCH' | 'ALLOWLIST_NO_MATCH'
        | 'ROLLOUT_IN' | 'ROLLOUT_OUT' | 'NO_SUBJECT' | 'CAPABILITY_MISSING' | 'ERROR';
  flagVersion: number;
}

interface PinnedFlagDecision { flagKey: string; enabled: boolean; flagVersion: number; evaluatedAt: string }

interface ConfigProvider {
  /** Throws CONFIG_VALUE_NOT_SET if unset, CONFIG_UNAVAILABLE under FAIL_CLOSED. */
  get<K extends SettingKey>(key: K, opts?: ReadOptions): Promise<SettingRegistry[K]>;
  getVersioned<K extends SettingKey>(key: K, opts?: ReadOptions): Promise<Versioned<SettingRegistry[K]>>;
  getMany<K extends SettingKey>(keys: readonly K[]): Promise<{ [P in K]: SettingRegistry[P] }>;
  isConfigured(key: SettingKey): Promise<boolean>;

  isEnabled(flagKey: FlagKey, ctx?: EvaluationContext): Promise<boolean>;
  evaluate(flagKey: FlagKey, ctx?: EvaluationContext): Promise<FlagEvaluation>;
  /** Evaluate once and return the decision for the caller to persist on its aggregate, in the same transaction. */
  evaluateAndPin(flagKey: FlagKey, ctx: EvaluationContext): Promise<PinnedFlagDecision>;

  /** In-process subscription for cache-coherent reactions. Not a substitute for outbox events. */
  onChange(key: SettingKey | FlagKey, handler: (change: { key: string; version: number }) => void): () => void;
}

interface ConfigDefinitionRegistry {
  registerSetting<T>(def: SettingDefinition<T>): void;
  registerFlag(def: FlagDefinition): void;
  registerCapability(name: string): void;
}

interface ConfigAdminService {            // used by Part 24 (Admin & Super Admin Management), not by feature modules
  changeSetting(ctx: AuthContext, input: { key: string; value: unknown; expectedVersion: number; reason: string;
                                           idempotencyKey?: string }): Promise<ChangeResult>;
  updateFlag(ctx: AuthContext, input: { key: string; patch: Partial<FlagMutable>; expectedVersion: number;
                                        reason: string }): Promise<ChangeResult>;
  activateKillSwitch(ctx: AuthContext, key: string, reason: string, expectedVersion: number): Promise<ChangeResult>;
  approveChange(ctx: AuthContext, changeId: string, note?: string): Promise<ChangeResult>;
  rejectChange(ctx: AuthContext, changeId: string, note: string): Promise<void>;
}
```

Contract rules:

1. Modules never read `SystemSetting` or `FeatureFlag` tables directly and never read the `config:*` Redis keys.
2. **Pinning**: a setting with `effectTiming = NEW_ENTITIES_ONLY` is read with `getVersioned` at entity creation, and the module stores both value and version on the entity (for example, the dispatch session stores the offer timeout and its version), mirroring the snapshot approach of Part 16 §5.4 and Part 21 §6.1.
3. A module must not cache a returned value beyond one request or one job execution unless it subscribes to `onChange` or uses the version for revalidation.
4. A module must handle `CONFIG_VALUE_NOT_SET` and `CONFIG_UNAVAILABLE` by failing safe: refuse the dependent operation, never substitute its own constant.
5. Modules register their definitions in their own bootstrap code. A module cannot define keys outside its own namespace.

---

## 8. Domain Events & Background Jobs

Events use `lowercase.dotted` names (segments may contain underscores) and go through the transactional outbox in the same transaction as the change (Part 22 (System Architecture) §10.3). Payloads carry identifiers and versions, **never values**, so `CONFIDENTIAL` data cannot leak through the event bus (Part 22 (System Architecture) §10.2: minimize sensitive information). Consumers read the new value through `ConfigProvider` with `minVersion`.

### 8.1 Published Events

Each event includes `eventId`, `eventType`, `version`, `occurredAt`, `correlationId`, `aggregateType`, `aggregateId`.

| Event | Trigger | Payload |
|---|---|---|
| `config.setting.updated` | A setting change is applied (including reset and first value) | `key`, `namespace`, `changeId`, `previousVersion`, `newVersion`, `effectTiming`, `actorUserId` |
| `config.setting.change_requested` | A maker-checker change is submitted | `changeId`, `key`, `requestedByUserId`, `expiresAt` |
| `config.setting.change_rejected` | A pending change is rejected, cancelled or expired | `changeId`, `key`, `status`, `decidedByUserId?` |
| `config.feature_flag.toggled` | Any applied flag change | `key`, `changeId`, `changeKind`, `previousVersion`, `newVersion`, `enabled`, `killSwitchActive`, `actorUserId` |
| `config.cache.sync.completed` | Reconciliation repaired at least one entry | `repairedCount`, `checkedCount` |

The flag event carries booleans and the change kind because they are not sensitive. It does not carry rollout lists or allowlists.

### 8.2 Consumed Events

| Event | Producer | Reaction |
|---|---|---|
| `user.anonymized` | Part 23 (Authentication, Users & RBAC) §9 | If `allowedUserIds` support is ever added (Q-GS-7), remove that user from allowlists. No action in the default design |
| `operator.status.changed` | Part 2 (proposed name, not defined in the docs) | None required. Allowlists may contain Operator IDs that become inactive. Evaluation never grants authorization, so no action is needed |

### 8.3 Background Jobs (BullMQ)

Jobs follow Part 33 (Background Jobs & Scheduler) §7–§8: `BaseJobPayload { jobId; jobType; correlationId?; requestedAt; sourceModule; version }`, IDs preferred over snapshots, no secrets in payloads, idempotent, safe under multiple workers. Names must be registered in the Part 33 (Background Jobs) specification.

| Job | Trigger and proposed schedule | Payload | Behaviour |
|---|---|---|---|
| `config.cache.sync` | Repeatable, every 60 seconds (Q-GS-2) | `ConfigCacheSyncJob { sinceVersionWatermark?: string; fullScan?: boolean }` | Compare `(key, version)` from PostgreSQL with Redis. Repair missing or older Redis entries with a version-guarded write. Rebuild `config:public:snapshot` if any public key changed. Publish invalidations for repaired entries. A full scan runs hourly |
| ~~`config.change.expire`~~ | **Removed (ADR-006).** Replaced by `admin.approval.expire` (Part 24 (Admin) §10.3), which expires the request and calls this module's `onClosed` executor to mark the `SettingChangeHistory` row `EXPIRED` | | |
| `config.snapshot.rebuild` | Event driven, after a public-exposure change | `ConfigSnapshotRebuildJob { triggeringChangeId: string }` | Rebuild `config:public:snapshot` and its `etag`. Idempotent |

```ts
interface ConfigCacheSyncJob extends BaseJobPayload { sinceVersionWatermark?: string; fullScan?: boolean }
interface ConfigSnapshotRebuildJob extends BaseJobPayload { triggeringChangeId: string }
```

---

## 9. Security, Audit & Compliance

### 9.1 Secret Prohibition Rule

**Secrets must never be stored in settings, flags, change history, events, logs or caches managed by this module.** This includes passwords, API keys, tokens, webhook secrets, signing and encryption keys, private keys, database and Redis connection strings, and provider credentials. They live in environment variables or the approved key management service (Part 22 (System Architecture) §16, §25; Part 34 (External API) §4; Part 27 (Security & GDPR) §10.3).

Enforcement at three points:

1. **Definition time (startup and CI):** a definition is rejected if the key matches the deny-list `(^|[._])(secret|password|passwd|token|api_?key|private_?key|credential|signing|pepper|salt)([._]|$)`. Exception: names ending in a unit suffix such as `auth.access_token.ttl_seconds` are checked by an explicit allow-list reviewed in code review, because they are durations and not credentials.
2. **Write time:** string values and string-list items are scanned for secret shapes (PEM headers, JWT-like three-part tokens, `Bearer ` prefixes, long high-entropy strings, URLs with embedded credentials, connection-string schemes). A match returns `CONFIG_SECRET_PROHIBITED`. The rejected value is never logged and never stored in history.
3. **Type limits:** `STRING` settings need a small `maxLength`. `JSON` is not allowed for `CONFIDENTIAL` keys. Free-text settings are discouraged.

A setting may hold a **reference** to a secret (a secret name or key alias) only if the owning specification approves and the reference is not itself usable as a credential.

### 9.2 Data Protection

- Settings and flags contain no personal data. Allowlists contain role names and Operator IDs only, which are business identifiers. Per-User allowlists are not supported by default because User IDs are personal data (Q-GS-7).
- `reason` and `decisionNote` are free text. They must not contain personal data. The admin UI warns, and logs and reports treat them as internal.
- `CONFIDENTIAL` values are masked (`"***"`) in admin lists, detail and history unless the caller holds `admin:setting:view-confidential`. The masking function follows Part 27 (Security & GDPR) §10.4: masking never replaces access control.
- `CONFIDENTIAL` values never appear in logs, events, error responses, metrics labels or the public snapshot.
- Exports of configuration history are permission-controlled and audited (Part 27 (Security & GDPR) §21).

### 9.3 Audit Trail

Every attempted and applied change writes, in the same transaction as the change:

1. A `SettingChangeHistory` row (authoritative ledger).
2. An `AdminAuditLog` entry (Roadmap §9.2, §10.6: "Admin configuration changes"). Its shape is defined by Part 24 (Admin & Super Admin Management).
3. For `auth.*` keys and kill switches, a `SecurityAuditLog` entry as well (Part 27 (Security & GDPR) §21: "Security configuration changes").

Audit event types (dotted, matching the Part 23 (Authentication) spec §10.3 style):

`config.setting.updated`, `config.setting.change_requested`, `config.setting.change_approved`, `config.setting.change_rejected`, `config.setting.change_cancelled`, `config.setting.reset`, `config.feature_flag.updated`, `config.feature_flag.kill_switch_activated`, `config.feature_flag.kill_switch_released`, `config.setting.read_confidential` (unmasked reads), `config.change.denied` (authorization or step-up failure, rate limited).

Each entry includes `actorUserId`, `actorRole`, `resourceType` (`SETTING` or `FEATURE_FLAG`), `resourceId` (key), `action`, `result`, `ipAddress`, `userAgent`, `requestId`, `correlationId`. If the audit entry cannot be written, the change fails. Failure to publish to Redis after commit does not fail the change (the reconciliation job repairs it).

### 9.4 Monitoring Signals

Supplied to Part 27 (Security & GDPR) §22: repeated denied change attempts, kill-switch activations, changes to `auth.*` keys, changes outside business hours, a burst of changes by one actor, any self-approval attempt, any secret-prohibition hit, reconciliation repair counts, and use of fallback policies.

### 9.5 Availability and Abuse

- Admin write endpoints are rate limited per actor (`ratelimit:config-admin:{userId}`).
- The public endpoint is rate limited per IP and served from the snapshot, so it cannot become a load vector against PostgreSQL.
- Validation limits (key length, value size, list size) bound memory use. A single setting value is limited to a small size (proposed 8 KiB).

---

## 10. Concurrency, Idempotency & Error Handling

### 10.1 Error Codes

Domain-prefixed `UPPER_SNAKE_CASE`. Authorization and step-up failures use the existing `RBAC_*` and `AUTH_STEP_UP_*` codes from the Part 23 (Authentication) spec.

| Code | HTTP | When |
|---|---|---|
| `CONFIG_KEY_NOT_FOUND` | 404 | Unknown or inactive setting key |
| `CONFIG_FLAG_NOT_FOUND` | 404 | Unknown or inactive flag key |
| `CONFIG_KEY_INVALID_FORMAT` | 422 | Key breaks 2.1 |
| `CONFIG_VALUE_INVALID` | 422 | Fails the type or schema validator |
| `CONFIG_VALUE_OUT_OF_BOUNDS` | 422 | Outside `min`, `max`, `allowedValues`, `maxItems` or `maxLength` |
| `CONFIG_VALUE_NOT_SET` | 503 (internal consumers) | Setting is `UNSET`. Consumer must fail safe |
| `CONFIG_UNAVAILABLE` | 503 | `FAIL_CLOSED` and no layer could answer |
| `CONFIG_SECRET_PROHIBITED` | 422 | Secret-like key or value (9.1) |
| `CONFIG_REASON_REQUIRED` | 422 | Missing or out-of-range `reason` |
| `CONFIG_VERSION_CONFLICT` | 409 | `expectedVersion` does not match |
| `CONFIG_CHANGE_STALE` | 409 | Pending change's `previousVersion` is no longer current |
| `CONFIG_CHANGE_ALREADY_PENDING` | 409 | The key already has a pending change |
| `CONFIG_CHANGE_NOT_FOUND` | 404 | |
| `CONFIG_CHANGE_NOT_PENDING` | 409 | Approve, reject or cancel on a decided change |
| `CONFIG_SELF_APPROVAL_FORBIDDEN` | 403 | Checker equals maker |
| `CONFIG_APPROVER_UNAVAILABLE` | 409 | No eligible second administrator |
| `CONFIG_DEFINITION_IMMUTABLE` | 403 | Attempt to change type, sensitivity, exposure or governance through the API |
| `CONFIG_FLAG_INVALID_RULE` | 422 | Invalid rollout, role, or Operator allowlist, or wrong rules for the flag type |
| `CONFIG_FLAG_PREREQUISITE_UNMET` | 409 | Missing capability or prerequisite flag |
| `CONFIG_FLAG_KILL_SWITCH_ACTIVE` | 409 | Enabling a killed flag |
| `CONFIG_IDEMPOTENCY_CONFLICT` | 409 | Same `Idempotency-Key` with a different payload |

### 10.2 Optimistic Locking

Every write carries `expectedVersion`. The apply step is a conditional update:

```sql
UPDATE "SystemSetting"
SET    value = $newValue, "isConfigured" = true, version = version + 1,
       "lastChangeId" = $changeId, "updatedByUserId" = $actor, "updatedAt" = now()
WHERE  key = $key AND version = $expectedVersion AND "isActive" = true
RETURNING version;
```

- Zero rows: read the current row. If it exists, return `CONFIG_VERSION_CONFLICT` with the current version in `error.details`. If it does not exist, `CONFIG_KEY_NOT_FOUND`.
- Version increments only on a real value or state change. A no-op update (the same value) returns success with the current version, no version bump and no history row.
- The same pattern applies to `FeatureFlag.version`.
- Retrying a successful write with the old version gets `CONFIG_VERSION_CONFLICT`, and the client reads the current state and sees its change applied. `Idempotency-Key` returns the original result without a conflict.

### 10.3 Transaction Boundaries

Applying a change is **one** database transaction containing: validation re-check, conditional update, history insert or status update, `AdminAuditLog` and (when applicable) `SecurityAuditLog` entries, and the outbox event. Redis write-through, Pub/Sub publish and snapshot rebuild happen **after commit** and are repairable by `config.cache.sync`.

Approving a maker-checker change in one transaction:

1. `UPDATE "SettingChangeHistory" SET status = 'APPLIED', "approvedByUserId" = $checker, ... WHERE id = $id AND status = 'PENDING_APPROVAL' AND "requestedByUserId" <> $checker RETURNING *`. Zero rows: `CONFIG_CHANGE_NOT_PENDING` or `CONFIG_SELF_APPROVAL_FORBIDDEN`.
2. Apply to the setting with `version = previousVersion` (10.2). Zero rows: roll back the transaction. The change then moves to `REJECTED` with `decisionNote = 'STALE'`, and the response is `CONFIG_CHANGE_STALE`.
3. Audit entries and outbox event.

### 10.4 Race Conditions

| Case | Handling |
|---|---|
| Two administrators edit the same key | Optimistic version. Loser gets `CONFIG_VERSION_CONFLICT` |
| Two pending changes for one key | Partial unique index. Second gets `CONFIG_CHANGE_ALREADY_PENDING` |
| Approve and cancel at the same time | Conditional update on `status = 'PENDING_APPROVAL'`. One wins |
| Approve after the setting changed | `CONFIG_CHANGE_STALE` |
| Kill switch while an approval is applying | Kill switch is a separate column with its own conditional update. It wins at the next read. The pending enable then fails `CONFIG_FLAG_KILL_SWITCH_ACTIVE` |
| Pub/Sub message lost | L1 TTL, Redis backstop, `config.cache.sync` |
| Older version written to Redis after a newer one | Version-guarded write ignores it |
| Startup sync on several instances at once | Upserts are idempotent. Metadata writes use `INSERT … ON CONFLICT (key) DO UPDATE` on mirrored columns only, and never touch `value` |
| Rolling deploy where instances know different definitions | An instance ignores keys it does not know. An unknown key's `isActive` is not set to false by one instance while another still defines it: deactivation runs only in a post-deploy step, never from a single instance's startup (Q-GS-12) |
| Flag decision pinned, flag then killed | The pinned decision remains valid for the in-flight entity (3.4) |

### 10.5 Idempotency

- Reads are idempotent.
- Admin writes are protected by `expectedVersion`. An optional `Idempotency-Key` returns the stored result for the same key and payload.
- Approve, reject and cancel are idempotent by status: repeating a decision on a decided change returns the original outcome if it is the same decision, otherwise `CONFIG_CHANGE_NOT_PENDING`.
- Jobs are idempotent (8.3).
- Events are at-least-once. Consumers compare `newVersion` with what they have already processed.

---

## 11. Testing Requirements & Acceptance Criteria

### 11.1 Test Layers

Unit tests (validators, evaluation, bucketing), integration tests against throwaway PostgreSQL and Redis instances (never a hosted or shared database), and API contract tests. Redis outage and Pub/Sub loss are simulated.

### 11.2 Required Tests

**Definitions and keys**
- Key format regex accepts the documented examples and rejects uppercase, spaces, single-segment and over-long keys.
- A key in both registries, a duplicate key, a missing bound, a `DECIMAL` that is not a string, `CONFIDENTIAL` plus `PUBLIC` exposure, or a secret-like name fails startup.
- Mirrored metadata cannot be changed through any API (`CONFIG_DEFINITION_IMMUTABLE`).
- A key removed from code becomes `isActive = false` and is never deleted. A type change without a `definitionVersion` bump fails startup.

**Values**
- Every value type validates and rejects invalid input. Bounds and `allowedValues` are enforced even for `SUPER_ADMIN`.
- `UNSET` settings return `CONFIG_VALUE_NOT_SET` from `ConfigProvider.get`. `PROVISIONAL` values fail startup in `STAGING` and `PRODUCTION` for `critical` keys.
- Secret shapes (PEM, JWT, bearer, credentials in URLs) are rejected with `CONFIG_SECRET_PROHIBITED` and are never stored or logged.

**Governance**
- A `pricing.*` change requires `admin:pricing-config:manage` and a `GLOBAL_PRICING_CONFIG_CHANGE` step-up. An `auth.*` change requires `ACCOUNT_SECURITY_CHANGE`.
- An `ADMIN` without the permission is denied. `SUPER_ADMIN` without step-up is denied on sensitive keys.
- Maker-checker: the maker cannot approve their own change (database check and service check). A stale approval fails. Only one pending change per key. Expired changes move to `EXPIRED`. No second eligible approver means `CONFIG_APPROVER_UNAVAILABLE`.
- A missing or too short `reason` is rejected.
- Public exposure and sensitivity can never be raised through the API.

**Optimistic locking and idempotency**
- Concurrent writers: exactly one succeeds, the other gets `CONFIG_VERSION_CONFLICT`.
- `Idempotency-Key` retries return the original result. A different payload with the same key returns `CONFIG_IDEMPOTENCY_CONFLICT`.

**Flags**
- Evaluation order in 3.2 is verified for every step and reason.
- Percentage bucketing is deterministic, sticky, monotonic as the percentage rises, and roughly uniform (statistical test over many IDs).
- A `PERCENTAGE` flag with no subject evaluates to `false` with `NO_SUBJECT`.
- Allowlist uses the acting role from the authorization context. A client-supplied role has no effect.
- A killed flag returns `safeValue` regardless of other settings. Enabling a killed flag fails. The kill switch takes effect within the 5-second L1 bound, and immediately on a strong read.
- **In-flight safety:** an entity that pinned a decision keeps it after the flag is disabled or killed. A second evaluation is never made mid-lifecycle (verified by module integration tests for the ride, payment and cancellation paths as they are built).
- A flag with unmet `requiredCapabilities` cannot be enabled (`CONFIG_FLAG_PREREQUISITE_UNMET`). The Part 21 in-progress cancellation case is covered explicitly.
- A flag can never be used to bypass eligibility, RBAC, step-up, idempotency, ledger or audit steps (code review checklist plus static test that flag keys are not referenced inside guard and eligibility modules).

**Cache and propagation**
- Write-through plus Pub/Sub updates all instances. A lost Pub/Sub message is repaired by `config.cache.sync`.
- An older version cannot overwrite a newer one in Redis.
- Redis down: reads fall through to PostgreSQL. Redis and PostgreSQL down: each fallback policy behaves as declared (`FAIL_CLOSED` throws, `USE_LAST_KNOWN_GOOD` serves until `maxStaleSeconds` and then fails closed, `USE_DEFAULT` returns the default).
- `minVersion` reads return at least the requested version.
- The public snapshot contains only `PUBLIC` and `AUTHENTICATED` values and client-visible flags. `ETag` and `304` work. `CONFIDENTIAL` and `INTERNAL` values never appear.

**Startup**
- Startup validates bootstrap environment configuration, seeds definitions without overwriting values, fails on invalid stored values for `critical` keys, warns for others, and reports readiness state.
- Concurrent startup of several instances is safe.

**Audit and privacy**
- Every change, rejection and kill switch writes history, `AdminAuditLog` and, where applicable, `SecurityAuditLog` in the same transaction. A failed audit write fails the change.
- `CONFIDENTIAL` values are masked without `admin:setting:view-confidential` and never appear in events, logs or the snapshot.

**Jobs and events**
- `config.cache.sync` is idempotent and safe under concurrent workers. Approval expiry is `admin.approval.expire` (ADR-006).
- Events are emitted only after commit and carry versions but no values.

### 11.3 Acceptance Criteria

1. Every "configurable" value in 2.4 is read through `ConfigProvider` and no module hardcodes an unapproved value.
2. No secret, key or credential exists in any table, cache key, event or log managed by this module.
3. Sensitive and pricing-linked changes require the correct permission, step-up and (where defined) a second approver.
4. No lost updates are possible. Every change is in `SettingChangeHistory`.
5. A configuration or flag change never alters the rules of an in-flight ride, payment, cancellation, refund, payout or settlement.
6. A kill switch stops new initiations within the documented bound and never aborts in-flight money movement.
7. Cache failure degrades safely according to each key's declared policy.
8. The public endpoint exposes only `PUBLIC` and `AUTHENTICATED` data.
9. Startup fails in `STAGING` and `PRODUCTION` if a critical value is unset or provisional.
10. All error codes in 10.1 are produced by at least one automated test.

---

## 12. Pending Business Decisions

Defaults shown are **proposals** from this spec, not decisions recorded in the docs.

| ID | Decision | Options | Proposed default |
|---|---|---|---|
| Q-GS-1 | Exact list of maker-checker keys, approval expiry, and whether kill-switch **release** needs a second approver | Per namespace, per key, per flag. Pending-change expiry 24 h, 72 h, 7 days | Maker-checker for `platform.default_currency`, all `financial.*`, all `pricing.*`, and release of money-moving kill switches. Pending expiry 72 h. Kill-switch activation never needs approval |
| Q-GS-2 | Cache TTL versus event-driven invalidation | Pure TTL. Pub/Sub plus short TTL. Outbox-driven only. L1 TTL, Redis backstop TTL, reconciliation interval | Pub/Sub plus outbox event, L1 TTL 30 s (5 s for kill switches), Redis backstop 1 h, reconciliation every 60 s with an hourly full scan |
| Q-GS-3 | Fallback policy for each namespace and whether `USE_LAST_KNOWN_GOOD` is approved for `dispatch.*` and `location.*` (Part 14 requires an "explicitly approved fallback") | As in 5.5 | `FAIL_CLOSED` for `auth`, `financial`, `pricing`, `platform`. `USE_LAST_KNOWN_GOOD` with a bound only after Part 14 and Part 15 approve it |
| Q-GS-4 | Which pricing-linked scalars (if any) live in `pricing.*` settings rather than in `PricingConfig`, and whether any setting may carry a money amount | Part 16 §20 says "approved pricing-related configuration" without a list | None. All pricing rules in `PricingConfig`. `pricing.*` reserved |
| Q-GS-5 | Currency policy: approved currency set, whether `platform.default_currency` may change after launch, effect on existing data | Immutable after first financial record, or changeable for new records only | `EUR` only. Changeable only for new records, with maker-checker. No conversion without an approved exchange-rate model (Part 18) |
| Q-GS-6 | Whether the default `ADMIN` permission model is enough, or a dedicated "configuration administrator" grouping is needed | Permission codes only, or a named permission bundle | Permission codes only |
| Q-GS-7 | Flag targeting: per-User allowlist, cohort stickiness, and rollout subject for money-moving flags | None, User IDs (personal data), Operator-cohort rollouts | Roles and Operator IDs only. Money-moving flags roll out by Operator cohort chosen at start, never per ride or per payment |
| Q-GS-8 | Whether `dispatch.session.max_duration_seconds` is also the Ride request expiry, and which document owns Part 13's open "Dispatch timeout" question (Part 13 Q24) | One shared key, or separate Ride and dispatch keys | One shared key, with Part 13 reading it through `ConfigProvider` |
| Q-GS-9 | Home of central rounding rules (Part 18 §7: "Define rounding rules centrally") | `financial.money.rounding_mode` here, or the financial core | The financial core owns rounding. This module only holds the key if the Wallet module adopts it |
| Q-GS-10 | Where rating scale, submission window and tags live | Settings here, or the Rating module | Rating module (domain-owned) |
| Q-GS-11 | Validation library for definitions (Zod or class-validator) | Same open decision as Part 22 (System Architecture) §4 and Part 23 (Authentication) spec Q-AU-1 | Follow the project decision. The `SettingValidator<T>` contract is neutral |
| Q-GS-12 | Delivery sequencing (**decided by ADR-012**). This module is P1, but Parts 14, 15 and 18 need configurable values earlier. Also who runs post-deploy deactivation of removed keys | Read-side `ConfigProvider` and definitions first, admin write API later | Read-side contract with seeded values must precede Part 14 implementation. Admin write API and flags can follow. Deactivation runs in a controlled post-deploy step |
| Q-GS-13 | Promotion of settings between environments | Manual re-entry, a signed export and import, or none | Manual governed change in each environment. No automatic copy |
| Q-GS-14 | Retention of `SettingChangeHistory` | Part of the audit-log retention decision in Part 27 (Security & GDPR) §28 | Follow that decision. History is never deleted by application code |
| Q-GS-15 | Whether a pre-existing Global Settings implementation exists in the codebase and must be migrated (Part 15 §23.3 item 10, Part 16 §29.1) | Reconcile, or replace | Reconcile. Do not create a second store. The implementation audit decides |

---

## 13. Final Architecture Rules

- Global Settings owns platform-wide runtime settings and feature flags. It does not own versioned business policies, retention periods, provider integration settings, infrastructure tuning or secrets.
- `PricingConfig` stays with Part 16. `DataRetentionPolicy` stays with Part 27 (Security & GDPR). Provider configuration stays with Part 34 (External API Integration).
- **Secrets, keys, tokens and credentials are never stored here.** They live in environment variables or key management.
- Definitions live in code and are the authority for existence, type, bounds, sensitivity, exposure and governance. The database holds values and history. No API can change a definition.
- Keys are lowercase, dotted, namespaced, carry unit suffixes, and are never renamed or deleted.
- Unapproved values are never hardcoded. A setting without an approved value is `UNSET`, and its consumers fail safe.
- Every write needs permission, a reason, an `expectedVersion`, and (for sensitive keys) step-up. Sensitive and pricing-linked changes follow maker-checker with separation of duties.
- Every change is audited in `SettingChangeHistory` and the audit logs in the same transaction.
- Optimistic locking prevents lost updates.
- Flags select between implemented, approved paths. They never bypass eligibility, authorization, idempotency, ledger, audit or refund-cap rules.
- A flag affecting a multi-step lifecycle is evaluated once at its start and the decision is pinned on the entity. Turning a flag off or killing it never aborts an in-flight lifecycle.
- A flag cannot be enabled before the code capabilities it needs are deployed (Part 21).
- Kill switches stop new initiations immediately. They never abort in-flight money movement.
- Redis is a cache, never the authority. PostgreSQL is the source of truth. Pub/Sub is an optimization and reconciliation provides the guarantee.
- Each key declares how it behaves when the cache and database are unreachable. Stale data is never assumed valid beyond an approved bound.
- Authorization data is never cached by or stored in this module.
- Public endpoints expose only `PUBLIC` and `AUTHENTICATED` settings and client-visible flags. Exposure is set in code, not at runtime.
- Events carry identifiers and versions, never values.
- Modules read configuration only through `ConfigProvider`, never from tables or Redis keys, and never keep a private copy of a default.
- Settings are per environment. There is no automatic cross-environment copy.

---

## 14. Related Backend Modules

This module integrates with:

- Basic Backend Setup (Part 1).
- Part 23 (Authentication, Users & RBAC Management).
- Part 24 (Admin & Super Admin Management).
- Driver Document Management (Part 5) and Notifications & Expiry Monitoring (Part 11).
- Ride Management (Part 13).
- Ride Matching & Dispatch (Part 14).
- Real-Time Location Tracking (Part 15).
- Fare Calculation & Pricing (Part 16).
- Payment Management (Part 17).
- Wallet & Transaction Management (Part 18).
- Driver Earnings & Payout (Part 19).
- Operator Revenue & Settlement (Part 20).
- Cancellation & Refund Management (Part 21).
- Part 28 (Notification Management).
- Part 30 (Rating & Review Management).
- Part 31 (Support & Dispute Management).
- Part 29 (Promo Code & Discount Management).
- Part 32 (Reporting & Analytics).
- Part 27 (Security & GDPR Management).
- Part 22 (System Architecture & Infrastructure).
- Part 33 (Background Jobs & Scheduler Management).
- Part 34 (External API Integration Management).

**Priority:** P1 – Platform Configuration and Runtime Control

**ADR Alignment (Phase 4).**

| Decision | Change in this document |
| --- | --- |
| ADR-006 | Single approval engine (§4.5, §6.2, §8.3) |
| ADR-012 | Seeded read-only `ConfigProvider` first (§1.4 row 21, Q-GS-12) |
| ADR-015 | Scope of `rides.in_progress_cancellation.enabled` (§3.7) |
