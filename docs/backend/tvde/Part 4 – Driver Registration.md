# Part 4 – Driver Registration

# Part 4: Driver Registration

**Priority:** P0  
**Dependency:** Part 1, Part 2, Part 3  
**Module:** Driver Management

## Overview

The Driver module should support two registration methods:

1. Driver Self-Registration
2. Operator/Fleet Manager-Initiated Registration

Driver registration must remain separate from Operator association, document verification, and ride eligibility.

A Driver will have a separate `Driver` profile linked to a `User` account with the `DRIVER` role.

A Driver can register independently or be invited by a TVDE Operator or an authorized Fleet Manager. However, completing registration does not automatically associate the Driver with an Operator or make the Driver eligible for rides.

## Tasks

1. Create a separate `Driver` model/profile.
2. Link the Driver profile to its corresponding `User` account.
3. Add personal information:
  - First name
  - Last name
  - Date of birth
  - Nationality
  - Phone number
  - Email
  - NIF
  - Address
  - Profile photo
4. Add professional information:
  - Driving licence number
  - Licence category
  - Licence issue date
  - Licence expiry date
  - Group 2 qualification information
  - CMTVDE or qualifying CMT information
  - IMT TVDE registration number
5. Implement phone and email verification.
6. Implement secure document upload for required registration documents.
7. Add Driver registration status management.
8. Implement Driver profile update functionality.
9. Implement registration submission.
10. Allow Drivers to register independently.
11. Allow approved TVDE Operators to invite and onboard Drivers directly.
12. Allow authorized Fleet Managers to invite and onboard Drivers according to their granted permissions.
13. Support invitations for both new Users and existing Users.
14. Prevent duplicate Driver profiles and duplicate User account creation.
15. Maintain audit logs for important registration and profile changes.

## Registration Methods

### 1\. Driver Self-Registration

1. Driver creates a User account with the `DRIVER` role.
2. Driver verifies their phone number or email.
3. Driver completes personal information.
4. Driver provides professional information.
5. Driver uploads the required documents.
6. Driver reviews the submitted information.
7. Driver submits the registration.
8. The registration status changes to `REGISTRATION_SUBMITTED`.

After registration, the Driver can proceed with the required document verification and Operator association processes.

### 2\. Operator/Fleet Manager-Initiated Registration

1. An approved TVDE Operator or an authorized Fleet Manager logs in.
2. The Operator or Fleet Manager selects the option to invite a Driver.
3. The inviter provides the Driver's contact information.
4. The system sends an invitation to the Driver.
5. The Driver accepts the invitation.
6. If the Driver already has a User account, the invitation is linked to that account.
7. If the Driver does not have an account, they complete User account registration with the `DRIVER` role.
8. The Driver verifies their phone number or email.
9. The Driver completes personal and professional information.
10. The Driver uploads the required documents.
11. The Driver submits their registration.
12. The Driver proceeds with the required Operator association process.

The invitation must be associated with the Operator that initiated it. If a Fleet Manager sends the invitation, the system must verify that the Manager has an active membership and the required permission under that Operator.

## Registration Status

- INVITED
- REGISTRATION_PENDING
- PROFILE_INCOMPLETE
- REGISTRATION_SUBMITTED
- REGISTRATION_COMPLETED

### Completing a Registration (ADR-008)

`REGISTRATION_SUBMITTED` moves to `REGISTRATION_COMPLETED` only through the manual approval of an authorized Admin reviewer. The reviewer holds the permission `admin:driver:registration-review` (Part 24 (Admin & Super Admin Management) §4.2). No automatic completion exists.

When the reviewer approves:

- The change and an `AdminAuditLog` entry are written in the same transaction.
- `driver.registration.status.changed` is written to the outbox (Platform Event Catalogue §5.3).
- Driver Account Status transition D2 is then evaluated (addendum §4A.4). Approval alone does not make a Driver eligible. Part 9 decides eligibility.

The outcome of a rejection or a request for more information is not decided by ADR-008 (see Q-DA-2).

## Important Notes

- Driver registration must be separate from Operator association and ride eligibility.
- A Driver must have a separate `Driver` profile linked to a `User` account with the `DRIVER` role.
- Personal authentication information must remain separate from Driver business and professional information.
- A Driver can register independently without being associated with an Operator initially.
- An approved TVDE Operator can directly invite and onboard Drivers.
- An authorized Fleet Manager can invite and onboard Drivers only within their assigned Operator and granted permissions.
- Fleet Manager-initiated registration must verify the Manager's active Operator membership and relevant permissions.
- Accepting an invitation does not automatically establish a completed Driver-Operator association.
- Driver-Operator association must be handled separately through the Driver-Operator Association module.
- A Driver may have an existing User account. The system must link that account instead of creating a duplicate account.
- A Driver must complete the required document verification and Operator association process before becoming eligible for rides.
- `REGISTRATION_COMPLETED` means the Driver has completed the registration requirements. It does not mean the Driver is verified, associated with an Operator, or eligible for rides.
- Driver profile updates must be handled through appropriate authorization checks.
- Important registration, invitation, and profile changes must be recorded in the audit log.

## Expected Result

Drivers can register independently or through an invitation from a TVDE Operator or an authorized Fleet Manager.

Each Driver will have a separate profile linked to a User account.

The system will support Driver registration, contact verification, profile completion, and registration submission while keeping document verification, Operator association, and ride eligibility as separate processes.


---

# Driver Account Status & Lifecycle (Part 4 Addendum)

**Priority:** P0
**Dependency:** Part 4 (above), Part 23 (Authentication, Users & RBAC Management), Part 9, Part 10
**Module:** Driver Management

This addendum extends Part 4. Nothing above this line has changed. The registration statuses, workflows and notes of Part 4 remain valid exactly as written.

Part 4 defines **how a Driver registers**. It does not define the Driver's **administrative standing on the platform**. Parts 9, 10, 13 and 14 all depend on an "active" or "suspended" Driver account, and the Part 23 (Authentication) specification (§1.4 item 7) records that no document defines it. The Roadmap ("Driver account lifecycle") and the Master Development Checklist ("Implement Driver account status", "Check Driver account status") list it as required work. This addendum defines it.

Section numbers use the prefix `4A` so that they do not collide with the numbered lists in the existing Part 4. Field and model names are proposals. They must be reconciled with the existing schema before implementation (the application code was not inspected for this document).

## 4A.1 Scope and Ownership

### Documents inspected before writing

Part 6, Part 9, Part 10, Part 13, Part 14, the Part 23 (Authentication, Users & RBAC) specification, the Part 24 (Admin & Super Admin) specification and the Part 27 (Security & GDPR) specification. The Roadmap, the Checklist, Part 5, Part 15, Part 19 and the Part 26 (Customer) specification were read for supporting facts.

### What this addendum owns

- The `DriverAccountStatus` enum, its transitions, and who may perform each transition.
- The rule that separates registration progress, account standing and operational eligibility.
- How `DriverAccountStatus` follows the global `UserAccountStatus`.
- Which Driver profile fields are free to edit and which are locked after submission or verification.
- The Driver's part in deactivation and in GDPR erasure.
- The read contract `DriverAccountReader` and the events `driver.account.status.changed` and `driver.profile.updated`.

### What this addendum does not own

| Concern | Owner |
|---|---|
| Credentials, sessions, MFA, `UserAccountStatus`, role bindings, invitation tokens | Part 23 (Authentication) |
| Driver eligibility calculation, eligibility status and reason codes | Part 9 |
| Dispatch exclusion, Redis availability, offers | Parts 10 and 14 |
| Ride state machine and the definition of an active ride | Part 13 |
| Driver documents and their verification | Part 5 |
| Driver-Operator association and its statuses | Part 6 |
| Earnings, payouts, payout destinations | Part 19 |
| Privacy request workflow and retention policy | Part 27 (Security & GDPR) |
| Admin accounts, permission catalogue, maker-checker, `AdminAuditLog` | Part 24 (Admin & Super Admin Management) |

## 4A.2 The Three Status Dimensions

A Driver is described by three independent dimensions. They are stored and changed by different rules and must never be merged into one field.

