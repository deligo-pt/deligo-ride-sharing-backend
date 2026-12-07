# Part 6 — Driver–Operator Association Workflows

This page explains every workflow a frontend must support, in the order the screens should use
them. Endpoint details and payloads are in [03 — API Endpoints](./03-API-ENDPOINTS.md).

---

## 0. Status map

```text
Operator/FM invite
      │
      ▼
   INVITED ──notification stored──► PENDING_ACCEPTANCE
                                          │
                        Driver accepts    │        Driver rejects
                                          ▼             │
                                    PENDING_REVIEW      ▼
                                          │          REJECTED
                  Operator confirms       │
                                          ▼
                                        ACTIVE
                                       ╱      ╲
                              suspend ▼        ▼ termination request
                                 SUSPENDED   TERMINATION_REQUESTED
                                     │             │
                        reinstate    │             │ counterparty confirms
                                     ▼             ▼
                                  ACTIVE       TERMINATED
                                                ▲
                              counterparty declines
                                     │
                                     └──► previous status
```

Driver-initiated flow:

```text
Driver request ──► PENDING_REVIEW ──Operator adds contract + approves──► PENDING_ACCEPTANCE
                                                                              │
                                                              Driver accepts  │
                                                                              ▼
                                                                            ACTIVE
```

---

## 1. Operator / Fleet Manager invites a Driver

**Prerequisite — licence readiness.** The Operator must be `APPROVED` and have an IMT licence
number with a **future** `licenceExpiresAt`. Save the IMT licence number in Operator onboarding
(`PATCH /operator/onboarding/business`); the dates themselves are **not** accepted by onboarding
(that route ignores `licenceIssuedAt` / `licenceExpiresAt`, matching the dev KYC rule). Record them
with `PATCH /operator/licence` — available during onboarding and after approval, and the only
onboarding-related route that keeps working once the profile is locked. A future expiry is required
before submitting onboarding. Without a future date, invitations may be created but activation is
refused (`OPERATOR_LICENCE_EXPIRY_MISSING` / `OPERATOR_LICENCE_EXPIRED`).

**Who:** `TVDE_OPERATOR` owner, or a `FLEET_MANAGER` with `DRIVER_INVITE`.

1. Open the Operator's Driver list:
   `GET /operator/drivers?search=…`.
   Use `availableForInvitation` to hide/disable Drivers who already have a live association or an
   open request with this Operator.
2. Upload the contract document first if one is required:
   `POST /upload` with `folder=association-contracts`.
3. Send the invitation:
   `POST /operator/associations` with `driverProfileId`, contract fields and an optional message.
4. The API checks:
   - the Operator is `APPROVED` and has an IMT licence number;
   - the Driver exists, is not suspended and has no live association;
   - there is no other open request with this Operator;
   - the contract data is consistent (dates, signed reference).
5. The record is created as `INVITED`. Once the in-app notification is stored it becomes
   `PENDING_ACCEPTANCE`, and the Driver receives the invitation.
6. The response contains the association and its history. Show `PENDING_ACCEPTANCE` as
   "Awaiting Driver".
7. The Operator can still **cancel** the invitation while it is `INVITED`/`PENDING_ACCEPTANCE`
   with `PATCH /operator/associations/:id/reject`; the Driver is notified and a new invitation can
   be sent later.

**If the Operator has no licence expiry date**, the invitation can still be created, but activation
will fail until the Operator onboarding profile has a future `licenceExpiresAt`.

---

## 2. Driver accepts or rejects an invitation

**Who:** the invited `DRIVER`.

