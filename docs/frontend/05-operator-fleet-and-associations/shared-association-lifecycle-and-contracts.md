# Shared: Association Lifecycle and Contracts

## 1. Status machine

```text
Operator invite:
  INVITED -> PENDING_ACCEPTANCE -> PENDING_REVIEW -> ACTIVE

Driver request:
  PENDING_REVIEW -> PENDING_ACCEPTANCE -> ACTIVE

Active:
  ACTIVE -> SUSPENDED -> ACTIVE
  ACTIVE/SUSPENDED -> TERMINATION_REQUESTED -> TERMINATED
  ACTIVE/SUSPENDED -> TERMINATED (confirmation disabled)

Closed:
  REJECTED, TERMINATED
```

`INVITED` is transient: the API moves it to `PENDING_ACCEPTANCE` once the in-app notification is
stored.

## 2. Status meaning

| Status | Meaning | Driver action | Operator action |
|---|---|---|---|
| `INVITED` | Invitation created, notification pending | — | View/cancel |
| `PENDING_ACCEPTANCE` | Waiting for Driver consent | Accept/reject | View/update contract/cancel |
| `PENDING_REVIEW` | Waiting for Operator | View | Confirm/reject/update contract |
| `ACTIVE` | Operational | Request termination | Suspend/request termination |
| `SUSPENDED` | Temporarily disabled | Request termination | Reinstate/request termination |
| `TERMINATION_REQUESTED` | One party asked to end it | Confirm/decline if Operator asked | Confirm/decline if Driver asked |
| `REJECTED` | Closed | — | — |
| `TERMINATED` | Closed | — | — |

`PENDING` is a legacy value. New code never writes it. A legacy Operator-initiated row may still be
accepted.

## 3. Creating an association

### Operator invitation

`POST /api/v1/operator/associations` with `DRIVER_INVITE`.

- Requires an `APPROVED` Operator, an IMT licence number and a non-expired licence.
- Driver must not be suspended.
- Driver must have no live association and no open request with this Operator.
- Created `INVITED`, then `PENDING_ACCEPTANCE` after notification storage.
- Contract fields are optional at invite.

### Driver request

`POST /api/v1/drivers/me/associations` with `ALLOW_DRIVER_INITIATED_ASSOCIATION=true`.

- Requires an approved, licensed Operator.
- Created `PENDING_REVIEW` with `contractStatus: NOT_PROVIDED`.
- The Operator then prepares the contract and confirms; the Driver accepts.

## 4. Activation rules

An association becomes `ACTIVE` only when all are true:

1. Operator is `APPROVED`.
2. Operator has `imtLicenceNumber`.
3. Operator `licenceExpiresAt` is in the future.
4. Driver consent (`driverConsentAt`) is set.
5. Operator approval (`operatorApprovedAt`) is set.
6. Contract is complete when contract-on-activation is required (default true).
7. No other live association for the Driver.

The activation path can be:

- Operator invite: Driver accepts -> `PENDING_REVIEW`; Operator confirms -> `ACTIVE`.
- Driver request: Operator confirms -> `PENDING_ACCEPTANCE`; Driver accepts -> `ACTIVE`.

If the server has `ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION=false`, the contract check is skipped.
The default is true.

## 5. Contract shape

```json
{
  "type": "SERVICE_PROVISION",
  "reference": "CT-2026-001",
  "startDate": "2026-12-01T00:00:00.000Z",
  "endDate": null,
  "documentUrl": "https://files.example.com/association-contracts/contract.pdf",
  "status": "SIGNED",
  "signedAt": "2026-12-06T09:55:00.000Z",
  "version": 1
}
```

### Contract type

`EMPLOYMENT`, `SERVICE_PROVISION`, `PARTNERSHIP`, `OTHER`.

### Contract status

`NOT_PROVIDED`, `DRAFT`, `PENDING_SIGNATURE`, `SIGNED`, `ACTIVE`, `EXPIRED`, `TERMINATED`.

### Complete for activation

| Field | Required |
|---|---|
| `type` | Yes |
| `reference` | Yes |
| `startDate` | Yes |
| `documentUrl` | Yes; from `association-contracts` upload |
| `status` | `SIGNED` |
| `signedAt` | Yes; set automatically when omitted with `SIGNED` |
| `endDate` | Optional; if set, after start |

A signed contract without a reference is `400 ASSOCIATION_CONTRACT_INVALID`.

## 6. Contract updates

`PATCH /api/v1/operator/associations/:id/contract`

- Editable only in `INVITED`, `PENDING_ACCEPTANCE`, `PENDING_REVIEW`.
- Any subset of fields; at least one contract field.
- Every update increments `contractVersion`.
- If the Driver had consented, the consent is cleared and status becomes `PENDING_ACCEPTANCE`.
- The Driver is notified to accept again.
- Once `ACTIVE`, the contract cannot be edited.

## 7. Suspension and reinstatement

| Action | From -> to | Effects |
|---|---|---|
| Operator suspend | `ACTIVE` -> `SUSPENDED` | Driver offline, reason stored, history |
| Admin force-suspend | `ACTIVE` -> `SUSPENDED` | Driver offline, `forcedBy: ADMIN` |
| Operator reinstate | `SUSPENDED` -> `ACTIVE` (or previous `TERMINATION_REQUESTED`) | Rechecks licence; Driver not auto-online |
| Admin terminate | live -> `TERMINATED` | Driver offline, both notified |

Suspending or terminating also **terminates the Driver's live Vehicle assignment** with that
Operator, in the same transaction. The Driver and the Vehicle are free straight away, and the
assignment history records why. Reinstating does not bring the assignment back: the Operator creates
a new one. A `TERMINATION_REQUESTED` association keeps its assignment until the termination is
confirmed.

## 8. Termination

- Request: `ACTIVE` or `SUSPENDED` -> `TERMINATION_REQUESTED` (default) or `TERMINATED` if
  confirmation is disabled.
- Confirm: counterparty only -> `TERMINATED`.
- Decline: counterparty only -> `ACTIVE`, or `SUSPENDED` if that was the previous state.
- Requester cannot confirm/decline its own request (`403`).
- Admin can force-terminate from any live status.

## 9. `operatorOperational`

`operatorOperational` is not the same as `association.status`.

False when:

- Operator status is not `APPROVED`;
- `imtLicenceNumber` is missing;
- `licenceExpiresAt` is in the past.

When no expiry is stored, the result depends on
`REQUIRE_OPERATOR_LICENCE_EXPIRY_FOR_DISPATCH`; activation always requires a future date.

A stored `ACTIVE` association with `operatorOperational: false` is not usable for dispatch.

## 10. Eligibility coupling

Association changes trigger eligibility re-evaluation. A Driver with:

- no association -> `OPERATOR_ASSOCIATION_MISSING`
- pending -> `_PENDING`
- suspended -> `_SUSPENDED`
- terminated -> `_TERMINATED`
- approved Operator expired -> `OPERATOR_LICENCE_EXPIRED`
- missing expiry -> `OPERATOR_LICENCE_EXPIRY_MISSING`

A `REJECTED`/`TERMINATED` association frees the Driver for a new one. A `SUSPENDED` one still
reserves the Driver.

## 11. UI rules

1. Only `ACTIVE` + `operatorOperational` is operationally usable.
2. Show contract version and status.
3. Hide actions not allowed by the current status.
4. After a contract change, the Driver must accept again.
5. Do not show "Confirm" to the Driver; do not show "Accept" to the Operator.
6. Fleet Managers are added by invitation from the Operator owner
   ([lifecycle](fleet-manager-panel-rbac-and-associations.md#8-fleet-manager-lifecycle)).
