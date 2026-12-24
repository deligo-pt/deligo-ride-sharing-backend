# 03 - Configuration

Validated in `src/config/env.ts`; available as `config.cancellationRefund`.

| Key | Default | Meaning |
|---|---|---|
| `CANCELLATION_FEES_ENABLED` | `false` | Calculate and keep fees. When off, every fee is zero |
| `CANCELLATION_COMPENSATION_ENABLED` | `false` | Share a collected fee with the Driver and the Operator |
| `REFUND_AUTO_APPROVAL_MAX_AMOUNT` | `0` | Up to this amount a Customer's request needs no administrator |
| `REFUND_SUPER_ADMIN_MIN_AMOUNT` | `0` | From this amount a `SUPER_ADMIN` must approve; `0` is never |
| `REFUND_COMPLETED_RIDE_REQUESTS_ENABLED` | `false` | Customers may ask for a refund of a completed Ride |
| `REFUND_TO_WALLET_ENABLED` | `false` | Card money may be refunded to the wallet, never for a completed Ride |
| `NO_SHOW_CUSTOMER_ENABLED` | `false` | Drivers may report a Customer no-show |
| `NO_SHOW_DRIVER_ENABLED` | `false` | Customers may report a Driver no-show |
| `NO_SHOW_DRIVER_DETECTION_ENABLED` | `false` | The job records overdue Drivers for review |
| `NO_SHOW_DISPUTES_ENABLED` | `false` | A no-show decision may be disputed |
| `REFUND_DISPUTE_DEADLINE_DAYS` | `0` | Open disputes older than this are escalated once; `0` is no deadline |
| `REFUND_STUCK_MINUTES` | `30` | After this a refund without an answer goes to review |
| `CANCELLATION_REFUND_LOOKBACK_DAYS` | `7` | How far back the job looks for unsettled Rides and missed notices |
| `CANCELLATION_REFUND_MAINTENANCE_INTERVAL_SECONDS` | `60` | Job interval |
| `CANCELLATION_REFUND_BATCH_SIZE` | `100` | Records per step |

## Global Settings

| Key | Visibility | Meaning |
|---|---|---|
| `cancellation.reasons.customer` | Public | Reason codes for Customers |
| `cancellation.reasons.driver` | Public | Reason codes for Drivers |
| `cancellation.reasons.admin` | Administrators | Reason codes for administrators |
| `cancellation.reasons.other_requires_explanation` | Public | `OTHER` needs a text. Off by default |

## Policies

Policies are data, made with `/admin/cancellation-policies`. Without a policy a cancellation is allowed,
free and refundable; a no-show cannot be reported.

## Going live

1. Record the approved decisions of [01](../../archive/Part-21/01-AUDIT-AND-DECISIONS.md).
2. Create the policies and activate them. Check the preview of
   `GET /rides/:rideId/cancellation` in each Ride status.
3. Turn on `CANCELLATION_FEES_ENABLED`. Only new cancellations are charged.
4. Turn on `CANCELLATION_COMPENSATION_ENABLED` once every Driver has an earning policy (Part 19) and
   every Operator an agreement (Part 20). Otherwise the share waits for a person.
5. Turn on no-shows after their policies are active and Part 15 tracking is in use.
