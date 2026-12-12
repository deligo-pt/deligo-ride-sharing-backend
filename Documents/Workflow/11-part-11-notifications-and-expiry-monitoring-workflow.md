# Part 11 - Notifications & Expiry Monitoring Workflow

> **Part 13 integration:** ride status changes (searching, driver assigned/arriving/arrived, started,
> completed, cancelled, no driver found, expired) are published as ride outbox events and delivered
> through this notification infrastructure. See
> [13 - Ride Management](./13-part-13-ride-management-workflow.md) and Part 13 section 12.


> Derived from `src/modules/notification/*`, `src/modules/expiry-reminder/*`, `src/queues/*`,
> `src/worker.ts`, and `prisma/schema/{notifications,expiry-reminders}.prisma`.

## Purpose & Scope

Two complementary systems: (1) a multi-channel notification service (in-app, WebSocket, FCM push,
SMS, e-mail) used by every module, and (2) an expiry-monitoring subsystem that proactively reminds
Drivers and Operators before documents and licences expire, with a durable ledger, delivery windows,
retries, and idempotent providers.

## Actors & Roles

| Actor | Role |
|---|---|
| `SYSTEM` (worker) | Reconciles expiry candidates, enqueues and delivers reminders. |
| All signed-in roles | Inbox: list/read notifications; register FCM token. |
| `ADMIN` / `SUPER_ADMIN` | Broadcast notifications, test SMS. |

## Step-by-Step Flow — Notifications

```
NotificationService.dispatch({ userId | userIds, type, title, message, data, channels })
  ├ persist in-app Notification row
  ├ emit Socket.io event (WEBSOCKET)
  ├ FCM push (PUSH) with dead-token cleanup
  ├ SMS via BulkGate (SMS)
  └ e-mail via Resend (EMAIL)

GET  /notifications/            → inbox (paged)
PATCH /notifications/read-all   → mark all read
PATCH /notifications/:id/read   → mark one read
POST /notifications/broadcast   → admin broadcast
POST /notifications/test-sms    → admin test SMS
PATCH /users/fcm-token          → register device token
```

## Step-by-Step Flow — Expiry Reminders

```
Reconciler (every 15 min, expiry-reminder-reconcile queue):
  scan sources (driver licence, operator documents, operator IMT licence)
  → evaluate milestones (30/15/7/1/0 days, Lisbon calendar)
  → write/update the ledger (ExpiryReminder + attempts), skipping duplicates
  → enqueue due deliveries (expiry-reminder-delivery, one job per ledger row)

Delivery worker:
  claim ledger row (compare-and-set lease) → revalidate still-due → send push + email
  → record attempt/outcome; retry/backoff via the ledger (respecting 08:00–21:00 Lisbon window)
```

Scheduling is idempotent (fixed job scheduler id; delivery job id = ledger row id). Retries belong to
the ledger (`attempts`, `nextAttemptAt`), not BullMQ, so they survive a Redis loss.

## State Transitions

- **Notification:** unread → read.
- **Expiry ledger:** a reminder row's `status` reflects due/delivered/skipped/failed across attempts;
  sources produce candidates only within `[today, today+30]` (Lisbon).

## Side Effects / Hooks / Redis & Audit

- Notification sends are best-effort and logged; dead FCM tokens are cleared from the user record.
- Expiry reminder content is rendered EN/PT (drivers addressed directly; fleet managers/owners told
  about "a driver" without personal data); e-mail uses the shared EJS layout; provider calls carry
  idempotency keys.
- `VehicleExpiryService` (via the daily `vehicle-expiry` sweep and on-read sync) marks vehicles
  `EXPIRED` when insurance/inspection/registration evidence lapses.

## Failure & Edge-Case Handling

- Missing push token / unverified email → SKIPPED with a specific code; invalid token → cleared.
- Transient provider failures are retryable; permanent ones are not retried.
- A reminder is never sent outside the delivery window; a re-validated state change before send is
  honoured.
- No result/log leaks tokens, addresses, keys or document numbers.

## Key API Endpoints

| Method | Path | Role |
|---|---|---|
| GET | `/api/v1/notifications/` | any |
| PATCH | `/api/v1/notifications/read-all`, `/:id/read` | any |
| POST | `/api/v1/notifications/broadcast`, `/notifications/test-sms` | ADMIN |
| PATCH | `/api/v1/users/fcm-token` | any |

### Background jobs

| Queue | Schedule |
|---|---|
| `expiry-reminder-reconcile` | `*/15 * * * *` |
| `expiry-reminder-delivery` | per ledger row |
| `vehicle-expiry` | `0 2 * * *` Europe/Lisbon |
| `referral-sweep` | scheduled |
| `ride` | on demand |
