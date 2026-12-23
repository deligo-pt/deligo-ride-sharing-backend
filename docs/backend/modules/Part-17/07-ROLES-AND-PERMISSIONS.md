# Part 17 — Roles & Permissions

## Role matrix

| Capability | CUSTOMER | DRIVER | TVDE_OPERATOR | FLEET_MANAGER | ADMIN | SUPER_ADMIN |
|---|---|---|---|---|---|---|
| Create/initiate own payment | ✅ own records | ❌ | ❌ | ❌ | ❌ | ❌ |
| View own payment history/details/status | ✅ own `CustomerProfile.id` | ✅ scoped summary for assigned Rides | ✅ scoped summary for Operator Rides | ✅ scoped summary with Operator membership | ✅ `admin:payment:view` | ✅ |
| Confirm/retry own payment | ✅ own | ❌ | ❌ | ❌ | ❌ | ❌ |
| Saved payment methods (list/register/remove) | ✅ own | ❌ | ❌ | ❌ | ❌ | ❌ |
| View saved card details/tokens | ❌ (token never returned) | ❌ | ❌ | ❌ | ❌ (summary only; token never returned) | ❌ |
| Search payments / details / history | ❌ | ❌ | ❌ | ❌ | ✅ `admin:payment:view` | ✅ |
| Request gateway refund | ❌ | ❌ | ❌ | ❌ | ✅ `admin:refund:initiate` + step-up + reason + audit; needs a second admin's approval | ✅ |
| Approve gateway refund | ❌ | ❌ | ❌ | ❌ | ✅ `admin:refund:approve` + step-up, never the requester | ✅ |
| View reconciliation/discrepancies | ❌ | ❌ | ❌ | ❌ | ✅ `admin:payment-reconciliation:view` | ✅ |

Role names alone do not grant access; `ADMIN` requires explicit `UserPermission` grants and
`SUPER_ADMIN` is still subject to step-up/audit on sensitive actions.

## Ownership rules

- `CUSTOMER`: resolved via `CustomerProfile.id` for `req.user.id`; customer API queries filter by
  that id. Cross-customer payment or payment-method access returns `404` (existence hidden).
- `DRIVER`: allowed only summarized payment state for Rides assigned to their `DriverProfile`;
  never card data/tokens/credentials; cannot initiate/modify payments or refunds.
- `TVDE_OPERATOR` / `FLEET_MANAGER`: restricted to Rides whose `operatorId` matches their resolved
  operator scope; Fleet Manager requires active `OperatorMember` membership and Operator filter is
  resolved through `requireOperatorScope`; cross-Operator access denied.
- Admin actions recorded in `AdminAuditLog` through `AdminAuditService.record` (append-only, reasons
  validated, projections allow-listed). Sensitive permissions (`admin:refund:initiate` T3) require
  step-up (`HIGH_VALUE_REFUND_APPROVAL`) enforced by `requireAdminPermission` and the payment
  catalogue (existing entries in `admin-permission-catalogue.ts`).

## Permission codes used (already declared)

- `admin:payment:view` (T1)
- `admin:payment-reconciliation:view` (T1)
- `admin:refund:initiate` (T3, step-up `HIGH_VALUE_REFUND_APPROVAL`): asks; enforced maker-checker `REFUND_APPROVAL`
- `admin:refund:approve` (T3, step-up `HIGH_VALUE_REFUND_APPROVAL`): the checker of `REFUND_APPROVAL`, at `/admin/approvals/:id/approve`
- `admin:refund:reject`, `admin:refund:view`, `admin:refund-dispute:resolve` remain for Part 21 orchestration.

## Sensitive data rules

- Never store or return full card numbers, CVV/CVC, raw tokens, gateway secrets or webhook secrets.
  Stripe secret/restricted keys and webhook signing secrets live only in server environment
  variables; the publishable key is safe for client SDK initialization.
- Payment method responses omit `providerMethodId` and any Stripe Customer reference; Stripe
  PaymentIntent (`pi_...`), Checkout Session (`cs_...`) and refund (`re_...`) references are
  returned only through the existing scoped payment/attempt/transaction/refund projections.
- Logs/metadata pass through `redact.ts`; webhook payloads are sanitized before storage; Stripe
  webhook verification uses the raw request body and `stripe-signature` header, never an
  unauthenticated provider flag.
- Error messages returned to Customers are sanitized and never include provider secrets; Stripe
  card error messages are passed through `safeMessage` and known failure codes are recorded on the
  payment.
