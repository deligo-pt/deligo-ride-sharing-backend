# Safety and SOS

## Navigation

- Module Purpose
- Panels That Use This Module
- Alert Statuses
- API Index and API Reference
- Related Modules and Frontend Implementation Notes

Related Documentation: Ride Management, Real-time Communication (Socket.IO), Support, Common Workflows.

## Module Purpose

Safety and SOS lets a Customer or Driver raise an emergency alert, keep emergency contacts, and lets Admins watch and close alerts.

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| Customer Panel | Trigger an SOS alert. Add and list emergency contacts. |
| Driver Panel | Trigger an SOS alert. Add and list emergency contacts. |
| TVDE Operator Panel, Fleet Manager Panel | Add and list emergency contacts (any signed-in account can). They cannot raise an SOS. |
| Admin Panel | List active alerts, receive live `sos_alert` events, resolve alerts. |
| Super Admin Panel | Everything the Admin Panel can do. |

## Alert Statuses

| Status | Meaning |
|---|---|
| `ACTIVE` | Raised and not handled yet. |
| `RESOLVED` | An Admin handled it. |
| `FALSE_ALARM` | An Admin closed it as a false alarm. |

An alert moves only from `ACTIVE` to `RESOLVED` or `FALSE_ALARM`. Closed alerts cannot be reopened.

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Trigger an SOS alert | POST | `/api/v1/safety/sos` | Customer Panel, Driver Panel |
| Add an emergency contact | POST | `/api/v1/support/emergency-contacts` | All panels |
| List my emergency contacts | GET | `/api/v1/support/emergency-contacts` | All panels |
| Active SOS alerts | GET | `/api/v1/safety/sos/active` | Admin Panel, Super Admin Panel |
| Resolve an SOS alert | PATCH | `/api/v1/safety/sos/:id/resolve` | Admin Panel, Super Admin Panel |

## API Reference

### Trigger an SOS alert

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/safety/sos` |
| **Purpose** | Lets a Customer or Driver raise an emergency alert from the app. |
| **Used by** | Customer Panel, Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER`, `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 08 - Shared Resources › Safety (SOS) › Trigger an SOS alert |

**Raises a real emergency alert**: admins are notified live and an SMS goes to your saved emergency contacts (the SMS can be disabled in a local setup). Add `rideId` to also move the ride to EMERGENCY. Test only against a local backend.

**Request body**

```json
{
  "lat": 38.7223,
  "lng": -9.1393
}
```

- `rideId` (UUID, optional): the ride the emergency belongs to; must be yours.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `lat` | number | Yes | Between -90 and 90. |
| `lng` | number | Yes | Between -180 and 180. |
| `rideId` | string (UUID) | No | The ride the emergency belongs to. Must be a valid UUID. |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "SOS alert triggered successfully",
  "data": {
    "alert": {
      "id": "e9f0a1b2-c3d4-4e5f-8071-8293a4b5c6d7",
      "rideId": null,
      "initiatorId": "<user id>",
      "initiatorRole": "CUSTOMER",
      "lat": 38.7223,
      "lng": -9.1393,
      "status": "ACTIVE",
      "resolvedById": null,
      "notes": null,
      "createdAt": "2026-01-01T10:00:00.000Z",
      "updatedAt": "2026-01-01T10:00:00.000Z",
      "initiator": {
        "id": "<user id>",
        "firstName": "Ana",
        "lastName": "Silva",
        "phone": "+351912345678"
      }
    },
    "smsSentTo": 2,
    "rideStatusUpdated": false
  }
}
```

- `smsSentTo` is a **number**: how many emergency contacts were texted successfully.
- `rideStatusUpdated` is a **boolean**: `true` only when a `rideId` was sent and the ride was moved to `EMERGENCY` (see *Ride status transitions*).
- `alert` is the alert record: `id`, `rideId` (`null` without a ride), `initiatorId`, `initiatorRole` (`CUSTOMER` or `DRIVER`), `lat`, `lng`, `status`, `resolvedById`, `notes`, `createdAt`, `updatedAt`, plus an `initiator` object (`id`, `firstName`, `lastName`, `phone`).

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 403 | `FORBIDDEN` | The `rideId` is not your ride. |
| 404 | `NOT_FOUND` | No such ride / user. |
| 422 | `VALIDATION_ERROR` | Coordinates out of range. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- With `rideId`, the caller must be the ride's Customer or assigned Driver (`403`); an unknown ride is `404`.
- The ride moves to `EMERGENCY` only if the transition is allowed from its current status (`ACCEPTED`, `DRIVER_ARRIVED` or `IN_PROGRESS`). Otherwise the alert is still created and `rideStatusUpdated` is `false`.
- An alert is created even when the user has no emergency contacts (`smsSentTo: 0`).
- SMS sending is best effort: a failed SMS does not fail the request; `smsSentTo` counts the successful ones.

**Side effects**

- Creates an `ACTIVE` emergency alert.
- Emits the socket event `sos_alert` to the `admin_security_desk` room, which every connected Admin and Super Admin has joined.
- Texts every saved emergency contact the initiator's name and a maps link to the location.
- May set the ride to `EMERGENCY` in the database. No `ride_status_updated` event is sent for this change (checked in the SOS code path), so the other participant is not told by socket: reload the ride.

**Frontend integration notes (recommendations)**

