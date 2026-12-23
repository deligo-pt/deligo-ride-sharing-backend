# Part 17 — Payment Management (Frontend Integration Guide)

Base path: `/api/v1`. All routes require `Authorization: Bearer <accessToken>`. Branch on HTTP
status + `code`, never on `message`. Customer routes are for the Customer app (`CUSTOMER`);
Admin routes require the Admin portal (`ADMIN` / `SUPER_ADMIN`) with the displayed permission.

**Prepaid only:** cash is not accepted. The customer pays the estimated fare right after booking, and
the Driver search starts only when the payment is `AUTHORIZED` or `SUCCEEDED`
([booking flow](../09-rides-and-dispatch/customer-app-booking-and-fares.md#pay-for-the-ride)). An
authorized payment is captured after the Ride completes. The payment amount comes only from Part 16 (estimated fare or
authoritative final fare); the frontend never calculates or modifies it. The backend supports
`STRIPE` (test/live keys configured server-side) and `MOCK` for offline local simulation
(`PAYMENT_DEFAULT_PROVIDER=MOCK`); the frontend only ever uses the Stripe **publishable** key with
the Stripe SDK. Never send raw card number/CVV/PAN fields to these APIs.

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
| Admin panel | `POST /admin/payments/:paymentId/refund` | Request a refund (`admin:refund:initiate` + step-up); a second admin approves it |
| Admin panel | `POST /admin/approvals/:approvalId/approve` | Second admin approves the refund request (`admin:refund:approve` + step-up) |
| Admin panel | `GET /admin/payments/reconciliation` | Reconciliation records (`admin:payment-reconciliation:view`) |
| Admin panel | `GET /admin/payments/discrepancies` | Unresolved discrepancies (`admin:payment-reconciliation:view`) |
| Driver app / Operator / Fleet Manager | `GET /payments/:paymentId` or `/status` | Scoped read-only payment summary for their own Ride/Operator |

## 1a. Stripe integration (provider setup and client flows)

The backend uses Stripe PaymentIntents, Checkout Sessions, saved PaymentMethods, Refunds and
signed webhooks. Frontend apps only need the Stripe **publishable key** (for example
`pk_test_...` while testing, `pk_live_...` in production) in their own environment/config. The
backend secret key (`sk_...`/`rk_...`) and webhook signing secret (`whsec_...`) stay on the server
and must never be placed in frontend code, mobile bundles or committed files.

### Recommended flow A — saved PaymentMethod (immediate or authorization)

1. Collect card details with the Stripe SDK (Stripe.js Elements or mobile SDK) using the publishable
   key and create a PaymentMethod (`pm_...`). Do not send card details to this backend.
2. Register the provider reference with the backend:
   ```http
   POST /api/v1/payment-methods
   Authorization: Bearer <customerToken>
   Content-Type: application/json

   {
     "providerMethodId": "pm_...",
     "type": "CARD",
     "brand": "VISA",
     "lastFourDigits": "4242",
     "expiryMonth": 12,
     "expiryYear": 2030,
     "isDefault": true
   }
   ```
   The backend validates the `pm_...` with Stripe and returns the local saved method `id` (never
   `providerMethodId`). Store only that local `id` in the app.
3. Create the payment using the saved local method:
   ```http
   POST /api/v1/payments
   Authorization: Bearer <customerToken>
   Idempotency-Key: <stable-key>
   Content-Type: application/json

   {
     "rideId": "ride-id",
     "paymentMethodId": "local-saved-method-id",
     "paymentType": "IMMEDIATE"
   }
   ```
   - `IMMEDIATE`: backend confirms a Stripe PaymentIntent with automatic capture. Test card
     `4242 4242 4242 4242` returns `payment.status = "SUCCEEDED"`.
   - `AUTHORIZATION`: backend confirms with manual capture and returns `AUTHORIZED`; capture happens
     automatically after the Ride completes using the authoritative Part 16 final fare.
   - A card requiring 3-D Secure or redirect can return `REQUIRES_ACTION` with
     `payment.session.hostedPaymentUrl` and `requiredAction`; redirect/open that URL, then call
     `POST /api/v1/payments/:paymentId/confirm` after returning and poll `/status` until
     `SUCCEEDED`/`AUTHORIZED`/`FAILED`.
   - A declined card is recorded on the returned payment (`201`) with `payment.status = "FAILED"`,
     sanitized `failureCode` (for example `CARD_DECLINED`) and `failureMessage`. Use
     `POST /api/v1/payments/:paymentId/retry` with a new `paymentMethodId` (or another saved method).
   - The backend attaches the Stripe PaymentMethod to a Stripe Customer on first payment use so the
     same saved method can be reused for later payments/authorization; no extra client step is
     needed. Removing a saved method via `DELETE /payment-methods/:methodId` detaches it at Stripe
     and marks the local record `REMOVED`.

### Flow B — hosted Stripe Checkout (no saved method)

1. Call `POST /api/v1/payments` with only the Ride (and optional currency/amount matching the Part 16
   authoritative values):
   ```json
   { "rideId": "ride-id" }
   ```
   With provider Stripe and no saved method, the response is `201` with
   `payment.status = "REQUIRES_ACTION"`, `payment.session.hostedPaymentUrl` (Stripe Checkout URL),
   `payment.session.providerSessionId` (`cs_...`), `payment.session.expiresAt` and
   `requiredAction = "REDIRECT"`.
2. Open `hostedPaymentUrl` in a browser/webview. After paying, Stripe redirects to the backend's
   `PAYMENT_RETURN_URL` (or `PAYMENT_CANCEL_URL`) with `paymentReference` appended as a query
   parameter. The app must NOT treat returning to a success URL as payment success.
3. Call `POST /api/v1/payments/:paymentId/confirm` (body `{}`) and/or poll
   `GET /api/v1/payments/:paymentId/status` until `SUCCEEDED`, `AUTHORIZED`, `PROCESSING`,
   `FAILED` or `EXPIRED`. Signed Stripe webhooks update the backend authoritatively; if the hosted
   session expires, the payment becomes `EXPIRED` and the customer can retry with a new method.
4. For `AUTHORIZATION`, the hosted Checkout authorization is reflected as `AUTHORIZED` via Stripe
   `payment_intent.amount_capturable_updated`; capture is backend-driven after Ride completion.

### Test-mode checklist

- Backend `.env`: `PAYMENT_DEFAULT_PROVIDER=STRIPE`, test `STRIPE_SECRET_KEY=sk_test_...`, test
  `STRIPE_WEBHOOK_SECRET=whsec_...`, `PAYMENT_RETURN_URL` and `PAYMENT_CANCEL_URL` pointing at your
  local frontend payment return/cancel pages. Frontend env: test publishable key `pk_test_...`.
- Stripe Dashboard → Developers → API keys: copy test publishable/secret keys.
- Stripe Dashboard → Developers → Webhooks: endpoint URL must be
  `https://<this-backend>/api/v1/webhooks/payments/stripe` with events including
  `payment_intent.succeeded`, `payment_intent.amount_capturable_updated`,
  `payment_intent.payment_failed`, `payment_intent.canceled`, `payment_intent.processing`,
  `payment_intent.requires_action`, `charge.refunded`, `refund.created`, `refund.updated`,
  `refund.failed`, `charge.dispute.created`, `charge.dispute.closed`. Copy its test signing secret
  into backend `STRIPE_WEBHOOK_SECRET`. For local delivery use Stripe CLI:
  `stripe listen --forward-to http://localhost:<PORT>/api/v1/webhooks/payments/stripe`.
- Test cards (test mode only; any future expiry, any CVC, any postal code):
  - Success: `4242 4242 4242 4242`
  - 3-D Secure/authentication: `4000 0025 0000 3155`
  - Generic decline: `4000 0000 0000 0002`
  - Insufficient funds decline: `4000 0000 0000 9995`
- The Part 17 Postman folder `17 - Part 17 Payment Management` with `part17Provider=STRIPE`
  demonstrates the saved-method, manually signed webhook, admin refund and method-removal flow with
  test keys; set `part17Provider=MOCK` for the offline mock mode.

## 2. Customer payment creation

### Request `POST /api/v1/payments`

Call this while the ride is `REQUESTED` (or `SCHEDULED`). A `CANCELLED`, `EXPIRED` or
`NO_DRIVER_FOUND` ride answers `409 PAYMENT_RIDE_NOT_PAYABLE` here and on `retry`.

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
      "provider": "STRIPE",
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
| `REQUIRES_ACTION` | Customer must complete hosted authentication or Stripe Checkout; use `payment.session` |
| `PROCESSING` | Gateway result uncertain/processing; poll/confirm, do **not** retry |
| `FAILED` | Payment failed; show sanitized `failureCode`/`failureMessage` (for example `CARD_DECLINED`); retry only when eligible |

`REQUIRES_ACTION` returns `payment.session`:

```json
{
  "hostedPaymentUrl": "https://checkout.stripe.com/c/pay/cs_test_...",
  "expiresAt": "2026-12-19T10:45:00.000Z",
  "requiredAction": "REDIRECT",
  "providerSessionId": "cs_test_...",
  "canResume": true
}
```

Redirect/open `hostedPaymentUrl` while `canResume` is true. Stripe Checkout sessions use
`requiredAction: "REDIRECT"`; 3-D Secure PaymentIntents can return a redirect action/URL as well.
Never treat returning to a success page as payment success; call `POST /payments/:paymentId/confirm`
(and/or poll `/status`) to read the verified state. For hosted Checkout, the return/cancel URLs are
configured on the backend (`PAYMENT_RETURN_URL`/`PAYMENT_CANCEL_URL`) and include the
`paymentReference` query parameter.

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
        "provider": "STRIPE",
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
provider reference. For Stripe, create a PaymentMethod (`pm_...`) with the publishable key:

```json
{
  "providerMethodId": "pm_...",
  "type": "CARD",
  "brand": "VISA",
  "lastFourDigits": "4242",
  "expiryMonth": 12,
  "expiryYear": 2030,
  "isDefault": true
}
```

Do not send `provider`: the server always uses its configured default provider and rejects the
field (`422 VALIDATION_ERROR`). In local mock mode (never available in production) any mock token reference works
(`17 - Part 17 Payment Management` Postman folder). `type`: `CREDIT_CARD`, `DEBIT_CARD`, `CARD`,
`SAVED_CARD`, `DIGITAL_WALLET`, `OTHER`. Raw card fields are forbidden
(`400 PAYMENT_SENSITIVE_CARD_DATA_FORBIDDEN`). The provider reference is stored server-side only
and never appears in any response or log. For Stripe the backend validates the card PaymentMethod
with Stripe (`retrievePaymentMethod`) and attaches it to a Stripe Customer on first payment use so it
can be reused. First active method becomes default automatically; setting `isDefault: true` unsets
other defaults. Capability errors: `422 PAYMENT_CAPABILITY_UNSUPPORTED` when the provider does not
support saved methods. Removing a Stripe method detaches the PaymentMethod at Stripe and marks it
local `REMOVED`; history is preserved.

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

### Automatic refunds

A paid Ride that is cancelled, expires or finds no Driver before the trip starts is refunded in full
by the backend, without admin approval. A collected card payment gets a refund row with
`reasonCode: "RIDE_ENDED_WITHOUT_TRIP"` and `initiatedBy: null`; an authorized-only payment is
voided (`CANCELLED`); a wallet payment is credited back and shows `REFUNDED`. A payment confirmed
after the Ride ended is refunded the same way. Rides with a `cancellationFeeReference`, started
trips, and refunds the provider keeps refusing are left to an admin. Do not request a second refund
while one is `PENDING` or `PROCESSING`.

### Refund `POST /api/v1/admin/payments/:paymentId/refund` (202: request only)

**Breaking change:** this call no longer makes the refund. It asks, and a **second administrator** must
approve it. Answer `202`:

```json
{ "approvalId": "uuid", "status": "PENDING", "expiresAt": "...", "payloadHash": "64-hex" }
```

Show "awaiting second approval". The approver (a different admin with `admin:refund:approve`, step-up
`HIGH_VALUE_REFUND_APPROVAL`) calls `POST /api/v1/admin/approvals/:approvalId/approve` with
`{ "expectedPayloadHash": "<payloadHash>", "note": "optional" }`; the `200` carries
`executionRef.refundId`. Read the refund afterwards from `GET /admin/payments/:paymentId` (`refunds`).
Errors: `ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN` (403), `ADMIN_APPROVAL_ALREADY_PENDING` (409, one open
request per payment), `ADMIN_APPROVAL_STALE` (409, the payment changed; ask again),
`ADMIN_APPROVAL_PAYLOAD_CHANGED` (409), `ADMIN_APPROVER_UNAVAILABLE` (409). A repeat with the same
`Idempotency-Key` returns the same `approvalId` (header `Idempotent-Replay: true`).

Permission `admin:refund:initiate` (+ step-up when enforced). Header `Idempotency-Key` (or the
equivalent body `idempotencyKey`) is **required**; without it the call fails with
`400 PAYMENT_REFUND_IDEMPOTENCY_KEY_REQUIRED`. Retry a timed-out request with the same key. Body:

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
- The refund itself (read after approval from the payment's `refunds`, or `GET` detail), with `replayed`:

```json
{
  "id": "payment-refund-id",
  "paymentId": "payment-id",
  "provider": "STRIPE",
  "providerRefundId": "re_...",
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
  `PAYMENT_RIDE_NOT_PAYABLE` (409, the Ride ended without a trip; do not offer retry),
  `PAYMENT_CAPTURE_EXCEEDS_AUTHORIZATION` (409), `PAYMENT_FARE_NOT_AVAILABLE` (409),
  `PAYMENT_SESSION_EXPIRED` (409), `PAYMENT_PROCESSING_UNCERTAIN` (409).
- Gateway/capability: `PAYMENT_CAPABILITY_UNSUPPORTED` (422), `PAYMENT_GATEWAY_UNAVAILABLE` (503),
  `PAYMENT_GATEWAY_INVALID_RESPONSE` (502), `PAYMENT_PROVIDER_UNKNOWN` (400),
  `PAYMENT_GATEWAY_ERROR` (502).
- Refunds: `PAYMENT_REFUND_AMOUNT_INVALID` (400), `PAYMENT_REFUND_EXCEEDS_REFUNDABLE` (409),
  `PAYMENT_REFUND_NOT_ALLOWED` (409), `PAYMENT_REFUND_IDEMPOTENCY_CONFLICT` (409),
  `PAYMENT_REFUND_IDEMPOTENCY_KEY_REQUIRED` (400),
  `PAYMENT_REFUND_CAPABILITY_UNSUPPORTED` (422), `PAYMENT_REFUND_NOT_FOUND` (404).
- Webhooks (server only): `PAYMENT_WEBHOOK_INVALID_SIGNATURE` (401),
  `PAYMENT_WEBHOOK_INVALID_PAYLOAD` (400), `PAYMENT_WEBHOOK_UNKNOWN_PROVIDER` (404),
  `PAYMENT_WEBHOOK_UNSUPPORTED` (422).

Complete tables: [docs/backend/modules/Part-17/08-ERRORS.md](../../backend/modules/Part-17/08-ERRORS.md).

## 9. Recommended UI flows

1. **Book and pay:** create the Ride, then call `POST /payments` with its `rideId` and a stable
   `Idempotency-Key` within the payment window. Show status from the response, then re-read the Ride
   until it is `SEARCHING`.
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
   `admin:refund:initiate` + step-up and a valid `reason`, then a second admin's approval; show an
   idempotent replay (same `approvalId`, `Idempotent-Replay: true`) as success, not a duplicate request.
6. **Error handling:** `401` refresh token once then sign out; `403` show permission/role message
   (never refresh); `404` treat payment/method as hidden/missing; `409` refresh payment state and
   show conflict/eligibility message; `422` field validation; `429` back off using rate-limit headers.

## 10. Local testing notes

- **Stripe test mode:** set `PAYMENT_DEFAULT_PROVIDER=STRIPE`, a test `STRIPE_SECRET_KEY` (`sk_test_...`),
  a test `STRIPE_WEBHOOK_SECRET` (`whsec_...`), and local `PAYMENT_RETURN_URL`/`PAYMENT_CANCEL_URL`
  in the backend `.env`; put the publishable key (`pk_test_...`) in the frontend environment. Use
  Stripe test cards from section 1a and the Postman folder `17 - Part 17 Payment Management` with
  `part17Provider=STRIPE`. For real webhook delivery locally use `stripe listen --forward-to
  http://localhost:<PORT>/api/v1/webhooks/payments/stripe` with the Stripe CLI authenticated to the
  same account as the test keys (or use the folder's request `09` locally signed webhook). Live keys
  belong only in deployment secret storage; Stripe live mode also requires account/business
  activation and a live webhook endpoint pointing to `/api/v1/webhooks/payments/stripe`.
- **Offline simulation (`MOCK`):** set `PAYMENT_DEFAULT_PROVIDER=MOCK` to simulate the gateway
  locally without any real provider credentials or transactions. The signed mock webhook header is
  `x-mock-signature` (HMAC-SHA256 hex over the raw body using the local mock secret); the Postman
  folder `17 - Part 17 Payment Management` demonstrates the flow end-to-end. Automated tests
  `npm run test:part17` / `npm run test:postman:part17` use this provider.
- Admin local testing with MFA disabled can use `ADMIN_MFA_ENABLED=false` in local `.env`; admin
  permission codes are still enforced (`admin:payment:view`, `admin:payment-reconciliation:view`,
  `admin:refund:initiate`). Local admin refunds without step-up also use
  `ADMIN_STEP_UP_ENFORCED=false` or a valid step-up token.
