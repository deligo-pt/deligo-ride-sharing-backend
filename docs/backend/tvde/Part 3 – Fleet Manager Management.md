# Part 3 – Fleet Manager Management

# Part 3: Fleet Manager Management

**Priority:** P0  
**Dependency:** Part 2  
**Module:** Fleet Manager Management

## Overview

After implementing TVDE Operator Management, we can start Fleet Manager registration and management.

A Fleet Manager is a User with the `FLEET_MANAGER` role who is appointed by a TVDE Operator to manage Drivers and Vehicles within that Operator's company.

A Fleet Manager must be associated with an approved TVDE Operator through a separate membership relationship, such as `OperatorMember`.

The system must support multiple Fleet Managers under a single Operator. Each Fleet Manager can access only the Operator's resources and perform actions allowed by their granted permissions.

## Tasks

1. Create a Fleet Manager profile or management structure.
2. Implement the `OperatorMember` relationship between User and Operator.
3. Allow an approved TVDE Operator to invite multiple Fleet Managers.
4. Implement Fleet Manager invitation functionality.
5. Add invitation acceptance and rejection.
6. Implement invitation expiry and resend functionality.
7. Implement contact verification, such as email or phone OTP verification.
8. Allow an invited Fleet Manager to connect an existing User account or create a new User account.
9. Assign the `FLEET_MANAGER` role to newly registered Fleet Manager accounts.
10. Add Fleet Manager membership status management.
11. Implement permission management for each Fleet Manager.
12. Allow Operators to grant, update, and revoke Fleet Manager permissions.
13. Restrict Fleet Manager access to the associated Operator's Drivers, Vehicles, and other authorized business data.
14. Implement Fleet Manager suspension and deactivation.
15. Allow an Operator to remove a Fleet Manager from its company.
16. Maintain audit logs for invitations, membership changes, permission updates, and important management actions.

## Fleet Manager Status

- INVITED
- PENDING_VERIFICATION
- ACTIVE
- SUSPENDED
- DEACTIVATED

## Fleet Manager Membership and Invitation Workflow

1. An approved TVDE Operator logs in to the platform.
2. The Operator opens the Fleet Manager management section.
3. The Operator enters the Fleet Manager's contact information and sends an invitation.
4. The system creates an `OperatorMember` record with the initial status `INVITED`.
5. The invited person receives an invitation notification.
6. The invited person can accept or reject the invitation.
7. If the person accepts, they must verify their contact information if verification is required.
8. The person can log in using an existing User account or complete registration to create a new account.
9. The system assigns the `FLEET_MANAGER` role when required and links the User to the Operator through `OperatorMember`.
10. The membership status changes to `ACTIVE` after all required steps are completed.
11. The Operator grants the required permissions to the Fleet Manager.
12. The Fleet Manager can access the Operator's resources according to their active membership and permissions.

## Fleet Manager Permissions

The permission system should support granular access control.

Possible permission groups include:

- **Driver Management**
  - View Drivers
  - Add Drivers
  - Update Driver information
  - Manage Driver documents
  - Manage Driver-Operator associations
- **Vehicle Management**
  - View Vehicles
  - Add Vehicles
  - Update Vehicle information
  - Manage Vehicle documents
  - Manage Driver-Vehicle assignments
- **Operational Management**
  - View fleet operational status
  - Manage permitted operational activities
- **Document Management**
  - View documents
  - Upload documents
  - Update document information

The Operator should be able to grant only the permissions required for each Fleet Manager's responsibilities.

## Important Notes

- A Fleet Manager must be associated with an approved TVDE Operator.
- A Fleet Manager is a User with the `FLEET_MANAGER` role, not a separate business entity.
- The `OperatorMember` relationship must be maintained separately from the User and Operator models.
- One Operator can appoint multiple Fleet Managers.
- A Fleet Manager may have an active membership only for the Operator that appointed them, unless the business rules explicitly allow multiple Operator memberships. **ADR-014:** a Fleet Manager may belong to multiple Operators. Each membership is a separate `OperatorMember` record, and every request is scoped to one explicit Operator (Part 23 (Authentication) §6.4).
- Fleet Managers must only access resources belonging to their associated Operator.
- Fleet Manager access must be checked using both role authorization and Operator membership.
- A Fleet Manager must not approve, modify, or manage their own Operator's IMT licence verification.
- Only the Operator or an authorized Admin can manage Operator-level verification and licensing status.
- Fleet Manager permissions must be checked for every protected management action.
- The Operator can manage its own Drivers and Vehicles directly without requiring a Fleet Manager.
- Suspending or deactivating a Fleet Manager must not delete the Operator, Drivers, Vehicles, or historical records.
- Removing a Fleet Manager must revoke their access to the Operator's resources.
- Changes to membership status and permissions must be recorded in the audit log.
- If the associated Operator is suspended, expired, or deactivated, Fleet Managers must not be able to perform normal fleet management operations.

## Expected Result

An approved TVDE Operator can invite and manage multiple Fleet Managers.

Fleet Managers can accept invitations, verify their contact information, and access the platform through existing or newly created User accounts.

Once activated, a Fleet Manager can manage the Drivers and Vehicles belonging to their associated Operator, subject to the permissions granted by that Operator.

The system will enforce Operator-level data isolation and permission-based access control.