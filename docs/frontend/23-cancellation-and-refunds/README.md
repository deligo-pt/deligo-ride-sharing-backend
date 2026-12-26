# Part 21 — Cancellation & Refunds (Frontend Integration Guide)

Base path: `/api/v1`. All routes need `Authorization: Bearer <accessToken>`. Branch on HTTP status and
`code`, never on `message`. Amounts are strings in EUR with two decimals (`"16.00"`).

Fees, no-shows, refund requests after a completed ride and refunds to the wallet are controlled by server
flags that default to **off**. Until then every fee is `"0.00"`. Hide a no-show button on 403
`NO_SHOW_DISABLED`.

## 1. What each portal calls

| Portal | HTTP | Purpose |
|---|---|---|
| Customer app | `GET /rides/:rideId/cancellation` | What cancelling would cost; later what happened |
| Customer app | `POST /rides/:rideId/cancel` | Cancel |
| Customer app | `POST /rides/:rideId/driver-no-show` | The driver did not come |
| Customer app | `POST /rides/:rideId/refund-requests` | Ask for money back |
| Customer app | `GET /refunds`, `GET /refunds/:refundId` | Refunds and their steps |
| Customer app | `POST /rides/:rideId/cancellation/disputes`, `POST /refunds/:refundId/disputes` | Object |
| Driver app | `POST /driver/rides/:rideId/cancel`, `POST /driver/rides/:rideId/no-show` | Cancel, or report the customer |
| Driver app | `GET /driver/rides/:rideId/cancellation`, `POST /driver/rides/:rideId/cancellation/disputes` | Details, object |
| Operator owner | `GET /operator/cancellations`, `/summary`, `POST /operator/cancellations/rides/:rideId/disputes` | Reports, object |
| Fleet Manager | `GET /fleet/cancellations`, `/summary` | Reports. Needs `DRIVER_VIEW` |
| Admin panel | `/admin/cancellations`, `/admin/no-shows`, `/admin/refunds`, `/admin/refund-disputes`, `/admin/cancellation-policies`, `POST /admin/rides/:rideId/refund` | See section 7 |

Lists take `page`, `limit` (maximum 100), `from` and `to`. Refunds also take `status`; the Operator and
Fleet lists `source` and `driverId`.

## 2. Cancel a ride

1. Read the reasons from the public settings `cancellation.reasons.customer` or `.driver`
   (`GET /config/public`). `OTHER` needs a text when `cancellation.reasons.other_requires_explanation`
   is true.
2. Customer: call `GET /rides/:rideId/cancellation` and show the fee before asking to confirm.
3. `POST /rides/:rideId/cancel` with `{ "reasonCode": "CHANGE_OF_PLANS", "reason": "optional text" }`.

```json
{
  "cancellation": null,
  "preview": { "allowed": true, "requiresApproval": false, "cancellationFee": "4.00", "currency": "EUR", "refundApplicable": true },
  "refund": null
}
```

| Answer | Show |
|---|---|
| 200, `pendingApproval: false` | The ride is cancelled |
| **202, `pendingApproval: true`** | "Your request is being reviewed." The ride **goes on**: keep the trip screen |
| 409 `CANCELLATION_NOT_ALLOWED_BY_POLICY` | Cancelling is not possible now |
| 422 `CANCELLATION_REASON_INVALID`, `CANCELLATION_REASON_EXPLANATION_REQUIRED` | Correct the reason |

Older apps that send only `reason` keep working; the text is stored under `OTHER`.

The preview is the fee of this moment. It can change when the driver arrives or time passes; the final
one is in `cancellation.cancellationFee`. While the trip is running, or after it was
completed, `preview` is `null`: the customer cannot cancel.

## 3. After a cancellation

`GET /rides/:rideId/cancellation` returns `cancellation` and `refund`:

| Field | Meaning |
|---|---|
| `cancellationSource` | `CUSTOMER`, `DRIVER`, `ADMIN` or `SYSTEM` |
| `cancellationReason` | The code, or `null` when it is not public |
| `cancellationDescription` | Only for the person who wrote it |
| `cancellationFee` | `amount`, `adjustedAmount` (what is due now), `currency`, `status`; `null` without a fee |
| `noShow`, `disputes` | The no-show, and the disputes of the signed-in person |
| `refund.permitted`, `refund.reason` | Whether a refund can be requested, or why not |
| `refund.maximumRefundableAmount`, `partialRefundPermitted` | Limits for the form |

A paid ride that never ran is refunded automatically, without the fee. Do not ask the customer to request
it.

The Driver answer has `noShows`, `earningAdjustments` and `disputes`, and never the customer's refund.

## 4. Refunds

`state` is the word to show:

| `state` | Show |
|---|---|
| `AWAITING_APPROVAL` | Being reviewed |
| `APPROVED`, `PENDING`, `PROCESSING` | On its way |
| `SUCCEEDED` | Refunded. A card refund can take some days to appear at the bank |
| `REQUIRES_REVIEW` | Being checked. **Do not show it as failed** |
| `REJECTED` | Not approved |
| `FAILED`, `CANCELLED` | Not refunded; support can help |

```json
{
  "id": "…", "refundReference": "RFD-…", "rideId": "…", "refundAmount": "16.00", "currency": "EUR",
  "refundMethod": "PAYMENT_GATEWAY", "refundReason": "CUSTOMER_CANCELLATION", "refundStatus": "SUCCEEDED",
  "state": "SUCCEEDED", "requestedAt": "…", "processedAt": "…",
  "timeline": [{ "step": "REQUESTED", "at": "…" }, { "step": "PROCESSING", "at": "…" }, { "step": "SUCCEEDED", "at": "…" }]
}
```

