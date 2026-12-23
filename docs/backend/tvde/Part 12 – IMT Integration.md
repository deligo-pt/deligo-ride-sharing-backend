# Part 12 – IMT Integration

# Part 12: IMT Integration & Verification

**Priority:** P1  
**Dependency:** Parts 2, 4, 5, 6, 7, and 9  
**Module:** IMT Integration

## Overview

We need to investigate the available IMT integration options before starting implementation.

The goal is to verify relevant TVDE registration, licence, and vehicle information through an official and authorized method.

The integration should support the verification of Driver, Operator, and Vehicle information where technically possible and legally authorized.

Since official API availability and access requirements have not yet been confirmed, the platform must not depend on an assumed IMT integration.

Manual verification must remain available as an alternative.

## Potential Integration Areas

### 1\. Driver Verification

- Driver IMT TVDE registration verification.
- CMTVDE or qualifying CMT verification, where supported.
- Relevant professional qualification information.
- Driver registration validity.

### 2\. Operator Verification

- TVDE Operator licence verification.
- Operator licence number validation.
- Licence status verification.
- Licence validity and expiry information.

### 3\. Vehicle Verification

- TVDE vehicle registration verification.
- Vehicle registration information.
- Relevant vehicle authorization and validity information.

### 4\. Regulatory Data Sharing

- Available official regulatory data.
- Authorized verification services.
- Applicable data exchange mechanisms.
- Regulatory reporting requirements, where applicable.

## Tasks

### Phase 1: Integration Research

1. Investigate whether IMT provides official APIs or other electronic verification services.
2. Identify the official IMT systems or services available for TVDE-related verification.
3. Confirm whether the platform is eligible to access those services.
4. Identify the authorization, registration, and approval requirements.
5. Determine whether a formal agreement or institutional authorization is required.
6. Review the available technical documentation.
7. Identify the available data fields and verification capabilities.
8. Understand authentication and authorization requirements.
9. Check API rate limits and usage restrictions, where applicable.
10. Investigate data update frequency and reliability.
11. Identify applicable data protection and privacy requirements.

### Phase 2: Integration Planning

12. Define the integration architecture based on confirmed IMT capabilities.
13. Identify which Driver, Operator, and Vehicle information can be verified automatically.
14. Define the mapping between platform records and official IMT records.
15. Define how verification results will update internal records.
16. Define API failure, timeout, and retry handling.
17. Define integration logging and audit requirements.
18. Prepare a manual verification workflow for information that cannot be verified automatically.

### Phase 3: Implementation

19. Implement the official IMT integration if authorized access is available.
20. Implement secure API authentication.
21. Implement Driver TVDE registration verification where supported.
22. Implement Operator licence verification where supported.
23. Implement Vehicle TVDE registration verification where supported.
24. Store verification results and relevant reference information.
25. Handle API failures, unavailable services, and invalid responses.
26. Implement retry handling for temporary integration failures.
27. Maintain manual verification functionality.
28. Integrate verified information with the Driver Eligibility service.
29. Maintain verification history and audit logs.

## Integration Verification Status

The platform should maintain a clear verification status for each integration request.

Suggested statuses:

- NOT_VERIFIED
- PENDING
- VERIFIED
- FAILED
- MANUAL_REVIEW_REQUIRED

These statuses should represent the verification result, not replace the existing Driver, Operator, Vehicle, or document statuses.

## IMT Verification Workflow

1. The platform identifies a Driver, Operator, or Vehicle requiring IMT verification.
2. The system checks whether an authorized automatic verification method is available.
3. If available, the platform sends the required information through the official integration.
4. The integration processes the request and receives the response.
5. The system validates and interprets the response.
6. The verification result and relevant reference information are stored.
7. The corresponding internal verification record is updated.
8. If automatic verification is unavailable or unsuccessful, the record is marked for manual review where appropriate.
9. An authorized reviewer performs the manual verification using an accepted official source or document.
10. The reviewer records the verification result, evidence, and verification date.
11. The Eligibility service recalculates Driver eligibility when the verified information affects eligibility.
12. All verification activities are recorded in the audit history.

## Manual Verification

If official API access is unavailable, the platform must support manual verification.

The manual workflow should allow authorized reviewers to:

- Review submitted Driver, Operator, and Vehicle information.
- Verify information using accepted official IMT sources or documents.
- Record the verification result.
- Upload or reference supporting evidence where appropriate.
- Record the reviewer and verification date.
- Record notes or reasons for failed verification.
- Schedule re-verification when necessary.

Manual verification must follow the platform's authorized review and approval process.

## Important Notes

- Do not assume that an official IMT API is available.
- Do not begin API implementation before confirming official technical specifications and access authorization.
- Only official and legally authorized verification methods should be used.
- The platform must not attempt to access restricted IMT systems without authorization.
- The integration must support only the data fields and operations officially made available.
- IMT integration must not become a mandatory dependency for the initial Driver Eligibility implementation.
- Manual verification must remain available if automatic verification is unsupported or unavailable.
- An API timeout or temporary failure must not automatically be treated as a successful verification.
- Integration failures must not silently change a Driver, Operator, or Vehicle verification status to approved.
- Verification results must include their source, timestamp, and relevant reference information.
- Sensitive personal and business information must be handled according to applicable data protection requirements.
- IMT verification results must be integrated with the centralized Driver Eligibility service.
- A change in verified licence or registration information must trigger the appropriate eligibility recalculation.
- All automatic and manual verification activities must be auditable.
- The platform must distinguish between verification of a TVDE Operator licence and verification of an electronic platform operator licence. These represent different regulatory activities.

## Expected Result

The platform will have a documented and validated approach for integrating with official IMT verification services.

Where authorized API access or another electronic verification method is available, the platform can automatically verify relevant Driver, Operator, and Vehicle information.

Where automatic verification is unavailable, authorized reviewers can complete the verification manually.

The Driver Eligibility service will be able to use verified information from either method without depending on an unconfirmed IMT integration.

## ADR Alignment (Phase 4)

- **Re-check on profile change (ADR-009).** This module consumes `driver.profile.updated` (Part 4 addendum §4A.9). When the IMT number or another field it verifies changes, the IMT verification status is reset and re-run.
- **Identifiers (ADR-002).** `driverId` is `Driver.id`.
