# Part 31 – Support & Dispute Management

## 1\. Introduction

The Support & Dispute Management module provides a centralized system for handling customer complaints, driver issues, Operator-related support requests, payment disputes, refund disputes, and operational incidents.

The module is responsible for:

- Support ticket creation.
- Customer support.
- Driver support.
- Operator and Fleet Manager support.
- Ride-related complaints.
- Payment disputes.
- Refund disputes.
- Evidence and attachment management.
- Ticket assignment.
- Priority and SLA management.
- Internal communication.
- Resolution workflows.
- Escalation management.
- Support analytics and reporting.

The module must integrate with:

- Part 26 (Customer Management)
- Driver Management
- Operator Management
- Fleet Manager Management
- Ride Management
- Payment Management
- Wallet & Transaction Management
- Cancellation & Refund Management
- Part 30 (Rating & Review Management)
- Part 28 (Notification Management)
- Part 24 (Admin Management)
- Part 32 (Reporting & Analytics)

**Important:** Support ticket resolution must not directly modify financial transactions, ride records, Driver eligibility, or account status without invoking the appropriate domain module and authorization workflow.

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

- Create support tickets.
- Report ride-related problems.
- Report payment and refund issues.
- Submit complaints about Drivers.
- Upload supporting evidence.
- View ticket status.
- Respond to support requests.
- Request dispute review.

**DRIVER**

- Create support tickets.
- Report Customer-related incidents.
- Report ride and payment issues.
- Report vehicle or operational problems.
- Submit evidence.
- View personal ticket history.
- Respond to support requests.

**TVDE_OPERATOR**

- Create Operator-related support tickets.
- Report Driver and Vehicle operational issues.
- Raise settlement-related disputes.
- View tickets within the Operator's authorized scope.
- Respond to support requests.

**FLEET_MANAGER**

- Create operational support tickets.
- Report Driver and Vehicle issues within the assigned Operator.
- Assist with authorized dispute investigations.
- View relevant ticket information according to permissions.

**ADMIN**

- View and manage support tickets.
- Assign tickets to support agents.
- Investigate complaints.
- Request additional evidence.
- Resolve eligible disputes.
- Escalate complex cases.
- Manage ticket categories and priorities.

**SUPER_ADMIN**

- Manage global support configuration.
- Manage escalation policies.
- Manage exceptional dispute permissions.
- Access platform-wide support analytics.
- Review exceptional administrative actions.

## 3\. Support Ticket Categories

The platform should support configurable ticket categories.

Suggested categories:

### Customer Support

- ACCOUNT_ISSUE
- REGISTRATION_ISSUE
- PROFILE_ISSUE
- LOGIN_ISSUE
- GENERAL_INQUIRY

### Ride Support

- RIDE_NOT_COMPLETED
- DRIVER_NOT_ARRIVED
- WRONG_PICKUP_LOCATION
- WRONG_DESTINATION
- RIDE_QUALITY_ISSUE
- UNSAFE_DRIVING
- CUSTOMER_BEHAVIOR
- LOST_ITEM
- RIDE_CANCELLATION_ISSUE

### Payment Support

- PAYMENT_FAILED
- DUPLICATE_PAYMENT
- INCORRECT_CHARGE
- PAYMENT_NOT_RECOGNIZED
- REFUND_NOT_RECEIVED
- WALLET_ISSUE
- RECEIPT_ISSUE

### Driver Support

- DRIVER_ACCOUNT_ISSUE
- DRIVER_DOCUMENT_ISSUE
- DRIVER_ELIGIBILITY_ISSUE
- DRIVER_PAYOUT_ISSUE
- DRIVER_APP_ISSUE
- VEHICLE_ISSUE

### Operator Support

- OPERATOR_ACCOUNT_ISSUE
- OPERATOR_LICENCE_ISSUE
- DRIVER_ASSOCIATION_ISSUE
- VEHICLE_MANAGEMENT_ISSUE
- SETTLEMENT_ISSUE
- FLEET_MANAGER_ACCESS_ISSUE

### Technical Support

- APP_CRASH
- LOCATION_ISSUE
- NOTIFICATION_ISSUE
- CONNECTIVITY_ISSUE
- OTHER_TECHNICAL_ISSUE

