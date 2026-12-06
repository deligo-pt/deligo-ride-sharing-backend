# Notifications

## Navigation

- Module Purpose
- Panels That Use This Module
- Delivery Channels
- Notification Types
- API Index and API Reference
- Related Modules and Frontend Implementation Notes

Related Documentation: Real-time Communication (Socket.IO), Ride Management, Driver and KYC, Support, Authentication and Roles.

## Module Purpose

Notifications covers the in-app inbox, the device push token, and admin broadcast messages. The backend creates most notifications itself as side effects of other actions (rides, KYC, support, account status).

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| Customer, Driver, TVDE Operator, Fleet Manager panels | Save the push token, read and mark notifications, receive live `notification` events. |
| Admin Panel | Everything above, plus broadcast to a role and send a test SMS. |
| Super Admin Panel | Everything the Admin Panel can do. |

## Delivery Channels

When the backend notifies a user it can use five channels. Most notifications use the first three.

| Channel | What the user gets |
|---|---|
| `IN_APP` | A stored notification, readable with *List my notifications*. |
| `WEBSOCKET` | A live `notification` event to the user's connected apps. |
| `PUSH` | A Firebase push to the saved FCM token. |
| `SMS` | A text message to the user's phone, if the user has one. |
| `EMAIL` | An e-mail to the user's address. Used for the ride receipt. |

A failure in one channel does not stop the others, and it does not fail the action that caused it.

## Notification Types

| `type` | Sent when |
|---|---|
| `RIDE_REQUEST` | A new ride is offered to a nearby driver. |
| `RIDE_ACCEPTED` | A driver accepted the Customer's ride. |
| `RIDE_UPDATE` | The driver arrived, started or completed the trip. |
| `RIDE_CANCELLED` | A ride was cancelled by the other participant, an Admin, or the system. |
| `RIDE_COMPLETED` | The receipt e-mail and SMS. Not stored in the inbox, because it uses only the e-mail and SMS channels. |
| `SYSTEM` | KYC approved or rejected, vehicle review, support reply or resolution, broadcast messages. |
| `SECURITY` | Account suspended, deactivated, reactivated, blocked or unblocked, and driver suspension after KYC review. |
| `PAYMENT`, `PROMO` | Defined in the data model. No backend code path sends them today (Not verified for future use). |

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Save my push (FCM) token | PATCH | `/api/v1/users/fcm-token` | All panels |
| List my notifications | GET | `/api/v1/notifications` | All panels |
| Mark all notifications as read | PATCH | `/api/v1/notifications/read-all` | All panels |
| Mark one notification as read | PATCH | `/api/v1/notifications/:id/read` | All panels |
| Broadcast a notification | POST | `/api/v1/notifications/broadcast` | Admin Panel, Super Admin Panel |
| Send a test SMS | POST | `/api/v1/notifications/test-sms` | Admin Panel, Super Admin Panel |

## API Reference

