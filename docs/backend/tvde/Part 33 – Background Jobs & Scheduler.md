# Part 33 – Background Jobs & Scheduler

## 1\. Introduction

The Background Jobs & Scheduler Management module is responsible for executing asynchronous, scheduled, delayed, and recurring operations across the TVDE ride-sharing platform.

Many platform operations should not block API responses or user interactions.

Examples include:

- Sending notifications.
- Processing payment webhooks.
- Monitoring document expiry.
- Processing Driver eligibility updates.
- Expiring Driver reservations.
- Dispatch timeout handling.
- Payment reconciliation.
- Refund status reconciliation.
- Driver payout processing.
- Operator settlement processing.
- Analytics aggregation.
- Report generation.
- Data retention.
- Security monitoring.

The module provides centralized job creation, execution, scheduling, retry, monitoring, and failure recovery.

## 2\. Architecture Principles

The background processing architecture must follow these principles:

1. API requests should not wait for long-running operations.
2. Every job must have a clearly defined responsibility.
3. Jobs must be idempotent where possible.
4. Retry policies must be operation-specific.
5. Financial jobs require additional safeguards.
6. Scheduled tasks must support distributed execution.
7. Duplicate job execution must be expected and controlled.
8. Job failures must be observable.
9. Failed jobs must have a recovery mechanism.
10. Critical business state must remain in authoritative domain databases.
11. Job execution must respect user permissions and business rules.
12. Background processing must not bypass domain services.

## 3\. Recommended Technology Stack

For the initial implementation, the following stack is recommended:

| Component | Technology |
| --- | --- |
| Runtime | Node.js |
| Language | TypeScript |
| Job Queue | BullMQ |
| Queue Storage | Redis |
| Scheduler | BullMQ Job Schedulers or an approved scheduler |
| Database | PostgreSQL |
| ORM | Prisma |
| Logging | Structured JSON logging |
| Monitoring | Prometheus / Grafana or equivalent |
| Error Monitoring | Sentry or equivalent |
| Notifications | Centralized Notification Module |

BullMQ is a suitable initial choice because it supports delayed jobs, recurring jobs, retries, concurrency, and Redis-backed queue processing.

The final implementation should use the scheduler APIs supported by the selected BullMQ version.

## 4\. High-Level Architecture

Recommended logical architecture:

```
                  BUSINESS MODULES
                         |
                         v
                 JOB PRODUCER LAYER
                         |
                         v
                    JOB QUEUE
                       Redis
                         |
              +----------+----------+
              |                     |
              v                     v
         JOB WORKERS            SCHEDULER
              |                     |
              |                     v
              |              SCHEDULED JOBS
              |                     |
              +----------+----------+
                         |
                         v
                  DOMAIN SERVICES
                         |
                         v
                    PostgreSQL
                         |
                         v
                JOB EXECUTION LOGS
                         |
                         v
                 MONITORING SYSTEM
```

### Architecture Rules

- Business modules should create jobs through a centralized queue interface.
- Workers should call the relevant domain services.
- Workers should not duplicate business logic.
- Redis should manage queue execution, not become the authoritative source of business records.
- Critical job state should be traceable.
- Job execution should be recoverable after process restarts.

## 5\. Job Categories

The platform should support the following job categories.

### 5.1 Immediate Jobs

Executed as soon as a worker is available.

Examples:

- Send ride notification.
- Process payment webhook.
- Send OTP.
- Generate a Driver eligibility update.
- Process support ticket notification.

### 5.2 Delayed Jobs

Executed after a specified delay.

Examples:

- Dispatch timeout.
- Driver reservation expiry.
- Delayed reminder.
- Payment status follow-up.
- Scheduled notification.

### 5.3 Recurring Jobs

Executed repeatedly according to a schedule.

Examples:

- Document expiry monitoring.
- Daily analytics aggregation.
- Payment reconciliation.
- Security monitoring.
- Cleanup operations.

### 5.4 Long-Running Jobs

Executed asynchronously because they may take significant time.

Examples:

