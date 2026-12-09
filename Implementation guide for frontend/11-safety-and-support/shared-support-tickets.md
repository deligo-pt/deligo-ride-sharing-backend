# Shared: Support Tickets

## 1. Ticket fields

| Field | Values |
|---|---|
| `subject` | 3–150 |
| `description` | 10–2000 |
| `type` | `SAFETY`, `COMPLAINT`, `LOST_ITEM`, `GENERAL` |
| `priority` | `LOW`, `MEDIUM`, `HIGH`, `CRITICAL` |
| `status` | `OPEN`, `IN_PROGRESS`, `RESOLVED` |
| `rideId` | Optional UUID |
| `adminId` | Assigned Admin, or null |

A `SAFETY` ticket is forced to `CRITICAL` on create.

## 2. Create

`POST /api/v1/support/tickets`

`201` returns `data.ticket`. Status `OPEN`, priority `MEDIUM` unless `SAFETY` or supplied.

## 3. List

`GET /api/v1/support/tickets`

| Role | Scope | Includes |
|---|---|---|
| Customer/Driver/Operator/Fleet | Own tickets | `messages[]` ascending |
| Admin | All tickets | `user`, `admin`; no messages |

Query: `status?`, `priority?`, `page?`, `limit?` (max 100). Meta: `page`, `limit`, `total`,
`totalPage`.

## 4. Messages

`POST /api/v1/support/tickets/:id/messages`

```json
{ "message": "..." }
```

1–1000 characters.

- Only the owner or Admin can add.
- User cannot add to `RESOLVED`; Admin can.
- Admin reply claims the ticket if unclaimed and moves `OPEN` -> `IN_PROGRESS`.
- Admin reply notifies the owner.
- `201` returns `data.message`.

## 5. Admin update

`PATCH /api/v1/support/admin/tickets/:id`

```json
{ "status": "IN_PROGRESS", "priority": "HIGH" }
```

- Both optional.
- Claims the ticket if no admin.
- `RESOLVED` transition notifies the owner.
- `404` if missing.

## 6. Status model

```text
OPEN -> IN_PROGRESS -> RESOLVED
```

An Admin can set any status/priority; there is no transition guard beyond the enum.

## 7. UI rules

- Show type and priority; `CRITICAL`/`SAFETY` visually distinct.
- Show the assigned Admin.
- Disable the message box for a resolved user ticket.
- Do not show internal Admin-only data to users; the user list only has their messages.
- After reply, refresh the ticket/thread.
