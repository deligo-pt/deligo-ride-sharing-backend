# Vehicle Management: Errors and Validation

## 1. Create/update field errors

| Path | Cause |
|---|---|
| `vehicleClass` | Missing/unknown enum |
| `vehicleType` | Missing/unknown enum |
| `brand` / `model` | Empty or over 80 |
| `year` | Not 1990..next year |
| `color` | Empty or over 40 |
| `licensePlate` | Empty, over 20, duplicate |
| `capacity` | Not a positive integer ≤ 60 |
| `vin` | Not 17 chars, I/O/Q, duplicate |
| `*Date` / `*ExpiryDate` | Bad ISO date or wrong order |
| `photos` | Not 1–5 URLs, duplicate, over 5 total |
| `category` | Unknown category |
| `storageKey` / `...Key` | Missing or empty |
| `fileUrl` / `...DocumentUrl` / `...EvidenceUrl` | Sent at all: public URLs are no longer accepted |
| `label` | Missing for `OTHER` |

## 2. Domain errors

| Status | `code` | Cause |
|---|---|---|
| `400` | `PRIVATE_FILE_REQUIRED` | A URL or another Operator's key was sent as a storage key |
| `400` | `PRIVATE_FILE_NOT_FOUND` | The key points to no stored file |
| `409` | `LEGACY_FILE` | Download link asked for an older public-URL file |
| `400` | `VEHICLE_INVALID_STATE` | Edit/submit/review/status action not allowed |
| `400` | `VEHICLE_INCOMPLETE` | Required fields missing at submit |
| `400` | `VEHICLE_DATA_EXPIRED` | Mandatory vehicle/TVDE date expired |
| `400` | `VEHICLE_DOCUMENTS_NOT_READY` | Missing/invalid/expired mandatory document |
| `400` | `VEHICLE_DOCUMENT_EXPIRY_REQUIRED` | Mandatory document without expiry |
| `400` | `VEHICLE_DOCUMENT_EXPIRED` | Past expiry |
| `400` | `VEHICLE_DOCUMENT_NOT_CURRENT` | Reviewing a superseded document |
| `400` | `VEHICLE_NOT_COMPLIANT` | Approval without all documents verified |
| `400` | `VEHICLE_OPERATOR_REQUIRED` | No Operator on the vehicle |
| `400` | `VEHICLE_OPERATOR_NOT_APPROVED` | Operator not approved |
| `400` | `VEHICLE_REJECTION_REASON_REQUIRED` | Rejecting without reason |
| `403` | `FORBIDDEN` | Missing permission / not approved Operator / not Admin |
| `404` | `NOT_FOUND` | Vehicle/document/Driver missing or outside scope |
| `409` | `CONFLICT` | Duplicate plate/VIN |
| `422` | `VALIDATION_ERROR` | Field/body/query failure |
| `429` | `RATE_LIMIT_EXCEEDED` | Too many requests |

## 3. UI mapping

| Situation | UI |
|---|---|
| `VEHICLE_INVALID_STATE` | Reload status; hide invalid action |
| `VEHICLE_INCOMPLETE` | Show the `errorSources` with `path: "missingFields"` |
| `VEHICLE_DATA_EXPIRED` | Show the `expiredFields` entries, or `message` if there are none; renew |
| `VEHICLE_DOCUMENTS_NOT_READY` | Show missing/invalid/expired document lists |
| `VEHICLE_DOCUMENT_EXPIRY_REQUIRED` | Open document form with expiry |
| `VEHICLE_DOCUMENT_EXPIRED` | Replace the document |
| `VEHICLE_DOCUMENT_NOT_CURRENT` | Reload; review the current row only |
| `VEHICLE_NOT_COMPLIANT` | Show unverified document categories |
| `VEHICLE_OPERATOR_NOT_APPROVED` | Disable approval/reinstatement |
| `CONFLICT` plate/VIN | Show field error |

### Reading the extra facts

There is **no `details` key** in an error response. The facts arrive in `errorSources`: `path` names
the list and each entry carries one value in `message`.

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Vehicle information is incomplete. Complete the required fields before submitting.",
  "code": "VEHICLE_INCOMPLETE",
  "errorSources": [
    { "path": "missingFields", "message": "registrationNumber" },
    { "path": "missingFields", "message": "insuranceExpiryDate" }
  ]
}
```

| `code` | `path` values | `message` holds |
|---|---|---|
| `VEHICLE_INCOMPLETE` | `missingFields` | A field name |
| `VEHICLE_DATA_EXPIRED` | `expiredFields` (none when only the TVDE registration expired: one entry with `path: ""`) | A field name |
| `VEHICLE_DOCUMENTS_NOT_READY` | `missingDocuments`, `invalidDocuments`, `expiredDocuments` | A readable name such as `insurance certificate` |
| `VEHICLE_NOT_COMPLIANT` | `unverifiedDocuments` | A readable name |

```js
const list = (error, path) =>
  error.errorSources.filter((source) => source.path === path).map((source) => source.message);
```

## 4. Status/action matrix

| Status | Operator edit | Operator submit | Admin document review | Admin vehicle review |
|---|---|---|---|---|
| `DRAFT` | Yes | Yes | No | No |
| `PENDING_REVIEW` | Yes | No | Yes | Yes |
| `APPROVED` | Yes -> review | No | No | No |
| `REJECTED` | Yes | Yes | No | No |
| `EXPIRED` | Yes -> review | Yes | No | No |
| `SUSPENDED` | No | No | No | Reinstate only |
| `DEACTIVATED` | No | No | No | Reactivate only |

## 5. Expiry UI

- `currentDocuments[].isExpired` is the per-document truth.
- `vehicle.status === "EXPIRED"` is the vehicle-level truth.
- A vehicle can be `APPROVED` with a future document set; it can become `EXPIRED` later without an
  Admin action.
- Do not show a renew button to a Driver; only the Operator can add documents.