Categories should be configurable through Part 24 (Admin Management).

## 4\. Support Ticket Creation

Customers and other authorized users should be able to create support tickets.

### 4.1 Ticket Creation Methods

Tickets may be created through:

- Customer application.
- Driver application.
- Operator dashboard.
- Fleet Manager dashboard.
- Admin dashboard.
- Internal system-generated events.

### 4.2 Ticket Information

A ticket should include:

- Ticket reference.
- Subject.
- Description.
- Category.
- Priority.
- Related ride, if applicable.
- Related payment, if applicable.
- Related refund, if applicable.
- Attachments.
- Reporter information.
- Creation timestamp.

### 4.3 Ticket Creation Rules

- A ticket must have an authenticated or otherwise authorized reporter.
- A ticket must belong to a valid reporter.
- Related ride and payment references must be validated.
- Users must not access another user's private ticket.
- Duplicate ticket detection may be applied.
- Sensitive information must not be unnecessarily included in descriptions or attachments.

## 5\. Ticket Status Lifecycle

Suggested ticket statuses:

- OPEN
- ASSIGNED
- IN_PROGRESS
- WAITING_FOR_CUSTOMER
- WAITING_FOR_INTERNAL_TEAM
- ESCALATED
- RESOLVED
- CLOSED
- REOPENED
- CANCELLED

### Status Definitions

**OPEN:** Ticket has been created and is awaiting assignment.

**ASSIGNED:** Ticket has been assigned to an authorized support agent or team.

**IN_PROGRESS:** Investigation or resolution is ongoing.

**WAITING_FOR_CUSTOMER:** Additional information is required from the reporter.

**WAITING_FOR_INTERNAL_TEAM:** The support team requires information or action from another internal team.

**ESCALATED:** Ticket requires higher-level review or specialized handling.

**RESOLVED:** A proposed or confirmed resolution has been recorded.

**CLOSED:** Ticket handling has been completed.

**REOPENED:** Reporter or authorized Admin has reopened a previously resolved or closed ticket according to policy.

**CANCELLED:** Ticket was cancelled through an authorized process.

All status transitions must be validated.

## 6\. Ticket Priority Management

Suggested priorities:

- LOW
- NORMAL
- HIGH
- URGENT
- CRITICAL

### Priority Examples

**LOW**

- General inquiries.
- Non-urgent account questions.

**NORMAL**

- Routine application issues.
- General ride complaints.

**HIGH**

- Payment problems.
- Refund delays.
- Driver operational problems.

**URGENT**

- Significant service disruption.
- Serious ride-related complaints.
- Important account access issues.

**CRITICAL**

- Immediate safety concerns.
- Serious security incidents.
- Critical operational emergencies.

Priority must be assigned based on configurable rules and authorized manual review.

A support ticket is not a substitute for an emergency response process. Immediate safety incidents must follow the platform's designated emergency workflow.

## 7\. Ticket Assignment Management

Support tickets should be assignable to support agents or teams.

Suggested assignment capabilities:

- Manual assignment.
- Team-based assignment.
- Category-based routing.
- Priority-based routing.
- Automatic assignment.
- Reassignment.
- Escalation to specialized teams.

Suggested support teams:

- Customer Support
- Driver Support
- Payment Support
- Financial Support
- Technical Support
- Operator Support
- Safety and Compliance

Assignment changes must be recorded in ticket history.

Only authorized Admin users should manage support agent assignments.

## 8\. Support Ticket Communication

The system should support communication between the reporter and support team.

### 8.1 Public Messages

Messages visible to the ticket reporter.

Examples:

- Initial complaint.
- Support response.
- Request for additional information.
- Resolution explanation.

### 8.2 Internal Notes

Messages visible only to authorized internal support users.

Examples:

- Investigation findings.
- Internal escalation notes.
- Financial review details.
- Operational instructions.

Internal notes must never be exposed through Customer or Driver APIs.

### 8.3 Message Requirements

Each message should include:

- Ticket ID.
- Sender ID.
- Sender role.
- Message content.
- Message visibility.
- Attachments.
- Timestamp.

## 9\. Evidence and Attachment Management

The platform should support evidence uploads for relevant disputes.

Potential evidence:

