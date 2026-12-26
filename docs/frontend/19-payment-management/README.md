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

**Native only:** cards are confirmed in the app with the Stripe SDK (PaymentSheet or
`confirmPayment`), including 3-D Secure. The backend does not create hosted Checkout pages and
needs no return or cancel web page.

## 1. What each portal calls

| Portal | HTTP | Purpose |
|---|---|---|
| Customer app | `GET /payments/config` | Provider and Stripe publishable key |
| Customer app | `POST /payments` | Create or resume the single payment for a Ride; returns `paymentSheet` |
| Customer app | `POST /payment-methods/setup-intent` | Save a card natively without charging it |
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

## 1a. Native Stripe integration

Examples use `@stripe/stripe-react-native`; the iOS and Android SDKs have the same operations. Ship
only the SDK: the secret key and webhook secret never leave the server.

### Step 0: configure the SDK

`GET /api/v1/payments/config` (Customer token):

```json
{
  "data": {
    "provider": "STRIPE",
    "publishableKey": "pk_test_...",
    "supportedCurrencies": ["EUR"],
    "nativeSheetSupported": true
  }
}
```

Call `initStripe({ publishableKey })`. Every `paymentSheet` object also carries `publishableKey`.

### Flow A: PaymentSheet (recommended)

1. Create the Ride (`POST /rides`, no `paymentMethodReference` needed). If `data.paymentRequired`
   is `false` the Ride is free: skip payment, it is already searching.
2. Create the payment:
   ```http
   POST /api/v1/payments
   Authorization: Bearer <customerToken>
   Idempotency-Key: <stable-key>

   { "rideId": "ride-id", "paymentType": "IMMEDIATE", "stripeVersion": "<SDK API version>" }
   ```
   `stripeVersion` is optional. It is the Stripe API version your SDK expects for ephemeral keys
   (for example `2025-01-27.acacia`); without it the server uses its own.
3. `201` (or `200` on a repeat):
   ```json
   {
     "data": {
       "replayed": false,
       "payment": { "id": "payment-id", "status": "REQUIRES_ACTION", "...": "..." },
       "paymentSheet": {
         "paymentIntentId": "pi_...",
         "clientSecret": "pi_..._secret_...",
         "customerId": "cus_...",
         "ephemeralKey": "ek_test_...",
         "publishableKey": "pk_test_..."
       }
     }
   }
   ```
   `paymentSheet.customerId` is the Stripe customer; `payment.customerId` is the DeliGo profile id.
4. Present the sheet:
   ```ts
   await initPaymentSheet({
     merchantDisplayName: 'DeliGo',
     paymentIntentClientSecret: paymentSheet.clientSecret,
     customerId: paymentSheet.customerId,
     customerEphemeralKeySecret: paymentSheet.ephemeralKey,
   });
   const { error } = await presentPaymentSheet();
   ```
   The sheet lists the Customer's saved cards, accepts a new one and runs 3-D Secure itself.
5. Whatever the sheet returns, call `POST /api/v1/payments/:paymentId/confirm` with `{}`. It asks
   Stripe for the real state; the SDK result alone is not proof of payment.
6. Poll `GET /api/v1/rides/:id` until `SEARCHING`.

### Flow B: your own card form with `confirmPayment`

Same steps 1 to 3, then
`confirmPayment(paymentSheet.clientSecret, { paymentMethodType: 'Card' })` with a `CardField`,
then steps 5 and 6.

### Flow C: pay with a card the app already lists

Send `paymentMethodId` (from `GET /payment-methods`) in `POST /payments`. The server confirms it:

| `payment.status` | What the app does |
|---|---|
| `SUCCEEDED` / `AUTHORIZED` | Done; `paymentSheet` is `null` |
| `REQUIRES_ACTION` | `await handleNextAction(paymentSheet.clientSecret)` (3-D Secure in-app), then `/confirm` |
| `FAILED` | Show the failure; `POST /:paymentId/retry` with another `paymentMethodId` |

### Declines, dismissals and 3-D Secure

- A decline **inside** the sheet or `confirmPayment` leaves the payment `REQUIRES_ACTION`, with
  `failureCode`/`failureMessage` set. The sheet shows the error and the Customer can try another
  card. Do not create anything new.
- If the Customer closes the sheet, call `POST /payments` (or `/retry` with `{}`) again for the same
  Ride: it returns the same intent and `clientSecret`.
- To switch to a listed card while `REQUIRES_ACTION`: `/retry` with that `paymentMethodId`.
- A card declined by the server (flow C) makes the payment `FAILED`. `/retry` with another card.
- A session lasts 30 minutes by default. After that the payment is `EXPIRED` and its intent is
  closed; `/retry` opens a new one.
- `paymentSheet` is `null` whenever there is nothing to confirm, or Stripe could not be reached.
  If `status` is still `REQUIRES_ACTION`, repeat the request.
