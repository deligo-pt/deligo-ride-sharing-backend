# Driver Account Lifecycle

For the Driver app and Admin panel developers. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

A Driver has two statuses. The **user** status controls sign-in
([account statuses](shared-account-statuses-and-blocking.md)). The **Driver account** status, described
here, controls what the Driver profile may do. Being `ACTIVE` here is necessary but not enough to take
rides: [eligibility](../08-driver-eligibility-management/README.md) decides that.

## 1. Statuses

| Status | Meaning |
|---|---|
| `PENDING_ACTIVATION` | Registration is not completed yet |
| `ACTIVE` | Activated (the server does this when registration is completed) |
| `SUSPENDED` | Blocked, normally by an Admin |
| `DEACTIVATED` | Closed, by the Driver or an Admin |
| `DELETED_ANONYMIZED` | Erased. Final |

`statusSource` says who set it: `SELF`, `ADMIN`, `USER_CASCADE` or `ROLE_REVOKED` (follows the user
account), `SYSTEM`, `ERASURE`.

## 2. Where `ACTIVE` is required

| Action | When the Driver account is not `ACTIVE` |
|---|---|
| Operator invites the Driver; Driver requests or accepts an association; Operator confirms or reinstates one | `403` `DRIVER_ACCOUNT_PENDING_ACTIVATION` / `DRIVER_ACCOUNT_SUSPENDED` / `DRIVER_ACCOUNT_DEACTIVATED` (`410 DRIVER_ACCOUNT_ANONYMIZED`) |
| Vehicle assignment | Refused with the reason `DRIVER_ACCOUNT_NOT_ACTIVE` |
| Going online, receiving offers | Not eligible (`DRIVER_ACCOUNT_NOT_ACTIVE`) |
| Starting a ride | Refused. A ride already `IN_PROGRESS` can still be completed by a suspended Driver |

A Driver can therefore accept a
[Driver invitation](../05-operator-fleet-and-associations/driver-invitations.md) long before an
Operator can link them: finish registration first, then send the
[association invitation](../05-operator-fleet-and-associations/README.md).

When the account leaves `ACTIVE`, the Driver goes offline at once and rides that have not started are
released to other Drivers.

## 3. Driver app

### Read the account: `GET /api/v1/drivers/me/account`

Works while suspended or deactivated.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Driver account retrieved",
  "data": {
    "driverId": "d1...",
    "userId": "u1...",
    "accountStatus": "ACTIVE",
    "registrationStatus": "COMPLETED",
    "statusSource": "SYSTEM",
    "statusReasonCode": null,
    "statusChangedAt": "2026-12-10T09:00:00.000Z",
    "reverificationRequired": false,
    "userAccountStatus": "ACTIVE",
    "accountGateOpen": true,
    "version": 3
  }
}
```

`accountGateOpen` is `true` only when both the Driver account and the user are `ACTIVE`. Keep
`version`: every change needs it.

### Preview: `GET /api/v1/drivers/me/account/deactivation-preview`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Deactivation preview retrieved",
  "data": {
    "canDeactivate": false,
    "accountStatus": "ACTIVE",
    "version": 3,
    "obligations": [
      { "code": "ACTIVE_RIDE", "severity": "BLOCKING", "resolution": "WAIT" },
      { "code": "ACTIVE_OPERATOR_ASSOCIATION", "severity": "ADVISORY", "resolution": "DRIVER_ACTION" }
    ]
  }
}
```

| `code` | Severity on deactivation |
|---|---|
| `ACTIVE_RIDE` | `BLOCKING` |
| `LIVE_DISPATCH_OFFER`, `ACTIVE_OPERATOR_ASSOCIATION`, `ACTIVE_VEHICLE_ASSIGNMENT`, `EARNINGS_AVAILABLE`, `OPEN_SUPPORT_REQUEST` | `ADVISORY` (show it, do not block) |

`resolution` is `WAIT`, `DRIVER_ACTION` or `ADMIN_ACTION`.

### Deactivate: `POST /api/v1/drivers/me/account/deactivate`

Headers: `Authorization`, and `Idempotency-Key` (8–128 characters, required).

