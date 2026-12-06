# Vehicle Management

## Navigation

- Module Purpose
- Panels That Use This Module
- Vehicle Approval Statuses
- API Index and API Reference
- Related Modules and Frontend Implementation Notes

Related Documentation: Driver and KYC, File Upload, Fleet Management, Operator Onboarding, Common Workflows.

## Module Purpose

Vehicle Management lets a Driver register and maintain their vehicle, and lets Admins approve it. An approved vehicle is one of the conditions for a Driver to receive rides.

## Panels That Use This Module

| Panel | What it can do |
|---|---|
| Driver Panel | Register a vehicle, read it, update it, save photos. |
| Admin Panel | List vehicles and approve, reject or suspend them. |
| Super Admin Panel | Everything the Admin Panel can do. |
| TVDE Operator Panel, Fleet Manager Panel | No vehicle API today (see Fleet Management). |

## Vehicle Approval Statuses

| Status | Meaning |
|---|---|
| `PENDING_REVIEW` | New or changed vehicle waiting for an Admin. |
| `APPROVED` | Accepted. The vehicle can be used for rides. |
| `REJECTED` | Declined. The note explains why. The Driver can edit and resubmit. |
| `SUSPENDED` | Withdrawn by an Admin. |

Transitions: a Driver's registration, update or photo save sets `PENDING_REVIEW`. An Admin sets `APPROVED`, `REJECTED` or `SUSPENDED`. Admins cannot set `PENDING_REVIEW`.

## API Index

| API | Method | Endpoint | Used by |
|---|---|---|---|
| Register my vehicle | POST | `/api/v1/vehicles` | Driver Panel |
| My vehicle | GET | `/api/v1/vehicles/me` | Driver Panel |
| Update my vehicle | PATCH | `/api/v1/vehicles` | Driver Panel |
| Save vehicle photos | POST | `/api/v1/vehicles/photos` | Driver Panel |
| List vehicles | GET | `/api/v1/vehicles` | Admin Panel, Super Admin Panel |
| Approve / reject / suspend a vehicle | PATCH | `/api/v1/vehicles/:id/review` | Admin Panel, Super Admin Panel |

## API Reference

