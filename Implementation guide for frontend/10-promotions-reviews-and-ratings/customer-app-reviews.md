# Customer App: Reviews and Ratings

For the customer app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Submit a review

### `POST /api/v1/reviews`

Requires a Bearer token. The service allows only `CUSTOMER` and `DRIVER`.

```json
{
  "rideId": "r1...",
  "rating": 5,
  "comment": "Great trip"
}
```

| Field | Required | Rule |
|---|---|---|
| `rideId` | Yes | UUID of a `COMPLETED` ride |
| `rating` | Yes | Integer 1–5 |
| `comment` | No | Max 500 |

Rules:

- The customer must be the ride's customer.
- The ride must have an assigned Driver.
- One review per author per ride.
- The review targets the Driver.
- The Driver's average rating and total review count are recalculated.

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Review submitted successfully",
  "data": {
    "review": {
      "id": "rev1...",
      "rideId": "r1...",
      "authorId": "u1...",
      "targetId": "u9...",
      "rating": 5,
      "comment": "Great trip",
      "createdAt": "2026-12-10T09:00:00.000Z",
      "updatedAt": "2026-12-10T09:00:00.000Z",
      "author": { "id": "u1...", "firstName": "Maria", "lastName": "Costa" },
      "target": { "id": "u9...", "firstName": "Ana", "lastName": "Silva" }
    }
  }
}
```

## 2. Read reviews about me

### `GET /api/v1/reviews/me`

Returns reviews where the caller is the target, newest first.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Reviews retrieved successfully",
  "data": {
    "reviews": [
      {
        "id": "rev2...",
        "rating": 4,
        "comment": "Smooth ride",
        "createdAt": "2026-12-09T18:00:00.000Z",
        "author": {
          "id": "u8...",
          "firstName": "Rui",
          "lastName": "Costa",
          "role": "DRIVER"
        },
        "ride": {
          "id": "r2...",
          "pickupAddress": "Rua Augusta 1",
          "dropoffAddress": "Av. da Liberdade 10",
          "completedAt": "2026-12-09T17:50:00.000Z"
        }
      }
    ],
    "total": 1
  }
}
```

No pagination; the array is returned in full.

## 3. Errors

| Status | Cause |
|---|---|
| `400` `You can only review a COMPLETED ride.` | Ride not completed |
| `400` `No driver was assigned to this ride.` | No Driver |
| `400` `You have already submitted a review for this ride.` | Duplicate |
| `403` `You were not a participant in this ride.` | Not the customer |
| `403` `Only CUSTOMER and DRIVER roles can submit reviews.` | Other role |
| `404` `Ride not found` | Bad id |
| `422` | Rating/rideId/comment validation |

## 4. UI rules

- Show the review prompt only after a completed ride.
- Disable submit while the request is in flight.
- Show "already reviewed" from the API, not only local state.
- Do not allow editing/deleting; there is no endpoint.
