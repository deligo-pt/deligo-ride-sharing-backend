# Shared: Account Statuses and Blocking

This page is the one place to read the account lifecycle. Every role guide links here.

## 1. The four account statuses

| Status | May sign in? | Meaning |
|---|---|---|
| `PENDING_VERIFICATION` | `DRIVER` and `TVDE_OPERATOR` only | The account exists but onboarding is not finished. Other roles must be activated by their own flow. |
| `ACTIVE` | Yes | Normal usable account. |
| `SUSPENDED` | No | Temporarily blocked. Only an Admin can lift it. |
| `DEACTIVATED` | No | Closed/disabled. Only an Admin can lift it. |

A soft-deleted account is never usable, regardless of `status`.

### Why Drivers and Operators may sign in while pending

A Driver must sign in to submit registration and documents. An Operator must sign in to complete
onboarding. Both are onboarding roles, so `PENDING_VERIFICATION` is usable for them.

Customers are created `ACTIVE`. Admins and Fleet Managers must be `ACTIVE`; a pending one cannot
sign in.

## 2. Status is checked on every request

The access-token middleware re-reads `role`, `status`, `isDeleted` and the session row from the
database on every protected request. An old token cannot keep access after a suspension, role change,
membership removal or logout.

Consequences:

- A role change invalidates the old token (`401`).
- A suspension/deactivation invalidates all tokens (`401`/`403` depending on the entry point).
- A revoked session invalidates its access token even before the 15-minute token expiry.
- A Fleet Manager whose membership ends cannot keep refreshing.

## 3. Allowed transitions

```text
PENDING_VERIFICATION --KYC/invite approval--> ACTIVE
ACTIVE --admin suspend--> SUSPENDED
ACTIVE --admin deactivate--> DEACTIVATED
SUSPENDED --admin unblock/activate--> ACTIVE or previous state
DEACTIVATED --admin activate--> previous state
```

`ACTIVE` from the status route only lifts a suspension/deactivation. It does not approve a pending
account:

- a Driver must be approved through KYC;
- an Operator must be approved through KYC review;
- an Admin must complete the invitation/set-password flow.

## 4. Effects by role

| Role | Suspend/deactivate | Reactivate |
|---|---|---|
| Customer | Sessions revoked; sign-in `403` | Sessions not restored; sign in again |
| Driver | Sessions revoked; switched offline; KYC is not automatically rejected | Restored only if KYC and documents allow; otherwise `PENDING_VERIFICATION`/review |
| TVDE_OPERATOR | Sessions revoked; Operator status `SUSPENDED`; its Drivers lose eligibility | Restored to previous Operator/user status, not past review |
| FLEET_MANAGER | Sessions revoked; membership is separate | Needs an active membership and `ACTIVE` account |
| ADMIN / SUPER_ADMIN | Sessions revoked | Sign in again; last active Super Admin cannot be blocked |

A Driver whose trip is `IN_PROGRESS` finishes it. A ride that has not started is released back to
`SEARCHING` for another Driver.

## 5. KYC block versus user status

There are two block controls:

| Control | Route | Scope |
|---|---|---|
| Generic account status | `PATCH /api/v1/users/:userId/status` | Any user, including Customers and Admins |
| KYC block/unblock | `PATCH /api/v1/kyc/:userId/block-user` / `unblock-user` | Driver or Operator only |

The KYC block also changes KYC/document standing. The generic status route does not rewrite KYC
history. Use the KYC block for a compliance/fraud decision on a Driver or Operator; use the status
route for a general account action.

An unblock can return `note` and `reconciliationRequired` when the previous state was missing or
ambiguous. Do not assume the account returns directly to `ACTIVE`.

## 6. UI rules

1. Do not show a "Go online" button to a Driver whose account is not `ACTIVE`.
2. Do not show a protected portal as usable when the account is `SUSPENDED` or `DEACTIVATED`.
3. On `401`, refresh once. On `403`, do not refresh; show the status message.
4. On a status change, clear local tokens and navigate to sign-in.
5. After an Admin reactivates a Driver, do not assume the Driver is eligible. Check
   `GET /drivers/me/eligibility`.
6. For an Operator, an expired IMT licence can block dispatch even when the account and association
   are `ACTIVE`.
7. Treat `previousStatus` and restoration notes as server-owned. The client does not calculate them.

## 7. Status error patterns

| Status | Code | Typical meaning |
|---|---|---|
| `401` | `UNAUTHORIZED` | Token missing, expired, revoked; role changed; session revoked |
| `403` | `FORBIDDEN` | Account suspended/deactivated; wrong role; missing membership |
| `400` | `BAD_REQUEST` | Invalid transition, already in that status, pending account set to ACTIVE |
| `404` | `NOT_FOUND` | User/session not found |
| `409` | `CONFLICT` | State changed concurrently; reload |
