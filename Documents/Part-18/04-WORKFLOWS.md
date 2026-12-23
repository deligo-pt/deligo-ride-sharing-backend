# 04 - Workflows

## Top-up
1. Customer calls `POST /wallet/top-up` with an `Idempotency-Key`.
2. Part 18 locks the wallet, checks flag, amount range, status and the maximum balance, creates a
   `PENDING` top-up (adds to `pendingBalance`) and asks Part 17 for a `WALLET_TOP_UP` payment.
3. When Part 17 reports the capture, the consumer re-reads the payment and, under the wallet lock,
   posts `Dr PAYMENT_GATEWAY_CLEARING / Cr CUSTOMER_WALLET_LIABILITY`, completes the row and moves
   the amount from pending to balance. Duplicate events do nothing.
4. A cancelled or expired payment ends the top-up (`CANCELLED`/`FAILED`) and clears `pendingBalance`.

## Wallet payment
A booked ride (`REQUESTED` or `SCHEDULED`) is paid upfront from its estimate; a completed ride from its
final fare. An ended ride (`CANCELLED`, `NO_DRIVER_FOUND`, `EXPIRED`) cannot be paid.
Full: debit and `Payment(provider=WALLET, SUCCEEDED)` in one transaction. Split: reserve the wallet part
(`reservedBalance`), create a Part 17 payment for the remainder; capture consumes the reservation
(`RIDE_PAYMENT`), cancellation or expiry releases it, and the sweep releases overdue reservations.

## Refund to wallet
Part 21 emits `refund.requested` with `destination=WALLET`. Part 18 credits the wallet once per
`refundReference`, bounded by the original amount minus earlier refunds.

A paid ride that ends without a trip is credited directly (no `refund.requested`, no approval):
reference `RIDE-ENDED-{rideId}`. A reserved split part is released. See
[Part 13 workflows §11.0](../Part-13/04-WORKFLOWS.md).

## Manual adjustment
`POST /admin/wallets/:id/adjustments` creates a `WalletAdjustment` and a `WALLET_MANUAL_ADJUSTMENT`
approval (202). A second administrator approves; only then is the movement posted. A debit cannot
overdraw. Self-approval is refused.

## Status policy
`ACTIVE` allows everything. `FROZEN` allows system credits, admin movements and releases.
`SUSPENDED` allows admin movements and releases. `CLOSED` allows releases only and is terminal;
closing needs zero balance, reserved and pending and no active reservations.

## Reconciliation and maintenance
Every cycle (advisory-locked, safe on several workers): expire reservations, recover stuck top-ups,
recover split payments whose external part settled. When due, reconciliation compares each wallet's
balance, reserved and pending against the ledger, wallet transactions and reservations, and checks
unbalanced journals, missing ledger entries, duplicates, stuck transactions, overdue reservations,
over-refunded originals, top-up/payment mismatches and negative balances. A finding is updated per
run (`occurrences`), escalated after the configured runs, and resolved when no longer detected. The
ledger is never altered.