### Save my push (FCM) token

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/users/fcm-token` |
| **Purpose** | Registers the device's Firebase Cloud Messaging token so the backend can send push notifications to this user. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 08 - Shared Resources › Profile and push token › Save my push (FCM) token |

Registers this device for push notifications. A token belongs to one account: saving it moves it from any other account.

**Request body**

```json
{
  "fcmToken": "example-fcm-device-token"
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `fcmToken` | string | Yes | Not empty. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "FCM token saved successfully",
  "data": {
    "message": "FCM token saved successfully."
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | `fcmToken` empty. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Business rules (backend)**

- One token per user: the new token replaces the old one.
- If the same token was saved by another user (for example a shared device), it is removed from that user, so a push goes only to the latest account on the device.
- `POST /auth/logout` can also send `fcmToken` or `clearFcmToken` to remove the token at sign-out (see Authentication and Roles).

**Side effects**

- Updates `fcmToken` on the user record. Push delivery itself is not verified by this call.

**Frontend integration notes (recommendations)**

- Send the token after every sign-in and whenever Firebase rotates it.
- Request notification permission before calling Firebase; call this endpoint only when a token exists.

Related Documentation: API Error Handling.

### List my notifications

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/notifications` |
| **Purpose** | Loads the user's inbox for a notification screen and the unread badge. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | `page` (integer, optional) - Default 1.; `limit` (integer, optional) - Default 20, max 100.; `unread` ("true" \| "false", optional) - `true` returns only unread notifications. |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 08 - Shared Resources › Notifications › List my notifications |

Your inbox. **Pagination is in `data.pagination`** (with `totalPages`), not in `meta`, and `data.unreadCount` is the badge number.

**Query parameter details**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `page` | integer | No | 1 or more. Default 1. |
| `limit` | integer | No | 1 to 100. Default 20. |
| `unread` | `"true"` or `"false"` | No | `true` returns only unread notifications. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Notifications retrieved successfully",
  "data": {
    "notifications": [
      {
        "id": "f0a1b2c3-d4e5-4f60-9182-93a4b5c6d7e8",
        "isRead": false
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

> **Note:** Notification columns other than `id` / `isRead` require verification.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Invalid paging value or `unread`. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Business rules (backend)**

- Newest first. Only the caller's own notifications are returned.
- Pagination is in `data.pagination`, not `meta`. `data.unreadCount` counts all unread notifications of the user, regardless of the `unread` filter.

**Frontend integration notes (recommendations)**

- Use `unreadCount` for the badge, and refresh it when a `notification` socket event arrives (see Real-time Communication (Socket.IO)).
- Use `data` of a notification (for example `rideId`) to deep-link to the right screen.

Related Documentation: API Error Handling.

### Mark all notifications as read

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/notifications/read-all` |
| **Purpose** | Clears the unread badge. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 08 - Shared Resources › Notifications › Mark all notifications as read |

Marks every notification of the account as read. No body.

**Success response** - `200`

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

`updatedCount` is the number of notifications that were unread and are now read (`0` when there was nothing to mark).

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Business rules (backend)**

- Marks every unread notification of the caller as read and returns how many changed (`updatedCount`).

**Frontend integration notes (recommendations)**

- Call it when the user opens the inbox and chooses "Mark all as read"; update the local list and badge.

Related Documentation: API Error Handling.

### Mark one notification as read

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/notifications/:id/read` |
| **Purpose** | Marks a single notification as read when the user opens it. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | `id` - the notification id (opaque string; the backend only checks that it is not empty). |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 08 - Shared Resources › Notifications › Mark one notification as read |

Marks one of your notifications (`notificationId`) as read. No body.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Notification marked as read",
  "data": {
    "notification": {
      "id": "f0a1b2c3-d4e5-4f60-9182-93a4b5c6d7e8",
      "isRead": true
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such notification (or not yours). |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- The notification must belong to the caller, otherwise `404 NOT_FOUND`. Marking an already read notification returns it unchanged.

**Frontend integration notes (recommendations)**

- Treat ids as opaque strings. A notification received by socket with an empty `id` was not stored; do not call this endpoint for it.

Related Documentation: API Error Handling.

### Broadcast a notification

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/notifications/broadcast` |
| **Purpose** | Lets an Admin send a message to every active user of a role. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › Notifications › Broadcast a notification |

Sends an in-app/push notification to a whole role (or everyone). **Use only against a local database** - it notifies every matching user.

**Request body**

```json
{
  "title": "Scheduled maintenance",
  "message": "The app will be unavailable tonight at 02:00.",
  "targetRole": "DRIVER"
}
```

- `targetRole`: CUSTOMER | DRIVER | TVDE_OPERATOR | FLEET_MANAGER | ALL. `title` max 100, `message` max 500.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `title` | string | Yes | 1 to 100 characters. |
| `message` | string | Yes | 1 to 500 characters. |
| `targetRole` | enum | Yes | `CUSTOMER`, `DRIVER`, `TVDE_OPERATOR`, `FLEET_MANAGER` or `ALL`. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Notification broadcast successfully",
  "data": {
    "success": true,
    "targetRole": "DRIVER",
    "recipientCount": 12,
    "status": "PROCESSING"
  }
}
```

The call returns at once; **delivery runs in the background** after the response, so `status: "PROCESSING"` does not mean it has finished and no delivery result is returned. `recipientCount` is the number of **ACTIVE** (not deleted) users with the chosen role at that moment. `targetRole: "ALL"` means `CUSTOMER`, `DRIVER`, `TVDE_OPERATOR` and `FLEET_MANAGER`; administrators are not included.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Invalid `targetRole` or too-long text. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Recipients are users with status `ACTIVE` who are not deleted. `ALL` means the four roles above; administrators are not included.
- The call answers immediately with `recipientCount` and `status: PROCESSING`. Delivery continues in the background, so the response does not tell whether each message was delivered.

**Side effects**

- Creates an in-app notification of type `SYSTEM` per recipient, sends a socket `notification` event to connected users, and sends push to users with an FCM token.

**Frontend integration notes (recommendations)**

- Show "Sending to N users" and do not poll for completion; there is no status endpoint.
- Confirm before sending; the action cannot be recalled.

Related Documentation: API Error Handling.

### Send a test SMS

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/notifications/test-sms` |
| **Purpose** | Lets an Admin check that SMS delivery works. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › Notifications › Send a test SMS |

**Sends a real SMS** when an SMS provider is configured. Run it only against a local backend whose SMS provider is disabled (the local test helpers block it) and never with a real person's number.

**Request body**

```json
{
  "phone": "+351910000000",
  "message": "DeliGo test message"
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `phone` | string | Yes | Not empty. The backend does not check the number format here. |
| `message` | string | Yes | Not empty. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "SMS dispatched successfully",
  "data": {
    "message": "SMS request dispatched to +351910000000"
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 502 | `SMS_DELIVERY_FAILED` | The SMS provider did not accept the message, or is not configured. |
| 422 | `VALIDATION_ERROR` | `phone` or `message` missing. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- The SMS provider (BulkGate) is called with the text as given. If the provider does not accept the message, or is not configured on a non-development server, the call fails with `502 SMS_DELIVERY_FAILED`.
- On a development server without provider credentials, or for the backend's development test numbers, nothing is sent and the call still answers `200`.

**Side effects**

- Sends one real SMS through the provider. It can cost money and reach a real phone.

**Frontend integration notes (recommendations)**

- Keep this tool in an internal diagnostics area, and warn that it sends a real SMS.

Related Documentation: API Error Handling.

## Live Notification Payload

The socket event `notification` carries `{ id, title, message, type, data, timestamp }`. Its `data` object is the same one stored with the notification (for example `{ rideId, status }`). Details: Real-time Communication (Socket.IO).

## Related Modules

- Real-time Communication (Socket.IO): live delivery.
- Ride Management, Driver and KYC, Vehicle Management, Support, User and Profile: send notifications as side effects.

## Frontend Implementation Notes

- Load the inbox on start-up for the badge, and keep it fresh with the socket event.
- Notification text is English and meant for display; use `type` and `data` for routing and styling.
- Push permission, token registration and channel setup are client work; the backend only needs the FCM token.
