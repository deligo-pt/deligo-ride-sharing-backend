# Part 24 – Admin & Super Admin Management

## 1. Introduction & Architectural Scope

### 1.1 Purpose

The Admin & Super Admin Management module owns the **administrative governance layer** of the platform: the `AdminProfile` of every `ADMIN` and `SUPER_ADMIN` account, the preset permission bundles (`AdminRoleTemplate`) used to equip administrators, the complete **admin permission catalogue**, the **maker-checker (dual-control) approval workflow**, and the authoritative **`AdminAuditLog`**.

It is the single place that answers these questions for every administrative action on the platform:

1. Which administrator may perform this action, with which permission code, at which risk tier?
2. Does the action need a fresh step-up, and does it need a **second administrator** to approve it before it takes effect?
3. Who did what, to which resource, why, and under which approval, in a record nobody can edit afterwards?
4. Who may create, equip, suspend and remove administrators, and what keeps the platform from ever losing its last `SUPER_ADMIN`?
5. What does an administrator see first when they open the admin dashboard, without this module duplicating analytics?

Core responsibilities:

- `AdminProfile` (1:1 with a `User` that holds `ADMIN` or `SUPER_ADMIN`) and the governance of admin accounts on top of the identity lifecycle.
- `AdminRoleTemplate` and its assignment (Operations & Compliance, Driver Verifier, Support, Finance and similar bundles).
- The **Admin Permission Catalogue** with a risk tier, step-up scope and approval gate for every code.
- `MakerCheckerRequest` and the `MakerCheckerService` / `ApprovalGate` contracts used by Parts 17–21, Part 25 (Global Settings) and this module.
- `AdminAuditLog`, the `AdminAuditService` contract, its append-only rules, query APIs, archival hooks and its separation from `SecurityAuditLog` and `DataAccessLog`.
- Dashboard overview aggregation contracts (`/admin/dashboard/summary`), in coordination with Part 32 (Reporting & Analytics).

This module does not own credentials, sessions, MFA ceremonies, the `Permission` / `UserPermission` tables, security and data-access logs, platform settings, or any domain state machine (see 1.3).

### 1.2 Role Segregation

`ADMIN` and `SUPER_ADMIN` are **staff identities**. They are strictly segregated from every business role.

- An admin account holds exactly one of `ADMIN` or `SUPER_ADMIN`. It never holds `CUSTOMER`, `DRIVER`, `TVDE_OPERATOR` or `FLEET_MANAGER`, and the reverse (Part 23 (Authentication) §2.2 rule 3, enforced by Authentication under a row lock).
- Admin accounts are never created by public registration, by self-service role add (`POST /users/me/roles`) or by invitation redemption. The only creation paths are `UserLifecycleService.createAdminUser` (through this module) and the controlled bootstrap command (3.2).
- An administrator cannot book rides, drive, own an Operator or hold a wallet. A person who needs both a business role and an admin role has two `User` accounts. This is a deliberate exception to the "one person has one `User`" principle (Part 23 (Authentication) §14), and it follows from the isolation rule. The two accounts are never linked by this module.
- There is **no impersonation**. No document defines it, and an administrator never acts "as" a Customer, Driver or Operator. Support investigates through permission-scoped, masked read views (11.6).
- `SUPER_ADMIN` is not a bypass role. It passes layer 2 for any permission code (Part 23 (Authentication) §6.3), but it remains subject to step-up, to maker-checker, to audit and to the no-self-approval rule.
- Admin permissions are validated independently of the role (Part 22 (System Architecture) §13). The `ADMIN` role alone grants nothing.

| Aspect | `ADMIN` | `SUPER_ADMIN` |
|---|---|---|
| Authority | Only the permission codes explicitly granted (through templates and extras) | Platform-wide, implicit at layer 2 |
| Provisioned by | A `SUPER_ADMIN` | Controlled bootstrap, then another `SUPER_ADMIN` with a second `SUPER_ADMIN` approving (5.5) |
| Manages admin accounts | No. Admin accounts are managed only by `SUPER_ADMIN` (3.4 rule R1) | Yes |
| May be a maker | Yes, within granted codes | Yes |
| May be a checker | Only with the checker permission of the action type | Yes, for any action type, never for their own request |
| Sensitive codes | Step-up on every Tier 2 and Tier 3 action | Same. No exemption |
| Typical staff | Compliance reviewer, support agent, finance clerk | Platform owner, security lead |

### 1.3 Ownership Boundaries

| Concern | Owner | This module's role |
|---|---|---|
| `AdminProfile`, `AdminRoleTemplate`, `AdminTemplateAssignment`, `AdminIpAllowlistEntry` | **This module** | Defines and mutates |
| Admin permission catalogue metadata (area, tier, SUPER_ADMIN-only flag, gate) | **This module** | Defines. Codes are registered with Authentication |
| `MakerCheckerRequest`, `MakerCheckerService`, `ApprovalGate` | **This module** | Defines the model, state machine, separation-of-duties rules and executor contract |
| `AdminAuditLog`, `AdminAuditSeal`, `AdminAuditService` | **This module** | Defines schema, append-only rules, queries, archival and sealing |
| Admin dashboard summary route and the `DashboardSectionProvider` contract | **This module** | Aggregates. Sections are supplied by owning modules |
| `User`, credentials, `UserRoleBinding`, JWT, `UserAccountStatus`, four-layer `protect()` | Part 23 (Authentication, Users & RBAC) | Calls `UserLifecycleService`, `RoleBindingService`, `PermissionService` |
| `Permission`, `UserPermission` core tables and `StepUpScope` | Part 23 (Authentication) §6.6, §7.1, §4.8 | Registers codes. Writes grants only through `PermissionService.setAdminPermissions` |
| MFA ceremonies, `UserSession`, MFA enrolment endpoints | Part 27 (Security & GDPR) §24, Part 23 (Authentication) §4.8 | Reads enrolment state. Never stores factors |
| `SecurityAuditLog`, `DataAccessLog`, `SecurityIncident`, `PrivacyRequest` | Part 27 (Security & GDPR) §21, §23 | Writes through `SecurityAuditWriter`. Does not redefine tables |
| `SystemSetting`, `FeatureFlag`, `SettingChangeHistory` | Part 25 (Global Settings & Platform Configuration) | Provides the approval engine and `AdminAuditLog`. Reads thresholds through `ConfigProvider` |
| Operator approval (Part 2), document verification (Part 5), eligibility (Part 9), rides (Part 13), dispatch (Part 14), pricing (Part 16), payments (Part 17), wallets (Part 18), payouts (Part 19), settlements (Part 20), refunds (Part 21), support, promotions, ratings, notifications | Each domain module | Defines the admin **authority**: permission codes, tier, step-up scope, approval gate, audit events. The domain keeps every state transition and its own history |
| `AnalyticsEvent`, dashboards' analytical data, `ReportExport` | Part 32 (Reporting & Analytics) | Consumes aggregates through a read contract. Owns no analytics table |
| Notification delivery | Part 28 (Notification Management) | Calls its contract. Never delivers messages itself |

The rule behind the table: **this module says who may do an administrative action and under which control. The owning module says what the action does.**

### 1.4 Consistency Verification Against Existing Documents

Verified against the Roadmap, the Master Development Checklist, Parts 2, 13, 14, 16–21, Part 31 (Support & Dispute), Part 32 (Reporting & Analytics), Part 27 (Security & GDPR), Part 22 (System Architecture), Part 23 (Authentication, Users & RBAC), and Part 25 (Global Settings & Platform Configuration). Nothing in those files was modified. Where this specification differs from or extends them, the delta is listed so the owning document can be aligned later.

| # | Source | What the source says | How this spec treats it |
|---|---|---|---|
| 1 | Roadmap §6 Phase 1, §8 item 31, Checklist Phase 19 | Phase 1 (P0) lists "Admin & Super Admin Management — foundational capabilities" and "Admin audit logging". §8 lists Admin Management as P1. Checklist Phase 19 says "P0 / P1" | Split in 1.5. The module is P1. The foundations that other P0 work depends on are named and sequenced there |
| 2 | Roadmap §9.2 | `AdminAuditLog` is a proposed model with no fields | Defined here (6, 8.4). Part 25 (Global Settings) §9.3 and Part 26 (Customer Management) already point at this definition |
| 3 | Roadmap §10.6 | Lists audited operations: role changes, Operator approval, document verification, eligibility changes, ride intervention, payment adjustments, refund, payout and settlement approval, admin configuration changes | Mapped to the event catalogue in 6.2 |
| 4 | Roadmap §12, Part 13 §13.4 versus Parts 14, 17–21, Part 31 (Support), Part 28 (Notification), Part 29 (Promo), Part 30 (Rating), Part 25 (Global Settings) | Roadmap and Part 13 use `/api/v1/admin/...`. The others write `/admin/...` without the prefix | The global `/api/v1` prefix applies to all of them (as Part 23 (Authentication) §1.4 item 10 already decides). This module owns only `/api/v1/admin/accounts`, `permissions`, `role-templates`, `approvals`, `audit-logs`, `dashboard` |
| 5 | Part 27 (Security & GDPR) §24 | Defines `GET /admin/security/audit-logs` and `/admin/security/access-logs` | Stay with Part 27 (Security & GDPR) and serve `SecurityAuditLog` and `DataAccessLog`. `/admin/audit-logs` here serves `AdminAuditLog`. The similar names are deliberate and the resources are different (6.1) |
| 6 | Part 23 (Authentication) §6.6 | The admin permission seed is "illustrative minimum" | Completed in 4. Every code already registered by another spec is kept verbatim |
| 7 | Part 23 (Authentication) §6.7 | An `ADMIN` actor holding `admin:permission:manage` may change Admin permissions | This spec marks `admin:permission:manage` as `SUPER_ADMIN`-only and adds the no-escalation rule (4.5). **Authentication must confirm** (Q-AD-4) |
| 8 | Part 23 (Authentication) §8.2 | `GET/PUT /users/:userId/permissions`, `PATCH /users/:userId/status`, `POST /users/:userId/roles` already exist | The routes under `/admin/accounts` and `/admin/permissions` are the admin-facing surface and call the **same** contracts. There is never a second code path that writes `UserPermission` or `User.accountStatus` |
| 9 | Part 23 (Authentication) §8.4 | `createAdminUser(input)` takes no transaction handle and creates no profile | Proposed extension: it accepts `tx`, calls an `AdminProfileProvisioner` registered here, and returns in one transaction (3.2) |
| 10 | Part 23 (Authentication) §8.4 | `RoleProfileProvisioner.role` lists `CUSTOMER`, `DRIVER`, `TVDE_OPERATOR` | Extended with `ADMIN` and `SUPER_ADMIN`, callable only from `createAdminUser` and the bootstrap command |
| 11 | Part 23 (Authentication) §2.2 rule 3 | `ADMIN` and `SUPER_ADMIN` are mutually exclusive on one `User` | Promotion or demotion needs an atomic revoke-and-grant. Proposed contract `RoleBindingService.changeAdminTier` (3.5) |
| 12 | Part 23 (Authentication) §3.2 T3, T4 | T3 says the admin becomes `ACTIVE` only after password set **and** MFA enrolled. T4 says one verified contact activates | Resolved with `AdminOnboardingStatus` (3.1). `User` becomes `ACTIVE` at password set. Admin routes stay closed until MFA is enrolled |
| 13 | Part 23 (Authentication) §3.2 T5, T7, T10 | An `ADMIN` with `admin:user:suspend` may suspend a user. A `SUPER_ADMIN` target needs a `SUPER_ADMIN` actor | Tightened: admin accounts (both tiers) are managed only by `SUPER_ADMIN` (rule R1) |
| 14 | Part 23 (Authentication) §3.2 T8, §8.2 | Self-deactivation by the user | Not available to admin accounts (rule R5). **Part 23 (Authentication)'s `POST /users/me/deactivate` must reject admin accounts** |
| 15 | Part 23 (Authentication) §4.8, Part 25 (Global Settings) §4.4 | Eight `StepUpScope` values. Part 25 (Global Settings) proposes `PLATFORM_CONFIG_CHANGE` | This spec proposes three more: `PAYOUT_SETTLEMENT_APPROVAL`, `AUDIT_LOG_EXPORT` and `SENSITIVE_DATA_ACCESS` (11.2). Four proposals in total, none present in the current docs |
| 16 | Part 23 (Authentication) Q-AU-4 | First `SUPER_ADMIN` bootstrap and explicit grants for the most sensitive codes | Bootstrap and quorum-restoration command in 3.2. `SUPER_ADMIN` keeps implicit layer-2 authority and gets no exemption from maker-checker |
| 17 | Part 23 (Authentication) §6.8 | `requireStepUp(scope)` takes a fixed scope | Approval routes need the scope of the underlying action, which varies per request. Proposed `StepUpService.assert(ctx, scope)` for use inside services (9.7) |
| 18 | Part 27 (Security & GDPR) §21, §23.8 | `SecurityAuditLog` fields include IP address and user agent | `AdminAuditLog` stores neither (6.5). They stay in `SecurityAuditLog` and `UserSession`, joined by `correlationId` and `sessionId` |
| 19 | Part 27 (Security & GDPR) §16, §28 Q20 | Audit history is not removed on deactivation. The audit retention period is undecided | No purge job exists. Archival only (6.8). Retention is `UNSET` until decided (Q-AD-12) |
| 20 | Part 27 (Security & GDPR) §5 | MFA is "strongly considered mandatory" for `ADMIN` and `SUPER_ADMIN` | Mandatory here, adopting the Authentication default (Q-AU-3) |
| 21 | Part 25 (Global Settings) §4.5, §6.2 | `SettingChangeHistory` already doubles as the maker-checker request. It has its own endpoints, statuses and expiry job | Reconciled in 5.9: one approval engine. `SettingChangeHistory` keeps the payload and history and links to `MakerCheckerRequest`. **Part 25 (Global Settings) needs an alignment edit** |
| 22 | Part 25 (Global Settings) §2.3 | New namespaces require a change to its specification | An `admin` namespace and three `auth.session.admin_*` keys are proposed (1.6) |
| 23 | Part 31 (Support & Dispute) Q3 | "Will support agents have a separate role or use ADMIN permissions?" | Proposed: **`ADMIN` role plus the `SUPPORT_AGENT` template**. No seventh primary role (the Roadmap §2 says exactly six). Support's `assignedAgentId` and Rating's `assignedAdminId` should reference `AdminProfile.id` |
| 24 | Part 18 §16.3 and Q28, Part 19 §12, §25.2, Part 20 §14.1 and Q26, Part 21 §21.1 | Maker-checker and thresholds "require business confirmation" | Gates are defined, thresholds are `UNSET`, and an unset threshold **fails safe by requiring approval** (5.4) |
| 25 | Part 19 §12.1 | "Approval and payout execution must remain separate state transitions" | The executor's `onApproved` performs only the domain's approval transition. Money movement stays in the domain's own later step |
| 26 | Part 20 §14.1 | Approval is bound to the exact settlement snapshot. A material change invalidates it | `payloadHash` binding and the `SUBJECT_CHANGED` close reason (5.6) |
| 27 | Part 13 §11 | Ride history and the platform-wide audit log "serve related but distinct purposes. Avoid duplicating" | `AdminAuditLog` records administrative **interventions** only, not ordinary ride transitions |
| 28 | Part 9 | "Do not depend on a manually editable `isEligible` boolean" | No permission code that overrides eligibility exists in 4. Admins see blocking reasons only |
| 29 | Part 32 (Reporting) §19, §22.6, Q22 | Admin activity analytics for `SUPER_ADMIN`. `ReportExport`. Which reports need approval before export | Reporting reads `AdminAuditLog` only through a bounded aggregate contract (6.10). Audit export reuses `ReportExport` and is gated (5.5) |
| 30 | Part 32 (Reporting) §23, Roadmap §12 | Reporting uses `/analytics/...`. The Roadmap lists `/api/v1/reports` | Outside this module. The dashboard stays at `/admin/dashboard/summary` |
| 31 | Part 22 (System Architecture) §8.2, §10 | Redis key prefixes list only `cache:driver:` and `cache:operator:`. Event examples are PascalCase | `cache:admin:dashboard:` added as an extension (9.9). Dotted lowercase is used for events, as in the other specs |
| 32 | Part 28 (Notification) Q11 | Whether Admin may send bulk notifications | Code `admin:notification-campaign:manage` is Tier 2. Any gate is Notification's decision (Q-AD-17) |
| 33 | Part 4 addendum §4A.4, §4A.7 (ADR-009) | Defines Driver account status transitions D1–D16 and a reviewed profile-correction flow | `admin:driver:suspend` and `admin:driver:reactivate` are now active. `admin:driver:deactivate` and `admin:driver:profile-correct` are added (4.2). The audit entry types `driver.account.suspended` and `.reactivated` become `driver.account.status.changed` (6.2) |
| 34 | Part 4 registration status (ADR-008) | `REGISTRATION_SUBMITTED` to `REGISTRATION_COMPLETED` was undefined | An Admin approval with `admin:driver:registration-review` performs it (4.2). Added to the `DRIVER_VERIFIER` template |
| 35 | Part 13 §5.3, §5.4 (ADR-015) | Cancellation during `IN_PROGRESS` was "Pending Decision" | New action type `RIDE_EXCEPTIONAL_TERMINATION`, codes `admin:ride:terminate` and `admin:ride:terminate-approve` (4.2, 5.5). `admin:ride:cancel` is limited to Rides before `IN_PROGRESS` |
| 36 | Platform Event Catalogue (ADR-004) | Fixes the names of domain events | The types in 6.2 are **audit entry types**, not outbox events. They may reuse a domain event's name when they describe the same occurrence. They are not governed by the catalogue |

### 1.5 Priority and Phasing

The module's priority is **P1** (Roadmap §8, item 31). Some of its primitives are **foundations that P0 work cannot ship without** (Roadmap §6 Phase 1: "Admin audit logging", exit criterion "Sensitive administrative actions are audited"; Roadmap §5: auditing and security "must be implemented from the beginning, not postponed until the final phase"; Roadmap §7 note: some security tasks are P0 even when listed in the hardening phase).

| Primitive | Needed by | Priority | Sequencing rule |
|---|---|---|---|
| `AdminAuditLog` table, DB append-only guards, `AdminAuditService.record`, `AuditProjection` registry | Phase 1 (Authentication, Operator approval, document verification) and every later admin action | **P0, Phase 1** | Ships with Authentication. Nothing may perform a Tier 2 or Tier 3 admin action without it |
| Permission metadata registry (area, tier, `SA`) and startup validation of `admin:*` codes | Phase 1 (`registerPermissions`) | **P0, Phase 1** | Ships with `PermissionService` |
| `AdminProfile`, `AdminProfileProvisioner`, `createAdminUser` extension, bootstrap command, last-`SUPER_ADMIN` and `AdminAccessPolicy` guard | Phase 1 (admin accounts, Operator approval by Admin) | **P0, Phase 1** | Minimum admin surface: create, activate, suspend, deactivate, set permissions |
| `MakerCheckerRequest`, `MakerCheckerService`, `ApprovalGate` | Part 21 manual refund approval, Part 18 adjustments, Part 19 and Part 20 approvals | **P0 before Phase 4 financial operations go live** | **No gate, no go**: a Tier 3 action must not be enabled until the gate exists. It never falls back to a single approver |
| Role templates, template assignment | Admin onboarding at scale | P1 | Until then, extras are set directly |
| Audit query, export, integrity verification and archival APIs | Operations and compliance | P1 | The audit log fills from day one. The read APIs can follow |
| Dashboard summary | Roadmap Phase 7 | P1 | Providers register as their modules land |
| IP allowlist, dormancy review, audit sealing | Hardening | P1 / P2 | Optional until Q-AD-10 and Q-AD-12 are decided |

**Accepted (ADR-011).** The P0/P1 split above is the approved phasing. The Roadmap and the Master Development Checklist follow it.

**Bootstrap order (ADR-012).** The approval engine reads `admin.*` settings. Until the engine exists, the read-only `ConfigProvider` returns the seeded values for those keys. An unset threshold still fails safe by requiring approval (5.4).

### 1.6 Configuration Used by This Module

Values the docs leave undecided are read through `ConfigProvider` (Part 25 (Global Settings & Platform Configuration)). They are never hardcoded. Proposed keys (an `admin` namespace must be added to Part 25 (Global Settings) §2.3, and the three `auth.session.admin_*` keys to the `auth` namespace):

| Key | Type | Proposed status and value | Used in |
|---|---|---|---|
| `admin.approval.expiry_hours` | INTEGER | `PROVISIONAL`, 72 (matches the Part 25 (Global Settings) proposal for pending changes) | 5.2 |
| `admin.approval.wallet_adjustment.threshold` | MONEY | `UNSET` | 5.4 |
| `admin.approval.earning_adjustment.threshold` | MONEY | `UNSET` | 5.4 |
| `admin.approval.operator_financial_adjustment.threshold` | MONEY | `UNSET` | 5.4 |
| `admin.approval.refund.threshold` | MONEY | `UNSET` | 5.4 |
| `admin.approval.payout.threshold` | MONEY | `UNSET` | 5.4 |
| `admin.approval.settlement.threshold` | MONEY | `UNSET` | 5.4 |
| `admin.approval.sensitive_export.mode` | ENUM (`ALWAYS`, `NEVER`) | `UNSET` (fails safe to `ALWAYS`) | 5.4 |
| `admin.audit.online_retention_days` | INTEGER | `PROVISIONAL`, 365 (how long partitions stay in the primary database) | 6.8 |
| `admin.audit.retention_months` | INTEGER | `UNSET` (legal decision, Part 27 (Security & GDPR) §28 Q20) | 6.8, Q-AD-12 |
| `admin.audit.seal_interval_minutes` | INTEGER | `PROVISIONAL`, 60 | 6.4 |
| `admin.access.ip_allowlist_mode` | ENUM (`OFF`, `MONITOR`, `ENFORCE`) | `PROVISIONAL`, `OFF` | 11.4 |
| `admin.account.activation_link_ttl_hours` | INTEGER | `PROVISIONAL`, 48 | 3.2 |
| `admin.account.inactivity_review_days` | INTEGER | `UNSET` (no automatic action while unset) | 3.7 |
| `admin.dashboard.provider_timeout_ms` | INTEGER | `PROVISIONAL`, 800 | 7.4 |
| `admin.dashboard.cache_ttl_seconds` | INTEGER | `PROVISIONAL`, 30 | 7.4 |
| `auth.session.admin_idle_timeout_minutes` | INTEGER | `PROVISIONAL`, 15 | 11.3 |
| `auth.session.admin_absolute_lifetime_hours` | INTEGER | `PROVISIONAL`, 8 | 11.3 |
| `auth.session.admin_refresh_enabled` | BOOLEAN | `PROVISIONAL`, true. When false an admin session cannot be refreshed past the absolute lifetime | 11.3 |

Money-valued keys follow the Part 25 (Global Settings) money rule (storage format undecided, Part 22 (System Architecture) §6.3, Q-GS-4). A `PROVISIONAL` value is a proposal for the business to approve. An `UNSET` value makes the dependent behaviour fail safe and never falls back to an invented number.

**There is no setting or feature flag that disables the audit log or the maker-checker gate.** Thresholds can only decide whether a gate applies to an amount. They cannot switch the mechanism off (5.4).

---

## 2. Admin Account Model & Sub-Role Templates

### 2.1 Identity, Profile and Permissions

An administrator is represented by three records with three owners.

| Record | Owner | Holds |
|---|---|---|
| `User` + `UserRoleBinding` (`ADMIN` or `SUPER_ADMIN`) | Part 23 (Authentication) | Contact, credential, `UserAccountStatus`, role |
| `UserPermission` rows with `scopeType = PLATFORM` | Part 23 (Authentication) | The **enforced** permission grants |
| `AdminProfile` | This module | Display name, department, job title, onboarding status, creator and approval references, template assignments, extra permission codes |

Rules:

1. `AdminProfile.userId` is unique and immutable. `AdminProfile.id` is the identifier used by other modules for **assignment** (`assignedAgentId`, `assignedAdminId`). `User.id` is used for **actor attribution** (`actorUserId`, `requestedByUserId`, `decidedByUserId`). The two are never interchanged. This is the same resolution rule that Part 26 (Customer Management) §1.5 applies to `customerId`.
2. `AdminProfile` stores no contact data and no credential. The contact lives on `User`, so one change point exists and anonymization is simple.
3. `UserPermission` is the only source of enforcement. The profile holds the **desired** set (templates plus extras), and this module writes it through `PermissionService.setAdminPermissions` (replace semantics). It never reads the profile to authorize a request.
4. An `AdminProfile` exists for every admin `User` and is created in the same transaction as the `User` (3.2). An admin `User` without a profile is a defect, and the daily reconciliation in 3.7 reports it.
5. `SUPER_ADMIN` accounts have a profile and may hold template assignments for documentation of intent, but their authority is implicit. No template narrows a `SUPER_ADMIN`.

### 2.2 Departments

`AdminDepartment` is an organisational label. **No authorization decision reads it.**

