# Master End-to-End Architecture & System Workflow

> **Source of truth:** the backend code (`src/`, `prisma/schema/`, `src/queues/`). The parts table
> in section 2 covers Parts 1 to 22 (Part 12 is deferred). The narrative in sections 1 and 3 to 7 and
> 9 was written at Part 13 and has not been re-verified against Parts 14 to 22; use each part's
> workflow file (section 8) for those.

This is the index and end-to-end narrative for the DeliGo Ride-Sharing backend. Each implemented part
has a dedicated workflow file; this document connects them into one lifecycle and is the entry point
for every cross-module concern. Part 12 (IMT external integration) is deferred and has no workflow
file.

---

## 1. Platform Overview

DeliGo is a TVDE (ride-hailing) platform. The backend is a **TypeScript / Express 5** REST API backed
by **PostgreSQL (Prisma ORM 7)** and **Redis (ioredis)**. Long-running work runs on **BullMQ** queues
consumed by a dedicated worker process. File storage is **RustFS (S3-compatible)** for public and
private objects; push notifications go through **Firebase (FCM)**, e-mail through **Nodemailer/Resend**,
and SMS through **BulkGate**.

```text
┌──────────────┐   ┌──────────────┐   ┌──────────────┐   ┌──────────────┐
│  Mobile Apps  │   │ Admin Panel  │   │ Operator/FM  │   │  Support/API │
└──────┬───────┘   └──────┬───────┘   └──────┬───────┘   └──────┬───────┘
       └───────────┬──────┴───────┬───────────┴───────────────┬──┘
                   ▼              ▼                           ▼
            ┌────────────────────────────────────────────────────────┐
            │              Express REST API  (src/app.ts)             │
            │   auth → authorize → validate → controllers → services │
            └───────┬───────────────────────────────────┬────────────┘
                    │                                   │
                    ▼                                   ▼
        ┌───────────────────────┐             ┌──────────────────────┐
        │  PostgreSQL (Prisma)  │             │   Redis (ioredis)     │
        │  domain models, audit │             │  geo + availability + │
        │  history, eligibility │             │  session blacklist    │
        └───────────┬───────────┘             └──────────┬───────────┘
                    │                                    │
                    ▼                                    ▼
        ┌───────────────────────┐             ┌──────────────────────┐
        │  BullMQ worker(s)     │             │  RustFS (S3-compat)   │
        │  ride dispatch, expiry│             │  public / private     │
        │  reminders, referrals │             │  document storage     │
        └───────────────────────┘             └──────────────────────┘
```

### Roles

| Role | Meaning |
|---|---|
| `CUSTOMER` | Books and pays for rides. |
| `DRIVER` | Drives vehicles; registers, uploads documents, accepts rides. |
| `TVDE_OPERATOR` | Owns vehicles, Drivers and Fleet Managers; manages its fleet. |
| `FLEET_MANAGER` | Acts on behalf of one Operator within granted permissions. |
| `ADMIN` | Reviews KYC/documents/vehicles, manages eligibility overrides, oversight. |
| `SUPER_ADMIN` | Back-office super-user; satisfies every `ADMIN` route. |

`SUPER_ADMIN` implies `ADMIN` (`src/utils/roles.ts`); authentication is DB-authoritative and
session-aware (`src/middlewares/auth.ts`).

---

## 2. The Implemented Parts at a Glance

