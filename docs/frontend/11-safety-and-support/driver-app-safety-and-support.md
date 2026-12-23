# Driver App: Safety and Support

For the Driver app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

The Driver uses the same support and safety endpoints as the Customer. The SOS initiator role is
`DRIVER`.

## 1. Emergency contacts

`POST /api/v1/support/emergency-contacts` and `GET /api/v1/support/emergency-contacts`.

```json
{
  "name": "Rui Costa",
  "phoneNumber": "+351912345679",
  "relation": "Brother"
}
```

| Field | Rule |
|---|---|
| `name` | 1–100 |
| `phoneNumber` | 7–20, a valid number |
| `relation` | 1–50 |

The response contact is `{ id, userId, name, phoneNumber, relation, createdAt }`. Drivers have no edit
or delete route, so confirm the number before saving. The limit (default 3) and the
`409` / `422` / `429` errors are in the
[shared rules](shared-sos-and-emergency-contacts.md#1-emergency-contacts).

## 2. SOS

### `POST /api/v1/safety/sos`

```json
{
  "rideId": "r1...",
  "lat": 38.7223,
  "lng": -9.1393
}
```

`201` returns `data.alert`, `data.smsSentTo`, `data.rideStatusUpdated`. `initiatorRole` is `DRIVER`.

The Driver must be a participant in `rideId` if supplied. The API sends SMS to the Driver's emergency
contacts and emits `sos_alert` to the Admin security desk. If the ride permits it, the ride becomes
`EMERGENCY`: trip actions are refused until an Admin closes the alert, and no `ride_status_updated`
is sent, so refetch the current ride. See [emergency rides](../09-rides-and-dispatch/shared-ride-lifecycle-and-fares.md#9-emergency-rides-sos).

## 3. Support tickets

Same endpoints as the Customer:

| Method | Path |
|---|---|
| POST | `/api/v1/support/tickets` |
| GET | `/api/v1/support/tickets` |
| POST | `/api/v1/support/tickets/:id/messages` |

A Driver sees only their own tickets. `SAFETY` is forced to `CRITICAL`. Once `RESOLVED`, the Driver
cannot add messages.

## 4. In-ride chat

Use Socket.IO, not a REST ticket:

1. `join_ride { rideId }`;
2. emit `message { message }`;
3. receive `new_chat_message`.

The `message` event requires a ride room.

## 5. Safety UI

- Show SOS prominently during an active trip.
- Confirm before sending.
- Show the current location and ride.
- After SOS, show "emergency contacts and Admin notified".
- Do not auto-resolve; only Admin resolves.

## 6. Errors

| Status | Cause |
|---|---|
| `400` | Invalid SOS, resolved ticket |
| `409` | Emergency contact limit or duplicate (section 1) |
| `403` | Not a ride participant, another Driver's ticket |
| `404` | Ride/ticket missing |
| `422` | Field validation |
| `429` | Rate limit |
