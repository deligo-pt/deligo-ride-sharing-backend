# Part 1 – Basic Backend Setup

**Priority:** P0  
**Module:** Backend Foundation

## Overview

Before starting the TVDE Operator, Fleet Manager, and Driver modules, we need to prepare the common backend structure.

The platform will support six user roles. A TVDE Operator will manage their company, Drivers, Vehicles, and multiple Fleet Managers. Fleet Managers will work under an assigned TVDE Operator and manage resources according to their permissions.

The backend foundation must support this structure from the beginning.

## Tasks

1. Configure the following User roles:
  - CUSTOMER
  - DRIVER
  - TVDE_OPERATOR
  - FLEET_MANAGER
  - ADMIN
  - SUPER_ADMIN
2. Set up authentication and authorization for all user roles.
3. Implement role-based access control (RBAC).
4. Set up account status management.
5. Prepare secure file upload functionality for profile images and required documents.
6. Set up the notification structure for user invitations, approvals, document updates, and other system activities.
7. Implement audit logging for important user and management actions.
8. Add common request validation.
9. Set up centralized error handling.
10. Prepare database transaction utilities.
11. Prepare the backend structure to support the relationship between TVDE Operators and Fleet Managers.
12. Ensure that a TVDE Operator can appoint and manage multiple Fleet Managers.
13. Prepare permission handling so Fleet Managers can only access resources belonging to their assigned Operator and within their granted permissions.

## Important Notes

- The platform must support six User roles, including TVDE_OPERATOR.
- The TVDE Operator's company information, licence details, and business records must be stored in a separate `Operator` entity.
- A TVDE_OPERATOR User account must be linked to its corresponding Operator entity.
- A TVDE Operator can appoint multiple Fleet Managers.
- Fleet Managers must be linked to an Operator through a separate membership relationship, such as `OperatorMember`.
- Fleet Managers must not access another Operator's Drivers, Vehicles, or other business data.
- The TVDE Operator must be able to manage their own Drivers and Vehicles directly, without requiring a Fleet Manager.
- User authentication information must remain separate from Driver and Operator business profiles.
- All protected APIs must have proper authentication, role authorization, Operator-level access control, and permission checks.
- Role-based authorization alone is not sufficient. The backend must also verify resource ownership and Operator membership.

## Expected Result

The basic backend structure will be ready for the TVDE Operator, Fleet Manager, and Driver modules.

The system will support six user roles, separate Operator business records, multiple Fleet Managers under one Operator, and secure role-based and Operator-level access control.