# Part 23 – Authentication, Users & RBAC Management

## 1. Introduction & Architectural Scope

### 1.1 Purpose

The Authentication, Users & RBAC Management module owns the platform's **authentication identity** (the `User`), the credentials that prove it, the account lifecycle, the binding of roles to that identity, the permission catalogue, and the shared token contracts (verification and invitation) that other modules rely on.

It is the single place that answers four questions for every protected request:

1. Who is calling, and is the account allowed to act at all?
2. Which role or administrative permission authorizes the operation?
3. For a Fleet Manager, which Operator membership scopes the operation?
4. Does the caller own, or legitimately belong to, the target resource?

Core responsibilities:

- User identity and account status lifecycle.
- Registration (self-signup and invitation-led).
- Credential management: password, OTP, social login, MFA hooks.
- Access and refresh token issuance, rotation and revocation.
- Multi-role binding and administrative role isolation.
- Permission catalogue and permission assignment (Admin scopes and Operator-scoped Fleet Manager permissions).
- Shared `VerificationToken` and `InvitationToken` contracts used by Parts 3 and 4.
- The four-layer authorization pipeline and its middleware contracts.
- The identity side of the GDPR erasure handshake.

This module does not own business profiles, business statuses, sessions, consent, privacy requests or the security audit log (see 1.3).

### 1.2 Core Separation Principle

Authentication identity stays strictly separate from role profiles.

- `User` holds only identity and credential data: contact points, credential hash, account status.
- `Customer`, `Driver`, `Operator` and `OperatorMember` hold business and profile data and are owned by their own modules. They reference `User` by `userId` and never store credentials.
- `UserRoleBinding` is the only record that says a User holds a role. A role binding is necessary but never sufficient to access role-owned resources: ownership, membership and permission checks still apply (Part 1, Important Notes).
- A role-specific status (for example Operator `SUSPENDED`, Driver registration `REGISTRATION_SUBMITTED`) is never stored on `User`, and `UserAccountStatus` is never stored on a role entity.

### 1.3 Ownership Boundaries

| Concern | Owner | This module's role |
|---|---|---|
| `User`, `UserRoleBinding`, `SocialIdentity`, `MfaCredential`, `MfaRecoveryCode` | **This module** | Defines and mutates |
| `VerificationToken`, `InvitationToken` | **This module** | Defines schema, lifecycle and service contract |
| `Permission`, `UserPermission` | **This module** | Defines catalogue model and enforcement. Individual codes are registered by owning modules |
| Four-layer authorization pipeline | **This module** | Defines middleware contracts and error codes |
| `UserSession`, session endpoints (`/security/sessions…`) | Part 27 (Security & GDPR) §23.1, §24 | Reads and writes through the session contract. Adds the reuse-detection fields in 7.2 |
| MFA endpoints (`/security/mfa/…`) | Part 27 (Security & GDPR) §24 | Owns credential storage and verification hook. SEC owns the enrolment endpoints |
| `UserConsent`, `UserLegalAcceptance`, `LegalDocumentVersion` | Part 27 (Security & GDPR) §23.2–23.4 | References only. Registration records acceptance through SEC |
| `PrivacyRequest`, retention policy, erasure workflow | Part 27 (Security & GDPR) §15, §16, §23.5–23.6 | Executes the identity step of erasure (3.5) |
| `SecurityAuditLog`, `DataAccessLog` | Part 27 (Security & GDPR) §21, §23.8–23.9 | Writes events (10.3). Does not define the table |
| `Operator`, Operator status, licence | Part 2 | Reads status. Provides the `TVDE_OPERATOR` binding |
| `OperatorMember`, Fleet Manager status, invitation workflow | Part 3 | Consumes `InvitationToken`. Enforces membership at layer 3 |
| `Driver`, registration status | Part 4 | Consumes `InvitationToken`. Provides the `DRIVER` binding |
| Driver account status | Part 4 (Driver Account Status addendum, ADR-009) | Gate only: `UserAccountStatus` |
| `Customer`, Customer account status | Part 26 (Customer Management) (separate spec) | Provides the `CUSTOMER` binding |
| Admin account provisioning workflows, admin dashboards | Part 24 (Admin & Super Admin Management) (separate spec) | Provides identity creation contract and permission enforcement |
| Notification delivery | Part 28 (Notification Management) | Calls its contract. Never delivers messages itself |

### 1.4 Consistency Verification Against Existing Documents

Verified against Part 1, Part 2, Part 3, Part 4, Part 27 (Security & GDPR) and Part 22 (System Architecture & Infrastructure). Nothing in those files was modified. Where this specification differs from or extends them, the delta is listed here so the owning document can be aligned later.

| # | Source | What the source says | How this spec treats it |
|---|---|---|---|
| 1 | Part 1, tasks 2–4 and notes | Authentication, RBAC and "account status management" are required, but no User model, no status values, no fields | Defined here (3, 7) |
| 2 | Part 1, notes | "User authentication information must remain separate from Driver and Operator business profiles". "Role-based authorization alone is not sufficient" | Adopted as 1.2 and the four-layer pipeline (6) |
| 3 | Part 3, Fleet Manager Status | INVITED, PENDING_VERIFICATION, ACTIVE, SUSPENDED, DEACTIVATED. No rejected or expired value, although invitation rejection, expiry and resend are required tasks | `InvitationToken` carries `REJECTED`, `EXPIRED`, `REVOKED` (5.2). **Part 3 must decide how `OperatorMember` reflects them** (Q-AU-11). Until then, only `OperatorMember.ACTIVE` ever grants access |
| 4 | Part 3, Important Notes | A Fleet Manager has an active membership only for the appointing Operator "unless the business rules explicitly allow multiple" | Multi-membership left open (Q-AU-9). Layer 3 supports both modes (6.4) |
| 5 | Part 4, invitation flow | Invitation must be tied to the inviting Operator. A Fleet Manager inviter must hold active membership and the required permission | Enforced at invitation creation and again at redemption (5.4) |
| 6 | Part 4, Registration Status | Registration statuses only. No account-status values | `UserAccountStatus` is the account gate. Registration status stays on `Driver` |
| 7 | Parts 9, 10, 13, 14 | Require an "active" or "suspended" **Driver account** | **Resolved by ADR-009.** The Part 4 addendum (§4A) defines `DriverAccountStatus`. This spec still guarantees only the `User` gate. The `DRIVER` `RoleProfileProvisioner` creates the `Driver` in `PENDING_ACTIVATION`. `Driver.userId` is nullable until an invited Driver accepts, and unique when set (ADR-002). A Driver `ErasureBlockerProvider` is registered by Part 4 |
| 8 | Part 2, Operator Status | No EXPIRED status, but notes say an expired Operator cannot operate | Layer 3 treats an expired licence as inactive (6.4). Status modelling stays with Part 2 |
| 9 | Part 27 (Security & GDPR) §23 | No `User`, no refresh-token model, no OTP or password-reset-token model, no MFA credential model. `UserSession` has one `refreshTokenHash` | `User`, `VerificationToken`, `MfaCredential` defined here. `UserSession` receives additive fields (7.2). Roadmap §9.2 names `RefreshToken`: it is realised as `UserSession` and not duplicated |
| 10 | Part 27 (Security & GDPR) §24 | Endpoints are written without `/api/v1` | This spec uses `/api/v1/…`. The global prefix applies to the SEC endpoints too |
| 11 | Part 22 (System Architecture) §4, §31 Q1 | "Express.js or NestJS" is undecided | Middleware contracts are written for Express.js as requested. The `AuthContext` and resolver contracts are framework-neutral so Nest guards can wrap them |
| 12 | Part 22 (System Architecture) §10 | Event examples are PascalCase (`CustomerRegistered`). Parts 13–15 use dotted lowercase | Dotted lowercase is used here (9) |
| 13 | Part 22 (System Architecture) §7 | Index on User `role` | Role is held in `UserRoleBinding`. The index moves to `(role)` on that table |
| 14 | Part 22 (System Architecture) §13 | "Admin permissions must be validated independently from the primary User role" | Admin permissions are checked at layer 2 against `UserPermission`, not inferred from the role |
| 15 | Roadmap §9.2 | Names `AdminAuditLog` and SEC names `SecurityAuditLog` | Both exist in the docs. This module writes to `SecurityAuditLog`. Admin management actions are additionally logged by the Part 24 (Admin) spec |
| 16 | Part 27 (Security & GDPR) §2, §3.1 | JWT alone is never sufficient. Methods include email and password, phone and OTP, social, Apple, refresh, MFA | Adopted (4, 6) |

---

## 2. User Roles & Multi-Role Identity Model

### 2.1 Roles

```ts
enum UserRole {
  CUSTOMER
  DRIVER
  TVDE_OPERATOR
  FLEET_MANAGER
  ADMIN
  SUPER_ADMIN
}
```

| Role | Meaning | Identity-side rule |
|---|---|---|
| `CUSTOMER` | Books rides | Self-service |
| `DRIVER` | Drives. Has a separate `Driver` profile (Part 4) | Self-service, or via `InvitationToken` |
| `TVDE_OPERATOR` | Role of the person who owns an `Operator` entity (Part 2). The role is not the entity | Self-service. The `Operator` profile starts in `DRAFT` |
| `FLEET_MANAGER` | A User with an active `OperatorMember` (Part 3). Not a business entity | **Invitation only** |
| `ADMIN` | Platform administrator limited to assigned permissions | Provisioned by a `SUPER_ADMIN` only |
| `SUPER_ADMIN` | Platform-wide authority, subject to security controls and audit (Part 27 (SEC) §3.2) | Provisioned by another `SUPER_ADMIN`. The first one by a controlled bootstrap (Q-AU-4) |

### 2.2 Multi-Role Binding

One `User` can hold several roles. This avoids duplicate accounts, as Part 4 requires ("link that account instead of creating a duplicate").

Rules:

1. A role is held through one `UserRoleBinding` row per `(userId, role)`.
2. Non-admin roles (`CUSTOMER`, `DRIVER`, `TVDE_OPERATOR`, `FLEET_MANAGER`) may be combined, with the constraints below.
3. `ADMIN` and `SUPER_ADMIN` are **isolated**: a User holding either of them cannot hold any non-admin role, and a User holding any non-admin role cannot be granted either of them. `ADMIN` and `SUPER_ADMIN` are mutually exclusive on one User.
4. Isolation is enforced in the service layer inside the same transaction that locks the `User` row (`SELECT … FOR UPDATE`). It is not enforced by the client. A database trigger as a second line of defence is recommended.
5. Admin accounts are never created by public registration or by invitation redemption. Any attempt returns `USER_ROLE_CONFLICT_ADMIN_ISOLATION` or `AUTH_REGISTRATION_ROLE_NOT_ALLOWED`.
6. Granting a role never grants a business capability. The owning module provisions its profile (`Customer`, `Driver`, `Operator`) through the `RoleProfileProvisioner` contract in the same transaction (8.4).
7. Revoking a role sets `revokedAt` and keeps the row. The role profile is not deleted. The owning module decides what happens to its profile through `user.role.revoked`.
8. A `FLEET_MANAGER` binding states only that the User may hold memberships. Authority comes from an `OperatorMember` in `ACTIVE` status plus granted permissions (layer 3).
9. A role entering through an invitation requires that the target User is not an admin account (`INVITATION_ROLE_CONFLICT`).
10. Whether the same User may be both `TVDE_OPERATOR` and `DRIVER`, or `TVDE_OPERATOR` and `FLEET_MANAGER` for another Operator, is **not decided in the docs**. The default here is to allow them. See Q-AU-9.

### 2.3 Acting Role

The API does not use an "active role" switch. Each route declares the roles it accepts. If a User holds more than one accepted role, layer 4 is evaluated for each accepted role the User holds, and the request passes when any one succeeds. The first successful role in precedence order `SUPER_ADMIN > ADMIN > TVDE_OPERATOR > FLEET_MANAGER > DRIVER > CUSTOMER` becomes `req.auth.actingRole` and is recorded in audit logs. See Q-AU-10 for the alternative of an explicit acting-role header.

### 2.4 Role-to-Entity Mapping Matrix

| Role | Profile entity | Link | Owner spec | Entry path | Scope source (layer 3/4) |
|---|---|---|---|---|---|
| `CUSTOMER` | `Customer` | `Customer.userId` | Part 26 (Customer Management) | Self-signup | Own resources |
| `DRIVER` | `Driver` | `Driver.userId` | Part 4 | Self-signup or invitation | Own resources. Eligibility from Part 9 (not here) |
| `TVDE_OPERATOR` | `Operator` | `Operator.userId` | Part 2 | Self-signup | `Operator.id` of the owner |
| `FLEET_MANAGER` | `OperatorMember` | `OperatorMember.userId` + `operatorId` | Part 3 | Invitation | Active membership, Operator status, granted permissions |
| `ADMIN` | None (identity only) | `UserPermission` rows with `scopeType = PLATFORM` | Part 24 (Admin & Super Admin Management) | Provisioned | Assigned permission codes |
| `SUPER_ADMIN` | None (identity only) | Implicit platform authority | Part 24 (Admin & Super Admin Management) | Provisioned | Platform-wide, step-up for sensitive codes |

---

## 3. User Account Status & Lifecycle

### 3.1 UserAccountStatus

```ts
enum UserAccountStatus {
  PENDING_VERIFICATION   // created, contact not yet verified
  ACTIVE                 // may authenticate and use the platform
  SUSPENDED              // blocked by an administrator or by the security policy
  DEACTIVATED            // blocked by the user or by an administrator, reversible
  DELETED_ANONYMIZED     // terminal, personal data erased or anonymized
}
```

`UserAccountStatus` is the **outermost gate** (layer 1). Only `ACTIVE` passes. A `PENDING_VERIFICATION` User can call only the verification, resend and password-setup endpoints (8.1).

