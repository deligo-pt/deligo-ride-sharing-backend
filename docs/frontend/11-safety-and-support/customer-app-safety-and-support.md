# Customer App: Safety and Support

For the customer app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Emergency contacts

Use the `/customers/me/emergency-contacts` routes. Customer role only; reading works for a suspended
or deactivated profile, changes need an `ACTIVE` one (`403 CUSTOMER_NOT_ACTIVE`).

| Method | Path | Result |
|---|---|---|
| GET | `/api/v1/customers/me/emergency-contacts` | List, primary first |
| POST | `/api/v1/customers/me/emergency-contacts` | `201`, new contact |
| PATCH | `/api/v1/customers/me/emergency-contacts/:contactId` | Updated contact |
| DELETE | `/api/v1/customers/me/emergency-contacts/:contactId` | `204`, no body |
| POST | `/api/v1/customers/me/emergency-contacts/:contactId/primary` | Make it the primary contact |

Add:

```json
{
  "fullName": "Maria Costa",
  "phoneNumber": "+351912345678",
  "relationship": "SIBLING",
  "attestation": true
}
```

| Field | Rule |
|---|---|
| `fullName` | 1–100 |
| `phoneNumber` | 3–32 characters, a valid number |
| `relationship` | `SPOUSE_OR_PARTNER`, `PARENT`, `CHILD`, `SIBLING`, `FRIEND`, `COLLEAGUE`, `OTHER` |
| `isPrimary` | Optional. The first contact is always primary |
| `attestation` | Must be `true`: the Customer confirms this person agreed to be a contact |

Unknown fields are refused. An edit takes the same fields, all optional, but a new `phoneNumber`
needs `"attestation": true` again.

The contact object:

```json
{
  "contactId": "ec1...",
  "fullName": "Maria Costa",
  "phoneNumber": "+351912345678",
  "relationship": "SIBLING",
  "isPrimary": true,
  "attestedAt": "2026-12-10T09:00:00.000Z",
  "createdAt": "2026-12-10T09:00:00.000Z"
}
```

An unknown `:contactId` is `404 CUSTOMER_EMERGENCY_CONTACT_NOT_FOUND`. The limit, duplicate, number
and cooldown errors are listed in the
[shared rules](shared-sos-and-emergency-contacts.md#1-emergency-contacts).

### Older routes

`POST` and `GET /api/v1/support/emergency-contacts` still work, with the body
`{ name, phoneNumber, relation }` and the contact returned as
`{ id, userId, name, phoneNumber, relation, createdAt }`. They cannot edit or delete. Do not use them
in new screens.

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
| `400` | Invalid SOS, resolved ticket message |
| `409` | Emergency contact limit or duplicate (section 1) |
| `403` | Another user's ticket; not a ride participant |
| `404` | Ticket/ride missing |
| `422` | Field validation |
| `429` | Rate limit |