- Screenshots.
- Images.
- Documents.
- Receipts.
- Relevant ride information.
- Other approved supporting files.

### Evidence Rules

- Validate file type.
- Validate file size.
- Scan uploaded files where supported.
- Use secure private storage.
- Prevent public access to sensitive evidence.
- Restrict access to authorized ticket participants and support staff.
- Maintain upload history.
- Support attachment removal according to retention policy.

Evidence must not be treated as automatically verified merely because it was uploaded.

## 10\. Ride-Related Dispute Management

Customers and Drivers should be able to raise ride-related disputes.

Possible disputes:

- Driver did not arrive.
- Customer did not arrive.
- Incorrect pickup or destination.
- Ride was incorrectly marked completed.
- Incorrect fare.
- Unprofessional behavior.
- Safety concern.
- Lost property.
- Cancellation disagreement.
- Service quality complaint.

### Ride Dispute Workflow

1. User selects the related ride.
2. Backend validates ride participation.
3. User selects a dispute category.
4. User submits description and evidence.
5. Support ticket is created.
6. Ticket is assigned to the relevant team.
7. Support investigates the issue.
8. Additional evidence may be requested.
9. Resolution is recorded.
10. Relevant domain actions are executed through their respective modules.
11. User receives an update.

The dispute must preserve the original ride history.

## 11\. Payment Dispute Management

The platform should support payment-related disputes.

Possible cases:

- Duplicate charge.
- Incorrect amount.
- Payment failed but amount was debited.
- Unrecognized transaction.
- Payment status inconsistency.
- Refund not received.
- Wallet balance discrepancy.
- Incorrect payment method.

### Payment Dispute Workflow

1. Customer creates a payment-related ticket.
2. Backend validates the payment reference.
3. Payment status is retrieved from Payment Management.
4. Support investigates transaction history.
5. Gateway or provider information is reviewed where necessary.
6. Resolution is recorded.
7. Any refund, reversal, or adjustment is initiated through the appropriate financial module.
8. Customer receives an update.

Support agents must not directly edit payment records or wallet balances.

## 12\. Refund Dispute Management

The system should support disputes related to refund decisions and processing.

Possible cases:

- Refund rejected.
- Refund amount incorrect.
- Refund pending for an extended period.
- Refund marked successful but not received.
- Cancellation fee disagreement.
- Partial refund disagreement.

The system must:

- Link the dispute to the original ride and payment.
- Retrieve authoritative refund records.
- Preserve the original refund status.
- Support investigation notes.
- Allow authorized escalation.
- Initiate approved financial corrections through Cancellation & Refund Management.

A support resolution must not automatically mean a refund has been successfully processed.

## 13\. Driver and Operator Disputes

The platform should support disputes involving Drivers and Operators.

Possible cases:

- Driver document verification disagreement.
- Driver eligibility disagreement.
- Driver-Operator association issue.
- Vehicle assignment issue.
- Operator licence issue.
- Fleet Manager permission issue.
- Driver earnings discrepancy.
- Driver payout issue.
- Operator settlement discrepancy.

### Access Rules

- Driver can access personal disputes.
- Operator can access disputes within its own business scope.
- Fleet Manager access must respect active Operator membership and permissions.
- Admin can access cases according to support permissions.

Driver eligibility, Operator licence status, and financial records must remain authoritative in their respective modules.

## 14\. Safety and Emergency Incident Management

The platform should support a dedicated workflow for serious safety-related incidents.

Potential incidents:

- Unsafe driving.
- Threatening behavior.
- Harassment.
- Accident.
- Medical emergency.
- Criminal activity allegation.
- Immediate passenger or Driver safety concern.

Requirements:

- Clearly identify safety-related tickets.
- Assign high or critical priority according to policy.
- Restrict access to sensitive incident details.
- Support authorized escalation.
- Preserve relevant evidence.
- Maintain an audit trail.
- Integrate with emergency procedures where applicable.

The support ticket system must not delay immediate emergency assistance.

## 15\. SLA Management

The platform should support configurable Service Level Agreements.

Suggested SLA metrics:

- First response time.
- Expected resolution time.
- Waiting-for-customer duration.
- Escalation threshold.
- Reassignment threshold.

SLA rules may vary by:

