# Part 17 — Payment Management (Frontend Integration Guide)

Base path: `/api/v1`. All routes require `Authorization: Bearer <accessToken>`. Branch on HTTP
status + `code`, never on `message`. Customer routes are for the Customer app (`CUSTOMER`);
Admin routes require the Admin portal (`ADMIN` / `SUPER_ADMIN`) with the displayed permission.

Payment lifecycle is separate from Ride lifecycle: a Ride can be `COMPLETED` while payment is
`PENDING`, `PROCESSING` or `FAILED`. The payment amount comes only from Part 16 (estimated fare or
authoritative final fare); the frontend never calculates or modifies it. For local manual testing
with the simulated provider, set `PAYMENT_DEFAULT_PROVIDER=MOCK` in your local environment.

## 1. What each portal calls

| Portal | HTTP | Purpose |
|---|---|---|
| Customer app | `POST /payments` | Create or initiate the single payment for a Ride |
| Customer app | `GET /payments` | Payment history (`page`, `limit`, `status`, `rideId`, `from`, `to`) |
| Customer app | `GET /payments/:paymentId` | Payment details with attempts, transactions and refunds |
| Customer app | `GET /payments/:paymentId/status` | Poll current payment status |
| Customer app | `POST /payments/:paymentId/confirm` | Confirm/resume a payment (`REQUIRES_ACTION`, `INITIATED`, `PROCESSING`) |
| Customer app | `POST /payments/:paymentId/retry` | Retry an eligible failed/expired payment (optionally with a new saved method) |
| Customer app | `GET /payment-methods` | List saved tokenized methods (token is never returned) |
| Customer app | `POST /payment-methods` | Register a provider tokenized payment method |
| Customer app | `DELETE /payment-methods/:methodId` | Remove a saved payment method (historical payments remain) |
| Gateway (server-to-server) | `POST /webhooks/payments/:provider` | Signed provider webhooks (frontend never calls this) |
| Admin panel | `GET /admin/payments` | Search platform payments (`admin:payment:view`) |
| Admin panel | `GET /admin/payments/:paymentId` | Payment details (`admin:payment:view`) |
| Admin panel | `GET /admin/payments/:paymentId/history` | Append-only payment status history (`admin:payment:view`) |
| Admin panel | `POST /admin/payments/:paymentId/refund` | Authorized gateway refund (`admin:refund:initiate` + step-up) |
| Admin panel | `GET /admin/payments/reconciliation` | Reconciliation records (`admin:payment-reconciliation:view`) |
| Admin panel | `GET /admin/payments/discrepancies` | Unresolved discrepancies (`admin:payment-reconciliation:view`) |
| Driver app / Operator / Fleet Manager | `GET /payments/:paymentId` or `/status` | Scoped read-only payment summary for their own Ride/Operator |

## 2. Customer payment creation

### Request `POST /api/v1/payments`

Headers: `Authorization: Bearer <customerToken>`, optional `Idempotency-Key: <key>` (or body
`idempotencyKey`). Send one idempotency key per booking/payment attempt and reuse it on retries.

```json
{
  "rideId": "ride-id",
  "paymentMethodId": "saved-method-id",
  "method": "CARD",
  "paymentType": "IMMEDIATE",
  "amount": 20.0,
  "currency": "EUR"
}
```

- `rideId` required; customer must own the Ride.
- `paymentMethodId` optional saved method from `GET /payment-methods`; method must be active and
  owned by the Customer.
- `paymentType`: `IMMEDIATE` (default; create + immediate collection) or `AUTHORIZATION`
  (authorize now, capture after the Ride completes). `CAPTURE` creation is rejected until an
  authorization exists.
- `amount`/`currency` optional; when supplied they must equal the authoritative Part 16 amount and
  currency, otherwise `400 PAYMENT_AMOUNT_MISMATCH` / `PAYMENT_CURRENCY_MISMATCH`.
- Never send raw card fields (`cardNumber`, `cvv`, `cvc`, `pan`, etc.); they are rejected with
  `400 PAYMENT_SENSITIVE_CARD_DATA_FORBIDDEN`.

