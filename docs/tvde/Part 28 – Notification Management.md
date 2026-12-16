# Part 28 – Notification Management

## 1\. Introduction

The Notification Management module handles communication between the platform and its users.

It provides a centralized notification infrastructure for delivering transactional, operational, security-related, and promotional notifications.

The module must support:

- Push Notifications.
- Email Notifications.
- SMS Notifications.
- In-App Notifications.
- Real-Time Notifications through [Socket.IO](http://Socket.IO).
- Notification Templates.
- User Notification Preferences.
- Delivery Tracking.
- Retry and Failure Handling.
- Notification History.
- Scheduled Notifications.
- Bulk Notification Campaigns.

The module must integrate with:

- Part 23 (Authentication & Authorization)
- Part 26 (Customer Management)
- Driver Management
- Operator Management
- Fleet Manager Management
- Ride Management
- Ride Matching & Dispatch
- Payment Management
- Wallet & Transaction Management
- Driver Earnings & Payout
- Operator Revenue & Settlement
- Cancellation & Refund Management
- Part 30 (Rating & Review Management)
- Part 31 (Support & Dispute Management)
- Part 24 (Admin Management)

## 2\. User Roles

The platform supports six User roles:

1. CUSTOMER
2. DRIVER
3. TVDE_OPERATOR
4. FLEET_MANAGER
5. ADMIN
6. SUPER_ADMIN

### Role Responsibilities

**CUSTOMER**

- Receive ride-related notifications.
- Receive payment and refund updates.
- Receive account and security notifications.
- Manage notification preferences.
- View notification history.

**DRIVER**

- Receive ride requests.
- Receive dispatch updates.
- Receive Driver document and eligibility notifications.
- Receive earnings and payout updates.
- Manage notification preferences.

**TVDE_OPERATOR**

- Receive Operator licence and compliance notifications.
- Receive Driver and Vehicle operational notifications.
- Receive financial and settlement notifications.
- Receive important platform announcements.

**FLEET_MANAGER**

- Receive notifications related to assigned Operator operations.
- Receive Driver and Vehicle compliance updates.
- Receive relevant operational notifications according to permissions.

**ADMIN**

- Manage notification templates.
- Monitor notification delivery.
- Investigate failed notifications.
- Manage authorized campaigns.
- Access notification analytics.

**SUPER_ADMIN**

- Manage global notification configuration.
- Manage notification provider settings.
- Manage high-level notification policies.
- Access platform-wide notification reports.

## 3\. Notification Channels

The system should support multiple delivery channels.

### 3.1 Push Notifications

Used for mobile application notifications.

Examples:

- New ride request.
- Driver assigned.
- Driver arriving.
- Ride completed.
- Payment successful.
- Refund processed.
- Document expiry reminder.

Push providers may include Firebase Cloud Messaging (FCM) and Apple Push Notification service (APNs), depending on the mobile application architecture.

### 3.2 Email Notifications

Used for:

- Account verification.
- Password reset.
- Registration confirmation.
- Payment receipts.
- Settlement statements.
- Important account updates.
- Legal or compliance-related communication where required.

### 3.3 SMS Notifications

Used for:

- OTP verification.
- Critical account alerts.
- Important ride updates.
- Security notifications.
- Other approved transactional messages.

SMS delivery should be configurable because of provider cost and regional availability.

### 3.4 In-App Notifications

Notifications stored inside the platform and displayed through the application.

Examples:

- Ride updates.
- Payment updates.
- Document verification results.
- Account status changes.
- Settlement updates.
- Support responses.

### 3.5 Real-Time Notifications

Use [Socket.IO](http://Socket.IO) to deliver important events to connected users.

Examples:

- Incoming ride request.
- Driver assignment.
- Driver location-related ride updates.
- Ride status changes.
- New support messages.
- Important operational updates.

[Socket.IO](http://Socket.IO) delivery should be treated as real-time delivery, not as a permanent notification record.

## 4\. Notification Categories

The platform should support categorized notifications.

Suggested categories:

- AUTHENTICATION
- SECURITY
- RIDE
- DISPATCH
- PAYMENT
- REFUND
- WALLET
- DRIVER_EARNINGS
- OPERATOR_SETTLEMENT
- DRIVER_DOCUMENT
- VEHICLE_DOCUMENT
- ELIGIBILITY
- RATING
- SUPPORT
- SYSTEM
- PROMOTIONAL

Categories should be configurable where practical.

## 5\. Notification Priority

Suggested priority levels:

- LOW
- NORMAL
- HIGH
- CRITICAL

### Priority Rules

**LOW**

- General information.
- Optional announcements.

**NORMAL**

- Routine operational updates.

**HIGH**

- Important payment, account, or compliance updates.

**CRITICAL**

- Security alerts.
- Urgent safety-related updates.
- Time-sensitive operational events.

Priority may determine delivery strategy, retry behavior, and notification handling.

Priority must not automatically override legally required user preferences or communication restrictions.

## 6\. Notification Trigger System

Notifications should be generated from domain events rather than tightly coupling notification logic to every business module.

Examples:

| Event | Recipient | Notification |
| --- | --- | --- |
| CUSTOMER_REGISTERED | Customer | Welcome notification |
| OTP_REQUESTED | Customer / User | OTP |
| RIDE_REQUESTED | Driver | Ride request |
| DRIVER_ASSIGNED | Customer | Driver assigned |
| DRIVER_ARRIVED | Customer | Driver arrived |
| RIDE_STARTED | Customer | Ride started |
| RIDE_COMPLETED | Customer / Driver | Ride completed |
| RIDE_CANCELLED | Relevant participants | Cancellation update |
| PAYMENT_SUCCEEDED | Customer | Payment confirmation |
| REFUND_SUCCEEDED | Customer | Refund confirmation |
| DRIVER_DOCUMENT_EXPIRING | Driver / Operator | Expiry reminder |
| DRIVER_ELIGIBILITY_CHANGED | Driver / Authorized Operator | Eligibility update |
| PAYOUT_SUCCEEDED | Driver | Payout confirmation |
| OPERATOR_SETTLEMENT_SUCCEEDED | Operator | Settlement confirmation |
| NEW_REVIEW_RECEIVED | Driver | Review notification |
| SUPPORT_REPLY_RECEIVED | Relevant user | Support update |

The event producer must define the event payload and recipient context.

The Notification module should not independently determine authoritative ride, payment, or eligibility state.

## 7\. Event-Driven Notification Architecture

Use an event-driven architecture.

Suggested flow:

1. A business module performs an operation.
2. The operation commits successfully.
3. A domain event is published.
4. Notification service receives the event.
5. Notification rules identify eligible recipients.
6. Notification templates are resolved.
7. Delivery channels are selected.
8. Notification records are created.
9. Delivery jobs are queued.
10. Providers process delivery requests.
11. Delivery results are recorded.

### Reliability Requirements

Use a Transactional Outbox pattern where appropriate to avoid losing events between database commits and message publication.

The notification system must tolerate duplicate events.

A notification should not be sent multiple times because of repeated event processing.

## 8\. Notification Template Management

Create a centralized Notification Template system.

Templates should support:

- Template name.
- Event type.
- Notification category.
- Delivery channel.
- Language.
- Subject.
- Title.
- Message body.
- Dynamic variables.
- Version.
- Status.

Suggested template statuses:

- DRAFT
- ACTIVE
- INACTIVE
- ARCHIVED

### Example

Event: DRIVER_ASSIGNED

Push title:

`Your driver has been assigned`

Push body:

`{{driverName}} is on the way to your pickup location.`

Email subject:

`Your ride has been assigned a driver`

Templates must support localization.

### Template Rules

- Validate template variables.
- Prevent arbitrary code execution.
- Escape untrusted user-provided content.
- Preserve template versions.
- Do not modify previously generated notification content when a template changes.

## 9\. Multi-Language Support

The platform should support multiple languages.

Suggested initial languages:

- English.
- Portuguese.
- Additional languages based on business requirements.

The system should:

- Store each template by language.
- Resolve the recipient's preferred language.
- Use a configured fallback language.
- Support localized dates, times, and currency display.
- Avoid hardcoded message strings inside business modules.

The initial supported language list must be confirmed by the business.

## 10\. Notification Preferences

Users should be able to manage notification preferences where applicable.

Suggested preference settings:

- Push enabled.
- Email enabled.
- SMS enabled.
- In-app enabled.
- Promotional notifications enabled.
- Category-specific preferences.

### Important Distinction

The platform must distinguish:

**Transactional Notifications**

- OTP.
- Security alerts.
- Ride updates.
- Payment updates.
- Refund updates.
- Essential operational notices.

**Promotional Notifications**

- Discounts.
- Marketing campaigns.
- Promotional offers.
- Advertising announcements.

Promotional consent must be handled separately from essential transactional communication.

Critical security and service notifications must follow applicable legal requirements and cannot simply be treated as ordinary marketing notifications.

## 11\. Device Token Management

Push notifications require device registration.

Create a DeviceToken management system.

Suggested fields:

- userId
- deviceId
- deviceType
- platform
- pushProvider
- deviceToken
- appVersion
- deviceStatus
- lastActiveAt
- createdAt
- updatedAt

Suggested device types:

- ANDROID
- IOS
- WEB

Requirements:

- Register device tokens after authentication.
- Update tokens when providers rotate them.
- Support multiple devices per User.
- Remove or deactivate invalid tokens.
- Prevent one device token from being incorrectly associated with multiple accounts.
- Support logout-related device handling.
- Protect device token information.

Suggested APIs:

- POST /notifications/devices/register
- DELETE /notifications/devices/:deviceId
- GET /notifications/devices
- PATCH /notifications/devices/:deviceId

## 12\. In-App Notification Management

In-App Notifications should be stored in the database.

Suggested functionality:

- List notifications.
- Get notification details.
- Mark one notification as read.
- Mark all notifications as read.
- Delete or archive notifications where policy allows.
- Filter by category.
- Paginate notification history.

Suggested APIs:

- GET /notifications
- GET /notifications/:notificationId
- PATCH /notifications/:notificationId/read
- PATCH /notifications/read-all
- DELETE /notifications/:notificationId

The backend must verify that the authenticated User owns the requested notification.

## 13\. Notification Status Lifecycle

Suggested notification statuses:

- PENDING
- QUEUED
- PROCESSING
- SENT
- DELIVERED
- READ
- FAILED
- CANCELLED

### Status Definitions

**PENDING:** Notification has been generated but not queued.

**QUEUED:** Notification is waiting for processing.

**PROCESSING:** A delivery worker is processing it.

**SENT:** Provider accepted the delivery request.

**DELIVERED:** Delivery confirmation was received where supported.

**READ:** Recipient opened or marked the in-app notification as read.

**FAILED:** Delivery failed.

**CANCELLED:** Notification was cancelled before delivery.

Provider acceptance must not be interpreted as confirmed delivery.

Not all channels provide delivery or read receipts.

## 14\. Notification Delivery Engine

Create a centralized delivery engine.

Responsibilities:

- Select delivery provider.
- Resolve recipient destination.
- Validate channel eligibility.
- Render the template.
- Send the notification.
- Process provider response.
- Update delivery status.
- Handle retry conditions.
- Record provider references.

The system should use provider adapters so that different providers can be integrated without changing business modules.

Suggested provider interfaces:

- PushNotificationProvider
- EmailNotificationProvider
- SMSNotificationProvider

## 15\. Provider Integration

Potential integrations:

### Push

- Firebase Cloud Messaging.
- Apple Push Notification service.

### Email

- AWS SES.
- Other approved email providers.

### SMS

- Twilio.
- Other approved SMS providers.

These are potential integrations, not assumptions about the final provider selection.

Provider credentials must be stored securely in environment variables or an approved secrets-management system.

## 16\. Retry and Failure Handling

The system must support retry-safe notification delivery.

Possible failure reasons:

- Provider unavailable.
- Network timeout.
- Invalid recipient address.
- Invalid device token.
- Rate limit exceeded.
- Temporary provider error.
- Permanent delivery rejection.

### Retry Strategy

Use configurable retry policies.

Possible strategy:

- Exponential backoff.
- Maximum retry count.
- Retry delay.
- Dead Letter Queue for exhausted jobs.
- Manual retry for eligible failures.

Permanent errors should not be retried indefinitely.

Duplicate delivery must be prevented as far as provider capabilities allow.

A timeout after provider submission may produce an uncertain delivery outcome. The system should use provider references and reconciliation where available rather than blindly resending.

## 17\. Scheduled Notifications

The system should support scheduled notifications.

Examples:

- Document expiry reminders.
- Upcoming ride reminders.
- Scheduled announcements.
- Periodic account reminders.
- Settlement period notifications.

Scheduled notifications should include:

- Scheduled time.
- Recipient.
- Template.
- Channel.
- Status.
- Cancellation information.

Scheduled jobs must be idempotent.

## 18\. Bulk Notifications

The platform may support bulk notifications for authorized Admin users.

Examples:

- Platform announcements.
- Maintenance notices.
- Service interruptions.
- Approved promotional campaigns.

Requirements:

- Audience selection.
- Role-based targeting.
- Operator-scoped targeting where applicable.
- Language-based targeting.
- Channel selection.
- Scheduling.
- Rate limiting.
- Delivery monitoring.
- Campaign cancellation.
- Audit history.

Bulk notifications must not expose recipient lists to unauthorized users.

Promotional campaigns must follow applicable consent and communication laws.

## 19\. Operator and Fleet Manager Notification Scope

The platform follows an Operator-centric architecture.

A TVDE_OPERATOR User is linked to a separate Operator business entity.

### Operator Notifications

May include:

- Operator licence expiry.
- Operator approval status.
- Driver association updates.
- Vehicle compliance updates.
- Fleet compliance alerts.
- Settlement updates.
- Important operational announcements.

### Fleet Manager Notifications

May include:

- Driver document expiry.
- Vehicle document expiry.
- Driver eligibility changes.
- Driver registration updates.
- Assignment changes.
- Operational alerts.

Notification recipient resolution must verify:

- Active Operator membership.
- Correct Operator association.
- Relevant permission.
- Current User account status.

Suspended or removed Fleet Managers must not continue receiving restricted Operator notifications.

## 20\. Real-Time Notifications with [Socket.IO](http://Socket.IO)

[Socket.IO](http://Socket.IO) should be used for real-time notification delivery.

Suggested event names:

- notification:new
- notification:read
- notification:updated
- ride:request
- ride:assigned
- ride:status_updated
- payment:status_updated
- driver:eligibility_updated
- support:message_received

### [Socket.IO](http://Socket.IO) Rules

- Authenticate socket connections.
- Validate User identity.
- Join authorized User rooms.
- Join resource-specific rooms only after authorization.
- Prevent unauthorized room subscriptions.
- Handle reconnects.
- Support multiple devices.
- Avoid trusting client-provided role or ownership information.

[Socket.IO](http://Socket.IO) messages are not a substitute for persisted notification records.

For offline users, the relevant notification should remain available through the appropriate delivery channel or in-app notification history.

## 21\. Data Models

### 21.1 Notification

Suggested fields:

- recipientUserId
- eventType
- category
- priority
- title
- message
- data
- channels
- notificationStatus
- readAt
- createdAt
- updatedAt

### 21.2 NotificationTemplate

Suggested fields:

- name
- eventType
- category
- channel
- language
- subject
- title
- body
- variables
- templateVersion
- templateStatus
- createdBy
- updatedBy
- createdAt
- updatedAt

### 21.3 NotificationDelivery

Suggested fields:

- notificationId
- recipientUserId
- channel
- provider
- providerReference
- destination
- deliveryStatus
- attemptCount
- lastAttemptAt
- deliveredAt
- failureReason
- createdAt
- updatedAt

### 21.4 NotificationPreference

Suggested fields:

- userId
- pushEnabled
- emailEnabled
- smsEnabled
- inAppEnabled
- promotionalEnabled
- categoryPreferences
- updatedAt

### 21.5 DeviceToken

Suggested fields:

- userId
- deviceId
- deviceType
- platform
- pushProvider
- deviceToken
- deviceStatus
- lastActiveAt
- createdAt
- updatedAt

### 21.6 NotificationCampaign

Suggested fields:

- name
- description
- audienceRules
- channels
- templateId
- scheduledAt
- campaignStatus
- createdBy
- startedAt
- completedAt
- createdAt

### 21.7 NotificationHistory

Suggested fields:

- notificationId
- action
- previousStatus
- newStatus
- actorId
- metadata
- createdAt

Use appropriate indexes for recipient, category, status, event type, and scheduled delivery.

## 22\. API Endpoints

### User

- GET /notifications
- GET /notifications/:notificationId
- PATCH /notifications/:notificationId/read
- PATCH /notifications/read-all
- DELETE /notifications/:notificationId

### Notification Preferences

- GET /notifications/preferences
- PATCH /notifications/preferences

### Device Management

- POST /notifications/devices/register
- GET /notifications/devices
- DELETE /notifications/devices/:deviceId

### Admin

- GET /admin/notifications
- GET /admin/notifications/:notificationId
- GET /admin/notifications/deliveries
- GET /admin/notifications/failed
- POST /admin/notifications/:notificationId/retry

### Template Management

- POST /admin/notification-templates
- GET /admin/notification-templates
- GET /admin/notification-templates/:templateId
- PATCH /admin/notification-templates/:templateId
- POST /admin/notification-templates/:templateId/activate
- POST /admin/notification-templates/:templateId/deactivate

### Campaign Management

- POST /admin/notification-campaigns
- GET /admin/notification-campaigns
- GET /admin/notification-campaigns/:campaignId
- POST /admin/notification-campaigns/:campaignId/schedule
- POST /admin/notification-campaigns/:campaignId/cancel

All endpoints must validate authentication, permissions, resource ownership, and applicable communication preferences.

## 23\. Background Jobs

Suggested background jobs:

- Process notification queue.
- Process scheduled notifications.
- Retry temporary failures.
- Handle dead-letter jobs.
- Clean up invalid device tokens.
- Process provider delivery receipts.
- Generate notification analytics.
- Send document expiry reminders.
- Send scheduled operational reminders.
- Clean up expired notification records according to retention policy.

All jobs must be idempotent and retry-safe.

## 24\. Monitoring and Analytics

The platform should provide notification performance metrics.

Suggested metrics:

- Total notifications generated.
- Notifications queued.
- Notifications sent.
- Confirmed deliveries.
- Failed deliveries.
- Retry count.
- Delivery success rate.
- Average processing time.
- Provider error rate.
- Channel usage.
- Campaign delivery statistics.

Monitoring should support provider-specific failure investigation.

Do not treat SENT as equivalent to DELIVERED when reporting delivery success rates.

## 25\. Security and GDPR

Requirements:

- Authenticate notification requests.
- Validate recipient identity.
- Restrict notification history to its owner.
- Protect device tokens.
- Secure provider credentials.
- Prevent unauthorized template modification.
- Prevent arbitrary notification sending.
- Sanitize template variables.
- Avoid exposing sensitive information in push notification previews.
- Enforce promotional consent requirements.
- Define notification retention policies.
- Maintain audit logs for administrative actions.

Sensitive payment, security, and personal information should not be included unnecessarily in notification content.

## 26\. Concurrency and Reliability

The system must handle:

- Duplicate domain events.
- Multiple workers processing notifications.
- Duplicate queue jobs.
- Provider timeouts.
- Provider rate limits.
- Multiple device tokens.
- Simultaneous notification preference changes.
- Scheduled notification retries.
- [Socket.IO](http://Socket.IO) disconnections.
- Dead-letter processing.

Use:

- Database unique constraints.
- Idempotency keys.
- Queue-based processing.
- Transactional outbox where appropriate.
- Atomic status transitions.
- Retry-safe workers.
- Provider adapters.
- Delivery reconciliation where supported.

## 27\. Testing Requirements

### Notification Generation Tests

- Ride event creates notification.
- Payment event creates notification.
- Refund event creates notification.
- Driver eligibility event creates notification.
- Duplicate event does not create duplicate notification.

### Channel Tests

- Push notification delivery.
- Email notification delivery.
- SMS notification delivery.
- In-app notification creation.
- [Socket.IO](http://Socket.IO) delivery.
- Multiple devices.

### Preference Tests

- Push disabled.
- Email disabled.
- SMS disabled.
- Promotional consent disabled.
- Essential transactional notification handling.

### Template Tests

- Correct template selection.
- Language fallback.
- Missing variable validation.
- Invalid template rejection.
- Template version preservation.
- Untrusted content sanitization.

### Delivery Tests

- Successful provider response.
- Provider rejection.
- Network timeout.
- Retry handling.
- Maximum retry limit.
- Invalid device token.
- Dead-letter handling.
- Duplicate job processing.

### Authorization Tests

- User can access only personal notifications.
- Fleet Manager receives only authorized Operator notifications.
- Suspended Fleet Manager receives no restricted notifications.
- Admin template permissions are enforced.
- Unauthorized campaign creation fails.

### Integration Tests

- Ride lifecycle to notification.
- Payment lifecycle to notification.
- Refund lifecycle to notification.
- Document expiry to notification.
- Operator settlement to notification.
- [Socket.IO](http://Socket.IO) reconnect behavior.

## 28\. Pending Business Decisions

The following decisions must be confirmed before final implementation:

1. Which Push Notification providers will be used?
2. Which Email provider will be used?
3. Which SMS provider will be used?
4. Which channels are mandatory for each notification category?
5. Which languages will be supported initially?
6. Which notification categories can users disable?
7. Which transactional notifications must always be delivered?
8. Should ride updates use Push, [Socket.IO](http://Socket.IO), or both?
9. How long should notification history be retained?
10. How many delivery retries should be allowed?
11. Should Admin users be able to send bulk notifications?
12. Will promotional campaigns be part of the initial release?
13. Should Operators customize selected notification templates?
14. Which Fleet Managers receive compliance notifications?
15. What information may appear in lock-screen notification previews?
16. What are the expected notification delivery service-level targets?
17. Which notification events require delivery confirmation?

These decisions should be confirmed with the business and relevant legal advisors where necessary.

## 29\. Final Architecture Rules

- Notification Management must be centralized.
- Business modules must publish events instead of implementing provider-specific delivery logic.
- Notifications must support multiple delivery channels.
- In-app notification records must be persisted.
- [Socket.IO](http://Socket.IO) is a real-time delivery mechanism, not permanent storage.
- Provider acceptance does not guarantee delivery.
- Duplicate events must not cause duplicate notifications.
- Notification preferences must distinguish transactional and promotional communication.
- Templates must support localization and versioning.
- Provider credentials must remain secure.
- Operator and Fleet Manager notifications must respect membership and permissions.
- Delivery failures must not roll back completed business transactions.
- Notification processing must be retry-safe and observable.

## 30\. Related Backend Modules

This module depends on:

- Part 1: Basic Backend Setup
- Part 23 (Authentication & Authorization)
- Part 26 (Customer Management)
- Driver Management
- TVDE Operator Management
- Fleet Manager Management
- Ride Management
- Ride Matching & Dispatch
- Payment Management
- Wallet & Transaction Management
- Driver Earnings & Payout
- Operator Revenue & Settlement
- Cancellation & Refund Management
- Part 30 (Rating & Review Management)
- Part 31 (Support & Dispute Management)
- Part 24 (Admin Management)

**Priority:** P1 – Platform-Wide Communication Infrastructure

**ADR Alignment (Phase 4).**

- **Triggers and events (ADR-004).** The `UPPER_SNAKE` triggers in §6 are template keys. Each maps to one `lowercase.dotted` domain event in the Platform Event Catalogue §7 (for example `RIDE_COMPLETED` maps to `ride.completed`). `OTP_REQUESTED` is not a domain event.
- **Driver account templates (ADR-009).** Templates are needed for Driver suspension, reactivation and deactivation, triggered by `driver.account.status.changed` (Part 4 addendum §4A.9).
- **Identifiers (ADR-001, ADR-002).** Recipient references for customers and Drivers are `Customer.id` and `Driver.id`.