| Part | Module(s) | Schema | Purpose |
|---|---|---|---|
| 1 | `src/config/`, `src/middlewares/`, `src/modules/auth/`, `src/utils/` | `users.prisma` | Auth, sessions, portals, RBAC, error handling, storage, Redis/DB. |
| 2 | `src/modules/operator/` | `tvde.prisma` | TVDE Operator onboarding + approval + IMT licence. |
| 3 | `src/modules/operator/` (members), `src/modules/association/` (permissions) | `manager.prisma`, `users.prisma` | Fleet Manager membership + permission grants. |
| 4 | `src/modules/driver/`, `driver-registration/`, `kyc/` | `drivers.prisma`, `driver-registration.prisma` | Driver registration + KYC approval. |
| 5 | `src/modules/driver-document/` | `driver-documents.prisma` | Versioned driver documents + verification. |
| 6 | `src/modules/association/` | `assignments.prisma`, `association-contracts.prisma` | Driver–Operator association + contracts. |
| 7 | `src/modules/vehicle/` | `tvde.prisma` | Vehicle + vehicle-document management. |
| 8 | `src/modules/assignment/` | `assignments.prisma` | Driver–Vehicle assignment + history. |
| 9 | `src/modules/eligibility/`, `src/modules/driver/eligibility.service.ts` | `eligibility.prisma` | Centralized driver eligibility engine. |
| 10 | `src/modules/dispatch/` | `eligibility.prisma` (audit) | Eligibility → dispatch + Redis enforcement. |
| 11 | `src/modules/expiry-reminder/`, `notification/`, `src/queues/` | `expiry-reminders.prisma`, `notifications.prisma` | Notifications + expiry monitoring. |
| 13 | `src/modules/ride/` | `rides.prisma`, `audit.prisma` | Ride lifecycle, assignment, arrival/start, completion, cancellation, role APIs. |
| 14 | `src/modules/dispatch/` | `dispatch.prisma` | Ride matching, offers, reservations, atomic assignment. |
| 15 | `src/modules/location/` | `location.prisma` | Driver GPS ingestion, live tracking, geofence, history. |
| 16 | `src/modules/pricing/` | `pricing.prisma` | Pricing configurations, fare quotes, final fare, adjustments. |
| 17 | `src/modules/payment/` | `payment.prisma` | Payments, gateway adapters, webhooks, refunds, reconciliation. |
| 18 | `src/modules/wallet/` | `wallet.prisma` | Customer wallet and the double-entry ledger. |
| 19 | `src/modules/earning/`, `payout/` | `driver-earnings.prisma` | Driver earnings, payable balance and payouts. |
| 20 | `src/modules/operator-finance/` | `operator-finance.prisma` | Operator agreements, revenue, payable and settlements. |
| 21 | `src/modules/cancellation-refund/` | `cancellation-refund.prisma` | Cancellation policies, fees, no-shows, refunds and disputes. |
| 22 | `src/infrastructure/`, `infra/` | `error-log.prisma` | Health, logs, metrics, traces, provider calls, jobs, containers, CI/CD, backups. |

---

## 3. End-to-End Lifecycle Flow

```mermaid
flowchart TD
    A[Platform setup] --> B[Operator + Fleet Manager onboarding]
    B --> C[Driver registration + KYC / documents]
    C --> D[Driver-Operator association + contract]
    D --> E[Vehicle registration + vehicle documents]
    E --> F[Driver-Vehicle assignment]
    F --> G[Centralized Driver Eligibility]
    G --> H[Go online / dispatch]
    H --> I[Ride lifecycle]
    G --> J[Expiry monitoring]
    J --> G
    G --> K[Notifications]
    I --> L[Ride close -> resume availability]
    L --> G

    subgraph Part 9/10 [Eligibility & Dispatch]
      G
      H
    end

    subgraph Part 13 [Ride Management]
      I
      L
    end

    subgraph Part 11 [Notifications & Expiry]
      J
      K
    end
```

1. **Setup (Part 1)** — bootstrap DB schema, Redis, object storage, JWT secrets, Super Admin seed.
2. **Operator onboarding (Part 2)** — Operator submits business, location, bank and licence documents;
   Admin reviews and approves; the IMT licence dates drive later eligibility.
3. **Fleet Manager (Part 3)** — an Operator owner invites/grant members and sets per-member permissions.
4. **Driver registration (Part 4)** — Driver signs up, completes registration, submits KYC; Admin reviews.
5. **Driver documents (Part 5)** — versioned, private driver documents with independent verification.
6. **Association (Part 6)** — Operator/Fleet-Manager invite, or Driver requests; consent + contract +
   Operator confirmation ⇒ `ACTIVE`.
7. **Vehicle (Part 7)** — Operator/Fleet-Manager registers vehicles and uploads documents; Admin verifies
   and approves.
8. **Assignment (Part 8)** — Operator/Fleet-Manager assigns an approved, compliant vehicle to an
   associated, compliant Driver ⇒ `ACTIVE`.
9. **Eligibility (Part 9)** — the centralized service computes the verdict from account, registration,
   documents, qualifications, Operator, contract, vehicle and assignment, and stores it + history + audit.
10. **Dispatch (Part 10)** — go-online, search, ride request and acceptance all re-check the centralized
    verdict; Redis is synced and stale records removed.
11. **Expiry & notifications (Part 11)** — BullMQ reconciler scans document/licence/contract expiry and
    sends push/e-mail reminders; in-app notifications are produced by every module.
12. **Ride Management (Part 13)** — the customer books, Dispatch assigns, the Driver arrives/starts/
    completes, and every actor cancels within stage rules. Every transition is guarded, audited and
    published through the ride outbox; completion and payment settlement stay separate.
    Rides are prepaid-only: dispatch starts after payment, and a paid ride that ends without a trip is
    refunded automatically.

---

## 4. Role-by-Role Interaction Flows

### 4.1 Customer

```
sign-in (code/social/password) → search/estimate ride → request ride → track → review/rate → pay
```

