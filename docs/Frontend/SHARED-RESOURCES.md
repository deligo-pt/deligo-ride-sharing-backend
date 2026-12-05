# Shared Resources

## Navigation

- Shared APIs by Area
- Which Roles Can Use What
- Notes for Frontend Developers
- API Index and API Reference (Health check, API root)

Related Documentation: Getting Started, Authentication and Roles, User and Profile, Notifications, Support, File Upload, Ride Management, Safety and SOS, Reviews and Ratings.

Some APIs are used by more than one panel. Their full documentation lives in the module pages. This page lists them in one place, shows which role can call what, and documents the two public status endpoints.

## Shared APIs by Area

| Area | APIs | Documented in |
|---|---|---|
| Profile | Get my profile, update my profile, add a contact | User and Profile |
| Push token | Save my push (FCM) token | Notifications |
| Notifications | List, mark all as read, mark one as read | Notifications |
| Rides | List rides, get one ride, cancel my ride, share my live ride | Ride Management |
| Safety | Trigger an SOS alert, emergency contacts | Safety and SOS, Support |
| Reviews | Review a completed ride, reviews about me | Reviews and Ratings |
| Support | Create and list tickets, add a message to a ticket | Support |
| Files | Upload a single file, upload several files | File Upload |
| Sessions | Logout, sessions, change password | Authentication and Roles |

## Which Roles Can Use What

| Area | Customer | Driver | Operator | Fleet Manager | Admin / Super Admin |
|---|---|---|---|---|---|
| Profile (`GET /profile/me`) | yes | yes | yes | yes | yes |
| Push token (`PATCH /users/fcm-token`) | yes | yes | yes | yes | yes |
| Rides: list and get | own rides | own rides | no | no | all rides |
| Rides: cancel, share | yes | yes | no | no | no (admins use *Cancel any ride*) |
| SOS (`POST /safety/sos`) | yes | yes | no | no | no |
| Reviews: create | yes | yes | no | no | no |
| Reviews about me | yes | yes | yes | yes | yes |
| Support: tickets, emergency contacts | yes | yes | yes | yes | yes (admins see all tickets) |
| Notifications | yes | yes | yes | yes | yes |
| Upload | yes | yes | yes | yes | yes |

## Notes for Frontend Developers

- **Ride ownership is not answered the same way everywhere.** Reading a ride that is not yours answers `404` (the list leaves it out). Cancelling, sharing, raising an SOS, reviewing and updating the status of it answer `403`. See Ride ownership: which status you get in Ride Management.
- **Uploads are a two-step flow:** upload the file, take `data.url` from the response, then send that URL in the business request (KYC documents, vehicle photos, Operator documents, avatar). See File Upload for which endpoints also check the folder.
- Notifications are paginated with `data.pagination` (see Pagination conventions in Getting Started), and `data.unreadCount` is the badge value.
- Support: there is no endpoint to delete an emergency contact or to read a single ticket by id.

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Health check | GET | `/health` | All panels (public endpoint), monitoring |
| API root | GET | `/api/v1` | All panels (public endpoint) |

## API Reference

### Health check

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/health` |
| **Purpose** | Tells monitoring tools and developers whether the server process is running. |
| **Used by** | All panels (public endpoint), monitoring |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | None |
| **Postman** | 00 - Getting Started › Health check |

Is the server up? **Not under `/api/v1`**: call it on the server root, for example `http://localhost:3000/health`.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Service is healthy",
  "data": {
    "status": "ok",
    "environment": "development",
    "timestamp": "2026-12-03T09:00:00.000Z",
    "uptime": 1234.5
  }
}
```

**Frontend integration notes (recommendations)**

- It is **outside** the `/api/v1` prefix and is not covered by the general API rate limit. Do not use it as a login or session check.
- The `environment` value shows the server mode (for example `development` or `production`).

### API root

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1` |
| **Purpose** | Confirms that the API base URL is correct. |
| **Used by** | All panels (public endpoint) |
| **Authentication** | Public (no access token) |
| **Required role** | None (public) |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | None |
| **Postman** | 00 - Getting Started › API root |

Confirms that the `baseUrl` (`.../api/v1`) is correct.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Ride-Sharing API v1 is running",
  "data": {
    "message": "Ride-Sharing API v1 is running 🚀"
  }
}
```

**Frontend integration notes (recommendations)**

- Use it only as a connectivity check during setup. The text of `data.message` contains an emoji and may change; do not parse it.
