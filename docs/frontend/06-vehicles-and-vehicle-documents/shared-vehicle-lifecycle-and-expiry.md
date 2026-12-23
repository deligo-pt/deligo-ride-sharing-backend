# Shared: Vehicle Lifecycle and Expiry

## 1. Statuses

| Status | Editable? | Submittable? | Meaning |
|---|---|---|---|
| `DRAFT` | Yes | Yes | Being built |
| `PENDING_REVIEW` | Yes | No | Waiting for Admin |
| `APPROVED` | Yes (edit sends back to review) | No | Valid |
| `REJECTED` | Yes | Yes | Refused |
| `EXPIRED` | Yes (edit sends back to review) | Yes | A mandatory date/document lapsed |
| `SUSPENDED` | No | No | Temporarily blocked |
| `DEACTIVATED` | No | No | Retired |

## 2. Transitions

```text
Operator create -> DRAFT
Operator submit -> PENDING_REVIEW
Admin approve -> APPROVED
Admin reject -> REJECTED
Operator resubmit -> PENDING_REVIEW
Approved + expiry -> EXPIRED (automatic)
Operator resubmit -> PENDING_REVIEW
Admin suspend -> SUSPENDED
Admin reinstate -> APPROVED
Operator/Admin deactivate -> DEACTIVATED
Admin reactivate -> PENDING_REVIEW
```

Owner actions:

- Operator update/photos/documents on `APPROVED` or `EXPIRED` automatically move to `PENDING_REVIEW`.
  The assigned Driver becomes ineligible and is taken offline until the Vehicle is approved again.
- `SUSPENDED` and `DEACTIVATED` cannot be edited; the Operator must ask Admin to reinstate/reactivate.
- Admin document review is allowed only while `PENDING_REVIEW`.

## 3. Expiry sources

A vehicle can expire because of:

| Source | Checked |
|---|---|
| Current registration certificate | `expiresAt` |
| Current insurance certificate | `expiresAt` |
| Current periodic inspection certificate | `expiresAt` |
| Current TVDE registration evidence | `expiresAt` |
| Vehicle `registrationExpiryDate` | date |
| Vehicle `insuranceExpiryDate` | date |
| Vehicle `inspectionExpiryDate` | date |
| Vehicle `tvdeRegistrationExpiryDate` | date |

Current documents that pass expiry become `EXPIRED`. An `APPROVED` vehicle with any lapsed mandatory
document or date becomes `EXPIRED`.

## 4. How expiry is applied

- Operator vehicle list/detail calls synchronise expiry before responding.
- Admin vehicle list/detail calls synchronise expiry before responding.
- A background worker also sweeps vehicles.
- When a vehicle expires, the Operator owner and the assigned Driver are notified, and affected
  Drivers are re-evaluated for eligibility.
- There is no HTTP endpoint for a manual batch expiry sweep. Do not invent one.

## 5. What "approved" does not mean

An approved vehicle is not automatically assigned to a Driver. Assignment is a separate resource
(folder 07). A vehicle can be approved and unassigned.

For dispatch, the vehicle must also:

- be assigned to the Driver with an `ACTIVE` assignment;
- belong to the same Operator as the Driver's active association;
- have current mandatory documents/dates;
- pass the Driver eligibility verdict.

## 6. Renewal flow

```text
1. Upload the new document file with POST /operator/vehicles/documents/uploads
2. POST /operator/vehicles/:id/documents with the returned storageKey and expiry
3. POST /operator/vehicles/:id/submit
4. Admin reviews each current document
5. Admin approves the vehicle
```

The old version stays in history as `SUPERSEDED`; nothing is deleted.

## 7. UI rules

- Show `status`/`approvalStatus`, never one without considering the other (they are the same value).
- Show `isExpired` per document.
- Show `currentDocuments` as the valid set and `documents` as history.
- On `PENDING_REVIEW`, hide Operator edit/submit; show "waiting for Admin".
- On `SUSPENDED`/`DEACTIVATED`, show a read-only banner and support/Admin action.
- On `EXPIRED`, show the expired fields/documents and a Renew action.
