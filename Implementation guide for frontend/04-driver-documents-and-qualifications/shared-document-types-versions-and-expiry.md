# Shared: Document Types, Versions and Expiry

## 1. Document types and required files

| `documentType` | Roles | File rule | `expiresAt` |
|---|---|---|---|
| `DRIVING_LICENCE` | `FRONT`, `BACK` | Exactly two files, one per side | Required |
| `IDENTITY_DOCUMENT` | `FRONT`, `BACK` | Exactly two files, one per side | Optional |
| `DRIVER_SELFIE` | `SINGLE` | One file; must be an image (JPEG/PNG/WEBP) | Not applicable |
| `PROOF_OF_ADDRESS` | `SINGLE` | One file | Optional |
| `TAX_ID` | `SINGLE` | One file | Optional |

Allowed file formats: JPEG, PNG, WEBP, PDF. Maximum 10 MB per file. The content is checked against
the declared MIME type.

`GET /api/v1/kyc/requirements` is public and returns:

```json
[
  {
    "documentType": "DRIVING_LICENSE",
    "label": "Valid Driver License",
    "description": "A government-issued driver's license that is currently valid.",
    "requiresExpiry": true
  }
]
```

It returns five entries, using `DRIVING_LICENSE` and `NATIONAL_ID` labels. Those are not the
`/driver-documents` enum names. Use `DRIVING_LICENCE` and `IDENTITY_DOCUMENT` there.

### Qualification certificates

| `documentType` | Roles | File rule | `issuedAt` | `expiresAt` |
|---|---|---|---|---|
| `GROUP_2` | `SINGLE` | One file | Required | Required |
| `CMTVDE` | `SINGLE` | One file | Required | Required |

These two are **not** part of KYC onboarding or Driver registration: they never change `kycStatus`
and do not appear in `/kyc/requirements`. They are required before a Driver can be assigned a Vehicle
or receive rides. Each must be `VERIFIED` by an Admin, issued in the past and not expired.

## 2. Version lifecycle

```text
upload file(s)
  -> submit version (SUBMITTED)
  -> Admin review
     -> APPROVED => VERIFIED, current
     -> REJECTED => record refused; previous verified version may stay current
  -> newer version
     -> previous current becomes SUPERSEDED when the new one is verified
```

Rules:

- The first submitted version has `version: 1`; each later submission increments.
- A submitted version is not current. Only `VERIFIED` (or an `EXPIRED` record that was verified) can
  be current.
- A pending replacement does not replace the current verified version until it is approved.
- An expired version is never valid.
- Older versions remain readable. Nothing is deleted.
- `isCurrent` and `status` are server-owned. Do not calculate them from dates on the client.

## 3. Record status

| Status | Meaning | Can be current? |
|---|---|---|
| `SUBMITTED` | Waiting for review | No |
| `UNDER_REVIEW` | Being reviewed | No |
| `VERIFIED` | Approved | Yes |
| `REJECTED` | Refused | No |
| `RESUBMISSION_REQUIRED` | Refused; new file requested | No |
| `EXPIRED` | Verified but past expiry | It can be current, but it is not valid |
| `SUPERSEDED` | Replaced by a newer version | No |

## 4. Expiry rules

| Type | Expiry requirement |
|---|---|
| `DRIVING_LICENCE` | Required; missing means `EXPIRY_MISSING` and cannot be used |
| `IDENTITY_DOCUMENT` | Optional; if set, must be a real future date to be valid |
| `PROOF_OF_ADDRESS` | Optional |
| `TAX_ID` | Optional |
| `DRIVER_SELFIE` | No expiry |
| `GROUP_2`, `CMTVDE` | Required, with `issuedAt` |

`expiresAt` is an ISO 8601 UTC datetime, not a date-only value:

```json
"expiresAt": "2031-12-31T00:00:00Z"
```

`issuedAt` is required for `GROUP_2` and `CMTVDE` and optional otherwise. If present it cannot be in the future and `expiresAt` must be after it.
The `documentNumber` is optional, maximum 64 characters.

## 5. KYC status coupling

| Event | Onboarding Driver `kycStatus` |
|---|---|
| Submit some documents | `PENDING_DOCS` |
| All five on file, none rejected | `UNDER_REVIEW` |
| A document is rejected with no verified version of that type | `REJECTED` |
| All documents verified | Stays `UNDER_REVIEW` until KYC decision |
| KYC approved | `APPROVED` |
| KYC rejected | `REJECTED` |
| KYC suspended | `SUSPENDED` |

For an already approved Driver, a replacement document does not change `kycStatus`.

## 6. Registration document states

`GET /api/v1/driver-registrations/me` maps document records to a simpler state:

| Registration state | Meaning |
|---|---|
| `VERIFIED` | Current, verified and in date |
| `PENDING` | Awaiting review |
| `MISSING` | No document |
| `REJECTED` | Refused |
| `EXPIRED` | Past expiry |
| `EXPIRY_MISSING` | Required expiry absent |
| `RECONCILIATION_REQUIRED` | A flagged older record an Admin must resolve |

Use the registration state for the checklist and the full record for the document screen.
