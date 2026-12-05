# Recurring Rides

## Navigation

- Module Purpose
- Panels That Use This Module
- How Recurring Rides Work
- API Index and API Reference
- Related Modules and Frontend Implementation Notes

Related Documentation: Ride Management, Fare and Pricing, Common Workflows.

## Module Purpose

Recurring Rides lets a Customer save a trip that repeats on chosen weekdays. A scheduler turns each profile into `SCHEDULED` rides, which are dispatched like any other scheduled ride.

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| Customer Panel | Create, list and deactivate recurring profiles. |
| Admin Panel | Run the scheduler manually. |
| Super Admin Panel | Everything the Admin Panel can do. |

## How Recurring Rides Work

1. The Customer creates a profile (route, vehicle type, weekdays, UTC time of day, start and end date).
2. The scheduler (`POST /rides/recurring/evaluate`) looks at every active profile. It creates the next occurrence as a `SCHEDULED` ride and queues its dispatch.
3. 30 minutes before pickup, the ride is dispatched to nearby eligible drivers. From here it behaves like a normal ride (see Ride Management).

**Needs backend confirmation:** the code documents that the scheduler is meant to run at start-up and daily, but no timer or start-up call exists in the repository. Today only the Admin endpoint runs it.

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Create a recurring ride profile | POST | `/api/v1/rides/recurring` | Customer Panel |
| List my recurring ride profiles | GET | `/api/v1/rides/recurring` | Customer Panel |
| Deactivate a recurring ride profile | DELETE | `/api/v1/rides/recurring/:id` | Customer Panel |
| Run the recurring-rides scheduler now | POST | `/api/v1/rides/recurring/evaluate` | Admin Panel, Super Admin Panel |

## API Reference

### Create a recurring ride profile

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/recurring` |
| **Purpose** | Saves a repeating trip (for example a weekday commute) so that scheduled rides can be created for it. |
| **Used by** | Customer Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 02 - Customer Panel › Recurring rides › Create a recurring ride profile |

Schedules rides that repeat on chosen weekdays. Send `startDate` and `endDate` (ISO 8601 datetimes). `endDate` must be after `startDate` and in the future, otherwise the request fails with 400 `BAD_REQUEST`. The server does not generate dates.

**Request body**

```json
{
  "vehicleType": "Sedan",
  "pickupAddress": "Praça do Comércio, Lisboa",
  "pickupLat": 38.7223,
  "pickupLng": -9.1393,
  "dropoffAddress": "Aeroporto de Lisboa",
  "dropoffLat": 38.7742,
  "dropoffLng": -9.1342,
  "daysOfWeek": [
    1,
    2,
    3,
    4,
    5
  ],
  "timeOfDay": "08:30",
  "startDate": "2026-12-04T00:00:00.000Z",
  "endDate": "2027-01-03T00:00:00.000Z"
}
```

- `daysOfWeek`: integers 1-7 (1 = Monday), at least one.
- `timeOfDay`: `HH:MM`.
- `vehicleType` here is one of Hatchback, Micro, Sedan, SUV, Motorcycle, PickupTruck.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `vehicleType` | enum | Yes | `Hatchback`, `Micro`, `Sedan`, `SUV`, `Motorcycle` or `PickupTruck`. |
| `pickupAddress`, `dropoffAddress` | string | Yes | Not empty. |
| `pickupLat`, `dropoffLat` | number | Yes | -90 to 90. |
| `pickupLng`, `dropoffLng` | number | Yes | -180 to 180. |
| `daysOfWeek` | integer array | Yes | 1 to 7 items, each 1 to 7. 1 is Monday and 7 is Sunday. |
| `timeOfDay` | string | Yes | Format `HH:MM` (two digits each). The backend reads it as **UTC**. |
| `startDate` | ISO 8601 datetime (UTC, `Z`) | Yes | Valid datetime string. |
| `endDate` | ISO 8601 datetime (UTC, `Z`) | Yes | Valid datetime string. Must be after `startDate` and in the future. |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Recurring ride profile created successfully",
  "data": {
    "profile": {
      "id": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
      "isActive": true
    }
  }
}
```

> **Note:** The profile echoes the submitted fields; full field list requires verification against `RecurringRideProfile`.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | `endDate` is not after `startDate`, or not in the future. |
| 422 | `VALIDATION_ERROR` | Invalid weekday / time / coordinates. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Validation rules (backend)**

- `timeOfDay` is checked only for the pattern `HH:MM`; a value such as `99:99` passes this check. Validate the time in the client.
- `startDate` and `endDate` must be ISO 8601 UTC datetimes ending in `Z` (for example `2026-12-10T00:00:00Z`). A plain date or a value with an offset such as `+01:00` is rejected with `422`.

**Business rules (backend)**

- `endDate` must be after `startDate` and in the future, otherwise `400 BAD_REQUEST`.
- Nothing limits how many profiles a Customer can create.
- The profile does not carry a promo code or intermediate stops.
- Creating a profile does not create a ride. Rides are created by the scheduler (see *Run the recurring-rides scheduler now*).

**Side effects**