- Ticket category.
- Priority.
- Support team.
- User type.
- Business hours.
- Country or operating region.

Suggested SLA statuses:

- WITHIN_SLA
- APPROACHING_DEADLINE
- BREACHED
- PAUSED

The exact SLA targets must be configured by the business.

Waiting time caused by pending customer information may be treated separately according to the approved SLA policy.

## 16\. Escalation Management

The system should support automatic and manual escalation.

Possible escalation conditions:

- SLA deadline exceeded.
- Critical priority assigned.
- Repeated unsuccessful resolution.
- Financial dispute exceeds configured threshold.
- Serious safety incident.
- Legal or compliance review required.

Escalation may involve:

- Senior support agent.
- Specialized support team.
- Financial team.
- Compliance team.
- Admin.
- Super Admin.

All escalation actions must be recorded.

## 17\. Resolution Management

Every resolved ticket must contain a clear resolution record.

Suggested resolution fields:

- Resolution category.
- Resolution description.
- Resolution outcome.
- ResolvedBy.
- ResolvedAt.
- Related domain action.
- Customer communication.
- Internal notes.

Possible resolution outcomes:

- INFORMATION_PROVIDED
- ISSUE_RESOLVED
- REFUND_APPROVED
- REFUND_REJECTED
- PAYMENT_CORRECTED
- RIDE_REVIEWED
- ACCOUNT_ACTION_TAKEN
- NO_ACTION_REQUIRED
- ESCALATED_EXTERNALLY
- OTHER

A resolution outcome must not be confused with the completion status of a related financial or operational action.

For example, REFUND_APPROVED does not mean the refund has been successfully transferred.

## 18\. Ticket Reopening

The system should support reopening tickets under configured conditions.

Possible rules:

- Customer reports that the issue remains unresolved.
- New evidence is submitted.
- A previously unknown issue is discovered.
- An authorized Admin reopens the case.

Reopening rules should define:

- Reopening time window.
- Maximum reopening attempts, if applicable.
- Whether the ticket returns to its previous team.
- Whether the SLA restarts or continues.

All reopening actions must be recorded.

## 19\. Customer and Driver Support History

Users should be able to view their support history.

Suggested information:

- Ticket reference.
- Category.
- Subject.
- Creation date.
- Current status.
- Priority, where appropriate.
- Last updated date.
- Resolution summary.

Sensitive internal notes and confidential evidence must not be exposed through ordinary user-facing ticket history.

## 20\. Data Models

### 20.1 SupportTicket

Suggested fields:

- ticketReference
- reporterUserId
- reporterRole
- subject
- description
- category
- subCategory
- priority
- ticketStatus
- relatedRideId
- relatedPaymentId
- relatedRefundId
- relatedOperatorId
- assignedTeamId
- assignedAgentId
- resolvedAt
- closedAt
- createdAt
- updatedAt

### 20.2 SupportMessage

Suggested fields:

- ticketId
- senderId
- senderRole
- message
- visibility
- attachments
- createdAt
- updatedAt

Suggested visibility values:

- PUBLIC
- INTERNAL

### 20.3 SupportAttachment

Suggested fields:

- ticketId
- messageId
- uploadedBy
- fileName
- fileType
- fileSize
- storageReference
- visibility
- scanStatus
- createdAt

### 20.4 TicketAssignment

Suggested fields:

- ticketId
- assignedTeamId
- assignedAgentId
- assignedBy
- assignmentReason
- assignedAt
- unassignedAt

### 20.5 TicketHistory

Suggested fields:

- ticketId
- action
- previousStatus
- newStatus
- actorId
- actorRole
- reason
- metadata
- createdAt

### 20.6 TicketResolution

Suggested fields:

- ticketId
- resolutionCategory
- resolutionOutcome
- resolutionDescription
- relatedDomainAction
- resolvedBy
- resolvedAt

### 20.7 TicketSLA

Suggested fields:

- ticketId
- firstResponseDeadline
- resolutionDeadline
- firstRespondedAt
- resolvedAt
- slaStatus
- pausedDuration
- breachedAt

### 20.8 TicketEscalation

Suggested fields:

- ticketId
- escalationLevel
- escalationReason
- previousTeamId
- newTeamId
- escalatedBy
- escalatedAt
- escalationStatus