| Dimension | Values | Question it answers | Owner | Changes when |
|---|---|---|---|---|
| **Driver Registration Status** | `INVITED`, `REGISTRATION_PENDING`, `PROFILE_INCOMPLETE`, `REGISTRATION_SUBMITTED`, `REGISTRATION_COMPLETED` | How far has the Driver got through onboarding? | Part 4 (existing) | The Driver registers, completes or submits information |
| **Driver Account Status** (`DriverAccountStatus`) | `PENDING_ACTIVATION`, `ACTIVE`, `SUSPENDED`, `DEACTIVATED`, `DELETED_ANONYMIZED` | Is the Driver profile in good administrative standing on the platform? | This addendum | An administrator, the Driver, the system or the privacy erasure job acts (4A.4) |
| **Operational Ride Eligibility** | `NOT_ELIGIBLE`, `ELIGIBILITY_REVIEW`, `ELIGIBLE`, `TEMPORARILY_BLOCKED` | May this Driver receive and perform rides right now? | Part 9 | Any input changes (documents, Operator, association, vehicle, assignment, account status) |

### Rules

1. **Registration is not standing.** `REGISTRATION_COMPLETED` never means the account is `ACTIVE`. It is one precondition for activation (transition D2), nothing more.
2. **Standing is not eligibility.** `DriverAccountStatus === ACTIVE` alone **never** makes a Driver eligible for dispatch. It only satisfies one input of Part 9.
3. **Eligibility is not availability.** `ELIGIBLE` does not put a Driver online. Going online, a fresh location and the absence of a conflicting ride are dispatch-time conditions owned by Parts 14 and 15.
4. **Account status is never derived from eligibility inputs.** An expired document, a suspended Operator, a terminated association or an unapproved vehicle changes **eligibility only**. It never changes `DriverAccountStatus`. Only the events listed in 4A.4 change the account status.
5. **Part 9 never reads a stored `isEligible` flag** and neither does this module create one (Part 9, "Important Notes").

### Layered check for a ride

| Layer | Condition | Evaluated by |
|---|---|---|
| 1 | `UserAccountStatus === ACTIVE` | Authentication (`protect()` layer 1 and `DriverAccountReader` for internal work) |
| 2 | `DriverAccountStatus === ACTIVE` | This module, through `DriverAccountReader` |
| 3 | Part 9 status is `ELIGIBLE`, which in turn requires verified documents and qualifications, an `ACTIVE` Operator association with a valid Operator, and a valid vehicle and assignment | Part 9 |
| 4 | Driver is online with a fresh location and no conflicting ride or offer | Parts 14 and 15 |

Layers 1 and 2 are the account gate. Layer 3 is the only place where document, Operator, association and vehicle facts are combined. The brief for this addendum lists online availability as part of the composite check. In the existing documents, availability is a dispatch filter (Part 14 §7), not an input to Part 9. The layers above keep that split. It is recorded as an alignment item (4A.13, item 3).

## 4A.3 `DriverAccountStatus`

```ts
enum DriverAccountStatus {
  PENDING_ACTIVATION   // profile exists, registration not yet complete or User not yet active
  ACTIVE               // in good standing. Still not necessarily eligible
  SUSPENDED            // blocked by an administrator or by the User-level suspension. Reversible
  DEACTIVATED          // closed by the Driver, an administrator or the system. Reversible except for erasure
  DELETED_ANONYMIZED   // terminal. Personal data erased or anonymized. The row is kept
}

enum DriverStatusSource {
  SELF           // the Driver acted
  ADMIN          // an administrator acted on the Driver
  USER_CASCADE   // the User status changed and this module followed
  SYSTEM         // provisioning or activation rule
  ROLE_REVOKED   // the DRIVER role binding was revoked
  ERASURE        // locked as part of the GDPR erasure handshake
}
```

`statusSource` records **why** the current status holds. It controls who may reverse it (4A.4) and whether a `User` status change may lift it (4A.6).

### State meanings

| State | Meaning | Reversible |
|---|---|---|
| `PENDING_ACTIVATION` | The profile exists (self-registration, or an invitation under Part 4). Registration is not complete, or the `User` is not yet `ACTIVE`. The Driver may complete the profile and upload documents. No driver operation is allowed | Becomes `ACTIVE` (D2) |
| `ACTIVE` | Registration is `REGISTRATION_COMPLETED` and the `User` is `ACTIVE`. The Driver may use driver features, subject to eligibility | Yes |
| `SUSPENDED` | A temporary platform-wide block on driver operations. The Driver can still sign in (when the `User` is `ACTIVE`), see the reason code, view history and earnings, and request a correction or review | Yes |
| `DEACTIVATED` | The Driver profile is closed. Nothing is deleted. It is the state used before erasure | Yes, by the rules in 4A.4, except when `statusSource = ERASURE` |
| `DELETED_ANONYMIZED` | Personal data has been erased or anonymized (4A.8). The `Driver` row stays so that rides, earnings, audit and statutory records keep a valid reference | **No** |

### Fields added to `Driver`

| Field | Type | Notes |
|---|---|---|
| `accountStatus` | `DriverAccountStatus` | Default `PENDING_ACTIVATION` |
| `statusSource` | `DriverStatusSource` | Why the status holds |
| `statusReasonCode` | `DriverStatusReasonCode?` | Machine-readable (below). Mandatory for `SUSPENDED` and for administrator-initiated `DEACTIVATED` |
| `statusNote` | `String?` | Internal free text, Confidential. Never in events, logs or audit payloads. Cleared on anonymization |
| `statusChangedAt` | `DateTime` (UTC) | Last transition |
| `statusChangedByUserId` | `String?` | `User.id` of the actor. Null for system transitions |
| `profileLockedAt` | `DateTime?` | Set when `REGISTRATION_SUBMITTED` is reached (4A.7) |
| `reverificationRequired` | `Boolean` | Default `false`. Set when a locked field changed (4A.7). A fact for Part 9, not an eligibility value |
| `deactivatedAt`, `anonymizedAt` | `DateTime?` | Set with the matching status |
| `version` | `Int` | Optimistic concurrency. Every transition uses compare-and-swap on it |

`registrationStatus` (the existing Part 4 status) and `accountStatus` are two separate columns. `userId` links to `User.id`. For an invitation sent to a contact with no account, the Driver row can exist before the `User` does (Authentication, `InvitationToken.targetEntityId`). In that window `userId` is null, `accountStatus = PENDING_ACTIVATION`, and the row is invisible to Parts 9, 13 and 14. This needs `userId` to be nullable and unique when present. See 4A.13, item 1.

```ts
enum DriverStatusReasonCode {
  // administrator
  SAFETY_INCIDENT; FRAUD_SUSPECTED; DOCUMENT_FRAUD; COMPLIANCE_BREACH;
  REPEATED_VIOLATIONS; REGULATORY_REQUEST; OPERATOR_ESCALATION; ADMIN_OTHER;
  // self
  DRIVER_REQUEST;
  // system
  REGISTRATION_COMPLETED; USER_SUSPENDED; USER_DEACTIVATED; USER_REACTIVATED;
  ROLE_REVOKED; ROLE_RESTORED; ERASURE_PENDING; ERASED
}
```

### Status history

`DriverAccountStatusHistory` is append-only. One row per transition: `id`, `driverId`, `fromStatus`, `toStatus`, `statusSource`, `statusReasonCode`, `actorUserId?`, `transitionCode` (D1 to D16), `correlationId?`, `occurredAt` (UTC). It holds no free text and no personal data, so it survives anonymization unchanged.

## 4A.4 State Transition Matrix

### Actors

- **Driver**: the owner of the profile, acting through their own session.
- **Admin**: an `ADMIN` holding the named permission, or a `SUPER_ADMIN`. Admin accounts are isolated from business roles (Part 23 (Authentication) §2), so an administrator can never act on their own Driver profile. They have none.
- **System**: the provisioner, an event consumer or a job.
- **Privacy erasure job**: the job that runs after an approved `DATA_ERASURE` request (Part 27 (Security & GDPR) §15, Part 23 (Authentication) §3.5).

### Matrix