- Large report generation.
- Bulk notification processing.
- Historical data processing.
- Large data export.
- Data migration.

### 5.5 Critical Business Jobs

Jobs that affect financial or operational correctness.

Examples:

- Payment reconciliation.
- Refund processing.
- Driver payout.
- Operator settlement.
- Ride dispatch timeout.
- Driver reservation cleanup.

These jobs require stricter idempotency, concurrency control, and auditability.

## 6\. Queue Architecture

Queues should be organized by business workload.

Suggested queues:

```
notification-queue
dispatch-queue
payment-queue
refund-queue
earnings-queue
settlement-queue
document-queue
eligibility-queue
analytics-queue
report-queue
maintenance-queue
security-queue
webhook-queue
```

### Queue Separation Benefits

- Independent worker scaling.
- Workload isolation.
- Different retry policies.
- Better monitoring.
- Reduced interference between critical and non-critical operations.

### Important Rule

Do not create a separate queue for every individual job type without a clear operational reason.

Group jobs according to workload, priority, resource consumption, and failure characteristics.

## 7\. Job Naming Convention

Job names should be consistent and descriptive.

Examples:

```
notification.send
notification.retry

dispatch.timeout
dispatch.reservation.expire
dispatch.reassignment.process

payment.webhook.process
payment.reconciliation.run

refund.process
refund.reconciliation.run

driver.document.expiry.check
driver.eligibility.recalculate

vehicle.document.expiry.check

earnings.calculate
payout.process

operator.settlement.process

analytics.aggregate
report.generate

privacy.retention.process
security.activity.scan
```

Job names should be versioned or evolved carefully when their payload contracts change.

**Jobs registered by Phase 4 decisions.** Names use the same `lowercase.dotted` style as the examples above.

| Job | Queue | Source decision |
| --- | --- | --- |
| `admin.approval.expire` | `maintenance-queue` | ADR-006. Replaces `config.change.expire` from Part 25 (Global Settings). Defined in Part 24 (Admin) §10.3 |
| `driver.data.anonymize` | `security-queue` | ADR-009. Part 4 addendum §4A.9 |
| `driver.account.reconcile` | `maintenance-queue` | ADR-009. Part 4 addendum §4A.9 |

Other modules propose further job names (Authentication, Customer, Admin audit jobs). They are not registered here until ISSUE-019 is decided.

## 8\. Job Payload Design

Every job should have a well-defined payload.

Suggested common structure:

```
interface BaseJobPayload {
  jobId: string;
  jobType: string;
  correlationId?: string;
  requestedAt: string;
  sourceModule: string;
  version: number;
}
```

Example:

```
interface SendNotificationJob
  extends BaseJobPayload {
  userId: string;
  notificationId: string;
}
```

### Payload Rules

- Store only required data.
- Prefer entity IDs over large object snapshots.
- Validate payloads before processing.
- Include a payload version.
- Avoid storing sensitive information unnecessarily.
- Do not include passwords, OTP values, or payment credentials.
- Fetch authoritative business data when the job executes.

## 9\. Job Lifecycle

Suggested lifecycle:

```
CREATED
   |
   v
WAITING
   |
   v
PROCESSING
   |
   +------> COMPLETED
   |
   +------> RETRY_WAITING
   |              |
   |              v
   |          PROCESSING
   |
   +------> FAILED
   |
   +------> DEAD_LETTER
   |
   +------> CANCELLED
```

These are logical application-level states. BullMQ's own job states should be mapped consistently rather than duplicated without a reason.

### Status Definitions

- CREATED: Job request has been created.
- WAITING: Job is waiting for execution.
- PROCESSING: Worker is executing the job.
- COMPLETED: Job finished successfully.
- RETRY_WAITING: Job is waiting for another attempt.
- FAILED: Job failed and requires investigation or further handling.
- DEAD_LETTER: Job exhausted automatic recovery.
- CANCELLED: Job was intentionally cancelled.

## 10\. Job Producer Management

Each business module should enqueue jobs through a centralized producer service.

Example:

