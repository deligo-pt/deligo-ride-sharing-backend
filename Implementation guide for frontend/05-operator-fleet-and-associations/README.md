# 05 — Operator, Fleet and Associations

This folder covers the TVDE Operator company profile, company documents, IMT licence, Fleet Manager
members and permissions, Driver–Operator invitations, active associations, contracts, and Admin
oversight.

Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Operator panel: profile and company documents](tvde-operator-panel-profile-and-company-documents.md) | Company record, documents, locked-after-approval behavior |
| [Operator panel: IMT licence and Fleet Managers](tvde-operator-panel-licence-and-fleet-managers.md) | Licence dates, Fleet Manager invitation and management, RBAC permissions |
| [Driver invitations](driver-invitations.md) | Bring a new Driver onto the platform by email; the accept page |
| [Operator panel: associations and contracts](tvde-operator-panel-associations-and-contracts.md) | Invite, confirm, reject, contract, suspend, terminate |
| [Fleet Manager panel: RBAC and associations](fleet-manager-panel-rbac-and-associations.md) | What a Fleet Manager can do and what is owner-only |
| [Driver app: associations and contracts](driver-app-associations-and-contracts.md) | Available Operators, accept/reject, contract, termination |
| [Admin panel: association oversight](admin-panel-association-oversight.md) | Global list/detail, force-suspend, force-terminate |
| [Shared: association lifecycle and contracts](shared-association-lifecycle-and-contracts.md) | Status transitions, activation rules, contract rules |
| [Errors and transitions](errors-and-transitions.md) | Domain errors and UI handling |

## 2. Endpoint map

### Operator profile, licence and members

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/operator/onboarding/status` | `TVDE_OPERATOR` |
| PATCH | `/api/v1/operator/onboarding/business` | `TVDE_OPERATOR`, `DRAFT`/`REJECTED` |
| PATCH | `/api/v1/operator/onboarding/location` | `TVDE_OPERATOR`, `DRAFT`/`REJECTED` |
| PATCH | `/api/v1/operator/onboarding/bank` | `TVDE_OPERATOR`, `DRAFT`/`REJECTED` |
| PATCH | `/api/v1/operator/onboarding/documents` | `TVDE_OPERATOR`, `DRAFT`/`REJECTED` |
| POST | `/api/v1/operator/onboarding/submit` | `TVDE_OPERATOR`, `DRAFT`/`REJECTED` |
| PATCH | `/api/v1/operator/licence` | `TVDE_OPERATOR` (`APPROVED`; creates a pending renewal) |
| GET | `/api/v1/operator/members` | Operator owner only |
| PATCH | `/api/v1/operator/members/:memberId/permissions` | Operator owner only |
| POST | `/api/v1/operator/members/invitations` | Operator owner only |
| POST | `/api/v1/operator/members/:memberId/resend-invitation` | Operator owner only |
| PATCH | `/api/v1/operator/members/:memberId/suspend`, `/reactivate`, `/deactivate`, `/remove` | Operator owner only |
| POST | `/api/v1/fleet-manager-invitations/accept`, `/reject` | Public, with the e-mail token |
| GET | `/api/v1/fleet-manager/memberships` | Fleet Manager: own Operators and ids ([details](fleet-manager-panel-rbac-and-associations.md#listing-your-operators)) |

### Operator / Fleet Manager associations

A Fleet Manager of several Operators sends `X-Operator-Id` on these requests
([details](fleet-manager-panel-rbac-and-associations.md#4-scoping-and-x-operator-id)).

| Method | Path | Permission |
|---|---|---|
| GET | `/api/v1/operator/drivers` | `DRIVER_VIEW` |
| GET | `/api/v1/operator/associations` | `DRIVER_VIEW` |
| GET | `/api/v1/operator/associations/:id` | `DRIVER_VIEW` |
| POST | `/api/v1/operator/associations` | `DRIVER_INVITE` |
| PATCH | `/api/v1/operator/associations/:id/confirm` | `ASSOCIATION_REVIEW` |
| PATCH | `/api/v1/operator/associations/:id/reject` | `ASSOCIATION_REVIEW` |
| PATCH | `/api/v1/operator/associations/:id/contract` | `DRIVER_INVITE` or `ASSOCIATION_REVIEW` |
| PATCH | `/api/v1/operator/associations/:id/suspend` | `ASSOCIATION_SUSPEND` |
| PATCH | `/api/v1/operator/associations/:id/reinstate` | `ASSOCIATION_REINSTATE` |
| PATCH | `/api/v1/operator/associations/:id/termination-request` | `ASSOCIATION_TERMINATE` |
| PATCH | `/api/v1/operator/associations/:id/termination-confirm` | `ASSOCIATION_TERMINATION_CONFIRM` |
| PATCH | `/api/v1/operator/associations/:id/termination-decline` | `ASSOCIATION_TERMINATION_CONFIRM` |

### Driver

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/drivers/me/available-operators` | Driver |
| GET | `/api/v1/drivers/me/associations` | Driver |
| GET | `/api/v1/drivers/me/associations/:id` | Driver |
| POST | `/api/v1/drivers/me/associations` | Driver, feature flag |
| PATCH | `/api/v1/drivers/me/associations/:id/accept` | Driver |
| PATCH | `/api/v1/drivers/me/associations/:id/reject` | Driver |
| PATCH | `/api/v1/drivers/me/associations/:id/termination-request` | Driver |
| PATCH | `/api/v1/drivers/me/associations/:id/termination-confirm` | Driver |
| PATCH | `/api/v1/drivers/me/associations/:id/termination-decline` | Driver |