### Response (201 new, 200 replay/resume)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Payment created successfully",
  "data": {
    "replayed": false,
    "payment": {
      "id": "payment-id",
      "paymentReference": "PAY-20261219-1A2B3C4D",
      "customerId": "customer-profile-id",
      "rideId": "ride-id",
      "fareReference": "ride-fare-or-quote-id",
      "provider": "MOCK",
      "amount": 20,
      "amountFormatted": "20.00",
      "currency": "EUR",
      "status": "SUCCEEDED",
      "paymentType": "IMMEDIATE",
      "method": "CARD",
      "paymentMethodId": null,
      "paidAt": "2026-12-19T10:15:00.000Z",
      "authorizedAt": null,
      "authorizationExpiresAt": null,
      "capturedAt": null,
      "failureCode": null,
      "failureMessage": null,
      "createdAt": "2026-12-19T10:15:00.000Z",
      "updatedAt": "2026-12-19T10:15:00.000Z",
      "session": null
    }
  }
}
```

Possible statuses after creation/initiation:

| Status | UI meaning |
|---|---|
| `SUCCEEDED` | Immediate payment completed |
| `AUTHORIZED` | Pre-authorized; capture happens after Ride completion |
| `REQUIRES_ACTION` | Customer must complete hosted authentication; use `payment.session` |
| `PROCESSING` | Gateway result uncertain/processing; poll/confirm, do **not** retry |
| `FAILED` | Payment failed; show `failureCode`; retry only when eligible |

`REQUIRES_ACTION` returns `payment.session`:

```json
{
  "hostedPaymentUrl": "https://provider.example/hosted/session",
  "expiresAt": "2026-12-19T10:45:00.000Z",
  "requiredAction": "AUTHENTICATE",
  "providerSessionId": "provider-session-id",
  "canResume": true
}
```

Redirect/open `hostedPaymentUrl` while `canResume` is true. Never treat returning to a success page
as payment success; call `POST /payments/:paymentId/confirm` (and/or poll `/status`) to read the
verified state.

## 3. Customer payment reads, confirm and retry

### `GET /api/v1/payments?page=1&limit=20&status=&rideId=&from=&to=`

Returns `data.payments` (array of payment summaries) and top-level `meta`
(`page`, `limit`, `total`, `totalPage`). Only the authenticated Customer's payments are visible.

### `GET /api/v1/payments/:paymentId`

Returns `data.payment` with `attempts`, `transactions` and `refunds` arrays. Saved provider tokens
are never returned. Another Customer's payment returns `404 PAYMENT_NOT_FOUND`.

### `GET /api/v1/payments/:paymentId/status`

Returns `data.payment` with the current status/session. Poll this after returning from a hosted
page or while `PROCESSING` (do not spam retries).

### `POST /api/v1/payments/:paymentId/confirm`

Body `{}` only (any extra field is rejected by strict validation; a `success` field is never
accepted). For `REQUIRES_ACTION` / `INITIATED` / `PROCESSING` the backend retrieves trusted gateway
status and applies a valid transition. Response `200` `{ data: { payment } }`. If the session has
expired it may become `EXPIRED` (`409`/status normally returned as `data.payment.status`).
An expired authentication session is never reused.

### `POST /api/v1/payments/:paymentId/retry`

Body optional `{ "paymentMethodId": "new-method-id", "idempotencyKey": "..." }`; `Idempotency-Key`
header also accepted. Creates a new attempt with a new idempotency key.

- Allowed for `EXPIRED` or `FAILED` where the failure was classified retryable, or when a new
  `paymentMethodId` is supplied.
- Rejected: `409 PAYMENT_NOT_RETRYABLE`, `409 PAYMENT_PROCESSING_UNCERTAIN` (reconcile/confirm
  first), `409 PAYMENT_ALREADY_PAID` (captured/succeeded/refunded).
- Response `200` `{ data: { payment, replayed } }`.

## 4. Saved payment methods

### `GET /api/v1/payment-methods` (200)

```json
{
  "data": {
    "paymentMethods": [
      {
        "id": "method-id",
        "provider": "MOCK",
        "type": "CARD",
        "brand": "VISA",
        "lastFourDigits": "4242",
        "expiryMonth": 12,
        "expiryYear": 2030,
        "isDefault": true,
        "status": "ACTIVE",
        "createdAt": "...",
        "updatedAt": "..."
      }
    ]
  }
}
```

### Register `POST /api/v1/payment-methods` (201 new, 200 replay)

The frontend must tokenize card data with the provider SDK; the backend receives only the
provider reference:

```json
{
  "provider": "MOCK",
  "providerMethodId": "provider-token-reference",
  "type": "CARD",
  "brand": "VISA",
  "lastFourDigits": "4242",
  "expiryMonth": 12,
  "expiryYear": 2030,
  "isDefault": true
}
```

`type`: `CREDIT_CARD`, `DEBIT_CARD`, `CARD`, `SAVED_CARD`, `DIGITAL_WALLET`, `OTHER`. Raw card
fields are forbidden (`400 PAYMENT_SENSITIVE_CARD_DATA_FORBIDDEN`). The provider reference is
stored server-side only and never appears in any response or log. First active method becomes
default automatically; setting `isDefault: true` unsets other defaults. Capability errors:
`422 PAYMENT_CAPABILITY_UNSUPPORTED` when the provider does not support saved methods.

### Remove `DELETE /api/v1/payment-methods/:methodId` (200)

Deactivates the provider token (when supported), marks local status `REMOVED`, clears default and
preserves all historical payments/attempts. Removing another Customer's method returns
`404 PAYMENT_METHOD_NOT_FOUND`.

## 5. Driver, Operator and Fleet Manager read access

`GET /api/v1/payments/:paymentId` and `/status` also accept `DRIVER`, `TVDE_OPERATOR` and
`FLEET_MANAGER` tokens but return a **scoped summary only**:

```json
{
  "id": "payment-id",
  "paymentReference": "PAY-...",
  "rideId": "ride-id",
  "status": "SUCCEEDED",
  "amount": 20,
  "currency": "EUR",
  "paidAt": "...",
  "createdAt": "...",
  "updatedAt": "..."
}
```

- Driver: only for Rides assigned to that Driver's profile.
- TVDE Operator: only for Rides of their approved Operator; cross-Operator returns
  `403 PAYMENT_ACCESS_DENIED`.
- Fleet Manager: active membership of the Operator and `DRIVER_VIEW` permission; may need
  `X-Operator-Id` when belonging to multiple Operators. Missing permission returns `403`.
- Drivers/Operators/Fleet Managers never receive customer contact data, attempts, hosted URLs,
  provider refs or saved tokens. Create/confirm/retry/payment-methods/admin routes reject them.

## 6. Admin payment APIs

All Admin routes require `Authorization: Bearer <adminOrSuperAdminToken>` and explicit permissions.
`sensitive` `admin:refund:initiate` is T3 and requires step-up (`X-Step-Up-Token`) when step-up is
enforced. Every admin refund requires a non-personal `reason` (3-500 chars, no email/phone/IBAN)
and is written to `AdminAuditLog`.

### Search `GET /api/v1/admin/payments`

Query: `page`, `limit` (max 100), `status`, `rideId`, `customerId`, `paymentReference`, `provider`,
`from`, `to`. Permission `admin:payment:view`. Returns `data.payments` + `meta`.

### Details `GET /api/v1/admin/payments/:paymentId`

Returns full `data.payment` including `attempts`, `transactions`, `refunds`, provider references and
status timestamps. Permission `admin:payment:view`.

### History `GET /api/v1/admin/payments/:paymentId/history?limit=200`

Returns `data.history` (append-only status history with `previousStatus`, `newStatus`,
`operationType`, `actorId`, `providerReference`, `amount`, `currency`, `reasonCode`, `createdAt`).
Permission `admin:payment:view`.

### Refund `POST /api/v1/admin/payments/:paymentId/refund` (201 new, 200 replay)

Permission `admin:refund:initiate` (+ step-up when enforced). Header `Idempotency-Key` or body
`idempotencyKey` strongly recommended. Body:

```json
{
  "amount": 5.0,
  "currency": "EUR",
  "reasonCode": "PARTIAL_REFUND",
  "reason": "Customer support resolution",
  "refundId": "optional-part21-refund-id",
  "idempotencyKey": "optional-key"
}
```

- `amount` optional; omitted means remaining refundable balance. Partial and multiple refunds are
  supported within `payment.amount − active/succeeded refunds`.
- `reason` required (3-500 chars; no email/phone/IBAN).
- `refundId` is the Part 21 `Refund.id` when the instruction comes from Cancellation & Refund
  Management (ADR-003); idempotency also applies to `refundId`.
- Response `data.refund` (with `replayed`):

```json
{
  "id": "payment-refund-id",
  "paymentId": "payment-id",
  "provider": "MOCK",
  "providerRefundId": "provider-refund-id",
  "refundId": null,
  "amount": 5,
  "currency": "EUR",
  "status": "SUCCEEDED",
  "reasonCode": "PARTIAL_REFUND",
  "initiatedBy": "admin-user-id",
  "failureCode": null,
  "failureMessage": null,
  "createdAt": "...",
  "updatedAt": "...",
  "completedAt": "...",
  "replayed": false
}
```

Refund statuses: `PENDING`, `PROCESSING`, `SUCCEEDED`, `FAILED`, `CANCELLED`. Part 17 has **no**
`REQUIRES_REVIEW` status: an uncertain/timeout gateway result stays `PROCESSING` (the payment
stays `REFUND_PENDING`) and is reconciled by webhook/worker; Part 21 maps that uncertainty to its own
`REQUIRES_REVIEW` and must not send a new refund until resolved. Payment status is derived from
`PaymentRefund` rows: `REFUND_PENDING` → `PARTIALLY_REFUNDED` → `REFUNDED` (ADR-003).

### Reconciliation `GET /api/v1/admin/payments/reconciliation`

Query `page`, `limit`, `paymentId`, `status` (`MATCHED`/`DISCREPANCY`/`RESOLVED`/`ESCALATED`),
`discrepancyType`. Returns `data.records` + `meta`. Permission
`admin:payment-reconciliation:view`.

### Discrepancies `GET /api/v1/admin/payments/discrepancies`

Returns `data.discrepancies` + `meta`: unresolved (`DISCREPANCY`/`ESCALATED`) records such as
`AMOUNT_MISMATCH`, `CURRENCY_MISMATCH`, `REFERENCE_MISMATCH`, `DUPLICATE_CHARGE`,
`STUCK_PAYMENT`, `STUCK_REFUND`, `CAPTURE_EXCEEDS_AUTHORIZATION`, `INVALID_STATUS_TRANSITION`.

## 7. Payment status reference

| Status | Final? | Meaning |
|---|---|---|
| `PENDING` | No | Payment record created; initiation not completed |
| `INITIATED` | No | Gateway operation started |
| `REQUIRES_ACTION` | No | Customer authentication/action required (hosted session) |
| `AUTHORIZED` | No | Authorized, not captured; capture after Ride completion |
| `PROCESSING` | No | Gateway processing/uncertain result; reconcile/confirm before retry |
| `CAPTURED` | Yes (paid) | Authorization captured |
| `SUCCEEDED` | Yes (paid) | Immediate payment succeeded |
| `FAILED` | Retryable state | Conclusive failure; `failureCode` explains |
| `CANCELLED` | Yes | Cancelled |
| `EXPIRED` | Retryable state | Session/authorization expired |
| `REFUND_PENDING` | No | Refund requested/processing (derived from `PaymentRefund`) |
| `PARTIALLY_REFUNDED` | No | Some amount refunded (derived) |
| `REFUNDED` | Yes | Fully refunded (derived) |
| `DISPUTED` | Yes/Review | Provider dispute/chargeback preserved on record |

## 8. Error codes clients should branch on

- Creation/validation: `PAYMENT_CUSTOMER_INVALID` (403), `PAYMENT_RIDE_NOT_FOUND` (404),
  `PAYMENT_AMOUNT_INVALID`/`PAYMENT_AMOUNT_MISMATCH`/`PAYMENT_CURRENCY_MISMATCH`/
  `PAYMENT_CURRENCY_UNSUPPORTED` (400), `PAYMENT_METHOD_UNSUPPORTED` (422),
  `PAYMENT_METHOD_INVALID` (400), `PAYMENT_METHOD_NOT_FOUND` (404), `PAYMENT_METHOD_INACTIVE` (409),
  `PAYMENT_METHOD_ALREADY_REGISTERED` (409), `PAYMENT_SENSITIVE_CARD_DATA_FORBIDDEN` (400),
  `PAYMENT_IDEMPOTENCY_CONFLICT` (409).
- State/lifecycle: `PAYMENT_NOT_FOUND` (404), `PAYMENT_ACCESS_DENIED` (403),
  `PAYMENT_INVALID_TRANSITION` (409), `PAYMENT_NOT_RETRYABLE` (409), `PAYMENT_ALREADY_PAID` (409),
  `PAYMENT_AUTHORIZATION_REQUIRED`/`PAYMENT_AUTHORIZATION_EXPIRED` (409),
  `PAYMENT_CAPTURE_EXCEEDS_AUTHORIZATION` (409), `PAYMENT_FARE_NOT_AVAILABLE` (409),
  `PAYMENT_SESSION_EXPIRED` (409), `PAYMENT_PROCESSING_UNCERTAIN` (409).
- Gateway/capability: `PAYMENT_CAPABILITY_UNSUPPORTED` (422), `PAYMENT_GATEWAY_UNAVAILABLE` (503),
  `PAYMENT_GATEWAY_INVALID_RESPONSE` (502), `PAYMENT_PROVIDER_UNKNOWN` (400),
  `PAYMENT_GATEWAY_ERROR` (502).
- Refunds: `PAYMENT_REFUND_AMOUNT_INVALID` (400), `PAYMENT_REFUND_EXCEEDS_REFUNDABLE` (409),
  `PAYMENT_REFUND_NOT_ALLOWED` (409), `PAYMENT_REFUND_IDEMPOTENCY_CONFLICT` (409),
  `PAYMENT_REFUND_CAPABILITY_UNSUPPORTED` (422), `PAYMENT_REFUND_NOT_FOUND` (404).
- Webhooks (server only): `PAYMENT_WEBHOOK_INVALID_SIGNATURE` (401),
  `PAYMENT_WEBHOOK_INVALID_PAYLOAD` (400), `PAYMENT_WEBHOOK_UNKNOWN_PROVIDER` (404),
  `PAYMENT_WEBHOOK_UNSUPPORTED` (422).

Complete tables: [Documents/Part-17/08-ERRORS.md](../../Documents/Part-17/08-ERRORS.md).

## 9. Recommended UI flows

1. **Book and pay:** after Ride creation (or before submitting a Ride) call
   `POST /payments` with `rideId` and a stable `Idempotency-Key`. Show status from the response.
   - `SUCCEEDED`: show paid/receipt.
   - `AUTHORIZED`: show pre-authorized; amount is captured after Ride completion by the backend.
   - `REQUIRES_ACTION`: open `payment.session.hostedPaymentUrl`; on return call `confirm`; if
     `session.canResume` is false and status is `EXPIRED`, offer retry with a saved/new method.
   - `PROCESSING`: show "processing", poll `/status` or call `confirm`; never offer a second
     payment/retry while processing.
   - `FAILED`: show sanitized `failureMessage`/`failureCode`; offer "Try another method" using
     `retry` with `paymentMethodId` when eligible.
2. **Saved methods:** tokenize with provider SDK → `POST /payment-methods` → list with
   `GET /payment-methods` → use `paymentMethodId` in `POST /payments` → remove with `DELETE`.
3. **History/receipt:** `GET /payments` list with `status` filter; open details with
   `GET /payments/:paymentId`; show attempts/refunds from detail; never attempt to read provider
   tokens.
4. **Driver/Operator/Fleet summary:** use `GET /payments/:paymentId/status` for the Ride; treat a
   summary without `session`/attempts as read-only; handle `403 PAYMENT_ACCESS_DENIED` as
   out-of-scope.
5. **Admin investigation:** search with `GET /admin/payments`, open details/history, inspect
   `refunds`, then reconciliation results/discrepancies. Refund initiation needs
   `admin:refund:initiate` + step-up and a valid `reason`; show idempotent replay (`200
   replayed:true`) as success, not a duplicate refund.
6. **Error handling:** `401` refresh token once then sign out; `403` show permission/role message
   (never refresh); `404` treat payment/method as hidden/missing; `409` refresh payment state and
   show conflict/eligibility message; `422` field validation; `429` back off using rate-limit headers.

## 10. Local testing notes

- `PAYMENT_DEFAULT_PROVIDER=MOCK` simulates the gateway locally; no real RedUniq credentials or real
  payment transactions are used. The signed mock webhook header is `x-mock-signature`
  (HMAC-SHA256 hex over the raw body using the local mock secret); the Postman collection
  (`17 - Part 17 Payment Management`) demonstrates the flow end-to-end.
- Admin local testing with MFA disabled can use `ADMIN_MFA_ENABLED=false` in local `.env`; admin
  permission codes are still enforced (`admin:payment:view`, `admin:payment-reconciliation:view`,
  `admin:refund:initiate`).
