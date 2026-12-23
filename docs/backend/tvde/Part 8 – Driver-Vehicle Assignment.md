# Part 8 – Driver-Vehicle Assignment

# Part 8: Driver-Vehicle Assignment

**Priority:** P0  
**Dependency:** Parts 6 and 7  
**Module:** Driver-Vehicle Assignment

## Overview

After implementing Driver and Vehicle management, we need to connect them through a separate assignment process.

A Driver must be assigned to an approved and compliant Vehicle belonging to the same TVDE Operator.

The TVDE Operator can manage Driver-Vehicle assignments directly, while authorized Fleet Managers can perform assignments according to their granted permissions.

The assignment process must validate Driver eligibility requirements, Operator relationships, and Vehicle compliance before creating an assignment.

## Tasks

1. Create a separate `DriverVehicleAssignment` model.
2. Link each assignment to a Driver, Vehicle, and Operator.
3. Allow the TVDE Operator to select a Driver for assignment.
4. Allow authorized Fleet Managers to select a Driver.
5. Allow the Operator or authorized Fleet Manager to select an approved Vehicle.
6. Validate the Driver's active Operator association.
7. Validate that the Driver and Vehicle belong to the same Operator.
8. Check Driver compliance requirements before assignment.
9. Check Driver document and qualification validity.
10. Check Vehicle approval and operational status.
11. Validate mandatory Vehicle document validity, including insurance and inspection.
12. Create the Driver-Vehicle assignment.
13. Allow authorized users to update or change assignments.
14. Maintain complete assignment history.
15. Implement assignment suspension and termination.
16. Prevent invalid or conflicting active assignments.
17. Maintain audit logs for assignment creation, changes, suspension, and termination.

## Assignment Workflow

1. The TVDE Operator or an authorized Fleet Manager opens the Driver-Vehicle Assignment section.
2. The User selects a Driver.
3. The system verifies that the Driver has an active association with the Operator.
4. The User selects an approved Vehicle belonging to the same Operator.
5. The system validates the Driver's eligibility requirements:
  - Active Driver-Operator association
  - Required verified documents
  - Valid driving licence
  - Valid Group 2 qualification, where applicable
  - Valid CMTVDE or qualifying CMT, where applicable
  - Other required professional qualifications
6. The system validates the Vehicle:
  - Approved Vehicle status
  - Valid insurance
  - Valid inspection
  - Valid applicable TVDE registration
  - No active suspension or operational restriction
7. The system checks whether the Driver or Vehicle already has a conflicting active assignment.
8. If all validations pass, the system creates the assignment.
9. The assignment status changes to `ACTIVE`.
10. The system records who created the assignment and when it was created.

## Assignment Management

### Assignment Changes

1. An authorized Operator or Fleet Manager selects an existing active assignment.
2. The User initiates an assignment change.
3. The system validates the replacement Driver or Vehicle.
4. The existing assignment is terminated or closed according to the business rules.
5. A new assignment record is created.
6. The system preserves the previous assignment history.

### Assignment Termination

1. An authorized User initiates assignment termination.
2. The system records the termination reason and timestamp.
3. The assignment status changes to `TERMINATED`.
4. The Driver and Vehicle become available for another assignment if they remain eligible and compliant.

## Important Notes

- A Driver must not be assigned an unapproved or non-compliant Vehicle.
- The Driver must have an active association with the same Operator that owns the Vehicle.
- The Driver and Vehicle must satisfy all required Operator relationship checks.
- Only authorized Operators and Fleet Managers can create or modify assignments.
- Fleet Manager actions must be restricted by active Operator membership and granted permissions.
- Driver eligibility must be checked before creating an assignment.
- Vehicle approval status and mandatory document validity must be checked before assignment.
- An approved Vehicle does not automatically mean it is available for assignment.
- The system must define whether a Driver can have multiple active Vehicle assignments. **ADR-014:** in Release 1 a Driver has at most one active Vehicle assignment.
- The system must also define whether a Vehicle can be assigned to multiple Drivers simultaneously. **ADR-014:** in Release 1 a Vehicle has at most one active Driver at a time. Both rules are revisited in Release 2.
- Assignment changes must preserve previous records rather than overwrite assignment history.
- Terminating an assignment must not delete the Driver or Vehicle records.
- If a Driver's Operator association becomes inactive, or the Vehicle becomes suspended or non-compliant, the assignment must no longer be considered operationally valid.
- Assignment history must remain available for authorized users and audit purposes.
- Important assignment actions must be recorded with the responsible User, timestamps, and relevant changes.

## Expected Result

TVDE Operators can assign approved Vehicles to their associated Drivers directly.

Authorized Fleet Managers can manage Driver-Vehicle assignments within their assigned Operator and granted permissions.

The system will validate Driver and Vehicle compliance, enforce Operator-level ownership rules, prevent invalid assignments, and maintain complete assignment history.

## ADR Alignment (Phase 4)

- **Driver account (ADR-009).** Assignments are kept when a Driver is deactivated or suspended. The assignment is not valid for dispatch while eligibility is not `ELIGIBLE` (Part 9).
- **Identifiers (ADR-002).** `driverId` is `Driver.id`.