```
await notificationQueue.add(
  "notification.send",
  {
    jobId,
    jobType: "notification.send",
    userId,
    notificationId,
    sourceModule: "rides",
    requestedAt: new Date().toISOString(),
    version: 1
  },
  {
    jobId: `notification:${notificationId}`,
    attempts: 5,
    backoff: {
      type: "exponential",
      delay: 1000
    }
  }
);
```

This is an illustrative example. Actual queue configuration should follow the selected BullMQ version and project conventions.

### Producer Responsibilities

- Validate job input.
- Select the correct queue.
- Assign a stable job identifier where appropriate.
- Configure retry policy.
- Attach correlation information.
- Avoid duplicate job creation.
- Handle enqueue failures.

### Important Rule

A successful queue submission does not automatically mean the business operation has completed.

## 11\. Worker Architecture

Workers execute queued jobs.

Suggested structure:

```
src/
├── jobs/
│   ├── queues/
│   │   ├── notification.queue.ts
│   │   ├── dispatch.queue.ts
│   │   ├── payment.queue.ts
│   │   └── analytics.queue.ts
│   │
│   ├── workers/
│   │   ├── notification.worker.ts
│   │   ├── dispatch.worker.ts
│   │   ├── payment.worker.ts
│   │   └── analytics.worker.ts
│   │
│   ├── processors/
│   │   ├── notification.processor.ts
│   │   ├── dispatch.processor.ts
│   │   ├── payment.processor.ts
│   │   └── analytics.processor.ts
│   │
│   ├── schedulers/
│   │   ├── document.scheduler.ts
│   │   ├── reconciliation.scheduler.ts
│   │   └── analytics.scheduler.ts
│   │
│   └── job-registry.ts
```

### Worker Responsibilities

- Validate job payload.
- Load required domain data.
- Verify current business state.
- Execute domain service.
- Record execution outcome.
- Handle retryable failures.
- Handle non-retryable failures.
- Emit relevant events.
- Maintain correlation IDs.

Workers must not assume that data remains unchanged between enqueue time and execution time.

## 12\. Idempotency Management

Idempotency is one of the most important requirements.

A job may execute more than once because of:

- Worker crashes.
- Network failures.
- Queue retries.
- Duplicate job submissions.
- Process restarts.
- Delayed acknowledgements.

### Idempotency Rules

- Use stable business operation identifiers.
- Check whether the operation has already completed.
- Use database uniqueness constraints where appropriate.
- Use atomic state transitions.
- Use transactions for related database updates.
- Use provider idempotency keys for external operations where supported.

### Examples

**Notification**

The same notification should not be delivered repeatedly unless a deliberate retry policy permits it.

**Payment**

The same payment operation must not cause multiple charges.

**Refund**

The same refund request must not create multiple refunds.

**Driver Payout**

A payout request must not reserve or transfer the same payable amount twice.

**Operator Settlement**

The same settlement must not be processed multiple times.

## 13\. Retry Management

Jobs should retry only when the error is potentially temporary.

### Retryable Errors

Examples:

- Temporary network failure.
- Database connection interruption.
- Provider timeout.
- HTTP 429 when retry is permitted.
- HTTP 502.
- HTTP 503.
- HTTP 504.

### Non-Retryable Errors

Examples:

- Invalid job payload.
- Missing required entity.
- Business rule rejection.
- Invalid credentials.
- Unsupported operation.
- Permanent validation failure.

### Retry Strategy

Use configurable exponential backoff with jitter where appropriate.

Example:

| Attempt | Illustrative Delay |
| --- | --- |
| 1   | 1 second |
| 2   | 2 seconds |
| 3   | 4 seconds |
| 4   | 8 seconds |
| 5   | 16 seconds |

These values are examples, not mandatory production settings.

### Retry Rules

- Configure attempts per job category.
- Avoid retry storms.
- Respect provider Retry-After headers.
- Do not blindly retry uncertain financial operations.
- Record each failure.
- Alert on repeated critical failures.

## 14\. Dead-Letter Queue

Jobs that exhaust their retry policy should enter a controlled failure-handling process.

### Dead-Letter Responsibilities

