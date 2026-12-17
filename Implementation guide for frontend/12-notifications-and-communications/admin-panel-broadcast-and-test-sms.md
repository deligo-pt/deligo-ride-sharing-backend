# Admin Panel: Broadcast and Test SMS

For the Admin panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

Both routes need the permission `admin:notification-campaign:manage`. The `ADMIN` role alone grants nothing; an `ADMIN` without the permission gets `403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes.

## 1. Broadcast a notification

### `POST /api/v1/notifications/broadcast`

Admin only.

```json
{
  "title": "Service update",
  "message": "Scheduled maintenance tonight at 23:00.",
  "targetRole": "ALL"
}
```

| Field | Rule |
|---|---|
| `title` | 1–100 |
| `message` | 1–500 |
| `targetRole` | `CUSTOMER`, `DRIVER`, `TVDE_OPERATOR`, `FLEET_MANAGER`, `ALL` |

`ALL` targets every role in `BROADCAST_ROLES` = Customer, Driver, Operator, Fleet Manager. It does
**not** include Admin/Super Admin.

Only usable accounts are targeted: `status: ACTIVE`, not deleted.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Notification broadcast successfully",
  "data": {
    "success": true,
    "targetRole": "ALL",
    "recipientCount": 120,
    "status": "PROCESSING"
  }
}
```

Delivery is asynchronous. `recipientCount` is the target count at request time; it is not a
completion count. The API stores in-app notifications, emits socket events and sends push where a
token exists.

## 2. Test SMS

### `POST /api/v1/notifications/test-sms`

Admin only. This sends a real SMS through the configured provider.

```json
{
  "phone": "+351912345678",
  "message": "Deligo test message"
}
```

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "SMS dispatched successfully",
  "data": {
    "message": "SMS request dispatched to +351912345678"
  }
}
```

- No validation beyond non-empty strings in the route.
- Provider failure is surfaced according to the provider service; treat as `502`/error.
- Do not expose this to non-Admin users.

## 3. UI rules

- Preview the title/message before sending.
- Show the role target clearly.
- Warn that `ALL` excludes Admins.
- Show `PROCESSING`; do not claim delivery is complete.
- For test SMS, confirm the phone number and that it is a real send.

## 4. Errors

| Status | Cause |
|---|---|
| `403` | Non-Admin (`RBAC_ROLE_FORBIDDEN`) or `ADMIN` without the permission (`RBAC_PERMISSION_DENIED`) |
| `422` | Missing/long title/message, bad targetRole |
| `429` | Rate limit/provider |
| `502` | SMS provider failure |