### Admin

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/associations` | Admin |
| GET | `/api/v1/associations/:id` | Admin |
| PATCH | `/api/v1/associations/:id/suspend` | Admin |
| PATCH | `/api/v1/associations/:id/terminate` | Admin |

## 3. Association statuses

| Status | Meaning |
|---|---|
| `INVITED` | Invitation created; the in-app notification is being stored. Transient. |
| `PENDING_ACCEPTANCE` | Waiting for the Driver to accept the contract |
| `PENDING_REVIEW` | Waiting for the Operator to approve/confirm |
| `ACTIVE` | Operational |
| `SUSPENDED` | Temporarily disabled |
| `TERMINATION_REQUESTED` | One party asked to end it; the other must confirm/decline |
| `REJECTED` | Closed |
| `TERMINATED` | Closed; history remains |

A Driver has at most **one live** association (`ACTIVE`, `SUSPENDED`, `TERMINATION_REQUESTED`) and at
most **one open request per Operator** (`INVITED`, `PENDING_ACCEPTANCE`, `PENDING_REVIEW`).

## 4. The association object

Lists return a summary; detail adds `history`.

```json
{
  "id": "a1...",
  "driverProfileId": "d1...",
  "tvdeOperatorId": "o9b8...",
  "status": "ACTIVE",
  "initiatedBy": "OPERATOR",
  "requestedById": "u2...",
  "requestedAt": "2026-12-06T10:00:00.000Z",
  "driverConsentAt": "2026-12-06T10:05:00.000Z",
  "operatorApprovedAt": "2026-12-06T10:10:00.000Z",
  "operatorApprovedById": "u2...",
  "activatedAt": "2026-12-06T10:10:00.000Z",
  "suspendedAt": null,
  "suspendedById": null,
  "suspensionReason": null,
  "previousStatus": null,
  "rejectedAt": null,
  "rejectionReason": null,
  "contractType": "SERVICE_PROVISION",
  "contractReference": "CT-2026-001",
  "contractStartDate": "2026-12-01T00:00:00.000Z",
  "contractEndDate": null,
  "contractDocumentUrl": "https://files.example.com/association-contracts/contract.pdf",
  "contractStatus": "SIGNED",
  "contractSignedAt": "2026-12-06T09:55:00.000Z",
  "contractVersion": 1,
  "terminationRequestedAt": null,
  "terminationRequestedByParty": null,
  "terminationRequestReason": null,
  "terminationConfirmedAt": null,
  "terminationRejectedAt": null,
  "terminationRejectionReason": null,
  "terminatedAt": null,
  "terminatedById": null,
  "terminationReason": null,
  "createdAt": "2026-12-06T10:00:00.000Z",
  "updatedAt": "2026-12-06T10:10:00.000Z",
  "driver": {
    "id": "d1...",
    "licenseNumber": "DL-123456",
    "kycStatus": "APPROVED",
    "isAvailable": false,
    "user": {
      "id": "u3...",
      "firstName": "Ana",
      "lastName": "Silva",
      "email": "ana@example.com",
      "phone": null,
      "profilePicture": null
    }
  },
  "operator": {
    "id": "o9b8...",
    "userId": "u4...",
    "tradingName": "Deligo Urban",
    "legalCompanyName": "Deligo Urban Lda",
    "status": "APPROVED",
    "imtLicenceNumber": "IMT-123",
    "licenceExpiresAt": "2027-12-31T00:00:00.000Z",
    "photoUrl": null,
    "city": "Lisboa",
    "contactEmail": "ops@deligo.test",
    "contactPhone": "+351912345678"
  },
  "operatorOperational": true,
  "contract": {
    "type": "SERVICE_PROVISION",
    "reference": "CT-2026-001",
    "startDate": "2026-12-01T00:00:00.000Z",
    "endDate": null,
    "documentUrl": "https://files.example.com/association-contracts/contract.pdf",
    "status": "SIGNED",
    "signedAt": "2026-12-06T09:55:00.000Z",
    "version": 1
  },
  "consent": {
    "driverConsentAt": "2026-12-06T10:05:00.000Z",
    "operatorApprovedAt": "2026-12-06T10:10:00.000Z",
    "activatedAt": "2026-12-06T10:10:00.000Z"
  },
  "suspension": {
    "suspendedAt": null,
    "reason": null,
    "previousStatus": null
  },
  "termination": {
    "requestedAt": null,
    "requestedByParty": null,
    "requestReason": null,
    "confirmedAt": null,
    "rejectedAt": null,
    "rejectionReason": null,
    "terminatedAt": null,
    "reason": null
  }
}
```

`operatorOperational` is computed at request time. It is false when the Operator is not `APPROVED`,
has no IMT licence number, or its licence is expired. The stored association status does not change
on its own.

## 5. Activation requirements

A new association can become `ACTIVE` only when:

1. the Operator is `APPROVED`;
2. it has an `imtLicenceNumber`;
3. its `licenceExpiresAt` is in the future;
4. the Driver has consented;
5. the contract is complete when contract-on-activation is required (default **true**);
6. the Driver has no other live association.

Contract completeness for activation: `contractType`, `contractReference`, `contractStartDate`,
`contractDocumentUrl`, `contractStatus: SIGNED`, `contractSignedAt`.

## 6. Fleet Manager lifecycle

The Operator owner invites, suspends, reactivates, deactivates and removes Fleet Managers. The
invited person accepts by e-mail link. A Fleet Manager of several Operators must send
`X-Operator-Id`.

| Request | Who |
|---|---|
| `POST /operator/members/invitations`, `POST /operator/members/:memberId/resend-invitation` | Owner |
| `PATCH /operator/members/:memberId/suspend`, `/reactivate`, `/deactivate`, `/remove` | Owner |
| `GET /operator/members`, `PATCH /operator/members/:memberId/permissions` | Owner |
| `POST /fleet-manager-invitations/accept`, `/reject` | Invited person, no sign-in |
| `GET /fleet-manager/memberships` | Fleet Manager |
| `GET /admin/fleet-managers`, `PATCH .../:memberId/suspend`, `/reactivate` | Admin with `admin:fleet-manager:*` |

Bodies, states and errors: [fleet-manager-panel-rbac-and-associations.md](fleet-manager-panel-rbac-and-associations.md#8-fleet-manager-lifecycle).

Details: [tvde-operator-panel-licence-and-fleet-managers.md](tvde-operator-panel-licence-and-fleet-managers.md).
