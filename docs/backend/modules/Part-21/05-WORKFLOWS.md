# 05 - Workflows

## Cancellation

1. The reason is checked against the list of the person who cancels.
2. The policy for actor, Ride status and Ride type is found: the most specific one in force, then the
   newest. It can refuse the cancellation, or ask for an administrator. Then a `PENDING_APPROVAL` record
   is written, the answer is 202, the person and the reviewers are told, and the Ride goes on. `REJECT`
   closes the request; a trip that starts or is completed meanwhile closes it too.
3. Part 13 cancels the Ride. In the same transaction Part 21 writes the cancellation with its policy
   snapshot, the fee and `cancellation.recorded`. An approved request keeps the fee of the moment it was
   made.
4. `NO_DRIVER_FOUND`, `EXPIRED` and an unpaid Ride are recorded as `SYSTEM` cancellations.

An exceptional termination (Part 13, two administrators) is recorded with its approval. The money of a
trip that had started is never moved automatically.

## Fee

`FIXED_AMOUNT`, `PERCENTAGE_OF_ESTIMATED_FARE`, `PERCENTAGE_OF_FINAL_FARE`, `TIME_BASED` (per minute
after the free waiting time), `DISTANCE_BASED` (per estimated km) or `NO_FEE`, from stored fares and
server times only. A missing input gives a zero fee with status `REQUIRES_REVIEW`; it never blocks the
cancellation.

The fee is kept from money that was already collected or authorized. Nothing else is ever charged: what
is missing is `OUTSTANDING` or `PARTIALLY_COLLECTED`. `NOT_APPLICABLE`, `PENDING`, `COLLECTED` and
`WAIVED` are the other states.

An administrator can only lower a fee. Money already kept goes back through a refund that a second
administrator approves.

**Sharing.** With `CANCELLATION_COMPENSATION_ENABLED`, a collected fee is split by the `allocation` of the
policy. Part 19 creates an earning for the Driver and Part 20 a `COMMERCIAL_CREDIT` for the Operator.
Without an earning policy or an agreement the share is `REQUIRES_REVIEW`. A share is only ever added,
never taken back automatically.

## Settling a Ride that ended without a trip

| Payment | Without a fee | With a fee |
|---|---|---|
| Card authorized or unfinished | Voided | The fee is captured, the rest released |
| Card collected | Refunded | Refunded without the fee |
| Wallet | Credited | Credited without the fee |
| Wallet and card | Each part goes back the way it came | The fee is split in the same proportion |

- Started by the Ride events, by a payment confirmed after the Ride ended, and by the job.
- No approval: the policy decides. `refundApplicable: false` keeps the payment.
- Left to a person: a started trip, a fee agreed outside the platform, and a refund the provider keeps
  refusing.

## Refund

`refundable = collected - refunded - reserved - fee`, per part of the payment, under the lock of the Ride.

| Status | Meaning |
|---|---|
| `PENDING` | Reserved. `approvalStatus` says whether it waits for a person |
| `PROCESSING` | Sent to Part 17 or 18 |
| `SUCCEEDED`, `FAILED` | Confirmed by the module that moved the money |
| `REQUIRES_REVIEW` | No clear answer. The money stays reserved and nothing is sent again |
| `CANCELLED` | Rejected, or cancelled at the provider |

1. **Request** by a Customer or an administrator, with an `Idempotency-Key`.
2. **Approval.** A Customer's request up to `REFUND_AUTO_APPROVAL_MAX_AMOUNT` needs none. An
   administrator's request always needs a second one. If a Customer's approval request expires, it is
   sent to the approvers again.
3. **Execution.** Part 17 gets one instruction with the refund id as its key; Part 18 one credit.
4. **Result.** Part 17 is the only source for card refunds. A repeated or late webhook changes nothing.

Card money goes to the wallet only on request, with `REFUND_TO_WALLET_ENABLED`, and not for a completed
Ride.

Refunds asked for at `POST /admin/payments/:paymentId/refund` (Part 17) still work. Part 21 counts them,
so both ways together never exceed the payment.

## No-shows

- **Customer.** The Driver reports it. Needed: status `DRIVER_ARRIVED`, an arrival that Part 15 checked
  against the tracked position, and the whole waiting time of the policy. The Ride is cancelled with the
  no-show fee.
- **Driver.** The Customer reports it while the Driver is assigned or on the way and the waiting time
  since the assignment is over. `CANCEL` ends the Ride without a fee unless a policy says otherwise;
  `REASSIGN` looks for another Driver, who can be reported too once the same time is over. With
  detection on, the job records overdue Drivers but changes nothing.
- **Review.** An administrator confirms or rejects once. Rejecting a Customer no-show asks for the fee,
  and for a payment the policy kept, to be paid back.

No Driver or Customer is ever punished automatically.

## Disputes

One decision per dispute, taken by an administrator and carried out by the module that owns the money:

| Decision | Effect |
|---|---|
| `FEE_REVERSAL` | Lowers the fee to `amount` (default 0) and requests the refund |
| `ADDITIONAL_REFUND` | Requests a refund of `amount` |
| `REFUND_REJECTION` | Rejects the refund that waits for approval |
| `DRIVER_EARNING_ADJUSTMENT` | Requests a credit in Part 19 |
| `OPERATOR_REVENUE_ADJUSTMENT` | Requests a credit in Part 20 |
| `NO_CHANGE` | Closes the dispute |

Every request still needs the second administrator of its own module.

## Job `cancellation-refund-maintenance`

Every cycle: settle ended Rides, close overtaken requests, ask again for missing approvals, execute
approved refunds, reconcile open ones, reconcile fees, deliver shares, record missed arrivals, detect
overdue Drivers, escalate disputes and send missed notices. Every step can be repeated or run on several
workers. It replaces the refund step of `ride-maintenance`.
