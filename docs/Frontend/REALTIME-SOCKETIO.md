# Real-time Communication (Socket.IO)

## Navigation

- Overview
- Connecting
- Authentication
- Rooms
- Events Sent by the Client
- Events Sent by the Server
- Which Action Sends Which Event
- Event Payloads
- Reconnection
- Disconnection and Logout
- Error Handling
- Limits and Not Verified Items

Related Documentation: Authentication and Roles, Ride Management, Notifications, Safety and SOS, Common Workflows, Getting Started.

## Overview

The backend runs a Socket.IO server on the same host and port as the HTTP API. It is used for live ride status, live driver position during a ride, ride chat, in-app notifications and the Admin SOS desk. The REST API stays the source of truth: socket events are not stored and are not replayed, so a client that misses an event must reload the data with REST.

| Use | Event | Panels |
|---|---|---|
| Ride status changes | `ride_status_updated` | Customer, Driver, Admin |
| Driver position during a ride | `driver_location_update` (send), `live_location` (receive) | Driver sends, Customer and Admin receive |
| Ride chat | `message` (send), `new_chat_message` (receive) | Customer, Driver, Admin |
| In-app notifications | `notification` | All panels |
| Admin SOS desk | `sos_alert` | Admin, Super Admin |

## Connecting

| Item | Value |
|---|---|
| URL | The server root, not `/api/v1`. For example `http://localhost:3000` locally. |
| Path | The Socket.IO default `/socket.io`. No custom path is set. |
| Transports | `polling` and `websocket` (both are enabled; the client may upgrade). |
| Allowed origins | The same allow-list as the HTTP API (`CORS_ORIGIN`), with credentials allowed. |
| Library | Any Socket.IO v4 client (`socket.io-client`). The backend version is not pinned in this documentation (Needs backend confirmation if you must match a client version). |

```ts
import { io } from 'socket.io-client';

const socket = io(SERVER_URL, {
  // A function is called on every (re)connect attempt, so a refreshed token is used.
  auth: (cb) => cb({ token: getAccessToken() }),
  transports: ['websocket', 'polling'],
});
```

## Authentication

- The access token is checked **once**, during the handshake. Send it as `auth.token`, or as an `Authorization: Bearer <token>` header (a `Bearer ` prefix on `auth.token` is also accepted).
- The same checks as the HTTP API apply: valid signature, not revoked, account usable, role unchanged, session active.
- A failed handshake produces a `connect_error` on the client with a message that starts with `Socket authentication failed:` followed by the reason (for example `No access token provided` or `Invalid or expired token`).
- The token is not checked again while the socket stays connected. An expired access token does **not** close an open connection. A revoked session or account does (see Disconnection and Logout).

## Rooms

| Room | Joined | Purpose |
|---|---|---|
| `user_<userId>` | Automatically on connect | Notifications for this user (`notification`). |
| `session_<sessionId>` | Automatically on connect | Used by the server to disconnect the sockets of one session. |
| `admin_security_desk` | Automatically on connect, for `ADMIN` and `SUPER_ADMIN` | SOS alerts (`sos_alert`). |
| `ride_<rideId>` | By sending `join_ride` | Ride status, live location and chat for one ride. |

Rooms are not kept across a reconnect. After every (re)connect the client must send `join_ride` again for the ride it is showing.

## Events Sent by the Client

| Event | Payload | Who | Result |
|---|---|---|---|
| `join_ride` | `{ "rideId": "<uuid>" }` (a plain string is also accepted) | Customer or Driver of the ride, or an Admin | Joins `ride_<rideId>` and answers `room_joined`. Otherwise `error`. |
| `notification_subscribe` | none | Any | Joins `user_<userId>` (already joined) and answers `room_joined`. Optional. |
| `driver_location_update` | `{ "lat": number, "lng": number, "heading"?: number, "speed"?: number }` | `DRIVER` only | Relays `live_location` to the other members of every ride room this socket has joined. |
| `message` | `{ "message": "text" }` (a plain string is also accepted) | Any member of a ride room | Relays `new_chat_message` to everyone in the ride rooms this socket has joined, including the sender. |

## Events Sent by the Server

| Event | Payload | Sent to | Sent when |
|---|---|---|---|
| `room_joined` | `{ room }` | The requesting socket | After `join_ride` or `notification_subscribe`. |
| `notification` | `{ id, title, message, type, data, timestamp }` | `user_<userId>` | A notification is created for the user (see Notifications). |
| `ride_status_updated` | `{ rideId, status, updatedBy, reason, timestamp }` | `ride_<rideId>` | See Which Action Sends Which Event. |
| `live_location` | `{ driverId, lat, lng, heading, speed, timestamp }` | The other members of the ride rooms of the sending Driver | After `driver_location_update`. |
| `new_chat_message` | `{ senderId, senderRole, message, timestamp }` | The ride rooms of the sender | After `message`. |
| `sos_alert` | `{ alertId, initiatorId, initiatorName, initiatorRole, rideId, lat, lng, mapsLink, status, createdAt }` | `admin_security_desk` | An SOS alert is created (see Safety and SOS). |
| `error` | `{ message }` | The requesting socket | A client event was refused (see Error Handling). |

## Which Action Sends Which Event

