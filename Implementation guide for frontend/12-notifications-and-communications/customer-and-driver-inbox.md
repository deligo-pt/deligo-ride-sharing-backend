# Customer and Driver App: Notification Inbox

For the customer and Driver apps. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. List notifications

### `GET /api/v1/notifications`

Query: `page?` (default 1), `limit?` (default 20, max 100), `unread?` (`true` to show unread only;
omitted/false shows all).

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Notifications retrieved successfully",
  "data": {
    "notifications": [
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
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 1,
      "totalPages": 1
    },
    "unreadCount": 1
  }
}
```

- Newest first.
- `unreadCount` is the total unread count for the user, not just this page.
- Pagination is `data.pagination`; there is no `meta`.

## 2. Mark one as read

### `PATCH /api/v1/notifications/:id/read`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Notification marked as read",
  "data": {
    "notification": {
      "id": "n1...",
      "isRead": true,
      "readAt": "2026-12-10T09:05:00.000Z"
    }
  }
}
```

- Already read: returns the same record without error.
- Not yours / missing: `404 NOT_FOUND`.

## 3. Mark all as read

### `PATCH /api/v1/notifications/read-all`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "All notifications marked as read",
  "data": {
    "updatedCount": 3
  }
}
```

## 4. Push token

`PATCH /api/v1/users/fcm-token` with `{ "fcmToken": "..." }`.

- Saves the token to the current user.
- Removes the same token from any other user.
- Logout can clear it; logout-all clears it.
- `clearFcmToken: false` on logout keeps it.

## 5. Realtime

A connected Socket.IO client receives a `notification` event:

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

The socket uses `message`; the REST record uses `body`.

## 6. UI rules

- Show an unread badge from `unreadCount`.
- Refresh the list after mark-read/read-all.
- On a socket event, increment/refresh the badge and prepend the item.
- Reconcile after reconnect with `GET /notifications`.
- Notification `data` carries ids; use them to deep-link.
- Do not treat a push notification as the only delivery; the inbox is durable.

## 7. Errors

| Status | Cause |
|---|---|
| `401` | Missing/expired token |
| `404` | Notification id not yours |
| `422` | Bad page/limit/id |
| `429` | Rate limit |
