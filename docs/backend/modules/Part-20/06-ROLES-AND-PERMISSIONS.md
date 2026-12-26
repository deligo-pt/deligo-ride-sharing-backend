# 06 - Roles & Permissions

| Action | Operator | Fleet Manager | Administrator |
|---|---|---|---|
| View revenue, summary, reports | Own Operator | `OPERATOR_FINANCE_VIEW` | `admin:operator-finance:view` |
| View settlements | Own Operator | `OPERATOR_SETTLEMENT_VIEW` | `admin:settlement:view` |
| Request or cancel a settlement | When enabled | - | - |
| Approve, reject, retry a settlement | - | - | `admin:settlement:approve`, `:reject`, `:retry` |
| Manage settlement accounts | Own | - | Verify, reject, suspend |
| Settlement configuration | - | - | `admin:settlement-config:manage` |
| Agreements | See the terms on a revenue | - | `admin:operator-agreement:manage` |
| Holds | See active ones | - | `admin:operator-hold:create`, `:release` |
| Adjustments | See applied ones | - | `admin:financial-adjustment:create` |

Drivers and Customers have no access. Another Operator's record answers 404, and another Operator's id
in the request answers 403 `RBAC_RESOURCE_FORBIDDEN`. A suspended Operator can still read its finances.
Account numbers are masked for everyone.

## Two administrators

| Action type | Maker | Checker |
|---|---|---|
| `OPERATOR_AGREEMENT_APPROVAL` | `admin:operator-agreement:manage` | `admin:operator-agreement:approve` |
| `SETTLEMENT_APPROVAL` | `admin:settlement:approve` | `admin:settlement:approve` |
| `FINANCIAL_HOLD_RELEASE` | `admin:operator-hold:release` | `admin:operator-hold:release` |
| `OPERATOR_FINANCIAL_ADJUSTMENT` | `admin:financial-adjustment:create` | `admin:financial-adjustment:approve` |

The maker can never approve their own request. New permission codes: `admin:settlement-config:manage`,
`admin:settlement-destination:verify`, `admin:operator-agreement:manage`,
`admin:operator-agreement:approve`. Every action is in the audit log. A refused financial write is
reported to the administrators, at most once per user and hour.
