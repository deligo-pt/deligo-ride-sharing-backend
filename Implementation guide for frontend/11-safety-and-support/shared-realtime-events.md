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

## 2. Rooms

| Room | Joined when |
|---|---|
| `user_<userId>` | On connection |
| `session_<sessionId>` | On connection |
| `admin_security_desk` | On connection for `ADMIN`/`SUPER_ADMIN` |
| `ride_<rideId>` | After `join_ride` and participant/Admin check |

## 3. Client-to-server events

| Event | Payload | Notes |
|---|---|---|
| `notification_subscribe` | none | Joins the user room |
| `join_ride` | `{ rideId }` | Participant/Admin only |
| `driver_location_update` | `{ lat, lng, heading?, speed? }` | Driver only |
| `message` | `{ message }` | Requires a ride room |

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

- `join_ride` fails for a non-participant/non-Admin.
- `live_location.driverId` is the **DriverProfile id**, not the User id (ADR-002).
- A ride in `EMERGENCY` returns to its previous status once no active SOS alert is left on it,
  announced with `ride_status_updated`.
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