| # | From → To | Authorized actor | Preconditions | Mandatory side effects |
|---|---|---|---|---|
| D1 | none → `PENDING_ACTIVATION` | System: `RoleProfileProvisioner` for `DRIVER` (self-registration, role grant, or Part 4 invitation) | `DRIVER` binding exists or the invitation is `PENDING`. No `Driver` exists for this `userId` (Part 4 task 14) | Create `Driver` with `registrationStatus` `REGISTRATION_PENDING` (or `INVITED`). Write history. Emit `driver.account.status.changed` |
| D2 | `PENDING_ACTIVATION` → `ACTIVE` | System (on `REGISTRATION_COMPLETED`, or on `user.status.changed` when the `User` becomes `ACTIVE`) | `registrationStatus = REGISTRATION_COMPLETED`. The `User` is **currently** `ACTIVE` (re-read). `DRIVER` binding is active. Not `ERASURE` | Emit `driver.account.status.changed` (Part 9 recalculates, it does **not** become `ELIGIBLE` by this). Notify the Driver |
| D3 | `PENDING_ACTIVATION`, `ACTIVE` → `SUSPENDED` | Admin with `admin:driver:suspend`, or `SUPER_ADMIN` | `statusReasonCode` required. Step-up satisfied (Part 24 (Admin) spec §4). Optimistic version matches. (An administrator holds no Driver profile, so self-action cannot occur) | `statusSource = ADMIN`. Emit `driver.account.status.changed`. Part 9 recalculates, Part 10 removes dispatch availability and invalidates offers, `AdminAuditLog` entry (same transaction). **An active ride is not cancelled** (Part 10 note, Part 13 open question 13). Do not revoke sessions. Notify the Driver |
| D4 | `SUSPENDED` → `ACTIVE` | Admin with `admin:driver:reactivate`, or `SUPER_ADMIN` | `statusSource = ADMIN`. `User` is `ACTIVE`. Reason required. `registrationStatus = REGISTRATION_COMPLETED` (otherwise D5) | `statusSource = ADMIN`. Emit event. Part 9 recalculates. The Driver is **not** put online. `AdminAuditLog` entry. Notify the Driver |
| D5 | `SUSPENDED` → `PENDING_ACTIVATION` | Admin (same permission as D4) | As D4, but `registrationStatus` is not `REGISTRATION_COMPLETED` | As D4 |
| D6 | `PENDING_ACTIVATION`, `ACTIVE` → `SUSPENDED` | System (consumes `user.status.changed` to `SUSPENDED`) | `User` is **currently** `SUSPENDED` (re-read) | `statusSource = USER_CASCADE`, `statusReasonCode = USER_SUSPENDED`. Emit event. Dispatch exclusion as D3 |
| D7 | `SUSPENDED` (source `USER_CASCADE`) → `ACTIVE` or `PENDING_ACTIVATION` | System (consumes `user.status.changed` to `ACTIVE`) | `User` is **currently** `ACTIVE`. The restoration target rule below applies | Emit event. `statusReasonCode = USER_REACTIVATED` |
| D8 | `PENDING_ACTIVATION`, `ACTIVE` → `DEACTIVATED` | System (consumes `user.status.changed` to `DEACTIVATED`) | `User` is **currently** `DEACTIVATED`, and the reason is not `ERASURE_PENDING` (D15 handles it) | `statusSource = USER_CASCADE`. Emit event. Dispatch exclusion |
| D9 | `PENDING_ACTIVATION`, `ACTIVE` → `DEACTIVATED` | **Driver** (self-deactivation), with step-up `ACCOUNT_SECURITY_CHANGE` | No `BLOCKING` obligation (4A.8). **No active ride in Part 13.** The account is not `SUSPENDED`. Version matches | `statusSource = SELF`, `DRIVER_REQUEST`. Emit event. Dispatch exclusion. Remove Redis availability and Driver socket rooms. Operator and association owner are notified (4A.8). Notify the Driver |
| D10 | `PENDING_ACTIVATION`, `ACTIVE`, `SUSPENDED` → `DEACTIVATED` | Admin with `admin:driver:deactivate`, or `SUPER_ADMIN` | Reason required. **No active ride in Part 13.** (Use D3 first for an urgent block. Deactivate once the ride has ended.) Step-up satisfied | `statusSource = ADMIN`. Emit event. Dispatch exclusion. `AdminAuditLog` entry. Pending payouts continue (4A.8) |
| D11 | `DEACTIVATED` → `ACTIVE` or `PENDING_ACTIVATION` | **Driver** (reactivation), step-up `ACCOUNT_SECURITY_CHANGE` | `statusSource = SELF`. `User` is `ACTIVE`. `DRIVER` binding is active. Restoration target rule below | `statusSource = SELF`. Emit event. Part 9 recalculates. Documents may have expired in the meantime, so eligibility is not assumed |
| D12 | `DEACTIVATED` → `ACTIVE` or `PENDING_ACTIVATION` | Admin with `admin:driver:reactivate`, or `SUPER_ADMIN` | `statusSource = ADMIN`. `User` is `ACTIVE`. Reason required | As D4 |
| D13 | `PENDING_ACTIVATION`, `ACTIVE`, `SUSPENDED` → `DEACTIVATED` | System (consumes `user.role.revoked` for `DRIVER`) | The binding is revoked | `statusSource = ROLE_REVOKED`. Emit event. Data kept. Open obligations continue under their owners' rules |
| D14 | `DEACTIVATED` → `ACTIVE` or `PENDING_ACTIVATION` | System (consumes `user.role.granted` for `DRIVER`) | `statusSource = ROLE_REVOKED`. `User` is `ACTIVE` | Emit event |
| D15 | any non-terminal → `DEACTIVATED` | System (consumes `user.anonymization.requested`) | Authentication already cleared the blockers (Part 23 (Authentication) §3.5 step 3) | `statusSource = ERASURE`, `ERASURE_PENDING`. Revoke socket rooms, remove Redis keys. Enqueue `driver.data.anonymize`. Emit event |
| D16 | any non-terminal → `DELETED_ANONYMIZED` | **Privacy erasure job** `driver.data.anonymize`, or consumption of `user.anonymized` | Erasure handshake reached the Driver step, or the `User` is already `DELETED_ANONYMIZED` | Anonymization routine (4A.8). Emit `driver.account.status.changed`, `driver.erasure.completed` and `user.anonymization.acknowledged` |

**Restoration target rule.** Wherever a transition restores a Driver (D4, D7, D11, D12, D14), the target is `ACTIVE` if `registrationStatus = REGISTRATION_COMPLETED`, otherwise `PENDING_ACTIVATION`. Restoration never changes `registrationStatus`.

### Forbidden transitions

Forbidden transitions return `DRIVER_ACCOUNT_STATUS_TRANSITION_INVALID`. In particular:

- `DELETED_ANONYMIZED` is terminal.
- A Driver cannot suspend themself or lift their own suspension.
- A `SUSPENDED` Driver cannot deactivate themself. An administrator resolves the suspension first. This prevents a Driver from escaping a suspension by closing the profile.
- A Driver cannot reactivate an account that an administrator deactivated or suspended.
- An administrator cannot reactivate a Driver whose `statusSource` is `USER_CASCADE` while the `User` is not `ACTIVE`. The `User` must be reactivated first (Part 23 (Authentication) T7, T9).
- A `DEACTIVATED` Driver with `statusSource = ERASURE` cannot be reactivated by anyone.
- No transition goes back to `PENDING_ACTIVATION` except through the restoration target rule.

### Who may reverse a status

| Current state | May be reversed by |
|---|---|
| `SUSPENDED`, source `ADMIN` | Administrator with `admin:driver:reactivate` |
| `SUSPENDED` or `DEACTIVATED`, source `USER_CASCADE` | The `User` becoming `ACTIVE` again (Part 23 (Authentication) T7, T9). Nobody reverses it at Driver level |
| `DEACTIVATED`, source `SELF` | The Driver (D11) |
| `DEACTIVATED`, source `ADMIN` | Administrator only |
| `DEACTIVATED`, source `ROLE_REVOKED` | Re-grant of the `DRIVER` role (D14) |
| `DEACTIVATED`, source `ERASURE` | Nobody |
| `DELETED_ANONYMIZED` | Nobody |

### Operator and Fleet Manager authority: association versus account

An Operator or Fleet Manager has authority over **their own association** with a Driver (Part 6). They have **no authority** over the platform-wide Driver account.

| Action | Who | Scope | Effect on `DriverAccountStatus` |
|---|---|---|---|
| Suspend or terminate a `DriverOperatorAssociation` (Part 6: `SUSPENDED`, `TERMINATION_REQUESTED`, `TERMINATED`) | The TVDE Operator, or a Fleet Manager with the granted association permission, within their Operator | That one association | **None.** The Driver stays `ACTIVE`. Part 9 recalculates and reports `DRIVER_OPERATOR_ASSOCIATION_INACTIVE` for dispatch under that Operator. The Driver may still use the `CUSTOMER` role, keep other permitted associations, and keep their profile (Part 6, "Association termination or suspension must not delete the Driver account") |
| Suspend, deactivate or reactivate the Driver account | Admin only (D3, D4, D10, D12), or the Driver for self-deactivation (D9, D11) | Platform-wide, every Operator | The status changes |
| Report a safety or compliance concern about a Driver to the platform | Operator or Fleet Manager | Through the Part 31 (Support & Dispute) escalation path, not by changing the status | None until an administrator decides |
| Edit the Driver's personal or regulatory profile fields | Nobody except the Driver (4A.7) and the reviewed correction path | Not Operator-scoped data | Not applicable |