1. `GET /drivers/me/associations` (or the notification's `associationId`).
2. Review `contract`, `operator` and `operatorOperational`.
3. Accept:
   `PATCH /drivers/me/associations/:id/accept` with `{ "consent": true }`.
   - The contract must be complete when `ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION=true`.
   - The Operator must be approved with a future licence.
   - Result: `PENDING_REVIEW` (Operator-initiated) or `ACTIVE` (Driver-initiated request already
     approved by the Operator).
4. Or reject:
   `PATCH /drivers/me/associations/:id/reject` with an optional reason.
   - Result: `REJECTED`; a new invitation can be sent later.

The Driver's consent timestamp (`driverConsentAt`) is recorded and shown in `consent`.

---

## 3. Operator reviews and confirms

**Who:** `TVDE_OPERATOR` owner, or a Fleet Manager with `ASSOCIATION_REVIEW`.

1. Open the association from `GET /operator/associations?status=PENDING_REVIEW`.
2. Review the Driver's KYC status and the contract. Fix the contract if needed:
   `PATCH /operator/associations/:id/contract`.
   - If the Driver had already consented, changing the contract resets consent, returns the record
     to `PENDING_ACCEPTANCE`, increments `contractVersion`, and asks the Driver to accept again.
3. Confirm:
   `PATCH /operator/associations/:id/confirm`.
   - Operator-initiated, Driver consented → `ACTIVE`.
   - Driver-initiated, no Driver consent yet → `PENDING_ACCEPTANCE` with `operatorApprovedAt` set;
     the Driver must accept the final contract. This preserves explicit consent.
4. Or reject with a required reason → `REJECTED`.
5. Activation re-validates:
   - Operator `APPROVED`, IMT licence number present, `licenceExpiresAt` in the future;
   - Driver consent present;
   - contract complete and signed (when the flag is on);
   - no other live association for the Driver.

---

## 4. Driver-initiated request (optional feature)

**Enabled by:** `ALLOW_DRIVER_INITIATED_ASSOCIATION=true`. Disabled by default.

**Who:** `DRIVER`.

1. `GET /drivers/me/available-operators` — only approved Operators with a future licence.
2. `POST /drivers/me/associations` with `{ "operatorId": "…", "message": "…" }`.
3. The record is `PENDING_REVIEW`, `initiatedBy = DRIVER`, and the Operator is notified.
4. The Operator prepares the contract and approves:
   `PATCH /operator/associations/:id/contract` then
   `PATCH /operator/associations/:id/confirm`.
5. The Driver accepts the final contract:
   `PATCH /drivers/me/associations/:id/accept` with `{ "consent": true }` → `ACTIVE`.

If the feature is disabled, `POST /drivers/me/associations` answers
`403 DRIVER_INITIATION_DISABLED`. The Driver UI should then show "Wait for an Operator invitation".

---

## 5. Suspension

**Who:** Operator owner or Fleet Manager with `ASSOCIATION_SUSPEND`.

1. `PATCH /operator/associations/:id/suspend` with a required reason.
2. `ACTIVE` → `SUSPENDED`; `previousStatus = ACTIVE`.
3. The Driver is immediately switched offline.
4. Dispatch eligibility returns `OPERATOR_ASSOCIATION_SUSPENDED`; the Driver cannot go online or
   accept rides.
5. The Driver's account, profile, vehicle and history are untouched.

Reinstate with `PATCH /operator/associations/:id/reinstate` (permission
`ASSOCIATION_REINSTATE`). The Operator's licence is re-validated; the Driver is not automatically
put online and must go online again.

An administrator can force-suspend an `ACTIVE` association for compliance.

---

## 6. Termination

Termination is a request + confirmation when
`ASSOCIATION_TERMINATION_REQUIRES_CONFIRMATION=true` (the default).

### 6.1 Driver initiates

1. `PATCH /drivers/me/associations/:id/termination-request` with a required reason.
2. Status → `TERMINATION_REQUESTED`, `requestedByParty = DRIVER`.
3. The Operator is notified and can:
   - confirm: `PATCH /operator/associations/:id/termination-confirm` → `TERMINATED`;
   - decline: `PATCH /operator/associations/:id/termination-decline` → previous status.
4. A `TERMINATION_REQUESTED` association is still operationally valid (the Driver may still work)
   until it is terminated.

### 6.2 Operator initiates

1. `PATCH /operator/associations/:id/termination-request` (permission `ASSOCIATION_TERMINATE`).
2. Status → `TERMINATION_REQUESTED`, `requestedByParty = OPERATOR`.
3. The Driver is notified and confirms/declines from the Driver panel.
4. On confirmation → `TERMINATED`; the Driver is switched offline.

### 6.3 Direct termination (flag off)

If `ASSOCIATION_TERMINATION_REQUIRES_CONFIRMATION=false`, the requesting party terminates
immediately and the counterparty is notified. An administrator can always force-terminate.

### 6.4 What termination does not do

- It does not delete the Driver's `User` account or `DriverProfile`.
- It does not delete the association row or its history.
- It does not terminate or delete the Driver's vehicle assignment. The assignment is a separate
  record; dispatch eligibility fails because there is no active association.

After termination, the Driver can be invited again; a new association record is created and the
previous one remains in history.

---

## 7. Operator validity and ride eligibility

`operatorOperational` is computed from the Operator's current state:

- `true` only when the Operator is `APPROVED`, has an IMT licence number, and its licence expiry is
  in the future (or missing only where the platform does not require the date).
- `false` when the Operator is suspended, deactivated, rejected, unapproved, has no IMT licence
  number, or the licence is expired/missing.

The same rules are enforced by `GET /drivers/me/eligibility`:

- `OPERATOR_NOT_APPROVED`
- `OPERATOR_SUSPENDED`
- `OPERATOR_LICENCE_MISSING`
- `OPERATOR_LICENCE_EXPIRED`
- `OPERATOR_LICENCE_EXPIRY_MISSING` (when the platform requires the date)

A `TERMINATION_REQUESTED` association is still operational until confirmed, so it does not add a
blocking reason; the API returns `OPERATOR_ASSOCIATION_TERMINATION_REQUESTED` in `warnings`.

Association status is **not** changed automatically when an Operator is suspended or a licence
expires. The Driver-eligibility service, however, blocks dispatch with:

- `OPERATOR_SUSPENDED`
- `OPERATOR_NOT_APPROVED`
- `OPERATOR_LICENCE_EXPIRED`
- `OPERATOR_LICENCE_EXPIRY_MISSING` (when required)

Frontends should show the association as "Active" (contractual state) but display an operational
warning when `operatorOperational` is `false` or when the eligibility endpoint reports an Operator
reason.

An `ACTIVE` association alone does not make a Driver eligible: KYC approval, valid documents, a
compliant vehicle and an active vehicle assignment are also required.

---

## 8. Contract editing and consent

- The contract belongs to the association, not to the Operator's onboarding profile.
- It can be edited only while the association is `INVITED`, `PENDING_ACCEPTANCE` or
  `PENDING_REVIEW`.
- After the Driver consents, any contract change:
  1. increments `contractVersion`;
  2. clears `driverConsentAt`;
  3. returns the association to `PENDING_ACCEPTANCE`;
  4. notifies the Driver to accept again.
- Once `ACTIVE`, the contract is frozen. To change it, terminate the association and create a new
  one; history is preserved.
- A `SIGNED` contract always has a reference and signing time, enforced by the database.

---

## 9. Fleet Manager permission flow

1. The Operator owner opens `/operator/members`.
2. Grants only the permissions the manager needs:
   `PATCH /operator/members/:memberId/permissions`.
3. The Fleet Manager can then perform only those actions, only for that Operator.
4. Removing a permission takes effect on the next request; no re-login is required.
5. The owner always keeps full control and receives association notifications.

A Fleet Manager cannot:
- act for another Operator (IDs answer `404`);
- approve without `ASSOCIATION_REVIEW`;
- terminate without `ASSOCIATION_TERMINATE`;
- confirm a termination without `ASSOCIATION_TERMINATION_CONFIRM`;
- manage members or permissions (owner only).

---

## 10. Admin oversight

Admins can list and inspect any association and its full history, force-suspend an `ACTIVE`
association, or force-terminate a live one. Admins cannot approve or confirm an association on the
Operator's behalf, preserving the rule that the Operator retains control of its fleet.
