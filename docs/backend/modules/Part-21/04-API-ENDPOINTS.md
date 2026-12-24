# 04 - API Endpoints

Base path `/api/v1`. Lists take `page` and `limit` (maximum 100) and return `meta`. Amounts are strings
with two decimals, in EUR. Every admin write takes a `reason` of 10 to 500 characters.

## Cancelling (Part 13 routes)

`POST /rides/:rideId/cancel`, `POST /driver/rides/:rideId/cancel`, `POST /admin/rides/:rideId/cancel` and
the older `PATCH /rides/:id/admin-cancel` now also take `reasonCode`. Either `reasonCode` or `reason` is
required. A text without a code is stored as `OTHER`. The answer holds `data.ride` and
`data.pendingApproval`: 200 when cancelled, **202 when a policy needs an administrator first**.

## Customer

| Method | Path | Notes |
|---|---|---|
| GET | `/rides/:rideId/cancellation` | Before: `preview`. After: `cancellation` and what can still be refunded (`refund`) |
| POST | `/rides/:rideId/refund-requests` | Needs `Idempotency-Key`. 201, or 200 for a repeat |
| POST | `/rides/:rideId/driver-no-show` | `outcome`: `CANCEL` or `REASSIGN`. 201, or 200 for a repeat |
| POST | `/rides/:rideId/cancellation/disputes` | Fee, no-show or duplicate charge |
| GET | `/refunds` | `status`, `from`, `to` |
| GET | `/refunds/:refundId` | With `timeline` and own disputes |
| POST | `/refunds/:refundId/disputes` | Amount, not received or duplicate |

## Driver

| Method | Path | Notes |
|---|---|---|
| POST | `/driver/rides/:rideId/no-show` | `note` and `contactAttempts` are optional. 201, or 200 for a repeat |
| GET | `/driver/rides/:rideId/cancellation` | Also for a Driver who held the Ride before |
| POST | `/driver/rides/:rideId/cancellation/disputes` | Attribution, no-show or earning |

## Operator and Fleet Manager

| Method | Path | Notes |
|---|---|---|
| GET | `/operator/cancellations`, `/fleet/cancellations` | `source`, `driverId`, `from`, `to` |
| GET | `/operator/cancellations/summary`, `/fleet/cancellations/summary` | By source and per Driver |
| POST | `/operator/cancellations/rides/:rideId/disputes` | `REVENUE_ADJUSTMENT` only |

Fleet Managers need `DRIVER_VIEW`.

## Administrator

| Method | Path | Permission |
|---|---|---|
| GET, POST | `/admin/cancellation-policies` | `admin:cancellation-policy:manage` (Super Admin) |
| GET | `/admin/cancellation-policies/:policyId` | `admin:cancellation-policy:manage` |
| POST | `/admin/cancellation-policies/:policyId/{activate,deactivate}` | `admin:cancellation-policy:manage` |
| GET | `/admin/cancellations`, `/:cancellationId` | `admin:cancellation:view` |
| POST | `/admin/cancellations/:cancellationId/review` | `admin:cancellation:review` |
| POST | `/admin/cancellations/:cancellationId/reason-correction` | `admin:cancellation:review` |
| POST | `/admin/cancellations/:cancellationId/fee-adjustments` | `admin:cancellation-fee:adjust` |
| GET | `/admin/no-shows` | `admin:cancellation:view` |
| POST | `/admin/no-shows/:noShowId/review` | `admin:no-show:review` |
| GET | `/admin/refunds`, `/:refundId` | `admin:refund:view` |
| POST | `/admin/rides/:rideId/refund` | `admin:refund:initiate`. 202, needs `Idempotency-Key` |
| POST | `/admin/refunds/:refundId/approve` | `admin:refund:approve`. Body `expectedPayloadHash` |
| POST | `/admin/refunds/:refundId/reject` | `admin:refund:reject`. Body `note` |
| GET | `/admin/refund-disputes` | `admin:refund:view` |
| POST | `/admin/refund-disputes/:disputeId/resolve` | `admin:refund-dispute:resolve` |

`payloadHash` is in `refund.approval` of `GET /admin/refunds/:refundId`. The same request can also be
decided at `POST /admin/approvals/:id/approve`.

## Validation

| Subject | Rules |
|---|---|
| Policy | `feeAmount` is required unless `NO_FEE`, and at most 100 for a percentage. `allocation` adds up to 100. A no-show policy needs `waitingPeriodSeconds` and the actor who reports it. `EMERGENCY_TERMINATION` is for `ADMIN` only. `SYSTEM` cannot be refused or wait for approval |
| Fee adjustment | `adjustedAmount` can only go down |
| Refund request | Without `amount`, everything refundable. `reason`: `DUPLICATE_PAYMENT`, `INCORRECT_CHARGE`, `SERVICE_FAILURE` or `OTHER` |
| Dispute | `description` of 10 to 2000 characters, up to 10 `evidence.references` |
| Dispute decision | `amount` is required for `ADDITIONAL_REFUND`, `DRIVER_EARNING_ADJUSTMENT` and `OPERATOR_REVENUE_ADJUSTMENT` |

## Events

| Direction | Events |
|---|---|
| Consumed | `ride.cancelled`, `ride.completed`, `ride.no_driver_found`, `ride.expired`, `ride.driver.arrived`, `payment.authorized`, `payment.captured`, `payment.succeeded`, `payment.refund.succeeded`, `payment.refund.failed`, `cancellation.recorded` |
| Published | `cancellation.recorded`, `refund.requested`, `refund.approved`, `refund.succeeded`, `refund.failed`, `refund.requires_review`, `refund.cancelled` |

`refund.requested` never carries `destination`: Part 21 calls Part 18 directly, so the wallet is credited
once.