The following **never** change `DriverAccountStatus`: Operator suspension or licence expiry, vehicle suspension, document rejection or expiry, association termination, assignment termination, and a rating dispute (Part 30 (Rating & Review): "A rating dispute must not automatically change Driver status"). They change eligibility only.

## 4A.5 Status-to-Capability Matrix

This matrix is the contract behind `DriverAccountReader.assertCapability` (4A.9). `Y` means the operation is allowed for a Driver in that account status. It is evaluated **in addition to** the `User` gate and, where marked, to Part 9 eligibility.

| `DriverOperation` | `PENDING_ACTIVATION` | `ACTIVE` | `SUSPENDED` | `DEACTIVATED` | `DELETED_ANONYMIZED` |
|---|---|---|---|---|---|
| `EDIT_PROFILE` (4A.7 rules apply) | Y | Y | Y | N | N |
| `SUBMIT_REGISTRATION` (Part 4) | Y | N | N | N | N |
| `UPLOAD_DOCUMENT` (Part 5) | Y | Y | Y | N | N |
| `ACCEPT_ASSOCIATION_INVITATION` (Part 6) | Y | Y | N | N | N |
| `GO_ONLINE` and `RECEIVE_OFFER` (Parts 10, 14) | N | Y, **and** Part 9 `ELIGIBLE` | N | N | N |
| `ACCEPT_OFFER` (Part 14) | N | Y, **and** `ELIGIBLE` | N | N | N |
| `START_RIDE` (Part 13 §7.2: "Driver account remains active") | N | Y | N | N | N |
| `COMPLETE_IN_PROGRESS_RIDE` (Part 13) | N | Y | Y (ADR-005) | N (blocked by D9, D10) | N |
| `VIEW_OWN_RIDE_HISTORY` (Part 13) | Y | Y | Y | Y | N |
| `VIEW_EARNINGS_AND_STATEMENTS` (Part 19) | Y | Y | Y | Y | N |
| `RECEIVE_PAYOUT_OF_EXISTING_EARNINGS` (Part 19, system initiated) | Y | Y | Y | Y | N |
| `CHANGE_PAYOUT_DESTINATION` (Part 19, step-up) | N | Y | N | N | N |
| `OPEN_SUPPORT_REQUEST` (Part 31 (Support & Dispute)) | Y | Y | Y | N | N |
| `REQUEST_PROFILE_CORRECTION` (4A.7) | Y | Y | Y | N | N |
| `REQUEST_DEACTIVATION` (D9) | Y | Y | N | N | N |
| `REACTIVATE_SELF` (D11) | N | N | N | Y (source `SELF`) | N |
| `SUBMIT_PRIVACY_REQUEST` (Part 27 (Security & GDPR) §14) | Y | Y | Y | Y | N |
| Act as `CUSTOMER` | Governed only by `CustomerAccountStatus` and the `User` gate | Same | Same | Same | N |

Design reasoning:

- A suspension or deactivation must never strand money. Earnings, statements and payouts of already earned amounts continue independently of dispatch eligibility (Part 19 §2.2). Administrator-placed holds are separate and are Part 19's (`ON_HOLD`).
- Privacy rights are never blocked by an account status.
- A suspended Driver may still upload and correct documents, so that the cause of a compliance suspension can be fixed. This does not lift the suspension.
- Changing the payout destination is the typical account-takeover payload. It is allowed only for `ACTIVE`.
- This matrix is a proposal. The owners of Parts 5, 6, 13, 14 and 19 and of Part 31 (Support & Dispute) must confirm each row (Q-DA-3, Q-DA-4, Q-DA-8).

## 4A.6 Interaction with the Global `UserAccountStatus`

`UserAccountStatus` is the outermost gate (Part 23 (Authentication) §3.1). `DriverAccountStatus` is a second, Driver-scoped gate.

### Rules (these restate Part 23 (Authentication) §3.3 and §1.2)

1. **The `User` gate is master.** A `User` that is not `ACTIVE` is blocked at layer 1 for every role, including `DRIVER`. A `Driver` status never lifts a `User` that is not `ACTIVE`.
2. **The `User` being `ACTIVE` never implies the Driver is `ACTIVE`.**
3. **Suspending a Driver profile does not suspend the `User`.** A `User` holding both `CUSTOMER` and `DRIVER` roles keeps their customer access when the Driver profile is `SUSPENDED` or `DEACTIVATED`. Layer 1 reads only `UserAccountStatus`. Customer features read `CustomerAccountStatus`. Driver features read `DriverAccountStatus`. The three never write to each other.
4. **This module never writes to `User`.** It changes `User` only through `UserLifecycleService.changeStatus`, and only in an explicit "close the whole account" flow that Authentication owns (`POST /users/me/deactivate`, Part 23 (Authentication) T8). Driver self-deactivation (D9) affects the Driver profile only.
5. **No Driver record is erased by a status.** `Driver`, `DriverAccountStatusHistory`, documents metadata, associations, eligibility history, rides and earnings keep their rows through `SUSPENDED`, `DEACTIVATED` and `DELETED_ANONYMIZED`. Only 4A.8 removes personal values, and it does so in place.
6. **Events are hints.** The consumer of `user.status.changed` **re-reads** the current `UserAccountStatus` through `UserIdentityReader` and acts on that value, not on `toStatus` in the payload. This makes the handler safe against late, duplicated or reordered events.

### Cascade table (what the consumer does after re-reading the `User` status)

| Current `User` status | Driver is | `statusSource` | Result |
|---|---|---|---|
| `ACTIVE` | `PENDING_ACTIVATION` and registration complete | any | → `ACTIVE` (D2) |
| `ACTIVE` | `SUSPENDED` or `DEACTIVATED` | `USER_CASCADE` | Restored (D7) |
| `ACTIVE` | `SUSPENDED` or `DEACTIVATED` | other | No change. The Driver-scoped status stands |
| `SUSPENDED` | `PENDING_ACTIVATION` or `ACTIVE` | any | → `SUSPENDED`, `USER_CASCADE` (D6) |
| `SUSPENDED` | `SUSPENDED` or `DEACTIVATED` | any | No change |
| `DEACTIVATED` | `PENDING_ACTIVATION` or `ACTIVE` | any | → `DEACTIVATED`, `USER_CASCADE` (D8), unless erasure is pending (D15) |
| `DEACTIVATED` | `SUSPENDED` or `DEACTIVATED` | any | No change |
| `DELETED_ANONYMIZED` | any | any | Run D16 if not already done |

Layer 1 already blocks every request from a non-`ACTIVE` `User`. The cascade exists for **internal consumers and background work** that do not pass through layer 1: a dispatch worker, a payout job, an eligibility recalculation. They call `DriverAccountReader`, which reports both statuses and an `accountGateOpen` value that is true only when **both** are `ACTIVE` (4A.9).

If an event is lost, the daily job `driver.account.reconcile` repairs the drift (4A.9).

### Scenarios

| Scenario | `User` | `Driver` | `Customer` | What the person can do |
|---|---|---|---|---|
| Driver suspended for a compliance breach | `ACTIVE` | `SUSPENDED` | `ACTIVE` | Sign in, book rides as a customer, see the reason code, upload documents, see earnings. No driver operations |
| `User` suspended by an administrator | `SUSPENDED` | follows (D6) | follows | Nothing. Layer 1 blocks everything |
| Driver closes only the driver profile | `ACTIVE` | `DEACTIVATED` (D9) | `ACTIVE` | Customer features. Driver features only after D11 |
| Whole account closed | `DEACTIVATED` | follows (D8) | follows | Reactivation flow in Part 23 (Authentication) T9, then D7 |
| Erasure approved | `DEACTIVATED` then `DELETED_ANONYMIZED` | D15 then D16 | follows | Nothing. Terminal |

### Driver identifier resolution

Parts 13 and 14 store `driverId` without saying whether it is `User.id` or the `Driver` profile id. This addendum fixes it: **`driverId` is `Driver.id`.** The mapping from `userId` is resolved only through `DriverAccountReader.resolveDriverId`. This mirrors the `userId` to `customerId` rule in the Part 26 (Customer) specification. See 4A.13, item 5.

