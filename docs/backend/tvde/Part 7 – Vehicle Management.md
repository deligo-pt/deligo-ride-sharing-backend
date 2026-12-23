# Part 7 – Vehicle Management

# Part 7: Vehicle Management

**Priority:** P0  
**Dependency:** Parts 2 and 3  
**Module:** Vehicle Management

## Overview

Vehicle registration and management must be handled separately from Driver registration.

Each Vehicle must belong to a specific TVDE Operator. The Operator can manage its own Vehicles directly, while authorized Fleet Managers can manage Vehicles belonging to their associated Operator according to their granted permissions.

The system must support vehicle information management, document upload, verification, approval, and expiry tracking.

Vehicle verification must remain separate from Driver-Vehicle assignment.

## Tasks

1. Create a separate `Vehicle` model.
2. Connect each Vehicle with its corresponding Operator.
3. Add vehicle information:
  - Make
  - Model
  - Registration plate
  - Vehicle category
  - Passenger capacity
  - Registration date
  - Registration information
  - Vehicle identification number (VIN), where applicable
4. Add insurance information:
  - Insurance provider
  - Policy number
  - Insurance start date
  - Insurance expiry date
  - Insurance document
5. Add inspection information:
  - Inspection type
  - Inspection date
  - Inspection expiry date
  - Inspection document
6. Add applicable TVDE vehicle registration information:
  - IMT registration details, where applicable
  - TVDE vehicle registration evidence
  - Relevant registration dates and validity information
7. Implement secure vehicle document upload and storage.
8. Add vehicle verification status management.
9. Implement vehicle review and approval functionality.
10. Add vehicle rejection with a mandatory reason.
11. Allow document replacement and resubmission.
12. Track document validity and expiry dates.
13. Implement vehicle suspension and deactivation.
14. Maintain vehicle history and status change records.
15. Implement permission-based Vehicle management for Operators and Fleet Managers.
16. Maintain audit logs for vehicle creation, updates, document verification, and status changes.

## Vehicle Status

- DRAFT
- PENDING_REVIEW
- APPROVED
- REJECTED
- EXPIRED
- SUSPENDED
- DEACTIVATED

## Vehicle Registration Workflow

1. An approved TVDE Operator or an authorized Fleet Manager opens the Vehicle management section.
2. The Operator or Fleet Manager selects the option to register a Vehicle.
3. The system verifies the User's Operator relationship and required permissions.
4. The Vehicle information is entered.
5. Required insurance, inspection, and TVDE-related information is provided.
6. Required vehicle documents are uploaded.
7. The Vehicle is submitted for review.
8. The Vehicle status changes to `PENDING_REVIEW`.
9. An authorized reviewer checks the Vehicle information and documents.
10. The reviewer approves or rejects the Vehicle.
11. If approved, the Vehicle status changes to `APPROVED`.
12. If rejected, the rejection reason is recorded and the Vehicle can be corrected and resubmitted.

## Vehicle Document Management

Each Vehicle document must maintain its own:

- Document category
- Document number, where applicable
- Issue date, where applicable
- Expiry date, where applicable
- Upload date
- Verification status
- Uploaded by
- Verification history

Possible document categories include:

- Vehicle Registration Certificate
- Insurance Certificate
- Periodic Inspection Certificate
- TVDE Registration Evidence
- Other legally required vehicle documents

## Important Notes

- Every Vehicle must belong to a specific Operator.
- The TVDE Operator can manage its own Vehicles directly.
- Fleet Managers can only manage Vehicles belonging to their associated Operator and within their granted permissions.
- Fleet Manager access must be validated using active Operator membership and permission checks.
- A Vehicle must not be managed by an unrelated Operator or Fleet Manager.
- Only approved and compliant Vehicles should be available for Driver assignment.
- Vehicle documents must have their own verification status and expiry information.
- Rejected documents must include a rejection reason.
- Replacing a document must preserve its previous versions and verification history.
- Expired insurance, inspection, or mandatory registration documents must affect Vehicle operational eligibility.
- A suspended or deactivated Operator must not be able to use its Vehicles for normal fleet operations.
- Vehicle approval must remain separate from Driver-Vehicle assignment.
- An approved Vehicle does not automatically become assigned to a Driver.
- Vehicle records and historical information must be preserved when a Vehicle is suspended, deactivated, or removed from active operations.
- Important vehicle management and verification actions must be recorded in the audit log.

## Expected Result

TVDE Operators can register, update, and manage their own Vehicles directly.

Authorized Fleet Managers can register and manage Vehicles belonging to their associated Operator according to their granted permissions.

The system will support vehicle verification, document management, expiry tracking, and historical records.

Approved and compliant Vehicles will be available for the Driver-Vehicle Assignment module.