### 4.2 Driver

```
sign-up → register → upload KYC/documents → accept operator invitation → get vehicle assigned →
become ELIGIBLE → go online → accept ride → complete ride → (repeat)
```

### 4.3 TVDE Operator

```
sign-up → onboarding → (approved) → grant fleet-manager permissions → invite/approve drivers →
register/approve vehicles → assign drivers → monitor eligibility
```

### 4.4 Fleet Manager

```
invited by operator → granted permissions → manage associations / vehicles / assignments / eligibility
within the operator scope and permissions
```

### 4.5 Admin / Super Admin

```
review operator onboarding → review driver KYC/documents → review vehicles → manage eligibility
overrides → force-suspend/terminate associations → read-only assignment oversight → broadcasts
```

---

## 5. Cross-Module Event / Hook Triggers

The eligibility engine is the hub. Every relevant upstream mutation calls back into
`EligibilityService.observe*`, which recomputes the verdict, appends history, upserts the cache, and
(Part 10) synchronizes Redis + dispatch audit.

| Trigger (`EligibilityTrigger`) | Raised from |
|---|---|
| `AVAILABILITY_REQUEST` | go-online / go-offline (`setAvailability`) |
| `DISPATCH_DISCOVERY` | ride search / `filterEligible` |
| `SCHEDULED_DISPATCH` | scheduled ride dispatch |
| `RIDE_ACCEPTANCE` / `RIDE_CLOSED` | ride lifecycle |
| `MANUAL_CHECK` | admin/operator recheck, list |
| `KYC_REVIEW` | KYC approval/rejection |
| `DOCUMENT_REVIEW` | driver/vehicle document verification |
| `ASSOCIATION_CHANGE` | association lifecycle |
| `OPERATOR_CHANGE` | operator approval/suspension/licence |
| `VEHICLE_CHANGE` | vehicle approval/suspension/deactivation |
| `ASSIGNMENT_CHANGE` | assignment create/change/suspend/terminate |
| `OVERRIDE_CHANGE` | eligibility override create/revoke/expire |
| `USER_STATUS_CHANGE` | account suspend/activate |
| `REGISTRATION_CHANGE` | driver registration |
| `CONTRACT_CHANGE` | contract create/update/expiry |
| `DISPATCH_CHECK` | final pre-dispatch validation |

---

## 6. State Machine Summary

| Entity | States |
|---|---|
| User account | `ACTIVE`, `SUSPENDED`, `DELETED` (blocked variants via `accountStatus`) |
| Operator | `DRAFT → SUBMITTED → UNDER_REVIEW → APPROVED` · `REJECTED`, `SUSPENDED`, `DEACTIVATED` |
| Driver registration | `DRAFT → SUBMITTED → UNDER_REVIEW → APPROVED` · `REJECTED` |
| Document verification | `SUBMITTED → UNDER_REVIEW → VERIFIED` · `REJECTED`, `RESUBMISSION_REQUIRED`, `EXPIRED`, `SUPERSEDED` |
| Driver-Operator association | `INVITED → PENDING_ACCEPTANCE → ACTIVE` · `PENDING_REVIEW`, `REJECTED`, `SUSPENDED`, `TERMINATION_REQUESTED`, `TERMINATED` |
| Contract | `NOT_PROVIDED → DRAFT → PENDING_SIGNATURE → SIGNED/ACTIVE` · `EXPIRED`, `TERMINATED` |
| Vehicle | `PENDING_REVIEW → APPROVED` · `DRAFT`, `REJECTED`, `EXPIRED`, `SUSPENDED`, `DEACTIVATED` |
| Driver-Vehicle assignment | `ACTIVE` · `SUSPENDED`, `TERMINATED`, `REPLACED` (legacy `PENDING`) |
| Driver eligibility | `NOT_ELIGIBLE`, `ELIGIBILITY_REVIEW`, `ELIGIBLE`, `TEMPORARILY_BLOCKED` |
| Ride | `PENDING → ACCEPTED → DRIVER_ARRIVED → IN_PROGRESS → COMPLETED` · `CANCELLED` (+ `EMERGENCY`, etc.) |

---

## 7. Redis Key Space & Background Jobs

### Redis

| Key / prefix | Purpose |
|---|---|
| `active_drivers` | geo set of driver locations (`GEOADD` / `GEOSEARCH`), TTL 300s |
| `dispatch:driver:available:{userId}` | explicit availability flag, TTL 300s |
| `blacklist:token:{jti}` | revoked access-token blacklist |
| `bull:*` | BullMQ job queues (ride, expiry-reminder-*, referral-sweep) |

### Background jobs / cron