- Store failed job reference.
- Record failure reason.
- Record attempt count.
- Preserve correlation ID.
- Support authorized inspection.
- Support controlled reprocessing.
- Prevent automatic infinite retry loops.

### Suggested Dead-Letter Information

- originalJobId
- queueName
- jobType
- payloadReference
- failureReason
- attemptsMade
- failedAt
- lastError
- recoveryStatus

Sensitive payload data should not be copied unnecessarily into failure records.

### Reprocessing Rules

- Validate the current business state.
- Re-check idempotency.
- Require authorization for manual reprocessing.
- Record the Admin performing the action.
- Preserve the original failure history.

## 15\. Scheduled Job Management

The Scheduler should manage recurring and time-based tasks.

### Scheduled Job Categories

- Daily jobs.
- Hourly jobs.
- Weekly jobs.
- Monthly jobs.
- Expiry monitoring.
- Reconciliation.
- Cleanup.
- Reporting.
- Security monitoring.

### Scheduling Requirements

- Use a centralized schedule registry.
- Define schedule ownership.
- Define timezone.
- Prevent duplicate scheduler registration.
- Support schedule versioning.
- Monitor missed executions.
- Support controlled schedule updates.

### Timezone Rules

- Store timestamps in UTC.
- Define the business timezone for calendar-based schedules.
- Handle daylight saving time correctly.
- Do not assume all recurring schedules use UTC.

For Portugal-specific business schedules, the appropriate regional timezone should be configured explicitly, such as Europe/Lisbon, where applicable.

## 16\. Document Expiry Monitoring

The system must monitor Driver, Vehicle, and Operator document expiry.

### Document Categories

- Driver identity documents.
- Driving licence.
- TVDE driver certificate.
- Vehicle registration.
- Vehicle insurance.
- Vehicle inspection.
- Operator licence.

### Monitoring Workflow

1. Scheduler identifies documents approaching expiry.
2. Document records are checked against authoritative status.
3. Notification jobs are created.
4. Expiry events are recorded.
5. Relevant domain modules receive the event.
6. Driver eligibility is recalculated where required.
7. Unauthorized new dispatch is prevented when eligibility rules require it.

### Important Rule

Document expiry monitoring must not directly modify eligibility independently of the centralized Driver Eligibility Management module.

## 17\. Driver Eligibility Recalculation Jobs

Eligibility may need recalculation after:

- Document verification.
- Document expiry.
- Operator association changes.
- Vehicle assignment changes.
- Account status changes.
- Administrative restrictions.
- Other approved eligibility conditions.

### Workflow

1. Source module publishes an event.
2. Eligibility job is created.
3. Worker loads current authoritative data.
4. Eligibility service recalculates status and reason codes.
5. Updated eligibility is persisted.
6. Dispatch-related caches are updated or invalidated.
7. Relevant events and notifications are published.

### Important Rules

- Eligibility must be calculated centrally.
- A job payload must not be treated as the authoritative eligibility state.
- Dispatch must perform a final authoritative eligibility check.
- Redis cleanup must be event-driven and recoverable.
- New ride assignment must not rely only on cached eligibility.

## 18\. Dispatch and Ride Timeout Jobs

Dispatch relies on accurate timeout handling.

Potential jobs:

- Dispatch session timeout.
- Driver offer timeout.
- Driver reservation expiry.
- Ride search expiry.
- Reassignment processing.
- No-driver-found processing.

### Workflow

1. Dispatch session starts.
2. Timeout job is scheduled.
3. Driver accepts, rejects, or times out.
4. Current dispatch state is checked.
5. Timeout operation is executed only if still applicable.
6. Dispatch state is updated atomically.
7. Relevant events are published.

### Important Rules

- A stale timeout job must not cancel a newer dispatch attempt.
- Use dispatch session IDs and attempt IDs.
- Validate current state before execution.
- Prevent double assignment.
- Active rides must be handled separately from new dispatch eligibility restrictions.

## 19\. Payment and Refund Jobs

Financial jobs require strict consistency.

### Payment Jobs