- Make the SOS button reachable in one or two taps, send the current GPS position, and show a confirmation. Do not block the request on a ride lookup.
- Tell the user how many contacts were reached (`smsSentTo`), and suggest adding contacts when it is 0.
- Prompt users to add emergency contacts in advance (see *Add an emergency contact*).

Related Documentation: API Error Handling.

### Add an emergency contact

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/support/emergency-contacts` |
| **Purpose** | Saves a person who is texted if the user raises an SOS. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 08 - Shared Resources › Reviews and support › Add an emergency contact |

Adds a person who is texted when you raise an SOS. (Sharing a ride sends nothing to emergency contacts.) At most **3** contacts per account.

**Request body**

```json
{
  "name": "Maria Silva",
  "phoneNumber": "+351912345678",
  "relation": "Sister"
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `name` | string | Yes | 1 to 100 characters. |
| `phoneNumber` | string | Yes | 7 to 20 characters. No other format check. |
| `relation` | string | Yes | 1 to 50 characters (for example "Sister"). |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Emergency contact added successfully",
  "data": {
    "contact": {
      "id": "<uuid>",
      "name": "Maria Silva",
      "phoneNumber": "+351912345678",
      "relation": "Sister"
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | You can only add up to 3 emergency contacts. |
| 422 | `VALIDATION_ERROR` | Field length out of range. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Business rules (backend)**

- At most 3 contacts per user. A fourth answers `400 BAD_REQUEST`.
- There is no endpoint to edit or delete a contact. The phone number is stored as given, so ask for the international format (for example `+351...`) so that the SMS can be delivered (recommendation).

**Side effects**

- Saves the contact. The person is not contacted or asked to confirm.

**Frontend integration notes (recommendations)**

- Disable the add button after three contacts. Warn the user that deletion is not available yet.

Related Documentation: API Error Handling.

### List my emergency contacts

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/support/emergency-contacts` |
| **Purpose** | Shows the user's saved emergency contacts. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 08 - Shared Resources › Reviews and support › List my emergency contacts |

Your emergency contacts (oldest first). There is no delete endpoint yet.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Emergency contacts retrieved successfully",
  "data": {
    "contacts": [
      {
        "id": "<uuid>",
        "name": "Maria Silva",
        "phoneNumber": "+351912345678",
        "relation": "Sister"
      }
    ],
    "total": 1
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Business rules (backend)**

- Oldest first. Not paginated.

**Frontend integration notes (recommendations)**

- Show the list in the safety settings screen and next to the SOS button.

Related Documentation: API Error Handling.

### Active SOS alerts

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/safety/sos/active` |
| **Purpose** | Loads the open alerts for the security desk. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › Support and safety › Active SOS alerts |

Open SOS alerts. New alerts also arrive live on the `admin_security_desk` Socket.IO room (see Real-time Communication (Socket.IO)).

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Active safety alerts retrieved successfully",
  "data": {
    "alerts": [
      {
        "id": "e9f0a1b2-c3d4-4e5f-8071-8293a4b5c6d7",
        "status": "ACTIVE"
      }
    ],
    "total": 1
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Returns alerts with status `ACTIVE`, newest first, with the initiator's name, phone and role. Not paginated.

**Frontend integration notes (recommendations)**

- Load this list when the desk opens, then add new alerts from the `sos_alert` socket event. Re-load after a reconnect, because events sent while disconnected are not replayed.

Related Documentation: API Error Handling.

### Resolve an SOS alert

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/safety/sos/:id/resolve` |
| **Purpose** | Closes an alert after the Admin has handled it. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `id` - the alert id (opaque string; the backend only checks it is not empty). An unknown id answers `404`. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › Support and safety › Resolve an SOS alert |

Closes an alert (`alertId`) as resolved or as a false alarm.

**Request body**

```json
{
  "status": "RESOLVED",
  "notes": "Customer confirmed safe by phone."
}
```

- `status`: RESOLVED | FALSE_ALARM. `notes`: 3-500 characters.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `status` | enum | Yes | `RESOLVED` or `FALSE_ALARM`. |
| `notes` | string | Yes | 3 to 500 characters. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Safety alert resolved successfully",
  "data": {
    "alert": {
      "id": "e9f0a1b2-c3d4-4e5f-8071-8293a4b5c6d7",
      "status": "RESOLVED"
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such alert. |
| 400 | `BAD_REQUEST` | The alert was already resolved or dismissed. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- Only an `ACTIVE` alert can be closed. A closed alert answers `400 BAD_REQUEST`.
- The alert stores who closed it and the notes.

**Side effects**

- Updates the alert. The ride status is not changed back, and no notification is sent to the initiator (Not verified for other services).

**Frontend integration notes (recommendations)**

- Require notes and show the outcome choice as two clear options.

Related Documentation: API Error Handling.

## Related Modules

- Ride Management: an SOS with a `rideId` can move the ride to `EMERGENCY`.
- Real-time Communication (Socket.IO): the `sos_alert` event.
- Support: tickets of type `SAFETY` are always `CRITICAL`.

## Frontend Implementation Notes

- The emergency contact routes live under `/support/emergency-contacts` in the backend, but they belong to safety in the UI.
- The security desk must handle both the live event and the HTTP list; events are not replayed after a disconnect.
- Never test SOS against a production backend: it texts real contacts and alerts the real security desk.
