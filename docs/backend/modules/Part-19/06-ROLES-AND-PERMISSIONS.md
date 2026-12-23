# 06 - Roles & Permissions

| Action | Driver | Operator | Fleet Manager | Administrator |
|---|---|---|---|---|
| View earnings | Own | Own Operator | `EARNING_VIEW` | `admin:earning:view` |
| View payouts | Own | Own Operator | `PAYOUT_VIEW` | `admin:payout:view` |
| Review a payout | - | When enabled | `PAYOUT_REVIEW` | - |
| Request or cancel a payout | Own | - | - | - |
| Manage payout accounts | Own | - | - | Verify, reject, suspend |
| Manage policies | - | Own, when enabled | - | `admin:earning-policy:manage` |

Another Driver's or Operator's record answers 404. Account numbers are shown masked to everyone.

## Two administrators

| Action type | Maker | Checker |
|---|---|---|
| `FINANCIAL_HOLD_RELEASE` | `admin:earning:release` | `admin:earning:release` |
| `EARNING_MANUAL_ADJUSTMENT` | `admin:financial-adjustment:create` | `admin:financial-adjustment:approve` |
| `PAYOUT_APPROVAL` | `admin:payout:approve` | `admin:payout:approve` |
| `PAYOUT_OVERRIDE` | `admin:payout:override` | `admin:payout:override` |

The maker can never approve their own request. New permission codes: `admin:earning-policy:view`,
`admin:earning-policy:manage`, `admin:payout-destination:verify`. Every action is in the audit log.