## 4A.7 Driver Profile Update Rules and Post-Verification Locks

### Principles

1. Only the Driver edits their own profile (Part 27 (Security & GDPR) §8: "A Driver can access only their own Driver profile"). An administrator, Operator or Fleet Manager never edits profile values directly.
2. A field that a verified document or a regulator's record backs is **locked** after the registration is submitted. Changing it needs a reviewed correction.
3. Every change writes a revision, bumps `version`, and emits `driver.profile.updated`.
4. The event and the audit entries carry **field names only, never values**.

### Lock point

`profileLockedAt` is set when `registrationStatus` reaches `REGISTRATION_SUBMITTED` (Part 4, step 8 of self-registration, step 11 of invited registration). Before that moment, every profile field is editable by the Driver.

### Field classes

| Class | Fields | Before submission | After submission |
|---|---|---|---|
| **F. Free** | Profile photo, residential address | Driver edits | Driver edits. Audited. If the address supports a verified document, the change sets `reverificationRequired` (Part 5 decides) |
| **A. Authentication-owned** | Phone number, email | Not edited here. Changed only through the Authentication contact-change flow with fresh verification (`user.contact.changed`) | Same |
| **L. Locked identity and regulatory** | Legal first name, legal last name, date of birth, nationality, NIF, driving licence number, IMT TVDE registration number | Driver edits | **Locked.** Change only through a reviewed correction (below) |
| **R. Document-backed, renewable** | Licence category, licence issue date, licence expiry date, Group 2 qualification information, CMTVDE or qualifying CMT information | Driver edits | **Locked for direct edit.** Updated only when a **new document version** is `VERIFIED` through Part 5. The verified document is the source |

The legal name is the name on the identity document. A customer-facing display name, if wanted, is a separate non-regulatory field and needs a decision (Q-DA-10).

### Reviewed correction of a locked field

1. The Driver submits a `DriverProfileChangeRequest`: the field names, the proposed values, a reason, and supporting document uploads (Part 5 secure upload).
2. Only one request can be open per Driver. Another returns `DRIVER_PROFILE_CHANGE_REQUEST_PENDING`.
3. An administrator with `admin:driver:profile-correct` (proposed) reviews it. A reviewer who also holds the document-verify permission may confirm the supporting document. Approve or reject needs a reason code.
4. On approval, **the system** (not the reviewer) applies the new values in one transaction, writes a `DriverProfileRevision`, sets `reverificationRequired = true`, bumps `version`, and emits `driver.profile.updated` with `lockedFieldChange = true`.
5. Part 5 consumes the event and asks for re-verification of the affected documents. Part 12 re-checks the IMT registration where supported. Part 9 recalculates and reports `PROFILE_REVERIFICATION_REQUIRED` (proposed reason code) until a reviewer clears the flag. `ELIGIBILITY_REVIEW` is the natural Part 9 status for this window.
6. The reviewer clears `reverificationRequired` only after the documents match the new values (`driver.profile.reverified`).

### Lock effect on existing statuses

- Changing a locked field does **not** change `registrationStatus` or `accountStatus`. The Driver stays `ACTIVE`. Eligibility carries the consequence.
- If a correction cannot be approved (for example, an identity mismatch suggesting fraud), the reviewer escalates, and an administrator may suspend with `DOCUMENT_FRAUD` (D3).
- Operators and Fleet Managers with `fleet:driver:update` (Part 23 (Authentication) §6) may **not** use it to edit these fields. Their permission applies to association-scoped data only. This is a decision (Q-DA-6).

### Data model additions

```prisma
model DriverProfileChangeRequest {
  id               String   @id @default(uuid())
  driverId         String
  status           DriverProfileChangeStatus   // PENDING, APPROVED, REJECTED, CANCELLED
  changedFields    String[]                     // names only
  proposedValuesEnc Bytes                       // encrypted. Confidential
  reasonCode       String
  decidedByUserId  String?
  decisionReasonCode String?
  createdAt        DateTime @default(now())
  decidedAt        DateTime?
  @@index([driverId, status])
}

model DriverProfileRevision {
  id            String   @id @default(uuid())
  driverId      String
  version       Int
  changedFields String[]
  source        String          // SELF | CORRECTION | DOCUMENT_VERIFIED
  previousValuesEnc Bytes?     // encrypted. Cleared on anonymization
  actorUserId   String?
  createdAt     DateTime @default(now())
  @@unique([driverId, version])
}
```

Both models are cleared of values on anonymization (4A.8) and keep names, ids and timestamps.

## 4A.8 Deactivation and GDPR Erasure Rules

Account deactivation and data erasure are **separate workflows** (Part 27 (Security & GDPR) §16, Part 23 (Authentication) §3.5).

| Workflow | Reversible | Data | Who starts it |
|---|---|---|---|
| Suspension | Yes | Untouched | Administrator or `User` cascade |
| Deactivation | Yes | Untouched | Driver, administrator, or system (role revoked) |
| Erasure | **No** | Personal values removed or anonymized in place. Statutory records kept | A `PrivacyRequest` of type `DATA_ERASURE`, run by Part 27 (Security & GDPR) |

### Deactivation preconditions (obligations)

Other modules do not hand over their data. They register a `DriverObligationProvider` that answers one read-only question:

```ts
type DriverWorkflow = 'DEACTIVATION' | 'ERASURE';

interface DriverObligation {
  code: string;                       // machine readable, below
  severity: 'BLOCKING' | 'ADVISORY';
  resolution: 'WAIT' | 'DRIVER_ACTION' | 'ADMIN_ACTION';
}

interface DriverObligationProvider {
  readonly module: string;
  findObligations(driverId: string, workflow: DriverWorkflow): Promise<DriverObligation[]>;
}
```

| Obligation | Provider | Deactivation (D9, D10) | Erasure |
|---|---|---|---|
| Active ride: any non-terminal ride assigned to the Driver (Part 13; proposed statuses `DRIVER_ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED`, `IN_PROGRESS`) | Part 13 | **BLOCKING** (`WAIT`) | **BLOCKING** |
| Live dispatch offer or reservation | Part 14 | Advisory. The system expires the offer as part of the transition | Advisory |
| Payout in flight (transfer started, outcome unknown) | Part 19 | **BLOCKING** (`WAIT`). A transfer cannot be recalled by a status change | **BLOCKING** |
| Earnings pending or available, payout not yet requested | Part 19 | Advisory. The money stays the Driver's and the payout process continues (Part 19 §2.2). The Driver is told so | **BLOCKING** until settled or handled under Part 19 rules |
| Earnings `ON_HOLD` or a dispute holding earnings | Part 19, Support | Advisory | **BLOCKING** |
| Outstanding amount the Driver owes the platform or the Operator (Part 19 payable liabilities, Part 20) | Parts 19, 20 | Advisory. Recorded, never forgiven by deactivation | **BLOCKING** |
| Open support case or legal claim involving the Driver | Part 31 (Support & Dispute) | Advisory | **BLOCKING** (legal hold) |
| Active `DriverOperatorAssociation` | Part 6 | Advisory. See "Effects on other modules" | Advisory. The association must be `TERMINATED` before D16 |
| Active Driver-Vehicle assignment | Part 8 | Advisory. See "Effects on other modules" | Advisory. Assignment must be ended before D16 |

`BLOCKING` obligations return `DRIVER_DEACTIVATION_BLOCKED` (self and administrator) with the machine-readable codes. `GET /drivers/me/account/deactivation-preview` lists them without changing anything. The exact severity of each payout row is a business decision (Q-DA-4). The defaults above favour two rules: **a status change never forfeits or freezes earned money**, and **a transfer in flight is never interrupted**.

### Deactivation procedure (D9 and D10)

1. In one transaction, lock the `Driver` row (`SELECT … FOR UPDATE`), re-read the obligations, and check `version`.
2. If an active ride exists, stop with `DRIVER_DEACTIVATION_BLOCKED`.
3. Write the new status, history row, `AdminAuditLog` entry (D10) or Security audit entry (D9), and the outbox event.
4. After commit: remove Redis availability and offers (Part 10 consumer, idempotent), revoke Driver socket rooms, notify the Driver, notify the Operator.

