# 05 - Roles & Permissions

| Role | Access |
|---|---|
| Customer | Own wallet only: view, balance, history, top-up, wallet payment. Gates `requireCustomerFor('WALLET_VIEW' | 'WALLET_TOP_UP' | 'WALLET_SPEND')` |
| Driver, Operator, Fleet Manager | No Customer wallet; legacy `/wallet/me` only for referral rewards |
| Admin / Super Admin | Only with the permission codes below |

| Code | Used for |
|---|---|
| `admin:wallet:view` | List/view wallets and their transactions |
| `admin:financial-adjustment:create` | Request an adjustment (maker) |
| `admin:financial-adjustment:approve` | Approve an adjustment (checker, declared on `/admin/approvals`) |
| `admin:wallet:status-change` | Change wallet status (Tier 3, step-up `FINANCIAL_ADJUSTMENT`) |
| `admin:wallet-ledger:view` | List ledger journals |
| `admin:wallet-reconciliation:view` | List reconciliation findings |

Admin actions write `AdminAuditLog` entries through the `WALLET` and `WALLET_ADJUSTMENT` projections.
