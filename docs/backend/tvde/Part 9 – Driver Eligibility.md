# Part 9 – Driver Eligibility

# Part 9: Driver Eligibility Management

**Priority:** P0  
**Dependency:** Parts 2, 5, 6, 7, and 8  
**Module:** Driver Eligibility

## Overview

This is one of the most important parts of the platform.

We need a centralized Driver Eligibility service to determine whether a Driver is eligible to receive and perform rides.

Completing registration, verifying an individual document, or activating a Driver account must not automatically make the Driver eligible for rides.

Eligibility must be determined by evaluating the Driver's account, registration, professional qualifications, documents, Operator association, contractual relationship, Vehicle, and Driver-Vehicle assignment.

The eligibility service must act as the centralized source for determining a Driver's operational eligibility across the platform.

## Eligibility Checks

The system must validate the following requirements:

### 1\. Driver Account and Registration

1. Driver account status. Read through `DriverAccountReader` (Part 4 §4A.9, ADR-009). Do not read the `Driver` row directly.
2. Driver registration status.
3. Required personal information.
4. Required professional information.
5. Applicable account restrictions.

### 2\. Driver Documents and Qualifications

6. Identity document verification.
7. Driving licence validity.
8. Group 2 qualification validity.
9. CMTVDE or qualifying CMT validity.
10. IMT TVDE registration validity.
11. Required criminal record checks, where applicable.
12. Other mandatory document and qualification requirements.

### 3\. Operator and Contractual Relationship

13. Operator approval status.
14. Operator IMT TVDE licence validity.
15. Active Driver-Operator association.
16. Required contractual relationship.
17. Contract validity, where applicable.
18. Applicable Operator or association restrictions.

### 4\. Vehicle and Assignment

19. Vehicle approval status.
20. Vehicle document validity.
21. Insurance validity.
22. Inspection validity.
23. Applicable TVDE vehicle registration validity.
24. Active Driver-Vehicle assignment.
25. Assignment validity and operational restrictions.

### 5\. Additional Compliance Requirements

26. Applicable legal and platform compliance restrictions.
27. Any active suspension or operational restriction affecting the Driver, Operator, Vehicle, or assignment.

## Eligibility Status

- NOT_ELIGIBLE
- ELIGIBILITY_REVIEW
- ELIGIBLE
- TEMPORARILY_BLOCKED

## Tasks

1. Create a centralized Driver Eligibility service.
2. Implement eligibility validation using Driver, Operator, Document, Association, Vehicle, and Assignment information.
3. Validate all required eligibility conditions.
4. Store the calculated eligibility status.
5. Store eligibility reasons explaining why a Driver is eligible or ineligible.
6. Identify missing, expired, rejected, or invalid requirements.
7. Implement automatic eligibility recalculation when relevant information changes.
8. Block Drivers who do not meet mandatory eligibility requirements.
9. Implement temporary eligibility blocking for applicable restrictions.
10. Maintain complete eligibility history.
11. Record the date and time of each eligibility calculation.
12. Record the relevant changes that triggered recalculation.
13. Provide an eligibility validation method for ride booking and dispatch operations.
14. Implement audit logging for eligibility status changes.
15. Ensure that eligibility checks use the latest available compliance information.

## Eligibility Calculation Workflow

1. A Driver registration, document, qualification, Operator association, Vehicle, assignment, or compliance record is created or updated.
2. The system triggers Driver eligibility recalculation.
3. The Eligibility service retrieves the relevant Driver information.
4. The service validates the Driver account and registration status.
5. The service checks personal information and professional qualifications.
6. The service validates required Driver documents and their expiry dates.
7. The service checks the associated Operator's approval status and IMT licence validity.
8. The service validates the active Driver-Operator association and contractual relationship.
9. The service checks Vehicle approval and mandatory document validity.
10. The service validates the active Driver-Vehicle assignment.
11. The service checks applicable compliance restrictions.
12. The service calculates the final eligibility status.
13. The system stores the eligibility result and relevant reasons.
14. The system records the eligibility calculation in the history.
15. The updated eligibility status becomes available to relevant platform modules.

## Eligibility Recalculation Triggers

Eligibility must be recalculated when relevant information changes.

Examples include:

- Driver account suspension or activation.
- Driver registration completion or update.
- Identity document approval, rejection, or expiry.
- Driving licence update or expiry.
- Group 2 qualification update or expiry.
- CMTVDE or qualifying CMT update or expiry.
- IMT TVDE registration update.
- Criminal record verification update, where applicable.
- Operator approval, suspension, or deactivation.
- Operator licence expiry or renewal.
- Driver-Operator association activation, suspension, or termination.
- Contract creation, update, expiry, or termination.
- Vehicle approval, suspension, or deactivation.
- Vehicle insurance or inspection expiry.
- Vehicle registration status change.
- Driver-Vehicle assignment creation, change, or termination.
- Any other relevant compliance restriction.