### Register my vehicle

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/vehicles` |
| **Purpose** | Lets a Driver register the vehicle they will drive. |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 03 - Driver Panel › Vehicle › Register my vehicle |

Registers the Driver's vehicle and makes it the ACTIVE assignment. Without an Operator association the vehicle stays unaffiliated; with one it is created under the Operator (which must be APPROVED). `licensePlate` is a required field of the request body and must be unique: a plate that is already registered to another vehicle is refused with `400 BAD_REQUEST`.

**Request body**

```json
{
  "vehicleClass": "ECONOMY",
  "vehicleType": "Sedan",
  "brand": "Toyota",
  "model": "Corolla",
  "year": 2022,
  "color": "White",
  "licensePlate": "AA-12-BB"
}
```

- `vehicleClass`: ECONOMY | COMFORT | PREMIUM. `vehicleType`: SUV | Sedan | Hatchback | Micro | Motorcycle | PickupTruck.
- `year`: 1990 to next year. Optional: `capacity`, `registrationDocumentUrl`, `insuranceDocumentUrl` (upload folder `vehicle-documents`) and their `...ExpiryDate` (ISO 8601).

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `vehicleClass` | enum | Yes | `ECONOMY`, `COMFORT` or `PREMIUM`. |
| `vehicleType` | enum | Yes | `SUV`, `Sedan`, `Hatchback`, `Micro`, `Motorcycle` or `PickupTruck`. |
| `brand` | string | Yes | Not empty. |
| `model` | string | Yes | Not empty. |
| `year` | integer | Yes | From 1990 to next year. |
| `color` | string | Yes | Not empty. |
| `licensePlate` | string | Yes | Not empty. Must not belong to another vehicle. |
| `capacity` | integer | No | Greater than 0. |
| `registrationDocumentUrl` | URL | No | A URL from the upload API, folder `vehicle-documents`. |
| `registrationExpiryDate` | ISO 8601 datetime (UTC, `Z`) | No | Expiry of the registration. |
| `insuranceDocumentUrl` | URL | No | A URL from the upload API, folder `vehicle-documents`. |
| `insuranceExpiryDate` | ISO 8601 datetime (UTC, `Z`) | No | Expiry of the insurance. |

**Success response** - `201`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Vehicle created successfully",
  "data": {
    "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60",
    "tvdeOperatorId": null,
    "vehicleClass": "ECONOMY",
    "vehicleType": "Sedan",
    "brand": "Toyota",
    "model": "Corolla",
    "year": 2022,
    "color": "White",
    "licensePlate": "AA-12-BB",
    "capacity": null,
    "registrationDocumentUrl": null,
    "registrationExpiryDate": null,
    "insuranceDocumentUrl": null,
    "insuranceExpiryDate": null,
    "photoUrls": [],
    "approvalStatus": "PENDING_REVIEW",
    "adminNote": null,
    "reviewedAt": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:00:00.000Z",
    "driverProfile": {
      "id": "<uuid>",
      "licenseNumber": null,
      "user": {
        "id": "<uuid>",
        "firstName": "João",
        "lastName": "Costa",
        "email": "driver@example.com"
      }
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | A vehicle is already registered for this driver profile ("Use PATCH to update it."). This is the most common case: a Driver has one vehicle, so call *Update my vehicle* instead. |
| 400 | `BAD_REQUEST` | Licence plate already registered to another vehicle. |
| 409 | `CONFLICT` | This vehicle or driver already has an active assignment. |
| 403 | `FORBIDDEN` | The associated Operator is not approved for vehicles. |
| 422 | `VALIDATION_ERROR` | Invalid enum value, year or URL. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Validation rules (backend)**

- `vehicleClass` is a free choice of the client here; it does not have to match the class that the fare engine derives from `vehicleType`.

**Business rules (backend)**

- The Driver needs a driver profile (`404` otherwise) and must not already have a current vehicle (`400`: use *Update my vehicle*).
- If the Driver has an ACTIVE Operator association, the vehicle is created under that Operator, which must be approved (`403` otherwise). Without an association, the vehicle stays unaffiliated and is the Driver's own.
- The vehicle starts with `approvalStatus: PENDING_REVIEW` and becomes the Driver's ACTIVE vehicle assignment.
- Two simultaneous requests can end in `409 CONFLICT` (an assignment already exists).

**Side effects**

- Creates the vehicle and its ACTIVE assignment to the Driver. No notification is sent at registration.

**Frontend integration notes (recommendations)**

- Upload the registration and insurance documents first, then send their URLs.
- After registering, show "Waiting for approval" and use *Am I eligible to receive rides?* to decide whether the Driver can go online.

Related Documentation: API Error Handling.

### My vehicle

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/vehicles/me` |
| **Purpose** | Shows the Driver's current vehicle and its approval status. |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 03 - Driver Panel › Vehicle › My vehicle |

