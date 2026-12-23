# Part 6 – Driver-Operator Association

# Part 6: Driver-Operator Association Management

**Priority:** P0  
**Dependency:** Parts 2, 3, and 4  
**Module:** Driver-Operator Association

## Overview

This part connects the Driver and TVDE Operator modules.

A Driver must have a valid association with an approved and licensed TVDE Operator before becoming eligible for rides.

The association represents the business and contractual relationship between a Driver and an Operator.

An association can be initiated by the TVDE Operator, an authorized Fleet Manager, or the Driver if the business rules allow it.

The system must maintain a separate association record with consent, contractual information, approval status, and complete association history.

## Tasks

1. Create a separate `DriverOperatorAssociation` model.
2. Link each association to the corresponding Driver and Operator.
3. Implement Operator-initiated Driver invitations.
4. Allow authorized Fleet Managers to initiate Driver invitations according to their granted permissions.
5. Allow Drivers to accept or reject association invitations.
6. Support Driver-initiated association requests if required by the business rules.
7. Record Driver consent and acceptance timestamps.
8. Record contractual information:
  - Contract type
  - Contract reference or number
  - Contract start date
  - Contract end date, where applicable
  - Contract document
  - Contract status
9. Implement association review and approval.
10. Allow the Operator or an authorized representative to confirm the association according to the granted permissions.
11. Add association status management.
12. Implement association suspension and termination.
13. Support termination requests and approval where required.
14. Maintain complete association history.
15. Prevent unauthorized or invalid associations.
16. Validate Operator approval status and IMT licence validity before activating an association.
17. Maintain audit logs for invitations, consent, approvals, suspensions, and terminations.

## Association Status

- INVITED
- PENDING_ACCEPTANCE
- PENDING_REVIEW
- ACTIVE
- REJECTED
- TERMINATION_REQUESTED
- TERMINATED
- SUSPENDED

## Driver-Operator Association Workflow

### 1\. Operator/Fleet Manager-Initiated Association

1. An approved TVDE Operator or an authorized Fleet Manager accesses the Driver management section.
2. The Operator or Fleet Manager selects an existing Driver.
3. The system verifies the user's Operator membership and relevant permissions when the invitation is initiated by a Fleet Manager.
4. The Operator or Fleet Manager sends an association invitation to the Driver.
5. The system creates a `DriverOperatorAssociation` record.
6. The association status changes to `INVITED` or `PENDING_ACCEPTANCE`.
7. The Driver receives an invitation notification.
8. The Driver reviews the association details and contractual information.
9. The Driver accepts or rejects the invitation.
10. If accepted, the system records the Driver's consent and changes the status to `PENDING_REVIEW` when further review is required.
11. The Operator or authorized representative reviews and confirms the association.
12. The system validates the Operator's approval and licence validity.
13. Once all required conditions are satisfied, the association status changes to `ACTIVE`.

### 2\. Driver-Initiated Association

1. The Driver selects an Operator from the available approved Operators, if this functionality is enabled.
2. The Driver submits an association request.
3. The system creates a `DriverOperatorAssociation` record.
4. The association status changes to `PENDING_REVIEW`.
5. The Operator receives a notification.
6. The Operator reviews the Driver's information and contractual requirements.
7. The Operator approves or rejects the request.
8. If approved and all required conditions are satisfied, the association status changes to `ACTIVE`.

## Association Termination Workflow

1. The Driver or Operator initiates a termination request.
2. The system records the termination request and relevant details.
3. The other party is notified when required.
4. The association is reviewed or confirmed according to the applicable business rules.
5. Once termination is confirmed, the association status changes to `TERMINATED`.
6. The association history remains available for authorized users.
7. The Driver account and Driver profile remain intact.

## Important Notes

- A Driver must provide explicit consent before an association becomes active.
- A Driver must not be associated with an Operator without completing the required association workflow.
- Every association must link one Driver with one Operator.
- Fleet Managers can initiate or manage associations only within their assigned Operator and granted permissions.
- The TVDE Operator must retain control over its Driver associations.
- A Fleet Manager must not approve an association unless the Operator has explicitly granted the required permission.
- Only an approved Operator with a valid IMT TVDE licence can establish an active Driver association.
- Operator suspension, deactivation, or licence expiry must affect the operational validity of its Driver associations.
- Association termination or suspension must not delete the Driver account or historical records.
- Previous association records must remain available for audit and compliance purposes.
- The system must prevent duplicate active associations unless multiple simultaneous Operator associations are explicitly permitted by the applicable business and legal rules. **ADR-014:** in Release 1 a Driver has at most one active Operator association. The rule is revisited in Release 2.
- Driver-Operator association must remain separate from Driver-Vehicle assignment.
- An active association alone does not make a Driver eligible for rides. Required document verification, valid qualifications, and a compliant vehicle assignment must also be considered.
- All association actions must be recorded with the responsible User, timestamps, and relevant status changes.

## Expected Result

Drivers can be associated with approved TVDE Operators through a controlled and auditable process.

TVDE Operators can manage their Driver associations directly, while authorized Fleet Managers can perform permitted association activities.

The system will record Driver consent, contractual information, association status, and complete association history while preserving the Driver's account independently of the association.

## ADR Alignment (Phase 4)

- **Authority (ADR-009).** An Operator's or Fleet Manager's authority over a Driver covers the association only. It does not extend to the Driver's account status (Part 4 addendum §4A.4).
- **Driver account.** An invitation must not activate an association for a Driver whose account is not `ACTIVE` or `PENDING_ACTIVATION`. Association and assignment records are kept when a Driver is deactivated, and the Operator is notified (Part 4 addendum §4A.8, Q-DA-5).
- **Identifiers (ADR-002).** `driverId` is `Driver.id`.
