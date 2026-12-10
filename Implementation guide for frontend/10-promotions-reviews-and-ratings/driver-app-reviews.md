# Driver App: Reviews and Ratings

For the Driver app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

Drivers use the same `/reviews` endpoints as customers. The target is the customer.

## 1. Submit a review

### `POST /api/v1/reviews`

```json
{
  "rideId": "r1...",
  "rating": 5,
  "comment": "Polite and on time"
}
```

Rules:

- The Driver must be the ride's assigned Driver.
- The ride must be `COMPLETED`.
- One review per Driver per ride.
- The target is the customer; the customer's average rating and total review count are updated.

`201` returns the review with `author` and `target` summaries.

Errors:

| Status | Cause |
|---|---|
| `400` | Ride not completed / already reviewed |
| `403` | Not the assigned Driver; wrong role |
| `404` | Ride not found |
| `422` | Rating/comment/rideId invalid |

## 2. Read reviews about me

### `GET /api/v1/reviews/me`

Returns reviews where the Driver is the target, newest first:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Reviews retrieved successfully",
  "data": {
    "reviews": [
      {
        "id": "rev1...",
        "rating": 5,
        "comment": "Great driver",
        "createdAt": "2026-12-10T09:00:00.000Z",
        "author": {
          "id": "u1...",
          "firstName": "Maria",
          "lastName": "Costa",
          "role": "CUSTOMER"
        },
        "ride": {
          "id": "r1...",
          "pickupAddress": "Rua Augusta 1",
          "dropoffAddress": "Av. da Liberdade 10",
          "completedAt": "2026-12-10T08:50:00.000Z"
        }
      }
    ],
    "total": 1
  }
}
```

## 3. UI rules

- Prompt only after completion.
- Show the average rating from the Driver dashboard/profile, not calculated locally.
- Disable duplicate submit.
- There is no edit/delete endpoint.
