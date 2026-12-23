# Fleet Manager Panel: Assignments

For the Fleet Manager panel. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

A Fleet Manager uses the same assignment endpoints as the Operator owner, but needs the specific
permission and an `ACTIVE` membership. With one membership the Operator is implicit.

**Fleet Managers of several Operators** send `X-Operator-Id: <TvdeOperator id>` on every request
in this guide, otherwise `400 RBAC_OPERATOR_SCOPE_REQUIRED` ([details](../05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md#4-scoping-and-x-operator-id)).

## 1. Permission matrix

| Action | Endpoint | Permission |
|---|---|---|
| List candidates/assignments/history | `GET /operator/assignments*` | `ASSIGNMENT_VIEW` |
| Create | `POST /operator/assignments` | `ASSIGNMENT_CREATE` |
| Change/reassign | `POST /operator/assignments/:id/change` | `ASSIGNMENT_UPDATE` |
| Suspend | `PATCH /operator/assignments/:id/suspend` | `ASSIGNMENT_SUSPEND` |
| Reactivate | `PATCH /operator/assignments/:id/reactivate` | `ASSIGNMENT_REACTIVATE` |
| Terminate | `PATCH /operator/assignments/:id/terminate` | `ASSIGNMENT_TERMINATE` |

The Operator owner implicitly has all.

## 2. Scoping

- Only assignments belonging to the Fleet Manager's Operator are visible.
- Another Operator's id is `404 NOT_FOUND`.
- The Admin assignment routes are not available to Fleet Managers.
- A permission change or membership removal applies on the next request; old tokens do not keep
  access.

## 3. Read-only mode

A Fleet Manager with only `ASSIGNMENT_VIEW` can list, inspect and read history. Hide Create, Change,
Suspend, Reactivate and Terminate. The API returns `403` if called without permission.

## 4. Payloads

The bodies and rules are identical to the Operator panel:

- [Operator assignments](operator-panel.md)
- [Shared lifecycle and conflicts](shared-assignment-lifecycle-and-conflicts.md)

## 5. UI rules

- Show the assignment `status` and `isOperationallyValid` separately.
- Show `invalidityReasons` as blocking badges.
- Only show Reactivate for `SUSPENDED`; only show Terminate for `ACTIVE`/`SUSPENDED`.
- On `403`, do not retry; refresh permissions or contact the owner.
- On `404`, treat as outside the fleet.

## 6. Errors

| Status | `code` | Cause |
|---|---|---|
| `401` | `UNAUTHORIZED` | Token expired/revoked |
| `403` | `FORBIDDEN` | No active membership/missing permission |
| `404` | `NOT_FOUND` | Outside the Operator |
| `409` | `ASSIGNMENT_*` | Conflict/state/eligibility |
| `422` | `VALIDATION_ERROR` | Bad body/query |
