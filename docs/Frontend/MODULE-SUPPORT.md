# Support

## Navigation

- Module Purpose
- Panels That Use This Module
- Ticket Statuses and Types
- API Index and API Reference
- Related Modules and Frontend Implementation Notes

Related Documentation: Safety and SOS, Notifications, Ride Management, Admin Panel Guide.

## Module Purpose

Support lets any signed-in user open tickets and exchange messages with the support team. Admins manage ticket status and priority.

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| Customer, Driver, TVDE Operator and Fleet Manager panels | Create tickets, list their own tickets with messages, reply. |
| Admin Panel | List all tickets, reply, change status and priority. |
| Super Admin Panel | Everything the Admin Panel can do. |

## Ticket Statuses and Types

| Value | Meaning |
|---|---|
| `OPEN` | New ticket. |
| `IN_PROGRESS` | An Admin or the owner replied. |
| `RESOLVED` | Closed by an Admin. The owner can no longer reply. |

Types: `SAFETY`, `COMPLAINT`, `LOST_ITEM`, `GENERAL`. Priorities: `LOW`, `MEDIUM`, `HIGH`, `CRITICAL`.

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Create a support ticket | POST | `/api/v1/support/tickets` | All panels |
| List support tickets | GET | `/api/v1/support/tickets` | All panels |
| Add a message to a ticket | POST | `/api/v1/support/tickets/:id/messages` | All panels |
| Update a support ticket | PATCH | `/api/v1/support/admin/tickets/:id` | Admin Panel, Super Admin Panel |

## API Reference

### Create a support ticket

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/support/tickets` |
| **Purpose** | Opens a support request, for example a complaint, a lost item or a safety concern. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 08 - Shared Resources › Reviews and support › Create a support ticket |

Opens a ticket. A `SAFETY` ticket is always `CRITICAL`.

**Request body**

```json
{
  "subject": "Lost item in the car",
  "description": "I left my umbrella on the back seat of the Sedan.",
  "type": "LOST_ITEM",
  "priority": "MEDIUM"
}
```

- `type`: SAFETY | COMPLAINT | LOST_ITEM | GENERAL. `priority` optional: LOW | MEDIUM | HIGH | CRITICAL.
- `subject` 3-150 chars, `description` 10-2000. `rideId` (UUID) optional.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `subject` | string | Yes | 3 to 150 characters. |
| `description` | string | Yes | 10 to 2000 characters. |
| `type` | enum | Yes | `SAFETY`, `COMPLAINT`, `LOST_ITEM` or `GENERAL`. |
| `rideId` | string (UUID) | No | The related ride. |
| `priority` | enum | No | `LOW`, `MEDIUM`, `HIGH` or `CRITICAL`. Default `MEDIUM`. |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Support ticket created successfully",
  "data": {
    "ticket": {
      "id": "d8e9f0a1-b2c3-4d4e-9f60-718293a4b5c6",
      "subject": "Lost item in the car",
      "type": "LOST_ITEM",
      "priority": "MEDIUM",
      "status": "OPEN",
      "rideId": null
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Subject / description too short or long, bad `type`. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Business rules (backend)**

- A `SAFETY` ticket is always `CRITICAL`, whatever `priority` is sent.
- A new ticket has status `OPEN`.
- `rideId` is not checked for ownership. An id that does not exist fails with `400 FOREIGN_KEY_CONSTRAINT` (mapped from the database error).

**Side effects**

- Creates the ticket. Admins are not notified by a push or socket event; they find it with *List support tickets* (Not verified: no admin notification was found in the ticket code).

**Frontend integration notes (recommendations)**

- Offer the ride picker only for completed or recent rides of the user.
- A `SAFETY` ticket is not an emergency channel. For immediate danger use the SOS action (see Safety and SOS).

Related Documentation: API Error Handling.

### List support tickets

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/support/tickets` |
| **Purpose** | Shows the user's own tickets, or all tickets for an Admin. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | `status` (OPEN \| IN_PROGRESS \| RESOLVED, optional) - Filter by status.; `priority` (LOW \| MEDIUM \| HIGH \| CRITICAL, optional) - Filter by priority.; `page` (integer, optional) - Default 1.; `limit` (integer, optional) - Default 20, max 100. |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 08 - Shared Resources › Reviews and support › List support tickets |

Your tickets with their messages. An Admin / Super Admin sees **every** ticket (with the requesting user instead of the messages).