### 3.2 State Transition Matrix

| # | From → To | Actor | Preconditions | Side effects |
|---|---|---|---|---|
| T1 | none → `PENDING_VERIFICATION` | Anonymous (self-signup) | Role in `{CUSTOMER, DRIVER, TVDE_OPERATOR}`. Identifier not in use. Legal acceptance supplied | Create `User` and `UserRoleBinding`. Run `RoleProfileProvisioner` in the same transaction. Create `VerificationToken`. Record legal acceptance through SEC. Emit `user.registered` |
| T2 | none → `ACTIVE` | Invitee (invitation redemption) | `InvitationToken` is `PENDING`. Invited contact proven by token possession or OTP (5.4) | As T1, plus the invited contact is marked verified. Emit `user.registered`, `auth.invitation.accepted` |
| T3 | none → `PENDING_VERIFICATION` | `SUPER_ADMIN` (admin provisioning) | Actor holds `admin:user:create-admin` and a valid step-up | Create `User` with `ADMIN` or `SUPER_ADMIN` binding. Password set by invitation-style link. `ACTIVE` only after password set and MFA enrolled |
| T4 | `PENDING_VERIFICATION` → `ACTIVE` | User | One required contact verified (Q-AU-6) | Mark contact verified. Emit `user.status.changed`. May issue first tokens |
| T5 | `ACTIVE` → `SUSPENDED` | `ADMIN` with `admin:user:suspend`, or `SUPER_ADMIN`, or the security policy | Reason is required. Actor is not the target. A `SUPER_ADMIN` target needs a `SUPER_ADMIN` actor. Cannot suspend the last active `SUPER_ADMIN` | Revoke all sessions. Terminate active refresh families. Emit `user.status.changed`. Notify the user |
| T6 | `PENDING_VERIFICATION` → `SUSPENDED` | Same as T5 | Same as T5 | Same as T5 |
| T7 | `SUSPENDED` → `ACTIVE` | `ADMIN` with `admin:user:reactivate`, or `SUPER_ADMIN` | Reason required. Contact verified, otherwise the target is `PENDING_VERIFICATION` | Emit `user.status.changed`. No sessions are restored |
| T8 | `ACTIVE` → `DEACTIVATED` | The user (step-up required), or an administrator with `admin:user:deactivate` | Self-deactivation may be blocked by an open obligation reported by the owning module (Q-AU-12) | Revoke all sessions. Emit `user.status.changed`. Role profiles are untouched |
| T9 | `DEACTIVATED` → `ACTIVE` | The user (reactivation flow) if the user deactivated themself. Administrator only if an administrator deactivated | Fresh verification of a contact. Credentials valid | Emit `user.status.changed` |
| T10 | `SUSPENDED` → `DEACTIVATED` | Administrator | Reason required | Emit `user.status.changed` |
| T11 | `PENDING_VERIFICATION` → `DELETED_ANONYMIZED` | System job `auth.user.unverified.cleanup` | Unverified for longer than the retention window (Q-AU-8). No business records exist | Anonymization routine (3.5) |
| T12 | `ACTIVE`, `SUSPENDED`, `DEACTIVATED` → `DELETED_ANONYMIZED` | System, after an approved `DATA_ERASURE` privacy request | Erasure handshake completed (3.5) | Anonymization routine. Terminal |

Forbidden transitions return `USER_STATUS_TRANSITION_INVALID`. In particular:

- `DELETED_ANONYMIZED` is terminal. There is no way back.
- `DEACTIVATED` → `SUSPENDED` is not allowed. A deactivated account already cannot authenticate. To suspend it, reactivate it first.
- A user cannot change their own status to `SUSPENDED` or reactivate themself from `SUSPENDED`.
- Status changes use optimistic locking on `User.version`. A stale write returns `USER_VERSION_CONFLICT`.

Every transition writes `statusChangedAt`, `statusChangedByUserId` and `statusReason`, then a `SecurityAuditLog` entry (10.3), then an outbox event (9.1).

### 3.3 Interaction With Role-Specific Statuses

| Role-specific state | Owner | Rule |
|---|---|---|
| Operator status (Part 2: DRAFT … DEACTIVATED) | Part 2 | Independent of `UserAccountStatus`. A non-`ACTIVE` owner `User` is blocked at layer 1 regardless of Operator status. Whether the Operator itself is suspended when its owner is suspended is a business decision (Q-AU-13) |
| `OperatorMember` status (Part 3) | Part 3 | Layer 3 requires `ACTIVE`. A suspended or deactivated `User` also loses access at layer 1 |
| Driver registration status (Part 4) | Part 4 | `REGISTRATION_COMPLETED` never overrides the account gate. Not eligibility |
| Driver account status | Part 4 addendum (ADR-009) | Parts 9, 10, 13, 14 read it through `DriverAccountReader`. This module only provides `User` gate events |
| Customer account status | Part 26 (Customer Management) | Same rule |
| Driver eligibility | Part 9 | `user.status.changed` to a non-active value is a documented recalculation trigger ("Driver account suspension or activation", Part 9) |

Rules:

1. A role-specific status can never lift a `User` that is not `ACTIVE`.
2. `User` being `ACTIVE` never implies that any role entity is active.
3. This module emits `user.status.changed`. Owning modules decide their reaction and perform it themselves. This module never writes to another module's tables.

### 3.4 Administrative Safeguards

- At least one `ACTIVE` `SUPER_ADMIN` must always exist (`USER_LAST_SUPER_ADMIN`).
- No actor may suspend, deactivate or change the roles or permissions of their own account (`USER_SELF_ACTION_FORBIDDEN`, `RBAC_SELF_GRANT_FORBIDDEN`).
- Changing `ADMIN` permissions and deactivating privileged accounts require step-up (Part 27 (SEC) §5).

### 3.5 GDPR Erasure Handshake

Account deactivation and data erasure are separate workflows (Part 27 (SEC) §16). Erasure is initiated and tracked by the Part 27 (Security & GDPR) module (`PrivacyRequest` of type `DATA_ERASURE`). This module executes only the identity step.

1. SEC verifies the requester's identity and marks the request approved for erasure (Part 27 (SEC) §15 workflow).
2. SEC calls `UserLifecycleService.beginErasure(userId, privacyRequestId)`.
3. This module queries each registered `ErasureBlockerProvider` (Customer, Driver, Operator, Wallet, Payment, Support, and others). Blockers include open rides, unsettled balances, pending disputes, legal holds and Operator ownership. Any blocker returns `USER_ERASURE_BLOCKED` with machine-readable blocker codes and SEC decides whether to defer or reject.
4. If there are no blockers, the access is locked first: the account moves to `DEACTIVATED` with `statusReason = ERASURE_PENDING`, all sessions are revoked, and `user.anonymization.requested` is emitted.
5. Each module anonymizes or pseudonymizes its own data and keeps financial and legal records as required by its retention policy (Part 27 (SEC) §16). Each acknowledges through `user.anonymization.acknowledged`.
6. When all required acknowledgements are received, or the deadline passes (SEC tracks it), the job `auth.user.anonymize` runs and moves the account to `DELETED_ANONYMIZED` (T12).
7. SEC completes the privacy request. The legal retention periods themselves are undecided (Part 27 (SEC) §28) and not set here.

Anonymization rules are in 10.5.

---

## 4. Authentication Flows & Credential Management

### 4.1 Entry Paths

| Role | Self-signup | Invitation-led | Admin-provisioned |
|---|---|---|---|
| `CUSTOMER` | Yes | No | No |
| `DRIVER` | Yes (Part 4, self-registration) | Yes (Part 4, invited registration) | No |
| `TVDE_OPERATOR` | Yes (Part 2) | No | No |
| `FLEET_MANAGER` | **No** | Yes (Part 3) | No |
| `ADMIN` | No | No | Yes |
| `SUPER_ADMIN` | No | No | Yes |

`POST /api/v1/auth/register` accepts `role` in `{CUSTOMER, DRIVER, TVDE_OPERATOR}` only.

A person who already has a `User` and wants another self-service role uses `POST /api/v1/users/me/roles` (8.2). This is how an existing `CUSTOMER` becomes a `DRIVER` without a second account.

### 4.2 Self-Signup

1. The client submits an identifier (email, phone number or both), a password (or a social credential), the requested role and the legal document versions accepted.
2. The service normalizes the identifier (lowercased email, E.164 phone), checks the policy, and in a single transaction creates `User` (`PENDING_VERIFICATION`), `UserRoleBinding`, the role profile through `RoleProfileProvisioner`, and the `VerificationToken`.
3. Legal acceptance is recorded through the Part 27 (Security & GDPR) contract (`UserLegalAcceptance`). Marketing consent is separate and optional (Part 27 (SEC) §12).
4. The response never reveals whether an identifier already existed. A duplicate identifier returns the same `202` shape and a notice is sent to the existing holder (anti-enumeration).
5. No access token is issued until the account is `ACTIVE`. Verification confirmation (4.4) returns the first token pair.

### 4.3 Email and Password

- Hashing: **Argon2id** (Part 27 (SEC) §4.1). Parameters live in configuration and are stored in the PHC string so they can change. A successful login with outdated parameters triggers a rehash.
- Passwords are never stored in plain text, never reversibly encrypted, never logged (Part 27 (SEC) §4.1, §21).
- Minimum password policy and breached-password checks: Q-AU-5.
- A server-side pepper may be applied through the key management service (Q-AU-5).
- Login:
  1. Find the User by normalized identifier. If none, verify the password against a fixed dummy hash so response time does not reveal existence.
  2. Verify the password.
  3. Only after the credential is valid, evaluate `accountStatus`. Return `AUTH_ACCOUNT_PENDING_VERIFICATION`, `AUTH_ACCOUNT_SUSPENDED` or `AUTH_ACCOUNT_DEACTIVATED`. A `DELETED_ANONYMIZED` account is returned as `AUTH_INVALID_CREDENTIALS`.
  4. If MFA applies (4.8), return an MFA challenge instead of tokens.
  5. Otherwise create a `UserSession` and issue the token pair.
- Failed attempts are rate limited per identifier and per IP (10.1). Lockout is progressive delay, not permanent lock, so an attacker cannot lock out a victim indefinitely.
- Password reset:
  - `POST /auth/password/forgot` always returns `202` with the same body.
  - A `VerificationToken` with purpose `PASSWORD_RESET` (link) is sent. It is single use and expires (TTL in 5.1).
  - `POST /auth/password/reset` consumes it, sets a new Argon2id hash, revokes **all** sessions, and emits `user.password.changed`.
  - Accounts with no password (social only) use the same flow to set one.
- Password change (`POST /auth/password/change`) requires the current password and revokes all other sessions.

### 4.4 Purpose-Scoped OTPs

OTPs verify contact ownership and can also act as a second step. Part 27 (SEC) §4.2 requirements apply: cryptographically secure, short validity, attempt limits, resend throttling, single use, hashed, purpose-specific.

- An OTP is bound to **purpose** and **target**. An OTP issued for `PHONE_VERIFICATION` cannot be used for `PASSWORD_RESET` or any sensitive operation. This is checked in the verifier, not by the caller.
- The OTP value is stored only as an HMAC (keyed with a secret held in key management), not a plain hash, because OTPs have low entropy.
- Persistent record: `VerificationToken` (7.1). Throttling and attempt counters live in Redis (10.1). If Redis is unavailable, throttling fails closed for OTP issuance.
- Consumption is a single conditional update (11.3). A used, expired, revoked or over-attempted token cannot be consumed again.
- Delivery goes through the Notification contract. The code appears only in the outbound message and is never logged.
- Confirming an OTP for `EMAIL_VERIFICATION` or `PHONE_VERIFICATION` sets the matching `emailVerifiedAt` or `phoneVerifiedAt`. If the User is `PENDING_VERIFICATION`, the transition T4 follows.
- Phone-and-OTP login (Part 27 (SEC) §3.1) uses purpose `LOGIN_OTP`.

### 4.5 Social Login and Apple Sign-In

- Supported providers are configuration driven. Apple is named in Part 27 (SEC) §3.1. Other providers are a decision (Q-AU-7).
- The client sends a provider ID token and nonce. The server validates signature, issuer, audience, expiry and nonce, and rotates provider keys (Part 27 (SEC) §4.4). The client's own claims are never trusted.
- Lookup by `(provider, providerSubject)` in `SocialIdentity`:
  - Found: log in (status gate and MFA still apply).
  - Not found, and no existing account matches: create a new User through the self-signup rules. `role` is required and limited as in 4.1.
  - Not found, but the provider email matches an existing User: **never link automatically**. Return `AUTH_SOCIAL_LINK_REQUIRED`. The user must authenticate with an existing method (password, or OTP to the matching contact) and then call the link endpoint (SEC: "accounts are linked only through verified identity workflows").
- An unverified provider email is never treated as verified (Part 27 (SEC) §4.4). Private relay addresses are never used to match existing accounts.
- A User cannot unlink their last remaining login method (`AUTH_LAST_LOGIN_METHOD`).

### 4.6 Access and Refresh Tokens

Access token (JWT):

| Claim | Meaning |
|---|---|
| `sub` | `userId` |
| `sid` | `UserSession` id |
| `roles` | Roles at issue time. **Advisory for clients only.** The server never authorizes from this claim |
| `iss`, `aud`, `iat`, `exp`, `jti` | Standard claims. Issuer and audience are validated on every request (Part 27 (SEC) §4.3) |