The ride-assignment path takes a shared lock on the same `Driver` row when it confirms an assignment (Part 13 §6.2). Whichever transaction commits first wins. The loser fails with `DRIVER_ACCOUNT_NOT_ACTIVE` or `DRIVER_DEACTIVATION_BLOCKED`. No Driver can be deactivated with a ride that was assigned a moment earlier.

### Effects on other modules

This addendum emits the event. The owning module decides its reaction and performs it itself. It never writes to another module's tables.

| Module | Default reaction (proposal, Q-DA-5) |
|---|---|
| Part 9 | Recalculate. Any account status other than `ACTIVE` gives `DRIVER_ACCOUNT_INACTIVE` |
| Part 10, Part 14 | Remove Redis availability and offers. Do not delete location history |
| Part 6 | The association record is **kept unchanged** and the Operator is notified. The Operator may request termination. The association is not terminated automatically, because it is a contract between two parties |
| Part 8 | Assignment is kept. The vehicle becomes available for reassignment by the Operator under Part 8 rules |
| Part 19 | Payout of earned amounts continues |
| Part 15 | Stop accepting availability location updates. Tracking of an active ride continues until it ends |

### GDPR erasure (D15 and D16)

Erasure follows the handshake in Part 23 (Authentication) §3.5:

1. Part 27 (Security & GDPR) verifies the requester and approves the `DATA_ERASURE` request.
2. `UserLifecycleService.beginErasure(userId, privacyRequestId)` queries every registered `ErasureBlockerProvider`. The Driver module registers one that returns the `BLOCKING` rows of the erasure column above.
3. With no blocker, access locks first: D15 puts the Driver in `DEACTIVATED` with `statusSource = ERASURE`.
4. The job `driver.data.anonymize` runs the routine below, then acknowledges (`user.anonymization.acknowledged`).
5. D16 moves the Driver to `DELETED_ANONYMIZED`. Part 27 (Security & GDPR) completes the request.

### Anonymization routine

The routine runs in one transaction, is idempotent on `anonymizedAt`, and **never deletes the `Driver` row**.

| Data | Action |
|---|---|
| Legal first and last name, date of birth, nationality, residential address, phone and email copies | Set to null or `ERASED` |
| Profile photo | File deleted from private storage. Key set to null |
| NIF, driving licence number, IMT TVDE registration number, licence, Group 2 and CMT details | Set to null in the `Driver` row. A statutory copy lives only where a law requires it (next table), never here |
| `statusNote`, `DriverProfileChangeRequest.proposedValuesEnc`, `DriverProfileRevision.previousValuesEnc` | Cleared |
| `registrationStatus`, `accountStatus`, timestamps, `statusReasonCode`, `DriverAccountStatusHistory` | **Kept.** They contain no personal data |
| Driver documents (Part 5) | Files deleted or moved to restricted retention under the Part 27 (Security & GDPR) retention policy. Metadata (type, status, timestamps, reviewer ids) kept. File keys removed once the file is gone |
| `DriverOperatorAssociation` and contract data (Part 6) | Kept as compliance and contract history. Free text and the contract document follow the retention class of the contract (decision, Q-DA-11) |
| Eligibility history (Part 9) | Kept. It stores reason codes, not personal values |
| Sessions, push tokens, Redis keys `driver:*:{driverId}`, `cache:driver:{driverId}` | Deleted |
| Ratings (Part 30 (Rating & Review)) | Author and subject links anonymized. Aggregates kept |
| Historical location data (Part 15) | Deleted or anonymized under the location retention rule (Part 27 (Security & GDPR) §17). Period undecided |
| `SecurityAuditLog`, `DataAccessLog`, `AdminAuditLog` | **Kept.** They reference ids only and hold no contact values (Part 27 (Security & GDPR) §16: "Do not remove audit history simply because an account is deactivated") |

### Statutory Portuguese tax and transport records

Erasure does not remove records that a legal obligation requires the platform to keep. This addendum **does not state the periods or the legal basis**. Those are decisions for the privacy professional and the business (Part 27 (Security & GDPR) §28, questions 6, 7, 18 and 20).

| Record class | Owner | Rule |
|---|---|---|
| Ride and trip records | Part 13 | Kept. The Driver is referenced by `driverId`. Any driver name shown in history is replaced by a neutral label |
| Earnings, payout, settlement and invoice records, including the tax identifier where a tax document needs it | Parts 17, 18, 19, 20 | Kept for the statutory period. These modules **take their own snapshot when the record is written**, so nothing needs to be read back from the `Driver` row. The snapshot is held in restricted access, not in the operational `Driver` table |
| Cancellation and refund records | Part 21 | Kept as above |
| Audit logs | Part 24 (Admin), Part 27 (Security & GDPR) | Kept |

If a record still inside its retention period holds personal values, those values stay **inside that record**, in restricted storage, and are removed when the period ends (the Part 18 and 19 retention jobs). The `Driver` row is anonymized regardless. A Driver deactivated for cause who asks for erasure may be deferred or limited under the legal-claim exception (Part 27 (Security & GDPR) §14.3). That is a decision for the privacy professional (Q-DA-12).

## 4A.9 Integration Contracts, Events, Jobs and Routes

### `DriverAccountReader`

The internal read contract consumed by Part 9, Part 10, Part 13 and Part 14, and by Parts 6, 8, 15 and 19 where they need it.

```ts
interface DriverAccountState {
  driverId: string;
  userId: string | null;
  accountStatus: DriverAccountStatus;
  registrationStatus: DriverRegistrationStatus;
  statusSource: DriverStatusSource;
  statusReasonCode: DriverStatusReasonCode | null;
  statusChangedAt: Date;
  reverificationRequired: boolean;
  userAccountStatus: UserAccountStatus | null;   // re-read from Authentication
  accountGateOpen: boolean;                      // true only if BOTH statuses are ACTIVE. NOT eligibility
  version: number;
}

interface DriverAccountReader {
  resolveDriverId(userId: string): Promise<string | null>;
  getAccountState(driverId: string): Promise<DriverAccountState | null>;
  getAccountStates(driverIds: string[]): Promise<Map<string, DriverAccountState>>;  // batch, bounded
  assertCapability(driverId: string, operation: DriverOperation): Promise<void>;    // throws a DRIVER_ACCOUNT_* error
}
```

Rules:

1. `accountGateOpen` is deliberately not called `isEligible`, `isActive` or `canDrive`. It answers one question only (layers 1 and 2 of 4A.2). Part 9 remains the only source of eligibility.
2. **Fail closed.** If the account state cannot be read, the caller treats the Driver as not operational. It never defaults to open (Part 9: "If an eligibility calculation fails because required information is unavailable, the system must not treat the Driver as eligible").
3. `getAccountStates` serves dispatch discovery. A Redis cache `cache:driver:{driverId}` (Part 22 (System Architecture) §8.2) may serve it with a short TTL and is deleted after commit on every status change. **The cache is never authoritative.** Final validation before an offer is sent (Part 10 step 7), assignment confirmation (Part 13 §6.2) and starting a ride always read the database.
4. `assertCapability` implements the matrix in 4A.5.
5. A redundant `Driver` status check in the application is not a replacement for the backend check. Eligibility and account checks run on the backend, not only in the frontend (Part 10).

### Published events

Names are `lowercase.dotted`. Payloads carry ids and codes, never personal values and never free text. They are written to the transactional outbox in the same transaction as the change.

| Event | Emitted when | Payload |
|---|---|---|
| `driver.account.status.changed` | Any transition D1 to D16 | `driverId`, `userId?`, `fromStatus`, `toStatus`, `statusSource`, `statusReasonCode`, `actorUserId?`, `transitionCode`, `version`, `occurredAt`, `correlationId` |
| `driver.profile.updated` | A profile field changes (any class) | `driverId`, `changedFields[]` (names), `lockedFieldChange`, `reverificationRequired`, `source`, `version`, `occurredAt` |
| `driver.profile.change.requested`, `driver.profile.change.decided` | A correction request is filed or decided | `driverId`, `requestId`, `status`, `decidedByUserId?` |
| `driver.profile.reverified` | A reviewer clears `reverificationRequired` | `driverId`, `reviewerUserId` |
| `driver.registration.status.changed` | `registrationStatus` changes (new, see below) | `driverId`, `fromStatus`, `toStatus`, `occurredAt` |
| `driver.erasure.completed` | D16 finished | `driverId`, `privacyRequestId?` |

`driver.registration.status.changed` does not exist today. Part 9 lists "Driver registration completion or update" as a recalculation trigger, so the status change needs an event. It is listed for Phase 3.

### Consumers

