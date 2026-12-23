# Part 6 — Driver-Operator Association Workflow

> Derived from `src/modules/association/*`, `prisma/schema/assignments.prisma`,
> `prisma/schema/association-contracts.prisma`.

## Purpose & Scope

Connect a Driver to an approved TVDE Operator through a controlled, auditable association with
explicit Driver consent, contractual information, approval status, and a complete append-only
history. An `ACTIVE` association is necessary — but not sufficient — for ride eligibility.

## Actors & Roles

| Actor | Role |
|---|---|
| `TVDE_OPERATOR` (owner) | Invites Drivers, reviews/confirms, manages contracts, suspends/terminates. |
| `FLEET_MANAGER` | Same actions within Operator scope + granted permissions. |
| `DRIVER` | Accepts/rejects invitations, requests associations (if enabled), requests termination. |
| `ADMIN` / `SUPER_ADMIN` | Oversight: list, inspect, force-suspend, force-terminate (never approve/confirm). |

## Preconditions

- Operator is `APPROVED` with a valid IMT licence (enforced before activation).
- Driver has a `DriverProfile`.
- `ALLOW_DRIVER_INITIATED_ASSOCIATION` (default off) gates driver-initiated requests;
  `ASSOCIATION_TERMINATION_REQUIRES_CONFIRMATION` gates termination;
  `ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION` gates contract-before-activation.

## Step-by-Step Flow

### Operator / Fleet-Manager initiated (`/operator/associations`)

```
POST /operator/associations                → invite Driver (requires DRIVER_INVITE permission)
    create DriverOperatorAssociation (INVITED → PENDING_ACCEPTANCE) + notify Driver
PATCH /operator/associations/:id/contract  → attach/update contract (type, ref, dates, document)
    (contract change before activation resets driver consent → PENDING_ACCEPTANCE)
PATCH /drivers/me/associations/:id/accept  → Driver consents (driverConsentAt) → PENDING_REVIEW
PATCH /operator/associations/:id/confirm   → Operator reviews/confirms (ASSOCIATION_REVIEW perm)
    validates operator approval + licence validity → ACTIVE (activatedAt, operatorApprovedAt)
```

### Driver initiated (`/drivers/me/associations`)

```
GET  /drivers/me/available-operators       → approved operators (valid licence)
POST /drivers/me/associations              → request association (PENDING_REVIEW)
    operator notified → operator confirms (same /confirm) → ACTIVE
```

### Lifecycle management

```
PATCH /operator/associations/:id/suspend   → SUSPENDED (suspensionReason)
PATCH /operator/associations/:id/reinstate → restore previousStatus
PATCH .../termination-request (driver+operator) → TERMINATION_REQUESTED (party + reason)
PATCH .../termination-confirm  → other party confirms → TERMINATED
PATCH .../termination-decline  → other party declines → restore previousStatus
PATCH /associations/:id/suspend (admin)    → force-suspend
PATCH /associations/:id/terminate (admin)  → force-terminate
```

## State Transitions

`INVITED → PENDING_ACCEPTANCE → PENDING_REVIEW → ACTIVE` · `REJECTED`, `SUSPENDED` (restorable),
`TERMINATION_REQUESTED` (operationally valid until confirmed), `TERMINATED`.

Invariants (partial unique indexes): a Driver has at most **one** live association
(`ACTIVE`/`SUSPENDED`/`TERMINATION_REQUESTED`) and at most one open request per Operator.

## Side Effects / Hooks / Redis & Audit

- **History:** every transition appends a `DriverOperatorAssociationHistory` row (action,
  from/to status, actor, actorRole snapshot, reason, metadata) in the same transaction.
- **Eligibility recalc:** each transition calls `observeDriverByProfileId(..., 'ASSOCIATION_CHANGE')`;
  contract changes fire `'CONTRACT_CHANGE'`.
- **Offline on close:** suspension/termination flips the Driver offline and clears Redis
  availability via the eligibility engine.
- **Notifications:** invitation, request, acceptance, termination notifications are sent in-app.

## Failure & Edge-Case Handling

- Duplicate live association or open request → `409 ASSOCIATION_DUPLICATE`.
- A Driver must consent (`consent: true`) before acceptance; suspended/deleted/non-Driver accounts
  cannot act.
- Activation requires an `APPROVED` Operator with a valid (non-expired) licence; otherwise it is
  refused.
- Terminating an association never deletes the Driver account or historical records.

## Key API Endpoints

| Method | Path | Role |
|---|---|---|
| GET | `/api/v1/drivers/me/available-operators`, `/drivers/me/associations`, `/:id` | DRIVER |
| POST/PATCH | `/api/v1/drivers/me/associations`, `/:id/accept`, `/:id/reject`, `/:id/termination-*` | DRIVER |
| GET/POST/PATCH | `/api/v1/operator/drivers`, `/operator/associations`, `/:id/*` | TVDE_OPERATOR, FLEET_MANAGER |
| GET/PATCH | `/api/v1/operator/members`, `/members/:id/permissions` | TVDE_OPERATOR |
| GET/PATCH | `/api/v1/associations/`, `/:id`, `/:id/suspend`, `/:id/terminate` | ADMIN |