- Access tokens are short lived. Signing algorithm and key rotation policy are open (Q-AU-1). Asymmetric signing with a `kid` header is recommended. Key metadata is tracked through `EncryptionKeyMetadata` (Part 27 (SEC) §23.10).
- Because authorization is read from the database on each request (6.2), role, status or membership changes take effect immediately, not at token expiry.
- Refresh token: opaque, at least 256 bits from a CSPRNG, stored only as a hash in `UserSession.refreshTokenHash`.
- **Rotation**: every refresh issues a new refresh token and invalidates the previous one.
- **Reuse detection**: if a previously rotated refresh token is presented after the grace window, the whole token family is revoked and `auth.session.reuse.detected` is emitted (11.2).
- A revoked session cannot refresh. A suspended, deactivated or anonymized User cannot refresh.
- Logout revokes the current session. "Log out everywhere" is `POST /security/sessions/revoke-all` (Part 27 (SEC) §24).
- Transport of the refresh token (response body for mobile, `HttpOnly` cookie for web) is open (Q-AU-2).

### 4.7 Tokens After Sensitive Events

| Event | Effect on sessions |
|---|---|
| Password reset or change | All sessions revoked (change keeps the current one) |
| Status to `SUSPENDED`, `DEACTIVATED`, `DELETED_ANONYMIZED` | All sessions revoked |
| Role revoked | No session revocation needed (roles are read per request) |
| Fleet Manager membership removed | Immediate loss of access at layer 3 |
| MFA disabled or reset | All other sessions revoked |
| Reuse detected | Family revoked |

### 4.8 MFA and Step-Up Hooks

Enrolment and management endpoints are owned by Part 27 (Security & GDPR) (`/security/mfa/*`, Part 27 (SEC) §24). This module owns the credential storage (`MfaCredential`) and the verification hook.

- Methods: TOTP and WebAuthn/passkeys. SMS OTP is not the only method for administrative accounts (Part 27 (SEC) §5).
- Enforcement policy is open (Q-AU-3). SEC states MFA "should be strongly considered mandatory" for `ADMIN` and `SUPER_ADMIN`. The recommended default in this spec: mandatory for both, optional for other roles.
- Login with MFA:
  1. `POST /auth/login` with valid credentials returns `{ mfaRequired: true, mfaChallengeToken, methods }`. No session exists yet.
  2. `POST /auth/login/mfa` verifies the code and creates the session.
  3. An admin account without an enrolled factor receives a limited `mfaEnrollmentToken` that is accepted only by the SEC enrolment endpoints.
- **Step-up**:
  - `POST /auth/step-up` verifies a fresh second factor (or password if no factor is enrolled and policy allows) and returns a short-lived `stepUpToken` bound to the session and a `StepUpScope`.
  - Protected routes declare `requireStepUp(scope)` and read `X-Step-Up-Token`.
  - Step-up state is stored in Redis (10.1). If Redis is unavailable, step-up fails closed.

```ts
enum StepUpScope {
  ACCOUNT_SECURITY_CHANGE
  PAYOUT_DESTINATION_CHANGE
  SENSITIVE_PROFILE_UPDATE
  HIGH_VALUE_REFUND_APPROVAL
  FINANCIAL_ADJUSTMENT
  GLOBAL_PRICING_CONFIG_CHANGE
  ADMIN_PERMISSION_CHANGE
  PRIVILEGED_ACCOUNT_DEACTIVATION
}
```

These eight scopes mirror the list in Part 27 (SEC) §5. Any `Permission` with `isSensitive = true` implies a step-up (6.6). Which refunds count as "high value" is a Payment and Refund decision, not set here.

---

## 5. Verification & Invitation Token Contracts

### 5.1 VerificationToken

Used for contact verification, password reset, contact change and login OTP.

```ts
enum VerificationPurpose {
  EMAIL_VERIFICATION
  PHONE_VERIFICATION
  PASSWORD_RESET
  EMAIL_CHANGE
  PHONE_CHANGE
  LOGIN_OTP
  INVITATION_CONTACT_VERIFICATION
}
enum VerificationChannel { EMAIL, SMS }
enum VerificationMethod  { OTP, LINK }
enum VerificationStatus  { PENDING, CONSUMED, EXPIRED, REVOKED }
```

| Purpose | Method | Channel | Proposed TTL | Max attempts | Notes |
|---|---|---|---|---|---|
| `EMAIL_VERIFICATION` | OTP or LINK | EMAIL | 15 min (OTP) / 24 h (link) | 5 | |
| `PHONE_VERIFICATION` | OTP | SMS | 5 min | 5 | |
| `PASSWORD_RESET` | LINK | EMAIL (or SMS) | 30 min | 1 | Consumption revokes all sessions |
| `EMAIL_CHANGE`, `PHONE_CHANGE` | OTP | New contact | 10 min | 5 | Needs step-up. Sent to the **new** contact. The old one is notified |
| `LOGIN_OTP` | OTP | SMS or EMAIL | 5 min | 5 | Phone-and-OTP login |
| `INVITATION_CONTACT_VERIFICATION` | OTP | The invited contact | 10 min | 5 | Used when the accepting account has no matching verified contact (5.4) |

All TTL values are proposals and subject to Q-AU-8.

Rules:

1. Only the HMAC or hash of the secret is stored. The secret is never recoverable.
2. A token is single use. Status moves `PENDING → CONSUMED` once and never back.
3. Issuing a new token for the same `(userId, purpose, target)` moves the previous `PENDING` one to `REVOKED`.
4. Resend: minimum interval between sends (60 s proposed), maximum resends per token (3 proposed) and per hour per target (10.1). Exceeding returns `AUTH_OTP_RESEND_THROTTLED`.
5. Attempts are counted atomically. At `maxAttempts` the token becomes `REVOKED` and returns `AUTH_OTP_ATTEMPTS_EXCEEDED`.
6. Expiry is enforced at read time (`expiresAt <= now()` is treated as expired even if the status is still `PENDING`) and by the cleanup job `auth.token.cleanup`.
7. Confirmation must repeat the purpose and target. A mismatch is the same error as an invalid code.
8. Terminal tokens are retained for the period in Q-AU-8 and then deleted (they contain no usable secret).

### 5.2 InvitationToken

A shared, durable invitation record used by Part 3 (Fleet Manager invitations) and Part 4 (Driver invitations). It carries the **link and lifecycle**. The business effect (an `OperatorMember` or `Driver` row) stays in the owning module.

```ts
enum InvitationPurpose {
  FLEET_MANAGER_MEMBERSHIP     // Part 3
  DRIVER_REGISTRATION          // Part 4
  DRIVER_OPERATOR_ASSOCIATION  // Part 6, only if Part 6 adopts this contract (Q-AU-11)
}
enum InvitationStatus { PENDING, ACCEPTED, REJECTED, EXPIRED, REVOKED }
enum InvitationTargetType { OPERATOR_MEMBER, DRIVER, DRIVER_OPERATOR_ASSOCIATION }
```

Lifecycle:

```
              resend (rotates secret, stays PENDING)
                 ┌──────┐
                 ▼      │
create ──► PENDING ─────┘
             │ ├────────► ACCEPTED   (invitee redeems)
             │ ├────────► REJECTED   (invitee declines)
             │ ├────────► EXPIRED    (expiresAt reached)
             │ └────────► REVOKED    (inviter, Operator or administrator withdraws)
```

All four non-pending states are **terminal and immutable**. Invitation history is preserved (Part 11).

| Transition | Who | Rule |
|---|---|---|
| create | The owning module (Part 3 or 4) through `InvitationService.create` | Inviter authorized by the owning module. See 5.3 |
| resend | Inviter through the owning module | Same row stays `PENDING`. Old secret is invalidated. New secret generated. `resendCount` incremented. `expiresAt` reset, but never beyond `createdAt + maxLifetime` (proposed 30 days). Cap on resends (3 proposed) → `INVITATION_RESEND_LIMIT` |
| accept | Invitee | 5.4 |
| reject | Invitee, token only, no account needed | Sets `REJECTED`. Emits `auth.invitation.rejected` |
| expire | System | Job `auth.invitation.expire`, or lazily at redemption |
| revoke | Inviter, the Operator owner, an authorized `ADMIN`, or the system (5.5) | Reason required |
| new invitation after terminal | Inviter | A **new** row is created and may reference the old one in `supersedesInvitationId`. Terminal rows are never reopened (Part 11: "an authorized user can send a new invitation") |

Default TTL (proposed): 7 days, Q-AU-8.

### 5.3 Creation Rules

1. `operatorId` is mandatory. The invitation is permanently tied to the inviting Operator (Part 4).
2. If the inviter is a Fleet Manager, `inviterMembershipId` is mandatory. The service verifies at creation that the membership is `ACTIVE`, the Operator is approved and valid, and the inviter holds the required permission code. For Driver invitations that code is `fleet:driver:create`.
3. Part 3 lets an approved Operator invite Fleet Managers. It does not say that a Fleet Manager may invite another Fleet Manager, so this spec does not permit it: `FLEET_MANAGER_MEMBERSHIP` invitations require the Operator owner as inviter (`inviterMembershipId` must be null).
4. Only one `PENDING` invitation may exist per `(purpose, operatorId, contactHash)`. A second attempt returns `INVITATION_ALREADY_PENDING`.
5. The target contact is normalized and stored encrypted (`contactEncrypted`), with a keyed hash (`contactHash`) for dedupe and lookup. Plaintext is never logged.
6. Invitations never disclose whether the contact already has an account, either to the inviter or to the public validation endpoint.
7. The plaintext token is created at dispatch time. It exists only in memory and in the outbound message. It is never stored, logged or placed in an outbox payload (`InvitationService.dispatch(invitationId)` calls the Notification contract directly).

### 5.4 Redemption

Redemption is one database transaction.

1. **Validate** (`POST /auth/invitations/validate`, public): find by token hash, return `purpose`, Operator display name, masked contact, `expiresAt`. No account existence signal.
2. **Choose a path**:
   - **New account**: the invitee sets a password (or social credential) and accepts legal documents. Possession of a link delivered to the invited contact proves control of that contact, so the contact is marked verified and the User is created as `ACTIVE` (T2). Whether the high-privilege `FLEET_MANAGER` path should also require an OTP to the contact is Q-AU-11.
   - **Existing account (authenticated)**: allowed only if the account is `ACTIVE`, is not an admin account, and has a **verified** contact equal to the invited contact. Otherwise `INVITATION_CONTACT_MISMATCH` and the invitee must prove control of the invited contact with a `INVITATION_CONTACT_VERIFICATION` OTP. The account's own contacts are **not** changed by this proof.
3. **Claim atomically**:
   ```sql
   UPDATE "InvitationToken"
   SET    status = 'ACCEPTED', "acceptedByUserId" = $1, "acceptedAt" = now(), version = version + 1
   WHERE  id = $2 AND status = 'PENDING' AND "expiresAt" > now()
   RETURNING *;
   ```
   Zero rows means the invitation is no longer redeemable. The service then reads the current status and returns the specific error (`INVITATION_EXPIRED`, `INVITATION_ALREADY_ACCEPTED`, `INVITATION_REVOKED`, `INVITATION_REJECTED`). If it was `PENDING` and past `expiresAt`, it is marked `EXPIRED` in the same call.
4. **Re-verify inviter and Operator** (Operator `APPROVED`, valid licence, inviter membership still `ACTIVE` with the required permission). Otherwise `INVITATION_OPERATOR_INACTIVE` or `INVITATION_INVITER_NOT_AUTHORIZED`, and the claim is rolled back.
5. **Bind the role** with `UserRoleBinding` if not already bound (`grantSource = INVITATION`). Reject if the target is an admin account.
6. **Call the owning handler** (`InvitationRedemptionHandler`, 8.4) in the same transaction:
   - Part 3 handler links the User to the `OperatorMember` and advances its status. It must also enforce the single-Operator rule (Part 3) or the multi-membership decision (`INVITATION_MEMBERSHIP_CONFLICT`).
   - Part 4 handler links the User to the `Driver` profile and starts registration. Accepting does **not** complete Operator association (Part 4).
7. Emit `auth.invitation.accepted` through the outbox.

### 5.5 Automatic Revocation

| Trigger | Result |
|---|---|
| Operator becomes suspended, expired or deactivated | Pending invitations are **not** redeemable (`INVITATION_OPERATOR_INACTIVE`). Revocation is optional (Q-AU-11) |
| The inviting Fleet Manager is suspended, deactivated or removed | Pending invitations created by that member are `REVOKED` (recommended default, Q-AU-11) |
| The inviting User is suspended or deleted | Same |
| Owning module cancels the underlying `OperatorMember` or `Driver` invite | `REVOKED` through `InvitationService.revoke` |

Expiry behaviour towards Parts 3 and 4: on `auth.invitation.expired` and `auth.invitation.rejected`, the owning module updates its own record. **Part 3 and Part 4 currently have no status value for this** (1.4 item 3), and their enums must be extended or the pending row removed. This spec does not edit them.

Part 11 monitors upcoming expiry and sends reminders by reading `InvitationService.findExpiringSoon`. The status change is exclusively made by this module's `auth.invitation.expire` job.

---

## 6. Authorization, RBAC & Resource-Level Access Control

### 6.1 The Four-Layer Pipeline

Every protected route passes through four ordered layers. The first failing layer ends the request.

```
(1) Valid JWT / Session  &  UserAccountStatus === ACTIVE
        │
(2) Role  /  Admin Permission
        │
(3) Active OperatorMember scope  (FLEET_MANAGER)   [TVDE_OPERATOR: Operator scope]
        │
(4) Resource Ownership
```

