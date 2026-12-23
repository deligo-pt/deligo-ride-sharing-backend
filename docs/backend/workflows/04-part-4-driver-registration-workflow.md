# Part 4 — Driver Registration Workflow

> Derived from `src/modules/driver/*`, `src/modules/driver-registration/*`, `src/modules/kyc/*`,
> `src/modules/driver-document/*` (projection), and `prisma/schema/{drivers,driver-registration}.prisma`.

## Purpose & Scope

Driver sign-up → registration (details + address + documents) → KYC review → account activation.
Completing registration or activating an account does **not** make a Driver eligible for rides —
eligibility is a separate, centralized computation (Part 9).

## Actors & Roles

| Actor | Role |
|---|---|
| `DRIVER` | Signs up, completes registration, submits KYC documents. |
| `ADMIN` / `SUPER_ADMIN` | Reviews KYC/registration and approves/rejects/block/unblocks. |

## Preconditions

- Driver signs up (`POST /auth/driver/signup` → verify OTP) → `User` (`DRIVER`,
  `PENDING_VERIFICATION`) + `DriverProfile` (`NOT_SUBMITTED`) + `Wallet` created atomically.

## Step-by-Step Flow

### Self-registration (`/driver-registrations/me`)

```
GET  /me            → my registration (or 404)
PUT  /me            → save details + address (DRAFT)
POST /me/submit     → submit for review (SUBMITTED)
POST /me/cancel     → cancel back to DRAFT
```

### KYC documents (`/kyc`)

```
GET  /kyc/requirements          → required document list
POST /kyc/documents             → submit KYC document URLs
GET  /kyc/status                → my KYC status
```

### Admin review (`/kyc`, `/driver-registrations`)

```
GET  /kyc/documents/pending, /kyc/profiles/pending, /kyc/pending
PATCH /kyc/documents/:id/review        → review a document
PATCH /kyc/profiles/:driverProfileId/review
PATCH /kyc/:id/accept-user | reject-user | block-user | unblock-user
GET  /driver-registrations/, /:id      → list/get registrations
PATCH /driver-registrations/:id/complete → mark registration COMPLETED
```

## State Transitions

- **User:** `PENDING_VERIFICATION → ACTIVE` (on approval) · `SUSPENDED` / `DEACTIVATED`.
- **KYC (`KycStatus`):** `NOT_SUBMITTED → PENDING_DOCS → UNDER_REVIEW → APPROVED` · `REJECTED`,
  `SUSPENDED`.
- **Registration:** `DRAFT → SUBMITTED → UNDER_REVIEW → APPROVED/COMPLETED` · `REJECTED`.

Approval is guarded: an account is only made `ACTIVE` when both KYC and the document are `APPROVED`;
otherwise it returns to review.

## Side Effects / Hooks / Redis & Audit

- **Eligibility recalc:** registration save/submit/cancel/complete call
  `observeDriverByUserId(..., 'REGISTRATION_CHANGE')`; KYC review calls `'KYC_REVIEW'`.
- **Offline on rejection/suspension:** KYC rejection/suspension sets `isAvailable=false` and removes
  Redis availability.
- Rejection/block revokes sessions and sends a SECURITY notification.

## Failure & Edge-Case Handling

- A barred (SUSPENDED/DEACTIVATED) account is never changed by a review (approve/reject refused).
- Reactivating a Driver restores the recorded standing, and only to `ACTIVE` when KYC + document are
  both `APPROVED`.
- Duplicate/missing document types and foreign/bad storage URLs are rejected at validation.

## Key API Endpoints

| Method | Path | Role |
|---|---|---|
| GET/PUT | `/api/v1/driver-registrations/me` | DRIVER |
| POST | `/api/v1/driver-registrations/me/submit`, `/me/cancel` | DRIVER |
| GET/PATCH | `/api/v1/driver-registrations/`, `/:id`, `/:id/complete` | ADMIN |
| POST/GET | `/api/v1/kyc/documents`, `/kyc/documents/me`, `/kyc/status`, `/kyc/requirements` | DRIVER |
| GET/PATCH | `/api/v1/kyc/documents/pending`, `/kyc/documents/:id/review`, `/kyc/profiles/:driverProfileId/review` | ADMIN |
| PATCH | `/api/v1/kyc/:id/{accept,reject,block,unblock}-user` | ADMIN |
