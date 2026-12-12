# 12 — Notifications and Communications

This folder covers the in-app notification inbox, read state, push device tokens, Admin broadcasts,
test SMS and the realtime `notification` event.

Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Customer and Driver app: inbox](customer-and-driver-inbox.md) | List, unread filter, mark read/all read |
| [Admin panel: broadcast and test SMS](admin-panel-broadcast-and-test-sms.md) | Broadcast by role, test SMS |
| [Shared: notification object](shared-notification-object.md) | Fields, types, pagination |
| [Shared: push device tokens](shared-push-device-tokens.md) | FCM token lifecycle |
| [Shared: realtime notification events](shared-realtime-notification-events.md) | Socket payloads and reconnect |

## 2. Endpoint map

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/notifications` | Any signed-in role |
| PATCH | `/api/v1/notifications/read-all` | Any signed-in role |
| PATCH | `/api/v1/notifications/:id/read` | Any signed-in role |
| PATCH | `/api/v1/users/fcm-token` | Any signed-in role |
| POST | `/api/v1/notifications/broadcast` | Admin |
| POST | `/api/v1/notifications/test-sms` | Admin |

## 3. Important response shape

`GET /notifications` puts pagination and unread count **inside `data`**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Notifications retrieved successfully",
  "data": {
    "notifications": [],
    "pagination": { "page": 1, "limit": 20, "total": 0, "totalPages": 0 },
    "unreadCount": 0
  }
}
```

There is no top-level `meta`.

## 4. Notification object

The database/API field is `body`, not `message`:

```json
{
  "id": "n1...",
  "userId": "u1...",
  "type": "RIDE_UPDATE",
  "title": "Driver found",
  "body": "A driver accepted your ride.",
  "data": { "rideId": "r1...", "status": "DRIVER_ASSIGNED" },
  "isRead": false,
  "readAt": null,
  "createdAt": "2026-12-10T09:00:00.000Z",
  "updatedAt": "2026-12-10T09:00:00.000Z"
}
```

The Socket.IO event uses `message` instead of `body`; map it in the client.

## 5. Types

`RIDE_REQUEST`, `RIDE_ACCEPTED`, `RIDE_COMPLETED`, `RIDE_CANCELLED`, `RIDE_UPDATE`, `PAYMENT`,
`PROMO`, `SYSTEM`, `SECURITY`.
