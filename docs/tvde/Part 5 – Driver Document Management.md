# Part 5 – Driver Document Management

# Part 5: Driver Document Management & Verification

**Priority:** P0  
**Dependency:** Part 4  
**Module:** Driver Document Management

## Overview

After implementing Driver registration, we need to implement secure document upload and verification.

Each Driver document must have its own verification status, expiry information, version history, and verification history.

The system must allow Drivers to upload required documents during registration or later. Authorized Operators, Fleet Managers, and Admin reviewers can access documents according to their roles and permissions.

Document verification must remain separate from Driver registration, Operator association, and ride eligibility.

## Tasks

1. Create a separate `DriverDocument` model.
2. Link each document to its corresponding Driver profile.
3. Implement secure document upload and storage.
4. Support required document categories.
5. Store document metadata, including:
  - Document category
  - Document number, where applicable
  - Issue date, where applicable
  - Expiry date, where applicable
  - Upload date
  - Uploaded by
  - Verification status
6. Implement document expiry date tracking.
7. Implement document review functionality.
8. Add document approve and reject functionality.
9. Add mandatory rejection reasons.
10. Allow Drivers to replace rejected or expired documents.
11. Implement document resubmission.
12. Maintain previous document versions.
13. Maintain a complete document verification history.
14. Implement notifications for document submission, approval, rejection, and expiry.
15. Implement document expiry monitoring.
16. Restrict document access based on User role, Operator membership, and granted permissions.
17. Maintain audit logs for document uploads, reviews, approvals, rejections, and replacements.

## Document Categories

- Identity Documents
- Driving Licence
- Group 2 Qualification
- CMTVDE / Qualifying CMT
- IMT TVDE Registration Evidence
- Criminal Record Documents, where applicable
- Profile Photo

## Document Status

- NOT_SUBMITTED
- SUBMITTED
- UNDER_REVIEW
- VERIFIED
- REJECTED
- EXPIRED
- RESUBMISSION_REQUIRED

## Document Verification Workflow

1. Driver uploads a required document.
2. The system validates the file type, file size, and required metadata.
3. The document is stored securely and linked to the Driver profile.
4. The document status changes to `SUBMITTED`.
5. An authorized reviewer accesses the document for verification.
6. The reviewer can:
  - Approve the document.
  - Reject the document with a mandatory reason.
  - Request resubmission when additional information or a replacement document is required.
7. If approved, the status changes to `VERIFIED`.
8. If rejected, the status changes to `REJECTED`, and the Driver is notified of the rejection reason.
9. The Driver uploads a replacement document when required.
10. The new document version goes through the verification process again.
11. The system retains previous document versions and their verification history.

## Document Expiry Workflow

1. The system monitors document expiry dates.
2. The system identifies documents approaching their expiry dates.
3. Notifications are sent to the Driver and relevant authorized management users.
4. When a document expires, its status changes to `EXPIRED`.
5. The Driver is required to upload a valid replacement document.
6. The replacement document must complete the verification process before it can be treated as valid.

## Important Notes

- Every document must belong to a specific Driver profile.
- Each document category must have its own verification status.
- Only authorized reviewers can approve or reject documents.
- A Fleet Manager can review or manage documents only when the associated Operator membership and granted permissions allow it.
- A TVDE Operator can access documents belonging to its associated Drivers according to the platform's authorization rules.
- Admin users with the appropriate permissions can review documents across Operators.
- Rejected documents must include a clear rejection reason.
- Previous document versions must not be deleted from verification history.
- Replacing a document must create a new version rather than overwrite the previous verification record.
- Sensitive documents must have restricted access.
- Document URLs must not be publicly accessible.
- Secure storage and controlled access must be used for sensitive files.
- Document approval does not automatically make a Driver eligible for rides.
- Driver eligibility must also consider Operator association, licence validity, vehicle assignment, and other applicable requirements.
- Expired or rejected mandatory documents must affect the Driver's eligibility according to the applicable business rules.
- All document verification actions must be recorded with reviewer information and timestamps.

## Expected Result

Drivers can securely upload and manage their required documents.

Authorized reviewers can review, approve, reject, or request resubmission of documents.

The system will maintain document versions, verification history, expiry tracking, and permission-based document access while keeping document verification separate from Driver registration and ride eligibility.

## ADR Alignment (Phase 4)

- **Registration review (ADR-008).** Completing a Driver registration is a separate Admin approval (`admin:driver:registration-review`, Part 4). Verifying a document does not complete a registration.
- **Profile changes (ADR-009).** This module consumes `driver.profile.updated` and `driver.profile.reverified` (Part 4 addendum §4A.7, §4A.9) to trigger document re-verification when a locked profile field changes.
- **Events (ADR-004).** Publishes `driver.document.verified`, `driver.document.expiring` and `driver.document.expired` (Platform Event Catalogue §5.3). Expiry detection itself is scheduled in Part 33 (Background Jobs). `driverId` is `Driver.id` (ADR-002).
