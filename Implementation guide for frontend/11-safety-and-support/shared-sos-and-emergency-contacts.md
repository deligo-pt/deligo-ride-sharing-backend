# Shared: SOS and Emergency Contacts

## 1. Emergency contacts

| Rule | Value |
|---|---|
| Maximum | 3 per user |
| Fields | `name` 1–100, `phoneNumber` 7–20, `relation` 1–50 |
| Delete endpoint | None |
| Response | `data.contact` / `data.contacts` + `total` |

A 4th contact is `400 BAD_REQUEST` with the maximum-3 message.

## 2. SOS

`POST /api/v1/safety/sos`

```json
{
  "rideId": "r1...",
  "lat": 38.7223,
  "lng": -9.1393
}
```

- `lat`/`lng` required.
- `rideId` optional.
- If `rideId` is supplied, the caller must be a participant. The route is Customer/Driver only.
- `initiatorRole` is `CUSTOMER` or `DRIVER` from the account role.
- Alert status starts `ACTIVE`.

## 3. Effects

1. Creates an `EmergencyAlert`.
2. Emits `sos_alert` to Socket.IO room `admin_security_desk`.
3. Sends an SMS to each saved emergency contact with a Google Maps link.
4. If the ride can transition, changes it to `EMERGENCY`.
5. Returns `smsSentTo` and `rideStatusUpdated`.

## 4. `sos_alert` payload

```json
{
  "alertId": "al1...",
  "initiatorId": "u1...",
  "initiatorName": "Maria Costa",
  "initiatorRole": "CUSTOMER",
  "rideId": "r1...",
  "lat": 38.7223,
  "lng": -9.1393,
  "mapsLink": "https://maps.google.com/?q=38.7223,-9.1393",
  "status": "ACTIVE",
  "createdAt": "2026-12-10T09:00:00.000Z"
}
```

## 5. Resolve

Admin only:

`PATCH /api/v1/safety/sos/:id/resolve`

```json
{
  "status": "RESOLVED",
  "notes": "Called the customer; help dispatched"
}
```

`status`: `RESOLVED` or `FALSE_ALARM`. `notes` 3–500. Only `ACTIVE` can be resolved.
`400` if already resolved; `404` if missing.

## 6. UI rules

- SOS is a safety action; use a confirm step.
- Show the location and ride context.
- Explain that emergency contacts and Admin will be notified.
- Do not auto-resolve or auto-retry.
- Resolved/false alarm is final; contact support if more help is needed.
- Emergency contacts are not a substitute for local emergency services; keep the product wording
  clear.
