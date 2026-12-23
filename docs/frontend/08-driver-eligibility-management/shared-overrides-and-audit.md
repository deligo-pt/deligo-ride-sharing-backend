# Shared: Eligibility Overrides and Audit

## 1. Two override kinds

| Kind | Purpose | Reason codes |
|---|---|---|
| `BLOCK` | Temporary compliance/operational restriction | None |
| `EXEMPTION` | Suppress a narrow documentary/date blocker | At least one allow-listed code |

Overrides are Admin-only. Operators can read them but cannot create/revoke.

## 2. Override object

`GET /admin/driver-eligibility/:id` returns `data.overrides[]`:

```json
{
  "id": "ov1...",
  "driverProfileId": "d1...",
  "kind": "BLOCK",
  "status": "ACTIVE",
  "reasonCodes": [],
  "reason": "Compliance review",
  "startsAt": "2026-12-10T09:00:00.000Z",
  "expiresAt": "2026-12-20T18:00:00.000Z",
  "createdById": "u6...",
  "createdBy": {
    "id": "u6...",
    "firstName": "Admin",
    "lastName": "User",
    "email": "admin@deligo.test",
    "phone": null,
    "status": "ACTIVE",
    "isDeleted": false
  },
  "revokedAt": null,
  "revokedById": null,
  "revokedBy": null,
  "revocationReason": null,
  "createdAt": "2026-12-10T09:00:00.000Z",
  "updatedAt": "2026-12-10T09:00:00.000Z",
  "effectiveStatus": "ACTIVE"
}
```

`effectiveStatus` is `EXPIRED` when the row is still `ACTIVE` but `expiresAt` has passed.

## 3. Create BLOCK

`POST /api/v1/admin/driver-eligibility/:driverProfileId/overrides`

```json
{
  "kind": "BLOCK",
  "reason": "Compliance review",
  "note": "Temporary hold",
  "expiresAt": "2026-12-20T18:00:00Z"
}
```

- `reason` 3–1000.
- `note` 3–2000, stored in audit metadata.
- `startsAt` optional; defaults now.
- `expiresAt` optional; after `startsAt` or future if no start.
- Only one `ACTIVE` BLOCK per Driver.
- Adds `DRIVER_MANUALLY_BLOCKED` and `COMPLIANCE_RESTRICTION_ACTIVE`; status
  `TEMPORARILY_BLOCKED`.
- Driver switched offline and notified.

`201` returns the detail shape.

## 4. Create EXEMPTION

```json
{
  "kind": "EXEMPTION",
  "reason": "Document renewal in progress",
  "reasonCodes": ["DRIVER_DOCUMENT_EXPIRED"],
  "startsAt": "2026-12-10T09:00:00Z",
  "expiresAt": "2026-12-20T18:00:00Z"
}
```

Allowed codes:

`DRIVER_DOCUMENT_EXPIRED`, `DRIVER_DOCUMENT_EXPIRY_MISSING`, `VEHICLE_DOCUMENT_EXPIRED`,
`VEHICLE_DOCUMENT_EXPIRY_MISSING`, `OPERATOR_LICENCE_EXPIRY_MISSING`.

- At least one code is required.
- Only one `ACTIVE` EXEMPTION per Driver.
- It removes only those reason codes; the underlying data is unchanged.
- It cannot exempt identity, account, KYC, association, assignment, vehicle-approval or active-ride
  blockers.

`201` returns the detail shape.

## 5. Revoke

`PATCH /api/v1/admin/driver-eligibility/:driverProfileId/overrides/:overrideId/revoke`

```json
{ "reason": "Review cleared" }
```

- `reason` 3–1000.
- `ACTIVE` -> `REVOKED` with actor/time/reason.
- Writes `OVERRIDE_REVOKED`, re-evaluates, notifies.
- `409` if expired, already revoked, or concurrent.
- No hard delete.

## 6. Automatic expiry

An override with `expiresAt <= now` is ignored by the evaluator even before the row is updated.
The management layer synchronises it to `EXPIRED` and audits `OVERRIDE_EXPIRED` with actor role
`SYSTEM`.

## 7. History vs audit

| Table | Records | Fields |
|---|---|---|
| History | Standing verdict changes | `seq`, `previousEligible`, `eligible`, `reasonCodes`, `previousStatus`, `status`, `reasons`, `calculatedAt`, `trigger`, `createdAt` |
| Audit | Management actions | `action`, actor, role, reason, metadata, `createdAt` |

History is written only when the outcome/codes change. Audit is written for every recheck and override
action.

Audit actions: `COMPLIANCE_VERIFIED`, `RECHECKED`, `OVERRIDE_CREATED`, `OVERRIDE_REVOKED`, `OVERRIDE_EXPIRED`,
`STATUS_CHANGED`.

## 8. UI rules

- Show override type, reason, start, expiry, status.
- Show the Admin/actor and revocation reason for history.
- Do not offer a delete action; revoke.
- Do not let an Operator create/revoke.
- On `409`, reload the override/verdict.
- A `BLOCK` is a compliance state; show support, not a retry loop.
