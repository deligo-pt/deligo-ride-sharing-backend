# Legacy KYC Document API

The old URL-based KYC flow still works. New Driver document screens use
[`/driver-documents`](../04-driver-documents-and-qualifications/README.md).

## 1. Routes

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/kyc/requirements` | Public |
| GET | `/api/v1/kyc/status` | Driver |
| POST | `/api/v1/kyc/documents` | Driver |
| GET | `/api/v1/kyc/documents/me` | Driver |
| GET | `/api/v1/kyc/documents/pending` | Admin |
| GET | `/api/v1/kyc/documents/all` | Admin |
| PATCH | `/api/v1/kyc/documents/:id/review` | Admin |

## 2. Old submit

`POST /api/v1/kyc/documents`

```json
{
  "documents": [
    {
      "documentType": "DRIVING_LICENSE",
      "documentUrl": "https://files.example.com/kyc-documents/licence.jpg",
      "expiryDate": "2031-12-31T00:00:00Z"
    },
    {
      "documentType": "NATIONAL_ID",
      "documentUrl": "https://files.example.com/kyc-documents/id.jpg"
    },
    {
      "documentType": "DRIVER_SELFIE",
      "documentUrl": "https://files.example.com/kyc-documents/selfie.jpg"
    },
    {
      "documentType": "PROOF_OF_ADDRESS",
      "documentUrl": "https://files.example.com/kyc-documents/address.pdf"
    },
    {
      "documentType": "TAX_ID",
      "documentUrl": "https://files.example.com/kyc-documents/tax.pdf"
    }
  ]
}
```

- All five types, exactly once.
- URLs must come from `POST /upload` with `folder=kyc-documents`.
- `expiryDate` required for `DRIVING_LICENSE`.
- Response `201` includes a legacy `DriverDocument` row.
- The success message says "All 7 KYC documents"; the schema actually requires five.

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

## 4. Why not to use it

- It uses public URLs, not private storage.
- It takes all documents at once.
- It can take an approved Driver out of service until re-approval.
- It does not provide the versioned per-record review and reconciliation.
- `private-document:<fileId>` markers need the private download route.

## 5. Migration

Use `/driver-documents/uploads` + `/driver-documents` for new submissions. The old rows remain
readable and can be reconciled by Admin through
`PATCH /api/v1/driver-documents/records/:recordId/reconcile`.

Full details: [legacy KYC documents](../04-driver-documents-and-qualifications/legacy-kyc-documents-and-reconciliation.md).
