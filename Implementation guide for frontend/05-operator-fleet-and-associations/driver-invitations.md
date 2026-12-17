# Driver Invitations

For the Operator panel, Fleet Manager panel and Driver sign-up developers. All paths start with
`/api/v1`. Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

A Driver invitation brings a person onto the platform by email. It does **not** link them to the
Operator: once their Driver account is `ACTIVE`, the Operator sends a separate
[association invitation](tvde-operator-panel-associations-and-contracts.md).

## 1. Operator side

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/v1/operator/driver-invitations` | Invite by email |
| GET | `/api/v1/operator/driver-invitations` | List |
| POST | `/api/v1/operator/driver-invitations/:invitationId/resend` | New link and expiry; the old link stops working |
| PATCH | `/api/v1/operator/driver-invitations/:invitationId/revoke` | Cancel a pending invitation |

Callers: the TVDE Operator, or a Fleet Manager with the `DRIVER_INVITE` permission. A Fleet Manager
with more than one active membership must send
[`X-Operator-Id`](fleet-manager-panel-rbac-and-associations.md#listing-your-operators).

Invite:

```json
{ "email": "driver@example.com" }
```

Only `email` is accepted. `201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Driver invited",
  "data": {
    "invitation": {
      "id": "i1...",
      "email": "driver@example.com",
      "status": "PENDING",
      "expiresAt": "2026-12-17T09:00:00.000Z",
      "acceptedAt": null,
      "invitedById": "u1...",
      "createdAt": "2026-12-10T09:00:00.000Z"
    },
    "emailDelivery": "SENT"
  }
}
```

- The link lasts 7 days.
- `emailDelivery: "FAILED"` means the invitation exists but the email did not go out: offer **Resend**.
- The response never says whether the address already has an account.

Resend returns the same `{ invitation, emailDelivery }`; it works on a `PENDING` or `EXPIRED`
invitation. Revoke returns the invitation and works only on a pending one.

List query: `status?` (`PENDING`, `ACCEPTED`, `REVOKED`, `EXPIRED`), `page`, `limit` (max 100). The
result is `data[]` with `meta`. A pending invitation past its expiry is shown as `EXPIRED`; filtering
`status=PENDING` can still include such rows until they are marked.

## 2. Accept page

The email links to `<invitation URL>/driver-invitations/accept?token=...`. The page needs no sign-in.

### `POST /api/v1/driver-invitations/accept`

```json
{
  "token": "<from the link>",
  "password": "A-strong-password1!",
  "firstName": "Ana",
  "lastName": "Silva",
  "phone": "+351912345678"
}
```

| Field | Rule |
|---|---|
| `token` | Required |
| `password` | Required, max 72. New address: must meet the sign-up password policy. Existing Driver account: that account's current password |
| `firstName`, `lastName`, `phone` | Optional; used only when the account is created |

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Invitation accepted. You can now sign in and complete your registration.",
  "data": { "email": "driver@example.com", "accountCreated": true }
}
```

No tokens are returned: send the person to sign in, then to
[Driver registration](../02-registration-and-approval/driver-app-registration-from-signup-to-approval.md).
The email address counts as verified.

## 3. Errors

| Status | `code` | Cause |
|---|---|---|
| `401` | `INVALID_CREDENTIALS` | Existing account, wrong password |
| `403` | `FORBIDDEN` | Fleet Manager without `DRIVER_INVITE` |
| `403` | `ACCOUNT_NOT_ELIGIBLE` | The existing account is suspended or deactivated |
| `404` | `INVITATION_NOT_FOUND` | Unknown or replaced token |
| `404` | `NOT_FOUND` | Unknown `invitationId` for this Operator |
| `409` | `INVITATION_ALREADY_PENDING` | One is already waiting: resend it |
| `409` | `INVITATION_NOT_PENDING` | Already accepted or revoked |
| `409` | `INVITATION_EMAIL_IN_USE` | The address belongs to a non-Driver account |
| `409` | `PHONE_ALREADY_IN_USE` | Choose another phone number |
| `410` | `INVITATION_EXPIRED` | Ask for a new one |
| `409` | `OPERATOR_NOT_ELIGIBLE` / `OPERATOR_LICENCE_EXPIRED` | The Operator cannot invite now |
| `422` | `VALIDATION_ERROR` | Weak password or bad fields |
| `429` | `RATE_LIMIT_EXCEEDED` | Too many accept attempts |
| `503` | `INVITATION_LINKS_NOT_CONFIGURED` | Server setup problem |

The Operator must be `APPROVED`, have an IMT TVDE licence number on file and an unexpired licence.
This is checked when inviting, resending and accepting.
