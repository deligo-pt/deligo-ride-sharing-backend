# Reviews and Ratings

## Navigation

- Module Purpose
- Panels That Use This Module
- API Index and API Reference
- Related Modules and Frontend Implementation Notes

Related Documentation: Ride Management, Driver and KYC, Notifications.

## Module Purpose

Reviews and Ratings lets the two participants of a completed ride rate each other, and shows each user the reviews written about them. The rating average is stored on the customer or driver profile.

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| Customer Panel | Review the Driver of a completed ride. Read reviews about the Customer. |
| Driver Panel | Review the Customer of a completed ride. Read reviews about the Driver. |
| TVDE Operator, Fleet Manager, Admin and Super Admin panels | Can call *Reviews about me* (normally empty). Cannot submit reviews. |

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Review a completed ride | POST | `/api/v1/reviews` | Customer Panel, Driver Panel |
| Reviews about me | GET | `/api/v1/reviews/me` | All panels |

## API Reference

### Review a completed ride

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/reviews` |
| **Purpose** | Lets a Customer rate the Driver, or a Driver rate the Customer, after a ride is completed. |
| **Used by** | Customer Panel, Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER`, `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 08 - Shared Resources › Reviews and support › Review a completed ride |

A Customer reviews the Driver, or a Driver the Customer, of a **COMPLETED** ride (`rideId`). One review per participant per ride.

**Request body**

```json
{
  "rideId": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
  "rating": 5,
  "comment": "Smooth and friendly ride."
}
```

- `rating`: integer 1-5. `comment` optional, max 500.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `rideId` | string (UUID) | Yes | The completed ride. |
| `rating` | integer | Yes | Whole number from 1 to 5. |
| `comment` | string | No | Up to 500 characters. |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Review submitted successfully",
  "data": {
    "review": {
      "id": "<uuid>",
      "rideId": "b7e1c4a0-2f3d-4e5a-9b6c-7d8e9f0a1b2c",
      "authorId": "<user id>",
      "targetId": "<user id>",
      "rating": 5,
      "comment": "Smooth and friendly ride.",
      "createdAt": "2026-01-01T10:00:00.000Z",
      "updatedAt": "2026-01-01T10:00:00.000Z",
      "author": { "id": "<user id>", "firstName": "Ana", "lastName": "Silva" },
      "target": { "id": "<user id>", "firstName": "Rui", "lastName": "Costa" }
    }
  }
}
```

`author` is the reviewer and `target` the person reviewed.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such ride. |
| 400 | `BAD_REQUEST` | Ride not COMPLETED; no driver assigned; already reviewed. |
| 403 | `FORBIDDEN` | Not a participant, or a role other than Customer / Driver. |
| 422 | `VALIDATION_ERROR` | Rating outside 1-5. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- The ride must be `COMPLETED` (`400` otherwise) and the caller its Customer or its assigned Driver (`403` otherwise). A missing ride is `404`.
- Only `CUSTOMER` and `DRIVER` accounts can review; any other role gets `403`. This is checked in the service, not by the route.
- One review per author per ride (`400` "You have already submitted a review for this ride.").
- The Customer reviews the Driver and the Driver reviews the Customer. The reviewed person is chosen by the backend.

**Side effects**

- Creates the review and recalculates the reviewed person's `averageRating` and `totalReviews` (average of all reviews about them).
- No notification is sent to the reviewed person.

**Frontend integration notes (recommendations)**

- Show the review prompt after the ride is `COMPLETED`, and hide it once a review exists (the backend refuses a second one).
- Ratings are visible to the reviewed user only through *Reviews about me*; there is no public ratings list.

Related Documentation: API Error Handling.

### Reviews about me

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/reviews/me` |
| **Purpose** | Shows the reviews other users wrote about the signed-in user. |
| **Used by** | All panels |
| **Authentication** | Bearer access token |
| **Required role** | Any signed-in account |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 08 - Shared Resources › Reviews and support › Reviews about me |

Reviews other users wrote about the signed-in account, newest first. Not paginated. Each review has the review fields plus `author` (`id`, `firstName`, `lastName`, `role`) and a `ride` summary (`id`, `pickupAddress`, `dropoffAddress`, `completedAt`). `total` is the number of reviews returned.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Reviews retrieved successfully",
  "data": {
    "reviews": [],
    "total": 0
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |

**Business rules (backend)**

- Newest first. Not paginated. Returns reviews where the caller is the reviewed person.

**Frontend integration notes (recommendations)**

- Use `averageRating` from the profile for the headline score and this list for the detail.

Related Documentation: API Error Handling.

## Related Modules

- Ride Management: reviews need a `COMPLETED` ride.
- Driver and KYC: `averageRating` and `totalReviews` appear on the driver dashboard.

## Frontend Implementation Notes

- A second review for the same ride answers `400`, so remember locally which rides are already reviewed, or handle the error as "already reviewed".
- Reviews have no edit or delete endpoint.
