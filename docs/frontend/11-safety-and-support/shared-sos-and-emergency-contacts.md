# Shared: SOS and Emergency Contacts

## 1. Emergency contacts

| Rule | Value |
|---|---|
| Maximum | Platform setting `customers.emergency_contact.max_count`, default 3 |
| Customer routes | `/api/v1/customers/me/emergency-contacts`: list, add, edit, delete, set primary |
| Other roles (and older Customer apps) | `/api/v1/support/emergency-contacts`: add and list only |
| Phone number | Must be a valid number (Portugal is assumed without a `+` prefix); premium and shared-cost numbers are refused |
| Cooldown between adds | `customers.emergency_contact.add_cooldown_seconds`, default 60 |

Both route families store the same contacts and return the same errors:

| Status | Code | Cause |
|---|---|---|
| `409` | `CUSTOMER_EMERGENCY_CONTACT_LIMIT_REACHED` | The maximum is already saved |
| `409` | `CUSTOMER_EMERGENCY_CONTACT_DUPLICATE` | The number is already saved |
| `422` | `CUSTOMER_EMERGENCY_CONTACT_INVALID_PHONE` | The number cannot be used |
| `422` | `CUSTOMER_EMERGENCY_CONTACT_SELF_NUMBER` | It is the user's own verified number |
| `429` | `CUSTOMER_EMERGENCY_CONTACT_RATE_LIMITED` | Added too soon after the previous one |

The `CUSTOMER_` prefix is used for every role. Request and response shapes are in the
[Customer guide](customer-app-safety-and-support.md#1-emergency-contacts).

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
4. If the ride is assigned or under way, changes it to `EMERGENCY` (no `ride_status_updated` is sent).
   See [emergency rides](../09-rides-and-dispatch/shared-ride-lifecycle-and-fares.md#9-emergency-rides-sos).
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

Needs `admin:security-incident:manage`. `status`: `RESOLVED` or `FALSE_ALARM`. `notes` 3–500. Only
`ACTIVE` can be resolved. `400` if already resolved; `404` if missing. Closing the last open alert on a
ride returns it from `EMERGENCY` to its previous status.

## 6. UI rules

- SOS is a safety action; use a confirm step.
- Show the location and ride context.
- Explain that emergency contacts and Admin will be notified.
- Do not auto-resolve or auto-retry.
- Resolved/false alarm is final; contact support if more help is needed.
- Emergency contacts are not a substitute for local emergency services; keep the product wording
  clear.