```ts
enum AdminDepartment {
  OPERATIONS
  COMPLIANCE
  SUPPORT
  FINANCE
  SECURITY_PRIVACY
  PLATFORM_ADMINISTRATION
}
```

It is used for dashboard defaults, directory filters (`AdminDirectoryService.listAssignable`) and reporting. Changing it is a Tier 1 action.

### 2.3 Role Templates

An `AdminRoleTemplate` is a named, versioned bundle of admin permission codes. It is a convenience and a review aid. It is **not** a seventh role, and it is never read at request time (Roadmap §2: exactly six primary roles).

Semantics, all deliberate:

1. **Copy on assign.** Assigning a template to an admin computes the admin's desired permission set (union of the active templates plus `extraPermissionCodes`) and writes it through `setAdminPermissions`. The assignment records `appliedVersion`.
2. **Edits do not propagate silently.** Editing a template creates a new `version`. Admins keep their applied version until the template is explicitly re-applied (`POST /admin/role-templates/:code/apply`). A report lists admins whose `appliedVersion` is behind (drift, 3.7).
3. **Widening is governed.** A template edit or re-apply that adds a Tier 3 code, or adds any code to a template that is held by a Tier 3 holder, is an `ADMIN_ROLE_TEMPLATE_CHANGE` approval (5.5). Narrowing is direct, with step-up.
4. **Validity.** A template may only contain codes that are registered, active, `scopeType = PLATFORM` and **not** flagged `SA`. Violations return `ADMIN_TEMPLATE_PERMISSION_INVALID` or `ADMIN_TEMPLATE_SA_ONLY_CODE`.
5. **Union semantics.** An admin with two templates holds the union. Removing one template removes only the codes no other template or extra still supplies.
6. **System templates** (`isSystem = true`) are seeded by code, cannot be deleted or renamed, and may be edited only through the governed path. Custom templates are created by `SUPER_ADMIN`.
7. **Deactivation.** A deactivated template cannot be assigned. Existing assignments keep working until revoked.
8. **Static separation-of-duties advice.** The service computes `sodWarnings` for an admin who would hold both the maker and the checker code of the same action family (for example `admin:financial-adjustment:create` and `admin:financial-adjustment:approve`). Warnings are shown and audited. They do not block, because the runtime rule (5.3) already forbids approving one's own request (Q-AD-6).

### 2.4 Preset System Templates

The permission lists below are **proposals**, derived only from the capabilities each source document grants to Admin (Parts 2, 5, 13, 14, 17–21, Part 31 (Support), Part 32 (Reporting), Part 27 (Security & GDPR)). The business must confirm them (Q-AD-3). Codes are defined in 4. `view` codes that a bundle needs for the dashboard are included.

| Template code | Department | Purpose | Permission codes |
|---|---|---|---|
| `OPERATIONS_COMPLIANCE` | OPERATIONS / COMPLIANCE | Operator onboarding and compliance oversight (Part 2, Part 3, Part 5, Part 9) | `admin:user:view`, `admin:customer:view`, `admin:operator:view`, `admin:operator:review`, `admin:operator:request-info`, `admin:operator:approve`, `admin:operator:reject`, `admin:operator:suspend`, `admin:operator:reactivate`, `admin:operator:deactivate`, `admin:fleet-manager:view`, `admin:fleet-manager:suspend`, `admin:fleet-manager:reactivate`, `admin:driver:view`, `admin:driver-eligibility:view`, `admin:driver-document:view`, `admin:driver-document:download`, `admin:driver-document:verify`, `admin:vehicle:view`, `admin:vehicle-document:view`, `admin:vehicle-document:download`, `admin:vehicle-document:verify`, `admin:ride:view`, `admin:dispatch:view`, `admin:dashboard:view`, `admin:approval:view`, `admin:report:view` |
| `DRIVER_VERIFIER` | COMPLIANCE | Document verification only (Part 5, Part 11) | `admin:driver:view`, `admin:driver:registration-review`, `admin:driver:profile-correct`, `admin:driver-eligibility:view`, `admin:driver-document:view`, `admin:driver-document:download`, `admin:driver-document:verify`, `admin:vehicle:view`, `admin:vehicle-document:view`, `admin:vehicle-document:download`, `admin:vehicle-document:verify`, `admin:dashboard:view` |
| `SUPPORT_AGENT` | SUPPORT | First-line ticket handling. Cannot touch money (Part 31 (Support) §11, §28) | `admin:customer:view`, `admin:driver:view`, `admin:ride:view`, `admin:payment:view`, `admin:refund:view`, `admin:cancellation:view`, `admin:support-ticket:view`, `admin:support-ticket:update`, `admin:support-ticket:internal-note`, `admin:support-ticket:escalate`, `admin:support-ticket:resolve`, `admin:review:view`, `admin:dashboard:view` |
| `SUPPORT_SUPERVISOR` | SUPPORT | Assignment, escalation policy, moderation | Everything in `SUPPORT_AGENT`, plus `admin:support-ticket:assign`, `admin:support-ticket:close`, `admin:support-ticket:reopen`, `admin:support-category:manage`, `admin:support-report:view`, `admin:review:moderate`, `admin:no-show:review`, `admin:refund-dispute:resolve` |
| `FINANCE_ADMIN` | FINANCE | **Maker** side of financial operations. Cannot approve | `admin:payment:view`, `admin:payment-reconciliation:view`, `admin:wallet:view`, `admin:wallet-ledger:view`, `admin:wallet-reconciliation:view`, `admin:earning:view`, `admin:earning:hold`, `admin:payout:view`, `admin:payout:retry`, `admin:operator-finance:view`, `admin:settlement:view`, `admin:settlement:retry`, `admin:operator-hold:create`, `admin:refund:view`, `admin:refund:initiate`, `admin:cancellation:view`, `admin:financial-adjustment:create`, `admin:report:view`, `admin:dashboard:view`, `admin:approval:view` |
| `FINANCE_APPROVER` | FINANCE | **Checker** side. Reviews and approves. Cannot create | The read codes of `FINANCE_ADMIN`, plus `admin:financial-adjustment:approve`, `admin:refund:approve`, `admin:refund:reject`, `admin:payout:approve`, `admin:payout:reject`, `admin:earning:release`, `admin:operator-hold:release`, `admin:settlement:approve`, `admin:settlement:reject` |
| `SECURITY_PRIVACY_ADMIN` | SECURITY_PRIVACY | Privacy requests, incidents, security and audit review (Part 27 (Security & GDPR) §15, §20, §21) | `admin:user:view`, `admin:user:suspend`, `admin:user:reactivate`, `admin:session:revoke`, `admin:privacy-request:view`, `admin:privacy-request:process`, `admin:security-incident:view`, `admin:security-incident:manage`, `admin:security-audit-log:view`, `admin:data-access-log:view`, `admin:legal-document:manage`, `admin:audit-log:view`, `admin:audit-log:verify`, `admin:dashboard:view`, `admin:approval:view` |
| `PLATFORM_CONFIG_ADMIN` | PLATFORM_ADMINISTRATION | **Maker** for configuration (Part 25 (Global Settings) §4.3) | `admin:setting:view`, `admin:setting:update`, `admin:setting:update-sensitive`, `admin:feature-flag:view`, `admin:feature-flag:toggle`, `admin:feature-flag:kill-switch`, `admin:pricing-config:view`, `admin:dashboard:view`, `admin:approval:view` |

Notes:

- Approving configuration changes (`admin:setting:approve`) is in **no** template. It is granted individually as an extra (Part 25 (Global Settings) §4.3: "`SUPER_ADMIN` implicitly, `ADMIN` only through explicit grants").
- Hold releases (`admin:earning:release`, `admin:operator-hold:release`) are both requested and approved by holders of `FINANCE_APPROVER`, so two different people holding that bundle are needed (5.5).
- `FINANCE_ADMIN` and `FINANCE_APPROVER` are separate bundles on purpose. One person holding both is allowed but flagged (2.3 rule 8). The runtime rule still blocks self-approval.
- No template contains `admin:user:create-admin`, `admin:permission:manage`, `admin:role-template:manage`, `admin:account:change-tier`, `admin:ip-allowlist:manage` or `admin:audit-log:export`. These are `SA` codes.

### 2.5 Effective Permission Computation

```ts
desiredPermissions(admin) =
    union( activeAssignments.map(a => template(a.templateId).permissionCodes) )
  ∪ admin.extraPermissionCodes
```