- Treat `clientSecret` and `ephemeralKey` as secrets: keep them in memory, never log or store them.
  `GET` endpoints do not return them.

### Saving a card without paying

1. `POST /api/v1/payment-methods/setup-intent` with `{ "stripeVersion": "<SDK API version>" }`:
   ```json
   {
     "data": {
       "setupIntentId": "seti_...",
       "clientSecret": "seti_..._secret_...",
       "customerId": "cus_...",
       "ephemeralKey": "ek_test_...",
       "publishableKey": "pk_test_..."
     }
   }
   ```
2. `initPaymentSheet({ merchantDisplayName, setupIntentClientSecret: clientSecret, customerId,
   customerEphemeralKeySecret: ephemeralKey })`, then `presentPaymentSheet()`.
3. `const { setupIntent } = await retrieveSetupIntent(clientSecret)`.
4. `POST /api/v1/payment-methods` with `{ "providerMethodId": setupIntent.paymentMethodId,
   "isDefault": true }`. Keep only the returned local `id`.

Each user has one Stripe customer, so cards saved this way appear in later PaymentSheets.

Two differences between the sheet and `GET /payment-methods` to design for:

- A card saved through the sheet's own "save" checkbox is in the sheet but not in our list until the
  app registers it as in step 4.
- Remove cards with `DELETE /payment-methods/:methodId`. A card removed inside the sheet stays in our
  list and fails when used.

Cards saved before this change belong to older per-card Stripe customers. They still work through
`paymentMethodId`, but do not appear in PaymentSheet.

### Free rides

A promotion covering the whole fare gives `paymentRequired: false` on `POST /rides`. The search
starts at once. `POST /payments` answers `409 PAYMENT_NOT_REQUIRED`.

### Test-mode checklist

- Backend `.env`: `PAYMENT_DEFAULT_PROVIDER=STRIPE`, `STRIPE_SECRET_KEY=sk_test_...`,
  `STRIPE_PUBLISHABLE_KEY=pk_test_...`, `STRIPE_WEBHOOK_SECRET=whsec_...`.
- Webhook endpoint `https://<backend>/api/v1/webhooks/payments/stripe` with events
  `payment_intent.succeeded`, `payment_intent.amount_capturable_updated`,
  `payment_intent.payment_failed`, `payment_intent.canceled`, `payment_intent.processing`,
  `payment_intent.requires_action`, `charge.refunded`, `refund.created`, `refund.updated`,
  `refund.failed`, `charge.dispute.created`, `charge.dispute.closed`. Locally:
  `stripe listen --forward-to http://localhost:<PORT>/api/v1/webhooks/payments/stripe`.
- Test cards (any future expiry, any CVC): success `4242 4242 4242 4242`; 3-D Secure
  `4000 0025 0000 3155`; decline `4000 0000 0000 0002`; insufficient funds `4000 0000 0000 9995`.
