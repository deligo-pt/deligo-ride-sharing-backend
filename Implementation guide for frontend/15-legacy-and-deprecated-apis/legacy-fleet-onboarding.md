# Legacy Fleet Onboarding

`/api/v1/fleet/onboarding/*` is a deprecated alias of `/api/v1/operator/onboarding/*`.

## 1. Routes

| Method | Path |
|---|---|
| GET | `/api/v1/fleet/onboarding/status` |
| PATCH | `/api/v1/fleet/onboarding/business` |
| PATCH | `/api/v1/fleet/onboarding/location` |
| PATCH | `/api/v1/fleet/onboarding/bank` |
| PATCH | `/api/v1/fleet/onboarding/documents` |
| POST | `/api/v1/fleet/onboarding/submit` |

Authentication/authorization are the same as `/operator` (`TVDE_OPERATOR`). The alias only renames
fields and the response shape, and adds deprecation headers.

## 2. Field mapping

### Business

| Old field | New field |
|---|---|
| `businessName` | `tradingName` |
| `legalBusinessName` | `legalCompanyName` |
| `licenseNumber` | `imtLicenceNumber` |
| `nifNumber` | `nif` |
| `businessEmail` | `contactEmail` |
| `businessPhone` | `contactPhone` |

### Documents

| Old field | New field |
|---|---|
| `businessLicenseKey` | `imtLicenceCertificateKey` |
| `idProofFrontKey` | `representativeIdFrontKey` |
| `idProofBackKey` | `representativeIdBackKey` |
| `addressProofKey` | `proofOfRegisteredAddressKey` |
| `activityDocumentKey` | `companyRegistrationCertificateKey` |

`ibanProofKey`, `signatureKey` and `photoUrl` use the same names as the new routes. Keys come from
`POST /api/v1/operator/documents/uploads`; there is no legacy upload route. The old `...Url` document
fields and `signatureUrl` are rejected with `422`.

### Submit

| Old field | New field |
|---|---|
| `representativeId` | `representativeIdNumber` |

Other fields (`location`, `bank`, `submit` signer/terms) use the same names as the new routes.

## 3. Response shape

The alias returns the old `FleetManagerProfile`:

```json
{
  "id": "o9b8...",
  "userId": "u4...",
  "businessName": "Deligo Urban",
  "legalBusinessName": "Deligo Urban Lda",
  "licenseNumber": "IMT-12345",
  "nifNumber": "123456789",
  "businessEmail": "ops@deligo.test",
  "businessPhone": "+351912345678",
  "latitude": 38.7223,
  "longitude": -9.1393,
  "street": "Rua Augusta 1",
  "city": "Lisboa",
  "district": "Lisboa",
  "state": null,
  "postalCode": "1100-053",
  "country": "PT",
  "accountHolderName": "Deligo Urban Lda",
  "iban": "PT50...",
  "photoUrl": "...",
  "businessLicenseUrl": "...",
  "idProofFrontUrl": "...",
  "idProofBackUrl": "...",
  "addressProofUrl": "...",
  "activityDocumentUrl": "...",
  "ibanProofUrl": "...",
  "verificationStatus": "UNDER_REVIEW",
  "submittedAt": "...",
  "reviewedAt": null,
  "reviewedById": null,
  "rejectionReason": null,
  "adminNote": null,
  "createdAt": "...",
  "updatedAt": "..."
}
```

The response keeps the old `...Url` names. Apart from `photoUrl`, they now hold private storage keys
(or a public URL for files saved before private storage), so they are not links.

`verificationStatus` mapping:

| Operator status | Legacy value |
|---|---|
| `DRAFT` | `PENDING_VERIFICATION` |
| `SUBMITTED` | `UNDER_REVIEW` |
| Other | same value |

`GET /status` returns `data.profile` (above) + `data.completedSteps`.
The save/submit routes return the legacy profile directly in `data`.

## 4. Headers

```http
Deprecation: true
Link: </api/v1/operator/onboarding/...>; rel="successor-version"
```

## 5. Recommendation

New Operator panels use `/api/v1/operator/onboarding/*` and the new field names. Do not build new
screens on `/fleet/onboarding/*`.