- Saves the profile with `isActive: true`. No notification is sent.

**Frontend integration notes (recommendations)**

- Build the time picker in the user's local time, then convert to UTC before sending `timeOfDay` and show the user the converted result. Day-of-week is also evaluated in UTC, so a local time near midnight can fall on a different weekday in UTC.
- Do not promise that rides appear automatically until the backend confirms that the scheduler runs (see the note under *Run the recurring-rides scheduler now*).

Related Documentation: API Error Handling.

### List my recurring ride profiles

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/rides/recurring` |
| **Purpose** | Shows the Customer's saved repeating trips (active and inactive). |
| **Used by** | Customer Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 02 - Customer Panel › Recurring rides › List my recurring ride profiles |

Lists the Customer's recurring profiles. Not paginated.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Recurring ride profiles retrieved successfully",
  "data": {
    "profiles": [
      {
        "id": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
        "isActive": true
      }
    ],
    "total": 1
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Returns every profile of the signed-in Customer, newest first. Not paginated.

**Frontend integration notes (recommendations)**

- Show `isActive: false` profiles as inactive rather than hiding them.

Related Documentation: API Error Handling.

### Deactivate a recurring ride profile

| Field | Description |
|---|---|
| **Method** | `DELETE` |
| **Endpoint** | `/api/v1/rides/recurring/:id` |
| **Purpose** | Stops a recurring profile from creating more rides. The profile is kept. |
| **Used by** | Customer Panel |
| **Authentication** | Bearer access token |
| **Required role** | `CUSTOMER` |
| **Path parameters** | `id` - the recurring profile id. Not format-validated: an unknown id answers `404`. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 02 - Customer Panel › Recurring rides › Deactivate a recurring ride profile |

Deactivates (does not delete) one of your recurring profiles.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Recurring ride profile deactivated successfully",
  "data": {
    "profile": {
      "id": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
      "isActive": false
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such profile. |
| 403 | `FORBIDDEN` | The profile belongs to another customer. |
| 400 | `BAD_REQUEST` | Already inactive. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- Only the owner may deactivate it (`403 FORBIDDEN` otherwise). An already inactive profile answers `400 BAD_REQUEST`.
- There is no endpoint to reactivate or edit a profile; create a new one instead.

**Side effects**

- Sets `isActive` to `false`. Rides that were already created from the profile stay `SCHEDULED`; cancel them with *Cancel my ride*.

**Frontend integration notes (recommendations)**

- Confirm before deactivating. Offer "Cancel upcoming rides" as a separate action.

Related Documentation: API Error Handling.

### Run the recurring-rides scheduler now

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/rides/recurring/evaluate` |
| **Purpose** | Lets an Admin run the job that turns recurring profiles into scheduled rides. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › Rides › Run the recurring-rides scheduler now |

Manually triggers the evaluation that turns due recurring profiles into scheduled rides. No body. **Needs backend confirmation:** nothing in the backend code calls this evaluation on a timer or at start-up, so unless an external job calls this endpoint, recurring profiles create no rides.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Recurring rides evaluated successfully",
  "data": {
    "evaluated": 4,
    "scheduled": 2,
    "skipped": 1,
    "errors": 1
  }
}
```

All four values are counts: the active recurring profiles that were evaluated, the scheduled rides created, the profiles skipped (nothing due, no customer profile, or a matching ride already exists), and the profiles that failed.

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- For every active profile whose `endDate` is in the future, the job finds the next matching day and time within the next 7 days (UTC), skips it if a ride for that customer and exact time already exists, then creates one `SCHEDULED` ride and queues its dispatch.
- Each run creates at most one ride per profile (the next occurrence).
- The created ride uses the current fare estimate for the profile's vehicle type (no promo). Stops are not supported.

**Side effects**

- Creates `SCHEDULED` rides and background jobs. Customers are not notified at creation.

**Frontend integration notes (recommendations)**

- Admin-only maintenance action. Show the four counts returned (`evaluated`, `scheduled`, `skipped`, `errors`) and confirm before running.

Related Documentation: API Error Handling.

## Profile Fields

| Field | Description |
|---|---|
| `id` | Profile id. |
| `userId` | The Customer's user id. |
| `vehicleType`, `pickupAddress`, `pickupLat`, `pickupLng`, `dropoffAddress`, `dropoffLat`, `dropoffLng` | The saved route. |
| `daysOfWeek` | Weekdays, 1 (Monday) to 7 (Sunday). |
| `timeOfDay` | `HH:MM`, read as UTC. |
| `startDate`, `endDate` | The period in which rides are created. |
| `isActive` | `false` after deactivation. |
| `createdAt`, `updatedAt` | Timestamps. |

## Related Modules

- Ride Management: the rides the profile creates.
- Fare and Pricing: the fare estimate stored on each created ride.

## Frontend Implementation Notes

- Time of day and weekday are interpreted in UTC. Convert from the user's local time zone before sending.
- A created ride has no link back to its profile in the ride response.
- A recurring ride that is dispatched while the Customer has another open ride is retried a limited number of times and then cancelled (see Ride Management).
