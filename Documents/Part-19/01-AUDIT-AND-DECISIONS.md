# 01 - Audit & Decisions

The audit below was made read-only, before any code was written.

## Audit report (spec §29)

1. **Existing implementation.** No earning or payout model existed. `Ride`, `RideAssignment`,
   `RideFare` (Part 16 final fare with its component breakdown), `Payment` (Part 17) and the Part 18
   ledger with the seeded `DRIVER_PAYABLE` account were in place.
2. **Reused.** `LedgerService`, the `outbox_events` outbox and domain event bus, maker-checker,
   `AdminAuditLog`, `adminRoute`, `requireOperatorScope`, data encryption, `utils/money`, BullMQ with
   the maintenance pattern of Part 18, notifications, and Fleet Manager permissions.
3. **Missing.** Policies, earnings, adjustments, payout destinations, payouts, a provider contract,
   reconciliation, and their APIs and jobs.
4. **Duplicated ownership.** None. A Driver wallet or stored Driver balance would have duplicated the
   ledger (ADR-013), so neither was created.
5. **Integration gaps.** See "Known gaps" below.
6. **Required changes.** Two additive migrations; new modules `earning` and `payout`; one new ledger
   account (`DRIVER_PAYOUT_CLEARING`); three permission codes; three Fleet Manager permissions.
7. **Risks.** Paying twice, paying the same money from two requests, and paying before the legal
   responsibility is settled. Handled by one provider key per payout, a lock per Driver with
   reservations, and flags.
8. **Pending decisions.** Listed below.
9. **Sequence.** Schema, policies and calculation, life cycle, destinations and payouts, provider,
   ledger, reconciliation and jobs.

## Open business decisions (spec §28)

Each one has a setting; the default never assumes an answer.

| Decision | Setting | Default |
|---|---|---|
| Who legally pays the Driver (1-4) | `DRIVER_PAYOUT_RESPONSIBILITY` | `UNCONFIRMED`: nothing is posted or payable |
| Earning formula, base, commission, per-Operator rates (5-9) | Earning policies (data) | None is seeded; a Ride without a policy gives a `POLICY_NOT_FOUND` issue |
| Bonuses, tips, incentives, deductions (10-11) | Approved adjustments; `fixedDeduction` in a policy | None applied. Tips are always `0.00`: the fare has no tip component |
| Refunds and chargebacks (12) | `DRIVER_EARNING_REFUND_ADJUSTMENT_ENABLED` | `false`: the earning is held for review |
| When earnings become available (13-15) | `DRIVER_EARNING_AVAILABILITY_ENABLED`, `..._DELAY_HOURS`, `..._REQUIRE_PAYMENT_CONFIRMATION` | `false`, `0`, `true` |
| Disputed Rides (16) | Manual hold | No automatic hold: there is no dispute module yet |
| Driver changes Operator (17) | - | Earnings stay with the Operator of the Ride (as the spec requires) |
| Suspended Driver or Operator (18) | `DRIVER_EARNING_HOLD_ON_ACCOUNT_SUSPENSION` | `false`. A Driver who is not active cannot be paid in any case |
| Minimum and maximum payout (19) | `DRIVER_PAYOUT_MIN_AMOUNT`, `DRIVER_PAYOUT_MAX_AMOUNT` | `0.01`, no maximum |
| Schedule (20) | - | On demand only |
| Operator approval (21) | `DRIVER_PAYOUT_OPERATOR_REVIEW_ENABLED` | `false` |
| Provider (22) | `DRIVER_PAYOUT_PROVIDER` | `NONE`. Only a local mock exists |
| Partial payouts (23), cancelling (24) | `DRIVER_PARTIAL_PAYOUTS_ENABLED`, `DRIVER_PAYOUT_CANCELLATION_ENABLED` | `false`, `false` |
| Uncertain transfer (25) | - | `REQUIRES_REVIEW`; money stays reserved (as the spec requires) |
| Provider fees (26) | - | Not modelled |
| VAT, invoicing, chart of accounts, retention, recognition (27-32) | - | Not decided. Only the Driver payable is posted; reports state no tax or accounting treatment |

Payouts also stay off as a whole until `DRIVER_PAYOUTS_ENABLED=true`.

## Known gaps

- Part 19 reads Part 17's `payment.refund.succeeded`. Part 21 (refund eligibility and policy) is not
  built.
- The platform is prepaid-only, so a cash Ride never gets an earning.
- No real payout provider is approved. A new one implements `PayoutGateway` and is added to
  `payout.gateway.registry.ts`.
- When the responsibility is `OPERATOR`, earnings are recorded but not posted: Part 20 owns that money.