- Payment webhook processing.
- Payment status reconciliation.
- Pending payment monitoring.
- Failed payment investigation.
- Payment expiration.

### Refund Jobs

- Refund submission.
- Refund status reconciliation.
- Failed refund monitoring.
- Refund completion notification.

### Financial Safety Rules

- Use stable operation identifiers.
- Use database transactions.
- Use gateway idempotency where supported.
- Reconcile uncertain provider outcomes before retrying.
- Never assume a network timeout means a payment or refund failed.
- Preserve financial history.
- Do not directly modify wallet balances outside Wallet & Transaction Management.

## 20\. Driver Payout and Operator Settlement Jobs

### Driver Payout Jobs

Potential jobs:

- Payout request processing.
- Payout status reconciliation.
- Failed payout investigation.
- Payout completion notification.

### Operator Settlement Jobs

Potential jobs:

- Settlement preparation.
- Settlement approval reminders.
- Settlement processing.
- Settlement reconciliation.
- Settlement completion notification.

### Important Rules

- Earnings and settlements must be created by their respective domain modules.
- Payout and settlement jobs must verify current approval and payable status.
- Reserve payable amounts atomically.
- Failed operations must use approved release or reversal workflows.
- Never directly edit financial balances.
- Payment provider capabilities must be verified before implementation.

## 21\. Notification Jobs

Part 28 (Notification Management) should use background jobs for asynchronous delivery.

Potential jobs:

- Send email.
- Send SMS.
- Send push notification.
- Retry failed delivery.
- Process provider delivery status.
- Clean invalid device tokens.
- Schedule reminders.

### Notification Rules

- Business modules create notification events.
- Part 28 (Notification Management) owns notification records and preferences.
- Workers handle provider delivery.
- Provider failures must not roll back the original business transaction.
- Transactional and promotional notifications must remain separate.
- Respect user preferences and applicable consent requirements.

## 22\. Analytics and Report Jobs

Analytics workloads should be processed asynchronously.

Potential jobs:

- Hourly KPI aggregation.
- Daily business analytics.
- Monthly financial reporting.
- Driver performance calculation.
- Operator performance calculation.
- Fleet utilization.
- Customer retention.
- Report export generation.

### Important Rules

- Analytics jobs must not overload transactional databases.
- Financial reports must use authoritative financial records.
- Aggregations must be reproducible.
- Track calculation versions.
- Expose the last aggregation timestamp.
- Large exports must use asynchronous processing.

## 23\. Job Concurrency and Distributed Execution

Multiple workers may execute jobs simultaneously.

The architecture must support safe distributed execution.

Requirements:

- Worker concurrency configuration.
- Queue-level concurrency limits.
- Database transactions.
- Unique operation constraints.
- Atomic state transitions.
- Distributed locking where justified.
- Job deduplication where appropriate.

### Important Rules

A Redis lock alone must not guarantee financial correctness.

Use database constraints and transactional state changes for critical business operations.

## 24\. Job Priority Management

Jobs may have different operational priorities.

Suggested categories:

- CRITICAL
- HIGH
- NORMAL
- LOW

Examples:

**CRITICAL**

- Payment webhook processing.
- Critical dispatch timeout.
- Financial reconciliation alerts.

**HIGH**

- Ride status notifications.
- Driver eligibility updates.
- Refund processing.

**NORMAL**

- Document expiry reminders.
- Standard notifications.
- Operational reports.

**LOW**

- Historical analytics.
- Non-urgent cleanup.
- Bulk exports.

Priority should be implemented through an explicit queue and worker strategy, not assumed to be a universal BullMQ feature with identical behavior across configurations.

## 25\. Job Monitoring Dashboard

Admin and Super Admin users should have controlled visibility into job operations.

### Dashboard Metrics

- Total waiting jobs.
- Active jobs.
- Completed jobs.
- Failed jobs.
- Delayed jobs.
- Dead-letter jobs.
- Average processing time.
- Retry count.
- Queue backlog.
- Worker availability.

### Job Inspection

Authorized Admin users may:

