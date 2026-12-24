# 06 - Roles & Permissions

| Action | Customer | Driver | Operator | Fleet Manager | Administrator |
|---|---|---|---|---|---|
| Cancel a Ride | Own | Assigned | - | - | `admin:ride:cancel` |
| View a cancellation | Own Ride | Own or former Ride | Own Operator | `DRIVER_VIEW` | `admin:cancellation:view` |
| Decide a request, correct a reason | - | - | - | - | `admin:cancellation:review` |
| Lower a fee | - | - | - | - | `admin:cancellation-fee:adjust` |
| Policies | - | - | - | - | `admin:cancellation-policy:manage` |
| Report a no-show | Of the Driver | Of the Customer | - | - | - |
| Review a no-show | - | - | - | - | `admin:no-show:review` |
| Ask for a refund | Own Ride | - | - | - | `admin:refund:initiate` |
| View refunds | Own | - | - | - | `admin:refund:view` |
| Approve, reject a refund | - | - | - | - | `admin:refund:approve`, `admin:refund:reject` |
| Submit a dispute | Fee, no-show, refund | Attribution, no-show, earning | Revenue | - | - |
| Resolve a dispute | - | - | - | - | `admin:refund-dispute:resolve` |

Someone else's Ride or refund answers 404.

## Who sees what

- A description is shown only to the person who wrote it. Internal notes, review reasons, provider
  references and administrator names are shown to administrators only.
- `FRAUD_SUSPECTED` and `COMPLIANCE_REQUIREMENT` are `null` for everyone else, and the Ride says
  "Cancelled by support".
- Drivers and Operators never see the refund of a Customer.
- No-show evidence stores the distance to the pickup point, not the position of the Driver.

## New permission codes

| Code | Tier | Notes |
|---|---|---|
| `admin:cancellation:review` | T2 | |
| `admin:cancellation-fee:adjust` | T2 | Step-up `FINANCIAL_ADJUSTMENT` |
| `admin:cancellation-policy:manage` | T3 | Super Admin only |

## Two administrators

| Action type | Maker | Checker |
|---|---|---|
| `REFUND_APPROVAL` (subject `Refund`) | `admin:refund:initiate`, or the Customer | `admin:refund:approve`; a `SUPER_ADMIN` from `REFUND_SUPER_ADMIN_MIN_AMOUNT` |

The maker can never approve or reject their own request. An administrator cannot decide a cancellation
they asked for. A dispute decision that moves money also needs the permission of that action
(`admin:cancellation-fee:adjust`, `admin:refund:initiate`, `admin:refund:reject` or
`admin:financial-adjustment:create`). Every action is in the audit log.
