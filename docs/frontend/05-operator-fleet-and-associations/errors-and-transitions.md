# Operator, Fleet and Association: Errors and Transitions

## 1. HTTP status map

| Status | Meaning |
|---|---|
| `400` | Business rule or invalid transition |
| `401` | Missing/invalid/expired token or revoked session |
| `403` | Wrong role, no active membership, missing permission, owner-only route, feature disabled |
| `404` | Resource missing or outside the Operator scope |
| `409` | Duplicate, invalid state, missing consent/contract, Operator not eligible |
| `422` | Zod validation failure |
| `429` | Rate limited |

## 2. Association domain codes

| Code | Status | Cause |
|---|---|---|
| `ASSOCIATION_INVALID_STATE` | `409` | Action not allowed from the current status |
| `ASSOCIATION_DUPLICATE` | `409` | Live association or open request exists |
| `ASSOCIATION_CONSENT_REQUIRED` | `409` | Operator confirmed before Driver consent |
| `ASSOCIATION_CONTRACT_REQUIRED` | `400` | Activation with incomplete contract (when required) |
| `ASSOCIATION_CONTRACT_INVALID` | `400` | Signed contract without reference; end date not after start |
| `DRIVER_NOT_ELIGIBLE` | `409` | Driver suspended/deleted |
| `OPERATOR_NOT_ELIGIBLE` | `409` | Operator not approved |
| `OPERATOR_LICENCE_MISSING` | `409` | No IMT licence number |
| `OPERATOR_LICENCE_EXPIRED` | `409` | Licence expiry in the past |
| `OPERATOR_LICENCE_EXPIRY_MISSING` | `409` | Activation without a future expiry |
| `DRIVER_INITIATION_DISABLED` | `403` | Driver request flag off |
| `FORBIDDEN` | `403` | Wrong role/permission; requester confirms own termination |
| `NOT_FOUND` | `404` | Association/Driver/Operator/member missing or outside scope |
| `VALIDATION_ERROR` | `422` | Field validation |

## 3. Transition error table

| Attempt | Allowed from | Error if wrong |
|---|---|---|
| Driver accept | `INVITED`, `PENDING_ACCEPTANCE`, legacy `PENDING` (Operator-initiated) | `409 ASSOCIATION_INVALID_STATE` |
| Driver reject | `INVITED`, `PENDING_ACCEPTANCE`, legacy `PENDING` | `409 ASSOCIATION_INVALID_STATE` |
| Operator confirm | `PENDING_REVIEW` | `409 ASSOCIATION_INVALID_STATE` |
| Operator reject/cancel | `INVITED`, `PENDING_ACCEPTANCE`, `PENDING_REVIEW` | `409 ASSOCIATION_INVALID_STATE` |
| Contract update | `INVITED`, `PENDING_ACCEPTANCE`, `PENDING_REVIEW` | `409 ASSOCIATION_INVALID_STATE` |
| Suspend | `ACTIVE` | `409 ASSOCIATION_INVALID_STATE` |
| Reinstate | `SUSPENDED` | `409 ASSOCIATION_INVALID_STATE` |
| Termination request | `ACTIVE`, `SUSPENDED` | `409 ASSOCIATION_INVALID_STATE` |
| Termination confirm/decline | `TERMINATION_REQUESTED` | `409 ASSOCIATION_INVALID_STATE` |
| Admin suspend | `ACTIVE` | `409 ASSOCIATION_INVALID_STATE` |
| Admin terminate | `ACTIVE`, `SUSPENDED`, `TERMINATION_REQUESTED` | `409 ASSOCIATION_INVALID_STATE` |

## 4. Contract errors

| Status | Code/message | Cause |
|---|---|---|
| `400` | `ASSOCIATION_CONTRACT_INVALID` | `contractStatus: SIGNED` without reference |
| `400` | `ASSOCIATION_CONTRACT_INVALID` | `contractEndDate` not after start |
| `400` | `ASSOCIATION_CONTRACT_REQUIRED` | Activation with missing type/reference/start/document/status/signedAt |
| `422` | `VALIDATION_ERROR` | Bad date, missing required field, bad URL, >1000-char reason |
| `409` | `ASSOCIATION_INVALID_STATE` | Contract edit after `ACTIVE` |

## 5. Member errors

| Status | Code/message | Cause |
|---|---|---|
| `403` | `FORBIDDEN` | Fleet Manager calls owner-only member route |
| `404` | `NOT_FOUND` | Member not under this Operator |
| `400` | `BAD_REQUEST` | Permissions for a `REMOVED` member |
| `422` | `VALIDATION_ERROR` | Duplicate/unknown permission, more than 22 entries |
| `401` | `UNAUTHORIZED` | Expired token |

## 6. Licence errors

| Status | Message | Cause |
|---|---|---|
| `400` | `Add the IMT licence number before recording its validity dates.` | No licence number |
| `400` | `The IMT licence expiry date must be after its issue date.` | Bad ordering |
| `422` | `VALIDATION_ERROR` | Missing `licenceExpiresAt`, future `licenceIssuedAt`, bad ISO date |
| `403` | `Only an approved Operator can request a licence renewal.` | Operator not `APPROVED` |
| `404` | `NOT_FOUND` | Admin reviewing an unknown renewal request |
| `409` | `CONFLICT` | Admin review: request already closed, Operator no longer `APPROVED`, or requested date passed |
| `404` | `NOT_FOUND` | No Operator profile |

## 7. UI handling

| Situation | UI |
|---|---|
| `403` missing permission | Hide the action; show read-only |
| `403` owner-only | Do not show member management to Fleet Managers |
| `404` cross-Operator | Treat as not found; do not reveal another Operator |
| `409 ASSOCIATION_DUPLICATE` | Show current live/open association |
| `409 OPERATOR_LICENCE_EXPIRED` | Show licence renewal action |
| `400 ASSOCIATION_CONTRACT_REQUIRED` | Show missing contract fields |
| `409` invalid state | Reload the association and re-render actions |
| `422` | Map `errorSources[].path` to fields |

## 8. Action visibility

| Status | Operator buttons | Driver buttons |
|---|---|---|
| `INVITED` | Cancel | Accept/reject |
| `PENDING_ACCEPTANCE` | Cancel, edit contract | Accept/reject, view contract |
| `PENDING_REVIEW` | Confirm, reject, edit contract | View |
| `ACTIVE` | Suspend, request termination, view contract | Request termination, view contract |
| `SUSPENDED` | Reinstate, request termination | Request termination |
| `TERMINATION_REQUESTED` | Confirm/decline only if Driver requested | Confirm/decline only if Operator requested |
| `REJECTED` / `TERMINATED` | History only | History only |

## 9. Fleet Manager lifecycle errors

Invite, accept and status-change errors (`INVITATION_*`, `MEMBER_*`, `OPERATOR_NOT_APPROVED`) are listed
in the [Fleet Manager guide](fleet-manager-panel-rbac-and-associations.md#8-fleet-manager-lifecycle).
A Fleet Manager of several Operators who sends no `X-Operator-Id` gets
`400 RBAC_OPERATOR_SCOPE_REQUIRED`
([section 4](fleet-manager-panel-rbac-and-associations.md#4-scoping-and-x-operator-id)).