| Layer | Question | Source of truth | Failure |
|---|---|---|---|
| 1 | Is this a valid, unrevoked session for an `ACTIVE` User? | JWT signature, issuer and audience, `UserSession` (revocation), `User.accountStatus` | `401 AUTH_TOKEN_*` / `AUTH_SESSION_REVOKED`, `403 AUTH_ACCOUNT_*` |
| 2 | Does the User hold an accepted role? For `ADMIN`, does the User hold the required permission? | `UserRoleBinding`, `UserPermission` (`PLATFORM`) | `403 RBAC_ROLE_FORBIDDEN`, `RBAC_PERMISSION_DENIED` |
| 3 | For `FLEET_MANAGER`: is there an `ACTIVE` `OperatorMember` for the target Operator, is the Operator usable, and is the required permission granted for that membership? | `OperatorMember`, `Operator`, `UserPermission` (`OPERATOR`) | `403 RBAC_MEMBERSHIP_INACTIVE`, `RBAC_OPERATOR_INACTIVE`, `RBAC_PERMISSION_DENIED`, `400 RBAC_OPERATOR_SCOPE_REQUIRED` |
| 4 | Does the resource belong to the caller, or to the caller's Operator? | Resolver supplied by the owning module | `403 RBAC_RESOURCE_FORBIDDEN` |

Principles:

- A valid JWT is never sufficient on its own (Part 27 (SEC) §2).
- Roles in the token are **never** used for authorization. Layers 1–3 read current state from the database on every request.
- There is no authorization cache in the baseline. Any future cache must invalidate immediately on status, role, permission or membership change, because removing a Fleet Manager "must immediately prevent further access" (Part 27 (SEC) §8). See Q-AU-14.
- The pipeline is **fail closed**. A missing resolver, an unreachable Operator service or a Redis outage (for step-up) denies the request.
- Layer 3 applies to `FLEET_MANAGER`. For `TVDE_OPERATOR`, layer 3 resolves the owner's `Operator` and checks its status. Resource ownership is then confirmed at layer 4.
- Eligibility is **not** decided here. It comes from the central Driver Eligibility module (Part 22 (System Architecture) §13).

### 6.2 AuthContext

```ts
interface AuthContext {
  userId: string;
  sessionId: string;
  accountStatus: UserAccountStatus;       // always ACTIVE after layer 1
  roles: UserRole[];                      // read from UserRoleBinding, not from the JWT
  actingRole?: UserRole;                  // set after layers 2–4
  adminPermissions?: ReadonlySet<string>; // loaded lazily for ADMIN
  operatorScope?: {                       // set at layer 3
    operatorId: string;
    operatorMemberId?: string;            // FLEET_MANAGER only
    operatorStatus: string;
    permissions?: ReadonlySet<string>;    // permission codes granted to this membership
  };
  stepUp?: { scope: StepUpScope; expiresAt: Date };
  requestId: string;
  correlationId: string;
  ipAddress: string;
  userAgent: string;
}
```

### 6.3 Layer 2: Roles and Admin Permissions

- `requireRole(...roles)` passes if the User holds any listed role through a non-revoked binding.
- `ADMIN`: the route must also declare a permission code. The User passes only if there is an active `UserPermission` for that code with `scopeType = PLATFORM`. The `ADMIN` role alone grants nothing (Part 22 (System Architecture) §13).
- `SUPER_ADMIN`: passes layer 2 for any code, because it holds platform-wide authority (Part 27 (SEC) §3.2). For codes marked `isSensitive`, step-up and MFA are still required, and every use is audited. Whether SUPER_ADMIN should also need explicit grants for the most sensitive codes is open (Q-AU-4).
- `CUSTOMER`, `DRIVER`, `TVDE_OPERATOR`: role only. Their limits come from layers 3 and 4.
- Permission checks never accept client-supplied role or permission values.

### 6.4 Layer 3: Operator Scope

For `FLEET_MANAGER`:

1. Resolve `operatorId` in this order: explicit route parameter, the owning resource through the module resolver, `X-Operator-Id` header, or the single active membership. If the User has more than one active membership and no explicit source exists, return `RBAC_OPERATOR_SCOPE_REQUIRED`. The single-membership case is the default under Part 3 and the multi-membership case is Q-AU-9.
2. Load `OperatorMember` by `(userId, operatorId)` through `OperatorAccessService.getMembership`. Require `membership.status === ACTIVE`.
3. Require the Operator to be usable: `APPROVED`, licence not expired, not suspended or deactivated (Part 2, Part 3). Otherwise `RBAC_OPERATOR_INACTIVE`.
4. Load the permission codes granted for this `operatorMemberId`. If the route declares a code, it must be present.
5. A Fleet Manager must not manage the Operator's own IMT licence verification (Part 3). Routes for licence verification must not list `FLEET_MANAGER` in `requireRole`.

For `TVDE_OPERATOR`: resolve the `Operator` where `Operator.userId = userId`. Routes declare `operatorStatus: 'APPROVED' | 'ANY'` (for example, editing a `DRAFT` profile uses `ANY`).

### 6.5 Layer 4: Resource Ownership

Owning modules supply resolvers. Minimum rules follow Part 27 (SEC) §8:

| Role | Rule |
|---|---|
| `CUSTOMER` | Resource belongs to the caller's `Customer` |
| `DRIVER` | Resource belongs to the caller's `Driver`, or a ride the Driver is authorized for |
| `TVDE_OPERATOR` | `resource.operatorId === operator.id` |
| `FLEET_MANAGER` | `resource.operatorId === operatorScope.operatorId` and the permission code is granted |
| `ADMIN`, `SUPER_ADMIN` | Allowed by permission. Data-subject-sensitive reads are written to `DataAccessLog` |

```ts
type OwnershipResolver = (ctx: AuthContext, req: Request) => Promise<boolean>;
```

A route that has no resolver must declare `ownership: 'NONE'` explicitly, and that declaration is reviewed. A missing declaration fails startup validation.

Cross-tenant requests return `RBAC_RESOURCE_FORBIDDEN`. A module may map this to `404` for resources whose existence must not leak. If it does, the module must say so in its own spec.

### 6.6 Permission Convention

Format: `<domain>:<resource>:<action>`, lowercase, hyphenated words, three segments.

- `domain`: `fleet` (Operator-scoped Fleet Manager permissions) or `admin` (platform-scoped Admin permissions).
- `resource`: noun from the owning module.
- `action`: `view`, `create`, `update`, `delete`, `manage`, `approve`, `reject`, `suspend`, `reactivate`, and similar verbs.
- Wildcards are not stored. Grants are always explicit.

Registration: each module declares its codes in code (`permissions.ts`). A startup step upserts them into `Permission`. Codes are never deleted, only deactivated (`isActive = false`), so history stays valid.

**Fleet Manager permission seed** (from Part 3 permission groups, scope `OPERATOR`):

| Part 3 group | Code |
|---|---|
| Driver Management | `fleet:driver:view`, `fleet:driver:create`, `fleet:driver:update`, `fleet:driver-document:manage`, `fleet:driver-association:manage` |
| Vehicle Management | `fleet:vehicle:view`, `fleet:vehicle:create`, `fleet:vehicle:update`, `fleet:vehicle-document:manage`, `fleet:driver-vehicle-assignment:manage` |
| Operational Management | `fleet:operations:view`, `fleet:operations:manage` |
| Document Management | `fleet:document:view`, `fleet:document:upload`, `fleet:document:update` |

Part 3 calls these groups "possible". The final list is a business decision (Q-AU-9). No document is defined for a Fleet Manager inviting Drivers apart from "within granted permissions" (Part 4), so Driver invitations map to `fleet:driver:create`.

**Admin permission seed** (scope `PLATFORM`; illustrative minimum drawn from the existing specs, with `isSensitive` flagged where Part 27 (SEC) §5 requires step-up):

| Code | Used for | Sensitive |
|---|---|---|
| `admin:user:view`, `admin:user:suspend`, `admin:user:reactivate`, `admin:user:deactivate` | Account lifecycle | `deactivate`: yes for privileged targets |
| `admin:user:create-admin` | Provision admin accounts | Yes |
| `admin:user-role:manage` | Grant and revoke roles | Yes |
| `admin:permission:manage` | Modify Admin permissions | Yes (`ADMIN_PERMISSION_CHANGE`) |
| `admin:operator:review`, `admin:operator:approve`, `admin:operator:reject`, `admin:operator:suspend` | Part 2 | No |
| `admin:driver-document:verify` | Part 5 | No |
| `admin:privacy-request:process` | Part 27 (SEC) §15 | No |
| `admin:security-incident:manage` | Part 27 (SEC) §20 | No |
| `admin:pricing-config:manage` | Global pricing configuration | Yes (`GLOBAL_PRICING_CONFIG_CHANGE`) |
| `admin:refund:approve` | Refund approval | Yes above the high-value threshold |
| `admin:financial-adjustment:create` | Part 18 adjustments | Yes (`FINANCIAL_ADJUSTMENT`) |

Other modules register further codes. Whether support agents use `ADMIN` permissions or a separate role is Part 31 (Support & Dispute) Q3 and is not decided here.

### 6.7 Assigning Permissions

- Admin permissions: only an `ADMIN` or `SUPER_ADMIN` actor with `admin:permission:manage`, with a valid `ADMIN_PERMISSION_CHANGE` step-up. Only `PLATFORM` permissions may go to `ADMIN` users. Never to non-admin users.
- Fleet Manager permissions: granted, updated and revoked by the **Operator owner** through the Part 3 endpoints, which call `PermissionService.grantOperatorPermissions`. A grantee must be an `ACTIVE` membership of that Operator. An Operator cannot grant a code outside the `OPERATOR` scope (`RBAC_PERMISSION_NOT_GRANTABLE`) and cannot grant to themselves.
- An `UserPermission` row with `scopeType = OPERATOR` is bound to `operatorMemberId`. When the membership ends, all its permission rows are revoked in the same transaction.
- Revocation sets `revokedAt` and `revokedByUserId`. Rows are retained.
- Every grant and revoke writes a `SecurityAuditLog` entry and emits `rbac.permission.granted` or `rbac.permission.revoked`.

### 6.8 Express.js Middleware Contracts

```ts
// Layer 1
authenticate(): RequestHandler;                         // validates JWT, loads session, checks ACTIVE, sets req.auth

// Layer 2
requireRole(...roles: UserRole[]): RequestHandler;
requirePermission(codes: string | string[], opts?: { mode?: 'ALL' | 'ANY' }): RequestHandler;

// Layer 3
requireOperatorScope(opts: {
  source?: 'param' | 'resource' | 'header' | 'auto';
  param?: string;
  operatorStatus?: 'APPROVED' | 'ANY';
  permission?: string | string[];                       // Fleet Manager permission codes
}): RequestHandler;

// Layer 4
requireOwnership(resolver: OwnershipResolver | 'NONE'): RequestHandler;

// Cross-cutting
requireStepUp(scope: StepUpScope): RequestHandler;
requireMfaEnrolled(): RequestHandler;

// Composer. Always applies the layers in the order 1 → 2 → 3 → 4
protect(spec: {
  roles: UserRole[];
  permission?: string | string[];
  operator?: Parameters<typeof requireOperatorScope>[0];
  ownership: OwnershipResolver | 'NONE';
  stepUp?: StepUpScope;
}): RequestHandler[];
```

Rules:

- Controllers stay thin and never evaluate permissions themselves (Part 22 (System Architecture) §5).
- Individual layer middleware must not be reordered. `protect()` is the standard entry point.
- On failure, middleware throws an `AppError` with a code from section 11. The central error handler formats the response.
- All checks are exercised in tests per route (12).
- The same `AuthContext` and resolver contracts apply if the project later adopts NestJS guards (Q-AU-1).

---

## 7. Data Models

Conceptual Prisma models. Names are PascalCase singular, fields are `camelCase`, enums are `UPPER_SNAKE_CASE`, all timestamps are UTC. The docs do not define an ID type or `@map` convention, so `id` below means "primary key per the project's ID convention" (Q-AU-1). Nothing here claims these models already exist.

### 7.1 Models Owned by This Module

**User**

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `email` | String? | Unique when present. Stored lowercased. Null after anonymization |
| `emailVerifiedAt` | DateTime? | |
| `phoneNumber` | String? | Unique when present. E.164. Null after anonymization |
| `phoneVerifiedAt` | DateTime? | |
| `passwordHash` | String? | Argon2id PHC string. Null for social-only or phone-only users |
| `passwordChangedAt` | DateTime? | |
| `accountStatus` | UserAccountStatus | Default `PENDING_VERIFICATION` |
| `statusReason` | String? | Required on suspension and deactivation |
| `statusChangedAt` | DateTime | |
| `statusChangedByUserId` | ID? | FK `User`. Null if system |
| `lastLoginAt` | DateTime? | |
| `anonymizedAt` | DateTime? | Set with `DELETED_ANONYMIZED` |
| `version` | Int | Optimistic lock. Default 0 |
| `createdAt`, `updatedAt` | DateTime | |

Constraints and indexes:

- `CHECK (email IS NOT NULL OR phoneNumber IS NOT NULL OR accountStatus = 'DELETED_ANONYMIZED')`, added in a raw SQL migration.
- Indexes: unique `email`, unique `phoneNumber`, `(accountStatus)`, `(createdAt)`.
- `User` has **no** profile data (names, address, photo). Those belong to role profiles.

**UserRoleBinding**

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `userId` | ID | FK `User` |
| `role` | UserRole | |
| `grantSource` | RoleGrantSource | `SELF_SIGNUP`, `INVITATION`, `ADMIN_ASSIGNMENT`, `SYSTEM_BOOTSTRAP` |
| `invitationId` | ID? | FK `InvitationToken` |
| `grantedByUserId` | ID? | FK `User` |
| `grantedAt` | DateTime | |
| `revokedAt` | DateTime? | Null means active |
| `revokedByUserId` | ID? | FK `User` |
| `revokeReason` | String? | |
| `createdAt`, `updatedAt` | DateTime | |

Constraints: unique `(userId, role)`. Re-granting a revoked role clears `revokedAt` on the same row (history is in the audit log). Indexes: `(role)`, `(userId, revokedAt)`. Admin isolation is enforced as described in 2.2.