- View job details.
- View job execution history.
- View failure reasons.
- View retry attempts.
- View queue status.
- Trigger approved reprocessing.
- Cancel eligible jobs.

### Security Rules

- Job inspection must respect permissions.
- Sensitive payloads must be redacted.
- Financial job reprocessing must require additional controls.
- Manual reprocessing must generate audit logs.

## 26\. Suggested Data Models

### 26.1 JobExecutionLog

Suggested fields:

- jobId
- queueName
- jobType
- status
- attemptsMade
- startedAt
- completedAt
- durationMs
- errorCode
- errorMessage
- correlationId
- createdAt

### 26.2 ScheduledJobDefinition

Suggested fields:

- jobName
- queueName
- scheduleExpression
- timezone
- payloadVersion
- isActive
- lastExecutedAt
- nextExecutionAt
- createdAt
- updatedAt

### 26.3 DeadLetterJob

Suggested fields:

- originalJobId
- queueName
- jobType
- payloadReference
- failureReason
- attemptsMade
- recoveryStatus
- failedAt
- reprocessedAt
- reprocessedBy

### 26.4 JobExecutionAttempt

Suggested fields:

- jobId
- attemptNumber
- executionStatus
- startedAt
- completedAt
- errorCode
- errorMessage

### 26.5 JobScheduleExecution

Suggested fields:

- scheduleId
- scheduledFor
- executionStatus
- actualExecutionAt
- jobId
- errorMessage

### Important Design Note

BullMQ already maintains queue and job state in Redis.

The PostgreSQL models above should be used selectively for business-critical auditability, scheduler history, and operational reporting.

Do not duplicate every queue record in PostgreSQL without a clear retention and consistency strategy.

## 27\. API Endpoints

### Job Monitoring

- GET /admin/jobs/overview
- GET /admin/jobs/queues
- GET /admin/jobs
- GET /admin/jobs/:jobId
- GET /admin/jobs/:jobId/attempts

### Failed Jobs

- GET /admin/jobs/failed
- GET /admin/jobs/dead-letter
- POST /admin/jobs/:jobId/reprocess
- POST /admin/jobs/:jobId/cancel

### Scheduler Management

- GET /admin/schedulers
- GET /admin/schedulers/:scheduleId
- POST /admin/schedulers
- PATCH /admin/schedulers/:scheduleId
- POST /admin/schedulers/:scheduleId/activate
- POST /admin/schedulers/:scheduleId/deactivate

### Queue Management

- GET /admin/queues
- GET /admin/queues/:queueName
- POST /admin/queues/:queueName/pause
- POST /admin/queues/:queueName/resume

All administrative endpoints must validate permissions and resource scope.

Dangerous operations such as clearing queues should be restricted to a separate, highly controlled operational workflow.

## 28\. Background Job Folder Structure

Suggested project structure:

```
src/
├── infrastructure/
│   └── queue/
│       ├── queue.manager.ts
│       ├── queue.config.ts
│       ├── queue.types.ts
│       └── queue.registry.ts
│
├── jobs/
│   ├── producers/
│   ├── workers/
│   ├── processors/
│   ├── schedulers/
│   ├── events/
│   ├── monitoring/
│   ├── dead-letter/
│   ├── definitions/
│   └── job-registry.ts
│
└── modules/
    ├── rides/
    ├── dispatch/
    ├── payments/
    ├── refunds/
    ├── notifications/
    └── analytics/
```

Each domain module should own its job payload definitions and processing responsibilities where appropriate.

The central queue infrastructure should provide execution mechanics, not business-specific rules.

## 29\. Testing Requirements

### Producer Tests

- Valid job creation.
- Invalid payload rejection.
- Duplicate job prevention.
- Queue unavailable behavior.
- Correlation ID propagation.

### Worker Tests

- Successful execution.
- Invalid payload handling.
- Missing entity handling.
- Business rule rejection.
- Worker crash recovery.
- Graceful shutdown.

### Retry Tests

- Retryable error.
- Non-retryable error.
- Exponential backoff.
- Maximum attempts.
- Retry exhaustion.