| Event | Consumer | Reaction |
|---|---|---|
| `driver.account.status.changed` | Part 9 | Recalculate eligibility. Map: `PENDING_ACTIVATION` → `NOT_ELIGIBLE`. `SUSPENDED` → `TEMPORARILY_BLOCKED`. `DEACTIVATED`, `DELETED_ANONYMIZED` → `NOT_ELIGIBLE`. All with `DRIVER_ACCOUNT_INACTIVE`. Part 9 owns the final mapping |
| same | Part 10 and Part 14 | Idempotently remove `driver:availability:{driverId}` and `dispatch:driver-offer:{driverId}`. Expire open offers. Record the blocking reason (Part 10 task 14). Do **not** restore availability when the status becomes `ACTIVE`. The Driver goes online again through the normal process (Part 10 note) |
| same | Part 13 | An `IN_PROGRESS` ride is not cancelled or reassigned by the status change. A ride before `IN_PROGRESS` is released through authorized reassignment (Part 13 §6.5, ADR-005) |
| same | Part 6, Part 8, Part 15, Part 19, Notification, Rating | As in 4A.8 |
| `driver.profile.updated` | Part 5, Part 9, Part 12 | Re-verification, recalculation, IMT re-check |
| `user.status.changed`, `user.role.revoked`, `user.role.granted`, `user.anonymization.requested`, `user.anonymized`, `user.contact.changed` | This module | D2, D6 to D8, D13 to D16. Contact changes do not touch locked fields |
| `auth.invitation.accepted`, `.expired`, `.rejected`, `.revoked` | This module (`DRIVER_REGISTRATION` handler) | Link the `User` (accepted). Handling of expired, rejected and revoked invitations is open (Q-DA-13) |

Consumers de-duplicate on `eventId` and re-read state through `DriverAccountReader` instead of trusting the payload.

### Background jobs (BullMQ)

Jobs follow Part 33 (Background Jobs & Scheduler) §7 to §8: payloads carry ids, no personal data, idempotent, authoritative data re-read at run time. The names must be registered in the Part 33 (Background Jobs) specification.

| Job | Queue (proposed) | Trigger | Behaviour |
|---|---|---|---|
| `driver.data.anonymize` | `security-queue` | Event driven (from `user.anonymization.requested`) | Re-check blockers. If a `BLOCKING` one appeared, defer and report. Else run the routine. Idempotent on `anonymizedAt` |
| `driver.account.reconcile` | `maintenance-queue` | Repeatable, daily | Repair drift: (a) `DRIVER` bindings without a `Driver` are provisioned. (b) A `Driver` that disagrees with the cascade table in 4A.6 is corrected. (c) `DELETED_ANONYMIZED` Users whose Driver is not anonymized are queued. Emits a metric, never personal data |

### Routes