### 20.9 SupportDispute

Suggested fields:

- ticketId
- disputeType
- relatedEntityType
- relatedEntityId
- disputeReason
- evidenceReferences
- disputeStatus
- assignedReviewerId
- outcome
- createdAt
- resolvedAt

## 21\. API Endpoints

### Customer

- POST /customer/support/tickets
- GET /customer/support/tickets
- GET /customer/support/tickets/:ticketId
- POST /customer/support/tickets/:ticketId/messages
- POST /customer/support/tickets/:ticketId/attachments
- POST /customer/support/tickets/:ticketId/reopen

### Driver

- POST /driver/support/tickets
- GET /driver/support/tickets
- GET /driver/support/tickets/:ticketId
- POST /driver/support/tickets/:ticketId/messages
- POST /driver/support/tickets/:ticketId/attachments
- POST /driver/support/tickets/:ticketId/reopen

### Operator

- POST /operator/support/tickets
- GET /operator/support/tickets
- GET /operator/support/tickets/:ticketId
- POST /operator/support/tickets/:ticketId/messages

### Fleet Manager

- POST /fleet-manager/support/tickets
- GET /fleet-manager/support/tickets
- GET /fleet-manager/support/tickets/:ticketId
- POST /fleet-manager/support/tickets/:ticketId/messages

### Admin

- GET /admin/support/tickets
- GET /admin/support/tickets/:ticketId
- PATCH /admin/support/tickets/:ticketId/status
- PATCH /admin/support/tickets/:ticketId/priority
- POST /admin/support/tickets/:ticketId/assign
- POST /admin/support/tickets/:ticketId/messages
- POST /admin/support/tickets/:ticketId/internal-notes
- POST /admin/support/tickets/:ticketId/escalate
- POST /admin/support/tickets/:ticketId/resolve
- POST /admin/support/tickets/:ticketId/close
- POST /admin/support/tickets/:ticketId/reopen

### Reporting

- GET /admin/support/reports/overview
- GET /admin/support/reports/sla
- GET /admin/support/reports/categories
- GET /admin/support/reports/resolution-time

All endpoints must validate authentication, resource ownership, role permissions, and Operator scope.

## 22\. Notification Integration

The Part 28 (Notification Management) module should deliver notifications for:

- Ticket created.
- Ticket assigned.
- Ticket status changed.
- Support message received.
- Additional information requested.
- Ticket escalated.
- Ticket resolved.
- Ticket closed.
- Ticket reopened.

Notifications must not contain confidential internal notes or sensitive dispute evidence.

## 23\. Background Jobs

Suggested background jobs:

- Monitor SLA deadlines.
- Detect breached tickets.
- Automatically escalate eligible tickets.
- Send ticket update reminders.
- Close tickets after configured inactivity periods.
- Process pending support notifications.
- Generate support analytics.
- Detect duplicate or suspicious tickets.

All background jobs must be idempotent and retry-safe.

## 24\. Security and GDPR

Requirements:

- Enforce role-based access control.
- Verify ticket ownership.
- Enforce Operator membership and permissions.
- Restrict internal notes.
- Protect uploaded evidence.
- Validate attachment types and sizes.
- Prevent unauthorized ticket enumeration.
- Audit all sensitive ticket actions.
- Restrict safety incident access.
- Apply GDPR data minimization.
- Define evidence retention and deletion policies.
- Support appropriate personal data access and deletion workflows.

Sensitive financial, health, safety, and identity information must receive appropriate access restrictions.

## 25\. Concurrency and Reliability

The system must handle:

- Simultaneous ticket updates.
- Multiple agents assigning the same ticket.
- Duplicate ticket submissions.
- Concurrent status transitions.
- Multiple messages sent simultaneously.
- Duplicate attachments.
- Repeated webhook or domain events.
- SLA job retries.
- Simultaneous resolution and reopening attempts.

Use:

- Database transactions where appropriate.
- Atomic status transitions.
- Idempotency keys.
- Unique ticket references.
- Reliable background processing.
- Audit history.
- Concurrency control for assignment and resolution.

## 26\. Testing Requirements

### Ticket Creation Tests

- Customer creates ticket.
- Driver creates ticket.
- Operator creates ticket.
- Fleet Manager creates ticket.
- Invalid category.
- Missing required fields.
- Invalid related ride reference.
- Unauthorized related payment reference.