### Idempotency Tests

- Duplicate notification job.
- Duplicate payment job.
- Duplicate refund job.
- Duplicate payout job.
- Duplicate settlement job.

### Scheduler Tests

- Correct schedule registration.
- Duplicate scheduler prevention.
- Timezone handling.
- Daylight saving transitions.
- Missed execution recovery.
- Schedule deactivation.

### Dispatch Tests

- Dispatch timeout.
- Stale timeout job.
- Driver reservation expiry.
- Duplicate acceptance.
- Reassignment processing.

### Financial Tests

- Payment reconciliation.
- Unknown payment outcome.
- Refund retry protection.
- Payout reservation.
- Settlement processing.
- Financial state consistency.

### Dead-Letter Tests

- Retry exhaustion.
- Dead-letter recording.
- Manual reprocessing.
- Duplicate reprocessing prevention.
- Audit logging.

### Load and Reliability Tests

- High queue volume.
- Multiple workers.
- Redis restart.
- Worker restart.
- Queue backlog.
- Database interruption.
- External provider timeout.

## 30\. Pending Business and Technical Decisions

The following decisions must be confirmed:

1. Will BullMQ be used as the primary queue system?
2. Which jobs require dedicated queues?
3. Which jobs are critical?
4. What are the retry policies per job category?
5. What are the maximum retry counts?
6. What are the queue concurrency limits?
7. Which jobs require database-backed execution history?
8. What is the dead-letter retention policy?
9. Who can manually reprocess failed jobs?
10. Which financial jobs require approval before reprocessing?
11. What is the scheduler's timezone policy?
12. What are the document expiry reminder intervals?
13. How frequently should payment reconciliation run?
14. How frequently should Driver eligibility be recalculated?
15. Which jobs require immediate execution?
16. Which jobs may be delayed?
17. What is the job monitoring retention policy?
18. What alerts should be sent for critical queue failures?
19. How should missed recurring jobs be recovered?
20. Should workers run in the same deployment as the API or independently?
21. What is the maximum acceptable queue processing delay?
22. What is the approved Redis high-availability strategy?

## 31\. Final Architecture Rules

- All asynchronous operations must use controlled job producers.
- Workers must call domain services instead of duplicating business logic.
- Jobs must be idempotent where possible.
- Retry policies must be operation-specific.
- Financial operations must use strict concurrency and idempotency controls.
- Uncertain payment and refund outcomes must be reconciled before retrying.
- Scheduled jobs must support distributed execution.
- Duplicate scheduler registration must be prevented.
- Failed jobs must have a recovery strategy.
- Dead-letter reprocessing must be audited.
- Queue state must not replace authoritative business records.
- Job payloads must minimize sensitive information.
- Worker execution must respect current business state.
- Critical dispatch jobs must validate session and attempt identifiers.
- Driver eligibility must remain centrally calculated.
- Job monitoring must be permission-controlled.
- Queue failures must not unnecessarily interrupt unrelated platform operations.

## 32\. Related Backend Modules

This module integrates with:

- Basic Backend Setup.
- Part 23 (Authentication & Authorization).
- Part 26 (Customer Management).
- Driver Management.
- TVDE Operator Management.
- Fleet Manager Management.
- Vehicle Management.
- Driver Eligibility Management.
- Ride Management.
- Ride Matching & Dispatch.
- Real-Time Location Tracking.
- Fare Calculation & Pricing.
- Payment Management.
- Wallet & Transaction Management.
- Cancellation & Refund Management.
- Driver Earnings & Payout.
- Operator Revenue & Settlement.
- Part 30 (Rating & Review Management).
- Part 28 (Notification Management).
- Part 29 (Promo Code & Discount Management).
- Part 31 (Support & Dispute Management).
- Part 24 (Admin & Super Admin Management).
- Part 32 (Reporting & Analytics).
- Part 27 (Security & GDPR Management).
- Part 34 (External API Integration Management).
- Part 22 (System Architecture & Infrastructure).

**Priority:** P0 – Core Asynchronous Processing and Operational Reliability