**Permission**

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `code` | String | Unique. Format `<domain>:<resource>:<action>` |
| `domain` | String | `fleet` or `admin` |
| `resource`, `action` | String | |
| `scopeType` | PermissionScopeType | `PLATFORM` or `OPERATOR` |
| `isSensitive` | Boolean | Requires step-up. Default false |
| `description` | String | |
| `isActive` | Boolean | Default true |
| `createdAt`, `updatedAt` | DateTime | |

**UserPermission**

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `userId` | ID | FK `User` |
| `permissionId` | ID | FK `Permission` |
| `scopeType` | PermissionScopeType | Copied from `Permission` at grant time |
| `operatorMemberId` | ID? | FK `OperatorMember`. Required when `scopeType = OPERATOR` |
| `scopeKey` | String | `'PLATFORM'` or the `operatorMemberId`. Makes the unique key null-safe |
| `grantedByUserId` | ID | FK `User` |
| `grantedAt` | DateTime | |
| `revokedAt` | DateTime? | |
| `revokedByUserId` | ID? | FK `User` |
| `createdAt`, `updatedAt` | DateTime | |

Constraints: unique `(userId, permissionId, scopeKey)`. Indexes: `(userId, revokedAt)`, `(operatorMemberId)`. A `CHECK` ensures `scopeType = OPERATOR` implies `operatorMemberId IS NOT NULL`.

**VerificationToken**

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `userId` | ID | FK `User` |
| `purpose` | VerificationPurpose | |
| `channel` | VerificationChannel | |
| `method` | VerificationMethod | |
| `targetHash` | String | Keyed hash of the normalized target |
| `targetMasked` | String | For display, for example `e***@example.com` (Part 27 (SEC) §10.4) |
| `secretHash` | String | HMAC of the OTP or link secret |
| `status` | VerificationStatus | Default `PENDING` |
| `attemptCount` | Int | Default 0 |
| `maxAttempts` | Int | |
| `resendCount` | Int | Default 0 |
| `lastSentAt` | DateTime? | |
| `expiresAt` | DateTime | |
| `consumedAt` | DateTime? | |
| `createdAt`, `updatedAt` | DateTime | |

Indexes: `(userId, purpose, status)`, `(expiresAt)`, `(secretHash)` for link lookup.

**InvitationToken**

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `purpose` | InvitationPurpose | |
| `operatorId` | ID | FK `Operator`. Mandatory |
| `invitedByUserId` | ID | FK `User` |
| `inviterMembershipId` | ID? | FK `OperatorMember`. Required if the inviter is a Fleet Manager |
| `channel` | VerificationChannel | |
| `contactEncrypted` | String? | Encrypted at rest. Null after anonymization |
| `contactHash` | String? | Keyed hash. Null after anonymization |
| `tokenHash` | String | Hash of the current secret. Replaced on resend |
| `status` | InvitationStatus | Default `PENDING` |
| `targetType` | InvitationTargetType | |
| `targetEntityId` | ID | Id of the `OperatorMember`, `Driver` (`Driver.id`, ADR-002) or association. Polymorphic, no FK. A `Driver` row may exist before any `User`, so `Driver.userId` is nullable and unique when set |
| `supersedesInvitationId` | ID? | FK `InvitationToken` |
| `acceptedByUserId` | ID? | FK `User` |
| `acceptedAt`, `rejectedAt`, `expiredAt`, `revokedAt` | DateTime? | |
| `revokedByUserId` | ID? | FK `User` |
| `revokeReason` | String? | |
| `resendCount` | Int | Default 0 |
| `lastSentAt` | DateTime? | |
| `expiresAt` | DateTime | |
| `version` | Int | Optimistic lock |
| `createdAt`, `updatedAt` | DateTime | |

Constraints and indexes:

- Partial unique index on `(purpose, operatorId, contactHash) WHERE status = 'PENDING'`. This must be a raw SQL migration because Prisma cannot declare partial indexes.
- Indexes: `(tokenHash)` unique, `(operatorId, status)`, `(status, expiresAt)`, `(invitedByUserId)`.

**SocialIdentity**

| Field | Type | Constraints |
|---|---|---|
| `id` | ID | PK |
| `userId` | ID | FK `User` |
| `provider` | SocialProvider | `APPLE` and others per Q-AU-7 |
| `providerSubject` | String | |
| `emailAtLink` | String? | Provider email at link time, not used for matching |
| `emailVerifiedByProvider` | Boolean | |
| `linkedAt`, `lastUsedAt`, `unlinkedAt` | DateTime | `unlinkedAt` nullable |
| `createdAt`, `updatedAt` | DateTime | |

Constraints: unique `(provider, providerSubject)`. Index `(userId)`.

**MfaCredential** and **MfaRecoveryCode** (identity-owned storage for the SEC MFA endpoints)

| Model | Fields |
|---|---|
| `MfaCredential` | `id`, `userId` (FK), `method` (`TOTP` / `WEBAUTHN`), `secretEncrypted` or `credentialPublicKey`, `keyId` (reference to `EncryptionKeyMetadata`), `label`, `status` (`PENDING` / `ACTIVE` / `REVOKED`), `verifiedAt`, `lastUsedAt`, `revokedAt`, `createdAt`, `updatedAt` |
| `MfaRecoveryCode` | `id`, `userId` (FK), `codeHash`, `usedAt`, `createdAt` |

Indexes: `MfaCredential(userId, status)`, `MfaRecoveryCode(userId, usedAt)`. Secrets are encrypted with a key held in the approved key management service and never returned by any API after enrolment.

### 7.2 Models Owned by Part 27 (Security & GDPR) (Referenced, Not Redefined)

See **Part 27 (Security & GDPR Management) §23**. This module reads or writes them only through the SEC contracts.

| Model | SEC section | How this module uses it |
|---|---|---|
| `UserSession` | §23.1 | One row per login. `refreshTokenHash` holds the current refresh token hash. Realises the Roadmap's `RefreshToken` |
| `UserConsent` | §23.2 | Written at registration through SEC |
| `LegalDocumentVersion` | §23.3 | Read at registration for the accepted versions |
| `UserLegalAcceptance` | §23.4 | Written at registration and invitation redemption through SEC |
| `PrivacyRequest` | §23.5 | Referenced by erasure (3.5) |
| `SecurityAuditLog` | §23.8 | Written for the events in 10.3 |
| `DataAccessLog` | §23.9 | Written for sensitive admin reads |
| `EncryptionKeyMetadata` | §23.10 | Referenced by `MfaCredential.keyId` and token signing keys |

**Additive fields this module requires on `UserSession`** (to be adopted in Part 27 (SEC) §23.1; the model is not redefined here):

| Field | Purpose |
|---|---|
| `tokenFamilyId` | Groups every rotation of one login. Used for family revocation |
| `previousRefreshTokenHash` | Hash of the immediately preceding token. Used for reuse detection |
| `rotatedAt` | Time of the last rotation. Used for the grace window |
| `rotationCounter` | Increment on each rotation. Aids diagnostics |
| `mfaVerifiedAt` | When MFA was satisfied in this session |

Part 27 (SEC) §23.1 has a single `refreshTokenHash`. With only one previous hash, reuse of a token older than the immediately previous one is rejected as unknown but does not trigger family revocation. Keeping a bounded history is an option (Q-AU-2).

### 7.3 Enums

`UserRole`, `UserAccountStatus`, `RoleGrantSource`, `PermissionScopeType`, `VerificationPurpose`, `VerificationChannel`, `VerificationMethod`, `VerificationStatus`, `InvitationPurpose`, `InvitationStatus`, `InvitationTargetType`, `SocialProvider`, `MfaMethod`, `MfaCredentialStatus`, `StepUpScope` (application-level, not persisted). Values are defined in sections 2 to 5.

---

## 8. API Endpoints

All routes are under `/api/v1`. Responses use the `ApiResponse<T>` envelope from Part 22 (System Architecture) §12.2:

```ts
interface ApiResponse<T> {
  success: boolean;
  message?: string;
  data?: T;
  meta?: { page?: number; limit?: number; total?: number };
}
```

**Error responses.** Part 22 (System Architecture) §12.2 asks for "a consistent structure with safe public messages and internal correlation references" but defines no shape. This spec proposes extending the envelope with an `error` object, to be confirmed project-wide (Q-AU-1):

```ts
interface ApiErrorBody {
  success: false;
  message: string;                 // safe public message
  error: { code: string; details?: unknown; requestId: string };
}
```

Authorization notation: **Public**, **Auth** (layer 1 only), **Role(s)**, **Perm** (permission code), **Step-up**.

### 8.1 `/api/v1/auth`

| Method | Path | Access | Purpose |
|---|---|---|---|
| POST | `/auth/register` | Public, rate limited | Self-signup (4.2). Roles `CUSTOMER`, `DRIVER`, `TVDE_OPERATOR` only |
| POST | `/auth/verify/confirm` | Public, rate limited | Confirm email or phone OTP or link. Returns tokens if the account becomes `ACTIVE` |
| POST | `/auth/verify/resend` | Public, rate limited | Resend an OTP or link. Same response whether or not the account exists |
| POST | `/auth/login` | Public, rate limited | Email or phone plus password. Returns tokens or an MFA challenge |
| POST | `/auth/login/otp/request` | Public, rate limited | Request a phone login OTP |
| POST | `/auth/login/otp/verify` | Public, rate limited | Complete phone-and-OTP login |
| POST | `/auth/login/mfa` | Public with challenge token | Complete MFA |
| POST | `/auth/refresh` | Public with refresh token | Rotate refresh token (4.6) |
| POST | `/auth/logout` | Auth | Revoke the current session |
| POST | `/auth/password/forgot` | Public, rate limited | Always `202` |
| POST | `/auth/password/reset` | Public with reset token | Reset. Revokes all sessions |
| POST | `/auth/password/change` | Auth | Requires the current password |
| POST | `/auth/social/:provider/login` | Public, rate limited | Social or Apple login or signup |
| POST | `/auth/social/:provider/link` | Auth | Link a provider after verified authentication |
| DELETE | `/auth/social/:provider` | Auth | Unlink. Fails if it is the last login method |
| POST | `/auth/step-up` | Auth | Obtain a `stepUpToken` for a `StepUpScope` |
| POST | `/auth/invitations/validate` | Public, rate limited | Inspect an invitation token without revealing account existence |
| POST | `/auth/invitations/accept` | Public (new account) or Auth (existing account) | Redeem (5.4) |
| POST | `/auth/invitations/reject` | Public with invitation token | Decline |
| POST | `/auth/invitations/contact-verification/request` | Public with invitation token | Send the `INVITATION_CONTACT_VERIFICATION` OTP |

Invitation **creation, resend and revocation** are exposed by the owning module (Part 3 for Fleet Managers, Part 4 for Drivers), which authorize the inviter and call `InvitationService`. This module deliberately has no generic "create invitation" endpoint.

Session list, session revoke, revoke-all and MFA enrolment stay in `/security/sessions` and `/security/mfa` (Part 27 (SEC) §24), under the same prefix.

Key request and response shapes:

```ts
// POST /auth/register
interface RegisterRequest {
  email?: string; phoneNumber?: string; password?: string;
  role: 'CUSTOMER' | 'DRIVER' | 'TVDE_OPERATOR';
  acceptedLegalDocumentVersionIds: string[];
  consents?: { consentType: string; granted: boolean }[];
}
// 202: ApiResponse<{ verificationRequired: ('EMAIL' | 'PHONE')[]; verificationReference: string }>

// POST /auth/login
interface LoginRequest { identifier: string; password: string; deviceId?: string; deviceInfo?: string }
type LoginResult =
  | { mfaRequired: false; accessToken: string; refreshToken: string; expiresIn: number; user: AuthUserSummary }
  | { mfaRequired: true;  mfaChallengeToken: string; methods: MfaMethod[] }
  | { mfaRequired: true;  mfaEnrollmentToken: string; enrollmentRequired: true };

interface AuthUserSummary { userId: string; roles: UserRole[]; accountStatus: UserAccountStatus }

// POST /auth/refresh
interface RefreshRequest { refreshToken: string }
// 200: { accessToken, refreshToken, expiresIn }

// POST /auth/invitations/accept
interface AcceptInvitationRequest {
  token: string;
  newAccount?: { password?: string; socialCredential?: { provider: string; idToken: string; nonce: string };
                 acceptedLegalDocumentVersionIds: string[] };
  contactVerificationCode?: string;
}
// 200: { userId, role: UserRole, purpose: InvitationPurpose, nextStep: string, tokens?: {...} }

// POST /auth/step-up
interface StepUpRequest { scope: StepUpScope; method: 'TOTP' | 'WEBAUTHN' | 'PASSWORD'; code?: string }
// 200: { stepUpToken: string; expiresIn: number }
```

