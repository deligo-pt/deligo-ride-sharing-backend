# 01 - Audit & Decisions

The audit below was made read-only, before any code was written.

## Audit report (spec §29.1)

### Already implemented and reused

| What | Where |
|---|---|
| Final fare and its components (Part 16) | `RideFare`, `src/modules/pricing/` |
| Customer payment, refunds, disputes (Part 17) | `Payment`, `PaymentRefund`, `src/modules/payment/` |
| Double-entry ledger with `OPERATOR_PAYABLE` and `PLATFORM_REVENUE` (Part 18) | `LedgerService.postJournal`, `src/modules/wallet/ledger.service.ts` |
| Driver earnings and payouts (Part 19) | `DriverEarning`, `src/modules/earning/`, `src/modules/payout/` |
| Transactional outbox and event bus | `src/modules/events/` |
| Two-administrator approval (ADR-006), with the reserved types `SETTLEMENT_APPROVAL`, `OPERATOR_FINANCIAL_ADJUSTMENT` and `FINANCIAL_HOLD_RELEASE` | `src/modules/approvals/` |
| Audit log, administrator permission catalogue, Operator scope, bank account encryption, notifications, BullMQ maintenance pattern | `src/modules/admin/`, `src/middlewares/operatorScope.ts`, `src/modules/notification/`, `src/queues/` |

### Other findings

| Class | Finding |
|---|---|
| Partially implemented | `GET /finances` is a legacy total of Rides per Operator. It is not Operator revenue and stays unchanged |
| Partially implemented | `TvdeOperator.iban` and `accountHolderName` are plain onboarding fields. They are not verified, so they are not imported as settlement accounts |
| Missing | Agreements, revenue, payable records per Operator, settlement configuration, settlements, holds, adjustments, chargeback cases, settlement accounts, reconciliation, reports, and their APIs and jobs |
| Needs modification | The approval registry allowed one module per action type; `FINANCIAL_HOLD_RELEASE` is now shared by Parts 19 and 20, told apart by subject |
| Conflict or duplication | None. A stored Operator balance would duplicate the ledger (ADR-013), so none was created |
| Blocked by business decision | See the table below |
| Blocked by accounting or legal decision | Recognition, VAT, invoicing and chart of accounts: see the table below |

### Risks

- **Schema migration.** One additive migration. No existing column changes, no data is rewritten.
- **Data integrity.** Repeated and late events, and an agreement changed after a Ride. Handled by one
  revenue record per Ride, immutable snapshots, and agreements that are never retroactive.
- **Financial consistency.** Paying twice or paying the same money in two settlements. Handled by a
  lock per Operator, one open settlement per Operator, atomic reservations, one provider key per
  settlement, and an uncertain result that is never treated as a failure.

### Sequence

Schema, agreements and calculation, revenue life cycle and ledger, refunds, chargebacks and holds,
accounts and settlements, provider, schedule, reconciliation and jobs, APIs.

## Open business decisions (spec §30)

Nothing here was decided in code. Each default is the safe one.

| Decision | Setting | Default |
|---|---|---|
| Relationship, agent or principal, who owns the fare (1-3) | `OPERATOR_REVENUE_ENABLED`, `OPERATOR_PAYABLE_RECOGNITION` | `false`, `UNCONFIRMED`: nothing is calculated, posted or owed |
| Who invoices whom (4, 5) | - | Not modelled. No invoice is created |
| Who pays the Driver (6) | `DRIVER_PAYOUT_RESPONSIBILITY` (Part 19) | `UNCONFIRMED` |
| Platform percentage or fee, individual agreements, formula (7-9) | Agreements (data) | None is seeded. A Ride without an agreement gives an `AGREEMENT_NOT_FOUND` issue |
| Recognition point (10) | `OPERATOR_PAYABLE_RECOGNITION` | `UNCONFIRMED`. `ON_CONFIRMATION` posts the payable once the payment is collected |
| When revenue becomes payable (11) | `OPERATOR_REVENUE_AVAILABILITY_ENABLED`, `..._DELAY_HOURS` | `false`, `0` |
| Frequency, minimum (12, 14) | Settlement configuration per Operator (data) | None: no settlement is possible without one |
| Automatic or manual (13) | `OPERATOR_SETTLEMENT_AUTOMATIC_ENABLED`, `OPERATOR_SETTLEMENT_APPROVAL_MODE` | `false`, `ADMIN` |
| Provider (15, 16) | `OPERATOR_SETTLEMENT_PROVIDER` | `NONE`. Only a local mock exists |
| Refunds and chargebacks (17) | `OPERATOR_REFUND_ADJUSTMENT_ENABLED`, `OPERATOR_CHARGEBACK_ADJUSTMENT_ENABLED` | `false`: the revenue is held and a person decides |
| Disputed Rides (18) | - | The revenue is held while Part 17 reports a dispute |
| Driver earnings in Operator reports (19) | - | Shown as their own column. Subtracted only when the agreement says so |
| Suspended or inactive Operator (20) | `OPERATOR_SETTLEMENT_INACTIVE_OPERATOR_ENABLED` | `false`: not settled, but still owed and visible |
| VAT, invoicing, chart of accounts (21, 28) | - | Not decided. Only the payable is posted; reports state no tax or accounting treatment |
| Delivery or service charges (22) | `eligibleFareComponents` of an agreement | Only the listed fare components count |
| Driver changes Operator (23) | - | Revenue stays with the Operator of the Ride |
| Reports for Operators (24) | - | Everything of §22 in one report |
| Holds and exceptional releases (25) | - | An administrator places a hold; two administrators release it |
| Thresholds and separation of duties (26) | `..._AUTO_APPROVAL_MAX_AMOUNT`, `..._SUPER_ADMIN_MIN_AMOUNT` | `0`, `0`: every settlement needs two administrators |
| Provider fees (27) | - | Not modelled |

Also off by default: `OPERATOR_SETTLEMENTS_ENABLED`, `OPERATOR_SETTLEMENT_SELF_SERVICE_ENABLED` and
`OPERATOR_SETTLEMENT_PARTIAL_ENABLED`.

## Additions to the endpoint list of the spec

§21 lists no route for actions that other sections require. These were added:

| Route | Needed by |
|---|---|
| `/admin/operator-agreements` and its actions | §5: agreements must be created, versioned, approved, suspended and terminated |
| `PUT /admin/operators/:operatorId/finance/settlement-configuration` | §10: the configuration must be set by someone |
| `POST /admin/operator-settlement-destinations/:destinationId/{verify,reject,suspend}` | §15: an account must be verified before it is used |

## Known gaps

- The platform is prepaid-only. A cash Ride gets no Operator revenue.
- Part 21 is not built. Refunds are read from Part 17's `payment.refund.succeeded`.
- Part 17 only reports that a payment is disputed. The later chargeback stages of §18.2 are
  implemented as an internal service call that no publisher uses yet.
- `fare.adjusted` is not in the list of consumed events, so a fare changed after completion does not
  change the revenue. An administrator corrects it with an adjustment.
- There is no route that forces an uncertain settlement to an outcome. It waits for the provider.
- No real provider is approved. A new one is added to `settlement.gateway.registry.ts`.
