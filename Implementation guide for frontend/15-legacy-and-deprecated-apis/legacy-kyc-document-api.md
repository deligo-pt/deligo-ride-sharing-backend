# Legacy KYC Document API

The old URL-based KYC **submission is retired**; only the reads and the review of old records still
work. Driver document screens use
[`/driver-documents`](../04-driver-documents-and-qualifications/README.md).

## 1. Routes

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/kyc/requirements` | Public |
| GET | `/api/v1/kyc/status` | Driver |
| POST | `/api/v1/kyc/documents` | Retired: `410 ENDPOINT_RETIRED` |
| GET | `/api/v1/kyc/documents/me` | Driver |
| GET | `/api/v1/kyc/documents/pending` | Admin |
| GET | `/api/v1/kyc/documents/all` | Admin |
| PATCH | `/api/v1/kyc/documents/:id/review` | Admin |

## 2. Old submit (retired)

The submit route answers `410 ENDPOINT_RETIRED`, whatever the body. Remove any call to it.

## 3. Old review

`PATCH /api/v1/kyc/documents/:id/review`

```json
{
  "verificationStatus": "APPROVED",
  "reviewNote": "Checked"
}
```

Allowed: `APPROVED`, `REJECTED`, `SUSPENDED`, `TEMPORARILY_BLOCKED`. `rejectionReason` required
except for approval, 5–500.

## 4. Old records

- Rows submitted before the route was retired may hold public URLs.
- `private-document:<fileId>` markers need the private download route.

## 5. Migration

Use `/driver-documents/uploads` + `/driver-documents` for all submissions. The old rows remain
readable and can be reconciled by Admin through
`PATCH /api/v1/driver-documents/records/:recordId/reconcile`.

Full details: [legacy KYC documents](../04-driver-documents-and-qualifications/legacy-kyc-documents-and-reconciliation.md).