### 8.2 `/api/v1/users`

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/users/me` | Auth | Own identity summary: contacts (masked), status, roles, MFA enrolled |
| PATCH | `/users/me` | Auth | Update identity-level fields only. Changing email or phone starts `EMAIL_CHANGE` or `PHONE_CHANGE` and needs step-up `ACCOUNT_SECURITY_CHANGE` |
| GET | `/users/me/roles` | Auth | Own role bindings |
| POST | `/users/me/roles` | Auth | Self-service add of `CUSTOMER`, `DRIVER` or `TVDE_OPERATOR` (not for admin accounts). Runs `RoleProfileProvisioner` |
| POST | `/users/me/deactivate` | Auth + step-up `ACCOUNT_SECURITY_CHANGE` | T8 |
| POST | `/users/me/reactivate` | Public with reactivation verification | T9 |
| GET | `/users` | Role `ADMIN`/`SUPER_ADMIN` + Perm `admin:user:view` | Search users. Paginated. Masked PII |
| GET | `/users/:userId` | Same | User detail. Writes `DataAccessLog` |
| PATCH | `/users/:userId/status` | Perm `admin:user:suspend` or `admin:user:reactivate` or `admin:user:deactivate` | Status change. Body: `{ targetStatus, reason, expectedVersion }`. Step-up for privileged targets |
| POST | `/users/:userId/roles` | Perm `admin:user-role:manage` + step-up | Grant a role. Cannot grant `ADMIN` or `SUPER_ADMIN` to a User holding non-admin roles |
| DELETE | `/users/:userId/roles/:role` | Same | Revoke a role |
| GET | `/users/:userId/permissions` | Perm `admin:permission:manage` or `admin:user:view` | List grants |
| PUT | `/users/:userId/permissions` | Perm `admin:permission:manage` + step-up `ADMIN_PERMISSION_CHANGE` | Replace the PLATFORM grants of an `ADMIN` user |
| GET | `/users/permissions/catalogue` | Role `ADMIN`/`SUPER_ADMIN` | Registered `Permission` rows |

Admin account creation (`admin:user:create-admin`) and the full Admin workflows are exposed by Part 24 (Admin & Super Admin Management) through `UserLifecycleService.createAdminUser`. Fleet Manager permission grants are exposed by Part 3 through `PermissionService.grantOperatorPermissions`.

```ts
// PATCH /users/:userId/status
interface ChangeStatusRequest { targetStatus: UserAccountStatus; reason: string; expectedVersion: number }
// 200: { userId, accountStatus, statusChangedAt, version }

// PUT /users/:userId/permissions
interface SetAdminPermissionsRequest { permissionCodes: string[]; reason: string }
```

### 8.3 Rate Limit and Response Conventions

- `202` for registration, resend and forgot-password regardless of whether the identifier exists.
- `429` with `Retry-After` when limited.
- Pagination: `meta.page`, `meta.limit`, `meta.total` (Part 22 (System Architecture) §12.3).

### 8.4 Internal TypeScript Module Contracts

Modules communicate through these contracts, not through HTTP (Roadmap §12).

```ts
// Identity and lifecycle
interface UserLifecycleService {
  getAuthContext(userId: string, sessionId: string): Promise<AuthContext>;
  changeStatus(input: { userId: string; targetStatus: UserAccountStatus; reason: string;
                        actorUserId?: string; expectedVersion?: number }): Promise<void>;
  createAdminUser(input: { email: string; role: 'ADMIN' | 'SUPER_ADMIN'; createdByUserId: string }): Promise<{ userId: string }>;
  beginErasure(userId: string, privacyRequestId: string): Promise<{ blockers: string[] }>;
}

interface RoleBindingService {
  grant(tx: Tx, input: { userId: string; role: UserRole; source: RoleGrantSource;
                         invitationId?: string; grantedByUserId?: string }): Promise<void>;
  revoke(tx: Tx, input: { userId: string; role: UserRole; revokedByUserId: string; reason: string }): Promise<void>;
  hasRole(userId: string, role: UserRole): Promise<boolean>;
}

// Part 2, Part 4, Customer
interface RoleProfileProvisioner {
  readonly role: UserRole;                       // CUSTOMER | DRIVER | TVDE_OPERATOR
  provision(tx: Tx, input: { userId: string; context?: Record<string, unknown> }): Promise<void>;
}

// Part 3 and Part 4
interface InvitationService {
  create(tx: Tx, input: {
    purpose: InvitationPurpose; operatorId: string; invitedByUserId: string;
    inviterMembershipId?: string; channel: VerificationChannel; contact: string;
    targetType: InvitationTargetType; targetEntityId: string; supersedesInvitationId?: string;
  }): Promise<{ invitationId: string }>;
  dispatch(invitationId: string): Promise<void>;           // generates the secret and calls Notification
  resend(invitationId: string, actorUserId: string): Promise<void>;
  revoke(invitationId: string, actorUserId: string, reason: string): Promise<void>;
  findExpiringSoon(window: { withinHours: number }): Promise<{ invitationId: string; expiresAt: Date }[]>;
}

interface InvitationRedemptionHandler {
  readonly purpose: InvitationPurpose;
  onAccepted(tx: Tx, input: { invitationId: string; userId: string; targetEntityId: string; operatorId: string }): Promise<void>;
  onTerminated(tx: Tx, input: { invitationId: string; targetEntityId: string;
                                status: 'REJECTED' | 'EXPIRED' | 'REVOKED' }): Promise<void>;
}

// Part 3 (grant), Admin, every module (check)
interface PermissionService {
  registerPermissions(codes: PermissionDefinition[]): Promise<void>;
  grantOperatorPermissions(input: { operatorMemberId: string; permissionCodes: string[]; grantedByUserId: string }): Promise<void>;
  revokeOperatorPermissions(input: { operatorMemberId: string; permissionCodes?: string[]; revokedByUserId: string }): Promise<void>;
  setAdminPermissions(input: { userId: string; permissionCodes: string[]; actorUserId: string; reason: string }): Promise<void>;
  hasAdminPermission(userId: string, code: string): Promise<boolean>;
}

// Provided by Operator module (Part 2/3)
interface OperatorAccessService {
  getMembership(userId: string, operatorId: string):
    Promise<{ operatorMemberId: string; membershipStatus: string; operatorStatus: string;
              licenceValid: boolean; permissionCodes: string[] } | null>;
  listActiveMemberships(userId: string): Promise<{ operatorId: string; operatorMemberId: string }[]>;
  getOperatorForOwner(userId: string): Promise<{ operatorId: string; operatorStatus: string } | null>;
}

// Provided by modules holding user data (Customer, Driver, Operator, Wallet, Payment, Support...)
interface ErasureBlockerProvider {
  readonly module: string;
  findBlockers(userId: string): Promise<string[]>;
}

