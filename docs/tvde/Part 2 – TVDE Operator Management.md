# Part 2 – TVDE Operator Management

# Part 2: TVDE Operator Management

**Priority:** P0  
**Dependency:** Part 1  
**Module:** TVDE Operator Management

## Overview

Before creating Fleet Manager accounts, we need to implement the TVDE Operator module.

A TVDE Operator is a registered business entity licensed by IMT to operate TVDE services. The Operator is responsible for managing its Drivers and Vehicles.

The platform will maintain a separate `Operator` entity for company information, licensing details, verification status, and business records.

A `TVDE_OPERATOR` User account must be linked to its corresponding Operator entity. The Operator account holder can manage the company's Drivers and Vehicles directly and appoint multiple Fleet Managers to manage these resources.

## Tasks

1. Create a separate `Operator` model.
2. Link a `TVDE_OPERATOR` User account to its corresponding Operator entity.
3. Add company information:
  - Legal company name
  - Company registration number
  - NIF
  - Registered address
  - Contact email
  - Contact phone
4. Add IMT TVDE Operator licence information:
  - IMT licence number
  - Licence issue date
  - Licence expiry date
  - Licence document
5. Implement company document upload and storage.
6. Add Operator verification status management.
7. Implement the Operator registration workflow.
8. Allow the Operator account holder to submit company information and required documents.
9. Create Admin review functionality.
10. Implement Operator approval and rejection workflows.
11. Allow Admin to request additional information or documents when necessary.
12. Track licence validity and expiry.
13. Implement Operator suspension and deactivation functionality.
14. Maintain an audit log for important Operator registration, verification, and status changes.
15. Prepare the relationship structure so an approved Operator can appoint multiple Fleet Managers.
16. Allow an approved Operator to manage its own Drivers and Vehicles directly.

## Operator Status

- DRAFT
- SUBMITTED
- UNDER_REVIEW
- APPROVED
- REJECTED
- SUSPENDED
- DEACTIVATED

## Operator Registration Workflow

1. A User with the `TVDE_OPERATOR` role registers or accesses their account.
2. The User creates or accesses the corresponding Operator business profile.
3. The Operator account holder provides company information and IMT licence details.
4. Required company and licence documents are uploaded.
5. The Operator submits the registration for verification.
6. The Operator status changes to `SUBMITTED`.
7. Admin reviews the submitted information and documents.
8. Admin can approve, reject, or request additional information.
9. Once approved, the Operator status changes to `APPROVED`.
10. The approved Operator can manage Drivers and Vehicles and appoint multiple Fleet Managers.

## Important Notes

- `TVDE_OPERATOR` is a User role, while `Operator` is a separate business entity.
- The TVDE_OPERATOR User account must be linked to its corresponding Operator entity.
- Company information and IMT licence details must be stored in the `Operator` entity, not directly in the User model.
- Only an approved Operator with a valid licence should be allowed to manage an active fleet and perform operational activities.
- An approved Operator can manage its own Drivers and Vehicles without requiring a Fleet Manager.
- An Operator can appoint multiple Fleet Managers under its company.
- Fleet Manager membership and permissions will be handled separately through the Operator-Fleet Manager relationship.
- Operator verification must be handled separately from Fleet Manager account verification.
- Operator licence expiry or suspension must affect the operational eligibility of its associated Drivers and Vehicles.
- A suspended, expired, or deactivated Operator must not be able to continue normal fleet operations.
- Operator status changes must be reflected in related fleet operations and eligibility checks.
- Admin must be able to review Operator information, documents, and licence validity.
- Important status changes and verification actions must be recorded in the audit log.

## Expected Result

Admin can review, approve, reject, suspend, and deactivate TVDE Operators.

Each `TVDE_OPERATOR` User account will be linked to a separate Operator business entity.

Approved Operators with valid IMT licences can manage their own Drivers and Vehicles and proceed with Fleet Manager onboarding.

The system will support multiple Fleet Managers under one Operator while maintaining proper company-level access control.