All routes are under `/api/v1` and use the `ApiResponse<T>` envelope. Admin routes need the permission shown and, for T2 permissions, a fresh step-up (Part 24 (Admin) spec §4).

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/drivers/me/account` | Driver | Own `DriverAccountState` (reason code, status, source) |
| GET | `/drivers/me/account/deactivation-preview` | Driver | Obligations for D9. No state change |
| POST | `/drivers/me/account/deactivate` | Driver + step-up `ACCOUNT_SECURITY_CHANGE` | D9. Body: `expectedVersion`. Idempotency-Key required |
| POST | `/drivers/me/account/reactivate` | Driver + step-up `ACCOUNT_SECURITY_CHANGE` | D11 |
| PATCH | `/drivers/me/profile` | Driver | Class F fields, and any field before submission |
| POST | `/drivers/me/profile-change-requests` | Driver | Locked-field correction (4A.7) |
| GET | `/drivers/me/profile-change-requests` | Driver | Own requests |
| GET | `/admin/drivers/:driverId/account` | `admin:driver:view` | State, reason code, source, `reverificationRequired`. Contacts masked |
| GET | `/admin/drivers/:driverId/account/history` | `admin:driver:view` | `DriverAccountStatusHistory` |
| POST | `/admin/drivers/:driverId/account/suspend` | `admin:driver:suspend` (T2) | D3. Body: `reasonCode`, `note?`, `expectedVersion` |
| POST | `/admin/drivers/:driverId/account/reactivate` | `admin:driver:reactivate` | D4, D5, D12 |
| POST | `/admin/drivers/:driverId/account/deactivate` | `admin:driver:deactivate` (proposed, T2) | D10 |
| GET | `/admin/driver-profile-change-requests` | `admin:driver:profile-correct` | Review queue |
| POST | `/admin/driver-profile-change-requests/:id/approve`, `/reject` | `admin:driver:profile-correct` | 4A.7 |
| POST | `/admin/drivers/:driverId/profile/reverified` | `admin:driver:profile-correct` | Clears `reverificationRequired` |

Operators and Fleet Managers have **no** route that changes `DriverAccountStatus` (4A.4). Their routes under Part 6 change associations only.

## 4A.10 Errors, Concurrency and Idempotency

| Code | HTTP | Meaning |
|---|---|---|
| `DRIVER_NOT_FOUND` | 404 | No `Driver` for this id or user |
| `DRIVER_ACCOUNT_STATUS_TRANSITION_INVALID` | 409 | Forbidden transition (4A.4) |
| `DRIVER_VERSION_CONFLICT` | 409 | Stale `expectedVersion` |
| `DRIVER_ACCOUNT_PENDING_ACTIVATION` | 403 | Operation needs an active account |
| `DRIVER_ACCOUNT_SUSPENDED` | 403 | As above, suspended |
| `DRIVER_ACCOUNT_DEACTIVATED` | 403 | As above, deactivated |
| `DRIVER_ACCOUNT_ANONYMIZED` | 410 | Terminal |
| `DRIVER_ACCOUNT_NOT_ACTIVE` | 409 | The account changed during an assignment or offer race |
| `DRIVER_USER_GATE_CLOSED` | 403 | The `User` is not `ACTIVE` (internal consumers) |
| `DRIVER_DEACTIVATION_BLOCKED` | 409 | A `BLOCKING` obligation exists. Details list the codes |
| `DRIVER_ERASURE_BLOCKED` | 409 | Same, for erasure |
| `DRIVER_STATUS_REASON_REQUIRED` | 422 | Reason code missing |
| `DRIVER_SELF_ACTION_FORBIDDEN` | 403 | Suspending or reactivating oneself |
| `DRIVER_REACTIVATION_NOT_ALLOWED` | 403 | Wrong `statusSource`, or `User` not `ACTIVE` |
| `DRIVER_PROFILE_FIELD_LOCKED` | 409 | Direct edit of a locked field |
| `DRIVER_PROFILE_CHANGE_REQUEST_PENDING` | 409 | An open correction request exists |
| `DRIVER_PROFILE_CHANGE_NOT_FOUND` | 404 | Unknown request |

**Concurrency.** Every transition compares and swaps on `Driver.version`. The write, the history row, the audit entry and the outbox event commit together or not at all. Deactivation and ride assignment serialize on the `Driver` row (4A.8).

**Idempotency.** State-changing routes accept an `Idempotency-Key`. A repeated transition to the status the Driver already holds, with the same `statusSource`, returns the current state and emits nothing. Consumers de-duplicate on `eventId`. Anonymization is idempotent on `anonymizedAt`.

**Audit.** Administrator transitions write an `AdminAuditLog` entry in the same transaction (Part 24 (Admin) spec §6). Driver and system transitions write the Security audit entry (Part 27 (Security & GDPR) §21). The history table is the module's own record. None of them stores contact values.

## 4A.11 Testing and Acceptance

- Every row of 4A.4 has a test for the allowed path, and each forbidden transition returns `DRIVER_ACCOUNT_STATUS_TRANSITION_INVALID`.
- A `User` suspended then reactivated restores a `USER_CASCADE` Driver and does not restore an `ADMIN` suspension.
- A Driver `SUSPENDED` by an administrator still signs in as a `CUSTOMER` and cannot go online.
- An `ACTIVE` Driver with expired documents stays `ACTIVE` and becomes ineligible in Part 9. No account status changed.
- Suspending an Operator or terminating an association does not change `DriverAccountStatus`.
- `ACTIVE` alone never yields `ELIGIBLE` and never lets a Driver receive an offer.
- Self-deactivation and administrator deactivation are refused with an active ride. A ride assigned concurrently makes exactly one of the two transactions win.
- A stale event does not overwrite a newer `User` status (re-read rule).
- Locked-field edits are refused after submission. An approved correction sets `reverificationRequired` and emits the event with names only.
- Anonymization is idempotent. After it, no personal value remains in `Driver`, revisions or change requests, and ride, earnings and audit rows still resolve.
- No event, log line or audit payload contains a name, NIF, licence number, address or contact.
- The account reader fails closed when the database or the cache cannot be read.

## 4A.12 Pending Business Decisions

| # | Question | Proposed default |
|---|---|---|
| Q-DA-1 | Is activation (D2) automatic once registration is complete, or does an administrator approve each Driver? | Automatic. Activation grants no ride capability, because Part 9 decides eligibility |
| Q-DA-2 | What moves `REGISTRATION_SUBMITTED` to `REGISTRATION_COMPLETED`, and who? | **Resolved by ADR-008:** manual approval by an Admin reviewer holding `admin:driver:registration-review`. Still open: the status after a rejection or a request for more information |
| Q-DA-3 | What happens to a ride in progress when the Driver is suspended? (Part 13 open question 13) | **Resolved by ADR-005:** an `IN_PROGRESS` ride completes and is never cancelled or reassigned automatically. A ride before `IN_PROGRESS` is released through Part 13's authorized reassignment (Part 13 §6.5) |
| Q-DA-4 | Severity of payout obligations at deactivation and erasure, and whether the payout destination may change after deactivation | As in 4A.8: in-flight payout blocks, earned money continues, destination change only for `ACTIVE` |
| Q-DA-5 | Reaction of Parts 6 and 8 to Driver deactivation | Association and assignment kept, Operator notified |
| Q-DA-6 | What `fleet:driver:update` may change | Association-scoped data only, never regulatory fields |
| Q-DA-7 | Does reactivation after a safety or fraud suspension need a second approver (maker-checker)? | Single administrator for now. Add an approval action type if the business requires it |
| Q-DA-8 | Can a `SUSPENDED` or `DEACTIVATED` Driver contact support, and by which channel? | `SUSPENDED` yes in-app. `DEACTIVATED` off-platform |
| Q-DA-9 | Review SLA and the authority that approves locked-field corrections | `admin:driver:profile-correct`, with a reason code |
| Q-DA-10 | Does the platform need a separate customer-facing display name? Is photo moderation needed? | No display name for now. No moderation |
| Q-DA-11 | Retention class of contract documents and association history after erasure | Kept, restricted, until the retention policy decides |
| Q-DA-12 | Erasure request from a Driver deactivated for cause | Privacy professional decides case by case |
| Q-DA-13 | Handling of an expired, rejected or revoked invitation whose `Driver` row never received a `User` | Remove the unused row if it has no business data. Otherwise `DEACTIVATED`, `SYSTEM`. **ADR-002 fixes the model:** `Driver.userId` is nullable and unique. The cleanup rule itself stays open |
| Q-DA-14 | Cooling-off or review before self-reactivation after a long deactivation | None |

## 4A.13 Cross-Document Alignment Items (Phase 3)

These items were found while inspecting the documents.

**Status (ADR-009).** The addendum is accepted and the 14 items were applied in Phase 4. Each affected document carries a note marked "ADR-009". Item 14 (event naming) is settled by ADR-004. Route prefixes (`/admin/...` versus `/api/v1/admin/...`) remain open (ISSUE-043).

| # | Document | Item |
|---|---|---|
| 1 | Part 23 (Authentication) | §1.3, §1.4 item 7 and §3.3 say the Driver account status is "not yet owned". Point them here. The `DRIVER` `RoleProfileProvisioner` creates `PENDING_ACTIVATION`. An invited Driver can exist before the `User` does, so `Driver.userId` must be nullable and unique when present. Register a Driver `ErasureBlockerProvider`. Part 4 has no status for expired or revoked invitations (Part 23 (Authentication) §1.4 item 3) |
| 2 | Part 24 (Admin & Super Admin) | `admin:driver:suspend` and `admin:driver:reactivate` are marked "active only once Driver account status exists". They are now defined. Add `admin:driver:deactivate`, `admin:driver:profile-correct`. The events `driver.account.suspended` and `.reactivated` in §6 become `driver.account.status.changed`. Decide whether reactivation after a safety suspension needs an approval action type (Q-DA-7). Add the permissions to the right role templates (`DRIVER_VERIFIER` for profile correction) |
| 3 | Part 9 | Replace "Driver account status" with a read through `DriverAccountReader`. Consider splitting `DRIVER_ACCOUNT_INACTIVE` into driver and user causes, and add `PROFILE_REVERIFICATION_REQUIRED`. Confirm the status mapping in 4A.9. Online availability is not a Part 9 input (Part 14 §7 filters it), so the "composite" in the original brief belongs partly to Part 14 |
| 4 | Part 10 | Add `driver.account.status.changed` as a trigger next to the eligibility trigger. Part 14 uses the event name `driver.eligibility.changed`. Confirm which module emits it (Part 9) |
| 5 | Part 13, Part 14, Part 15 | Fix the meaning of `driverId` as `Driver.id` (4A.6). Replace "Driver account is active" (Part 13 §6.2 and §7.2) and "active Driver account" (Part 14 §7) with `DriverAccountReader`. Define "active ride" for the obligation provider. Answer Part 13 open question 13 (Q-DA-3). Implement `DriverObligationProvider` |
| 6 | Part 6 | State that the Operator's and Fleet Manager's authority covers the association only (4A.4). Define the consumer for Driver deactivation. Part 6 §"Driver-Initiated Association" must not activate for a Driver whose account is not `ACTIVE` or `PENDING_ACTIVATION` |
| 7 | Part 4 (this file) | Define the `REGISTRATION_SUBMITTED` to `REGISTRATION_COMPLETED` trigger (Q-DA-2). Add the `driver.registration.status.changed` event. Part 4 lists phone and email as profile fields while Authentication owns contacts, so the Driver should read them rather than store a second copy |
| 8 | Part 5, Part 12 | Consume `driver.profile.updated` for re-verification. Document file handling at erasure. Part 12 re-check of a changed IMT number |
| 9 | Part 19, Part 20 | Provide the obligation provider. Confirm payout continuity after deactivation and the payout-destination rule. Part 19 Q18 ("What happens when a Driver or Operator is suspended or deactivated?") is partly answered here |
| 10 | Part 27 (Security & GDPR) | The Driver data category in §16, the retention periods and lawful basis (§28 questions 6, 7, 11, 18, 20). Register the `driver.data.anonymize` job. §21 audit fields for Driver status changes |
| 11 | Part 33 (Background Jobs) | Register `driver.data.anonymize` and `driver.account.reconcile` |
| 12 | Part 28 (Notification), Part 31 (Support), Part 30 (Rating) | Message templates for suspension, reactivation and deactivation. Part 31 (Support) appeal path (Q-DA-8). A rating dispute never changes status (already stated by Part 30 (Rating & Review)) |
| 13 | Roadmap, Checklist | The Roadmap's "Driver account lifecycle" and the Checklist items "Implement Driver account status" and "Check Driver account status" are now specified here |
| 14 | All | Event naming style and route prefixes (`/admin/...` versus `/api/v1/admin/...`) still differ between documents. This addendum follows the Part 23 (Authentication), Part 26 (Customer) and Part 24 (Admin) specifications |

**Expected result of this addendum.** Drivers have an account status that is separate from both registration progress and ride eligibility. Every change of that status has a named actor, preconditions and side effects. The `User` gate stays the master gate without erasing Driver history, a Driver suspension never blocks the same person from acting as a customer, and Parts 9, 10, 13 and 14 read one contract instead of guessing.

## 4A.14 ADR Alignment (Phase 4)

| Decision | Effect on this document |
| --- | --- |
| ADR-002 | `driverId` is `Driver.id`. `Driver.userId` is nullable until the invitation is accepted, and unique when set |
| ADR-004 | Events follow the Platform Event Catalogue. `driver.account.status.changed` is the only Driver account event |
| ADR-005 | Suspension never cancels an `IN_PROGRESS` ride (capability matrix and Q-DA-3) |
| ADR-008 | Registration completion is a manual Admin approval ("Completing a Registration") |
| ADR-009 | The addendum is accepted. Admin permissions `admin:driver:deactivate`, `admin:driver:profile-correct` and `admin:driver:registration-review` exist in the Admin catalogue |
| ADR-014 | A Driver has at most one active Operator association and one active Vehicle assignment in Release 1 (Parts 6 and 8) |