// Provided by Part 27 (Security & GDPR)
interface SecurityAuditWriter {
  log(entry: { actorUserId?: string; actorRole?: UserRole; eventType: string; resourceType: string;
               resourceId?: string; action: string; result: 'SUCCESS' | 'FAILURE';
               requestId?: string; correlationId?: string }): Promise<void>;
}
```

| Consumer | Uses |
|---|---|
| Part 2 Operator Management | `RoleProfileProvisioner` for `TVDE_OPERATOR`. `RoleBindingService`. Exposes `OperatorAccessService` |
| Part 3 Fleet Manager Management | `InvitationService`, `InvitationRedemptionHandler` (`FLEET_MANAGER_MEMBERSHIP`), `PermissionService.grantOperatorPermissions` |
| Part 4 Driver Registration | `RoleProfileProvisioner` (`DRIVER`), `InvitationService`, `InvitationRedemptionHandler` (`DRIVER_REGISTRATION`) |
| Part 26 (Customer Management) | `RoleProfileProvisioner` (`CUSTOMER`), `ErasureBlockerProvider` |
| Part 24 (Admin & Super Admin Management) | `UserLifecycleService`, `RoleBindingService`, `PermissionService.setAdminPermissions` |
| All modules | `protect()`, `registerPermissions` |

---

## 9. Domain Events & Background Jobs

Event and job names use `lowercase.dotted`. Events go through the transactional outbox (Part 22 (System Architecture) §10.3) in the same transaction as the state change. Payloads carry IDs only. They never contain contact values, tokens, hashes or secrets (Part 22 (System Architecture) §10.2).

### 9.1 Published Events

Every event includes `eventId`, `eventType`, `version`, `occurredAt`, `correlationId`, `aggregateType`, `aggregateId`.

| Event | Trigger | Payload (IDs and enums) |
|---|---|---|
| `user.registered` | T1, T2, T3 | `userId`, `roles`, `accountStatus`, `source` |
| `user.contact.verified` | Email or phone verified | `userId`, `channel` |
| `user.status.changed` | Any transition in 3.2 | `userId`, `fromStatus`, `toStatus`, `actorUserId?`, `reasonCode` |
| `user.role.granted` | Role bound | `userId`, `role`, `grantSource` |
| `user.role.revoked` | Role revoked | `userId`, `role` |
| `user.password.changed` | Reset or change | `userId` |
| `user.anonymization.requested` | 3.5 step 4 | `userId`, `privacyRequestId` |
| `user.anonymized` | T11, T12 | `userId` |
| `auth.login.failed.threshold` | Failed-login threshold crossed | `userId?`, `ipAddress`, `count` (for security monitoring, Part 27 (SEC) §22) |
| `auth.session.reuse.detected` | Refresh reuse (11.2) | `userId`, `sessionId`, `tokenFamilyId` |
| `auth.mfa.changed` | MFA enabled, disabled or reset | `userId`, `change` |
| `auth.invitation.created` | `create` | `invitationId`, `purpose`, `operatorId`, `targetType`, `targetEntityId` |
| `auth.invitation.accepted` | Redeemed | `invitationId`, `userId`, `purpose`, `operatorId`, `targetEntityId` |
| `auth.invitation.rejected` | Declined | `invitationId`, `purpose`, `operatorId`, `targetEntityId` |
| `auth.invitation.expired` | Expired | same |
| `auth.invitation.revoked` | Revoked | same plus `reasonCode` |
| `rbac.permission.granted` | Grant | `userId`, `permissionCodes`, `scopeType`, `operatorMemberId?` |
| `rbac.permission.revoked` | Revoke | same |

Note: Part 22 (System Architecture) §10 lists `CustomerRegistered` and `DriverRegistered` as examples. Those are emitted by the Customer and Driver modules after their own provisioning. This module emits only `user.registered`. The final event naming for the whole platform is still unsettled across Parts 13–17 (dotted and upper-snake), so this spec follows the dotted convention and flags the inconsistency.

### 9.2 Consumed Events

These names are **proposed**. The owning specifications must confirm them. They are not defined in the current docs.

| Event | Owner | Reaction |
|---|---|---|
| `operator.member.status.changed` (to `SUSPENDED`, `DEACTIVATED`) and `operator.member.removed` | Part 3 | Revoke the member's `OPERATOR` permissions. Revoke their pending invitations (5.5) |
| `operator.status.changed` | Part 2 | No state change. Layer 3 reads current status. Used for invitation handling (5.5) |
| `privacy.erasure.approved` | Part 27 (Security & GDPR) | Start `UserLifecycleService.beginErasure` |
| `user.anonymization.acknowledged` | Each module | Count acknowledgements for 3.5 step 5 |

### 9.3 Background Jobs (BullMQ)

Jobs follow Part 33 (Background Jobs & Scheduler) §7–§8: `BaseJobPayload { jobId; jobType; correlationId?; requestedAt; sourceModule; version }`, IDs preferred over snapshots, no secrets in payloads, idempotent, authoritative data re-read at execution. These names must be registered in the Part 33 (Background Jobs) specification. Session cleanup and refresh-token revocation cleanup are owned by Part 27 (SEC) §25 and are not redefined.

| Job | Trigger and proposed schedule | Payload | Behaviour |
|---|---|---|---|
| `auth.invitation.expire` | Repeatable, every 5 minutes | `ExpireInvitationsJob { asOf: string; batchSize: number }` | Select `PENDING` where `expiresAt <= asOf`, set `EXPIRED` with a conditional update, emit `auth.invitation.expired`. Safe to run twice |
| `auth.token.cleanup` | Repeatable, hourly | `TokenCleanupJob { retainTerminalDays: number }` | Mark expired `VerificationToken` as `EXPIRED`. Delete terminal tokens older than the retention period. Covers Part 27 (SEC) §25 "OTP expiry cleanup" and "expired password-reset token cleanup" |
| `auth.user.unverified.cleanup` | Repeatable, daily | `UnverifiedUserCleanupJob { olderThanDays: number }` | Select `PENDING_VERIFICATION` older than the window with no role-profile activity, run anonymization (T11) |
| `auth.user.anonymize` | Event driven (acknowledgements complete or deadline) | `AnonymizeUserJob { userId: string; privacyRequestId?: string }` | Run 10.5. Idempotent on `anonymizedAt` |

```ts
interface ExpireInvitationsJob extends BaseJobPayload { asOf: string; batchSize: number }
interface TokenCleanupJob extends BaseJobPayload { retainTerminalDays: number }
interface UnverifiedUserCleanupJob extends BaseJobPayload { olderThanDays: number }
interface AnonymizeUserJob extends BaseJobPayload { userId: string; privacyRequestId?: string }
```

Outbound messages (OTP, link, invitation) are sent through the Notification contract, which schedules `notification.send`. This module defines no delivery job.

---

## 10. Security, Rate Limiting & GDPR Compliance

### 10.1 Redis Key Patterns and TTLs

Keys follow Part 22 (System Architecture) §8.2 (`otp:{purpose}:{reference}`, `ratelimit:{scope}:{identifier}`). Redis is **not** the authority for status, role or permissions (Part 22 (System Architecture) §8.3). TTLs below are proposals and are owned by this module.

| Key | Purpose | TTL |
|---|---|---|
| `otp:{purpose}:{verificationTokenId}` | Attempt counter and resend cooldown for one OTP | Token lifetime |
| `ratelimit:auth-login-ip:{ipHash}` | Login attempts per IP | 15 min window |
| `ratelimit:auth-login-id:{identifierHash}` | Login attempts per identifier | 15 min window |
| `ratelimit:auth-register-ip:{ipHash}` | Registration per IP | 1 h |
| `ratelimit:auth-otp-target:{targetHash}` | OTP sends per contact | 1 h |
| `ratelimit:auth-refresh-session:{sessionId}` | Refresh calls per session | 1 min |
| `ratelimit:auth-forgot:{identifierHash}` | Forgot-password requests | 1 h |
| `ratelimit:auth-invitation-validate:{ipHash}` | Invitation validation | 15 min |
| `auth:stepup:{sessionId}:{scope}` | Step-up validity | 5 min |
| `auth:mfa-challenge:{challengeId}` | Pending MFA challenge (single use) | 5 min |

Rules:

- Identifiers in keys are hashed. No raw email, phone or token appears in a key.
- Initial limits (proposed, Q-AU-8): login 10 per 15 min per IP and 5 per 15 min per identifier with progressive delay. Registration 10 per hour per IP. OTP sends 5 per hour per contact. Forgot-password 5 per hour per identifier. Refresh 30 per minute per session.
- Rate limiting for OTP, step-up and MFA fails **closed** if Redis is unavailable. General API limiting may fail open for non-sensitive endpoints, as decided in the project-wide rate limiting policy.

### 10.2 Authentication Security Controls

- HTTPS only in production, secure headers, request size limits (Part 27 (SEC) §7).
- Constant-time comparison for all secret checks.
- Uniform responses for registration, resend, forgot-password and invitation validation (anti-enumeration).
- Tokens, OTPs and passwords never appear in logs, errors, analytics or job payloads (Part 27 (SEC) §21).
- Signing keys, OTP HMAC keys and the optional password pepper are kept in key management, are rotatable, and are never committed (Part 27 (SEC) §10.3).
- Admin sessions are stricter: shorter lifetime and MFA (Part 27 (SEC) §6, Q-AU-3).

### 10.3 Audit Logging Triggers

Written to `SecurityAuditLog` (Part 27 (SEC) §21, §23.8) with `actorUserId`, `actorRole`, `eventType`, `resourceType`, `resourceId`, `action`, `result`, `ipAddress`, `userAgent`, `requestId`, `correlationId`. Event type strings use the same dotted style.

| Group | Events |
|---|---|
| Authentication | `auth.login.succeeded`, `auth.login.failed`, `auth.logout`, `auth.refresh.reuse.detected`, `auth.password.reset.requested`, `auth.password.reset.completed`, `auth.password.changed`, `auth.otp.failed`, `auth.otp.attempts.exceeded`, `auth.social.linked`, `auth.social.unlinked` |
| MFA | `auth.mfa.login.succeeded`, `auth.mfa.login.failed`, `auth.stepup.granted`, `auth.stepup.denied` |
| Account | `user.registered`, `user.status.changed`, `user.contact.changed`, `user.anonymized` |
| Roles and permissions | `user.role.granted`, `user.role.revoked`, `rbac.permission.granted`, `rbac.permission.revoked`, `rbac.denied` (layer 2–4 denials, rate limited to avoid noise) |
| Invitations | `auth.invitation.created`, `.resent`, `.accepted`, `.rejected`, `.expired`, `.revoked` |
| Administrative reads | `DataAccessLog` entry for `GET /users/:userId` and similar |

Part 1 task 7 requires audit logging for "important user and management actions". Roadmap §10 lists role changes among audited actions. The audit entry is written in the same transaction as the change when it is a state change. Failure to write an audit entry for a privileged action fails the action.

### 10.4 Monitoring Signals

This module supplies inputs to Part 27 (SEC) §22 alerts: repeated failed logins, credential stuffing patterns, refresh reuse, privilege escalation attempts (`rbac.denied` spikes on admin routes), unusual admin activity, OTP abuse.

### 10.5 PII Anonymization Rules (`DELETED_ANONYMIZED`)

The anonymization routine runs inside one transaction, is idempotent, and never deletes the `User` row (so foreign keys and financial and audit history stay valid).

| Data | Action |
|---|---|
| `User.email`, `phoneNumber`, `passwordHash`, `emailVerifiedAt`, `phoneVerifiedAt` | Set to null |
| `User.statusReason` | Cleared of free text. Replace with `ERASED` |
| `User.anonymizedAt` | Set. `accountStatus = DELETED_ANONYMIZED`. `version` incremented |
| `UserSession` | Revoked and purged through the SEC session contract |
| `SocialIdentity` | Deleted |
| `MfaCredential`, `MfaRecoveryCode` | Deleted |
| `VerificationToken` | Deleted |
| `InvitationToken.contactEncrypted`, `contactHash` | Set to null. Status and timestamps kept |
| `UserRoleBinding`, `UserPermission` | Kept as non-personal history |
| `SecurityAuditLog`, `DataAccessLog` | Kept per Part 27 (SEC) §16 ("do not remove audit history merely because an account is deactivated"). They must not contain contact values. Records reference `userId` only |
| Role profiles and business data | Anonymized or pseudonymized by their owning modules. Financial and legal records follow the retention policy |

Legal retention periods, legal holds and Portuguese tax record obligations are open in Part 27 (SEC) §28 and are not set in this spec.

### 10.6 Data Minimization and Masking

- API and log output masks contacts (`+351 9******123`, `e***@example.com`, Part 27 (SEC) §10.4). Full values are returned only to the owner.
- Administrative user search returns masked contacts unless the actor holds a dedicated sensitive-read permission and a `DataAccessLog` entry is written.
- `InvitationToken.contactEncrypted` is classified as Confidential data (Part 27 (SEC) §9).

---

## 11. Concurrency, Idempotency & Error Handling

### 11.1 Error Codes

Domain-prefixed `UPPER_SNAKE_CASE`, consistent with the Part 13 table style.

**AUTH_***

| Code | HTTP | When |
|---|---|---|
| `AUTH_INVALID_CREDENTIALS` | 401 | Wrong identifier or password, or anonymized account |
| `AUTH_TOKEN_MISSING` | 401 | No bearer token |
| `AUTH_TOKEN_INVALID` | 401 | Bad signature, issuer or audience |
| `AUTH_TOKEN_EXPIRED` | 401 | Access token expired |
| `AUTH_SESSION_REVOKED` | 401 | Session revoked or unknown |
| `AUTH_REFRESH_INVALID` | 401 | Unknown, expired or revoked refresh token |
| `AUTH_REFRESH_REUSED` | 401 | Reuse detected. Family revoked |
| `AUTH_REFRESH_IN_PROGRESS` | 409 | Concurrent refresh within the grace window. Client retries |
| `AUTH_ACCOUNT_PENDING_VERIFICATION` | 403 | Valid credentials but not verified |
| `AUTH_ACCOUNT_SUSPENDED` | 403 | |
| `AUTH_ACCOUNT_DEACTIVATED` | 403 | |
| `AUTH_MFA_INVALID` | 401 | Wrong second factor |
| `AUTH_MFA_ENROLLMENT_REQUIRED` | 403 | Admin without a factor |
| `AUTH_STEP_UP_REQUIRED` | 403 | Route needs step-up |
| `AUTH_STEP_UP_INVALID` | 403 | Missing, expired or wrong-scope step-up |
| `AUTH_OTP_INVALID` | 400 | Wrong or unknown code (same for expired, used or wrong purpose) |
| `AUTH_OTP_ATTEMPTS_EXCEEDED` | 429 | Token revoked after too many attempts |
| `AUTH_OTP_RESEND_THROTTLED` | 429 | |
| `AUTH_RATE_LIMITED` | 429 | |
| `AUTH_PASSWORD_POLICY_VIOLATION` | 422 | |
| `AUTH_PASSWORD_RESET_TOKEN_INVALID` | 400 | |
| `AUTH_SOCIAL_TOKEN_INVALID` | 401 | |
| `AUTH_SOCIAL_LINK_REQUIRED` | 409 | Provider email matches an existing account |
| `AUTH_SOCIAL_ALREADY_LINKED` | 409 | |
| `AUTH_LAST_LOGIN_METHOD` | 409 | |
| `AUTH_REGISTRATION_ROLE_NOT_ALLOWED` | 403 | Public registration with a non-self-service role |

**USER_***

| Code | HTTP | When |
|---|---|---|
| `USER_NOT_FOUND` | 404 | |
| `USER_STATUS_TRANSITION_INVALID` | 409 | |
| `USER_VERSION_CONFLICT` | 409 | Stale `expectedVersion` |
| `USER_SELF_ACTION_FORBIDDEN` | 403 | |
| `USER_LAST_SUPER_ADMIN` | 409 | |
| `USER_ROLE_CONFLICT_ADMIN_ISOLATION` | 409 | Admin and non-admin roles combined |
| `USER_ROLE_ALREADY_BOUND` | 409 | |
| `USER_ROLE_NOT_BOUND` | 404 | |
| `USER_ROLE_NOT_SELF_SERVICE` | 403 | |
| `USER_IDENTIFIER_TAKEN` | 409 | Authenticated contact change only. Never used on public endpoints |
| `USER_CONTACT_NOT_VERIFIED` | 409 | |
| `USER_ERASURE_BLOCKED` | 409 | Blockers present. `details.blockers` lists codes |

**RBAC_***

| Code | HTTP | When |
|---|---|---|
| `RBAC_ROLE_FORBIDDEN` | 403 | Layer 2 |
| `RBAC_PERMISSION_DENIED` | 403 | Layer 2 or 3 |
| `RBAC_PERMISSION_UNKNOWN` | 422 | Unknown code |
| `RBAC_PERMISSION_NOT_GRANTABLE` | 422 | Wrong scope for the grantee |
| `RBAC_SELF_GRANT_FORBIDDEN` | 403 | |
| `RBAC_OPERATOR_SCOPE_REQUIRED` | 400 | Several memberships, no explicit Operator |
| `RBAC_MEMBERSHIP_INACTIVE` | 403 | Layer 3 |
| `RBAC_OPERATOR_INACTIVE` | 403 | Operator suspended, expired, deactivated or not approved |
| `RBAC_RESOURCE_FORBIDDEN` | 403 | Layer 4 |

**INVITATION_***

| Code | HTTP | When |
|---|---|---|
| `INVITATION_TOKEN_INVALID` | 400 | Unknown secret |
| `INVITATION_EXPIRED` | 410 | |
| `INVITATION_ALREADY_ACCEPTED` | 409 | |
| `INVITATION_REJECTED` | 410 | |
| `INVITATION_REVOKED` | 410 | |
| `INVITATION_ALREADY_PENDING` | 409 | Duplicate pending invitation |
| `INVITATION_RESEND_LIMIT` | 429 | |
| `INVITATION_CONTACT_MISMATCH` | 403 | Verified contact differs from the invited contact |
| `INVITATION_OPERATOR_INACTIVE` | 409 | |
| `INVITATION_INVITER_NOT_AUTHORIZED` | 403 | Inviter lost membership or permission |
| `INVITATION_ROLE_CONFLICT` | 409 | Target is an admin account |
| `INVITATION_MEMBERSHIP_CONFLICT` | 409 | Part 3 single-Operator rule |

### 11.2 Refresh Token Rotation and Reuse Detection

Rotation is a compare-and-swap on the session row:

```sql
UPDATE "UserSession"
SET    "previousRefreshTokenHash" = "refreshTokenHash",
       "refreshTokenHash"         = $newHash,
       "rotatedAt"                = now(),
       "rotationCounter"          = "rotationCounter" + 1,
       "lastActiveAt"             = now()
WHERE  "sessionId" = $sid
  AND  "refreshTokenHash" = $presentedHash
  AND  "revokedAt" IS NULL
  AND  "expiresAt" > now()