The Driver's current (ACTIVE) vehicle with its approval status.

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicle retrieved successfully",
  "data": {
    "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60",
    "tvdeOperatorId": null,
    "vehicleClass": "ECONOMY",
    "vehicleType": "Sedan",
    "brand": "Toyota",
    "model": "Corolla",
    "year": 2022,
    "color": "White",
    "licensePlate": "AA-12-BB",
    "capacity": null,
    "registrationDocumentUrl": null,
    "registrationExpiryDate": null,
    "insuranceDocumentUrl": null,
    "insuranceExpiryDate": null,
    "photoUrls": [],
    "approvalStatus": "PENDING_REVIEW",
    "adminNote": null,
    "reviewedAt": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:00:00.000Z",
    "driverProfile": {
      "id": "<uuid>",
      "licenseNumber": null,
      "user": {
        "id": "<uuid>",
        "firstName": "João",
        "lastName": "Costa",
        "email": "driver@example.com"
      }
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No vehicle registered yet. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Returns the vehicle of the Driver's ACTIVE assignment. If there is none, `404` ("No vehicle found for this driver. Please register your vehicle first.").

**Frontend integration notes (recommendations)**

- Treat `404` as "not registered yet" and show the registration form, not an error banner.

Related Documentation: API Error Handling.

### Update my vehicle

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/vehicles` |
| **Purpose** | Changes the details of the Driver's own vehicle. |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 03 - Driver Panel › Vehicle › Update my vehicle |

Updates the Driver's own vehicle (any subset of the registration fields). A vehicle managed by an Operator cannot be edited by the Driver.

> **Approval is reset by this call.** Every successful edit sets `approvalStatus` back to `PENDING_REVIEW` and clears `adminNote` and `reviewedAt` (verified in `vehicle.service.ts`), **even if the vehicle was `APPROVED` before**. Until an Admin approves it again (*Vehicle review* in the Admin panel) the Driver fails the eligibility check with `VEHICLE_NOT_APPROVED`: `GET /drivers/me/eligibility` returns `eligible: false` and `PATCH /rides/:id/accept` answers `403 DRIVER_NOT_ELIGIBLE`.
>
> **What the app should do:** after the call show the returned `approvalStatus` ("Your vehicle is being reviewed again"), warn the user **before** they save an edit that it will take the vehicle out of service until it is re-approved, and offer "Go online" only when `GET /drivers/me/eligibility` says `eligible: true`. The Driver is told about the decision by a notification. A vehicle managed by an Operator cannot be edited by the Driver at all (`403`), so this applies to self-registered vehicles.

**Request body**

```json
{
  "color": "Black",
  "capacity": 4
}
```

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| any field of *Register my vehicle* | same as registration | No | Send only the fields to change. Same rules as registration; an empty body is accepted and still resets the approval. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicle updated successfully",
  "data": {
    "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60",
    "tvdeOperatorId": null,
    "vehicleClass": "ECONOMY",
    "vehicleType": "Sedan",
    "brand": "Toyota",
    "model": "Corolla",
    "year": 2022,
    "color": "Black",
    "licensePlate": "AA-12-BB",
    "capacity": 4,
    "registrationDocumentUrl": null,
    "registrationExpiryDate": null,
    "insuranceDocumentUrl": null,
    "insuranceExpiryDate": null,
    "photoUrls": [],
    "approvalStatus": "PENDING_REVIEW",
    "adminNote": null,
    "reviewedAt": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:00:00.000Z",
    "driverProfile": {
      "id": "<uuid>",
      "licenseNumber": null,
      "user": {
        "id": "<uuid>",
        "firstName": "João",
        "lastName": "Costa",
        "email": "driver@example.com"
      }
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No vehicle. |
| 403 | `FORBIDDEN` | The vehicle is managed by an Operator. |
| 400 | `BAD_REQUEST` | Licence plate already registered to another vehicle. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 422 | `VALIDATION_ERROR` | Request body, query or path parameter failed validation (`errorSources[]` lists each field). |

**Business rules (backend)**

- A vehicle managed by an Operator (`tvdeOperatorId` is set) cannot be edited by the Driver (`403`).
- A changed `licensePlate` must be free (`400`).
- Every successful update resets `approvalStatus` to `PENDING_REVIEW`, clears `adminNote` and `reviewedAt`, even when nothing really changed.

**Frontend integration notes (recommendations)**

- Warn before saving. Disable "Go online" until `approvalStatus` is `APPROVED` again.

Related Documentation: API Error Handling.

### Save vehicle photos

| Field | Description |
|---|---|
| **Method** | `POST` |
| **Endpoint** | `/api/v1/vehicles/photos` |
| **Purpose** | Adds photos of the vehicle to its profile. |
| **Used by** | Driver Panel |
| **Authentication** | Bearer access token |
| **Required role** | `DRIVER` |
| **Path parameters** | None |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 03 - Driver Panel › Vehicle › Save vehicle photos |

Attaches 1-5 photo URLs to the vehicle. Each URL must come from the upload API with `folder=vehicle-photos` (upload with `folder=vehicle-photos` first).

> **Approval is reset by this call.** Saving photos also sets `approvalStatus` back to `PENDING_REVIEW` and clears `adminNote` and `reviewedAt` (verified in `vehicle.service.ts`), **even if the vehicle was `APPROVED` before**. Until an Admin approves it again (*Vehicle review* in the Admin panel) the Driver fails the eligibility check with `VEHICLE_NOT_APPROVED`: `GET /drivers/me/eligibility` returns `eligible: false` and `PATCH /rides/:id/accept` answers `403 DRIVER_NOT_ELIGIBLE`.
>
> **What the app should do:** after the call show the returned `approvalStatus` ("Your vehicle is being reviewed again"), warn the user **before** they save an edit that it will take the vehicle out of service until it is re-approved, and offer "Go online" only when `GET /drivers/me/eligibility` says `eligible: true`. The Driver is told about the decision by a notification. A vehicle managed by an Operator cannot be edited by the Driver at all (`403`), so this applies to self-registered vehicles.

**Request body**

```json
{
  "photos": [
    "https://storage.example.com/deligo/vehicle-photos/1733000000000-front.jpg"
  ]
}
```

- `photos`: 1 to 5 unique URLs.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `photos` | array of URLs | Yes | 1 to 5 distinct URLs, each from the upload API, folder `vehicle-photos`. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicle photos saved successfully",
  "data": {
    "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60",
    "tvdeOperatorId": null,
    "vehicleClass": "ECONOMY",
    "vehicleType": "Sedan",
    "brand": "Toyota",
    "model": "Corolla",
    "year": 2022,
    "color": "White",
    "licensePlate": "AA-12-BB",
    "capacity": null,
    "registrationDocumentUrl": null,
    "registrationExpiryDate": null,
    "insuranceDocumentUrl": null,
    "insuranceExpiryDate": null,
    "photoUrls": [
      "https://storage.example.com/deligo/vehicle-photos/1733000000000-front.jpg"
    ],
    "approvalStatus": "PENDING_REVIEW",
    "adminNote": null,
    "reviewedAt": null,
    "createdAt": "2026-12-03T09:00:00.000Z",
    "updatedAt": "2026-12-03T09:00:00.000Z",
    "driverProfile": {
      "id": "<uuid>",
      "licenseNumber": null,
      "user": {
        "id": "<uuid>",
        "firstName": "João",
        "lastName": "Costa",
        "email": "driver@example.com"
      }
    }
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No vehicle. |
| 400 | `BAD_REQUEST` | More than 5 photos in total. |
| 422 | `VALIDATION_ERROR` | A URL is not from the `vehicle-photos` folder, or duplicates. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Business rules (backend)**

- Photos are **added** to the ones already saved; a URL that is already saved is ignored. The total of saved photos may not exceed 5 (`400`).
- A vehicle managed by an Operator cannot be edited by the Driver (`403`). With no vehicle, `404`.
- The approval is reset to `PENDING_REVIEW`.

**Frontend integration notes (recommendations)**

- Show how many of the 5 slots are used (`photoUrls.length` of *My vehicle*).
- There is no endpoint to remove a photo.

Related Documentation: API Error Handling.

### List vehicles

| Field | Description |
|---|---|
| **Method** | `GET` |
| **Endpoint** | `/api/v1/vehicles` |
| **Purpose** | Lets an Admin see all vehicles for review. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | None |
| **Query parameters** | `status` (PENDING_REVIEW \| APPROVED \| REJECTED \| SUSPENDED, optional) - Filter by approval status. Not paginated. |
| **Request headers** | `Authorization: Bearer <accessToken>` |
| **Postman** | 06 - Admin Panel › Vehicle review › List vehicles |

All vehicles, newest first.

**Query parameter details**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `status` | string | No | Intended values `PENDING_REVIEW`, `APPROVED`, `REJECTED`, `SUSPENDED`. The status query is validated as a string, but it is not checked against the allowed enum values. Another value reaches Prisma and fails with `400 DATABASE_VALIDATION_ERROR`. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicles retrieved successfully",
  "data": [
    {
      "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60",
      "approvalStatus": "PENDING_REVIEW",
      "licensePlate": "AA-12-BB",
      "driverProfile": null
    }
  ]
}
```

> **Note:** Vehicle rows have the same fields as *Register my vehicle* (Driver panel).

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |
| 400 | `DATABASE_VALIDATION_ERROR` | `status` is not one of the four values. The status query is validated as a string, but it is not checked against the allowed enum values. Invalid values reach Prisma and produce the database validation error, so the answer is this `400`, not `422`. |

**Business rules (backend)**

- Newest first, not paginated. Each vehicle includes the driver currently assigned (`driverProfile`), or `null`.

**Frontend integration notes (recommendations)**

- Use a fixed dropdown for the status filter so an invalid value cannot be sent.
- For a large fleet the full list may be big; filter by `PENDING_REVIEW` for the review queue.

Related Documentation: API Error Handling.

### Approve / reject / suspend a vehicle

| Field | Description |
|---|---|
| **Method** | `PATCH` |
| **Endpoint** | `/api/v1/vehicles/:id/review` |
| **Purpose** | Records the Admin's decision on a vehicle. |
| **Used by** | Admin Panel, Super Admin Panel |
| **Authentication** | Bearer access token |
| **Required role** | `ADMIN`, `SUPER_ADMIN` |
| **Path parameters** | `id` - the vehicle id. The route does not validate its format; an unknown id answers `404`. |
| **Query parameters** | None |
| **Request headers** | `Authorization: Bearer <accessToken>`; `Content-Type: application/json` |
| **Postman** | 06 - Admin Panel › Vehicle review › Approve / reject / suspend a vehicle |

Decides on a vehicle (`vehicleId`). `adminNote` is required for REJECTED / SUSPENDED. The Driver is notified.

**Request body**

```json
{
  "approvalStatus": "APPROVED"
}
```

- `approvalStatus`: APPROVED | REJECTED | SUSPENDED; `adminNote` required unless APPROVED.

**Request fields**

| Field | Type | Required | Description and validation |
|---|---|---|---|
| `approvalStatus` | enum | Yes | `APPROVED`, `REJECTED` or `SUSPENDED`. |
| `adminNote` | string | Conditional | Required for `REJECTED` and `SUSPENDED`. Optional for `APPROVED`. |

**Success response** - `200`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Vehicle reviewed successfully",
  "data": {
    "id": "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60",
    "approvalStatus": "APPROVED",
    "adminNote": null,
    "reviewedAt": "2026-12-03T10:00:00.000Z"
  }
}
```

**Possible error responses**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such vehicle. |
| 400 | `BAD_REQUEST` | The vehicle already has that status. |
| 422 | `VALIDATION_ERROR` | `adminNote` missing for a rejection / suspension. |
| 401 | `UNAUTHORIZED` | Missing, expired or revoked access token, or the account is no longer usable. |
| 403 | `FORBIDDEN` | The signed-in role may not call this endpoint. |

**Validation rules (backend)**

- `adminNote` required unless `APPROVED` is a cross-field rule checked by the backend (`422`).

**Business rules (backend)**

- Setting the status the vehicle already has answers `400` ("Vehicle is already ..."). `PENDING_REVIEW` cannot be set by an Admin.
- The decision is stored with `reviewedAt` and the note.

**Side effects**

- The Driver of the vehicle receives a `SYSTEM` notification ("Vehicle approved", "Vehicle rejected" or "Vehicle suspended"), including the note.
- A vehicle that is not `APPROVED` makes the Driver ineligible for rides.

**Frontend integration notes (recommendations)**

- Show the note field only for reject and suspend, and require it.

Related Documentation: API Error Handling.

## Vehicle Fields

| Field | Description |
|---|---|
| `id` | Vehicle id. |
| `tvdeOperatorId` | The Operator the vehicle belongs to, or `null` for an unaffiliated vehicle. |
| `vehicleClass`, `vehicleType` | Class and type. |
| `brand`, `model`, `year`, `color`, `licensePlate`, `capacity` | Vehicle details. |
| `registrationDocumentUrl`, `registrationExpiryDate`, `insuranceDocumentUrl`, `insuranceExpiryDate` | Documents and expiry dates. |
| `photoUrls` | Up to 5 photo URLs. |
| `approvalStatus`, `adminNote`, `reviewedAt` | The review result. |
| `driverProfile` | The Driver currently assigned (`id`, `licenseNumber`, `user`), or `null`. |
| `createdAt`, `updatedAt` | Timestamps. |

## Related Modules

- Driver and KYC: eligibility needs an approved vehicle.
- Fleet Management: Driver–Operator associations (Part 6); Operator-owned vehicle listing and assignment APIs are still missing.
- File Upload: documents and photos.
- Ride Management: the vehicle type decides which rides a Driver can accept.

## Frontend Implementation Notes

- Re-check eligibility after every vehicle change and after a notification about a review.
- Operator-managed vehicles are read-only for the Driver.
- A plate can belong to only one vehicle in the whole system.