`description`, `timeline` and `disputes` are only in the detail.

**Request one:** `POST /rides/:rideId/refund-requests` with the header `Idempotency-Key: <uuid>`. Create the
key once per tap and send it again after a network error.

```json
{ "amount": "5.00", "reason": "INCORRECT_CHARGE", "description": "The driver took a longer way." }
```

Leave `amount` out for everything. `reason`: `DUPLICATE_PAYMENT`, `INCORRECT_CHARGE`, `SERVICE_FAILURE` or
`OTHER`. 201 is new, 200 a repeat. `data.refunds` is a list: a ride paid with wallet and card can give two.

## 5. No-shows

**Driver:** `POST /driver/rides/:rideId/no-show`, only in `DRIVER_ARRIVED`:

```json
{ "note": "Called twice", "contactAttempts": [{ "channel": "CALL", "attemptedAt": "2026-12-24T10:05:00Z" }] }
```

`channel`: `CALL`, `MESSAGE` or `IN_APP`. Success ends the ride. The arrival must have been confirmed by the
tracked location, so keep location sharing on.

**Customer:** `POST /rides/:rideId/driver-no-show` with `{ "outcome": "CANCEL" }` or
`{ "outcome": "REASSIGN" }`. After `REASSIGN` show "Looking for another driver". The next driver can be
reported in the same way, once their own waiting time is over.

| Code | Action |
|---|---|
| `NO_SHOW_WAITING_PERIOD_ACTIVE` (409) | Show a countdown; `errorSources` has `remaining` seconds |
| `NO_SHOW_EVIDENCE_MISSING` (422) | Say that the arrival was not confirmed; offer to contact support |
| `NO_SHOW_DRIVER_AT_PICKUP` (409) | Tell the customer that the driver is at the pickup point |
| `NO_SHOW_POLICY_MISSING` (409), `NO_SHOW_DISABLED` (403) | Hide the button |
| `NO_SHOW_RIDE_STATUS_INVALID` (409) | Refresh the ride |

## 6. Disputes

`{ "disputeReason": "…", "description": "10 to 2000 characters", "evidence": { "references": ["…"] } }`

| Who | Route | `disputeReason` |
|---|---|---|
| Customer | Ride | `CANCELLATION_FEE`, `NO_SHOW_DECISION`, `DUPLICATE_CHARGE_OR_REFUND` |
| Customer | Refund | `REFUND_AMOUNT`, `REFUND_NOT_RECEIVED`, `DUPLICATE_CHARGE_OR_REFUND` |
| Driver | Ride | `CANCELLATION_ATTRIBUTION`, `NO_SHOW_DECISION`, `EARNING_ADJUSTMENT` |
| Operator | Ride | `REVENUE_ADJUSTMENT` |

`status` is `OPEN` or `RESOLVED`. A second open dispute for the same reason is 409
`REFUND_DISPUTE_ALREADY_OPEN`.

## 7. Admin panel

| Screen | Calls | Permission |
|---|---|---|
| Cancellations | `GET /admin/cancellations?status=PENDING_APPROVAL`, `POST /:id/review` with `decision` `APPROVE` or `REJECT` | `admin:cancellation:view`, `:review` |
| Cancellation detail | `POST /:id/reason-correction` (`reasonCode`), `POST /:id/fee-adjustments` (`adjustedAmount`, lower than now) | `admin:cancellation:review`, `admin:cancellation-fee:adjust` |
| No-shows | `GET /admin/no-shows?status=RECORDED`, `POST /:id/review` with `CONFIRM` or `REJECT` | `admin:cancellation:view`, `admin:no-show:review` |
| Refunds | `GET /admin/refunds?approvalStatus=AWAITING_APPROVAL`, `POST /:id/approve` (`expectedPayloadHash`), `POST /:id/reject` (`note`) | `admin:refund:view`, `:approve`, `:reject` |
| New refund | `POST /admin/rides/:rideId/refund` with `Idempotency-Key`, `refundReason`, `amount`, `reason`. **202: waits for a second administrator** | `admin:refund:initiate` |
| Disputes | `GET /admin/refund-disputes?status=OPEN`, `POST /:id/resolve` with `decision`, `amount` | `admin:refund:view`, `admin:refund-dispute:resolve` |
| Policies | `GET, POST /admin/cancellation-policies`, `POST /:id/activate`, `POST /:id/deactivate` | Super Admin |

- Every write needs a `reason` of 10 to 500 characters (the reject route a `note`).
- `expectedPayloadHash` is `refund.approval.payloadHash` of the refund detail. Nobody can approve or
  reject their own request: hide the buttons from the person who asked.
- A policy cannot be edited. Send `basedOnPolicyId` to create its next version, then activate it.
- Lowering a fee, rejecting a no-show and some dispute decisions create a refund that again waits for a
  second administrator. Show `approvalStatus`.
- The full field list, rules and error codes:
  [endpoints](../../backend/modules/Part-21/04-API-ENDPOINTS.md),
  [errors](../../backend/modules/Part-21/07-ERRORS.md).

## 8. Notifications

Type `RIDE_UPDATE`. `data` has `rideId` and, where it applies, `refundId`, `refundReference`, `state`,
`noShowId`, `disputeId` or `cancellationId`. Open the refund for `refundId`, otherwise the cancellation.