```json
{ "expectedVersion": 3 }
```

`200` returns `data: { "outcome": "APPLIED", "account": { } }`, where `account` is the object above.
Repeating it returns `outcome: "UNCHANGED"` with the message "Nothing to change".

Allowed from `PENDING_ACTIVATION` or `ACTIVE`. A suspended Driver cannot deactivate. It closes the
Driver profile only; the user account and sign-in stay.

### Reactivate: `POST /api/v1/drivers/me/account/reactivate`

Body `{ "expectedVersion": 4 }`, same response shape. Only for an account the Driver closed themselves
(`statusSource: "SELF"`) while the user account is `ACTIVE`; otherwise
`403 DRIVER_REACTIVATION_NOT_ALLOWED` (send the Driver to support). It returns to `ACTIVE` if the
Driver had been active or completed registration, else to `PENDING_ACTIVATION`.

## 4. Admin panel

| Method | Path | Permission | Step-up scope |
|---|---|---|---|
| GET | `/api/v1/admin/drivers/:driverId/account` | `admin:driver:view` | — |
| GET | `/api/v1/admin/drivers/:driverId/account/history` | `admin:driver:view` | — |
| POST | `/api/v1/admin/drivers/:driverId/account/suspend` | `admin:driver:suspend` | `ACCOUNT_SECURITY_CHANGE` |
| POST | `/api/v1/admin/drivers/:driverId/account/reactivate` | `admin:driver:reactivate` | — |
| POST | `/api/v1/admin/drivers/:driverId/account/deactivate` | `admin:driver:deactivate` | `ACCOUNT_SECURITY_CHANGE` |

`:driverId` is the `DriverProfile` id. Operators and Fleet Managers cannot change a Driver account.
Step-up is explained in
[admin authentication](../01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up).

The view adds `contact: { emailMasked?, phoneMasked? }` to the account object. History takes `page` and
`limit` (max 100) and returns `data.items[]` with `meta`; each item has `id`, `driverId`, `fromStatus`,
`toStatus`, `statusSource`, `statusReasonCode`, `actorUserId`, `transitionCode`, `occurredAt`.

Change body:

```json
{
  "reasonCode": "SAFETY_INCIDENT",
  "note": "Internal, never shown to the Driver",
  "expectedVersion": 3
}
```

`reasonCode`: `SAFETY_INCIDENT`, `FRAUD_SUSPECTED`, `DOCUMENT_FRAUD`, `COMPLIANCE_BREACH`,
`REPEATED_VIOLATIONS`, `REGULATORY_REQUEST`, `OPERATOR_ESCALATION`, `ADMIN_OTHER`. `note` is optional
(max 1000).

| Action | Allowed from |
|---|---|
| Suspend | `PENDING_ACTIVATION`, `ACTIVE` |
| Deactivate | `PENDING_ACTIVATION`, `ACTIVE`, `SUSPENDED` (refused while a ride is active) |
| Reactivate | `SUSPENDED` or `DEACTIVATED` that an Admin set, while the user account is `ACTIVE` |

## 5. Errors

| Status | `code` | Cause |
|---|---|---|
| `403` | `DRIVER_REACTIVATION_NOT_ALLOWED` | The block was not set by the caller's side, or the user is not active |
| `403` | `DRIVER_SELF_ACTION_FORBIDDEN` | An Admin acting on their own Driver account |
| `404` | `DRIVER_NOT_FOUND` | No such Driver |
| `409` | `DRIVER_VERSION_CONFLICT` | `expectedVersion` is stale: reload |
| `409` | `DRIVER_ACCOUNT_STATUS_TRANSITION_INVALID` | Not allowed from the current status |
| `409` | `DRIVER_DEACTIVATION_BLOCKED` | `errorSources[].path` holds the blocking code |
| `410` | `DRIVER_ACCOUNT_ANONYMIZED` | Erased account |
| `422` | `IDEMPOTENCY_KEY_REQUIRED` | Self-deactivation without the header |
| `422` | `DRIVER_STATUS_REASON_REQUIRED` | Admin change without `reasonCode` |
| `422` | `VALIDATION_ERROR` | Bad body |
