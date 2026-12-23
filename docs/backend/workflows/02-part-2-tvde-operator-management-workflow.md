# Part 2 — TVDE Operator Management Workflow

> Derived from `src/modules/operator/*`, `src/modules/kyc/kyc.service.ts` (approval decisions),
> `src/modules/operator/operator.access.ts`, and `prisma/schema/tvde.prisma`.

## Purpose & Scope

TVDE Operator onboarding: a company signs up, submits its business, location, bank and licence
details plus documents, and is reviewed and approved by an Admin. An approved Operator with a valid
IMT TVDE licence is the precondition for Driver associations (Part 6), vehicles (Part 7) and
assignments (Part 8).

## Actors & Roles

| Actor | Role |
|---|---|
| `TVDE_OPERATOR` (owner) | Completes onboarding, records/renews IMT licence dates. |
| `ADMIN` / `SUPER_ADMIN` | Reviews and approves/rejects/suspends/deactivates the Operator. |

## Preconditions

- Operator has signed up (`POST /auth/operator/signup` → verify) and holds a `TvdeOperator` row in
  `DRAFT`.
- An Admin account exists to review.

## Step-by-Step Flow

### Onboarding (`/operator/onboarding/*`)

```
GET  /operator/onboarding/status        → current onboarding state
PATCH /operator/onboarding/business     → trading/legal name, registration #, NIF, contact
PATCH /operator/onboarding/location     → address, lat/lng
PATCH /operator/onboarding/bank         → account holder, IBAN
PATCH /operator/onboarding/documents    → company/NIF/licence/address/representative/IBAN docs
PATCH /operator/licence                 → record or renew IMT licence dates (also post-approval)
POST /operator/onboarding/submit        → SUBMITTED (validates documents + licence expiry)
```

### Admin review (`/kyc/*`)

```
GET  /kyc/pending                      → pending KYC reviews (DRIVER + TVDE_OPERATOR)
PATCH /kyc/:id/accept-user             → approve Operator (User → ACTIVE, Operator → APPROVED)
PATCH /kyc/:id/reject-user             → reject (Operator → REJECTED, rejection reason)
PATCH /kyc/:id/block-user              → suspend Operator (User + Operator → SUSPENDED)
PATCH /kyc/:id/unblock-user            → restore previous standing
PATCH /kyc/operators/:id/licence-expiry → set operator IMT licence expiry (admin)
```

Operator approval validates that the IMT licence number and expiry are present and the licence is
not already expired.

## State Transitions

`DRAFT → SUBMITTED → UNDER_REVIEW → APPROVED` · `REJECTED` · `SUSPENDED` (restorable) ·
`DEACTIVATED`.

- The user account (`UserStatus`) and operator profile (`OperatorStatus`) are mirrored on every
  decision: approving sets both active/approved, blocking sets both suspended.
- Suspending an Operator via the generic admin route `PATCH /users/:userId/status` is mirrored onto
  `TvdeOperator.status` (see Part 1/user service) so the fleet stops being dispatch-eligible.

## Side Effects / Hooks / Redis & Audit

- **Eligibility recalc:** every operator lifecycle decision (approve/reject/block/unblock/licence
  expiry) calls `EligibilityService.observeDriversForOperator(operatorId, 'OPERATOR_CHANGE')`, which
  re-evaluates all associated Drivers and (Part 10) removes their Redis availability/location records
  when the Operator becomes non-dispatchable.
- **Sessions:** blocking/deactivating revokes the operator's sessions.
- **Notification:** a SECURITY notification is sent on block/unblock.
- Operator documents carry their own `DocumentVerificationStatus` and versioning.

## Failure & Edge-Case Handling

- Submission without the required documents, or with a licence that has no expiry / a past expiry, is
  refused (validation).
- A past licence expiry cannot be recorded during onboarding (renewal after approval is allowed and
  triggers eligibility recalc).
- Only `ADMIN`/`SUPER_ADMIN` can review; the Operator cannot self-approve.

## Key API Endpoints

| Method | Path | Role |
|---|---|---|
| GET/PATCH | `/api/v1/operator/onboarding/{status,business,location,bank,documents}` | TVDE_OPERATOR |
| POST | `/api/v1/operator/onboarding/submit` | TVDE_OPERATOR |
| PATCH | `/api/v1/operator/licence` | TVDE_OPERATOR |
| GET | `/api/v1/kyc/pending`, `/kyc/documents/pending`, `/kyc/profiles/pending` | ADMIN |
| PATCH | `/api/v1/kyc/:id/accept-user`, `reject-user`, `block-user`, `unblock-user` | ADMIN |
| PATCH | `/api/v1/kyc/operators/:id/licence-expiry` | ADMIN |
