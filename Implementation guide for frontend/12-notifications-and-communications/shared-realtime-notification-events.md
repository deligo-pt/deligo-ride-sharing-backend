# Shared: Realtime Notification Events

## 1. Connect

Authenticate the Socket.IO connection with the access token:

```js
const socket = io(serverUrl, {
  auth: { token: accessToken },
  transports: ['polling', 'websocket'],
  withCredentials: true,
});
```

The server verifies the token and the session. A revoked/expired token fails the connection.

## 2. Rooms

| Room | Joined |
|---|---|
| `user_<userId>` | Automatically on connection |
| `session_<sessionId>` | Automatically on connection |
| `admin_security_desk` | Admins holding `admin:security-incident:view`, on connection |

`notification_subscribe` rejoins `user_<userId>` and emits `room_joined`. Ride and dispatch rooms are
described in [rooms and permissions](../11-safety-and-support/shared-realtime-events.md#2-rooms-and-permissions).

## 3. `notification` payload

```json
{
  "id": "n1...",
  "title": "Driver found",
  "message": "A driver accepted your ride.",
  "type": "RIDE_UPDATE",
  "data": { "rideId": "r1...", "status": "DRIVER_ASSIGNED" },
  "timestamp": "2026-12-10T09:00:00.000Z"
}
```

## 4. Behaviour

- The server also persists the notification; the event can be missed.
- On reconnect, fetch `GET /notifications` and reconcile by `id`.
- Deduplicate by `id`.
- Use `data` to deep-link.
- `timestamp` is when the event was emitted, not necessarily the database `createdAt`.

## 5. Other realtime events

| Event | Use |
|---|---|
| `ride_status_updated` | Ride state |
| `live_location` | Driver location |
| `new_chat_message` | In-ride chat |
| `sos_alert` | Admin security desk |
| `error` | Socket error |

## 6. UI rules

- Show the badge from the REST `unreadCount`, not a local counter only.
- Increment/prepend on a socket event.
- Refresh after reconnect.
- Do not retry a failed socket auth with the same expired token; refresh first.