### Ticket Workflow Tests

- OPEN to ASSIGNED.
- ASSIGNED to IN_PROGRESS.
- WAITING_FOR_CUSTOMER.
- ESCALATED.
- RESOLVED.
- CLOSED.
- REOPENED.
- Invalid status transitions.

### Communication Tests

- Public message.
- Internal note.
- Unauthorized internal note access.
- Attachment upload.
- Invalid attachment type.
- Unauthorized attachment access.

### Dispute Tests

- Ride dispute.
- Payment dispute.
- Refund dispute.
- Driver payout dispute.
- Operator settlement dispute.
- Safety incident escalation.

### SLA Tests

- First response deadline.
- Resolution deadline.
- SLA pause.
- SLA breach.
- Automatic escalation.

### Authorization Tests

- Customer accesses only personal tickets.
- Driver accesses only personal tickets.
- Operator accesses only authorized Operator tickets.
- Fleet Manager access respects membership and permissions.
- Internal notes are hidden from external users.
- Admin permissions are enforced.

### Integration Tests

- Ticket creation triggers notification.
- Payment dispute retrieves payment information.
- Refund dispute integrates with Refund Management.
- Driver issue integrates with Driver Management.
- Operator issue respects Operator ownership.
- Resolution action invokes the correct domain module.

## 27\. Pending Business Decisions

The following decisions must be confirmed before final implementation:

1. Which support categories are required for the initial release?
2. Will support be handled internally or by an external support platform?
3. Will support agents have a separate role or use ADMIN permissions?
4. Can Customers and Drivers reopen closed tickets?
5. What are the first response SLA targets?
6. What are the resolution SLA targets?
7. Which categories require automatic escalation?
8. What evidence types and file-size limits are allowed?
9. How long should support tickets be retained?
10. How long should uploaded evidence be retained?
11. Who can approve refunds arising from support disputes?
12. What financial thresholds require additional approval?
13. Can Operators view support tickets submitted by their Drivers?
14. Can Fleet Managers submit tickets on behalf of Drivers?
15. How should confidential safety incidents be handled?
16. Will support be available in multiple languages?
17. Should ticket communication support real-time chat?
18. What is the ticket reopening policy?
19. Which cases require legal or compliance escalation?
20. What are the applicable Portuguese consumer-protection and GDPR requirements?

These decisions should be confirmed with the business team and qualified Portuguese legal advisors where necessary.

## 28\. Final Architecture Rules

- Support tickets must have a centralized lifecycle.
- Ticket status must be separate from the status of related business entities.
- Internal notes must never be exposed to ordinary users.
- Evidence must be stored securely.
- Ride, payment, refund, and settlement disputes must reference authoritative domain records.
- Support agents must not directly edit financial ledger records.
- Refunds must be processed through Cancellation & Refund Management.
- Driver eligibility must remain controlled by Driver Eligibility Management.
- Operator access must respect ownership and membership.
- Safety incidents must follow dedicated escalation procedures.
- Every important ticket action must be auditable.
- SLA monitoring and escalation must be configurable.

## 29\. Related Backend Modules

This module depends on:

- Part 1: Basic Backend Setup
- Part 26 (Customer Management)
- Driver Management
- TVDE Operator Management
- Fleet Manager Management
- Ride Management
- Payment Management
- Wallet & Transaction Management
- Cancellation & Refund Management
- Driver Earnings & Payout
- Operator Revenue & Settlement
- Part 30 (Rating & Review Management)
- Part 28 (Notification Management)
- Part 24 (Admin Management)
- Part 32 (Reporting & Analytics)

**Priority:** P1 – Customer Service, Operational Support, and Dispute Resolution

**ADR Alignment (Phase 4).** ADR-001 and ADR-002: customer and Driver references in tickets and disputes are `Customer.id` and `Driver.id`. ADR-009: a suspended Driver may open a support request in-app, and a deactivated Driver may not (Part 4 addendum Q-DA-8, proposed). ADR-004: the trigger `SUPPORT_REPLY_RECEIVED` still needs a domain event name. The assignee ID type (`assignedAgentId`) is not decided here (ISSUE-033).
