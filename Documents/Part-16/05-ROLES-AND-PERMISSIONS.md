# 05 – Roles & Permissions

## Role access matrix

| Capability | CUSTOMER | DRIVER | TVDE_OPERATOR | FLEET_MANAGER | ADMIN | SUPER_ADMIN |
|---|---|---|---|---|---|---|
| Request estimate/create own quote | Own only | — | — | — | — | — |
| Read quote | Own only (others 404) | — | — | — | — | — |
| Accept quote | Own only | — | — | — | — | — |
| Read Ride fare | Own Ride | Assigned Ride | Own Operator's Rides | Operator membership + `DRIVER_VIEW` | `admin:ride:view` | Yes |
| Read pricing configs/history/monitoring | — | — | — | — | `admin:pricing-config:view` | Yes |
| Create/update/deactivate config | — | — | — | — | `admin:pricing-config:manage` | Yes |
| Activate config | — | — | — | — | `admin:pricing-config:approve` + Maker-Checker | Yes |
| Create fare adjustment | — | — | — | — | `admin:fare-adjustment:create` + step-up | Yes |

## Admin permissions, step-up and Maker-Checker

- `admin:pricing-config:manage` (T3): step-up `GLOBAL_PRICING_CONFIG_CHANGE`, reason required,
  audited.
- `admin:pricing-config:approve` (T3): step-up `GLOBAL_PRICING_CONFIG_CHANGE`, Maker-Checker
  `PRICING_CONFIG_ACTIVATION`; self-approval refused by the shared approval engine. Approval route
  accepts checker rule `admin:pricing-config:approve`.
- `admin:fare-adjustment:create` (T2): step-up `FINANCIAL_ADJUSTMENT`, reason required, audited.
- Resource ownership uses `CustomerProfile.id` (ADR-001) and `DriverProfile.id` (ADR-002); Operator
  and Fleet Manager scoping reuses `resolveRideOperator`/`assertOperatorCanViewRide`.
- Customers raise fare-related disputes through the existing Support Ticket module
  (`POST /support/tickets` with `rideId` and a complaint/general type); Part 16 does not create a
  duplicate dispute system. Authorized resolution is recorded as a `FareAdjustment`.

## Audit logging

All admin writes call `AdminAuditService.record` inside the same transaction:
- `pricing.config.created` (CREATE)
- `pricing.config.updated` (UPDATE)
- `pricing.config.activated` / `pricing.config.scheduled` / `pricing.config.deactivated`
  (STATUS_CHANGE)
- `pricing.fare.adjusted` (UPDATE on `FARE_ADJUSTMENT`)

Audit summaries are projected through allow-listed `PRICING_CONFIG`, `RIDE_FARE` and
`FARE_ADJUSTMENT` projections (ids/codes/amounts only, no personal data).
