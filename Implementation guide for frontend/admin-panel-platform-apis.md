# Admin Panel: Approvals, Settings, Permissions and Customers

For the Admin panel developer (section 2 also matters to every app). All paths start with `/api/v1`.
Shared rules are in [shared-auth-and-errors.md](shared-auth-and-errors.md). Payment investigation,
authorized gateway refunds (`admin:payment:view`, `admin:refund:initiate`) and reconciliation views
(`admin:payment-reconciliation:view`) are documented in
[Payment Management](19-payment-management/README.md).

Every Admin route needs the listed `admin:*` permission
([permissions](01-authentication-and-sessions/admin-authentication-and-invitations.md#2-permissions)).
Where a step-up scope is listed, send `X-Step-Up-Token`
([step-up](01-authentication-and-sessions/admin-authentication-and-invitations.md#3-step-up-post-apiv1authstep-up)).

## 1. Approvals (two administrators)

Some actions are only **requested** by one administrator and carried out when another approves. The
request is created by the action itself; there is no "create approval" call.

| `actionType` | Created by | Checker needs | Step-up to approve |
|---|---|---|---|
| `SETTING_CHANGE` | `PUT /admin/settings/:key` on a governed setting | `admin:setting:approve` | `PLATFORM_CONFIG_CHANGE` |
| `ADMIN_PERMISSION_CHANGE_HIGH_PRIVILEGE` | `PUT /users/:userId/permissions` adding a high-risk code | `SUPER_ADMIN` | `ADMIN_PERMISSION_CHANGE` |
| `RIDE_EXCEPTIONAL_TERMINATION` | [Terminate a ride](09-rides-and-dispatch/admin-panel-ride-oversight.md#4a-terminate-a-ride-in-progress-two-administrators) | `admin:ride:terminate-approve` | `ACCOUNT_SECURITY_CHANGE` |

| Method | Path | Permission |
|---|---|---|
| GET | `/api/v1/admin/approvals` | `admin:approval:view` |
| GET | `/api/v1/admin/approvals/policies` | `admin:approval:view` |
| GET | `/api/v1/admin/approvals/:approvalId` | `admin:approval:view` |
| POST | `/api/v1/admin/approvals/:approvalId/approve` | The checker permission above |
| POST | `/api/v1/admin/approvals/:approvalId/reject` | The checker permission above |
| POST | `/api/v1/admin/approvals/:approvalId/cancel` | The maker |

List query: `scope` (`awaiting_me` default, `mine`, `all`), `status`
(`PENDING`, `APPROVED`, `REJECTED`, `EXPIRED`, `CANCELLED`), `actionType`, `subjectType`, `subjectId`,
`page`, `limit` (max 100). `all` needs `admin:approval:view-all`.
`data[]` with `meta`:

```json
{
  "approvalId": "ap1...",
  "actionType": "SETTING_CHANGE",
  "status": "PENDING",
  "closeReason": "NONE",
  "subjectType": "SystemSetting",
  "subjectId": "rides.in_progress_cancellation.enabled",
  "subjectUserId": null,
  "requestedByUserId": "u1...",
  "requestedAt": "2026-12-10T09:00:00.000Z",
  "expiresAt": "2026-12-13T09:00:00.000Z",
  "checkerRule": "admin:setting:approve",
  "decidedByUserId": null,
  "decidedAt": null
}
```

The detail adds `requestReason`, `decisionNote`, `payload`, `payloadHash`, `gateMode`,
`policySnapshot`, `executionRef`. `policies` returns, per action,
`{ actionType, checkerRule, makerPermission, stepUpScopes, expiryHours }`.

| Decision | Body |
|---|---|
| Approve | `{ "expectedPayloadHash": "<payloadHash from the detail>", "note": "optional, 3-500" }` |
| Reject | `{ "note": "3-500" }` |
| Cancel | `{ "reason": "3-500" }` |

Show the detail (including `payload`) before the approve button, and send that screen's hash. Nobody
can approve their own request or one about themselves.

| Status | `code` |
|---|---|
| `403` | `ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN`, `ADMIN_APPROVAL_SUBJECT_SELF_FORBIDDEN`, `ADMIN_APPROVAL_NOT_ELIGIBLE`, `ADMIN_APPROVAL_CANCEL_FORBIDDEN` |
| `404` | `ADMIN_APPROVAL_NOT_FOUND` (also for requests you may not see) |
| `409` | `ADMIN_APPROVAL_NOT_PENDING`, `ADMIN_APPROVAL_ALREADY_PENDING`, `ADMIN_APPROVAL_EXPIRED`, `ADMIN_APPROVAL_PAYLOAD_CHANGED`, `ADMIN_APPROVAL_STALE`, `ADMIN_APPROVER_UNAVAILABLE`, `ADMIN_IDEMPOTENCY_CONFLICT` |

Approve and reject are limited to 30 per minute.

## 2. Settings

### Public configuration: `GET /api/v1/config/public`

No sign-in. For every app.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Public configuration",
  "data": {
    "etag": "3f2a...",
    "generatedAt": "2026-12-10T09:00:00.000Z",
    "settings": {
      "associations.driver_initiation.enabled": true,
      "rides.payment_method.required": false
    },
    "featureFlags": {}
  }
}
```

Public keys: `rides.service_area.enforced`, `rides.service_area.supported_list`,
`rides.payment_method.required`, `associations.driver_initiation.enabled`,
`associations.termination.confirmation_required`. A key that is not configured is absent. The response
is cacheable for 60 seconds and has an `ETag`; a browser handles that by itself. Native apps may send
`If-None-Match` and get `304` (do not set that header by hand in a browser: CORS does not allow it).
Limit: 120 requests a minute.

### Admin settings

| Method | Path | Permission |
|---|---|---|
| GET | `/api/v1/admin/settings` | `admin:setting:view` |
| PUT | `/api/v1/admin/settings/:key` | `admin:setting:update`; governed keys need `admin:setting:update-sensitive` (step-up `PLATFORM_CONFIG_CHANGE`) |
| POST | `/api/v1/admin/settings/changes/:changeId/approve`, `/reject` | `admin:setting:approve` |
| POST | `/api/v1/admin/settings/changes/:changeId/cancel` | Either update permission |

The list returns `{ key, namespace, valueType, value, version, isConfigured, requiresApproval,
description }` per setting.

```json
{ "value": 5, "expectedVersion": 2, "reason": "Raise the limit for the pilot" }
```

`reason` 3–500. `Idempotency-Key` is optional.

| Answer | Meaning |
|---|---|
| `200` `{ applied: true, changeId, version }` | In force now |
| `202` `{ applied: false, changeId, approval }` | Waiting for a second administrator (`approval.approvalId`) |

The `changes/:changeId` routes are shortcuts to the same approval: same bodies as section 1.

Errors: `404 CONFIG_KEY_NOT_FOUND`, `409 CONFIG_VERSION_CONFLICT`, `422 CONFIG_VALUE_INVALID`.

## 3. Administrator permissions

The routes are listed under
[permissions](01-authentication-and-sessions/admin-authentication-and-invitations.md#2-permissions).
`PUT` replaces the whole set, so load the current codes, edit, and send all of them with a `reason`
(3–500).

| Status | `code` | Cause |
|---|---|---|
| `400` | `RBAC_PERMISSION_INVALID` | Malformed code or a wildcard |
| `400` | `ADMIN_REASON_REQUIRED` / `ADMIN_REASON_INVALID` | Reason missing or wrong length |
| `403` | `RBAC_SELF_GRANT_FORBIDDEN` | Changing your own permissions |
| `403` | `RBAC_PERMISSION_DENIED` | Not a `SUPER_ADMIN` |
| `403` | `RBAC_PERMISSION_NOT_GRANTABLE` | Target is not an `ADMIN`, or the code is `SUPER_ADMIN` only |
| `422` | `RBAC_PERMISSION_UNKNOWN` / `ADMIN_PERMISSION_UNCLASSIFIED` | Code not available |

## 4. Customers

| Method | Path | Permission | Step-up |
|---|---|---|---|
| GET | `/api/v1/admin/customers` | `admin:customer:view` | — |
| GET | `/api/v1/admin/customers/:customerId` | `admin:customer:view` | — |
| GET | `/api/v1/admin/customers/:customerId/pii?reason=` | `admin:customer:view-pii` | `SENSITIVE_DATA_ACCESS` |
| GET | `/api/v1/admin/customers/:customerId/deactivation-check` | `admin:customer:view` | — |
| POST | `/api/v1/admin/customers/:customerId/suspend` | `admin:customer:suspend` | `ACCOUNT_SECURITY_CHANGE` |
| POST | `/api/v1/admin/customers/:customerId/reactivate` | `admin:customer:reactivate` | — |
| POST | `/api/v1/admin/customers/:customerId/deactivate` | `admin:customer:deactivate` | `ACCOUNT_SECURITY_CHANGE` |

`:customerId` is the Customer profile id, not the user id.

List query: `status` (`PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DEACTIVATED`,
`DELETED_ANONYMIZED`), `statusSource` (`SELF`, `ADMIN`, `USER_CASCADE`, `SYSTEM`, `ROLE_REVOKED`,
`ERASURE`), `createdFrom`, `createdTo`, `q` (an exact customer reference or user id), `page`, `limit`
(max 100). `data[]` with `meta`:

```json
{
  "customerId": "c1...",
  "customerReference": "C-3F8A1C0B",
  "userId": "u1...",
  "accountStatus": "ACTIVE",
  "statusSource": "SYSTEM",
  "displayName": "Maria C.",
  "contact": { "emailMasked": "m***@example.com", "phoneMasked": "+351 9******678" },
  "createdAt": "2026-12-10T09:00:00.000Z",
  "version": 2
}
```

The detail adds `userStatus`, `statusReasonCode`, `statusChangedAt`,
`addresses[] { labelType, locality }` and `emergencyContacts { count, lastDigits[] }`.

**Personal data** (`/pii`): `reason` 3–500 is required and the view is audited. It returns
`customerId`, `firstName`, `lastName`, `email`, `phone` and `addresses[]`. Do not cache it.

Status change body:

```json
{ "reasonCode": "FRAUD_SUSPECTED", "note": "Optional, max 500", "version": 2 }
```

`reasonCode` is your own upper-case code (`^[A-Z][A-Z0-9_]{2,63}$`). The response is the updated
detail.

| Action | Allowed from |
|---|---|
| Suspend | `ACTIVE`, `PENDING_VERIFICATION` |
| Deactivate | `ACTIVE`, `SUSPENDED`, and nothing blocking (see `deactivation-check`) |
| Reactivate | `SUSPENDED` or `DEACTIVATED` set by an Admin, while the user account is `ACTIVE` |

| Status | `code` |
|---|---|
| `403` | `CUSTOMER_SELF_ACTION_FORBIDDEN`, `CUSTOMER_REACTIVATION_NOT_ALLOWED` |
| `404` | `CUSTOMER_NOT_FOUND` |
| `409` | `CUSTOMER_VERSION_CONFLICT`, `CUSTOMER_STATUS_TRANSITION_INVALID`, `CUSTOMER_DEACTIVATION_BLOCKED` |

Driver account administration is in
[Driver account lifecycle](03-user-profile-and-account-management/driver-account-lifecycle.md#4-admin-panel).