| Queue | Schedule | Purpose |
|---|---|---|
| ride queue (`ride.worker.ts`) | on demand | scheduled/instant ride dispatch |
| `expiry-reminder-reconcile` | every 15 min (`*/15 * * * *`) | scan expiry candidates, write ledger, enqueue deliveries |
| `expiry-reminder-delivery` | per ledger row | send push/e-mail reminder (rate-limited, retried via ledger) |
| `vehicle-expiry` sweep | scheduled | mark vehicles EXPIRED when compliance evidence lapses |
| `referral-sweep` | scheduled | reward referral milestones |

---

## 8. Document Index

| File | Covers |
|---|---|
| [01 — Basic Backend Setup](./01-part-1-basic-backend-setup-workflow.md) | Auth, sessions, portals, RBAC, core infra, errors, storage, Redis/DB. |
| [02 — TVDE Operator Management](./02-part-2-tvde-operator-management-workflow.md) | Operator onboarding + approval. |
| [03 — Fleet Manager Management](./03-part-3-fleet-manager-management-workflow.md) | Membership + permissions. |
| [04 — Driver Registration](./04-part-4-driver-registration-workflow.md) | Driver signup + KYC approval. |
| [05 — Driver Document Management](./05-part-5-driver-document-management-workflow.md) | Versioned private documents. |
| [06 — Driver-Operator Association](./06-part-6-driver-operator-association-workflow.md) | Association + contracts. |
| [07 — Vehicle Management](./07-part-7-vehicle-management-workflow.md) | Vehicle + documents. |
| [08 — Driver-Vehicle Assignment](./08-part-8-driver-vehicle-assignment-workflow.md) | Assignment + history. |
| [09 — Driver Eligibility](./09-part-9-driver-eligibility-workflow.md) | Central eligibility engine. |
| [10 — Dispatch Integration](./10-part-10-dispatch-integration-workflow.md) | Eligibility → dispatch + Redis. |
| [11 - Notifications & Expiry Monitoring](./11-part-11-notifications-and-expiry-monitoring-workflow.md) | Notifications + expiry reminders. |
| [13 - Ride Management](./13-part-13-ride-management-workflow.md) | Creation, lifecycle, assignment, arrival/start, completion, cancellation, role APIs. |
| [14 - Ride Matching & Dispatch](./14-part-14-ride-matching-dispatch-workflow.md) | GEO discovery, durable offers, reservations, atomic assignment, reassignment, cancellation sync, recovery. |
| [15 - Real-Time Location Tracking](./15-part-15-real-time-location-tracking-workflow.md) | GPS ingestion, tracking sessions, geofence, monitoring. |
| [16 - Fare Calculation & Pricing](./16-part-16-fare-calculation-pricing-workflow.md) | Quotes, final fare, adjustments, events, maintenance. |
| [17 - Payment Management](./17-part-17-payment-management-workflow.md) | Payment lifecycle, Stripe provider adapter (PaymentIntents/Checkout/refunds/signed webhooks), auth/capture, webhooks, refunds, reconciliation, maintenance. |
| [18 - Wallet & Transaction Management](./18-part-18-wallet-and-transaction-management-workflow.md) | Wallet, top-up, wallet and split payment, double-entry ledger, adjustments, reconciliation. |
| [19 - Driver Earnings & Payouts](./19-part-19-driver-earnings-and-payouts-workflow.md) | Earning policies, one earning per Ride, holds and adjustments, payout reservation, approval, transfer and reconciliation. |
| [20 - Operator Revenue & Settlement](./20-part-20-operator-revenue-and-settlement-workflow.md) | Commercial agreements, one revenue per Ride, holds and adjustments, settlement reservation, approval, transfer and reconciliation. |
| [21 - Cancellation & Refund Management](./21-part-21-cancellation-and-refund-management-workflow.md) | Reasons, policies and fees, automatic settlement, refund approval and recovery, no-shows, disputes. |
| [22 - System Architecture & Infrastructure](./22-part-22-system-architecture-and-infrastructure-workflow.md) | Path of a request and a job, circuit breaker, dead letter, health, shutdown. |

---

## 9. Consistency Rules (cross-cutting)

1. **Redis is never the authority.** The database decides eligibility; Redis only proposes candidates.
2. **Every lifecycle transition writes an append-only history/audit row in the same transaction.**
3. **Eligibility is computed, never manually edited.** `DriverEligibility` is a cache.
4. **Blocking new dispatch never cancels an ongoing ride.**
5. **A committed business action is never rolled back by a failed eligibility/notification hook**
   (all such hooks are best-effort and logged).
6. **RBAC is enforced twice:** route-level `authorize(...)` and service-level operator-scope/permission
   checks (Fleet Managers are bound to their Operator).
