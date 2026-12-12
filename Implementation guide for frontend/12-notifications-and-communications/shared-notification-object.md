# Shared: Notification Object and Types

## 1. REST object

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

| Field | Notes |
|---|---|
| `body` | The message text; the socket uses `message` |
| `data` | JSON deep-link payload, nullable |
| `isRead` / `readAt` | Server-owned read state |
| `userId` | Owner |

## 2. Types

| Type | Typical use |
|---|---|
| `RIDE_REQUEST` | New ride offered to a Driver |
| `RIDE_ACCEPTED` | Driver accepted |
| `RIDE_COMPLETED` | Trip finished |
| `RIDE_CANCELLED` | Trip cancelled |
| `RIDE_UPDATE` | Arrived/started/status |
| `PAYMENT` | Payment/wallet |
| `PROMO` | Promotion |
| `SYSTEM` | General/approval/support |
| `SECURITY` | Account status/override |

The enum is closed; unknown values should be rendered as a generic notification.

## 3. REST list

`data.notifications[]`, `data.pagination`, `data.unreadCount`. There is no top-level `meta`.

## 4. Socket event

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

The socket field is `message`; the REST field is `body`. Map explicitly.

## 5. Deep links

Use `data` ids:

| Type | Likely link |
|---|---|
| `RIDE_*` | `data.rideId` |
| `SYSTEM` approval | `data.ticketId`, `data.documentRecordId`, `data.documentType` |
| `SECURITY` | Account/support |
| `PROMO` | Promo screen |
| `PAYMENT` | Wallet/ledger |

## 6. UI rules

- Sort newest first.
- Show unread badge from `unreadCount`.
- Mark read on open; refresh the badge.
- Handle `data: null`.
- Do not assume every notification has a `rideId`.
