# Operator and Fleet Manager: Ride Monitoring

For the TVDE Operator and Fleet Manager panels. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Access model

| Role | Requirement |
|---|---|
| `TVDE_OPERATOR` | An `APPROVED` Operator account. |
| `FLEET_MANAGER` | An `ACTIVE` `OperatorMember` under an `APPROVED` Operator **and** the `DRIVER_VIEW` permission. |

**Fleet Managers of several Operators** send `X-Operator-Id: <TvdeOperator id>` on every request
in this guide, otherwise `400 RBAC_OPERATOR_SCOPE_REQUIRED` ([details](../05-operator-fleet-and-associations/fleet-manager-panel-rbac-and-associations.md#4-scoping-and-x-operator-id)).

Both roles only see rides belonging to their own Operator. A ride from another Operator is
`403 RIDE_ACCESS_DENIED` when it exists, and `404 RIDE_NOT_FOUND` when it does not.

## 2. List rides

### `GET /api/v1/operator/rides`

### `GET /api/v1/fleet-manager/rides`

Query: `page?`, `limit?` (max 100), `status?`, `rideReference?`, `customerId?`, `driverId?`,
`fromDate?`, `toDate?`, `search?`.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Rides retrieved successfully",
  "data": { "rides": [] },
  "meta": { "page": 1, "limit": 20, "total": 0, "totalPage": 1 }
}
```

The list is scoped to the Operator: `Ride.operatorId` is the Operator, or, for legacy rows with a
null snapshot, the Driver has a historical association with the Operator.

## 3. Ride detail

### `GET /api/v1/operator/rides/:rideId`

### `GET /api/v1/fleet-manager/rides/:rideId`

Returns the ride, stops, Driver/vehicle summary, statuses, timestamps and fares.

## 4. What you receive (privacy)

Operator/Fleet responses set `piiMasked: true`:

- Customer e-mail and phone are **not** returned.
- Customer surname is reduced to an initial (`P.`).
- Coordinates are rounded to three decimals (about 100 m).
- Driver name, rating and vehicle remain available for operations.
- Payment method references, internal compliance data, `cancelledById` and `cancellationNote` are not
  returned. Public cancellation fields (`cancelledByRole`, `cancellationReason`, `cancelledAt`, fee
  reference) remain available.

```json
{
  "id": "r1...",
  "rideReference": "RIDE-20261212-AB12CD34",
  "status": "DRIVER_ARRIVING",
  "pickupAddress": "Aeroporto de Lisboa",
  "pickupLatitude": 38.774,
  "pickupLongitude": -9.134,
  "customerProfile": { "user": { "firstName": "Ana", "lastName": "P." } },
  "driverProfile": {
    "averageRating": 4.8,
    "user": { "firstName": "Rui", "lastName": "Silva" },
    "vehicle": { "brand": "Toyota", "model": "Corolla", "licensePlate": "AA-00-BB" }
  },
  "piiMasked": true
}
```

## 5. UI rules

- Do not offer cancel/start/complete actions; these are Customer/Driver/Admin operations.
- Show the canonical status timeline and the Driver/vehicle assigned to the ride.
- Respect the fleet permission response: a `403` from the ride list means the membership lacks
  `DRIVER_VIEW`, not that there are no rides.
- For a suspended membership or Operator, sign-in/access is refused; show the account state.
- Use the Admin endpoints only on the Admin portal.

## 6. Errors

| Status | `code` | Cause |
|---|---|---|
| `400` | `RBAC_OPERATOR_SCOPE_REQUIRED`, `RBAC_OPERATOR_SCOPE_CONFLICT` | Several memberships and no Operator named, or two different ones. |
| `403` | `FORBIDDEN`, `RBAC_MEMBERSHIP_INACTIVE`, `RBAC_OPERATOR_INACTIVE` | Operator not approved, membership inactive, or missing `DRIVER_VIEW`. |
| `403` | `RIDE_ACCESS_DENIED` | Ride belongs to another Operator. |
| `404` | `RIDE_NOT_FOUND` | Ride does not exist. |
| `422` | `VALIDATION_ERROR` | Bad query (page/limit/date/uuid). |
