# Shared: Realtime Events

Socket.IO is used for live ride status, location, chat, notifications and SOS.

## 1. Connection

Authenticate with the access token:

```js
const socket = io(serverUrl, {
  auth: { token: accessToken },
  transports: ['polling', 'websocket'],
  withCredentials: true,
});
```

The server verifies the token and that the session is active. A missing/invalid token fails the
connection.

## 2. Rooms and permissions

The server decides who is in a room. Clients can only ask to join a ride room.

| Room | Who is in it | How |
|---|---|---|
| `user_<userId>` | The user | On connection |
| `session_<sessionId>` | That sign-in | On connection |
| `driver_dispatch_<driverProfileId>` | The Driver | On connection; carries `driver_offer` |
| `admin_security_desk` | Admins holding `admin:security-incident:view` (`SUPER_ADMIN` holds every permission) | On connection; reconnect after the permission is granted |
| `ride_<rideId>` | See below | After `join_ride` |

`join_ride` lets in:

| Caller | Condition |
|---|---|
| Customer | It is their ride |
| Driver | They are the assigned Driver |
| Admin | Holds `admin:ride:view` |
| TVDE Operator | The ride belongs to their Operator, which is `APPROVED` |
| Fleet Manager | `ACTIVE` membership of that `APPROVED` Operator, with the `DRIVER_VIEW` permission |

Anyone else gets `error` `{ "message": "Ride not found or you are not allowed to join it." }`. A
Driver offered a ride but not yet assigned cannot join. A plain `ADMIN` role grants neither admin
room.

## 3. Client-to-server events

| Event | Payload | Notes |
|---|---|---|
| `notification_subscribe` | none | Joins the user room |
| `join_ride` | `{ rideId }` | See [room permissions](#2-rooms-and-permissions) |
| `driver_location_update` | `{ lat, lng, heading?, speed? }` | Driver only |
| `message` | `{ message }` | Requires a ride room; anyone who joined the room can send, viewers included |

## 4. Server-to-client events

| Event | Payload |
|---|---|
| `room_joined` | `{ room }` |
| `notification` | `{ id, title, message, type, data, timestamp }` |
| `ride_status_updated` | `{ rideId, status, updatedBy, reason?, timestamp }` |
| `live_location` | `{ driverId, lat, lng, heading?, speed?, timestamp }` |
| `new_chat_message` | `{ senderId, senderRole, message, timestamp }` |
| `sos_alert` | `{ alertId, initiatorId, initiatorName, initiatorRole, rideId, lat, lng, mapsLink, status, createdAt }` |
| `error` | `{ message }` |

## 5. Rules

- `join_ride` fails for anyone not listed in [section 2](#2-rooms-and-permissions).
- Operator, Fleet Manager and Admin viewer screens should not offer a chat box unless that is intended:
  the server would deliver their messages to the Customer and Driver.
- `live_location.driverId` is the **DriverProfile id**, not the User id (ADR-002).
- Entering `EMERGENCY` is **not** announced with `ride_status_updated`. Leaving it is: once no active
  SOS alert is left, the ride returns to its previous status and the event is sent. See
  [emergency rides](../09-rides-and-dispatch/shared-ride-lifecycle-and-fares.md#9-emergency-rides-sos).
- `live_location` comes only from the Driver app's `driver_location_update` event.
  `PATCH /rides/location` emits nothing.
- `driver_location_update` is refused for non-Drivers.
- Chat requires `join_ride`; otherwise `error`.
- `sos_alert` is only delivered to the Admin security desk room.
- The server also persists notifications; the socket event is not the only copy.
- Always reconcile a socket event with `GET /rides/:id` or `GET /notifications` after reconnect.

## 6. UI rules

- Reconnect with backoff; do not create duplicate sockets.
- Rejoin the ride room after reconnect.
- Treat `ride_status_updated` as a hint, then fetch the ride.
- Show `sos_alert` for Admins immediately and link to the map.
- Do not use socket events as the source of truth for monetary values.
