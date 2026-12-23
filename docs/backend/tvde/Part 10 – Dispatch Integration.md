# Part 10 – Dispatch Integration

# Part 10: Driver Eligibility & Dispatch Integration

**Priority:** P0  
**Dependency:** Part 9  
**Module:** Dispatch Integration

## Overview

After implementing the Driver Eligibility service, we need to integrate it with the ride dispatch system.

Only Drivers who satisfy all mandatory eligibility requirements should be available to receive new ride requests.

The Dispatch system must use the centralized Driver Eligibility service to validate Drivers before including them in driver search results or sending ride requests.

Redis availability and location records must remain consistent with the Driver's current eligibility and operational status.

## Tasks

1. Integrate the Driver Eligibility service with the Dispatch system.
2. Check Driver eligibility before including a Driver in dispatch search results.
3. Prevent ineligible Drivers from receiving new ride requests.
4. Validate Driver eligibility before sending a ride request.
5. Remove ineligible Drivers from Redis availability records.
6. Remove or invalidate relevant Redis location and dispatch records when a Driver becomes ineligible.
7. Recheck eligibility when relevant Driver, Operator, Document, Vehicle, or Assignment status changes.
8. Handle suspended Drivers.
9. Handle expired or rejected mandatory documents.
10. Handle suspended, expired, or deactivated Operators.
11. Handle inactive Driver-Operator associations.
12. Handle invalid or terminated Driver-Vehicle assignments.
13. Prevent stale Redis records from making ineligible Drivers available for dispatch.
14. Keep the reason for eligibility blocking.
15. Restore Driver availability when eligibility becomes valid again and the Driver is otherwise available.
16. Maintain audit logs for eligibility-related dispatch restrictions.

## Dispatch Eligibility Workflow

1. A Driver becomes available for receiving ride requests.
2. The system checks the Driver's account and operational status.
3. The Dispatch system retrieves the latest eligibility information from the centralized Eligibility service.
4. If the Driver is `ELIGIBLE`, the Driver can be considered for dispatch.
5. If the Driver is `NOT_ELIGIBLE` or `TEMPORARILY_BLOCKED`, the Driver must not be included in dispatch results.
6. If the Driver is under `ELIGIBILITY_REVIEW`, the system must not treat the Driver as eligible until the required checks are completed.
7. When a ride request is ready to be sent, the system performs a final eligibility validation.
8. If the Driver is no longer eligible, the ride request must not be sent.
9. The system removes or invalidates the Driver's relevant Redis availability records.
10. The system records the eligibility blocking reason.

## Eligibility Change Handling

When a relevant status or compliance record changes:

1. The relevant module triggers an eligibility recalculation.
2. The Eligibility service updates the Driver's eligibility status and reasons.
3. The system detects whether the eligibility status has changed.
4. If the Driver becomes ineligible, the system removes or invalidates the Driver's Redis availability records.
5. Relevant Redis location or dispatch records are removed or marked unavailable according to the dispatch architecture.
6. The Driver is prevented from receiving new ride requests.
7. If the Driver becomes eligible again, the system allows availability to be restored through the normal Driver availability process.
8. The system records the status change and blocking reason.

## Important Notes

- Eligibility must be checked on the backend, not only in the frontend.
- The centralized Driver Eligibility service must be the source of truth for eligibility decisions.
- Redis availability must not be treated as proof of Driver eligibility.
- Existing Redis availability records must not allow an ineligible Driver to receive a ride.
- Dispatch search and final ride request delivery must use consistent eligibility rules.
- Eligibility must be checked before a Driver is included in dispatch results and again before a ride request is sent.
- Drivers under eligibility review must not receive new ride requests.
- Suspended Drivers must be excluded from dispatch.
- Expired mandatory documents must affect Driver eligibility and dispatch availability.
- Operator suspension, deactivation, or licence expiry must affect the availability of associated Drivers.
- An inactive Driver-Operator association must prevent dispatch under that Operator.
- Invalid or terminated Driver-Vehicle assignments must prevent the Driver from being considered operationally eligible.
- Eligibility blocking reasons must be preserved and made available to authorized Admin and management users.
- Removing a Driver from Redis availability must not delete the Driver's account or historical location records.
- Redis cleanup must be reliable and idempotent so repeated eligibility events do not cause inconsistent availability.
- Eligibility restoration must not automatically make a Driver available if the Driver has manually gone offline or is otherwise unavailable.
- Existing active rides must be handled separately according to the platform's operational and safety rules. Blocking new dispatch must not automatically cancel an ongoing ride. **ADR-005:** a ride before `IN_PROGRESS` is released through Part 13's authorized reassignment, and an `IN_PROGRESS` ride finishes normally (Part 13 §6.5).
- Important dispatch restriction and restoration actions must be recorded in the audit log.

## Expected Result

The Dispatch system will integrate with the centralized Driver Eligibility service.

Only eligible and operationally available Drivers will be considered for new ride requests.

Ineligible Drivers will be excluded from dispatch, and their Redis availability records will be removed or invalidated when relevant eligibility conditions change.

The system will maintain consistent eligibility enforcement across Driver search, Redis availability, and final ride request delivery.

## ADR Alignment (Phase 4)

- **Triggers (ADR-004, ADR-009).** Eligibility change handling is triggered by `driver.eligibility.changed` (Part 9) and by `driver.account.status.changed` (Part 4 addendum §4A.9).
- **Redis cleanup.** Tasks 5, 6 and 13 above overlap with Part 14 §6–7, which defines the Redis key structure. The overlap is recorded as ISSUE-017 in the ADR and is not yet decided.
- **Identifiers (ADR-002).** `driverId` is `Driver.id`.
