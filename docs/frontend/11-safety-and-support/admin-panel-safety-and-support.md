# Admin Panel: Safety and Support

For the Admin panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## Permissions

| Endpoint | Permission |
|---|---|
| `GET /safety/sos/active` | `admin:security-incident:view` |
| `PATCH /safety/sos/:id/resolve` | `admin:security-incident:manage` |
| `GET /support/tickets` | `admin:support-ticket:view` |
| `POST /support/tickets/:id/messages` | `admin:support-ticket:update` |
| `PATCH /support/admin/tickets/:id` | `admin:support-ticket:update` |

The `ADMIN` role alone grants nothing; an `ADMIN` without the permission gets
`403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes.

## 1. Active SOS alerts

### `GET /api/v1/safety/sos/active`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Active safety alerts retrieved successfully",
  "data": {
    "alerts": [
      {
        "id": "al1...",
        "rideId": "r1...",
        "initiatorId": "u1...",
        "initiatorRole": "CUSTOMER",
        "lat": 38.7223,
        "lng": -9.1393,
        "status": "ACTIVE",
        "notes": null,
        "resolvedById": null,
        "createdAt": "2026-12-10T09:00:00.000Z",
        "initiator": {
          "id": "u1...",
          "firstName": "Maria",
          "lastName": "Costa",
          "phone": "+351912345678",
          "role": "CUSTOMER"
        }
      }
    ],
    "total": 1
  }
}
```

Only `ACTIVE` alerts are returned, newest first.

## 2. Resolve an alert

### `PATCH /api/v1/safety/sos/:id/resolve`

```json
{
  "status": "RESOLVED",
  "notes": "Called the customer; police dispatched"
}
```

`status`: `RESOLVED` or `FALSE_ALARM`. `notes` required 3–500.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Safety alert resolved successfully",
  "data": {
    "alert": {
      "id": "al1...",
      "status": "RESOLVED",
      "resolvedById": "u6...",
      "notes": "Called the customer; police dispatched",
      "resolvedBy": {
        "id": "u6...",
        "firstName": "Admin",
        "lastName": "User"
      }
    }
  }
}
```

- `404` if alert missing.
- `400` if already resolved/false alarm.
- Only `ACTIVE` can be resolved.

## 3. Support ticket list

### `GET /api/v1/support/tickets`

Query: `status?` (`OPEN`, `IN_PROGRESS`, `RESOLVED`), `priority?`, `page?`, `limit?`.

Admin sees **all** tickets. The admin list includes `user` and `admin` summaries, but **not**
`messages`; open a ticket or fetch the user's thread separately if you need the messages.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Support tickets retrieved successfully",
  "data": {
    "tickets": [
      {
        "id": "t1...",
        "subject": "Lost item in ride",
        "description": "...",
        "type": "LOST_ITEM",
        "status": "OPEN",
        "priority": "MEDIUM",
        "userId": "u1...",
        "adminId": null,
        "user": {
          "id": "u1...",
          "firstName": "Maria",
          "lastName": "Costa",
          "email": "maria@example.com",
          "role": "CUSTOMER"
        },
        "admin": null
      }
    ],
    "total": 1
  },
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPage": 1 }
}
```

## 4. Reply to a ticket

### `POST /api/v1/support/tickets/:id/messages`

Admin or the ticket owner.

```json
{ "message": "We found the bag. Please confirm the pickup point." }
```

`201` returns `data.message`. An Admin reply:

- claims the ticket (`adminId`) if unclaimed;
- moves `OPEN` -> `IN_PROGRESS`;
- notifies the ticket owner.

Admins can reply to `RESOLVED` tickets; users cannot.

## 5. Update a ticket

### `PATCH /api/v1/support/admin/tickets/:id`

```json
{
  "status": "RESOLVED",
  "priority": "HIGH"
}
```

Both optional, but at least one should be sent. `status`: `OPEN`, `IN_PROGRESS`, `RESOLVED`.
`priority`: `LOW`, `MEDIUM`, `HIGH`, `CRITICAL`.

- Claims the ticket if no admin.
- Moving to `RESOLVED` notifies the user.
- `404` if missing.

## 6. UI rules

- Sort active SOS first; show location and a map link.
- Resolve only after contact; require notes.
- For tickets, show type/priority/status and the assigned admin.
- Reply claims the ticket; show "assigned to you".
- A resolved ticket is not deleted; it can be reopened by changing status.

## 7. Errors

| Status | Cause |
|---|---|
| `400` | Already resolved/false alarm, bad status |
| `403` | Non-Admin on admin route (`RBAC_ROLE_FORBIDDEN`) or `ADMIN` without the permission (`RBAC_PERMISSION_DENIED`) |
| `404` | Ticket/alert missing |
| `422` | Field validation |
