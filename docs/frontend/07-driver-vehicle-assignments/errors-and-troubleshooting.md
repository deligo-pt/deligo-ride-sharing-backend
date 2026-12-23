# Assignments: Errors and Troubleshooting

## 1. Domain codes

| Code | Status | Cause | UI |
|---|---|---|---|
| `ASSIGNMENT_INVALID_STATE` | `409` | Action not allowed from current status | Reload; show allowed actions |
| `ASSIGNMENT_UNCHANGED` | `400` | Replacement resolves to the same pair | Keep current |
| `ASSIGNMENT_CONFLICT` | `409` | Driver/Vehicle has a live assignment | Show conflict |
| `ASSIGNMENT_DRIVER_NOT_ELIGIBLE` | `409` | Driver checks failed | Show driver reason paths |
| `ASSIGNMENT_VEHICLE_NOT_ELIGIBLE` | `409` | Vehicle checks failed | Show vehicle reason paths |
| `ASSIGNMENT_NOT_ELIGIBLE` | `409` | Both failed | Show both |
| `ASSIGNMENT_REACTIVATION_BLOCKED` | `409` | Reactivation checks failed | Show reasons |
| `FORBIDDEN` | `403` | Role/membership/permission/Operator approval | Hide action |
| `NOT_FOUND` | `404` | Resource missing or outside Operator | Treat as unavailable |
| `VALIDATION_ERROR` | `422` | Bad body/query/id | Map fields |

## 2. Error source paths

| Prefix | Meaning |
|---|---|
| `driver.<code>` | Driver eligibility reason |
| `vehicle.<code>` | Vehicle compliance reason |
| `driverProfileId` | Driver conflict/missing |
| `vehicleId` | Vehicle conflict/outside Operator |
| `""` | General assignment error |

Map `driver.*` to the Driver card and `vehicle.*` to the Vehicle card.

## 3. Common scenarios

### "This Driver already has a live assignment"

The Driver is `ACTIVE` or `SUSPENDED` in another assignment. Terminate/replace the existing one
first. `409 ASSIGNMENT_CONFLICT`.

### "This Vehicle already has a live assignment"

Same for the Vehicle. A suspended assignment still reserves it.

### Driver is eligible but creation fails

Check the Vehicle. `ASSIGNMENT_VEHICLE_NOT_ELIGIBLE` is returned when only the Vehicle fails. Read
`vehicle.<code>`.

### Vehicle is eligible but creation fails

Check the Driver. `ASSIGNMENT_DRIVER_NOT_ELIGIBLE` is returned when only the Driver fails.

### Reactivation fails

Reactivation re-runs Driver and Vehicle checks and conflicts. `409
ASSIGNMENT_REACTIVATION_BLOCKED` means the pair is no longer valid. Fix the reason or terminate and
create a new pair.

### Assignment is ACTIVE but the Driver cannot go online

An `ACTIVE` assignment is not the full eligibility verdict. Check:

- `GET /drivers/me/eligibility`;
- association status;
- Operator licence expiry;
- vehicle documents/expiry;
- Driver documents/KYC;
- active ride.

### Admin cannot change an assignment

Correct. Admin assignment routes are read-only. The Operator/Fleet Manager must change it. An Admin
token on `/operator/assignments` is `403`.

## 4. UI status mapping

| Status | Badge | Actions |
|---|---|---|
| `ACTIVE` | Active | Change/suspend/terminate |
| `SUSPENDED` | Suspended | Reactivate/terminate |
| `TERMINATED` | Ended | View |
| `REPLACED` | Replaced | View chain |

## 5. Operational validity reasons

Display `invalidityReasons[].code` as machine-readable and `message` as user text. Do not recalculate
validity from status alone; the server evaluates documents, Operator, association and assignment
together. Driver checks include the driving licence and IMT/CMTVDE registration **expiry**
(`driver.DRIVER_IMT_REGISTRATION_EXPIRED`), the certificates (`driver.DRIVER_GROUP_2_INVALID`,
`driver.DRIVER_CMTVDE_INVALID`) and criminal-record compliance
(`driver.CRIMINAL_RECORD_CHECK_REQUIRED`) in addition to KYC and documents.