- The result is checked against: registered and active, `PLATFORM` scope, not `SA` (for `ADMIN` accounts), and the **no-escalation rule** (4.5).
- The result is written with `PermissionService.setAdminPermissions({ userId, permissionCodes, actorUserId, reason })`.
- `GET /admin/accounts/:adminProfileId/effective-permissions` returns the enforced set read back from `PermissionService`, the desired set, and any difference (drift, 3.7).
- Changes made to `UserPermission` outside this module (for example by Authentication's own `PUT /users/:userId/permissions`) are detected from `rbac.permission.granted` and `rbac.permission.revoked` and reported as `admin.permissions.drift`. They are never overwritten silently.

---

## 3. Admin Account Lifecycle & Governance

### 3.1 Effective Account State

An admin account has **no status of its own** that duplicates `UserAccountStatus`. The authoritative gate is `User.accountStatus` (Part 23 (Authentication) §3). This module adds one governance field.

```ts
enum AdminOnboardingStatus {
  INVITED        // account created, activation link not yet redeemed
  MFA_PENDING    // password set, User ACTIVE, no MFA factor enrolled yet
  ACTIVATED      // at least one MFA factor enrolled
}
```

| `User.accountStatus` | `onboardingStatus` | May reach admin routes? | Notes |
|---|---|---|---|
| `PENDING_VERIFICATION` | `INVITED` | No | Only the activation endpoints (Part 23 (Authentication) §5, §8.1) |
| `ACTIVE` | `MFA_PENDING` | No | Receives a limited `mfaEnrollmentToken` accepted only by the Part 27 (Security & GDPR) enrolment endpoints (Part 23 (Authentication) §4.8) |
| `ACTIVE` | `ACTIVATED` | **Yes**, subject to the access policy (11.1) | |
| `SUSPENDED` | any | No | Layer 1 denies. Sessions revoked |
| `DEACTIVATED` | any | No | Layer 1 denies |
| `DELETED_ANONYMIZED` | any | No | Terminal |

`onboardingStatus` is a **mirror** driven by `user.status.changed` and `auth.mfa.changed`. It is never the authority: `AdminAccessPolicy` re-reads MFA enrolment from Authentication per request (11.1). If all factors are removed or reset, the status returns to `MFA_PENDING` and admin routes close again.

### 3.2 Creation by a `SUPER_ADMIN`

1. A `SUPER_ADMIN` calls `POST /admin/accounts` with `{ email, role, displayName, department, templateCodes, extraPermissionCodes?, reason }`. Required: permission `admin:user:create-admin`, step-up `ADMIN_PERMISSION_CHANGE`. Admin accounts are created **by `SUPER_ADMIN` only** (Part 23 (Authentication) §2.1).
2. Validation: the actor holds the permission, the e-mail is not in use (Authentication's uniform handling still applies to the response), every template exists, is active and holds no `SA` code (for `role = ADMIN`), `extraPermissionCodes` pass the no-escalation rule, and a `reason` is present.
3. **If `role = ADMIN`:** execute immediately (step 5). **If `role = SUPER_ADMIN`:** submit a `MakerCheckerRequest` of type `ADMIN_SUPER_ADMIN_CREATE` and return `202`. A second `SUPER_ADMIN` must approve (5.5). If no eligible second `SUPER_ADMIN` exists, return `ADMIN_APPROVER_UNAVAILABLE`.
4. On approval the executor runs step 5 in the checker's transaction.
5. **One transaction**:
   1. `UserLifecycleService.createAdminUser(tx, …)` creates the `User` (`PENDING_VERIFICATION`) and the role binding. It calls the registered `AdminProfileProvisioner`, which inserts `AdminProfile` (`onboardingStatus = INVITED`) with `INSERT … ON CONFLICT ("userId") DO NOTHING`.
   2. Template assignments are inserted. For `ADMIN`, `PermissionService.setAdminPermissions` writes the grants.
   3. `AdminAuditLog` entry (`admin.account.created`) and, because it is a security-relevant change, a `SecurityAuditLog` entry.
   4. Outbox event `admin.account.created`.
6. After commit, Authentication issues the **activation link** through Notification (TTL `admin.account.activation_link_ttl_hours`). The creator never sees or sets a password. The link leads to password setup, then to MFA enrolment (Part 23 (Authentication) §4.8).
7. `AdminProfile.onboardingStatus` moves to `MFA_PENDING` when the `User` becomes `ACTIVE`, and to `ACTIVATED` when the first factor is enrolled. Event `admin.account.activated` is emitted at that point.

**Bootstrap and quorum restoration.** The first `SUPER_ADMIN` cannot be created through the API because no approver exists. A one-time controlled command (Part 23 (Authentication) Q-AU-4) creates it. This spec adds:

- The command must also create the `AdminProfile` (through the provisioner). A bootstrapped account without a profile is a defect.
- The command may be used again **only while fewer than two eligible `SUPER_ADMIN` accounts exist** (eligible = `ACTIVE`, `ACTIVATED`). It exists to restore the quorum that maker-checker needs.
- It requires production access control (Part 22 (System Architecture) §25: "Production access must be controlled and audited"), a mandatory `--reason`, and writes an `AdminAuditLog` entry with `actorType = SYSTEM`, `severity = CRITICAL`, and a deployment identity string that contains no personal data.
- It never sets a password. The new account follows the same activation link and MFA enrolment.
- The proposal is to run bootstrap twice at go-live so that two `SUPER_ADMIN` accounts exist before any financial feature is enabled (Q-AD-1).

### 3.3 Profile Updates

| Change | Actor | Control |
|---|---|---|
| Own `displayName` | The admin (`PATCH /admin/accounts/me`) | Tier 1. Audited |
| Another admin's `displayName`, `department`, `jobTitle` | `SUPER_ADMIN` with `admin:account:update` | Tier 1. Audited with before and after of non-personal fields only |
| Template assignment or revocation | `SUPER_ADMIN` | Tier 2. Step-up `ADMIN_PERMISSION_CHANGE`. Maker-checker when the net change widens Tier 3 codes (5.5) |
| Extra permission codes | `SUPER_ADMIN` | Same as template assignment |
| E-mail or phone | Authentication (`EMAIL_CHANGE`, `PHONE_CHANGE`, needs step-up) | Not changed here. This module reacts to `user.contact.changed` only for audit |

### 3.4 Governance Rules for Admin Accounts

| Rule | Statement |
|---|---|
| **R1** | Admin accounts of both tiers are suspended, reactivated, deactivated, equipped and de-equipped **only by a `SUPER_ADMIN`**. An `ADMIN` with `admin:user:suspend` manages non-admin users only. Authentication's `changeStatus` must reject an admin target whose actor is not a `SUPER_ADMIN` |
| **R2** | No actor may suspend, deactivate, demote, re-equip, MFA-reset or approve a request that benefits **their own** account (`ADMIN_SELF_ACTION_FORBIDDEN`, Authentication `USER_SELF_ACTION_FORBIDDEN`, `RBAC_SELF_GRANT_FORBIDDEN`) |
| **R3** | At least one `ACTIVE` `SUPER_ADMIN` always exists (Authentication `USER_LAST_SUPER_ADMIN`). This spec adds a second line: see 3.6 |
| **R4** | Every Tier 2 or Tier 3 admin account action requires a reason (3–500 characters, no personal data), a fresh step-up and an `AdminAuditLog` entry in the same transaction |
| **R5** | Admin accounts cannot self-deactivate. Leaving the organisation is an administrative event handled by a `SUPER_ADMIN` (3.8) |
| **R6** | Protective actions are immediate. Privilege-restoring or privilege-widening actions are dual-controlled (the principle also used by the Part 25 (Global Settings) kill switch) |

### 3.5 Lifecycle Transitions

| # | Transition | Actor | Control | Notes |
|---|---|---|---|---|
| A1 | none → `ADMIN` (`INVITED`) | `SUPER_ADMIN` | Step-up `ADMIN_PERMISSION_CHANGE`. Direct | 3.2 |
| A2 | none → `SUPER_ADMIN` (`INVITED`) | `SUPER_ADMIN` | Maker-checker `ADMIN_SUPER_ADMIN_CREATE`, checker is a second `SUPER_ADMIN` | 3.2 |
| A3 | `INVITED` → `MFA_PENDING` → `ACTIVATED` | The admin | MFA enrolment owned by Part 27 (Security & GDPR) | Driven by events |
| A4 | `ACTIVE` → `SUSPENDED` (`ADMIN` target) | `SUPER_ADMIN` | Step-up `PRIVILEGED_ACCOUNT_DEACTIVATION`. Direct | Reason required. Sessions revoked (Part 23 (Authentication) T5) |
| A5 | `ACTIVE` → `SUSPENDED` (`SUPER_ADMIN` target), **emergency** | A different `SUPER_ADMIN` | Step-up `PRIVILEGED_ACCOUNT_DEACTIVATION`. **Direct, no checker**, so a compromised account can be contained at once | Severity `CRITICAL`. Event `admin.account.suspended` with `emergency = true`. Notifies all other `SUPER_ADMIN` accounts. Blocked by the last-`SUPER_ADMIN` rule |
| A6 | `SUSPENDED` → `ACTIVE` (`ADMIN` target) | `SUPER_ADMIN` | Step-up `ADMIN_PERMISSION_CHANGE`. Direct | Reason required. No sessions are restored. MFA must still be enrolled |
| A7 | `SUSPENDED` → `ACTIVE` (`SUPER_ADMIN` target) | `SUPER_ADMIN` | Maker-checker `ADMIN_SUPER_ADMIN_REACTIVATE` | Privilege-restoring, so dual control |
| A8 | `ACTIVE` or `SUSPENDED` → `DEACTIVATED` (`ADMIN` target) | `SUPER_ADMIN` | Step-up `PRIVILEGED_ACCOUNT_DEACTIVATION`. Direct | Offboarding (3.8) |
| A9 | `ACTIVE` or `SUSPENDED` → `DEACTIVATED` (`SUPER_ADMIN` target) | `SUPER_ADMIN` | Maker-checker `ADMIN_SUPER_ADMIN_DEACTIVATE` | Last-`SUPER_ADMIN` rule applies at submission and again at approval |
| A10 | `DEACTIVATED` → `ACTIVE` | `SUPER_ADMIN` (Part 23 (Authentication) T9: an administrator may reactivate only what an administrator deactivated) | As A6 or A7 by target tier | Fresh verification of a contact (Part 23 (Authentication) T9) |
| A11 | Tier change `ADMIN` ↔ `SUPER_ADMIN` | `SUPER_ADMIN` | Maker-checker `ADMIN_TIER_CHANGE` | Atomic swap through `RoleBindingService.changeAdminTier(tx, …)` (proposed). Demotion also re-applies the template permissions. Promotion clears the explicit grants as redundant but keeps the profile assignments |
| A12 | `ACTIVE`, `SUSPENDED`, `DEACTIVATED` → `DELETED_ANONYMIZED` | System, after an approved erasure request | Part 23 (Authentication) §3.5 handshake. Blocked while the account holds pending approvals (3.8) | `AdminProfile` is anonymized (11.7) |

All transitions go through `UserLifecycleService.changeStatus` with `expectedVersion`. This module never writes `User.accountStatus` directly. Forbidden transitions return Authentication's `USER_STATUS_TRANSITION_INVALID`.

### 3.6 Last `SUPER_ADMIN` Protection and Quorum

Authentication enforces the hard floor: the count of `ACTIVE` `SUPER_ADMIN` accounts never drops below one (`USER_LAST_SUPER_ADMIN`), under concurrency, by locking all active `SUPER_ADMIN` bindings in a fixed order (Part 23 (Authentication) §11.3). This module adds the **operational quorum** that maker-checker needs.

1. Operations that reduce the eligible `SUPER_ADMIN` count: A5, A9, A11 (demotion) and A12 (erasure), plus loss of MFA enrolment. Each re-counts inside the locked transaction. The check runs **again at approval time** for maker-checker types, not only at submission.
2. The eligible count counts only accounts that are `ACTIVE`, `ACTIVATED`, and not the actor or subject of the operation being checked.
3. When fewer than **two** eligible `SUPER_ADMIN` accounts exist, the module emits `admin.quorum.low` (a signal for Part 27 (Security & GDPR) §22, shown on the dashboard in 7.3). Maker-checker requests that need a `SUPER_ADMIN` checker return `ADMIN_APPROVER_UNAVAILABLE`. There is **no fallback in which an administrator approves their own request**.
4. Quorum is restored by the bootstrap command (3.2), not by the API.
5. Demoting or suspending the second-to-last `SUPER_ADMIN` is allowed, but the response carries `quorumWarning = true` and the event is `CRITICAL`.

### 3.7 Mandatory MFA, Dormancy and Reconciliation

- **MFA is mandatory** for `ADMIN` and `SUPER_ADMIN` (Part 27 (Security & GDPR) §5, Part 23 (Authentication) Q-AU-3). Allowed methods are TOTP and WebAuthn/passkeys. SMS OTP is never the only method.
- **MFA reset** of another admin is the most dangerous account-takeover path, so it is a maker-checker action (`ADMIN_MFA_RESET`) performed by a `SUPER_ADMIN`, never self-service, via `POST /admin/accounts/:adminProfileId/mfa-reset`. The reset itself is executed by a Part 27 (Security & GDPR) contract (`MfaAdminService.reset`, proposed). The reset returns the account to `MFA_PENDING`, revokes all sessions and notifies the owner at their registered contact.
- **Dormancy.** When `admin.account.inactivity_review_days` is set, the job `admin.account.review.dormant` flags admin accounts with no login for that period (from `User.lastLoginAt`) and emits `admin.account.dormant`. It **never suspends automatically** (Q-AD-11). While the setting is `UNSET`, the job does nothing.
- **Reconciliation.** The same daily job reports: an admin `User` without an `AdminProfile`, an `AdminProfile` whose `User` lost the admin role, permission drift (2.5), template drift (`appliedVersion` behind), and admins holding both a maker and a checker bundle.

### 3.8 Offboarding

When an admin is deactivated (A8, A9), the following happen in order.

1. Authentication revokes all sessions and refresh families (Part 23 (Authentication) T8, T10).
2. `PermissionService.setAdminPermissions` is called with an empty set. Rows are revoked with `revokedAt`, not deleted.
3. Pending `MakerCheckerRequest` rows where the admin is the **maker** move to `CANCELLED` with `closeReason = MAKER_DEACTIVATED`. Requests where the admin is a potential checker are untouched.
4. The event `admin.account.deactivated` is emitted. Support and Rating consume it to reassign `assignedAgentId` and `assignedAdminId`. This module never writes to those tables.
5. The `AdminProfile` and every `AdminAuditLog` row are **retained**. Part 27 (Security & GDPR) §16: audit history is not removed because an account is deactivated.
6. For erasure (A12), `AdminProfile` is anonymized by the `ErasureBlockerProvider` / acknowledgement flow of Part 23 (Authentication) §3.5. The provider reports the blocker `PENDING_APPROVALS` while the admin is the maker or checker of a `PENDING` request.

---

## 4. Comprehensive Admin Permission Catalogue

### 4.1 Conventions

- Format: `<domain>:<resource>:<action>`, lowercase, hyphenated words, three segments (Part 23 (Authentication) §6.6). For every code in this catalogue the `domain` is **`admin`** and the scope is `PLATFORM`. Fleet Manager codes (`fleet:*`, scope `OPERATOR`) belong to Part 3 and are not part of this catalogue.
- The **Area** headings below (Users, Customers, Rides and so on) group codes for the admin UI and for templates. They are not part of the code.
- `resource` is a noun from the owning module. `action` is a verb (`view`, `create`, `update`, `manage`, `approve`, `reject`, `suspend`, `reactivate`, `deactivate`, `verify`, `download`, `release`, and similar). Wildcards are never stored (Part 23 (Authentication) §6.6).
- Codes registered by another specification are marked **EXT** in the Basis column and are kept verbatim. Codes proposed by this specification are marked **NEW**.
- Codes are never deleted. They are deactivated (`isActive = false`), so history stays valid.

**Tiers** classify the risk of the *action*, not of the person.

| Tier | Meaning | Controls applied |
|---|---|---|
| **T1** Routine | Reads of non-personal operational data and low-impact changes | Layer 2 permission. State changes write `AdminAuditLog`. `Permission.isSensitive = false` |
| **T2** Sensitive | Personal data reads, irreversible or customer-visible changes, privileged lifecycle changes | T1 plus `Permission.isSensitive = true` (so step-up with the named scope), a mandatory `reason`, `severity = NOTICE` or higher. A `DAL` mark means a `DataAccessLog` entry is also written |
| **T3** Critical | Money movement, authority changes, irreversible platform-level changes | T2 plus an **approval gate** (5.4): maker-checker applies when the gate mode says so. `severity = HIGH` |

**Marks in the Gate and Scope column:** `SA` = `SUPER_ADMIN`-only (never grantable to an `ADMIN`, never in a template). `DAL` = `DataAccessLog` entry. A named `MC:` type is the maker-checker action type in 5.5. Step-up scope abbreviations are in the legend that follows.

| Abbreviation | `StepUpScope` | Origin |
|---|---|---|
| `ASC` | `ACCOUNT_SECURITY_CHANGE` | Part 23 (Authentication) §4.8 |
| `SPU` | `SENSITIVE_PROFILE_UPDATE` | Part 23 (Authentication) §4.8 |
| `HVR` | `HIGH_VALUE_REFUND_APPROVAL` | Part 23 (Authentication) §4.8 |
| `FA` | `FINANCIAL_ADJUSTMENT` | Part 23 (Authentication) §4.8 |
| `GPC` | `GLOBAL_PRICING_CONFIG_CHANGE` | Part 23 (Authentication) §4.8 |
| `APC` | `ADMIN_PERMISSION_CHANGE` | Part 23 (Authentication) §4.8 |
| `PAD` | `PRIVILEGED_ACCOUNT_DEACTIVATION` | Part 23 (Authentication) §4.8 |
| `PCC` | `PLATFORM_CONFIG_CHANGE` | Proposed by Part 25 (Global Settings) §4.4 |
| `PSA` | `PAYOUT_SETTLEMENT_APPROVAL` | **Proposed here** (11.2) |
| `ALE` | `AUDIT_LOG_EXPORT` | **Proposed here** (11.2) |
| `SDA` | `SENSITIVE_DATA_ACCESS` | **Proposed here** (11.2). Closes a gap: Part 26 (Customer Management) (`admin:customer:view-pii`) and Part 25 (Global Settings) (`admin:setting:view-confidential`) already mark read codes as sensitive, but no scope exists for reads |

### 4.2 The Catalogue

Existing spec bases: **Auth** = Part 23 (Authentication) §6.6, **Cust** = Part 26 (Customer Management) §9, **GS** = Part 25 (Global Settings) §4.3.

Coverage of the requested areas: Users (Users and Roles), Customers, Operators and Fleet Managers (one table), Drivers, Documents and Vehicles (one table), Rides and Dispatch (one table), Pricing, Payments, Wallets and Refunds (one table), Payouts and Settlements (one table), Support and Promos (with Reviews and Communication), Privacy and Security, Settings, Admin Management, plus Reports. Each code carries its own resource name, so the grouping never affects enforcement.

#### Users and Roles

| Code | Purpose | Tier | Gate / Scope | Basis |
|---|---|---|---|---|
| `admin:user:view` | Search and read `User` identity summaries (masked contacts) | T1 | | EXT Auth |
| `admin:user:view-pii` | Unmask contact values of a `User` | T2 | SDA, DAL | NEW. Part 23 (Authentication) §10.6 requires a "dedicated sensitive-read permission" without naming it |
| `admin:user:suspend` | Suspend a **non-admin** user (Part 23 (Authentication) T5, T6) | T1 | | EXT Auth. Limited to non-admin targets by rule R1 |
| `admin:user:reactivate` | Reactivate a non-admin user (T7) | T1 | | EXT Auth |
| `admin:user:deactivate` | Deactivate a non-admin user (T8, T10) | T2 | PAD | EXT Auth |
| `admin:user-role:manage` | Grant or revoke a non-admin role on a user | T2 | APC | EXT Auth |
| `admin:session:revoke` | Force logout of a user's sessions | T2 | ASC | NEW. Part 27 (Security & GDPR) §6 "Session revocation" |

#### Customers

| Code | Purpose | Tier | Gate / Scope | Basis |
|---|---|---|---|---|
| `admin:customer:view` | Search and read Customer profiles (masked) | T1 | | EXT Cust |
| `admin:customer:view-pii` | Read unmasked Customer data | T2 | SDA, DAL | EXT Cust |
| `admin:customer:suspend` | Suspend a Customer (Part 26 (Customer) §3) | T2 | `ASC` | EXT Cust. The scope is assigned here (Part 26 (Customer Management) names none) |
| `admin:customer:reactivate` | Reactivate a Customer | T1 | | EXT Cust |
| `admin:customer:deactivate` | Deactivate a Customer | T2 | `ASC` | EXT Cust. The scope is assigned here |

#### Operators and Fleet Managers

| Code | Purpose | Tier | Gate / Scope | Basis |
|---|---|---|---|---|
| `admin:operator:view` | Read Operator records and status | T1 | | NEW. Part 2 |
| `admin:operator:review` | Open an Operator submission for review | T1 | | EXT Auth |
| `admin:operator:request-info` | Request more information or documents | T1 | | NEW. Part 2 task 11 |
| `admin:operator:approve` | Approve an Operator | T2 | `SPU` | EXT Auth (not flagged there). Raised to T2: it grants the right to run a fleet (Part 2) |
| `admin:operator:reject` | Reject an Operator | T1 | | EXT Auth |
| `admin:operator:suspend` | Suspend an Operator | T2 | `ASC` | EXT Auth. Affects every associated Driver and Vehicle (Part 2) |
| `admin:operator:reactivate` | Reactivate a suspended Operator | T2 | `ASC` | NEW. Part 2 |
| `admin:operator:deactivate` | Deactivate an Operator | T2 | `ASC` | NEW. Part 2 task 13 |
| `admin:fleet-manager:view` | Read Fleet Manager memberships | T1 | | NEW. Part 3 |
| `admin:fleet-manager:suspend` | Suspend a Fleet Manager membership | T1 | | NEW. Part 3 status list |
| `admin:fleet-manager:reactivate` | Reactivate a Fleet Manager membership | T1 | | NEW. Part 3 |

#### Drivers, Documents and Vehicles

| Code | Purpose | Tier | Gate / Scope | Basis |
|---|---|---|---|---|
| `admin:driver:view` | Read Driver profiles and statuses | T1 | | NEW. Roadmap Phase 7 |
| `admin:driver:suspend` | Suspend a Driver account (transitions D3 and D5 in Part 4 addendum §4A.4) | T2 | `ASC` | NEW. Active: the Driver account status is defined by the Part 4 addendum (ADR-009) |
| `admin:driver:reactivate` | Reactivate a Driver (D4, D5, D12) | T1 | | NEW. Same dependency (ADR-009) |
| `admin:driver:deactivate` | Deactivate a Driver account (D10). Refused while the Driver has an active ride | T2 | `ASC` | NEW. Part 4 addendum §4A.4 (ADR-009) |
| `admin:driver:profile-correct` | Decide a correction request for a locked Driver profile field (Part 4 addendum §4A.7) | T2 | `SPU` | NEW. Part 4 addendum §4A.7 (ADR-009) |
| `admin:driver:registration-review` | Approve or reject a submitted Driver registration. Approval moves `REGISTRATION_SUBMITTED` to `REGISTRATION_COMPLETED` | T2 | `SPU` | NEW. ADR-008. Tier and scope follow `admin:operator:approve` and are a proposal |
| `admin:association:suspend` | Force-suspend a Driver and Operator association | T2 | `ASC` | NEW. Part 6 |
| `admin:association:terminate` | Force-terminate a Driver and Operator association | T2 | `ASC` | NEW. Part 6 |
| `admin:driver-eligibility:view` | Read eligibility and blocking reasons (Part 10) | T1 | | NEW. There is **no** eligibility override code, by design (Part 9) |
| `admin:driver-document:view` | Read document metadata and verification status | T1 | | NEW. Part 5 |
| `admin:driver-document:download` | Open the private document file | T2 | SDA, DAL | NEW. Part 27 (Security & GDPR) §18, §21 "Document download" |
| `admin:driver-document:verify` | Approve, reject or request resubmission of a Driver document | T1 | | EXT Auth |
| `admin:vehicle:view` | Read Vehicle records (monitoring) | T1 | | NEW. Roadmap Phase 7 |
| `admin:vehicle-document:view` | Read Vehicle document metadata | T1 | | NEW. Part 7 |
| `admin:vehicle-document:download` | Open the private Vehicle document file | T2 | SDA, DAL | NEW |
| `admin:vehicle-document:verify` | Verify a Vehicle document | T1 | | NEW. Part 7 |

#### Rides and Dispatch

| Code | Purpose | Tier | Gate / Scope | Basis |
|---|---|---|---|---|
| `admin:ride:view` | Search and read Rides and their history | T1 | | NEW. Part 13 §13.4 |
| `admin:ride:cancel` | Administrative cancellation of a Ride **before** `IN_PROGRESS` (reason and internal note required) | T2 | `ASC` | NEW. Part 13 §9.3, Part 21 §4.3 |
| `admin:ride:terminate` | Request an exceptional force-cancel or force-complete of an `IN_PROGRESS` Ride (maker) | T3 | `ASC`, `MC: RIDE_EXCEPTIONAL_TERMINATION` | NEW. ADR-015, Part 13 §5.3 |
| `admin:ride:terminate-approve` | Approve or reject that request (checker) | T3 | `ASC` | NEW. ADR-015 |
| `admin:dispatch:view` | Read dispatch sessions and attempt history | T1 | | NEW. Part 14 |
| `admin:dispatch:retry` | Retry dispatch for a Ride | T1 | | NEW. Part 14 |
| `admin:dispatch:stop` | Stop dispatch only (not the Ride) | T2 | `ASC` | NEW. Part 14 |
| `admin:dispatch:reassign` | Reassign a Ride before pickup | T2 | `ASC` | NEW. Part 14 §9 "Admin intervention" |

#### Pricing

| Code | Purpose | Tier | Gate / Scope | Basis |
|---|---|---|---|---|
| `admin:pricing-config:view` | Read pricing configurations and history | T1 | | NEW. Part 16 §18.1 |
| `admin:pricing-config:manage` | Create and edit draft pricing configurations | T3 | GPC | EXT Auth |
| `admin:pricing-config:approve` | Approve pricing activation | T3 | GPC, MC: `PRICING_CONFIG_ACTIVATION` | NEW. Gate proposed (Q-AD-8) |
| `admin:fare-adjustment:create` | Apply an authorized fare adjustment to a Ride | T2 | `FA` | NEW. Part 16 §21.5 |

#### Payments, Wallets and Refunds

| Code | Purpose | Tier | Gate / Scope | Basis |
|---|---|---|---|---|
| `admin:payment:view` | Read payments and payment history | T1 | | NEW. Part 17 §17.3 |
| `admin:payment-reconciliation:view` | Read reconciliation results and discrepancies | T1 | | NEW. Part 17 |
| `admin:wallet:view` | Read wallets (permitted) | T1 | | NEW. Part 18 §19.5 |
| `admin:wallet-ledger:view` | Read ledger transactions | T1 | | NEW. Part 18 |
| `admin:wallet-reconciliation:view` | Read wallet reconciliation | T1 | | NEW. Part 18 |
| `admin:financial-adjustment:create` | Request a manual wallet, earning or Operator adjustment | T3 | FA, MC: `WALLET_MANUAL_ADJUSTMENT`, `EARNING_MANUAL_ADJUSTMENT`, `OPERATOR_FINANCIAL_ADJUSTMENT` | EXT Auth |
| `admin:financial-adjustment:approve` | Approve a manual adjustment | T3 | FA | NEW. Part 18 §16.3 |
| `admin:cancellation:view` | Read cancellations and no-shows | T1 | | NEW. Part 21 §13.3 |
| `admin:no-show:review` | Review a no-show report | T1 | | NEW. Part 21 |
| `admin:refund:view` | Read refunds | T1 | | NEW. Part 21 |
| `admin:refund:initiate` | Initiate a refund without a Customer request | T3 | HVR, MC: `REFUND_APPROVAL` | NEW. Part 17 §17.3, Part 21 §13.3 |
| `admin:refund:approve` | Approve a refund | T3 | HVR, MC: `REFUND_APPROVAL` | EXT Auth ("yes above the high-value threshold") |
| `admin:refund:reject` | Reject a refund | T2 | `FA` | NEW. Part 21 §21 |
| `admin:refund-dispute:resolve` | Resolve a refund dispute | T2 | `FA` | NEW. Part 21 §13.3 |

#### Payouts and Settlements

| Code | Purpose | Tier | Gate / Scope | Basis |
|---|---|---|---|---|
| `admin:earning:view` | Read Driver earnings | T1 | | NEW. Part 19 §18 |
| `admin:earning:hold` | Place earnings on hold (protective) | T2 | `FA` | NEW. Part 19 §18 |
| `admin:earning:release` | Release held earnings | T3 | PSA, MC: `FINANCIAL_HOLD_RELEASE` | NEW. Part 19 §18 |
| `admin:payout:view` | Read payouts | T1 | | NEW. Part 19 |
| `admin:payout:approve` | Approve a payout request | T3 | PSA, MC: `PAYOUT_APPROVAL` | NEW. Part 19 §12 |
| `admin:payout:reject` | Reject a payout request | T2 | PSA | NEW. Part 19 |
| `admin:payout:retry` | Retry a failed payout through its idempotent instruction | T2 | PSA | NEW. Part 19 §18 |
| `admin:payout:override` | Exceptional payout adjustment or forced operation | T3 | PSA, MC: `PAYOUT_OVERRIDE` | NEW. Part 19 §12.1, §3.5 |
| `admin:operator-finance:view` | Read Operator revenue and finance records | T1 | | NEW. Part 20 §21.3 |
| `admin:settlement:view` | Read settlements | T1 | | NEW. Part 20 |
| `admin:settlement:approve` | Approve a settlement bound to its snapshot | T3 | PSA, MC: `SETTLEMENT_APPROVAL` | NEW. Part 20 §14 |
| `admin:settlement:reject` | Reject a settlement | T2 | PSA | NEW. Part 20 |
| `admin:settlement:retry` | Retry a failed settlement through its idempotent instruction | T2 | PSA | NEW. Part 20 §21.3 |
| `admin:operator-hold:create` | Place an Operator financial hold | T2 | `FA` | NEW. Part 20 §21.3 |
| `admin:operator-hold:release` | Release an Operator financial hold | T3 | PSA, MC: `FINANCIAL_HOLD_RELEASE` | NEW. Part 20 §21.3 |

#### Support, Reviews and Communication

| Code | Purpose | Tier | Gate / Scope | Basis |
|---|---|---|---|---|
| `admin:support-ticket:view` | Read tickets | T1 | | NEW. Support admin endpoints |
| `admin:support-ticket:update` | Change status or priority, reply | T1 | | NEW |
| `admin:support-ticket:internal-note` | Add an internal note | T1 | | NEW |
| `admin:support-ticket:assign` | Assign a ticket to an `AdminProfile` | T1 | | NEW |
| `admin:support-ticket:escalate` | Escalate | T1 | | NEW |
| `admin:support-ticket:resolve` | Resolve | T1 | | NEW |
| `admin:support-ticket:close`, `admin:support-ticket:reopen` | Close or reopen | T1 | | NEW |
| `admin:support-category:manage` | Manage categories and priorities | T1 | | NEW. Part 31 (Support) §3 |
| `admin:support-report:view` | Support overview, SLA and category reports | T1 | | NEW. Support endpoints |
| `admin:review:view` | Read ratings and reviews | T1 | | NEW. Part 30 (Rating & Review) |
| `admin:review:moderate` | Moderate a review | T1 | | NEW |
| `admin:promotion:view` | Read promotions and their usage | T1 | | NEW. Part 29 (Promo) |
| `admin:promotion:manage` | Create and edit promotions | T1 | | NEW |
| `admin:promotion:activate` | Activate a promotion (it creates a financial liability) | T2 | `FA` | NEW |
| `admin:promotion:pause` | Pause or cancel a promotion (protective) | T1 | | NEW |
| `admin:notification:view` | Read notifications and deliveries | T1 | | NEW. Notification |
| `admin:notification-template:manage` | Manage templates | T1 | | NEW |
| `admin:notification-campaign:manage` | Schedule bulk campaigns | T1 | | NEW. Part 28 (Notification) Q11. The tier is provisional and any gate is left to Notification |

#### Privacy and Security

| Code | Purpose | Tier | Gate / Scope | Basis |
|---|---|---|---|---|
| `admin:privacy-request:view` | Read privacy requests | T1 | | NEW. Part 27 (Security & GDPR) §15 |
| `admin:privacy-request:process` | Process a privacy request | T1 | | EXT Auth |
| `admin:privacy-erasure:execute` | Approve execution of an erasure | T3 | SPU, MC: `PRIVACY_ERASURE_APPROVAL` | NEW. Part 27 (Security & GDPR) §14.3, §15 |
| `admin:security-incident:view` | Read incidents | T1 | | NEW. Part 27 (Security & GDPR) §20 |
| `admin:security-incident:manage` | Manage incidents | T1 | | EXT Auth |
| `admin:security-audit-log:view` | Read `SecurityAuditLog` (`/admin/security/audit-logs`) | T2 | SDA, DAL | NEW. Part 27 (Security & GDPR) §24 |
| `admin:data-access-log:view` | Read `DataAccessLog` (`/admin/security/access-logs`) | T2 | SDA, DAL | NEW. Part 27 (Security & GDPR) §24 |
| `admin:legal-document:manage` | Publish legal document versions | T2 | `SPU` | NEW. Part 27 (Security & GDPR) §13, §24 |

#### Settings and Configuration

| Code | Purpose | Tier | Gate / Scope | Basis |
|---|---|---|---|---|
| `admin:setting:view` | Read settings (confidential masked) | T1 | | EXT GS |
| `admin:setting:view-confidential` | Unmask confidential values | T2 | SDA | EXT GS |
| `admin:setting:update` | Change non-sensitive settings | T1 | | EXT GS |
| `admin:setting:update-sensitive` | Change confidential or maker-checker settings | T3 | PCC, MC: `SETTING_CHANGE` | EXT GS |
| `admin:setting:approve` | Decide a pending configuration change (checker) | T3 | scope of the underlying change | EXT GS |
| `admin:feature-flag:view` | Read flags | T1 | | EXT GS |
| `admin:feature-flag:toggle` | Toggle or roll out a flag | T2 | PCC | EXT GS |
| `admin:feature-flag:kill-switch` | Activate (immediately) or release a kill switch | T3 | PCC, MC: `FEATURE_FLAG_RELEASE` on release only | EXT GS |

#### Admin Management (this module)

| Code | Purpose | Tier | Gate / Scope | Basis |
|---|---|---|---|---|
| `admin:account:view` | List and read admin accounts and profiles | T1 | | NEW |
| `admin:account:update` | Update `displayName`, `department`, `jobTitle` of another admin | T1 | SA | NEW |
| `admin:user:create-admin` | Create an admin account | T3 | SA, APC, MC: `ADMIN_SUPER_ADMIN_CREATE` when the role is `SUPER_ADMIN` | EXT Auth |
| `admin:account:change-tier` | Promote or demote between `ADMIN` and `SUPER_ADMIN` | T3 | SA, APC, MC: `ADMIN_TIER_CHANGE` | NEW |
| `admin:account:manage-status` | Suspend, reactivate or deactivate an **admin** account | T3 | SA, PAD or APC. MC for `SUPER_ADMIN` targets (3.5) | NEW |
| `admin:account:mfa-reset` | Reset another admin's MFA | T3 | SA, ASC, MC: `ADMIN_MFA_RESET` | NEW |
| `admin:permission:view` | Read the catalogue and an admin's grants | T1 | | NEW. Part 23 (Authentication) §8.2 uses "`admin:permission:manage` or `admin:user:view`" |
| `admin:permission:manage` | Set an admin's extra permissions | T3 | SA, APC, MC: `ADMIN_PERMISSION_CHANGE_HIGH_PRIVILEGE` when the net grant contains a T3 code | EXT Auth. Marked `SA` here (delta 7) |
| `admin:role-template:view` | Read templates | T1 | | NEW |
| `admin:role-template:manage` | Create, edit, apply, deactivate templates | T3 | SA, APC, MC: `ADMIN_ROLE_TEMPLATE_CHANGE` when it adds a T3 code | NEW |
| `admin:approval:view` | See the requests awaiting my decision and my own requests | T1 | | NEW |
| `admin:approval:view-all` | See every request | T2 | SDA | NEW |
| `admin:approval:cancel-any` | Cancel another person's pending request | T2 | SA, APC | NEW |
| `admin:audit-log:view` | Query `AdminAuditLog` | T2 | SDA, DAL when filtered by a person | NEW |
| `admin:audit-log:verify` | Run an integrity check over a range | T1 | | NEW |
| `admin:audit-log:export` | Export audit entries | T3 | SA, ALE, MC: `SENSITIVE_DATA_EXPORT` | NEW |
| `admin:ip-allowlist:manage` | Manage the admin IP allowlist | T3 | SA, ASC, MC: `ADMIN_IP_ALLOWLIST_CHANGE` | NEW |
| `admin:dashboard:view` | Open the dashboard. Sections need their own codes | T1 | | NEW |

#### Reports

| Code | Purpose | Tier | Gate / Scope | Basis |
|---|---|---|---|---|
| `admin:report:view` | View analytics reports within permitted scope | T1 | | NEW. Part 32 (Reporting) §23 |
| `admin:report:export` | Export a report | T2 | SDA, MC: `SENSITIVE_DATA_EXPORT` when configured | NEW. Part 32 (Reporting) §21, Q22 |
| `admin:admin-activity-report:view` | Admin activity analytics (Part 32 (Reporting) §19, `SUPER_ADMIN` only) | T2 | SA, SDA | NEW |

### 4.3 What Each Tier Demands at Runtime

| Check | T1 | T2 | T3 |
|---|---|---|---|
| Layers 1–2 (active account, role, permission) | Yes | Yes | Yes |
| `AdminAccessPolicy` (activated, MFA, session age, IP policy) | Yes | Yes | Yes |
| Fresh step-up with the named scope | No | Yes | Yes |
| Reason (3–500 characters, no personal data) | Optional | **Required** | **Required** |
| `AdminAuditLog` in the same transaction | State changes | Always, including denials | Always, including denials |
| `DataAccessLog` | No | When marked `DAL` | When marked `DAL` |
| Maker-checker | No | No | Per the action type's gate (5.4) |
| Default audit `severity` | `INFO` | `NOTICE` | `HIGH` (`CRITICAL` for admin-tier changes and emergency suspension) |

### 4.4 Registration and Startup Validation

1. Each owning module declares its `admin:*` codes in code (`permissions.ts`) and registers them with `PermissionService.registerPermissions` at startup (Part 23 (Authentication) §6.6).
2. The **metadata** in this catalogue (area, tier, `SA`, scope, gate) is declared once in this module's `admin-permission-catalogue.ts` and is also exposed through `GET /admin/permissions`. Authentication's `Permission` row keeps only `isSensitive`, which is set `true` for every T2 and T3 code.
3. At startup this module compares both sides. A code registered with Authentication but missing from the catalogue is **unclassified**. An unclassified code is treated as **T3 and `SA`** (fail safe), is not grantable to any `ADMIN`, and raises `ADMIN_PERMISSION_UNCLASSIFIED` on any attempt to put it in a template. In `STAGING` and `PRODUCTION` an unclassified code also fails the startup check.
4. A route that declares an `admin:*` code that does not exist in the catalogue fails startup.
5. Domain modules declare the step-up scope on the route (`protect({ stepUp })`) and must match the Scope column. A test per route enforces this (13).

### 4.5 Grant Rules

| Rule | Statement |
|---|---|
| **G1 No escalation** | A grantor may grant only codes they hold themselves. A `SUPER_ADMIN` holds all of them |
| **G2 `SA` codes** | A code marked `SA` can never be granted to an `ADMIN` or placed in a template. It is held only by `SUPER_ADMIN` through implicit authority. This is a permission-set rule, not a bypass: `SUPER_ADMIN` is still bound by step-up, maker-checker and audit |
| **G3 No self-grant** | Nobody changes their own permissions, templates or tier (`RBAC_SELF_GRANT_FORBIDDEN`) |
| **G4 Only admins** | Only `PLATFORM` codes, only to `ADMIN` users. Never to a non-admin user (Part 23 (Authentication) §6.7) |
| **G5 Widening is dual-controlled** | A change whose net effect adds a T3 code is an `ADMIN_PERMISSION_CHANGE_HIGH_PRIVILEGE` approval. A change that only removes codes is direct, with step-up |
| **G6 Replace semantics** | Permission sets are written as a full replacement with a `reason` and an `expectedVersion` on `AdminProfile`. Concurrent edits return `ADMIN_ACCOUNT_VERSION_CONFLICT` |
| **G7 Revocation takes effect on the next request** | `UserPermission` is read per request for admins (Part 23 (Authentication) Q-AU-14: no authorization cache). No admin permission is cached beyond the request |
| **G8 No wildcard** | There are no wildcard grants (Part 23 (Authentication) §6.6) |

### 4.6 Relationship to the Part 23 (Authentication) Seed

Every code in Part 23 (Authentication) §6.6 appears above with its original meaning. Two changes are proposed and are listed as deltas: `admin:user:suspend`, `admin:user:reactivate` and `admin:user:deactivate` apply to **non-admin** users only (rule R1), and `admin:permission:manage` is `SA` (delta 7). A new `admin:account:manage-status` governs suspending, reactivating and deactivating **admin** accounts.

---

## 5. Maker-Checker (Dual-Control) Approval Workflows

### 5.1 Principles

1. A gated action does nothing until a **second, eligible person** approves exactly what the maker submitted.
2. The approval engine is generic (`MakerCheckerRequest`). The effect is not. Each action type registers an `ApprovalExecutor` owned by the domain module, which performs the domain's own state transition inside the approval transaction.
3. **No gate, no go.** If an action is classed T3 and the gate or its policy cannot be evaluated, the action is refused. There is no single-approver fallback and no flag that bypasses it.
4. `SUPER_ADMIN` has no exemption. It may be maker or checker, but never both for one request.
5. The mechanism is the same for every action type. Only the **policy** (when it applies) and the **executor** (what it does) differ.

### 5.2 `MakerCheckerStatus` and Transitions

```ts
enum MakerCheckerStatus {
  PENDING     // submitted, nothing applied
  APPROVED    // decided yes, and the executor ran in the same transaction
  REJECTED    // decided no, or found stale during approval
  EXPIRED     // not decided before expiresAt
  CANCELLED   // withdrawn by the maker, or invalidated by the system
}

enum MakerCheckerCloseReason {
  NONE                // APPROVED
  CHECKER_REJECTED
  EXECUTION_STALE     // subject changed between submission and approval (REJECTED)
  TIMEOUT             // EXPIRED
  MAKER_WITHDREW      // CANCELLED
  MAKER_DEACTIVATED   // CANCELLED
  SUBJECT_CHANGED     // CANCELLED, a material change invalidated the request (Part 20 §14.1)
  POLICY_CHANGED      // CANCELLED, the gate no longer applies or the action type was retired
  ADMIN_CANCELLED     // CANCELLED by a holder of admin:approval:cancel-any
}
```

| # | From → To | Actor | Preconditions | Effects |
|---|---|---|---|---|
| M1 | none → `PENDING` | Maker (an administrator, or a domain module on behalf of a Customer, Driver, Operator or the system) | Gate says `REQUIRES_APPROVAL`. An eligible approver exists (5.3 rule 7). No other `PENDING` request for the same subject and type. Step-up verified | Snapshot, `payloadHash`, `expiresAt`. Audit. Event `admin.approval.requested`. Notify eligible checkers |
| M2 | `PENDING` → `APPROVED` | Checker | 5.3 rules 1–6 pass. `expectedPayloadHash` matches. Not expired. Executor `checkStillValid` passes | **Executor `onApproved` runs in the same transaction.** If it fails, the whole transaction rolls back and the request stays `PENDING` |
| M3 | `PENDING` → `REJECTED` | Checker | Same eligibility. A decision note is required | Executor `onRejected`. Audit. Event `admin.approval.decided` |
| M4 | `PENDING` → `REJECTED` (`EXECUTION_STALE`) | System, inside the approval attempt | `checkStillValid` found the subject changed | The approval transaction rolls back. A second short transaction records `REJECTED` with `closeReason = EXECUTION_STALE`. The maker must resubmit. Error `ADMIN_APPROVAL_STALE` |
| M5 | `PENDING` → `CANCELLED` (`MAKER_WITHDREW`) | Maker | Still `PENDING` | Executor `onClosed`. Audit |
| M6 | `PENDING` → `CANCELLED` (`ADMIN_CANCELLED`) | Holder of `admin:approval:cancel-any` | Reason required | Same |
| M7 | `PENDING` → `CANCELLED` (`MAKER_DEACTIVATED`, `SUBJECT_CHANGED`, `POLICY_CHANGED`) | System | The listed condition | Same. The domain module signals `SUBJECT_CHANGED` through `MakerCheckerService.invalidate(subjectType, subjectId)` |
| M8 | `PENDING` → `EXPIRED` | Job `admin.approval.expire` | `expiresAt <= now()` | Conditional update, executor `onClosed`, event `admin.approval.expired`. Safe to run twice |

`APPROVED`, `REJECTED`, `EXPIRED` and `CANCELLED` are **terminal and immutable**. A retry is a new request. Transitions use a conditional `UPDATE … WHERE status = 'PENDING'` so exactly one transition wins (12.3).

### 5.3 Separation-of-Duties Rules

Enforced in the service and again by a database trigger (8.3).

1. The checker is never the maker (`ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN`). When the request came from a Customer, Driver, Operator or the system, `requestedByUserId` is that actor or null, and the rule still holds.
2. The checker is never the **subject user** of the request, for example the admin whose permissions are being widened (`ADMIN_APPROVAL_SUBJECT_SELF_FORBIDDEN`). This closes the "approve my own promotion" path even when someone else submitted it.
3. The checker holds the **checker permission** of the action type, or is a `SUPER_ADMIN` where the registry says `SUPER_ADMIN`. The permission is read fresh through `getAuthContext`, never from the request body.
4. The checker's account is `ACTIVE`, `ACTIVATED` and passes `AdminAccessPolicy` for this session.
5. The checker has a **fresh step-up** with the scope of the underlying action (Part 25 (Global Settings) §4.4: "the same scope as the underlying change"). The step-up is verified inside the service through `StepUpService.assert`, because the scope depends on the request.
6. The checker approves a **specific `payloadHash`**: the decision call carries the hash the checker reviewed. A mismatch returns `ADMIN_APPROVAL_PAYLOAD_CHANGED`. This prevents approving something that changed after it was shown.
7. **Approver availability.** At submission and again at decision time, at least one eligible approver other than the maker and the subject must exist. Otherwise the submission returns `ADMIN_APPROVER_UNAVAILABLE`. There is no fallback in which the maker approves.
8. Because admin accounts hold no business role (1.2), an admin cannot be a beneficiary of a Customer, Driver or Operator financial request. Conflicts of interest inside the domain are the domain's concern. Conflicts between two admins are covered by rules 1 and 2.
9. A domain executor may name **additional excluded approvers** (for example the admin who prepared a settlement calculation). `ApprovalExecutor.excludedApprovers(request)` returns their `User` IDs.
10. Approval of one's own request is also blocked at the database: a trigger rejects a decision where `decidedByUserId = requestedByUserId` or `decidedByUserId = subjectUserId`.

### 5.4 Gate Evaluation

`ApprovalGate.evaluate` is called by the domain module **before** it changes anything. It never executes the action.

```ts
type GateMode = 'ALWAYS' | 'THRESHOLD' | 'RULE' | 'DEFINITION';

interface GateDecision {
  requiresApproval: boolean;
  mode: GateMode;
  reasonCode: 'ALWAYS' | 'AT_OR_ABOVE_THRESHOLD' | 'THRESHOLD_UNSET_FAIL_SAFE' | 'RULE_MATCHED'
            | 'DEFINITION_REQUIRES' | 'BELOW_THRESHOLD';
  policySnapshot: Record<string, unknown>;   // threshold used, setting version, rule inputs. Stored on the request
}
```

| Mode | Meaning | When the input is missing |
|---|---|---|
| `ALWAYS` | Every occurrence needs approval | n/a |
| `THRESHOLD` | Needed when `amount >= threshold` in the stated currency (Q-AD-2 settles inclusive or exclusive) | A threshold of `UNSET` means **every amount requires approval** (fail safe). A currency mismatch also requires approval |
| `RULE` | A code-defined rule (for example "the net permission change adds a T3 code") | The rule is evaluated by the module. An evaluation error requires approval |
| `DEFINITION` | The Part 25 (Global Settings) definition says `makerChecker = true` (or a flag's `requiresMakerChecker`) | Follows the definition |

Rules:

- The policy is read through `ConfigProvider`. If the provider is unavailable the gate fails closed with `ADMIN_APPROVAL_POLICY_UNAVAILABLE`.
- The decision and its `policySnapshot` are stored on the request. A later threshold change does **not** alter a pending request (the same snapshot principle as Part 16 §5.4 and Part 21 §6.1). It may be cancelled with `POLICY_CHANGED` only when the action type itself is retired.
- Below the threshold, the domain's ordinary permission-checked flow applies (T2 or T3 controls, audit) and **no** request is created.
- An amount must be computed from authoritative domain records, never taken from the request body (Part 17 and Part 21 already demand that for money).

### 5.5 Gated Actions

`MakerCheckerActionType` is a closed enum. Adding a value is a code change with an executor, a gate and tests.

| Action type | Origin | Maker needs | Checker needs | Gate | Step-up | Bound snapshot (`subjectVersion`) |
|---|---|---|---|---|---|---|
| `ADMIN_SUPER_ADMIN_CREATE` | 3.2 | `admin:user:create-admin` (`SA`) | A different `SUPER_ADMIN` | `ALWAYS` | `APC` | Role, department, template codes, e-mail digest |
| `ADMIN_TIER_CHANGE` | 3.5 A11 | `admin:account:change-tier` | A different `SUPER_ADMIN` | `ALWAYS` | `APC` | `User.version`, from and to role |
| `ADMIN_PERMISSION_CHANGE_HIGH_PRIVILEGE` | 4.5 G5 | `admin:permission:manage` | A different `SUPER_ADMIN` | `RULE`: net grant contains a T3 code | `APC` | `AdminProfile.version`, resulting permission set digest |
| `ADMIN_SUPER_ADMIN_DEACTIVATE` | A9 | `admin:account:manage-status` | A different `SUPER_ADMIN` | `ALWAYS` | `PAD` | `User.version` |
| `ADMIN_SUPER_ADMIN_REACTIVATE` | A7 | `admin:account:manage-status` | A different `SUPER_ADMIN` | `ALWAYS` | `APC` | `User.version` |
| `ADMIN_MFA_RESET` | 3.7 | `admin:account:mfa-reset` | A different `SUPER_ADMIN` | `ALWAYS` | `ASC` | `User.version`, MFA credential count |
| `ADMIN_ROLE_TEMPLATE_CHANGE` | 2.3 rule 3 | `admin:role-template:manage` | A different `SUPER_ADMIN` | `RULE`: adds a T3 code | `APC` | Template `version`, permission set digest |
| `ADMIN_IP_ALLOWLIST_CHANGE` | 11.4 | `admin:ip-allowlist:manage` | A different `SUPER_ADMIN` | `ALWAYS` | `ASC` | Allowlist digest, mode |
| `WALLET_MANUAL_ADJUSTMENT` | Part 18 §16 | `admin:financial-adjustment:create` | `admin:financial-adjustment:approve` | `THRESHOLD` (`wallet_adjustment.threshold`) | `FA` | Adjustment ID, wallet ID, amount, currency, adjustment type, wallet version |
| `EARNING_MANUAL_ADJUSTMENT` | Part 19 §25.2 | `admin:financial-adjustment:create` | `admin:financial-adjustment:approve` | `THRESHOLD` | `FA` | Earning ID, amount, currency, earning version |
| `OPERATOR_FINANCIAL_ADJUSTMENT` | Part 20 §21.3 | `admin:financial-adjustment:create` | `admin:financial-adjustment:approve` | `THRESHOLD` | `FA` | Operator ID, amount, currency, finance record version |
| `REFUND_APPROVAL` | Part 21 §21, Part 17 §17.3 | `admin:refund:initiate`, or the requesting Customer or system | `admin:refund:approve` | `THRESHOLD` (`refund.threshold`) | `HVR` | Refund ID, requested and approvable amount, policy snapshot ID, payment version |
| `PAYOUT_APPROVAL` | Part 19 §12 | The requesting Driver, system, or an admin | `admin:payout:approve` | `THRESHOLD` (`payout.threshold`) | `PSA` | Payout ID, amount, currency, destination fingerprint (never the IBAN), earnings-set digest |
| `PAYOUT_OVERRIDE` | Part 19 §12.1 | `admin:payout:override` | A `SUPER_ADMIN` (Part 19 §3.5) | `ALWAYS` | `PSA` | Payout ID, intended override, resulting state |
| `FINANCIAL_HOLD_RELEASE` | Part 19 §18, Part 20 §21.3 | `admin:earning:release` or `admin:operator-hold:release` | A **different** holder of the same code | `ALWAYS` | `PSA` | Hold ID, held amount, hold version |
| `SETTLEMENT_APPROVAL` | Part 20 §14 | The system (prepared calculation) | `admin:settlement:approve` | `THRESHOLD` (`settlement.threshold`) | `PSA` | Settlement ID and its **calculation snapshot hash** |
| `SETTING_CHANGE` | Part 25 (Global Settings) §4.5 | `admin:setting:update-sensitive` or the key's required permission | `admin:setting:approve` | `DEFINITION` | Per Part 25 (Global Settings) §4.4 | Setting key, `previousVersion`, new value digest |
| `FEATURE_FLAG_RELEASE` | Part 25 (Global Settings) §3, Q-GS-1 | `admin:feature-flag:kill-switch` | `admin:setting:approve` | `DEFINITION` | `PCC` | Flag key, version. Kill-switch **activation** is never gated (immediate) |
| `RIDE_EXCEPTIONAL_TERMINATION` | Part 13 §5.3 (ADR-015) | `admin:ride:terminate` | A different holder of `admin:ride:terminate-approve` | `ALWAYS` | `ASC` | Ride ID, `Ride.version`, current status, intended outcome (`CANCELLED` or `COMPLETED`) |
| `PRICING_CONFIG_ACTIVATION` | Part 16 §18.1 | `admin:pricing-config:manage` | `admin:pricing-config:approve` | `ALWAYS` (proposed, Q-AD-8) | `GPC` | Config ID, config version, effective date |
| `PRIVACY_ERASURE_APPROVAL` | Part 27 (Security & GDPR) §14.3, §15 | `admin:privacy-request:process` | `admin:privacy-erasure:execute`. A different admin | `ALWAYS` (proposed, Q-AD-9) | `SPU` | Privacy request ID, subject `User.id`, request version |
| `SENSITIVE_DATA_EXPORT` | Part 27 (Security & GDPR) §29, Part 32 (Reporting) Q22 | `admin:audit-log:export` or `admin:report:export` | A `SUPER_ADMIN` for audit exports. A different holder of `admin:report:export` for reports | `admin.approval.sensitive_export.mode` (`UNSET` means `ALWAYS`) | `ALE` for audit, `SDA` for reports | Export type, filter digest, row cap |

Notes:

- Types with `SUPER_ADMIN` as checker require an eligible `SUPER_ADMIN` other than maker and subject, so they depend on the quorum in 3.6.
- Amounts in thresholds follow the money convention (undecided). Comparisons use the same currency and minor-unit handling as the domain.
- Which types are `ALWAYS`, which thresholds apply and whether a second approval is needed in a high-value band are **business decisions** (Q-AD-2). The proposal above is a safe default.
- Protective actions are never gated: hold, suspend, pause, kill-switch activation, emergency suspension of a `SUPER_ADMIN` (rule R6).
- Part 17 payment refunds and Part 21 refunds share `REFUND_APPROVAL`. The executor tells them apart through `subjectType`.

### 5.6 Submission and Decision Flow

Submission (inside the maker's transaction, together with the domain's own pending record):

1. Resolve `GateDecision`. If approval is not required, proceed directly under the T2 or T3 controls and stop.
2. Verify the maker's step-up for the action type's scope.
3. `executor.validatePayload(payload)` and `executor.buildSnapshot(tx, input)` produce the canonical `payload`, `subjectVersion` and `payloadHash`. The hash is SHA-256 over the canonical JSON plus, for types that need personal data to execute (for example the e-mail of a new `SUPER_ADMIN`), the digest of an **encrypted** `payloadSecure` field. `payloadSecure` is envelope-encrypted (Part 27 (Security & GDPR) §10) and set to `NULL` as soon as the request leaves `PENDING`. It is the only column that changes after the terminal state is reached, and it is excluded from the immutability trigger for that single transition.
4. Check approver availability, uniqueness of the pending request and the optional `idempotencyKey`.
5. Insert `MakerCheckerRequest` with `expiresAt = now() + admin.approval.expiry_hours`, write `AdminAuditLog`, outbox `admin.approval.requested`.
6. The caller returns **`202 Accepted`** with `{ approvalId, status: 'PENDING', expiresAt }`. The domain record is in its own pending state (for example a refund in `REQUIRES_REVIEW`, an adjustment in a pending state), as the owning Part defines.

Decision (`POST /admin/approvals/:approvalId/approve`, body `{ expectedPayloadHash, note? }`): the transaction in 12.4.

### 5.7 Execution Atomicity

- The executor runs **inside** the approval transaction, on the same database connection (`tx`). The domain state change, the ledger or configuration write that follows from it, both audit entries and the outbox event commit together or not at all.
- The executor must be idempotent on its natural key and must not call an external service inside the transaction. Where the domain needs an external step (a payout transfer, a gateway refund), `onApproved` performs **only the domain's approval transition** and enqueues the next step through the outbox. This matches Part 19 §12.1: approval and execution are separate transitions, and approval must not trigger duplicate transfers.
- If the executor throws, the transaction rolls back and the request stays `PENDING`. The error is `ADMIN_APPROVAL_EXECUTION_FAILED` (a safe message, no internals). Repeated failures are surfaced on the dashboard as a stuck approval (7.3).
- A request may be approved **once**. A second approval of the same row finds `status <> 'PENDING'` and returns `ADMIN_APPROVAL_NOT_PENDING`.

### 5.8 How Domain Modules Use It

```ts
// Part 18, adjustment request (maker)
const gate = await approvalGate.evaluate({
  actionType: 'WALLET_MANUAL_ADJUSTMENT',
  amount, currency,                       // taken from the validated domain input
  actorUserId: ctx.userId,
});
return db.transaction(async (tx) => {
  const adjustment = await adjustments.createPending(tx, input);          // domain-owned state
  if (!gate.requiresApproval) return adjustments.apply(tx, adjustment.id); // T3 controls still apply
  const req = await makerChecker.submit(tx, {
    actionType: 'WALLET_MANUAL_ADJUSTMENT',
    subjectType: 'WalletAdjustment', subjectId: adjustment.id,
    subjectVersion: String(adjustment.version),
    payload: { walletId, amount, currency, adjustmentType },
    gate, reason: input.reason, requestedBy: ctx, idempotencyKey,
  });
  return accepted202(req);
});
```

| Module | What it does | What it never does |
|---|---|---|
| Parts 18, 19, 20, 21 | Evaluates the gate, writes its own pending record, submits, registers an executor whose `onApproved` completes the domain approval transition | Approve its own gated records without a `MakerCheckerRequest`, or implement a private maker-checker |
| Part 25 (Global Settings) | Registers the `SETTING_CHANGE` and `FEATURE_FLAG_RELEASE` executors (5.9) | Keep a second approval state machine |
| Authentication and this module | Register admin-management executors | Skip the gate for `SUPER_ADMIN` |

Existing domain approve endpoints keep their routes (`/admin/refunds/:refundId/approve`, `/admin/payouts/:payoutId/approve`, `/admin/operator-settlements/:settlementId/approve`). For a gated record, these endpoints **resolve the linked `MakerCheckerRequest` and call `MakerCheckerService.approve`**, so the approval a user sees in the domain screen and in `/admin/approvals` is one and the same decision. For a record below its threshold, they apply the domain's ordinary approval under the permission and audit rules.

### 5.9 Reconciliation With Part 25 (Global Settings)

Part 25 (Global Settings) §4.5 and §6.2 already define a maker-checker flow with `SettingChangeHistory` as the request record. To avoid two approval engines:

1. **One engine.** `MakerCheckerRequest` is the authority for who decided what, when, and with which step-up. Part 25 (Global Settings) registers executors for `SETTING_CHANGE` and `FEATURE_FLAG_RELEASE`.
2. `SettingChangeHistory` stays the **change ledger** (previous and new value, versions, history per key). It gains a `makerCheckerRequestId` reference. Its `status` mirrors the request: `PENDING_APPROVAL` ↔ `PENDING`, `APPLIED` ↔ `APPROVED`, `REJECTED` ↔ `REJECTED` or `EXPIRED` ↔ `EXPIRED`, `CANCELLED` ↔ `CANCELLED`. Both rows change in the same transaction.
3. The Part 25 (Global Settings) endpoints `/admin/settings/changes/:changeId/approve|reject|cancel` stay as facades that call `MakerCheckerService`. A single decision exists. The job `config.change.expire` is replaced by `admin.approval.expire` calling the executor's `onClosed`.
4. The partial unique index on `(targetType, targetKey) WHERE status = 'PENDING_APPROVAL'` stays. This module's index on `(actionType, subjectType, subjectId) WHERE status = 'PENDING'` is the generic equivalent.
5. Part 25 (Global Settings) error codes `CONFIG_SELF_APPROVAL_FORBIDDEN`, `CONFIG_CHANGE_STALE` and `CONFIG_APPROVER_UNAVAILABLE` map to `ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN`, `ADMIN_APPROVAL_STALE` and `ADMIN_APPROVER_UNAVAILABLE`. Part 25 (Global Settings) may keep its names as aliases. This needs an alignment edit in Part 25 (Global Settings) (delta 21).

**Accepted (ADR-006).** `MakerCheckerRequest` is the only approval engine. Part 25 (Global Settings) has been aligned. The approval step-up scope for setting changes is `PLATFORM_CONFIG_CHANGE`. The action types are `SETTING_CHANGE` and `FEATURE_FLAG_RELEASE`.

---

## 6. Platform-Wide Audit Logging

### 6.1 Three Logs, Three Purposes

The platform keeps three different audit records. They are **separate on purpose** and are never merged into one table or one endpoint.

| | `AdminAuditLog` | `SecurityAuditLog` | `DataAccessLog` |
|---|---|---|---|
| Owner | **This module** | Part 27 (Security & GDPR) §23.8 | Part 27 (Security & GDPR) §23.9 |
| Question it answers | What did an administrator (or the system on an administrator's behalf) **change or decide**, why, and under which approval? | Which **security-relevant event** happened (login, MFA, token reuse, authorization denial, permission change)? | Who **read** which person's personal data, and for what purpose? |
| Written for | Business accountability. Roadmap §10.6, Part 13 §11, Part 16 §21.7, Part 18 §16.3, Part 19 §25.2, Part 20 §14, Part 21 §21.1 | Security forensics. Part 27 (Security & GDPR) §21 | GDPR access accountability. Part 27 (Security & GDPR) §14.1 |
| Typical entry | `wallet.adjustment.approved` by an admin, with the approval ID and reason | `auth.stepup.granted`, `rbac.denied` | An admin unmasked a Customer's phone number |
| Holds IP and user agent | **No** (6.5) | Yes | No |
| Read by | `admin:audit-log:view` through `/api/v1/admin/audit-logs` | `admin:security-audit-log:view` through Part 27 (Security & GDPR)'s `/admin/security/audit-logs` | `admin:data-access-log:view` through `/admin/security/access-logs` |

**Dual-write rules** (all in the same transaction as the change):

| Admin action | `AdminAuditLog` | `SecurityAuditLog` | `DataAccessLog` |
|---|---|---|---|
| Admin account created, suspended, deactivated, tier changed, MFA reset | Yes | Yes | No |
| Permission or template change | Yes | Yes (Part 23 (Authentication) §6.7 already writes it) | No |
| Maker-checker submission, decision, expiry | Yes | Yes when the action type is an admin-management or configuration type | No |
| Domain intervention (refund approved, payout approved, Operator approved, ride cancelled) | Yes | No | No |
| Reading personal data (`view-pii`, `download`) | No | No | Yes |
| Exporting data | Yes | Yes | Yes |
| Authorization denial on an admin route | Yes, for T2 and T3 codes only, best effort | Yes (`rbac.denied`, rate limited) | No |
| Configuration change | Yes | Yes for `auth.*` keys and kill switches (Part 25 (Global Settings) §9.3) | No |

### 6.2 What Must Be Audited

The list is the **minimum** derived from the Roadmap and each Part. Every T2 and T3 route (4) maps to at least one event type, and a startup test fails if one does not. Owning modules register their own event types. This table fixes the pattern `<module>.<resource>.<verb>` in `lowercase.dotted` form.

| Group | Event types (minimum) | Written by | Severity |
|---|---|---|---|
| Admin accounts | `admin.account.created`, `.activated`, `.updated`, `.suspended`, `.reactivated`, `.deactivated`, `.tier.changed`, `.mfa_reset`, `admin.bootstrap.super_admin_created` | This module | `HIGH`. `CRITICAL` for tier change, emergency suspension, bootstrap |
| Permissions and templates | `admin.permissions.updated`, `admin.permissions.drift_detected`, `admin.role_template.created`, `.updated`, `.applied`, `.deactivated`, `admin.role_template.assigned`, `.revoked`, `admin.ip_allowlist.changed` | This module | `NOTICE` to `HIGH` |
| Approvals | `admin.approval.requested`, `.approved`, `.rejected`, `.expired`, `.cancelled`, `.execution_failed` | This module | `HIGH` for money and admin types |
| Audit meta | `admin.audit.exported`, `admin.audit.queried` (only when filtered by a person), `admin.audit.integrity_verified`, `admin.audit.integrity_failed`, `admin.audit.archived` | This module | `NOTICE`. `CRITICAL` for integrity failure |
| Users and Customers | `user.status.changed`, `user.role.granted`, `user.role.revoked`, `customer.status.changed`, `session.revoked.by_admin` | Part 23 (Authentication), Part 26 (Customer) | `NOTICE` |
| Operators, Fleet Managers | `operator.review.started`, `.info.requested`, `.approved`, `.rejected`, `.suspended`, `.reactivated`, `.deactivated`, `fleet.member.suspended`, `.reactivated` | Parts 2, 3 | `NOTICE` to `HIGH` |
| Documents and Drivers | `driver.document.verified`, `.rejected`, `.resubmission.requested`, `vehicle.document.verified`, `.rejected`, `driver.account.status.changed` (one audit entry per administrative transition, with the target status in the detail, ADR-009), `driver.registration.status.changed` (ADR-008) | Parts 4, 5, 7 | `INFO` to `NOTICE` |
| Rides and dispatch | `ride.admin.cancelled`, `ride.admin.reassigned`, `ride.admin.terminated` (exceptional `IN_PROGRESS` cancel or complete, ADR-015), `dispatch.admin.retried`, `dispatch.admin.stopped` | Parts 13, 14 | `NOTICE` |
| Pricing | `pricing.config.created`, `.updated`, `.activated`, `.deactivated`, `pricing.fare.adjusted` | Part 16 | `HIGH` |
| Payments | `payment.admin.refund.initiated`, `payment.admin.operation.performed` | Part 17 | `HIGH` |
| Wallets | `wallet.adjustment.requested`, `.approved`, `.rejected`, `.applied` | Part 18 | `HIGH` |
| Earnings and payouts | `earning.held`, `.released`, `.adjusted`, `payout.approved`, `.rejected`, `.retried`, `.overridden` | Part 19 | `HIGH` |
| Settlements | `settlement.approved`, `.rejected`, `.retried`, `operator_finance.adjusted`, `operator.hold.created`, `.released` | Part 20 | `HIGH` |
| Refunds and cancellations | `refund.initiated`, `.approved`, `.rejected`, `cancellation.admin.performed`, `no_show.reviewed`, `refund_dispute.resolved` | Part 21 | `HIGH` |
| Support | `support.ticket.assigned`, `.escalated`, `.resolved`, `.closed`, `.reopened`, `.note.added`, `support.category.changed` | Support | `INFO` |
| Promotions, reviews, notifications | `promotion.created`, `.activated`, `.paused`, `review.moderated`, `notification.template.changed`, `notification.campaign.scheduled`, `.cancelled` | Part 29 (Promo), Part 30 (Rating), Part 28 (Notification) | `INFO` to `NOTICE` |
| Configuration | The `config.*` event types in Part 25 (Global Settings) §9.3 | Part 25 (Global Settings) | `NOTICE` to `HIGH` |
| Privacy and security | `privacy.request.processed`, `privacy.erasure.approved`, `security.incident.updated`, `legal.document.published` | Part 27 (Security & GDPR) | `NOTICE` to `HIGH` |
| Reporting | `report.exported` | Reporting | `NOTICE` |

Not audited here: ordinary ride-state transitions (Part 13 §11: `RideStatusHistory` already holds them), reads of non-personal operational data, and Customer or Driver actions. Those belong to their own history tables.

### 6.3 What an Entry Must Answer

Every entry answers six questions.

| Question | Fields |
|---|---|
| Who | `actorType`, `actorUserId`, `actorAdminProfileId`, `actorRole`, `sessionId` |
| What | `module`, `eventType`, `action`, `resourceType`, `resourceId`, `result`, `severity` |
| To whom | `targetUserId` (the data subject or affected account, by ID only) |
| Why | `reason`, `permissionCode` |
| Under which control | `makerCheckerRequestId`, `stepUpScope`, `stepUpVerifiedAt` |
| Which change | `changedFields`, `beforeSummary`, `afterSummary` (allow-listed, masked) |

Plus `occurredAt`, `correlationId`, `requestId` and the integrity fields. The exact schema is in 8.4.

### 6.4 Immutability and Tamper Evidence

`AdminAuditLog` is **append-only**. Part 27 (Security & GDPR) §21 requires "immutable or tamper-resistant audit records".

1. The application database role has `INSERT` and `SELECT` only on `AdminAuditLog`. `UPDATE`, `DELETE` and `TRUNCATE` are revoked.
2. A trigger raises an exception for any `UPDATE` or `DELETE` as a second line of defence, including from privileged maintenance roles. Partition maintenance (archive, 6.8) uses a separate role and detaches whole partitions. It never edits rows.
3. There is **no API** that updates or deletes an entry. A mistaken entry is corrected by a **compensating entry** whose `correctsEntryId` points to the original. The original stays.
4. Each entry carries `entryHash`, the SHA-256 of its canonical content (all columns except `entryHash` itself, in a fixed order, with a `schemaVersion`). The hash detects row edits made with database access that bypasses the guards.
5. The job `admin.audit.seal` (every `admin.audit.seal_interval_minutes`) groups the new, stable entries into an `AdminAuditSeal`. The seal's `rootHash` covers the entries' hashes in `seq` order and its `sealHash` covers `previousSealHash`, so the seals form a chain. Entries older than a short lag (longer than the maximum transaction duration) are sealed. The job `admin.audit.verify` recomputes hashes and seals on a rolling window and reports gaps, edits, deleted rows and unsealed late arrivals.
6. A verification failure writes `admin.audit.integrity_failed` (`CRITICAL`), emits `admin.audit.integrity_failed` for Part 27 (Security & GDPR) §22, and raises a `SecurityIncident` candidate. It never "repairs" data.
7. Optionally the latest `sealHash` is anchored outside the primary database (an external timestamp or a write-once object, `anchorRef`). This depends on a provider decision (Q-AD-13) and is not needed for the baseline.

**Concurrency note.** A single global hash chain over every entry would serialize all writers. The design therefore chains **seals**, not entries, so audit writes stay parallel.

### 6.5 Redaction and Data Minimization

Rules (the immutable log must not become a second copy of personal data):

1. **IDs, not values.** Entries refer to people only by `User.id` and to resources by ID. They never copy names, e-mail, phone, address, document contents, bank details, tokens or secrets (Part 27 (Security & GDPR) §21 "Do not log").
2. **No network identifiers.** `AdminAuditLog` stores **no IP address and no user agent**. They are personal data (Part 27 (Security & GDPR) §9) and cannot be erased from an append-only table. They stay in `SecurityAuditLog` and `UserSession`, which have retention rules, and are joined through `correlationId` and `sessionId` (Q-AD-14 asks for legal confirmation).
3. **No denormalized names.** The admin's display name is not stored in the entry. The reader resolves it from `AdminProfile` at query time. After anonymization the reader shows "Former administrator".
4. **Allow-list projections.** `beforeSummary` and `afterSummary` are produced by an `AuditProjection` registered per `resourceType`. The projection is an allow-list of field paths with a classification and a masking strategy (`NONE`, `MASK`, `HASH`, `OMIT`). Anything not on the list is dropped. A field classified `CONFIDENTIAL` or higher (Part 27 (Security & GDPR) §9) is `HASH`ed or `OMIT`ted, for example a payout destination appears as a fingerprint.
5. **Free text.** `reason` and `decisionNote` are 3–500 characters, must not contain personal data, and are treated as internal. The admin UI warns. Server-side pattern checks reject obvious e-mail addresses, phone numbers and IBAN-like strings (`ADMIN_REASON_INVALID`).
6. **Size cap.** A summary is limited to 8 KB. Oversized changes store only `changedFields` and a digest.
7. **Never logged:** passwords, OTPs, access and refresh tokens, MFA secrets, private keys, full payment credentials, gateway secrets, document content (Part 27 (Security & GDPR) §21).

### 6.6 Correlation

- Every entry carries `requestId` and `correlationId` (Part 22 (System Architecture) §22), set by the request middleware and propagated through outbox events and jobs.
- `makerCheckerRequestId` links every entry written during an approval, including the maker's, the checker's and the executor's.
- `correlationId` joins the entry to `SecurityAuditLog` rows (IP, user agent, step-up events) and `DataAccessLog` rows.
- For an event-driven entry (consumer or job), `sourceEventId` and `module` identify the origin, and `actorType = SYSTEM`.

### 6.7 Write Semantics

| Rule | Statement |
|---|---|
| In the transaction | A state-changing admin action writes its `AdminAuditLog` entry **in the same transaction** as the change. If the audit write fails, the action fails (`ADMIN_AUDIT_WRITE_FAILED`). There is no asynchronous fallback for T2 and T3. Part 23 (Authentication) §10.3 and Part 25 (Global Settings) §10.3 already apply the same rule |
| Contract | Modules call `AdminAuditService.record(tx, entry)` and never insert directly |
| Denials | A denied T2 or T3 attempt is recorded by `recordDenied` **outside** a transaction, best effort and rate limited, so a flood of denials cannot slow the platform |
| Idempotency | An entry written by a consumer or job carries `sourceEventId`. A repeat of the same `(module, sourceEventId, occurredAt)` is ignored. Direct request-path writes need no dedupe because the surrounding transaction is already idempotent |
| Failure of reads | Failing to read an audit page returns an error. It never returns a partial or unverified page without saying so |
| No PII on error | Errors never echo the entry content |

### 6.8 Retention and Archival Hooks

The retention period is a legal decision that is **still undecided** (Part 27 (Security & GDPR) §28 Q20 and Q7, Part 23 (Authentication) Q-AU-15). This module therefore defines hooks and defers numbers.

- The table is **range-partitioned by month** on `occurredAt` (8.4). The job `admin.audit.archive` keeps next-month partitions created.
- Partitions older than `admin.audit.online_retention_days` (`PROVISIONAL`, 365) are exported to private, encrypted object storage with a manifest (`AdminAuditArchive`: range, `entryCount`, `firstSeq`, `lastSeq`, `contentHash`, `storageLocation`), **verified** (recomputed hashes match, seals cover the range), and only then **detached**. A detach of an unverified partition is refused.
- Archived data stays readable through a restore request, which is itself audited (`admin.audit.queried`).
- **No purge job exists.** Nothing is deleted until `admin.audit.retention_months` is set after legal review. When it is set, a separate, maker-checker-gated retention action drops whole expired archives. Legal holds (`AdminAuditArchive.legalHold`) block any drop (Part 27 (Security & GDPR) §16 "Support legal holds").
- Deactivating or erasing an account never removes its audit history (11.7).

### 6.9 Query and Access

| Need | Route | Access |
|---|---|---|
| An administrator sees their own activity | `GET /admin/accounts/me/activity` | Any activated admin. Own entries only. No extra permission |
| Investigator searches by actor, target, resource, event, period | `GET /admin/audit-logs` | `admin:audit-log:view` (T2). A filter by `targetUserId` or `actorUserId` writes a `DataAccessLog` entry and an `admin.audit.queried` entry |
| A resource's timeline | `GET /admin/audit-logs/by-resource/:resourceType/:resourceId` | `admin:audit-log:view` |
| Export | `POST /admin/audit-logs/exports` | `admin:audit-log:export` (`SA`), `ALE` step-up, maker-checker `SENSITIVE_DATA_EXPORT` |
| Integrity | `POST /admin/audit-logs/verify` | `admin:audit-log:verify` |

Rules: cursor pagination (`createdAt`/`seq`, not offsets, because of volume), a hard maximum range per query (`ADMIN_AUDIT_RANGE_TOO_LARGE`), no free-text search over `reason` in the baseline, severity visible to all viewers, and `entryHash` visible only to verifiers. **No endpoint ever returns another admin's `ipAddress`**, because none is stored.

### 6.10 Relationship With Part 32 (Reporting & Analytics)

- Part 32 (Reporting & Analytics) §19 asks for admin-activity analytics for `SUPER_ADMIN`. It **does not read the table directly**. It calls `AdminAuditService.aggregate({ groupBy, from, to, filters })`, a bounded read contract returning counts by event type, actor, day and severity. It never returns row content.
- Admin activity analytics appear under `admin:admin-activity-report:view` (`SA`). Nothing here creates an analytics table.
- Audit exports reuse Reporting's `ReportExport` pipeline and its statuses (`PENDING`, `PROCESSING`, `COMPLETED`, `FAILED`, `EXPIRED`) with `reportType = ADMIN_AUDIT_LOG`. The generator reads the log in a bounded, audited job in the `report-queue`. The gate and the permission are this module's.

---

## 7. Admin Dashboard & Operational Overview Contracts

### 7.1 Principle: Work Queues, Not Analytics

The dashboard summary shows **what needs an administrator's attention now**: counts of items waiting, their age and health signals. It does not compute trends, revenue or KPIs. Those belong to Part 32 (Reporting & Analytics).

| | Admin dashboard summary (this module) | Part 32 (Reporting & Analytics) |
|---|---|---|
| Content | Pending work and health: "12 Operators awaiting review", "3 refunds awaiting approval", oldest item age | Trends, growth, revenue, performance, reconciliation reports |
| Source | The **owning module's authoritative table**, through a cheap indexed count | Reporting's own analytics storage fed by the outbox |
| Freshness | `LIVE` (counts) | `AGGREGATED` (periodic). Each metric exposes its freshness (Part 32 (Reporting) §31) |
| Contains money amounts | No. Counts and ages only | Yes, under report permissions |
| Contains PII | Never | Per report rules |
| Failure effect | A section degrades. The rest renders | Not affected |

This module owns **no analytics table** and never duplicates a Reporting aggregate. Where Reporting already publishes a number the dashboard needs (for example dispatch failure rate), the provider calls Reporting's read contract and returns it as `AGGREGATED`.

### 7.2 Section Provider Contract

```ts
interface DashboardSectionProvider {
  readonly sectionKey: string;                       // unique, lowercase.snake
  readonly requiredPermissions: readonly string[];   // ANY of these makes the section visible
  readonly freshness: 'LIVE' | 'AGGREGATED';
  getSummary(ctx: AuthContext, opts: { signal: AbortSignal }): Promise<DashboardSectionResult>;
}

interface DashboardSectionResult { asOf: string; metrics: DashboardMetric[] }

interface DashboardMetric {
  key: string;                                        // e.g. 'operators_awaiting_review'
  value: number;
  unit: 'COUNT' | 'MINUTES' | 'PERCENT';
  oldestItemAgeMinutes?: number;
  attention?: 'NORMAL' | 'ATTENTION' | 'CRITICAL';   // computed by the provider from its own thresholds
  deepLink?: { route: string; query?: Record<string, string> };  // a route name, never a URL with personal data
}
```

Rules:

- A provider **never accepts** a client-supplied scope or permission. It reads the `AuthContext` only to decide what to return.
- A provider reads only its own module's data (or calls another module's read contract) and **never writes**.
- A provider returns counts and ages. Never rows, names, amounts or identifiers of people.
- Providers register at startup through `DashboardRegistry.register(provider)`. A module that is not deployed or enabled registers nothing and its section is absent.

### 7.3 Section Catalogue

| `sectionKey` | Provider | Visible with (any) | Metrics (minimum) | Freshness |
|---|---|---|---|---|
| `approvals` | **This module** | `admin:approval:view` | Requests awaiting **my** decision, my pending requests, requests expiring within 24 hours, requests stuck after an execution failure | `LIVE` |
| `compliance` | Parts 2, 5, 9, 11 | `admin:operator:review`, `admin:driver-document:view`, `admin:vehicle-document:view` | Operator submissions awaiting review, driver and vehicle documents pending verification, documents expiring soon, Drivers blocked by eligibility | `LIVE` |
| `rides` | Parts 13, 14 | `admin:ride:view`, `admin:dispatch:view` | Active rides, rides without a Driver for longer than the dispatch window, failed dispatch sessions | `LIVE` (counts) and `AGGREGATED` (rates, from Reporting) |
| `support` | Part 31 (Support & Dispute) | `admin:support-ticket:view` | Open tickets, escalated tickets, tickets near or past SLA, unassigned tickets | `LIVE` |
| `finance` | Parts 17–21 | `admin:refund:view`, `admin:payout:view`, `admin:settlement:view`, `admin:payment-reconciliation:view` | Refunds awaiting review, payouts awaiting approval, settlements awaiting approval, failed payouts, unresolved reconciliation discrepancies (counts and oldest age only) | `LIVE` |
| `privacy_security` | Part 27 (Security & GDPR) | `admin:privacy-request:view`, `admin:security-incident:view` | Privacy requests due within their deadline window, open incidents by severity | `LIVE` |
| `platform` | Part 25 (Global Settings), Part 33 (Background Jobs) | `admin:setting:view` | Critical settings still `UNSET` or `PROVISIONAL`, dead-letter queue depth, failing repeatable jobs | `LIVE` |
| `admin_security` | **This module** | `admin:account:view` | Eligible `SUPER_ADMIN` count against the quorum of two, admin accounts in `MFA_PENDING`, dormant admin accounts, permission or template drift, emergency suspensions in the last 7 days, audit integrity status | `LIVE` |

Each metric's route and permission are the provider's. A caller who lacks the permission for a section does not see the section (it is omitted, not an error).

### 7.4 Composition and Failure Behaviour

1. `GET /admin/dashboard/summary` runs the providers the caller may see **in parallel**, each with a timeout of `admin.dashboard.provider_timeout_ms` (`PROVISIONAL`, 800) and an `AbortSignal`.
2. A provider that times out or throws yields `{ sectionKey, status: 'UNAVAILABLE' }`. The response is still `200`. Errors from a provider are logged with the `correlationId` and never returned.
3. The result is cached in Redis for `admin.dashboard.cache_ttl_seconds` (`PROVISIONAL`, 30) under `cache:admin:dashboard:{permissionSetHash}`. The key depends on the **set of visible sections**, not on the user, so no personal data is cached. Redis is never authoritative (Part 22 (System Architecture) §8.3). A cache miss or outage recomputes. The `approvals` section is **not** cached because it is personal to the caller.
4. Every section reports `asOf` and `freshness`. The response also carries an overall `generatedAt`.
5. The endpoint does not write an audit entry per call. It contains no personal data and no money.

```ts
// GET /api/v1/admin/dashboard/summary  →  ApiResponse<DashboardSummary>
interface DashboardSummary {
  generatedAt: string;
  sections: Array<{
    sectionKey: string;
    status: 'OK' | 'UNAVAILABLE';
    freshness: 'LIVE' | 'AGGREGATED';
    asOf?: string;
    metrics?: DashboardMetric[];
  }>;
}
```

### 7.5 What the Dashboard Must Not Do

- It must not query another module's tables. It calls provider contracts.
- It must not hold or compute financial totals, revenue or conversion KPIs (Part 32 (Reporting) §31: payment volume must not be treated as platform revenue).
- It must not perform an action. Actions go through each domain's own route with its own permission, step-up and audit.
- It must not expose any person's identifier, name or contact.

---

## 8. Data Models

Conceptual Prisma models. Names are PascalCase singular, fields are `camelCase`, enums are `UPPER_SNAKE_CASE`, all timestamps are UTC. As in the Part 23 (Authentication) and Part 26 (Customer) specifications, the docs define no ID type or `@map` convention, so `ID` below means "primary key per the project's ID convention" (Part 23 (Authentication) Q-AU-1). Nothing here claims these models already exist. Money columns follow the project money convention, which Part 22 (System Architecture) §6.3 leaves open.

### 8.1 Enums

```ts
enum AdminDepartment { OPERATIONS COMPLIANCE SUPPORT FINANCE SECURITY_PRIVACY PLATFORM_ADMINISTRATION }
enum AdminOnboardingStatus { INVITED MFA_PENDING ACTIVATED }
enum MakerCheckerStatus { PENDING APPROVED REJECTED EXPIRED CANCELLED }
enum MakerCheckerCloseReason { NONE CHECKER_REJECTED EXECUTION_STALE TIMEOUT MAKER_WITHDREW MAKER_DEACTIVATED
                               SUBJECT_CHANGED POLICY_CHANGED ADMIN_CANCELLED }
enum MakerCheckerRequestSource { ADMIN END_USER SYSTEM }
enum MakerCheckerActionType {
  ADMIN_SUPER_ADMIN_CREATE ADMIN_TIER_CHANGE ADMIN_PERMISSION_CHANGE_HIGH_PRIVILEGE ADMIN_SUPER_ADMIN_DEACTIVATE
  ADMIN_SUPER_ADMIN_REACTIVATE ADMIN_MFA_RESET ADMIN_ROLE_TEMPLATE_CHANGE ADMIN_IP_ALLOWLIST_CHANGE
  WALLET_MANUAL_ADJUSTMENT EARNING_MANUAL_ADJUSTMENT OPERATOR_FINANCIAL_ADJUSTMENT REFUND_APPROVAL PAYOUT_APPROVAL
  PAYOUT_OVERRIDE FINANCIAL_HOLD_RELEASE SETTLEMENT_APPROVAL SETTING_CHANGE FEATURE_FLAG_RELEASE
  PRICING_CONFIG_ACTIVATION PRIVACY_ERASURE_APPROVAL SENSITIVE_DATA_EXPORT RIDE_EXCEPTIONAL_TERMINATION
}
enum AdminAuditActorType { ADMIN SUPER_ADMIN SYSTEM }
enum AdminAuditAction { CREATE UPDATE STATUS_CHANGE GRANT REVOKE APPROVE REJECT CANCEL EXECUTE OVERRIDE EXPORT VERIFY DENY }
enum AdminAuditResult { SUCCESS FAILURE DENIED }
enum AdminAuditSeverity { INFO NOTICE HIGH CRITICAL }
```

`GateMode` and `PermissionTier` are code-level types, not database enums.

### 8.2 `AdminProfile`

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK. Used for assignment references from other modules |
| `userId` | ID | FK `User`. **Unique, immutable**. Must hold `ADMIN` or `SUPER_ADMIN` |
| `displayName` | String | Personal data. Nulled on anonymization |
| `department` | AdminDepartment | Label only |
| `jobTitle` | String? | Personal data. Nulled on anonymization |
| `onboardingStatus` | AdminOnboardingStatus | Default `INVITED`. A mirror, never the authority |
| `onboardingStatusChangedAt` | DateTime | |
| `activatedAt` | DateTime? | Set when first reaching `ACTIVATED` |
| `extraPermissionCodes` | String[] | Codes granted beyond templates. Validated at write |
| `desiredPermissionsDigest` | String? | SHA-256 of the last computed desired set. Used for drift detection |
| `lastDriftCheckAt` | DateTime? | |
| `createdByUserId` | ID? | FK `User`. Null for bootstrap |
| `creationApprovalId` | ID? | FK `MakerCheckerRequest`. Set for `SUPER_ADMIN` creation |
| `anonymizedAt` | DateTime? | |
| `version` | Int | Optimistic lock. Default 0 |
| `createdAt`, `updatedAt` | DateTime | |

Constraints and indexes: unique `(userId)`. Indexes `(department)`, `(onboardingStatus)`. The row is **never deleted**: it is anonymized (11.7). The role of the linked `User` is checked by the service and by a reconciliation job, because a foreign key cannot express it.

### 8.3 `AdminRoleTemplate` and `AdminTemplateAssignment`

**AdminRoleTemplate**

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `code` | String | Unique. `UPPER_SNAKE_CASE`. Immutable |
| `name` | String | |
| `description` | String | |
| `departmentHint` | AdminDepartment? | Suggestion only |
| `permissionCodes` | String[] | Non-empty. Each registered, active, `PLATFORM`, not `SA` |
| `version` | Int | Starts at 1. Increases on every permission change |
| `isSystem` | Boolean | Seeded by code. Cannot be deleted |
| `isActive` | Boolean | Default true |
| `createdByUserId`, `updatedByUserId` | ID? | FK `User`. Null for system seeding |
| `createdAt`, `updatedAt`, `deactivatedAt` | DateTime / DateTime / DateTime? | |

Constraints: unique `(code)`. `CHECK (cardinality("permissionCodes") > 0)`. Templates are deactivated, never deleted. The permission list is validated in the service and re-validated by the nightly reconciliation, because a foreign key cannot reference array elements.

**AdminTemplateAssignment**

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `adminProfileId` | ID | FK `AdminProfile` |
| `templateId` | ID | FK `AdminRoleTemplate` |
| `appliedVersion` | Int | Template `version` last applied |
| `assignedByUserId` | ID | FK `User` |
| `assignedAt` | DateTime | |
| `revokedAt` | DateTime? | |
| `revokedByUserId` | ID? | FK `User` |

Constraints: partial unique `(adminProfileId, templateId) WHERE "revokedAt" IS NULL`, raw SQL migration, because Prisma cannot declare partial indexes. Indexes: `(templateId, revokedAt)`, `(adminProfileId, revokedAt)`.

### 8.4 `AdminAuditLog` (Authoritative)

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | Part of the primary key `(id, occurredAt)` because the table is partitioned |
| `seq` | BigInt | Generated identity. Strictly increasing per insert. Used to order seals |
| `occurredAt` | DateTime | UTC time of the action. For event-driven writes, the source event's `occurredAt`. Partition key |
| `recordedAt` | DateTime | Default `now()` at insert |
| `actorType` | AdminAuditActorType | `ADMIN`, `SUPER_ADMIN`, or `SYSTEM` |
| `actorUserId` | ID? | FK `User` (no cascade). Null when `SYSTEM` |
| `actorAdminProfileId` | ID? | FK `AdminProfile` |
| `actorRole` | UserRole? | `ADMIN` or `SUPER_ADMIN` |
| `sessionId` | ID? | The admin's `UserSession`. Joins to IP and user agent in the security records |
| `module` | String | Owning module (`wallet`, `refund`, `operator`, `admin`, `config`, …) |
| `eventType` | String | `lowercase.dotted` (6.2) |
| `action` | AdminAuditAction | |
| `resourceType` | String | |
| `resourceId` | String? | |
| `targetUserId` | ID? | Affected account or data subject. ID only |
| `result` | AdminAuditResult | |
| `severity` | AdminAuditSeverity | |
| `permissionCode` | String? | The `admin:*` code used |
| `stepUpScope` | String? | |
| `stepUpVerifiedAt` | DateTime? | |
| `reason` | String? | 3–500 characters. Required for T2 and T3 |
| `changedFields` | String[] | Field paths changed |
| `beforeSummary` | Json? | Allow-listed, masked, ≤ 8 KB |
| `afterSummary` | Json? | Same |
| `makerCheckerRequestId` | ID? | FK `MakerCheckerRequest` |
| `correlationId` | String | |
| `requestId` | String? | |
| `sourceEventId` | String? | For consumer and job writes |
| `correctsEntryId` | ID? | The entry this one corrects. The original is never changed |
| `schemaVersion` | Int | Version of the canonical hashing form |
| `entryHash` | String | SHA-256 of the canonical content |

Constraints and rules (raw SQL migration):

- `PARTITION BY RANGE ("occurredAt")`, one partition per month. Prisma maps the parent table. Partition creation, `REVOKE`s and triggers are SQL, not Prisma.
- Unique `(module, sourceEventId, occurredAt)` where `sourceEventId IS NOT NULL`.
- `CHECK (actorType = 'SYSTEM' OR "actorUserId" IS NOT NULL)`.
- Reason enforcement for T2 and T3 lives in the service, not in a `CHECK`, because the tier depends on the permission code.
- `BEFORE UPDATE OR DELETE` trigger raising an exception. `REVOKE UPDATE, DELETE, TRUNCATE` from the application role.
- Indexes: `(occurredAt DESC)`, `(actorUserId, occurredAt DESC)`, `(targetUserId, occurredAt DESC)`, `(resourceType, resourceId, occurredAt DESC)`, `(eventType, occurredAt DESC)`, `(makerCheckerRequestId)`, `(correlationId)`, partial `(severity, occurredAt DESC) WHERE severity IN ('HIGH','CRITICAL')`, `(seq)`.
- Foreign keys on `actorUserId`, `targetUserId` and `makerCheckerRequestId` are `ON DELETE RESTRICT`. Those parents are never deleted (`User` is anonymized, requests are immutable).

### 8.5 `AdminAuditSeal` and `AdminAuditArchive`

**AdminAuditSeal** (append-only)

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `fromSeq`, `toSeq` | BigInt | Inclusive range of `AdminAuditLog.seq` |
| `entryCount` | Int | |
| `rootHash` | String | SHA-256 over the entries' `entryHash` values in `seq` order |
| `previousSealHash` | String? | Null only for the first seal |
| `sealHash` | String | SHA-256 over `previousSealHash`, `rootHash`, `fromSeq`, `toSeq`, `sealedAt` |
| `sealedAt` | DateTime | |
| `anchorRef` | String? | Optional external timestamp or write-once object reference |

Unique `(fromSeq)`, unique `(sealHash)`. Not updated or deleted by application code.

**AdminAuditArchive** (metadata for archived partitions)

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `partitionName` | String | Unique |
| `rangeFrom`, `rangeTo` | DateTime | |
| `entryCount` | Int | |
| `firstSeq`, `lastSeq` | BigInt | |
| `contentHash` | String | Hash of the exported file |
| `storageLocation` | String | Private, encrypted object-store key |
| `encryptionKeyRef` | String | Reference to key metadata (Part 27 (Security & GDPR) §23.10). Never the key |
| `archivedAt` | DateTime | |
| `verifiedAt` | DateTime | Set before the partition is detached |
| `legalHold` | Boolean | Default false. Blocks any drop |
| `legalHoldReason` | String? | |

This is mutable administrative metadata (only `legalHold` and its reason change). It is not the audit content.

### 8.6 `MakerCheckerRequest`

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `actionType` | MakerCheckerActionType | |
| `status` | MakerCheckerStatus | Default `PENDING` |
| `closeReason` | MakerCheckerCloseReason | Default `NONE` |
| `requestSource` | MakerCheckerRequestSource | |
| `subjectType` | String | Domain type of the subject (for example `WalletAdjustment`, `Refund`, `SettingChange`) |
| `subjectId` | String | |
| `subjectUserId` | ID? | FK `User`. The account that benefits from or is changed by the action |
| `subjectVersion` | String? | Version or snapshot ID the maker saw (5.5) |
| `requestedByUserId` | ID? | FK `User`. Null for a system request |
| `requestedAt` | DateTime | |
| `requestReason` | String | 3–500 characters |
| `gateMode` | String | `ALWAYS`, `THRESHOLD`, `RULE`, `DEFINITION` |
| `policySnapshot` | Json | Threshold, setting version and rule inputs used (5.4) |
| `amount`, `currency` | Money? / String? | For threshold reporting. Per the project money convention |
| `checkerRule` | String | The required checker: a permission code, or `SUPER_ADMIN` |
| `payload` | Json | Canonical, sanitized snapshot. No personal data beyond IDs |
| `payloadSecure` | Bytes? | Envelope-encrypted values the executor needs (for example a new admin's e-mail). Set to `NULL` when the request leaves `PENDING` |
| `payloadHash` | String | SHA-256 over canonical `payload` and the `payloadSecure` digest |
| `expiresAt` | DateTime | |
| `requesterStepUpScope`, `requesterStepUpVerifiedAt` | String? / DateTime? | |
| `decidedByUserId` | ID? | FK `User` |
| `decidedAt` | DateTime? | |
| `decisionNote` | String? | 3–500 characters. Required on rejection |
| `deciderStepUpScope`, `deciderStepUpVerifiedAt` | String? / DateTime? | |
| `closedAt` | DateTime? | Set for every terminal state |
| `executedAt` | DateTime? | Set when `APPROVED` |
| `executionRef` | Json? | IDs of the records the executor created or changed |
| `idempotencyKey` | String? | |
| `requestId`, `correlationId` | String | |
| `version` | Int | Optimistic lock. Default 0 |
| `createdAt`, `updatedAt` | DateTime | |

Constraints and indexes (raw SQL where Prisma cannot express them):

- Partial unique `(actionType, subjectType, subjectId) WHERE status = 'PENDING'`. One pending request per subject and type.
- Unique `(requestedByUserId, idempotencyKey)` where the key is present.
- `CHECK (decidedByUserId IS NULL OR requestedByUserId IS NULL OR decidedByUserId <> requestedByUserId)`.
- `CHECK (decidedByUserId IS NULL OR subjectUserId IS NULL OR decidedByUserId <> subjectUserId)`.
- `CHECK (status <> 'PENDING' OR (decidedByUserId IS NULL AND decidedAt IS NULL AND executedAt IS NULL))`.
- `CHECK (status NOT IN ('APPROVED','REJECTED') OR (decidedByUserId IS NOT NULL AND decidedAt IS NOT NULL))`.
- `CHECK (status <> 'APPROVED' OR executedAt IS NOT NULL)`.
- `BEFORE UPDATE` trigger: once `status <> 'PENDING'`, no column may change, **except** `payloadSecure` going from non-null to `NULL`. The trigger also re-checks rules 1 and 2 of 5.3 against `requestedByUserId` and `subjectUserId` on the transition to `APPROVED`.
- Indexes: partial `(expiresAt) WHERE status = 'PENDING'`, `(status, actionType, requestedAt DESC)`, `(requestedByUserId, status)`, `(subjectType, subjectId)`, `(decidedByUserId)`.
- Rows are never deleted by application code. Retention follows the audit retention decision (Q-AD-12).

**Extension path.** If the business requires two approvers in a high-value band (Q-AD-2), add `MakerCheckerDecision(requestId, decidedByUserId, decision, decidedAt)` with unique `(requestId, decidedByUserId)` and a `requiredApprovals` column. The baseline needs one decision, so it stays on the request row.

### 8.7 `AdminIpAllowlistEntry`

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `adminProfileId` | ID? | FK `AdminProfile`. Null means a global entry |
| `scopeKey` | String | `'GLOBAL'` or the `adminProfileId`. Makes the unique key null-safe |
| `cidr` | String | Valid IPv4 or IPv6 CIDR. Validated |
| `label` | String | A place or network description. No personal data |
| `createdByUserId` | ID | FK `User` |
| `createdAt` | DateTime | |
| `revokedAt` | DateTime? | |
| `revokedByUserId` | ID? | FK `User` |
| `approvalId` | ID? | FK `MakerCheckerRequest` |

Constraints: partial unique `(scopeKey, cidr) WHERE "revokedAt" IS NULL`. Index `(scopeKey, revokedAt)`. Entries are classified `CONFIDENTIAL` because addresses of staff networks are security data.

### 8.8 Models Referenced, Not Defined Here

| Model | Owner |
|---|---|
| `User`, `UserRoleBinding`, `Permission`, `UserPermission`, `MfaCredential`, `VerificationToken` | Part 23 (Authentication, Users & RBAC) §7.1 |
| `UserSession` | Part 27 (Security & GDPR) §23.1 |
| `SecurityAuditLog`, `DataAccessLog`, `SecurityIncident`, `PrivacyRequest` | Part 27 (Security & GDPR) §23 |
| `SettingChangeHistory` (gains `makerCheckerRequestId`), `SystemSetting`, `FeatureFlag` | Part 25 (Global Settings) §6 |
| `ReportExport`, `AnalyticsEvent` | Part 32 (Reporting & Analytics) §22 |
| `OutboxEvent`, `BackgroundJobReference` | Roadmap §9.2 |

---

## 9. API Endpoints & Internal Module Contracts

### 9.1 Conventions

- Base path `/api/v1/admin`. Every response uses `ApiResponse<T>` (Part 22 (System Architecture) §12.2). List endpoints return `meta.page`, `meta.limit`, `meta.total`, except the audit log, which uses cursors (6.9).
- Every route is declared with the Authentication pipeline:

  ```ts
  protect({ roles: ['ADMIN', 'SUPER_ADMIN'], permission: '<code>', ownership: 'NONE', stepUp: '<scope>' })
  ```

  `ownership: 'NONE'` is declared explicitly because these are platform-level resources. `AdminAccessPolicy` (11.1) runs as part of layer 2 for every admin route.
- Mutations require `reason` (T2 and T3), `expectedVersion` where the record has a `version`, and an `Idempotency-Key` header on `POST` operations that create a request or a record (Roadmap §10.5).
- A gated action returns **`202 Accepted`** with `{ approvalId, status: 'PENDING', expiresAt }` and has not happened yet (5.6).
- Errors use the codes in 12.1. The error body extension is the one proposed by Part 23 (Authentication) §8 (`ApiErrorBody`).
- Rate limits are applied per admin and per route class and fail **closed** if Redis is unavailable for T2 and T3 routes (`ratelimit:admin-approval-decide:{userId}`, `ratelimit:admin-audit-export:{userId}`).

### 9.2 `/api/v1/admin/accounts`

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/accounts` | `admin:account:view`. Filters: `role`, `status`, `department`, `templateCode`, `onboardingStatus`, `q`. Paginated | List admin accounts. Status comes from `User` through `UserLifecycleService`. Contacts masked |
| POST | `/accounts` | `admin:user:create-admin` (`SA`) + step-up `ADMIN_PERMISSION_CHANGE` | Create an admin. `201` for `ADMIN`, `202` for `SUPER_ADMIN` (5.5) |
| GET | `/accounts/me` | Any activated admin | Own profile, templates, enforced permissions (codes only), onboarding status |
| PATCH | `/accounts/me` | Any activated admin | Own `displayName` |
| GET | `/accounts/me/activity` | Any activated admin | Own `AdminAuditLog` entries (6.9) |
| GET | `/accounts/:adminProfileId` | `admin:account:view` | Profile detail with `sodWarnings` and drift flags |
| PATCH | `/accounts/:adminProfileId` | `admin:account:update` (`SA`) | `displayName`, `department`, `jobTitle` |
| GET | `/accounts/:adminProfileId/effective-permissions` | `admin:permission:view` | Enforced set, desired set, difference (2.5) |
| POST | `/accounts/:adminProfileId/suspend` | `admin:account:manage-status` (`SA`) + step-up `PRIVILEGED_ACCOUNT_DEACTIVATION` | A4, A5. `emergency` is derived from the target tier, never sent by the client |
| POST | `/accounts/:adminProfileId/reactivate` | Same, step-up `ADMIN_PERMISSION_CHANGE` | A6 (`200`), A7 (`202`) |
| POST | `/accounts/:adminProfileId/deactivate` | Same, step-up `PRIVILEGED_ACCOUNT_DEACTIVATION` | A8 (`200`), A9 (`202`) |
| POST | `/accounts/:adminProfileId/tier` | `admin:account:change-tier` (`SA`) + step-up `ADMIN_PERMISSION_CHANGE` | A11. Always `202` |
| POST | `/accounts/:adminProfileId/mfa-reset` | `admin:account:mfa-reset` (`SA`) + step-up `ACCOUNT_SECURITY_CHANGE` | Always `202` (5.5) |
| POST | `/accounts/:adminProfileId/templates` | `admin:permission:manage` (`SA`) + step-up `ADMIN_PERMISSION_CHANGE` | Assign a template. `200`, or `202` when it widens a T3 code |
| DELETE | `/accounts/:adminProfileId/templates/:templateCode` | Same | Revoke an assignment |
| POST | `/accounts/:adminProfileId/resend-activation` | `admin:user:create-admin` + step-up | Re-issue the activation link while `INVITED` |
| POST | `/accounts/:adminProfileId/revoke-sessions` | `admin:session:revoke` + step-up `ACCOUNT_SECURITY_CHANGE` | Force logout (delegates to Part 27 (Security & GDPR)) |

```ts
interface CreateAdminAccountRequest {
  email: string;
  role: 'ADMIN' | 'SUPER_ADMIN';
  displayName: string;
  department: AdminDepartment;
  jobTitle?: string;
  templateCodes: string[];
  extraPermissionCodes?: string[];
  reason: string;
}
// 201 (ADMIN):       { adminProfileId, userId, onboardingStatus: 'INVITED' }
// 202 (SUPER_ADMIN): { approvalId, status: 'PENDING', expiresAt }

interface ChangeAdminStatusRequest { reason: string; expectedVersion: number }
// 200: { adminProfileId, accountStatus, version, quorumWarning?: boolean }
// 202: { approvalId, status: 'PENDING', expiresAt }

interface ChangeAdminTierRequest { targetRole: 'ADMIN' | 'SUPER_ADMIN'; reason: string; expectedVersion: number }
```

The `/accounts` routes **call the same Authentication contracts** as `/api/v1/users/...`. They never write `User` or `UserPermission` themselves (delta 8).

### 9.3 `/api/v1/admin/permissions`

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/permissions` | `admin:permission:view`. Filters: `area`, `tier`, `grantableToAdmin`, `q` | The catalogue: `code`, `area`, `tier`, `isSensitive`, `stepUpScope`, `saOnly`, `gate`, `isActive`, `basis` |
| GET | `/permissions/:code` | `admin:permission:view` | One code, with the templates that contain it and the action types that use it |
| GET | `/permissions/accounts/:adminProfileId` | `admin:permission:view` | An admin's grants with `grantedByUserId`, `grantedAt`, `revokedAt` |
| PUT | `/permissions/accounts/:adminProfileId` | `admin:permission:manage` (`SA`) + step-up `ADMIN_PERMISSION_CHANGE` | Replace `extraPermissionCodes`. `200`, or `202` for `ADMIN_PERMISSION_CHANGE_HIGH_PRIVILEGE` |
| POST | `/permissions/diff` | `admin:permission:view` | Dry run. Returns added and removed codes, whether approval is needed, `sodWarnings`, and rule violations. Changes nothing |

```ts
interface SetExtraPermissionsRequest { permissionCodes: string[]; reason: string; expectedVersion: number }
interface PermissionDiffResponse {
  added: string[]; removed: string[];
  requiresApproval: boolean; approvalActionType?: MakerCheckerActionType;
  sodWarnings: string[]; violations: Array<{ code: string; rule: 'G1' | 'G2' | 'G3' | 'G4' }>;
}
```

### 9.4 `/api/v1/admin/role-templates`

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/role-templates` | `admin:role-template:view` | List, with `version`, `isSystem`, `assignmentCount` |
| GET | `/role-templates/:code` | `admin:role-template:view` | Detail with permission codes |
| POST | `/role-templates` | `admin:role-template:manage` (`SA`) + step-up | Create a custom template |
| PATCH | `/role-templates/:code` | Same | New version. `200`, or `202` when it adds a T3 code |
| POST | `/role-templates/:code/deactivate` | Same | Stop new assignments |
| POST | `/role-templates/:code/apply` | Same | Re-apply the current version to assigned admins (copy on assign). `202` when it widens T3 |
| GET | `/role-templates/:code/assignments` | `admin:role-template:view` | Assigned admins and their `appliedVersion` (drift) |

### 9.5 `/api/v1/admin/approvals`

There is **no** generic `POST /approvals`. Requests are created only through the owning action's route or a domain module's contract, so that the executor validates the payload.

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/approvals` | `admin:approval:view`. Filters: `scope` (`awaiting_me`, `mine`, `all`), `status`, `actionType`, `subjectType`, `subjectId`, `from`, `to`. `all` needs `admin:approval:view-all` | List. `awaiting_me` returns only requests the caller is eligible to decide and did not make |
| GET | `/approvals/:approvalId` | `admin:approval:view` and eligibility or ownership | Detail: sanitized `payload`, `payloadHash`, `policySnapshot`, `checkerRule`, timeline, `expiresAt`, linked audit entries |
| POST | `/approvals/:approvalId/approve` | Dynamic: the request's `checkerRule`. Step-up of the request's scope, verified in the service | Body `{ expectedPayloadHash, note? }`. The decision transaction in 12.4 |
| POST | `/approvals/:approvalId/reject` | Same | Body `{ note }` (required) |
| POST | `/approvals/:approvalId/cancel` | The maker, or `admin:approval:cancel-any` | Body `{ reason }` |
| GET | `/approvals/policies` | `admin:approval:view` | Read-only view of every action type: gate mode, threshold setting keys (values masked unless allowed), checker rule, expiry, step-up scope, and whether the policy is `UNSET` |

```ts
interface ApprovalDecisionRequest { expectedPayloadHash: string; note?: string }
// 200: { approvalId, status: 'APPROVED', decidedAt, executionRef }
// 409 ADMIN_APPROVAL_PAYLOAD_CHANGED | ADMIN_APPROVAL_STALE | ADMIN_APPROVAL_NOT_PENDING | ADMIN_APPROVAL_EXPIRED
// 403 ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN | ADMIN_APPROVAL_SUBJECT_SELF_FORBIDDEN | ADMIN_APPROVAL_NOT_ELIGIBLE
```

The policy values themselves are edited through Part 25 (Global Settings) (`admin.approval.*`). Nothing under `/approvals` changes policy.

### 9.6 `/api/v1/admin/audit-logs`

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/audit-logs` | `admin:audit-log:view` (T2). Filters: `from`, `to` (required, bounded), `actorUserId`, `targetUserId`, `module`, `eventType` (prefix), `resourceType`, `resourceId`, `result`, `severity`, `makerCheckerRequestId`, `correlationId`. Cursor pagination | Search. A person filter writes `DataAccessLog` and `admin.audit.queried` |
| GET | `/audit-logs/:entryId` | `admin:audit-log:view` | One entry. `entryHash` returned only to holders of `admin:audit-log:verify` |
| GET | `/audit-logs/by-resource/:resourceType/:resourceId` | `admin:audit-log:view` | Timeline of one resource, oldest first |
| POST | `/audit-logs/exports` | `admin:audit-log:export` (`SA`) + step-up `AUDIT_LOG_EXPORT`. Maker-checker `SENSITIVE_DATA_EXPORT` | Asynchronous export. Always `202` |
| GET | `/audit-logs/exports/:exportId` | Requester or `admin:audit-log:export` | Status (`PENDING`, `PROCESSING`, `COMPLETED`, `FAILED`, `EXPIRED`) |
| GET | `/audit-logs/exports/:exportId/download` | Requester, with fresh step-up | Temporary signed link with expiry. Audited |
| POST | `/audit-logs/verify` | `admin:audit-log:verify` | Body `{ from, to }`. Recomputes hashes and seals for the range and returns `{ checkedCount, status, findings[] }` |

There are **no** `PUT`, `PATCH` or `DELETE` routes under `/audit-logs`.

### 9.7 `/api/v1/admin/dashboard` and `/api/v1/admin/ip-allowlist`

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/dashboard/summary` | `admin:dashboard:view`. Sections filtered by their own permissions | Work-queue summary (7) |
| GET | `/ip-allowlist` | `admin:account:view` | Entries (global and per admin) and the current mode |
| POST | `/ip-allowlist` | `admin:ip-allowlist:manage` (`SA`) + step-up | Add an entry. `202` when it is required by 11.4 |
| DELETE | `/ip-allowlist/:entryId` | Same | Revoke an entry. `202` under the same rule |

### 9.8 Internal TypeScript Module Contracts

Modules communicate through these contracts, not through HTTP (Roadmap §12).

```ts
// Audit. Provided by this module. Used by every module that performs an administrative action.
interface AdminAuditService {
  record(tx: Tx, entry: AdminAuditEntryInput): Promise<{ entryId: string }>;
  recordDenied(entry: AdminAuditEntryInput): Promise<void>;      // outside a transaction, best effort, rate limited
  query(ctx: AuthContext, q: AdminAuditQuery): Promise<{ items: AdminAuditEntryView[]; nextCursor?: string }>;
  timeline(ctx: AuthContext, resourceType: string, resourceId: string): Promise<AdminAuditEntryView[]>;
  aggregate(q: AdminAuditAggregateQuery): Promise<AdminAuditAggregate[]>;   // for Reporting. Counts only
  verifyRange(range: { from: Date; to: Date }): Promise<AdminAuditVerification>;
}

interface AdminAuditEntryInput {
  actor: { type: AdminAuditActorType; userId?: string; adminProfileId?: string; role?: UserRole; sessionId?: string };
  module: string;
  eventType: string;                       // lowercase.dotted
  action: AdminAuditAction;
  resourceType: string;
  resourceId?: string;
  targetUserId?: string;
  result: AdminAuditResult;
  severity?: AdminAuditSeverity;           // defaults from the permission tier
  permissionCode?: string;
  stepUp?: { scope: string; verifiedAt: Date };
  reason?: string;
  changes?: { before?: unknown; after?: unknown };   // passed through the registered AuditProjection
  makerCheckerRequestId?: string;
  correlationId: string;
  requestId?: string;
  sourceEventId?: string;
  correctsEntryId?: string;
}

interface AuditProjectionRegistry {
  register(p: {
    resourceType: string;
    fields: Array<{ path: string; classification: 'PUBLIC' | 'INTERNAL' | 'CONFIDENTIAL' | 'HIGHLY_SENSITIVE';
                    mask: 'NONE' | 'MASK' | 'HASH' | 'OMIT' }>;
  }): void;
}

// Maker-checker. Provided by this module.
interface MakerCheckerService {
  submit(tx: Tx, input: {
    actionType: MakerCheckerActionType; subjectType: string; subjectId: string; subjectUserId?: string;
    subjectVersion?: string; payload: Record<string, unknown>; payloadSecure?: Uint8Array;
    amount?: Money; gate: GateDecision; reason: string;
    requestedBy: { userId?: string; source: MakerCheckerRequestSource }; idempotencyKey?: string;
  }): Promise<{ approvalId: string; expiresAt: Date; payloadHash: string }>;
  approve(ctx: AuthContext, approvalId: string, input: { expectedPayloadHash: string; note?: string }): Promise<ApprovalResult>;
  reject(ctx: AuthContext, approvalId: string, input: { note: string }): Promise<void>;
  cancel(ctx: AuthContext, approvalId: string, input: { reason: string }): Promise<void>;
  invalidate(subjectType: string, subjectId: string, reason: 'SUBJECT_CHANGED' | 'POLICY_CHANGED'): Promise<void>;
  findBySubject(subjectType: string, subjectId: string): Promise<ApprovalSummary | null>;
  countEligibleApprovers(actionType: MakerCheckerActionType, exclude: string[]): Promise<number>;
}

interface ApprovalGate {
  evaluate(input: { actionType: MakerCheckerActionType; amount?: Money; actorUserId?: string;
                    context?: Record<string, unknown> }): Promise<GateDecision>;
}

// Registered by the owning module. This is where the domain's own transition runs.
interface ApprovalExecutor {
  readonly actionType: MakerCheckerActionType;
  validatePayload(payload: unknown): void;
  buildSnapshot(tx: Tx, input: unknown): Promise<{ payload: Record<string, unknown>; subjectVersion?: string }>;
  excludedApprovers?(request: ApprovalSummary): Promise<string[]>;
  checkStillValid(tx: Tx, request: ApprovalSummary): Promise<void>;       // throws ADMIN_APPROVAL_STALE
  onApproved(tx: Tx, request: ApprovalSummary): Promise<{ executionRef?: Record<string, unknown> }>;
  onRejected(tx: Tx, request: ApprovalSummary): Promise<void>;
  onClosed(tx: Tx, request: ApprovalSummary, reason: MakerCheckerCloseReason): Promise<void>;
}

// Provided by this module. For Support, Rating and similar modules that assign work to admins.
interface AdminDirectoryService {
  getProfileRef(userId: string): Promise<{ adminProfileId: string; role: UserRole; department: AdminDepartment } | null>;
  getDisplayName(adminProfileId: string): Promise<string>;      // "Former administrator" after anonymization
  listAssignable(filter: { templateCode?: string; department?: AdminDepartment; permission?: string }):
    Promise<Array<{ adminProfileId: string; displayName: string }>>;
}

// Registered here, invoked by the Authentication layer-2 hook for admin routes.
interface AdminAccessPolicy {
  check(ctx: AuthContext, req: { routeId: string }): Promise<void>;     // throws ADMIN_* or AUTH_* errors. Fails closed
}

// Registered here, invoked inside UserLifecycleService.createAdminUser (proposed extension).
interface AdminProfileProvisioner extends RoleProfileProvisioner {
  readonly role: 'ADMIN' | 'SUPER_ADMIN';
}
```

**Extensions requested from other modules** (listed so the owning documents can adopt them):

```ts
// Authentication (delta 9, 11, 17)
interface UserLifecycleService {
  createAdminUser(tx: Tx, input: { email: string; role: 'ADMIN' | 'SUPER_ADMIN'; createdByUserId?: string;
                                   provisionerContext: Record<string, unknown> }): Promise<{ userId: string }>;
}
interface RoleBindingService {
  changeAdminTier(tx: Tx, input: { userId: string; from: 'ADMIN' | 'SUPER_ADMIN'; to: 'ADMIN' | 'SUPER_ADMIN';
                                   actorUserId: string; reason: string }): Promise<void>;   // atomic revoke + grant
}
interface StepUpService {
  assert(ctx: AuthContext, scope: StepUpScope | 'PLATFORM_CONFIG_CHANGE' | 'PAYOUT_SETTLEMENT_APPROVAL'
                                | 'AUDIT_LOG_EXPORT' | 'SENSITIVE_DATA_ACCESS'): Promise<{ verifiedAt: Date }>;
}
interface PermissionService {
  setAdminPermissions(tx: Tx, input: { userId: string; permissionCodes: string[]; actorUserId: string; reason: string }): Promise<void>;
}
// Part 27 (Security & GDPR)
interface MfaAdminService { reset(tx: Tx, input: { userId: string; actorUserId: string; reason: string }): Promise<void> }
```

| Consumer | Uses |
|---|---|
| Part 2 Operator Management | `AdminAuditService.record`, `AuditProjectionRegistry` (Operator approval, suspension) |
| Part 5, Part 7 | `AdminAuditService.record` (document verification), catalogue codes |
| Parts 13, 14 | `AdminAuditService.record` (ride and dispatch interventions) |
| Part 16 Pricing | `ApprovalGate`, `MakerCheckerService`, `ApprovalExecutor` (`PRICING_CONFIG_ACTIVATION`) |
| Part 17 Payments | `ApprovalGate`, `MakerCheckerService` (`REFUND_APPROVAL` for admin-initiated refunds) |
| Part 18 Wallets | Same (`WALLET_MANUAL_ADJUSTMENT`) |
| Part 19 Earnings and Payouts | Same (`EARNING_MANUAL_ADJUSTMENT`, `PAYOUT_APPROVAL`, `PAYOUT_OVERRIDE`, `FINANCIAL_HOLD_RELEASE`) |
| Part 20 Settlements | Same (`SETTLEMENT_APPROVAL`, `OPERATOR_FINANCIAL_ADJUSTMENT`, `FINANCIAL_HOLD_RELEASE`) |
| Part 21 Cancellation and Refund | Same (`REFUND_APPROVAL`) |
| Part 25 (Global Settings) | `ApprovalExecutor` for `SETTING_CHANGE` and `FEATURE_FLAG_RELEASE`, `AdminAuditService.record`, `ApprovalGate` |
| Support, Rating | `AdminDirectoryService` (assignment), `AdminAuditService.record` |
| Part 32 (Reporting & Analytics) | `AdminAuditService.aggregate`, `DashboardSectionProvider` |
| Part 27 (Security & GDPR) | `ApprovalExecutor` for `PRIVACY_ERASURE_APPROVAL`, `MfaAdminService` (provides), `AdminAuditService.record` |
| Part 23 (Authentication) | `AdminProfileProvisioner`, `AdminAccessPolicy` (hook), consumes `admin.account.*` only for audit |

### 9.9 Redis Usage

Redis is never authoritative for roles, permissions, approvals or audit (Part 22 (System Architecture) §8.3). Keys extend the patterns in Part 22 (System Architecture) §8.2.

| Key | Purpose | TTL |
|---|---|---|
| `cache:admin:dashboard:{permissionSetHash}` | Cached dashboard sections without personal data | 30 s (`admin.dashboard.cache_ttl_seconds`) |
| `ratelimit:admin-approval-decide:{userId}` | Decision attempts per admin | 1 min window |
| `ratelimit:admin-audit-export:{userId}` | Export requests per admin | 1 h window |
| `auth:stepup:{sessionId}:{scope}` | Step-up validity. **Owned by Authentication** (§10.1) | 5 min |

Identifiers in keys are hashed where they identify a person. If Redis is unavailable, step-up and rate limiting for T2 and T3 fail **closed**, and the dashboard recomputes without a cache.

---

## 10. Domain Events & Background Jobs

Event and job names use `lowercase.dotted`. Events go through the transactional outbox (Part 22 (System Architecture) §10.3) in the same transaction as the state change. Payloads carry IDs and enums only, never contact values, reasons, amounts of a person's money or secrets (Part 22 (System Architecture) §10.2). Every event includes `eventId`, `eventType`, `version`, `occurredAt`, `correlationId`, `aggregateType`, `aggregateId`.

### 10.1 Published Events

| Event | Trigger | Payload |
|---|---|---|
| `admin.account.created` | 3.2 step 5 | `adminProfileId`, `userId`, `role`, `createdByUserId?`, `approvalId?` |
| `admin.account.activated` | First MFA factor enrolled | `adminProfileId`, `userId` |
| `admin.account.updated` | Profile change | `adminProfileId`, `changedFields` |
| `admin.account.suspended` | A4, A5 | `adminProfileId`, `userId`, `actorUserId`, `emergency` |
| `admin.account.reactivated` | A6, A7, A10 | `adminProfileId`, `userId`, `actorUserId`, `approvalId?` |
| `admin.account.deactivated` | A8, A9 | `adminProfileId`, `userId`, `actorUserId`, `approvalId?`. Consumed by Support and Rating to reassign work |
| `admin.account.tier.changed` | A11 | `adminProfileId`, `userId`, `fromRole`, `toRole`, `approvalId` |
| `admin.account.mfa_reset` | 3.7 | `adminProfileId`, `userId`, `approvalId` |
| `admin.account.dormant` | Dormancy review | `adminProfileId`, `inactiveDays` |
| `admin.permissions.updated` | Permission or template change applied | `adminProfileId`, `userId`, `addedCodes`, `removedCodes`, `approvalId?` |
| `admin.permissions.drift_detected` | 2.5, 3.7 | `adminProfileId`, `kind` (`PERMISSION`, `TEMPLATE`) |
| `admin.role_template.changed` | Template created, updated, applied, deactivated | `templateCode`, `version`, `change` |
| `admin.approval.requested` | M1 | `approvalId`, `actionType`, `subjectType`, `subjectId`, `requestedByUserId?`, `expiresAt` |
| `admin.approval.decided` | M2, M3, M4 | `approvalId`, `actionType`, `decision` (`APPROVED`, `REJECTED`), `decidedByUserId`, `closeReason` |
| `admin.approval.expired` | M8 | `approvalId`, `actionType` |
| `admin.approval.cancelled` | M5–M7 | `approvalId`, `actionType`, `closeReason` |
| `admin.quorum.low` | 3.6 | `eligibleSuperAdminCount` |
| `admin.audit.archived` | Archive job | `archiveId`, `partitionName`, `entryCount` |
| `admin.audit.integrity_failed` | Verify job | `fromSeq`, `toSeq`, `findingCount` |

Notes: `admin.approval.requested` and `admin.approval.decided` are what Part 28 (Notification Management) uses to tell eligible checkers and the maker. Messages contain a link and an action type, never the payload. The `admin.account.*` and `admin.permissions.*` events do **not** replace Authentication's `user.status.changed`, `user.role.*` and `rbac.permission.*`. They add the administrative context.

### 10.2 Consumed Events

Names marked **proposed** are not defined in the current docs and must be confirmed by their owners.

| Event | Owner | Reaction |
|---|---|---|
| `user.status.changed` | Part 23 (Authentication) | Mirror `onboardingStatus` to `MFA_PENDING` when an admin becomes `ACTIVE`. For an admin `User`, cancel pending requests of a deactivated maker (3.8). Detect a status change made outside this module and raise a reconciliation finding |
| `user.role.granted`, `user.role.revoked` | Part 23 (Authentication) | Detect an admin binding created or removed outside 3.2 and 3.5, and report it |
| `auth.mfa.changed` | Part 23 (Authentication) | Move `onboardingStatus` between `MFA_PENDING` and `ACTIVATED`. Recount the `SUPER_ADMIN` quorum |
| `rbac.permission.granted`, `rbac.permission.revoked` | Part 23 (Authentication) | Drift detection (2.5). Never overwrites |
| `user.anonymization.requested` | Part 23 (Authentication) | Anonymize `AdminProfile` (11.7) and emit `user.anonymization.acknowledged` (**payload proposed**: `{ userId, module }`, already proposed by Part 26 (Customer Management)) |
| `user.anonymized` | Part 23 (Authentication) | Confirm the profile is anonymized |
| `privacy.erasure.approved` | Part 27 (Security & GDPR) (proposed) | Open the `PRIVACY_ERASURE_APPROVAL` flow when the request concerns an admin account, or execute the executor for others |
| `config.setting.changed` for `admin.*` keys | Part 25 (Global Settings) (proposed) | Refresh gate policy snapshots for future requests. Pending requests keep their snapshot |

### 10.3 Background Jobs (BullMQ)

Jobs follow Part 33 (Background Jobs & Scheduler) §7–§8: `BaseJobPayload { jobId; jobType; correlationId?; requestedAt; sourceModule; version }`, IDs preferred over snapshots, no secrets or personal data in payloads, idempotent, authoritative data re-read at execution. The names must be registered in the Part 33 (Background Jobs) specification. Queues are chosen from the suggested list in Part 33 (Background Jobs) §6.

| Job | Queue and schedule | Payload | Behaviour |
|---|---|---|---|
| `admin.approval.expire` | `maintenance-queue`. Repeatable, every 5 minutes | `ExpireApprovalsJob { asOf: string; batchSize: number }` | Select `PENDING` with `expiresAt <= asOf`, set `EXPIRED` with a conditional update, run `executor.onClosed`, emit `admin.approval.expired`. Safe to run twice. Replaces `config.change.expire` (5.9) |
| `admin.audit.seal` | `security-queue`. Repeatable, every `admin.audit.seal_interval_minutes` | `SealAuditLogJob { asOf: string; lagSeconds: number }` | Seal stable entries after the last sealed `seq`. One writer at a time (advisory lock). Idempotent on `fromSeq` |
| `admin.audit.verify` | `security-queue`. Repeatable, daily | `VerifyAuditLogJob { windowDays: number }` | Recompute hashes and seal chain over the window. Report gaps, edits, deletions and late arrivals. Emit `admin.audit.integrity_failed` on any finding |
| `admin.audit.archive` | `maintenance-queue`. Repeatable, daily | `ArchiveAuditLogJob { onlineRetentionDays: number }` | Ensure next-month partitions exist. Export eligible partitions, verify, record `AdminAuditArchive`, then detach. Refuse an unverified partition. Never deletes |
| `admin.account.review.dormant` | `maintenance-queue`. Repeatable, daily | `AdminAccountReviewJob { asOf: string; inactivityDays?: number }` | Dormancy flags (only when the setting is set) and the reconciliation list in 3.7. Emits findings. Never suspends |

```ts
interface ExpireApprovalsJob extends BaseJobPayload { asOf: string; batchSize: number }
interface SealAuditLogJob extends BaseJobPayload { asOf: string; lagSeconds: number }
interface VerifyAuditLogJob extends BaseJobPayload { windowDays: number }
interface ArchiveAuditLogJob extends BaseJobPayload { onlineRetentionDays: number }
interface AdminAccountReviewJob extends BaseJobPayload { asOf: string; inactivityDays?: number }
```

Outbound messages (activation link, approval notice, quorum alert) go through the Notification contract, which schedules `notification.send`. This module defines no delivery job.

---

## 11. Security, Step-Up Auth & GDPR Compliance

### 11.1 The Admin Access Gate

Every admin route passes the four layers of Authentication, with `AdminAccessPolicy` running as part of layer 2. It **fails closed**.

| Step | Check | Failure |
|---|---|---|
| 1 | The account is `ACTIVE` (layer 1) | `AUTH_*`, `USER_*` |
| 2 | The role is `ADMIN` or `SUPER_ADMIN`, and for `ADMIN` an active `UserPermission` exists for the code (layer 2) | `RBAC_ROLE_FORBIDDEN`, `RBAC_PERMISSION_DENIED` |
| 3 | `AdminProfile.onboardingStatus = ACTIVATED` | `ADMIN_ACCOUNT_NOT_ACTIVATED` |
| 4 | An MFA factor is enrolled **and the session was created with MFA** (`requireMfaEnrolled()`) | `AUTH_MFA_ENROLLMENT_REQUIRED` |
| 5 | The session is within `auth.session.admin_idle_timeout_minutes` and `auth.session.admin_absolute_lifetime_hours` | `ADMIN_SESSION_EXPIRED` |
| 6 | The IP allowlist (11.4) when the mode is not `OFF` | `ADMIN_IP_NOT_ALLOWED` |
| 7 | For T2 and T3: a fresh step-up with the named scope | `AUTH_STEP_UP_REQUIRED`, `AUTH_STEP_UP_INVALID` |

A missing resolver, an unreachable allowlist store (in `ENFORCE`) or an unavailable step-up store (Redis) denies the request. Admin routes are never rate-limited open on Redis failure for T2 and T3.

### 11.2 Step-Up Authentication

Step-up scopes come from Part 23 (Authentication) §4.8, which mirrors Part 27 (Security & GDPR) §5 and lists eight values. The catalogue (4.2) assigns a scope to every T2 and T3 code. This specification proposes **three additions**, alongside the `PLATFORM_CONFIG_CHANGE` scope that Part 25 (Global Settings) already proposes. None of the four exists in the current docs.

| Proposed scope | Why it is needed |
|---|---|
| `PAYOUT_SETTLEMENT_APPROVAL` | Approving payouts and settlements, releasing holds and overriding payouts (Part 19 §12, Part 20 §14). No existing scope covers them, and `FINANCIAL_ADJUSTMENT` is about adjustments |
| `AUDIT_LOG_EXPORT` | Exporting `AdminAuditLog` content (Part 27 (Security & GDPR) §29: exports permission-controlled and audited) |
| `SENSITIVE_DATA_ACCESS` | Reads that Part 26 (Customer Management) and Part 25 (Global Settings) already mark sensitive (`view-pii`, `view-confidential`) and document or log access |

Rules:

- Step-up is bound to the **session and the scope**. It lasts 5 minutes (Part 23 (Authentication) §10.1) and is never reusable for a different scope.
- A maker needs step-up at submission. A checker needs step-up at decision, with the scope of the underlying action (5.3 rule 5).
- Step-up verifies a fresh second factor. SMS OTP alone is not accepted for admin step-up (Part 27 (Security & GDPR) §5).
- `SUPER_ADMIN` is not exempt.

### 11.3 Admin Session Policy

Part 27 (Security & GDPR) §6 and Part 23 (Authentication) §10.2 require stricter admin sessions but give no values. This module requires, and Authentication or Part 25 (Global Settings) owns the numbers:

- A shorter idle timeout and absolute lifetime than other roles (`auth.session.admin_idle_timeout_minutes`, `auth.session.admin_absolute_lifetime_hours`, both `PROVISIONAL`).
- Re-authentication with MFA after the absolute lifetime. Refresh does not extend it when `auth.session.admin_refresh_enabled = false`.
- Suspension, deactivation, MFA reset, permission removal and tier change **revoke all sessions** of the affected admin (Part 23 (Authentication) T5, T8, T10).
- Refresh-token reuse on an admin session is a `HIGH` security signal (Part 23 (Authentication) §11.2).
- A cap on concurrent admin sessions is a business decision (Q-AD-15).

### 11.4 IP Allowlisting (Optional)

| Mode | Behaviour |
|---|---|
| `OFF` | No check (the provisional default) |
| `MONITOR` | Requests from outside the list are allowed, audited as `DENIED`-would-have and raise an alert |
| `ENFORCE` | Requests from outside the list are refused (`ADMIN_IP_NOT_ALLOWED`) |

Rules:

1. Entries are CIDR ranges, global (`scopeKey = 'GLOBAL'`) or per admin. A request is allowed if any matching entry exists. Per-admin entries apply only to that admin.
2. The client IP is the value the edge established through the configured trusted proxy chain (`AuthContext.ipAddress`). A forwarded header from an untrusted source is ignored.
3. The check applies to **admin sessions and admin login**. A login for an admin account from outside the list in `ENFORCE` returns the same generic failure as a bad credential, and the real cause is written to `SecurityAuditLog`.
4. **Safe enablement.** `ENFORCE` can be switched on only if: the allowlist contains the requesting `SUPER_ADMIN`'s current address, the previous `MONITOR` period showed no unexpected denials (length set in Q-AD-10), and the change is an approved `ADMIN_IP_ALLOWLIST_CHANGE`. Removing the last global entry while `ENFORCE` is active is refused (`ADMIN_IP_ALLOWLIST_LOCKOUT_RISK`).
5. The bootstrap command (3.2) runs outside HTTP and is not subject to the allowlist. This is the recovery path.
6. Allowlist entries are `CONFIDENTIAL` (security data). Staff home addresses should not be listed. VPN or office egress ranges are the intended content.

### 11.5 Privilege-Escalation Controls

| Threat | Control |
|---|---|
| An admin grants themselves more power | G3 no self-grant, G1 no escalation, R2 |
| A pair of admins collude to promote one of them | `ADMIN_PERMISSION_CHANGE_HIGH_PRIVILEGE` and `ADMIN_TIER_CHANGE` need a `SUPER_ADMIN` checker who is not the subject (5.3 rule 2) |
| An `ADMIN` with permission management power creates new power | `admin:permission:manage` is `SA` (delta 7). `SA` codes cannot be granted to an `ADMIN` (G2) |
| A template is quietly widened | Edits are versioned. Widening a T3 code needs approval. Admins are updated only on explicit apply (2.3) |
| One person both creates and approves a payment adjustment | Runtime SoD (5.3). `sodWarnings` for static overlap |
| A compromised `SUPER_ADMIN` | Emergency suspension by another `SUPER_ADMIN` (A5), MFA mandatory, short sessions, step-up, allowlist option, `CRITICAL` alerts |
| An attacker resets an admin's MFA | `ADMIN_MFA_RESET` is a maker-checker action, never self-service |
| The last `SUPER_ADMIN` is removed | Authentication's lock plus the quorum rule (3.6) |
| An approval is altered after review | `payloadHash` binding, snapshots and the immutability trigger (5.3 rule 6, 8.6) |
| An audit entry is edited or deleted | Append-only privileges and trigger, entry hash, seal chain, daily verification (6.4) |
| An admin account is used from an unexpected place | Allowlist (11.4), step-up, alerts on unusual activity |
| Dormant admin accounts | Dormancy review (3.7) |

### 11.6 Admin Access to Personal Data

- Admin views are **masked by default** (Part 27 (Security & GDPR) §10.4). Unmasking needs the specific `view-pii`, `download` or `view-confidential` code, a step-up with `SENSITIVE_DATA_ACCESS`, and a **stated purpose**.
- The purpose is a required enum on those calls: `SUPPORT_CASE`, `COMPLIANCE_REVIEW`, `FINANCIAL_INVESTIGATION`, `PRIVACY_REQUEST`, `SECURITY_INCIDENT`. It is stored as `accessPurpose` in `DataAccessLog` (Part 27 (Security & GDPR) §23.9).
- There is no impersonation and no "act as" feature.
- Internal notes and admin-only metadata are never returned to Customers, Drivers or Operators (Part 21 §14.3, Part 31 (Support) §24).
- Admin exports contain the minimum fields needed, are asynchronous, expire and are audited (Part 32 (Reporting) §21).

### 11.7 Audit Retention, Redaction and Erasure

| Subject | Rule |
|---|---|
| `AdminAuditLog` content | Retained. Not deleted when an account is deactivated or anonymized (Part 27 (Security & GDPR) §16 "Do not remove audit history simply because an account is deactivated"). The period is undecided (Q-AD-12) |
| Personal data inside the log | Minimized by design: IDs only, no IP, no user agent, no names, allow-listed summaries, personal-data checks on free text (6.5). Once the referenced `User` is anonymized, the IDs no longer identify a person |
| `AdminProfile` of a person who is erased | Anonymized: `displayName` and `jobTitle` set to `NULL`, `extraPermissionCodes` cleared, `anonymizedAt` set. `id`, `userId`, `department`, `createdAt` and the references stay so history stays joinable. The profile acknowledges `user.anonymization.requested` |
| Admin as data subject | Rights of access (their own activity, 6.9), rectification (profile) and erasure (above) apply. The lawful basis for staff data and the privacy notice for staff are legal decisions (Q-AD-14) |
| Accidental personal data in `reason` | Not editable. A read-layer redaction marker that hides the text from every reader is proposed. True erasure of the stored text would need a controlled partition rewrite, so it is a legal decision (Q-AD-12) |
| Archives | Encrypted, private, legal-hold aware, verified before detach (6.8) |
| Exports | Permission-controlled, approved, asynchronous, expiring, audited (5.5, 6.9) |
| Erasure blockers | While an admin is the maker or a checker of a `PENDING` request, the `ErasureBlockerProvider` reports `PENDING_APPROVALS`. An open legal hold on the archive never blocks anonymizing the person, because the log holds only pseudonymous IDs |

### 11.8 Monitoring Signals

Supplied to Part 27 (Security & GDPR) §22 ("Unusual Admin activity", "Privilege escalation attempts", "Suspicious data exports"):

- Repeated denials on admin routes for one admin (`rbac.denied` and `recordDenied`).
- A burst of T2 or T3 actions by one admin, or outside configured working hours (Q-AD-15).
- Any attempted self-approval or self-grant.
- Requests approved within seconds of submission (rubber-stamping signal).
- An admin who is the maker of many requests approved by the same checker.
- `admin.quorum.low`, emergency suspension, tier change, bootstrap command use.
- Audit export requests and large audit queries.
- `admin.audit.integrity_failed`, seal gaps, late arrivals.
- Executor failures on approval (`admin.approval.execution_failed`).
- Admin login from outside the allowlist while in `MONITOR`.

### 11.9 Data Classification (Part 27 (Security & GDPR) §9)

| Data | Class | Handling |
|---|---|---|
| `AdminProfile.displayName`, `jobTitle` | Confidential (personal) | Masked in lists for non-`SA`. Anonymized on erasure |
| `AdminAuditLog` entry | Confidential | Access through `admin:audit-log:view`. No IP, no user agent |
| `MakerCheckerRequest.payload` | Internal to Confidential | Sanitized. IDs and digests |
| `MakerCheckerRequest.payloadSecure` | Highly sensitive | Envelope-encrypted. Cleared on leaving `PENDING` |
| `AdminIpAllowlistEntry` | Confidential | Security data |
| Role templates, catalogue | Internal | |
| Dashboard summary | Internal | Counts and ages only |

---

## 12. Concurrency, Idempotency & Error Handling

### 12.1 Error Codes

All admin errors use the `ADMIN_` prefix and the central error handler. Authentication and Part 27 (Security & GDPR) codes (`AUTH_*`, `RBAC_*`, `USER_*`) are reused where they already apply and are not redefined.

| Code | HTTP | Meaning |
|---|---|---|
| `ADMIN_ACCOUNT_NOT_FOUND` | 404 | |
| `ADMIN_ACCOUNT_NOT_ACTIVATED` | 403 | Onboarding is not `ACTIVATED` |
| `ADMIN_ACCOUNT_ROLE_INVALID` | 422 | Role is not `ADMIN` or `SUPER_ADMIN` |
| `ADMIN_ACCOUNT_STATE_INVALID` | 409 | The transition is not allowed from the current state |
| `ADMIN_ACCOUNT_VERSION_CONFLICT` | 409 | Stale `expectedVersion` |
| `ADMIN_ACCOUNT_MANAGED_BY_SUPER_ADMIN_ONLY` | 403 | Rule R1 |
| `ADMIN_SELF_ACTION_FORBIDDEN` | 403 | Rule R2 |
| `ADMIN_SELF_DEACTIVATION_FORBIDDEN` | 403 | Rule R5 |
| `ADMIN_TIER_CHANGE_INVALID` | 409 | Same tier, or a non-admin target |
| `ADMIN_TEMPLATE_NOT_FOUND` | 404 | |
| `ADMIN_TEMPLATE_CODE_EXISTS` | 409 | |
| `ADMIN_TEMPLATE_INACTIVE` | 409 | |
| `ADMIN_TEMPLATE_SYSTEM_IMMUTABLE` | 409 | A system template cannot be deleted or renamed |
| `ADMIN_TEMPLATE_PERMISSION_INVALID` | 422 | Unknown, inactive or non-`PLATFORM` code |
| `ADMIN_TEMPLATE_SA_ONLY_CODE` | 422 | An `SA` code is in a template |
| `ADMIN_TEMPLATE_VERSION_CONFLICT` | 409 | |
| `ADMIN_PERMISSION_SA_ONLY` | 422 | An `SA` code was granted to an `ADMIN` (G2) |
| `ADMIN_PERMISSION_ESCALATION_FORBIDDEN` | 403 | The grantor does not hold the code (G1) |
| `ADMIN_PERMISSION_UNCLASSIFIED` | 409 | A code has no catalogue metadata |
| `ADMIN_REASON_REQUIRED` | 422 | |
| `ADMIN_REASON_INVALID` | 422 | Personal-data pattern or length |
| `ADMIN_APPROVAL_NOT_FOUND` | 404 | |
| `ADMIN_APPROVAL_NOT_PENDING` | 409 | Already decided, expired or cancelled |
| `ADMIN_APPROVAL_ALREADY_PENDING` | 409 | One pending request per subject and type |
| `ADMIN_APPROVAL_EXPIRED` | 409 | |
| `ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN` | 403 | 5.3 rule 1 |
| `ADMIN_APPROVAL_SUBJECT_SELF_FORBIDDEN` | 403 | 5.3 rule 2 |
| `ADMIN_APPROVAL_NOT_ELIGIBLE` | 403 | The caller lacks the checker rule or an active session policy |
| `ADMIN_APPROVER_UNAVAILABLE` | 409 | No eligible approver other than maker and subject |
| `ADMIN_APPROVAL_PAYLOAD_CHANGED` | 409 | `expectedPayloadHash` mismatch |
| `ADMIN_APPROVAL_STALE` | 409 | The subject changed since submission |
| `ADMIN_APPROVAL_EXECUTION_FAILED` | 500 | The executor failed. The request stays `PENDING` |
| `ADMIN_APPROVAL_POLICY_UNAVAILABLE` | 503 | The gate could not read its policy. Fails closed |
| `ADMIN_APPROVAL_ACTION_UNKNOWN` | 422 | No executor registered |
| `ADMIN_APPROVAL_CANCEL_FORBIDDEN` | 403 | Neither maker nor `cancel-any` |
| `ADMIN_AUDIT_WRITE_FAILED` | 500 | The audit entry could not be written, so the action did not happen |
| `ADMIN_AUDIT_RANGE_TOO_LARGE` | 422 | |
| `ADMIN_AUDIT_FILTER_INVALID` | 422 | |
| `ADMIN_AUDIT_EXPORT_NOT_ALLOWED` | 403 | |
| `ADMIN_AUDIT_IMMUTABLE` | 409 | An attempt to mutate or delete an entry (service guard) |
| `ADMIN_IP_NOT_ALLOWED` | 403 | |
| `ADMIN_IP_CIDR_INVALID` | 422 | |
| `ADMIN_IP_ALLOWLIST_LOCKOUT_RISK` | 409 | |
| `ADMIN_SESSION_EXPIRED` | 401 | Idle or absolute lifetime exceeded |
| `ADMIN_IDEMPOTENCY_CONFLICT` | 409 | Same key, different payload |

Authentication's `USER_LAST_SUPER_ADMIN`, `USER_VERSION_CONFLICT`, `USER_STATUS_TRANSITION_INVALID`, `RBAC_SELF_GRANT_FORBIDDEN`, `AUTH_STEP_UP_REQUIRED`, `AUTH_STEP_UP_INVALID` and `AUTH_MFA_ENROLLMENT_REQUIRED` are returned unchanged.

### 12.2 Idempotency

| Operation | Rule |
|---|---|
| `POST /accounts`, `POST /approvals/...` submissions, `POST /audit-logs/exports` | `Idempotency-Key`. Same key and payload returns the original result. Same key and different payload returns `ADMIN_IDEMPOTENCY_CONFLICT` |
| Approve and reject | Repeating a decision on a decided request returns `ADMIN_APPROVAL_NOT_PENDING`. The effect happened once |
| Cancel | Repeating on a terminal request returns the current state |
| Template assign and revoke | Idempotent on `(adminProfileId, templateId)`. A repeat is a no-op that returns success |
| Permission set | Replace semantics. Setting the same set again is a no-op |
| Events and jobs | Outbox is at-least-once. Consumers and jobs are idempotent (Part 22 (System Architecture) §10.2, Part 33 (Background Jobs) §8) |
| Audit entries from consumers | Deduplicated by `(module, sourceEventId, occurredAt)` |

### 12.3 Concurrency and Race Conditions

| Case | Handling |
|---|---|
| Two checkers decide the same request | The conditional update `WHERE status = 'PENDING'` lets one win. The other receives `ADMIN_APPROVAL_NOT_PENDING` |
| Maker cancels while the checker approves | Same conditional update. One wins |
| Approval vs expiry job | Same conditional update, with `expiresAt > now()` checked in the approval transaction |
| Two submissions for the same subject and type | Partial unique index. The loser gets `ADMIN_APPROVAL_ALREADY_PENDING` |
| Subject changes after submission | `checkStillValid` in the approval transaction. Also `MakerCheckerService.invalidate` from the domain. The request ends `REJECTED` (`EXECUTION_STALE`) or `CANCELLED` (`SUBJECT_CHANGED`) |
| Two admins edit the same admin's permissions | `AdminProfile.version` optimistic lock. The second gets `ADMIN_ACCOUNT_VERSION_CONFLICT` |
| Two concurrent status changes on the same admin | `User.version` (Authentication `USER_VERSION_CONFLICT`) |
| Two `SUPER_ADMIN` accounts removed at once | Authentication locks all active `SUPER_ADMIN` bindings in a fixed order. This module takes locks in a fixed order too: `User` rows by ascending `id`, then `MakerCheckerRequest` |
| Quorum falls between submission and approval | Re-check at approval time (3.6 rule 1) |
| Template edited while being applied | `AdminRoleTemplate.version` is read in the apply transaction. A mismatch returns `ADMIN_TEMPLATE_VERSION_CONFLICT` |
| Audit write vs a failing action | Same transaction. A failed audit write rolls the action back |
| Two audit seals at the same time | Advisory lock in `admin.audit.seal`. Unique `(fromSeq)` |
| Dashboard with a slow provider | Timeout per provider. The rest of the response is unaffected |
| Redis outage | Step-up and T2 or T3 rate limiting fail closed. The dashboard recomputes |

### 12.4 The Approval Transaction

```sql
BEGIN;
-- 1. lock the request
SELECT * FROM "MakerCheckerRequest" WHERE id = $id FOR UPDATE;
-- 2. re-read the checker's identity and permission through getAuthContext, verify step-up (outside SQL),
--    then validate: status = 'PENDING', expiresAt > now(), payloadHash = $expectedPayloadHash,
--    decider <> requestedByUserId, decider <> subjectUserId, decider not in executor.excludedApprovers,
--    decider satisfies checkerRule, quorum or approver availability still holds
-- 3. executor.checkStillValid(tx, request)        -- throws ADMIN_APPROVAL_STALE
UPDATE "MakerCheckerRequest"
   SET status = 'APPROVED', "decidedByUserId" = $checker, "decidedAt" = now(), "executedAt" = now(),
       "closedAt" = now(), "payloadSecure" = NULL, version = version + 1
 WHERE id = $id AND status = 'PENDING' AND "expiresAt" > now()
RETURNING *;                                       -- zero rows: ADMIN_APPROVAL_NOT_PENDING or ADMIN_APPROVAL_EXPIRED
-- 4. executor.onApproved(tx, request)             -- the domain's own transition, same transaction
-- 5. AdminAuditLog entries (approval + executor), SecurityAuditLog where applicable, outbox 'admin.approval.decided'
COMMIT;
```

- Any failure rolls back everything, including the status change. The request stays `PENDING` and the response is a safe error.
- On `ADMIN_APPROVAL_STALE`, a **second** short transaction records `REJECTED` with `closeReason = EXECUTION_STALE` and a `HIGH` audit entry.
- Notifications, Redis updates and any external call happen **after commit**, from the outbox. Nothing external is called inside the transaction.
- Every state change, its audit entry and its outbox event commit together (Part 23 (Authentication) §11.4, Part 25 (Global Settings) §10.3).

---

## 13. Testing Requirements & Acceptance Criteria

### 13.1 Test Layers

- Unit: gate evaluation, tier rules, grant rules (G1–G8), template union, SoD rules, hashing and canonicalization, projection allow-lists, state machine.
- Integration (isolated PostgreSQL and Redis only): the approval transaction, partial unique indexes, CHECK constraints, immutability triggers, privileges, partition handling, outbox atomicity.
- API: every route under 9, with the four Authentication layers plus `AdminAccessPolicy`.
- Contract: every `ApprovalExecutor` against the shared executor test suite. Every `DashboardSectionProvider`. `AdminAuditService.aggregate`.
- Security: the escalation matrix in 11.5, step-up per scope, session limits, IP modes.
- Job tests: idempotent re-run, concurrent execution, crash mid-batch.

### 13.2 Required Tests

**Accounts and lifecycle**

- An `ADMIN` cannot create, suspend, reactivate, deactivate, re-equip or change the tier of an admin account (R1).
- Creating an `ADMIN` writes `User`, `AdminProfile`, assignments, permissions, audit and outbox in one transaction, or nothing. A failure in any step leaves no `User`.
- Creating a `SUPER_ADMIN` returns `202`, creates nothing until a second `SUPER_ADMIN` approves, and fails with `ADMIN_APPROVER_UNAVAILABLE` when none exists.
- An admin cannot self-deactivate, self-suspend, self-grant or approve a request that benefits themselves.
- The last eligible `SUPER_ADMIN` cannot be suspended, deactivated, demoted or erased, including under concurrent attempts. The check repeats at approval time.
- An admin whose MFA is reset or removed cannot reach any admin route until re-enrolled.
- Emergency suspension of a `SUPER_ADMIN` works with a single `SUPER_ADMIN`, is blocked by the last-`SUPER_ADMIN` rule, and notifies the others.
- Deactivation cancels the maker's pending requests, clears permissions, keeps the profile and the audit, and emits `admin.account.deactivated`.
- Erasure anonymizes the profile, is blocked by pending approvals and never touches `AdminAuditLog`.
- Bootstrap works only while fewer than two eligible `SUPER_ADMIN` accounts exist and writes a `CRITICAL` system entry.

**Permissions and templates**

- An unclassified `admin:*` code is treated as T3 and `SA`, and fails the startup check in staging and production.
- A route that declares an unknown code fails startup. A route whose step-up scope differs from the catalogue fails the test.
- `SA` codes cannot enter a template or be granted to an `ADMIN`.
- No-escalation: a grantor cannot grant a code they lack.
- Template edits do not change existing admins until applied. Widening a T3 code needs approval. Union semantics hold across two templates.
- Drift detection reports out-of-band `UserPermission` changes and never overwrites them.
- `ADMIN` with no `UserPermission` is denied on every `admin:*` route. `SUPER_ADMIN` without step-up is denied on T2 and T3 codes.

**Maker-checker**

- State machine: every transition in 5.2 and every forbidden one. Terminal states cannot change, except `payloadSecure` becoming `NULL`.
- The maker cannot approve. The subject user cannot approve. A request from a Customer or the system still enforces the rules.
- A checker without the checker permission, without step-up, or whose session fails the access policy is refused.
- `expectedPayloadHash` mismatch is refused. A changed subject is refused (`ADMIN_APPROVAL_STALE`), and the request ends `REJECTED`.
- Only one pending request per subject and type. Two checkers racing yield one winner.
- Expiry job: expired requests move once, run `onClosed`, and a re-run changes nothing.
- An executor failure rolls back the status and every domain effect and leaves the request `PENDING`.
- A threshold of `UNSET` requires approval. A policy provider outage fails closed. A currency mismatch requires approval.
- A threshold change does not alter a pending request's snapshot.
- Protective actions (hold, pause, kill-switch activation, emergency suspension) are never gated.
- No flag or setting disables the gate.
- Domain integration: Parts 18, 19, 20, 21 and Part 25 (Global Settings) gated records cannot be approved through the domain route without a matching approved request. The facade routes call the same service and produce one decision.

**Audit**

- Every T2 and T3 route writes an entry in the same transaction. A forced audit failure rolls the action back.
- Application role cannot `UPDATE`, `DELETE` or `TRUNCATE`. The trigger blocks it for privileged roles. No API route exists to change entries.
- Corrections use `correctsEntryId` and leave the original.
- Projections drop non-allow-listed fields, mask classified fields, cap size, and a personal-data pattern in `reason` is rejected.
- No IP address and no user agent in any entry.
- Seal chain verifies. A modified or deleted row, a missing seal and a late arrival are each detected.
- Archive: an unverified partition is never detached. Legal hold blocks any drop. No purge path exists.
- Query: bounded ranges, cursor pagination, a person filter writes `DataAccessLog`, own-activity shows only own entries, export needs approval and step-up.
- Reporting's aggregate call returns counts only.

**Dashboard**

- A caller sees only sections they hold a permission for. A failing or slow provider yields `UNAVAILABLE` and does not fail the response.
- No section contains a name, contact, identifier of a person or a money amount. Freshness is present on every section.
- The cache key contains no personal data, and the `approvals` section is not cached.

**Access policy**

- An admin without `ACTIVATED` status, without an MFA-verified session, past the idle or absolute lifetime, or outside the allowlist in `ENFORCE` is denied. `MONITOR` allows and alerts. Policy lookup failure denies.
- Enabling `ENFORCE` is refused when it would lock out the requester.

### 13.3 Acceptance Criteria

- The `AdminAuditLog` exists, is append-only and written transactionally **before any Phase 1 admin action ships** (1.5).
- No Tier 3 financial or administrative action can be executed without a gate decision, and none can be executed by one person alone when the gate requires approval.
- Every `admin:*` code has a tier, scope and area, and every T2 and T3 code is mapped to an audit event type.
- Self-approval is impossible at the API, the service and the database.
- Quorum loss is visible on the dashboard and blocks approval types that need a `SUPER_ADMIN` checker.
- A reviewer can reconstruct, for any gated action, who requested it, who approved it, what exactly was approved, under which step-up and why.

---

## 14. Pending Business Decisions

Defaults shown are **proposals** from this spec, not decisions recorded anywhere in the docs.

| ID | Decision | Options | Proposed default |
|---|---|---|---|
| Q-AD-1 | `SUPER_ADMIN` population and bootstrap | How many at go-live. Who may run the bootstrap command. Whether a break-glass account is separate | Two `SUPER_ADMIN` accounts before any financial feature is enabled. Bootstrap only while fewer than two are eligible, with production access control and a reason |
| Q-AD-2 | Monetary thresholds triggering maker-checker in Parts 17–21 | Per type: wallet, earning, Operator adjustments, refunds, payouts, settlements. Inclusive or exclusive comparison. Per currency. Credit versus debit. Whether a high-value band needs two approvers or a `SUPER_ADMIN` | All `UNSET`, which means **every** such action needs approval. One approver in the baseline. Decide bands with Finance (Part 18 Q28, Part 19 §12, Part 20 §14 and Q26, Part 21 §21.1) |
| Q-AD-3 | Contents of the preset templates and whether they are final | The 8 templates in 2.4. Additional bundles. Names | As listed, to be confirmed by Operations, Support, Finance and Security leads |
| Q-AD-4 | Who may manage permissions | `SA` only (proposed here) or an `ADMIN` holding `admin:permission:manage` (Part 23 (Authentication) §6.7) | `SA` only. Authentication adopts the rule |
| Q-AD-5 | Support agents (Part 31 (Support) Q3, Q2) | `ADMIN` plus `SUPPORT_AGENT` template (proposed), or a separate role, or an external support platform with no platform accounts | `ADMIN` plus template. If support is external, agents are not admin accounts and the `SUPPORT_*` templates are unused |
| Q-AD-6 | Static separation of duties | Advisory warnings (proposed), or a hard block on holding maker and checker codes of the same family | Advisory only, because small teams need flexibility and the runtime rule already blocks self-approval |
| Q-AD-7 | Creating an `ADMIN` | Direct by one `SUPER_ADMIN` (proposed), or maker-checker for every creation. Activation link lifetime. Whether a corporate e-mail domain is required | Direct with step-up. Activation link 48 hours. Corporate domain required if the business supplies one |
| Q-AD-8 | Pricing (Part 16) gates | Whether `PRICING_CONFIG_ACTIVATION` is `ALWAYS`. Whether fare adjustments (`admin:fare-adjustment:create`) need an approval above a threshold | `ALWAYS` for activation. Fare adjustments tier 2, threshold decision pending |
| Q-AD-9 | Privacy and export gates | `PRIVACY_ERASURE_APPROVAL` always dual-controlled (proposed). `sensitive_export.mode` for reports and audit exports. Which reports need approval before export (Part 32 (Reporting) Q22) | Erasure `ALWAYS`. Exports `ALWAYS` until decided |
| Q-AD-10 | IP allowlisting policy | Use it at all. Global or per admin. `MONITOR` period before `ENFORCE`. Egress ranges. Trusted proxy chain | Optional. Global ranges for office and VPN. `MONITOR` for at least two weeks. Decide with infrastructure |
| Q-AD-11 | Dormant admin accounts | Inactivity period. Alert only or automatic suspension | Alert only. Period `UNSET` |
| Q-AD-12 | `AdminAuditLog` retention under Portuguese law | Retention period. Legal holds. Whether accidental personal data in `reason` may be redacted, how, and whether true erasure is required. Purge approval | `UNSET`. Archive only. No purge. Read-layer redaction marker if legal agrees. Part of Part 27 (Security & GDPR) §28 Q7, Q20 |
| Q-AD-13 | Tamper evidence level | Entry hash only. Sealing. External anchoring and provider | Entry hash plus sealing in P1. External anchoring later |
| Q-AD-14 | Staff data and the audit log as personal data | Lawful basis and privacy notice for administrators. Whether excluding IP and user agent from the log satisfies investigations. Retention of `AdminProfile` after departure | No IP or user agent in the log (they stay in `SecurityAuditLog`). Basis and notice decided with the privacy professional (Part 27 (Security & GDPR) §28) |
| Q-AD-15 | Admin session and working-hours policy | Idle timeout, absolute lifetime, refresh, concurrent session cap, working-hours alerting | Idle 15 min, absolute 8 h, no extension by refresh, cap undecided, alerting off until defined |
| Q-AD-16 | Approval expiry and escalation | Expiry per action type. Reminders. What happens to a request nobody decides | 72 hours for all (aligned with Part 25 (Global Settings) Q-GS-1). Reminder to checkers at 24 hours before expiry |
| Q-AD-17 | Bulk notifications by Admin (Part 28 (Notification) Q11) | Who may send. Any approval | `admin:notification-campaign:manage` tier 2, gate left to Notification |
| Q-AD-18 | First-release dashboard | Which sections are mandatory. Real-time versus periodic (Part 32 (Reporting) Q2). Who sees finance counts | The eight sections in 7.3, counts only, all `LIVE` except rates |
| Q-AD-19 | Emergency suspension follow-up | Whether a second `SUPER_ADMIN` must acknowledge within a time limit | Notification and `CRITICAL` audit only. No acknowledgement step |
| Q-AD-20 | Staff using business accounts | Whether staff may also hold a Customer, Driver or Operator `User`, and under what controls | Allowed as a separate `User` (1.2). Not linked by this module. A policy for conflicts of interest is for the business |
| Q-AD-21 | Authentication and Part 27 (Security & GDPR) alignment | Whether they adopt: `createAdminUser(tx, …)`, `changeAdminTier`, `StepUpService`, the four new step-up scopes, `MfaAdminService`, rejecting admin self-deactivation, `SA`-only permission management | Yes. Each is recorded as a delta in 1.4 and 9.8 |

---

## 15. Final Architecture Rules

- `ADMIN` and `SUPER_ADMIN` are staff identities, isolated from every business role. There is no impersonation.
- `SUPER_ADMIN` is not a bypass. It is subject to step-up, maker-checker, audit and the no-self-approval rule.
- Admin permissions are validated independently of the role. The `ADMIN` role alone grants nothing.
- Enforcement reads `UserPermission` through Authentication. This module owns the catalogue, templates and desired sets, and writes only through `PermissionService`.
- Role templates are convenience bundles, copied on assign, versioned and never read at request time. There are exactly six primary roles.
- Every `admin:*` code has a tier, a step-up scope and an area. An unclassified code is T3 and `SA` until classified.
- No actor grants a code they do not hold, grants anything to themselves, or grants an `SA` code to an `ADMIN`.
- Admin accounts are managed only by `SUPER_ADMIN`. Admin accounts cannot self-deactivate.
- At least one `ACTIVE` `SUPER_ADMIN` always exists. Two eligible `SUPER_ADMIN` accounts are the operational quorum for dual control, and quorum is restored by the controlled command, never by an approver approving their own request.
- Protective actions are immediate. Privilege-restoring and widening actions are dual-controlled.
- A gated action does nothing until a different, eligible person approves exactly the payload they reviewed.
- The approval engine is generic. The domain executor performs the domain's own transition inside the approval transaction, and external calls happen after commit.
- No gate, no go: an action classed T3 is refused if its gate or policy cannot be evaluated. No flag, setting or role disables the gate.
- An unset threshold means every amount needs approval.
- Domain modules own their state machines and histories. This module owns authority, tier, scope, gate and audit.
- `AdminAuditLog`, `SecurityAuditLog` and `DataAccessLog` are three different records and are never merged.
- `AdminAuditLog` is append-only, written in the same transaction as the action, and a failed audit write fails the action.
- Audit entries carry IDs, never names, IP addresses, user agents, secrets or document content. Summaries come from allow-list projections.
- Audit history is never removed because an account is deactivated or erased. No purge exists until the retention decision is made.
- Reporting reads audit data only through a bounded aggregate contract. This module creates no analytics table.
- The dashboard shows work queues and health, not analytics. It reads authoritative sources through provider contracts, contains no personal data or money, and degrades per section.
- Events and jobs are idempotent. State changes and their outbox events commit together.
- Legal retention periods, legal bases and the lawful handling of staff data are decided through the Part 27 (Security & GDPR) process, not here.

---

## 16. Related Backend Modules

This module integrates with:

- Basic Backend Setup (Part 1).
- TVDE Operator Management (Part 2).
- Fleet Manager Management (Part 3).
- Driver Registration (Part 4).
- Driver Document Management (Part 5).
- Vehicle Management (Part 7).
- Driver Eligibility Management (Part 9).
- Notifications & Expiry Monitoring (Part 11).
- Ride Management (Part 13).
- Ride Matching & Dispatch (Part 14).
- Fare Calculation & Pricing (Part 16).
- Payment Management (Part 17).
- Wallet & Transaction Management (Part 18).
- Driver Earnings & Payout (Part 19).
- Operator Revenue & Settlement (Part 20).
- Cancellation & Refund Management (Part 21).
- Part 23 (Authentication, Users & RBAC Management).
- Part 26 (Customer Management).
- Part 25 (Global Settings & Platform Configuration).
- Part 27 (Security & GDPR Management).
- Part 31 (Support & Dispute Management).
- Part 30 (Rating & Review Management).
- Part 29 (Promo Code & Discount Management).
- Part 28 (Notification Management).
- Part 32 (Reporting & Analytics).
- Part 22 (System Architecture & Infrastructure).
- Part 33 (Background Jobs & Scheduler Management).
- Part 34 (External API Integration Management).

**Priority:** P1 – Admin Governance, Approval Control, and Audit (foundational primitives `AdminAuditLog`, the permission catalogue, admin provisioning and the approval gate are P0 per Roadmap §6)