RETURNING *;
```

- One row: success. Re-check `User.accountStatus = ACTIVE` in the same transaction. If not, revoke and return `AUTH_ACCOUNT_*`.
- Zero rows: load the session.
  - If `presentedHash = previousRefreshTokenHash` and `now() - rotatedAt <= grace` (proposed 10 s): this is almost certainly two concurrent legitimate refreshes. Return `409 AUTH_REFRESH_IN_PROGRESS`. Do **not** revoke.
  - If `presentedHash = previousRefreshTokenHash` and beyond the grace window: **reuse**. Revoke every session with the same `tokenFamilyId`, emit `auth.session.reuse.detected`, write an audit entry, return `AUTH_REFRESH_REUSED`.
  - Otherwise: `AUTH_REFRESH_INVALID`.
- The grace window length is Q-AU-2.

### 11.3 Concurrency and Idempotency Rules

| Case | Mechanism |
|---|---|
| OTP and reset-token consumption | `UPDATE … SET status='CONSUMED' WHERE id=$1 AND status='PENDING' AND "expiresAt" > now() AND "secretHash"=$2 RETURNING` |
| OTP attempts | Atomic `attemptCount = attemptCount + 1` before comparing, revoke at `maxAttempts` |
| Invitation redemption | Conditional update in 5.4 step 3. Exactly one winner. Losers get the specific status error |
| Invitation resend | Row-level update with `version` check. Concurrent resends yield one new secret, the other returns the latest state |
| Pending-invitation uniqueness | Partial unique index `(purpose, operatorId, contactHash) WHERE status='PENDING'` |
| Status transition | Optimistic `User.version`. Conflict returns `USER_VERSION_CONFLICT` |
| Admin isolation | `SELECT … FOR UPDATE` on `User`, then binding checks. Two concurrent grants cannot create an admin plus non-admin pair |
| Last `SUPER_ADMIN` | Lock all active `SUPER_ADMIN` bindings in a fixed order before checking the count |
| Permission grant | Unique `(userId, permissionId, scopeKey)`. A repeated grant is a no-op that returns success |
| Registration | Unique `email` and `phoneNumber`. Race losers receive the same `202` as duplicates |
| Logout, session revoke, step-up | Idempotent. Repeated calls return success |
| Events | Outbox, at-least-once. Consumers must be idempotent (Part 22 (System Architecture) §10.2). Jobs are idempotent by design (9.3) |

Registration, login and token endpoints do not require an `Idempotency-Key`. Roadmap §10.4 lists the operations that do (payments, refunds and similar), and authentication is not among them.

### 11.4 Transaction Boundaries

- Registration: `User`, `UserRoleBinding`, role profile, `VerificationToken`, legal acceptance and outbox event commit together or not at all.
- Invitation redemption: claim, role binding, owner handler and outbox event commit together.
- Status change: row update, session revocation marker, audit entry and outbox event commit together. Redis and notification side effects happen after commit.
- Notification sends are never inside the database transaction.

---

## 12. Testing Requirements & Acceptance Criteria

### 12.1 Test Layers

Unit, integration against a real PostgreSQL and Redis (throwaway instances), and API contract tests. Tests never run against a hosted or shared database.

### 12.2 Required Tests

**Account lifecycle**
- Every allowed transition in 3.2 succeeds with the specified side effects.
- Every other transition returns `USER_STATUS_TRANSITION_INVALID`.
- `DELETED_ANONYMIZED` cannot be left.
- Last `SUPER_ADMIN` cannot be suspended, deactivated or removed, including under concurrent attempts.
- A suspended User with a valid unexpired access token is rejected at the next request.

**Registration and credentials**
- Public registration rejects `FLEET_MANAGER`, `ADMIN` and `SUPER_ADMIN`.
- Duplicate email or phone returns the same response shape as a new one.
- Login timing and error shape are equal for unknown users and wrong passwords.
- Argon2id hashing. Outdated parameters trigger rehash on login.
- Password reset is single use, revokes all sessions, and always returns `202` on request.
- OTP: wrong purpose, wrong target, expired, used and over-attempted tokens all fail with the same code. Resend throttling works. OTP secrets are never stored in plaintext.

**Tokens and sessions**
- Refresh rotation issues a new token and invalidates the old one.
- Reuse outside the grace window revokes the whole family. Reuse inside it returns `AUTH_REFRESH_IN_PROGRESS` and revokes nothing.
- Two concurrent refreshes yield exactly one rotation.
- JWT with wrong issuer or audience is rejected. Roles in the JWT are ignored for authorization.

**Social login**
- Invalid signature, issuer, audience, expiry or nonce is rejected.
- A provider email matching an existing account never auto-links.
- An unverified provider email is not treated as verified.
- The last login method cannot be unlinked.

**MFA and step-up**
- Admin login without an enrolled factor is limited to enrolment.
- A step-up token of one scope is rejected for another scope and after expiry.
- Step-up fails closed when Redis is unavailable.

**Roles and isolation**
- An existing `CUSTOMER` can add `DRIVER` without a second `User`.
- `ADMIN` or `SUPER_ADMIN` cannot be combined with any non-admin role, including under concurrent grants.
- `ADMIN` with no `UserPermission` is denied on every `admin:*` route.
- `SUPER_ADMIN` passes layer 2 but is still blocked without step-up on sensitive codes.

**Four-layer pipeline**
- Each layer denies independently with the right code, in order. A request failing layers 1 and 3 reports layer 1.
- A Fleet Manager with a removed or suspended membership loses access on the **next** request.
- A Fleet Manager of Operator A cannot read Operator B's Driver, Vehicle or business data (layer 4).
- A Fleet Manager cannot reach Operator licence verification routes.
- A suspended, expired or deactivated Operator blocks its Fleet Managers (layer 3).
- A route with no ownership declaration fails startup validation.
- Role-only authorization without ownership is never sufficient (Part 1).

**Permissions**
- Operator cannot grant `admin:*` codes. Admin permissions cannot be granted to non-admin users.
- Ending a membership revokes all of its permission rows in the same transaction.
- Permission registration is idempotent. Codes are never deleted.

**Invitations**
- Only one `PENDING` invitation per `(purpose, operatorId, contact)`.
- Concurrent redemption has exactly one winner.
- Expired, rejected, revoked and accepted invitations cannot be redeemed and are not reopened. A new row supersedes the old one.
- Resend invalidates the earlier link and respects the resend cap and maximum lifetime.
- A Fleet Manager inviter without active membership or permission is rejected at creation and at redemption.
- Invitation from a suspended Operator is not redeemable.
- Existing account with a different verified contact must pass `INVITATION_CONTACT_VERIFICATION`.
- Existing admin account cannot accept any invitation.
- No invitation endpoint, log or event reveals whether the contact has an account.
- The plaintext invitation secret is never found in the database, logs or outbox.

**GDPR**
- Erasure with a blocker returns `USER_ERASURE_BLOCKED` and changes nothing.
- Anonymization nulls every field listed in 10.5, keeps the `User` row and audit history, and is idempotent.
- Logs and audit entries contain no email, phone, token, OTP or password.

**Jobs and events**
- `auth.invitation.expire` and `auth.token.cleanup` are idempotent and safe under concurrent runs.
- Outbox events appear only when the transaction commits.

### 12.3 Acceptance Criteria

1. The six roles exist and can be bound to one `User` under the isolation rules.
2. A single `User` can become `CUSTOMER` and `DRIVER` and accept a `FLEET_MANAGER` invitation without a duplicate account.
3. Every protected route in the platform uses `protect()` and declares roles, permission, scope and ownership.
4. Status, role, permission and membership changes take effect on the next request.
5. Invitation lifecycle matches 5.2 and is used by Parts 3 and 4 without duplicate token implementations.
6. No secret, OTP, token or full contact value is logged or placed in an event payload.
7. Erasure through the handshake leaves no personal data in identity tables.
8. All error codes in 11.1 are produced by at least one automated test.

---

## 13. Pending Business Decisions

Defaults shown are **proposals** from this spec, not decisions recorded anywhere in the docs.

| ID | Decision | Options | Proposed default |
|---|---|---|---|
| Q-AU-1 | Web framework, validation library, ID type, error envelope | Express.js or NestJS (Part 22 (System Architecture) §4, §31 Q1 unresolved). Zod or class-validator. UUID or CUID for IDs. Extend `ApiResponse<T>` with `error` | Express.js and Zod (matches the pipeline in 6.8). Error extension as in section 8. ID type and `@map` policy undecided in the docs. JWT signing algorithm: asymmetric with `kid`. Access token lifetime 15 min |
| Q-AU-2 | Refresh token policy | Lifetime. Transport (body or `HttpOnly` cookie). Grace window. Bounded token history for reuse detection | 30 days absolute, rotation on every use, cookie for web and body for mobile, grace 10 s, history of one previous hash |
| Q-AU-3 | MFA enforcement | Mandatory for `ADMIN` and `SUPER_ADMIN` only. Also for `TVDE_OPERATOR`. Optional for others. Allowed methods (Part 27 (SEC) §5, Part 27 (SEC) §28 Q17) | Mandatory for `ADMIN` and `SUPER_ADMIN` (TOTP or WebAuthn). Optional elsewhere. Step-up required for the eight scopes in 4.8 |
| Q-AU-4 | First `SUPER_ADMIN` bootstrap, and whether `SUPER_ADMIN` needs explicit grants for the most sensitive codes | CLI seed. Migration. Manual database step | One-time controlled bootstrap command. `SUPER_ADMIN` passes layer 2 but is always subject to step-up on sensitive codes |
| Q-AU-5 | Password policy | Minimum length. Breached-password check. Pepper. Argon2id parameters | Minimum 12 characters, breached-password check, pepper from key management, parameters tuned at deployment and stored in the PHC string |
| Q-AU-6 | Which verification activates an account | Email only. Phone only. Either. Both | Either one verified contact is enough. Drivers also verify phone or email per Part 4 |
| Q-AU-7 | Social providers | Apple (named in Part 27 (SEC) §3.1) plus others | Apple plus any provider the business approves |
| Q-AU-8 | TTLs and retention | OTP, link, reset, invitation TTL, resend caps, maximum invitation lifetime, terminal token retention, unverified-account retention, rate limits (10.1) | OTP 5–15 min by purpose, reset link 30 min, invitation 7 days, resend cap 3, maximum invitation lifetime 30 days, unverified accounts anonymized after 7 days, terminal tokens kept 30 days |
| Q-AU-9 | Fleet Manager multi-membership, final Fleet Manager permission list, and multi-role combinations such as `TVDE_OPERATOR` plus `DRIVER` | Part 3 leaves this open ("unless the business rules explicitly allow") | **ADR-014:** a Fleet Manager may belong to multiple Operators, and every request is scoped to one explicit Operator (6.4). Seed list in 6.6. Other non-admin role combinations allowed |
| Q-AU-10 | Acting-role selection | Per-route (any-of) or explicit `X-Acting-Role` header | Per-route any-of |
| Q-AU-11 | Invitation details left open by Parts 3, 4, 6, 11 | How `OperatorMember` and `Driver` record rejected, expired and revoked invitations. Whether `DRIVER_OPERATOR_ASSOCIATION` (Part 6) uses this contract. Extra OTP for `FLEET_MANAGER` redemption. Auto-revoke when the inviter or Operator is deactivated | Parts 3 and 4 extend their status lists or remove the pending row. Part 6 adopts the contract. Extra OTP for `FLEET_MANAGER` redemption. Auto-revoke on inviter loss |
| Q-AU-12 | Whether open obligations block self-deactivation | Drivers with active rides, Operators with unsettled balances | Self-deactivation blocked when the owning module reports an active obligation |
| Q-AU-13 | Effect of a suspended `TVDE_OPERATOR` owner on the `Operator` and its Drivers | Operator continues. Operator suspended automatically. Manual decision | No automatic cascade. `user.status.changed` is consumed by Part 2 for a business decision |
| Q-AU-14 | Authorization caching | None. Cache with immediate invalidation | None in the baseline |
| Q-AU-15 | Legal retention of identity-adjacent records and the anonymization deadline | Part 27 (SEC) §28 legal decisions on retention, erasure and legal holds | Follow SEC once decided. No periods are fixed here |

---

## 14. Final Architecture Rules

- Authentication identity (`User`) is separate from role profiles. Credentials never leave the identity tables.
- Authentication and authorization remain separate concerns (Part 27 (SEC) §29).
- One person has one `User`. Roles are bindings, not accounts.
- `ADMIN` and `SUPER_ADMIN` are isolated from every non-admin role.
- Only `ACTIVE` accounts authenticate. Account status is the outermost gate.
- A valid JWT never authorizes anything by itself. Claims are advisory and the server reads current state per request.
- Every protected route passes the four layers in order and fails closed: `(1) JWT/Session and ACTIVE → (2) Role / Admin Permission → (3) Active OperatorMember scope → (4) Resource Ownership`.
- Role-based authorization alone is never sufficient.
- Admin permissions are validated independently of the role.
- Fleet Manager access exists only through an `ACTIVE` `OperatorMember` for a usable Operator, and removal takes effect on the next request.
- Permission codes follow `<domain>:<resource>:<action>`, are registered by owning modules, and are deactivated rather than deleted.
- Invitation lifecycle states are terminal and immutable. A new invitation is a new row.
- Secrets (OTP, tokens, passwords, MFA secrets) are stored hashed or encrypted, never logged, never placed in events or job payloads.
- Public endpoints never reveal whether an identifier or contact has an account.
- Refresh tokens rotate on every use. Reuse revokes the family.
- Sensitive operations require step-up.
- Account deactivation and data erasure are separate workflows. Erasure anonymizes the `User` row and never deletes it.
- Business state changes and their outbox events commit in one transaction. Events and jobs are idempotent.
- This module never writes to another module's tables. Modules communicate through the contracts in 8.4.
- Models already owned by Part 27 (Security & GDPR) are referenced, not redefined.
- Legal retention periods, legal bases and breach policy are decided through the SEC process, not here.

---

## 15. Related Backend Modules

This module integrates with:

- Basic Backend Setup (Part 1).
- TVDE Operator Management (Part 2).
- Fleet Manager Management (Part 3).
- Driver Registration (Part 4).
- Driver Document Management (Part 5).
- Driver-Operator Association (Part 6).
- Vehicle Management (Part 7).
- Driver-Vehicle Assignment (Part 8).
- Driver Eligibility Management (Part 9).
- Notifications & Expiry Monitoring (Part 11).
- Part 26 (Customer Management).
- Driver Management.
- Part 24 (Admin & Super Admin Management).
- Part 25 (Global Settings & Platform Configuration).
- Ride Management (Part 13).
- Ride Matching & Dispatch (Part 14).
- Real-Time Location Tracking (Part 15).
- Payment, Wallet, Cancellation & Refund, Earnings & Payout, Operator Revenue & Settlement (Parts 17–21).
- Part 30 (Rating & Review Management).
- Part 28 (Notification Management).
- Part 29 (Promo Code & Discount Management).
- Part 31 (Support & Dispute Management).
- Part 32 (Reporting & Analytics).
- Part 27 (Security & GDPR Management).
- Part 22 (System Architecture & Infrastructure).
- Part 33 (Background Jobs & Scheduler Management).
- Part 34 (External API Integration Management).

**Priority:** P0 – Authentication, Identity, and Authorization Foundation

**ADR Alignment (Phase 4).**

| Decision | Change in this document |
| --- | --- |
| ADR-002 | `targetEntityId` for a Driver is `Driver.id`. `Driver.userId` is nullable and unique when set (§1.4 item 7, §5.2) |
| ADR-004 | Events follow the Platform Event Catalogue. Auth events keep their `auth.*`, `user.*` and `rbac.*` names |
| ADR-009 | Driver account status is defined by Part 4. The `DRIVER` provisioner creates `PENDING_ACTIVATION`. A Driver `ErasureBlockerProvider` is registered by Part 4 |
| ADR-014 | Multiple Operator memberships for a Fleet Manager (Q-AU-9) |

Still open and not decided by Phase 4: admin contracts requested by the Part 24 (Admin) spec (`createAdminUser(tx, …)`, `changeAdminTier`, `StepUpService`), the combined step-up scope list, and who publishes `privacy.erasure.approved` (ISSUE-020, ISSUE-023, ISSUE-024).
