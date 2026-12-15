# Part 4 – Driver Registration

# Part 4: Driver Registration

**Priority:** P0  
**Dependency:** Part 1, Part 2, Part 3  
**Module:** Driver Management

## Overview

The Driver module should support two registration methods:

1. Driver Self-Registration
2. Operator/Fleet Manager-Initiated Registration

Driver registration must remain separate from Operator association, document verification, and ride eligibility.

A Driver will have a separate `Driver` profile linked to a `User` account with the `DRIVER` role.

A Driver can register independently or be invited by a TVDE Operator or an authorized Fleet Manager. However, completing registration does not automatically associate the Driver with an Operator or make the Driver eligible for rides.

## Tasks

1. Create a separate `Driver` model/profile.
2. Link the Driver profile to its corresponding `User` account.
3. Add personal information:
  - First name
  - Last name
  - Date of birth
  - Nationality
  - Phone number
  - Email
  - NIF
  - Address
  - Profile photo
4. Add professional information:
  - Driving licence number
  - Licence category
  - Licence issue date
  - Licence expiry date
  - Group 2 qualification information
  - CMTVDE or qualifying CMT information
  - IMT TVDE registration number
5. Implement phone and email verification.
6. Implement secure document upload for required registration documents.
7. Add Driver registration status management.
8. Implement Driver profile update functionality.
9. Implement registration submission.
10. Allow Drivers to register independently.
11. Allow approved TVDE Operators to invite and onboard Drivers directly.
12. Allow authorized Fleet Managers to invite and onboard Drivers according to their granted permissions.
13. Support invitations for both new Users and existing Users.
14. Prevent duplicate Driver profiles and duplicate User account creation.
15. Maintain audit logs for important registration and profile changes.

## Registration Methods

### 1\. Driver Self-Registration

1. Driver creates a User account with the `DRIVER` role.
2. Driver verifies their phone number or email.
3. Driver completes personal information.
4. Driver provides professional information.
5. Driver uploads the required documents.
6. Driver reviews the submitted information.
7. Driver submits the registration.
8. The registration status changes to `REGISTRATION_SUBMITTED`.

After registration, the Driver can proceed with the required document verification and Operator association processes.

### 2\. Operator/Fleet Manager-Initiated Registration

1. An approved TVDE Operator or an authorized Fleet Manager logs in.
2. The Operator or Fleet Manager selects the option to invite a Driver.
3. The inviter provides the Driver's contact information.
4. The system sends an invitation to the Driver.
5. The Driver accepts the invitation.
6. If the Driver already has a User account, the invitation is linked to that account.
7. If the Driver does not have an account, they complete User account registration with the `DRIVER` role.
8. The Driver verifies their phone number or email.
9. The Driver completes personal and professional information.
10. The Driver uploads the required documents.
11. The Driver submits their registration.
12. The Driver proceeds with the required Operator association process.

The invitation must be associated with the Operator that initiated it. If a Fleet Manager sends the invitation, the system must verify that the Manager has an active membership and the required permission under that Operator.

## Registration Status

- INVITED
- REGISTRATION_PENDING
- PROFILE_INCOMPLETE
- REGISTRATION_SUBMITTED
- REGISTRATION_COMPLETED

## Important Notes

- Driver registration must be separate from Operator association and ride eligibility.
- A Driver must have a separate `Driver` profile linked to a `User` account with the `DRIVER` role.
- Personal authentication information must remain separate from Driver business and professional information.
- A Driver can register independently without being associated with an Operator initially.
- An approved TVDE Operator can directly invite and onboard Drivers.
- An authorized Fleet Manager can invite and onboard Drivers only within their assigned Operator and granted permissions.
- Fleet Manager-initiated registration must verify the Manager's active Operator membership and relevant permissions.
- Accepting an invitation does not automatically establish a completed Driver-Operator association.
- Driver-Operator association must be handled separately through the Driver-Operator Association module.
- A Driver may have an existing User account. The system must link that account instead of creating a duplicate account.
- A Driver must complete the required document verification and Operator association process before becoming eligible for rides.
- `REGISTRATION_COMPLETED` means the Driver has completed the registration requirements. It does not mean the Driver is verified, associated with an Operator, or eligible for rides.
- Driver profile updates must be handled through appropriate authorization checks.
- Important registration, invitation, and profile changes must be recorded in the audit log.

## Expected Result

Drivers can register independently or through an invitation from a TVDE Operator or an authorized Fleet Manager.

Each Driver will have a separate profile linked to a User account.

The system will support Driver registration, contact verification, profile completion, and registration submission while keeping document verification, Operator association, and ride eligibility as separate processes.