**Query parameter details**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `status` | enum | No | `OPEN`, `IN_PROGRESS` or `RESOLVED`. |
| `priority` | enum | No | `LOW`, `MEDIUM`, `HIGH` or `CRITICAL`. |
| `page` | integer | No | 1 or more. Default 1. |
| `limit` | integer | No | 1 to 100. Default 20. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Support tickets retrieved successfully",
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPage": 1
  },
  "data": {
    "tickets": [
      {
        "id": "d8e9f0a1-b2c3-4d4e-9f60-718293a4b5c6",
        "status": "OPEN",
        "messages": []
      }
    ],
    "total": 1
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 422 | `VALIDATION_ERROR` | Invalid filter or paging value. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Business rules (backend)**

- Newest first. Pagination is in `meta`.
- A normal user gets their own tickets with their messages. An Admin or Super Admin gets all tickets with the owner and the handling admin, but without messages.
- There is no endpoint to read one ticket by id; an Admin has no way to read a ticket's messages through the API today (Not verified: no other endpoint returns them).

**Frontend integration notes (recommendations)**

- Admin screens can list and update tickets, but cannot show the conversation until the backend adds a way to read messages. Confirm with the backend team before designing a ticket detail view.

Related Documentation: API Error Handling.

### Add a message to a ticket

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/support/tickets/:id/messages` |
| **Purpose** | Adds a reply to a ticket conversation, from the owner or from an Admin. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | `id` - the ticket id (UUID). The route validates the format (`422` otherwise). |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 08 - Shared Resources › Reviews and support › Add a message to a ticket |

Adds a message to your ticket (`ticketId`). A resolved ticket accepts no more messages from its owner; Admins may always reply. A message on an `OPEN` ticket moves it to `IN_PROGRESS`, whoever writes it. When an Admin replies to a ticket that has no admin yet, that Admin becomes the ticket's admin (`adminId`).

**Request body**

```json
{
  "message": "Any update on this?"
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `message` | string | Yes | 1 to 1000 characters. |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Ticket message sent successfully",
  "data": {
    "message": {
      "id": "<uuid>",
      "ticketId": "d8e9f0a1-b2c3-4d4e-9f60-718293a4b5c6",
      "senderId": "<uuid>",
      "message": "Any update on this?"
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ticket. |
| 403 | `FORBIDDEN` | Not your ticket. |
| 400 | `BAD_REQUEST` | The ticket is resolved. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- The owner or an Admin may write. Another user gets `403`. An unknown ticket is `404`.
- The owner cannot write on a `RESOLVED` ticket (`400`). Admins always can.
- A message on an `OPEN` ticket moves it to `IN_PROGRESS`. An Admin reply on an unclaimed ticket makes that Admin the ticket's admin.

**Side effects**

- Saves the message.
- An Admin reply sends the owner a `SYSTEM` notification "New reply on Support Ticket" with the message text.
- An owner message notifies nobody.

**Frontend integration notes (recommendations)**

- Disable the reply box on resolved tickets for non-admin users.
- Show new admin replies from the notification (`data.ticketId`) and refresh the ticket list.

Related Documentation: API Error Handling.

### Update a support ticket

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/support/admin/tickets/:id` |
| **Purpose** | Lets an Admin change a ticket's status or priority. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `id` - the ticket id (UUID). The route validates the format (`422` otherwise). |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › Support and safety › Update a support ticket |

Changes the status and/or priority of a ticket (use the ticket `id` from *Create a support ticket* or *List support tickets*).

**Request body**

```json
{
  "status": "IN_PROGRESS",
  "priority": "HIGH"
}
```

- `status`: OPEN | IN_PROGRESS | RESOLVED. `priority`: LOW | MEDIUM | HIGH | CRITICAL. Both optional.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `status` | enum | No | `OPEN`, `IN_PROGRESS` or `RESOLVED`. |
| `priority` | enum | No | `LOW`, `MEDIUM`, `HIGH` or `CRITICAL`. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Support ticket updated successfully",
  "data": {
    "id": "<ticket id>",
    "userId": "<user id>",
    "rideId": null,
    "subject": "...",
    "description": "...",
    "type": "...",
    "status": "IN_PROGRESS",
    "priority": "HIGH",
    "adminId": "<admin user id>",
    "isDeleted": false,
    "deletedAt": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:30:00.000Z",
    "user": { "id": "<user id>", "firstName": "Ana", "lastName": "Silva", "email": "ana@example.com" },
    "admin": { "id": "<admin user id>", "firstName": "Rui", "lastName": "Costa", "email": "admin@example.com" }
  }
}
```

`data` is the ticket record with two extra objects: `user` (the ticket's owner) and `admin` (the admin who handles it, `null` until one is set; each has `id`, `firstName`, `lastName`, `email`). If the ticket had no admin yet, this call sets you as its admin. The owner is notified when the status becomes `RESOLVED`.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ticket. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- If the ticket has no admin yet, the caller becomes its admin.
- Moving back from `RESOLVED` to another status is allowed (no transition rule exists in the backend).

**Side effects**

- When the status changes to `RESOLVED`, the owner receives a `SYSTEM` notification "Support ticket resolved".

**Frontend integration notes (recommendations)**

- Show status as a dropdown and send only the fields that changed.

Related Documentation: API Error Handling.

## Related Modules

- Safety and SOS: emergency contacts and the SOS alert, which are separate from tickets.
- Notifications: the owner is notified of admin replies and resolution.
- Ride Management: a ticket can reference a ride.

## Frontend Implementation Notes

- There is no endpoint to fetch a single ticket, to delete a ticket, or to attach files to a ticket. The `support-attachments` upload folder exists, but no ticket field accepts a file URL (Not verified for future use).
- Ticket text is plain text. Escape it when you render it.