## Eligibility Reasons

The system should maintain structured eligibility reasons rather than relying only on a status value.

Examples:

- DRIVER_ACCOUNT_INACTIVE (the Driver account status is not `ACTIVE`)
- USER_ACCOUNT_INACTIVE (the `User` gate is closed, ADR-009)
- PROFILE_REVERIFICATION_REQUIRED (ADR-009)
- REGISTRATION_INCOMPLETE
- PERSONAL_INFORMATION_MISSING
- IDENTITY_DOCUMENT_NOT_VERIFIED
- DRIVING_LICENCE_EXPIRED
- GROUP_2_QUALIFICATION_INVALID
- CMTVDE_CERTIFICATE_INVALID
- IMT_REGISTRATION_INVALID
- CRIMINAL_RECORD_CHECK_REQUIRED
- OPERATOR_NOT_APPROVED
- OPERATOR_LICENCE_EXPIRED
- OPERATOR_SUSPENDED
- DRIVER_OPERATOR_ASSOCIATION_INACTIVE
- CONTRACT_MISSING
- CONTRACT_EXPIRED
- VEHICLE_NOT_APPROVED
- VEHICLE_DOCUMENT_EXPIRED
- VEHICLE_INSURANCE_EXPIRED
- VEHICLE_INSPECTION_EXPIRED
- DRIVER_VEHICLE_ASSIGNMENT_MISSING
- DRIVER_VEHICLE_ASSIGNMENT_INVALID
- COMPLIANCE_RESTRICTION_ACTIVE

The exact reason codes should be maintained centrally so that other modules can use them consistently.

**Driver account status mapping (ADR-009).** `PENDING_ACTIVATION` maps to `NOT_ELIGIBLE`. `SUSPENDED` maps to `TEMPORARILY_BLOCKED`. `DEACTIVATED` and `DELETED_ANONYMIZED` map to `NOT_ELIGIBLE`. All use `DRIVER_ACCOUNT_INACTIVE`. Part 9 owns the final mapping.

## Important Notes

- Driver eligibility must be calculated through a centralized service.
- Do not depend on a manually editable `isEligible` boolean as the source of truth.
- Eligibility must be determined from actual Driver, Operator, Document, Association, Contract, Vehicle, and Assignment information.
- Completing Driver registration does not automatically make a Driver eligible for rides.
- Activating a Driver account does not automatically make the Driver eligible.
- All mandatory eligibility conditions must be satisfied before the Driver becomes `ELIGIBLE`.
- Missing, expired, rejected, or invalid mandatory requirements must affect eligibility.
- A suspended or invalid Operator must affect the eligibility of its associated Drivers.
- An inactive Driver-Operator association must prevent the Driver from being eligible for rides under that Operator.
- An unapproved or non-compliant Vehicle must prevent the related Driver-Vehicle assignment from being considered valid.
- The system must support multiple eligibility reasons for a single Driver.
- Eligibility history must preserve previous statuses, reasons, calculation timestamps, and triggering events.
- Relevant changes must trigger eligibility recalculation.
- Eligibility must also be validated during ride booking and dispatch to prevent outdated eligibility information from allowing an invalid Driver to receive rides.
- If an eligibility calculation fails because required information is unavailable, the system must not treat the Driver as eligible.
- Eligibility calculation and status changes must be auditable.

## Expected Result

The platform will have a centralized Driver Eligibility service capable of automatically determining whether a Driver is eligible to receive rides.

The service will validate Driver registration, professional qualifications, documents, Operator approval, contractual relationship, Vehicle compliance, and Driver-Vehicle assignment.

Eligibility will be recalculated when relevant information changes, and the platform will prevent Drivers who do not meet mandatory requirements from receiving rides.

## ADR Alignment (Phase 4)

- **Event (ADR-004).** Part 9 publishes `driver.eligibility.changed` through the outbox when the stored eligibility status or its reasons change. Parts 10 and 14 and Notification consume it (Platform Event Catalogue §5.3). Part 9 consumes `driver.account.status.changed`, `driver.registration.status.changed` and `driver.profile.updated` as recalculation triggers.
- **Multiplicity (ADR-014).** In Release 1 eligibility evaluates one active Operator association and one active Vehicle assignment per Driver.
- **Identifiers (ADR-002).** `driverId` is `Driver.id`.
- **In-flight rides (ADR-005).** A change to `TEMPORARILY_BLOCKED` or `NOT_ELIGIBLE` blocks new offers and assignments. It never cancels an `IN_PROGRESS` ride (Part 13 §6.5).
