# Customer App: Safety and Support

For the customer app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Emergency contacts

### `POST /api/v1/support/emergency-contacts`

```json
{
  "name": "Maria Costa",
  "phoneNumber": "+351912345678",
  "relation": "Sister"
}
```

| Field | Rule |
|---|---|
| `name` | 1–100 |
| `phoneNumber` | 7–20 |
| `relation` | 1–50 |

A user can have at most **3** contacts.

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Emergency contact added successfully",
  "data": {
    "contact": {
      "id": "ec1...",
      "userId": "u1...",
      "name": "Maria Costa",
      "phoneNumber": "+351912345678",
      "relation": "Sister",
      "createdAt": "2026-12-10T09:00:00.000Z"
    }
  }
}
```

Fourth contact: `400 BAD_REQUEST` with a maximum-3 message. There is no delete route.

### `GET /api/v1/support/emergency-contacts`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Emergency contacts retrieved successfully",
  "data": {
    "contacts": [],
    "total": 0
  }
}
```

Ordered oldest first.

## 2. Trigger SOS

### `POST /api/v1/safety/sos`

```json
{
  "rideId": "r1...",
  "lat": 38.7223,
  "lng": -9.1393
}
```

`rideId` optional. `lat`/`lng` required numbers.

If `rideId` is supplied, the caller must be a participant. The route is Customer/Driver only; an
Admin token is rejected. The API may escalate the ride to `EMERGENCY`.

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "SOS alert triggered successfully",
  "data": {
    "alert": {
      "id": "al1...",
      "rideId": "r1...",
      "initiatorId": "u1...",
      "initiatorRole": "CUSTOMER",
      "lat": 38.7223,
      "lng": -9.1393,
      "status": "ACTIVE",
      "createdAt": "2026-12-10T09:00:00.000Z",
      "initiator": {
        "id": "u1...",
        "firstName": "Maria",
        "lastName": "Costa",
        "phone": "+351912345678"
      }
    },
    "smsSentTo": 1,
    "rideStatusUpdated": true
  }
}
```

`status` starts `ACTIVE`. `smsSentTo` is how many emergency contacts received the SMS. If no contacts
are saved, it is 0. Admins also receive the `sos_alert` socket event.

## 3. Support tickets

### Create

`POST /api/v1/support/tickets`

```json
{
  "subject": "Lost item in ride",
  "description": "I left my bag on the back seat.",
  "type": "LOST_ITEM",
  "rideId": "r1...",
  "priority": "MEDIUM"
}
```

| Field | Rule |
|---|---|
| `subject` | 3–150 |
| `description` | 10–2000 |
| `type` | `SAFETY`, `COMPLAINT`, `LOST_ITEM`, `GENERAL` |
| `rideId` | Optional UUID |
| `priority` | Optional `LOW`, `MEDIUM`, `HIGH`, `CRITICAL` |

A `SAFETY` ticket is forced to `CRITICAL`. `status` starts `OPEN`.

`201` returns `data.ticket` with the ticket fields.

### List

`GET /api/v1/support/tickets?status=&priority=&page=&limit=`

Customers see only their own tickets, with `messages[]` ordered oldest first.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Support tickets retrieved successfully",
  "data": { "tickets": [], "total": 0 },
  "meta": { "page": 1, "limit": 20, "total": 0, "totalPage": 1 }
}
```

### Add a message

`POST /api/v1/support/tickets/:id/messages`

```json
{ "message": "The bag is black with a laptop inside." }
```

`201` returns `data.message`:

```json
{
  "id": "m1...",
  "ticketId": "t1...",
  "senderId": "u1...",
  "message": "The bag is black with a laptop inside.",
  "createdAt": "2026-12-10T09:05:00.000Z"
}
```

A customer cannot message a `RESOLVED` ticket. Another customer's ticket is `403`.

## 4. UI rules

- Show the emergency contact limit before adding.
- SOS should be a high-friction confirmation, not a one-tap accidental action.
- Show location accuracy and ride context.
- After SOS, show "help is being contacted" and do not auto-retry.
- Distinguish `ACTIVE` from `RESOLVED`/`FALSE_ALARM`.
- Ticket `SAFETY` is critical; show it accordingly.

## 5. Errors

| Status | Cause |
|---|---|
| `400` | 4th emergency contact, invalid SOS, resolved ticket message |
| `403` | Another user's ticket; not a ride participant |
| `404` | Ticket/ride missing |
| `422` | Field validation |
| `429` | Rate limit |
