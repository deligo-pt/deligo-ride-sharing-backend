# Operator Panel: Profile and Account

For the TVDE Operator panel developer. All paths start with `/api/v1`. Shared rules are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

This portal has two roles: `TVDE_OPERATOR` (owner) and `FLEET_MANAGER` (appointed). Neither has a
general-purpose `PATCH /profile/me`. The Operator profile is the onboarding record; a Fleet Manager
has no editable profile of its own.

## 1. Read the account profile

### `GET /api/v1/profile/me`

Works for `TVDE_OPERATOR` and `FLEET_MANAGER`, but the response has `profile: null` because the
common profile route only has customer and driver profile blocks.

`200` for an Operator:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Profile retrieved successfully",
  "data": {
    "id": "u4...",
    "email": "operator.approved@deligo.test",
    "phone": null,
    "isEmailVerified": true,
    "isPhoneVerified": false,
    "firstName": null,
    "lastName": null,
    "role": "TVDE_OPERATOR",
    "countryCode": null,
    "avatar": null,
    "preferredLanguage": "en",
    "referralCode": "DLBY2A34",
    "profile": null
  }
}
```

`profile: null` is normal. It does not mean the Operator has no company profile. Use
`GET /operator/onboarding/status` for the company record.

For a Fleet Manager, `role` is `FLEET_MANAGER` and `profile` is also `null`.

### `GET /api/v1/operator/onboarding/status`

Requires a `TVDE_OPERATOR` token. Fleet Managers cannot use this route.

`200` returns:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Onboarding status retrieved successfully",
  "data": {
    "operator": {
      "id": "o9b8...",
      "userId": "u4...",
      "tradingName": "Deligo Urban",
      "legalCompanyName": "Deligo Urban Lda",
      "imtLicenceNumber": "IMT-12345",
      "licenceIssuedAt": "2025-01-01T00:00:00.000Z",
      "licenceExpiresAt": "2027-12-31T00:00:00.000Z",
      "nif": "123456789",
      "contactEmail": "ops@deligo.test",
      "contactPhone": "+351912345678",
      "photoUrl": "https://files.example.com/fleet-documents/operator.jpg",
      "latitude": 38.7223,
      "longitude": -9.1393,
      "street": "Rua Augusta 1",
      "city": "Lisboa",
      "district": "Lisboa",
      "state": null,
      "postalCode": "1100-053",
      "country": "PT",
      "accountHolderName": "Deligo Urban Lda",
      "iban": "PT50123456789012345678901",
      "status": "APPROVED",
      "rejectionReason": null,
      "suspensionReason": null,
      "submittedAt": "2026-12-10T09:00:00.000Z",
      "reviewedAt": "2026-12-10T10:00:00.000Z",
      "documents": [
        {
          "id": "d1...",
          "operatorId": "o9b8...",
          "type": "IMT_LICENCE_CERTIFICATE",
          "fileUrl": "operator-documents/o9b8.../IMT_LICENCE_CERTIFICATE/6f1c....pdf",
          "version": 1,
          "isCurrent": true,
          "status": "VERIFIED",
          "expiresAt": null,
          "reviewedAt": "2026-12-10T10:00:00.000Z",
          "rejectionReason": null
        }
      ]
    },
    "completedSteps": {
      "business": true,
      "location": true,
      "bank": true,
      "documents": true,
      "submitted": true
    },
    "licenceRenewal": null
  }
}
```

The `operator` object is the stored `TvdeOperator` row. `documents` contains only current versions,
ordered by type. `completedSteps` is derived from the record, not from the review status.

## 2. What can be updated

| Action | Route | When |
|---|---|---|
| Business details | `PATCH /api/v1/operator/onboarding/business` | Only `DRAFT` or `REJECTED` |
| Location | `PATCH /api/v1/operator/onboarding/location` | Only `DRAFT` or `REJECTED` |
| Bank | `PATCH /api/v1/operator/onboarding/bank` | Only `DRAFT` or `REJECTED` |
| Company documents | `PATCH /api/v1/operator/onboarding/documents` | Only `DRAFT` or `REJECTED` |
| Submit | `POST /api/v1/operator/onboarding/submit` | Only `DRAFT` or `REJECTED` |
| IMT licence renewal request | `PATCH /api/v1/operator/licence` | Only `APPROVED`, with a licence number; an Admin must approve |

