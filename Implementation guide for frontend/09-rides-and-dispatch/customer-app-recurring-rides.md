# Customer App: Recurring Rides

For the customer app developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

A recurring profile is a schedule, not a ride. The server creates a `SCHEDULED` ride for the next
occurrence and queues dispatch.

## 1. Create a recurring profile

### `POST /api/v1/rides/recurring`

```json
{
  "vehicleType": "Sedan",
  "pickupAddress": "Rua Augusta 1, Lisboa",
  "pickupLat": 38.7223,
  "pickupLng": -9.1393,
  "dropoffAddress": "Av. da Liberdade 10, Lisboa",
  "dropoffLat": 38.7369,
  "dropoffLng": -9.1421,
  "daysOfWeek": [1, 2, 3, 4, 5],
  "timeOfDay": "08:30",
  "startDate": "2026-12-11T00:00:00Z",
  "endDate": "2027-03-11T00:00:00Z"
}
```

| Field | Rule |
|---|---|
| `vehicleType` | `Hatchback`, `Micro`, `Sedan`, `SUV`, `Motorcycle`, `PickupTruck` |
| `pickupAddress`, `dropoffAddress` | Non-empty |
| coordinates | Numeric ranges |
| `daysOfWeek` | 1–7 entries, values 1–7 (ISO weekday, Monday = 1) |
| `timeOfDay` | `HH:MM` |
| `startDate` | ISO datetime |
| `endDate` | ISO datetime, after start and in the future |

`201`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Recurring ride profile created successfully",
  "data": {
    "profile": {
      "id": "rp1...",
      "userId": "u1...",
      "vehicleType": "Sedan",
      "pickupAddress": "Rua Augusta 1, Lisboa",
      "pickupLat": 38.7223,
      "pickupLng": -9.1393,
      "dropoffAddress": "Av. da Liberdade 10, Lisboa",
      "dropoffLat": 38.7369,
      "dropoffLng": -9.1421,
      "daysOfWeek": [1, 2, 3, 4, 5],
      "timeOfDay": "08:30",
      "startDate": "2026-12-11T00:00:00.000Z",
      "endDate": "2027-03-11T00:00:00.000Z",
      "isActive": true,
      "createdAt": "2026-12-10T09:00:00.000Z",
      "updatedAt": "2026-12-10T09:00:00.000Z"
    }
  }
}
```

Errors: `400` if end is not after start or end is not future.

## 2. List profiles

### `GET /api/v1/rides/recurring`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Recurring ride profiles retrieved successfully",
  "data": {
    "profiles": [],
    "total": 0
  }
}
```

Ordered newest first.

## 3. Deactivate

### `DELETE /api/v1/rides/recurring/:id`

`200` returns `data.profile` with `isActive: false`.

- `404` if missing.
- `403` if it belongs to another customer.
- `400` if already inactive.

## 4. Evaluation

`POST /api/v1/rides/recurring/evaluate` is Admin-only. It scans active profiles and creates/schedules
the next ride. Customers do not call it.

## 5. Behaviour

- The next occurrence uses `timeOfDay` in UTC.
- A duplicate `SCHEDULED` ride for the same profile/time is skipped.
- A profile with no next occurrence inside the date window is skipped.
- The created ride is `SCHEDULED` and gets the normal scheduled-dispatch job.
- **Each occurrence must be paid** like any other ride; nothing is charged automatically. Prompt the
  customer to [pay](customer-app-booking-and-fares.md#pay-for-the-ride) when the ride appears, or it
  is cancelled shortly after its search would have started.
- If end date has passed, no new ride is created.

## 6. UI rules

- Validate end > start and end future before sending.
- Show days as Monday–Sunday, but send 1–7.
- Show active/inactive; deactivate is soft.
- Do not create a recurring profile for a past start date.
