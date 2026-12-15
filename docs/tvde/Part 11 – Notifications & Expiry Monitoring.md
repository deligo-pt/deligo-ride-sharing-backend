# Part 11 – Notifications & Expiry Monitoring

# Part 11: Notifications & Expiry Monitoring

**Priority:** P1  
**Dependency:** Parts 2, 5, 7, 9, and 10  
**Module:** Notifications & Background Jobs

## Overview

We need an automated notification and monitoring system to track important document, qualification, licence, and invitation expiry dates.

The system must notify relevant Drivers, Fleet Managers, TVDE Operators, and Admins about upcoming expirations, expired documents, verification updates, and other important compliance events.

Scheduled background jobs will monitor expiry dates and trigger notifications and eligibility recalculation when required.

Notification delivery and compliance enforcement must remain separate processes. Sending a notification must not replace the actual eligibility and dispatch restrictions.

## Tasks

1. Implement a centralized notification service.
2. Implement notification templates for different event types.
3. Notify Drivers about upcoming document and qualification expiry.
4. Notify Fleet Managers about compliance issues affecting their associated Drivers.
5. Notify TVDE Operators about company licence expiry and other Operator-level compliance issues.
6. Notify about Vehicle document expiry.
7. Notify relevant management users about Vehicle compliance issues.
8. Handle expired Fleet Manager and Driver invitations.
9. Send document verification status updates.
10. Send notifications when documents are rejected or require resubmission.
11. Notify relevant users when a document or licence expires.
12. Trigger Driver eligibility recalculation when mandatory documents or qualifications expire.
13. Trigger eligibility recalculation when Operator licences or Vehicle documents expire.
14. Implement scheduled background jobs for expiry monitoring.
15. Maintain notification delivery and notification history.
16. Support notification read/unread status.
17. Implement retry handling for failed notification delivery.
18. Prevent duplicate notifications for the same event and notification period.
19. Maintain audit logs for important notification and expiry-related actions.

## Notification Event Categories

### 1\. Driver Notifications

- Identity document expiring
- Driving licence expiring
- Group 2 qualification expiring
- CMTVDE or qualifying CMT expiring
- IMT TVDE registration requiring attention
- Criminal record document requiring renewal, where applicable
- Document submitted
- Document verified
- Document rejected
- Document resubmission required
- Driver eligibility blocked
- Driver eligibility restored

### 2\. Fleet Manager Notifications

- Associated Driver document expiring
- Associated Driver document rejected
- Associated Driver eligibility blocked
- Associated Driver eligibility restored
- Vehicle document expiring
- Vehicle document rejected
- Vehicle compliance issue
- Driver invitation expired
- Fleet Manager membership or permission changes

### 3\. TVDE Operator Notifications

- IMT TVDE Operator licence approaching expiry
- IMT TVDE Operator licence expired
- Operator verification status updated
- Operator suspension or deactivation
- Associated Driver compliance issues
- Vehicle compliance issues
- Fleet Manager invitation and membership updates

### 4\. Admin Notifications

- New Operator registration submitted
- Operator verification required
- Operator licence approaching expiry
- Operator licence expired
- Driver document verification pending
- Vehicle verification pending
- Important compliance restrictions
- Background job failures requiring attention

## Expiry Monitoring

The system should monitor expiry dates for:

- Driver identity documents, where applicable
- Driving licences
- Group 2 qualifications
- CMTVDE or qualifying CMT certificates
- IMT TVDE registration evidence
- Criminal record documents, where applicable
- Operator IMT TVDE licences
- Vehicle insurance
- Vehicle inspection certificates
- Applicable TVDE vehicle registration documents
- Other mandatory documents with expiry dates

## Notification Schedule

The system should support configurable notification intervals.

Example notification schedule:

- 30 days before expiry
- 15 days before expiry
- 7 days before expiry
- 3 days before expiry
- On the expiry date
- After expiry, when further notification is required

These intervals should be configurable rather than hardcoded.

## Expiry Monitoring Workflow

1. A scheduled background job runs at the configured interval.
2. The job retrieves documents and licences approaching their expiry dates.
3. The system identifies the relevant Driver, Vehicle, Operator, and associated management users.
4. The notification service determines which users should receive notifications.
5. Notifications are generated using the appropriate templates.
6. Notifications are delivered through the configured channels.
7. Notification delivery status and history are recorded.
8. When a mandatory document or licence expires, the relevant eligibility recalculation is triggered.
9. If the Driver becomes ineligible, the Dispatch integration must prevent new ride requests.
10. The system records the expiry event and related actions.

## Invitation Expiry Handling

1. The system monitors pending Driver and Fleet Manager invitations.
2. Invitations that pass their expiry date are identified.
3. Their status changes to the appropriate expired state.
4. The invited user and relevant Operator or Fleet Manager are notified.
5. Expired invitations cannot be accepted.
6. An authorized user can send a new invitation when required.
7. Invitation history must be preserved.

## Important Notes

- Notifications must be sent to the correct users according to their roles, Operator membership, and permissions.
- Drivers should receive notifications about their own documents and qualifications.
- Fleet Managers should receive compliance notifications only for Drivers and Vehicles belonging to their associated Operator and within their authorized access.
- TVDE Operators should receive notifications about their company's licences, Drivers, Vehicles, and Fleet Manager activities.
- Admin users should receive notifications for relevant platform-level verification and compliance events.
- Notification delivery must not replace compliance enforcement.
- Expired mandatory documents must trigger the appropriate eligibility recalculation.
- Operator licence expiry must affect the operational eligibility of associated Drivers and Vehicles.
- Vehicle document expiry must affect the operational validity of related Driver-Vehicle assignments.
- Dispatch must enforce the updated eligibility status and must not rely only on notifications or Redis availability.
- Notification history must be preserved.
- The system must prevent duplicate notifications for the same event and configured notification period.
- Failed notification delivery must support retry handling.
- Scheduled jobs must be idempotent and safe to execute repeatedly.
- Notification and expiry monitoring failures must be logged and monitored.
- Notification preferences and delivery channels should be configurable where supported.

## Expected Result

The platform will automatically monitor important Driver, Operator, and Vehicle document expiry dates.

Drivers, Fleet Managers, TVDE Operators, and Admins will receive relevant notifications about upcoming expirations, expired documents, verification updates, and compliance issues.

The system will trigger eligibility recalculation when relevant documents or licences expire and ensure that Dispatch restrictions are enforced.

Notification history, delivery status, and expiry-related actions will remain available for auditing.