There is **no** endpoint to update the company profile after approval. `PATCH /profile/me` returns
`400 PROFILE_UPDATE_FAILED` for a `TVDE_OPERATOR`. An approved Operator can only request an IMT
licence renewal.

The detailed field rules are in
[tvde-operator-panel-signup-and-onboarding.md](../02-registration-and-approval/tvde-operator-panel-signup-and-onboarding.md)
and [tvde-operator-panel-profile-and-company-documents.md](../05-operator-fleet-and-associations/tvde-operator-panel-profile-and-company-documents.md).

## 3. Operator account status

| Status | Sign-in | What it means |
|---|---|---|
| `PENDING_VERIFICATION` | Allowed while `DRAFT`/review | Complete onboarding |
| `ACTIVE` | Allowed | Approved |
| `SUSPENDED` | `403` | Blocked; sessions ended |
| `DEACTIVATED` | `403` | Closed; sessions ended |

`operator.status` is separate: `DRAFT`, `SUBMITTED`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`,
`SUSPENDED`, `DEACTIVATED`. The account `user.status` is what the auth middleware checks.

An Operator whose account is `PENDING_VERIFICATION` can still sign in because `TVDE_OPERATOR` is an
onboarding role. A `FLEET_MANAGER` in `PENDING_VERIFICATION` cannot sign in; it needs `ACTIVE`.

## 4. Fleet Manager account view

A Fleet Manager can sign in and call `GET /profile/me` (returns `profile: null`), but has no Operator
onboarding access and no profile update route.

Its effective access comes from:

1. an `ACTIVE` `OperatorMember` membership;
2. the permissions granted by the Operator owner;
3. the Operator's own status and licence.

The owner manages members and permissions in the
[operator/fleet/association guide](../05-operator-fleet-and-associations/README.md).

Company documents are private: `documents[].fileUrl` and `signatureUrl` hold storage keys, not links.
Open a document with `GET /api/v1/operator/documents/:documentId/download-url`. Uploading is covered in
[profile and company documents](../05-operator-fleet-and-associations/tvde-operator-panel-profile-and-company-documents.md#5-company-documents).

## 5. IMT licence renewal

`PATCH /api/v1/operator/licence`

```json
{
  "licenceIssuedAt": "2025-01-01T00:00:00Z",
  "licenceExpiresAt": "2027-12-31T00:00:00Z",
  "documentKey": "operator-documents/<operatorId>/IMT_LICENCE_CERTIFICATE/<uuid>.pdf"
}
```

`licenceExpiresAt` is required, must be in the future and after `licenceIssuedAt`. `licenceIssuedAt`
and `documentKey` are optional. `documentKey` is the `storageKey` from
`POST /api/v1/operator/documents/uploads`; the old `documentUrl` is `422`. The Operator must be `APPROVED` and already have an
`imtLicenceNumber`.

`202` returns a pending renewal request. The licence dates change only when an Admin approves it.
The newest request is returned as `data.licenceRenewal` by the onboarding status endpoint. See
[IMT licence renewal](../05-operator-fleet-and-associations/tvde-operator-panel-licence-and-fleet-managers.md#1-imt-licence-renewal).

An expired licence blocks dispatch for every Driver associated with the Operator, even if the stored
association status is `ACTIVE`.

## 6. Errors

| Status | `code` / message | Cause | What to do |
|---|---|---|---|
| `400` | `PROFILE_UPDATE_FAILED` | Operator called `PATCH /profile/me` | Use the onboarding routes |
| `403` | `FORBIDDEN` | Not `TVDE_OPERATOR`; status not editable; licence renewal while not `APPROVED` | Hide edit controls |
| `403` | `Onboarding profile cannot be modified in its current status` | Approved/submitted Operator tried to edit | Show read-only view |
| `404` | `NOT_FOUND` | No Operator profile | Restart/support |
| `409` | `CONFLICT` | Licence number/NIF duplicate | Correct value |
| `422` | `VALIDATION_ERROR` | Bad field/date | Map fields |
