# Part 16 – Fare Calculation & Pricing System

Backend documentation for Part 16: versioned pricing configuration, persisted FareQuote estimates,
authoritative final fare calculation with immutable pricing snapshots, waiting/additional charges,
surge policy, discounts via existing Promotion validation, authorized fare adjustments, financial
events, maintenance jobs, monitoring and tests.

Part 16 is the single fare calculation authority. Part 13 owns Ride lifecycle and completion,
Part 14 owns matching/dispatch, Part 15 owns GPS/tracking and verified trip data, Payment Management
processes payments, and Driver Earnings / Operator Settlement remain separate financial processes.
`customerId` means `CustomerProfile.id` (ADR-001); `driverId` means `DriverProfile.id` (ADR-002).
`PricingConfig → FareQuote → Ride` ordering and `ride.completed → fare.final.calculated` follow
ADR-010 and ADR-004.

| Document | Contents |
|---|---|
| [01 - Database Schema](./01-DATABASE-SCHEMA.md) | Prisma pricing models/enums, constraints, immutability triggers and migration |
| [02 - Configuration & Seed](./02-CONFIGURATION-AND-SEED.md) | Global Settings `pricing.*` / `location.trip_data.*`, env defaults, baseline migration |
| [03 - API Endpoints](./03-API-ENDPOINTS.md) | Admin pricing configs/history/monitoring, customer estimate/quotes, Ride fare read, fare adjustments |
| [04 - Workflows](./04-WORKFLOWS.md) | Config versioning/activation, estimate/quote, final fare, discounts, adjustments, recovery/reconciliation |
| [05 - Roles & Permissions](./05-ROLES-AND-PERMISSIONS.md) | Role matrix, resource ownership, Admin permission codes, step-up, Maker-Checker and audit |
| [06 - Errors](./06-ERRORS.md) | Part 16 error codes and HTTP statuses |
| [07 - Testing](./07-TESTING.md) | `test:part16`, affected suites, local isolated infrastructure rules |
| [08 - Validation](./08-VALIDATION.md) | Configuration, estimate, quote, completion hint, adjustment validation |
| [09 - Postman](./09-POSTMAN.md) | Folder, environment variables and requests |
| [10 - What I Did](./10-WHAT-I-DID.md) | Delivered scope, reconciliation decisions and boundaries |

## Quick summary

- **Single engine:** `src/modules/pricing/pricing.calculator.ts` + `pricing.service.ts`; the old
  `src/modules/ride/pricing.service.ts` is a compatibility facade only.
- **Safe money:** `Prisma.Decimal`, half-up rounding, component-level rounding, calculation version
  `16.1`, full immutable snapshot on quotes and final fares.
- **Configuration:** DRAFT → Maker-Checker (`PRICING_CONFIG_ACTIVATION`) → ACTIVE/SCHEDULED; active
  configs are immutable, material changes create a new version; activation is audited and never
  rewrites existing quotes/fares.
- **Quotes:** `POST /pricing/estimate` persists `FareQuote` + `fare.quote.created`; ownership is
  enforced by `CustomerProfile.id`; quotes expire through job + lazy checks and are consumed once by
  Ride creation.
- **Final fare:** triggered by Part 13 completion transaction, uses Part 15 verified GPS history
  (or approved routing fallback / manual review), Ride timestamps for duration, separate waiting
  charge, configuration-driven booking/additional charges/tax policy, accepted quote discounts and
  disclosed surge only. Idempotency check happens before input resolution.
- **Operations:** quote expiry, scheduled config activation, fare recovery, adjustment event repair
  and reconciliation jobs; admin monitoring snapshot; `pricing.fare.adjusted` and
  `pricing.config.*` admin audit entries.