| REST action | Socket event | Notes |
|---|---|---|
| Accept a ride | `ride_status_updated` with `ACCEPTED`, `updatedBy: DRIVER` | The Customer must already be in the ride room. |
| Update ride status (arrived, started, completed) | `ride_status_updated` with the new status | |
| Cancel my ride | `ride_status_updated` with `CANCELLED`, `updatedBy` `CUSTOMER` or `DRIVER` | |
| Cancel any ride (Admin) | `ride_status_updated` with `CANCELLED`, `updatedBy: ADMIN` | |
| Scheduled ride expires | `ride_status_updated` with `CANCELLED`, `updatedBy: SYSTEM` | Sent by a background job. |
| Request a ride | none | The Customer joins the ride room after the response. Dispatched Drivers get a `notification` of type `RIDE_REQUEST`. |
| Trigger an SOS alert | `sos_alert` to the Admin desk | A ride moved to `EMERGENCY` by an SOS alert does **not** send `ride_status_updated`. Reload the ride with REST. |
| Any event that creates a notification | `notification` | Also stored for `GET /notifications`. |

## Event Payloads

```json
{
  "rideId": "<uuid>",
  "status": "ACCEPTED",
  "updatedBy": "DRIVER",
  "reason": null,
  "timestamp": "2026-12-05T09:30:00.000Z"
}
```

`status` is a ride status (`SCHEDULED`, `REQUESTED`, `ACCEPTED`, `DRIVER_ARRIVED`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`, `EMERGENCY`). `updatedBy` is `DRIVER`, `CUSTOMER`, `ADMIN` or `SYSTEM`. `reason` is set for cancellations.

```json
{
  "id": "<notification id>",
  "title": "Driver found",
  "message": "Your driver is on the way.",
  "type": "RIDE_ACCEPTED",
  "data": { "rideId": "<uuid>" },
  "timestamp": "2026-12-05T09:30:00.000Z"
}
```

`type` is one of `RIDE_REQUEST`, `RIDE_ACCEPTED`, `RIDE_COMPLETED`, `RIDE_CANCELLED`, `RIDE_UPDATE`, `PAYMENT`, `PROMO`, `SYSTEM`, `SECURITY`. `data` is `null` or an object whose content depends on the type (Not verified for every type).

```json
{
  "driverId": "<user id>",
  "lat": 38.7223,
  "lng": -9.1393,
  "heading": 90,
  "speed": 12.5,
  "timestamp": "2026-12-05T09:30:05.000Z"
}
```

`heading` and `speed` are present only when the Driver sent them. `driverId` is the Driver's **user** id.

```json
{
  "alertId": "<id>",
  "initiatorId": "<user id>",
  "initiatorName": "Ana Silva",
  "initiatorRole": "CUSTOMER",
  "rideId": null,
  "lat": 38.7223,
  "lng": -9.1393,
  "mapsLink": "https://www.google.com/maps?q=38.7223,-9.1393",
  "status": "ACTIVE",
  "createdAt": "2026-12-05T09:31:00.000Z"
}
```

The values above are examples of the payload shape. `mapsLink` is built by the backend; its exact format is Not verified here.

## Reconnection

1. Socket.IO reconnects by itself. Supply the token with a function (see Connecting) so each attempt uses a current access token. If the access token expired while offline, refresh it first with `POST /auth/refresh`; a handshake with an expired token fails.
2. After the `connect` event (the first one and every reconnect), send `join_ride` for the ride on screen. Rooms are not restored by the server.
3. Reload the state with REST, because events sent while the client was offline are lost: `GET /rides/:id` for the ride and `GET /notifications` for the inbox.
4. A repeated `connect_error` with an authentication message means the session ended: stop retrying and send the user to sign-in.

## Disconnection and Logout

- The server disconnects the sockets of a session when that session is revoked (logout, revoking one session) and of all of a user's sessions when access is ended for the whole user (logout from all devices, password change or reset, suspension, block, deactivation).
- The client sees a normal `disconnect` event. It cannot tell the reason from the event. Check with REST (`POST /auth/refresh`): a `401` means the session ended.
- Call `socket.disconnect()` when the user signs out, and open a new connection after the next sign-in.

## Error Handling

| Situation | What the client receives |
|---|---|
| Handshake rejected | `connect_error` (message starts with `Socket authentication failed:`). No connection is made. |
| `join_ride` without a ride id | `error`: `join_ride requires { "rideId": "your-ride-id" }.` |
| `join_ride` for a ride that does not exist or is not yours (and you are not an Admin) | `error`: `Ride not found or you are not a participant.` |
| `join_ride` and the database fails | `error`: `Server error joining ride room.` |
| `driver_location_update` from a non-Driver | `error`: `Only drivers may emit driver_location_update.` |
| `driver_location_update` without numeric `lat` and `lng` | `error`: `driver_location_update requires numeric lat and lng.` |
| `message` that is empty or not a string | `error`: `message payload must contain a non-empty string.` |
| `message` before joining a ride room | `error`: `You are not in a ride room. Send join_ride first.` |

The `error` event carries only a `message`. There is no error code and no acknowledgement callback, so a refused event is only known from the `error` event. Do not parse the text: show a generic message and fix the call.

## Limits and Not Verified Items

- Only the position sent with `PATCH /rides/location` (REST) is stored for finding Drivers. `driver_location_update` over the socket only relays the position to ride rooms and updates nothing else. A Driver app that wants to be found by new rides must keep calling the REST endpoint.
- Chat messages are relayed only. They are not stored, so there is no chat history API.
- `driver_location_update` does not check that the Driver is the Driver of the ride, only that the socket has joined the ride room (which requires being a participant or an Admin).
- No rate limit on socket events was found in the code (Needs backend confirmation).
- Whether an `ack` or a heartbeat setting other than the Socket.IO defaults is used: Not verified.