- `MOCK` mode returns `paymentSheet: null` and cannot exercise the SDK.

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
  "currency": "EUR",
  "stripeVersion": "2025-01-27.acacia"
}
```

- `rideId` required; customer must own the Ride.
- `paymentMethodId` optional saved method from `GET /payment-methods`; method must be active and
  owned by the Customer.
- A Ride has one payment. A repeated call returns it (`200`, `replayed: true`) and **ignores a new
  `paymentMethodId`**: use `/retry` to change card.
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
    "paymentSheet": null,
    "payment": {
      "id": "payment-id",
      "paymentReference": "PAY-20261219-1A2B3C4D",
      "customerId": "customer-profile-id",
      "rideId": "ride-id",
      "purpose": "RIDE",
      "walletTransactionReference": null,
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
| `REQUIRES_ACTION` | The app must finish the intent: see section 1a |
| `PROCESSING` | Gateway result uncertain/processing; poll/confirm, do **not** retry |
| `FAILED` | Payment failed; show `failureCode`/`failureMessage`; retry with another card |

`failureCode` is Stripe's error code in upper case (`CARD_DECLINED` also covers insufficient funds;
`EXPIRED_CARD`, `INCORRECT_CVC`, `PROCESSING_ERROR`, ...) or a generic value such as
`PROVIDER_FAILED`. Treat unknown codes as a decline.

`payment.session` while `REQUIRES_ACTION`:

```json
{
  "hostedPaymentUrl": null,
  "expiresAt": "2026-12-19T10:45:00.000Z",
  "requiredAction": "CONFIRM_PAYMENT",
  "providerSessionId": null,
  "canResume": true
}
```

`requiredAction` is `CONFIRM_PAYMENT` (supply a card) or `use_stripe_sdk` (authenticate the saved
card). `hostedPaymentUrl` is only set on payments created before the native flow.

## 3. Customer payment reads, confirm and retry

### `GET /api/v1/payments?page=1&limit=20&status=&rideId=&from=&to=`

Returns `data.payments` (array of payment summaries) and top-level `meta`
(`page`, `limit`, `total`, `totalPage`). Only the authenticated Customer's payments are visible.

### `GET /api/v1/payments/:paymentId`

Returns `data.payment` with `attempts`, `transactions` and `refunds` arrays. Saved provider tokens
are never returned. Another Customer's payment returns `404 PAYMENT_NOT_FOUND`.

### `GET /api/v1/payments/:paymentId/status`

Returns `data.payment` with the current status/session. Poll this while `PROCESSING` (do not spam retries).

### `POST /api/v1/payments/:paymentId/confirm`

Body `{}` only (any extra field is rejected by strict validation; a `success` field is never
accepted). For `REQUIRES_ACTION` / `INITIATED` / `PROCESSING` the backend retrieves trusted gateway
status and applies a valid transition. Response `200` `{ data: { payment } }`. If the session has
expired it may become `EXPIRED` (`409`/status normally returned as `data.payment.status`).
An expired authentication session is never reused.

### `POST /api/v1/payments/:paymentId/retry`

Body optional `{ "paymentMethodId": "new-method-id", "idempotencyKey": "...", "stripeVersion": "..." }`;
`Idempotency-Key` header also accepted. The response is `{ payment, replayed, paymentSheet }`. The
same Stripe intent is reused where Stripe allows it, so one Ride never has two payable intents.

- While `REQUIRES_ACTION`: with no `paymentMethodId` it just returns the sheet again; with one it
  confirms that card on the same intent.

- Allowed for `EXPIRED` or `FAILED` where the failure was classified retryable, or when a new
  `paymentMethodId` is supplied.
- Rejected: `409 PAYMENT_NOT_RETRYABLE`, `409 PAYMENT_PROCESSING_UNCERTAIN` (reconcile/confirm
  first), `409 PAYMENT_ALREADY_PAID` (captured/succeeded/refunded).
- Response `200` `{ data: { payment, replayed } }`.

## 4. Saved payment methods

To save a card natively use the SetupIntent flow in section 1a.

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
with Stripe and attaches it to the user's single Stripe customer. A card belonging to another
customer is refused (`400 PAYMENT_METHOD_INVALID`). First active method becomes default automatically; setting `isDefault: true` unsets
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

A paid Ride that is cancelled, expires or finds no Driver before the trip starts is refunded by the
backend, without admin approval and without the cancellation fee, if there is one. A collected card
payment gets a refund row with a `refundId`, a `reasonCode` such as `CUSTOMER_CANCELLATION` and
`initiatedBy: null`; an authorized-only payment is voided (`CANCELLED`), or captured for the fee only; a
wallet payment is credited back and shows `REFUNDED`. A payment confirmed after the Ride ended is
refunded the same way. Started trips and refunds the provider keeps refusing are left to an admin. The
refund a Customer sees is in [Cancellation & Refunds](../23-cancellation-and-refunds/README.md). Do not request a second refund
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
  `PAYMENT_NOT_REQUIRED` (409, the Ride is free),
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

1. **Book and pay:** create the Ride; if `paymentRequired`, call `POST /payments` with a stable
   `Idempotency-Key` and follow section 1a. After an app restart, find the payment with
   `GET /payments?rideId=` and call `POST /payments` again to get a fresh `paymentSheet`.
   An unpaid Ride is cancelled after the payment window (5 minutes by default), but a payment in
   `REQUIRES_ACTION` or `PROCESSING` holds it open until the session ends. If the Customer gives up,
   cancel the Ride: that closes the intent.
2. **Saved methods:** SetupIntent flow → `POST /payment-methods` → list with `GET /payment-methods`
   → use `paymentMethodId` in `POST /payments` → remove with `DELETE`.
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

- **Stripe test mode:** see the checklist in section 1a. Real webhooks need `stripe listen` signed
  into the same account as the test keys. Live mode needs live keys (both from the same mode, or the
  production server refuses to start) and a live webhook endpoint. `npm run test:part17:native`
  runs the native flow against an in-memory Stripe.
- **Offline simulation (`MOCK`):** set `PAYMENT_DEFAULT_PROVIDER=MOCK` to simulate the gateway
  locally without any real provider credentials or transactions. The signed mock webhook header is
  `x-mock-signature` (HMAC-SHA256 hex over the raw body using the local mock secret); the Postman
  folder `17 - Part 17 Payment Management` demonstrates the flow end-to-end. Automated tests
  `npm run test:part17` / `npm run test:postman:part17` use this provider.
- Admin local testing with MFA disabled can use `ADMIN_MFA_ENABLED=false` in local `.env`; admin
  permission codes are still enforced (`admin:payment:view`, `admin:payment-reconciliation:view`,
  `admin:refund:initiate`). Local admin refunds without step-up also use
  `ADMIN_STEP_UP_ENFORCED=false` or a valid step-up token.
