# Part 13 – Ride Management

# Part 13 – Ride Management

## Master Backend Functional & Technical Specification

**Part:** 13  
**Priority:** P0  
**Module:** Ride Management  
**Platform:** Portugal TVDE Ride-Sharing Platform  
**Document Type:** Backend Functional & Technical Specification  
**Status:** Specification — Pending Architecture Review & Business Decisions  
**Database:** PostgreSQL  
**ORM:** Prisma  
**Backend:** Node.js, TypeScript, Express

> **Implementation note (2026-12-23).** Where this specification differs, the code is as follows.
>
> - Prepaid-only: no cash. `CASH` is `422 RIDE_CASH_NOT_SUPPORTED`; the default is `CARD`.
> - A ride stays `REQUESTED` until paid; search, assignment and start need a payment
>   (`409 RIDE_PAYMENT_REQUIRED`). Unpaid rides are cancelled after the dispatch expiry time.
> - A paid ride that ends without a trip is refunded in full automatically.
>
> Details: `docs/backend/modules/Part-13/04-WORKFLOWS.md`.

---

# 1\. Introduction

The Ride Management module is responsible for managing the complete lifecycle of a ride, from customer booking to ride completion or cancellation.

It is the central domain component connecting:

- Customers
- Drivers
- TVDE Operators
- Fleet Managers
- Administrators
- Ride Matching & Dispatch
- Location Tracking
- Fare Calculation
- Payment and Financial Modules

The module must ensure that every ride is properly created, validated, assigned, tracked, updated, and completed while maintaining accurate records and enforcing platform business rules.

Ride Management owns the ride lifecycle. It coordinates with other modules without duplicating their responsibilities.

## 1.1 Primary Objectives

- Allow Customers to request rides.
- Validate ride requests before processing.
- Create and maintain Ride records.
- Manage the complete ride lifecycle.
- Integrate with the Ride Matching & Dispatch System.
- Coordinate Driver arrival, ride start, and ride completion.
- Manage ride cancellation workflows.
- Maintain complete ride history.
- Coordinate fare, payment, and earnings workflows.
- Support Operator and Fleet Manager ride monitoring.
- Support Admin operational management.
- Ensure reliable, auditable, and concurrency-safe ride operations.

## 1.2 Part 13 Scope

Part 13 covers:

1. Ride Request & Creation
2. Ride Request Validation
3. Ride Lifecycle Management
4. Ride Status Transition Management
5. Driver Assignment Integration
6. Driver Arrival
7. Ride Start
8. Ride Completion
9. Ride Cancellation Coordination
10. Ride History & Audit
11. Ride APIs
12. Ride Access Control
13. Reliability & Concurrency
14. Integration with Supporting Modules

## 1.3 Out of Scope

The following responsibilities belong to separate modules:

- Driver matching algorithm and dispatch strategy.
- Live GPS tracking and location history.
- Fare calculation and pricing rules.
- Payment processing and payment gateway integration.
- Wallet and financial ledger management.
- Refund calculation and processing.
- Driver earnings and payout calculation.
- Operator revenue and settlement.
- Notification delivery infrastructure.
- Rating and review management.

Ride Management may initiate or consume workflows from these modules, but must not duplicate their business logic.

---

# 2\. Project Dependencies & Related Parts

Part 13 follows the previously defined backend foundation and TVDE modules.

| Part | Module | Relationship |
| --- | --- | --- |
| 1–11 | Backend Foundation through Expiry Notifications | Existing foundation |
| 12  | IMT Integration & Verification | Deferred / Investigation |
| 13  | Ride Management | Current scope |
| 14  | Ride Matching & Dispatch | Direct dependency |
| 15  | Real-Time Location Tracking | Direct integration |
| 16  | Fare Calculation & Pricing | Direct integration |
| 17  | Payment Management | Direct integration |
| 18  | Wallet & Transaction Management | Financial integration |
| Later | Cancellation & Refund Management | Cancellation integration |
| Later | Driver Earnings & Payout | Completion integration |
| Later | Operator Revenue & Settlement | Financial integration |
| Later | Part 28 (Notification Management) | Notification integration |

Part 12 is not a mandatory dependency for starting Part 13. Ride Management must work with the existing Driver Eligibility and Operator verification architecture without requiring an IMT external API integration.

## 2.1 Existing Foundation Dependencies

Ride Management must reuse the existing:

- Authentication system.
- Role-based access control.
- User and Customer management.
- Driver management.
- TVDE Operator management.
- Fleet Manager and OperatorMember management.
- Driver–Operator Association.
- Vehicle management.
- Driver–Vehicle Assignment.
- Centralized Driver Eligibility service.
- Audit logging.
- Notification infrastructure.
- Database transaction utilities.
- Validation and error-handling architecture.

Do not recreate these modules inside Ride Management.

---

# 3\. User Roles & Responsibilities

The platform currently has six User Roles:

1. CUSTOMER
2. DRIVER
3. TVDE_OPERATOR
4. FLEET_MANAGER
5. ADMIN
6. SUPER_ADMIN

## 3.1 CUSTOMER

Customers can:

- Request a new ride.
- Select pickup and destination locations.
- View estimated fare and ride details.
- View current ride status.
- View Driver and Vehicle information after assignment.
- Track their assigned Driver through the Location Tracking module.
- Cancel a ride according to cancellation rules.
- View current and previous rides.
- View completed ride details.
- Access relevant payment information.
- Submit ratings and reviews after ride completion through the Part 30 (Rating & Review) module.

Customers must only access their own rides.

## 3.2 DRIVER

Drivers can:

- Receive ride offers through the Dispatch System.
- Accept or reject ride offers through the Dispatch System.
- View assigned ride information.
- Navigate to pickup locations.
- Confirm arrival at pickup locations.
- Start an assigned ride.
- Complete an active ride.
- Request cancellation when permitted.
- View current and previous rides.
- Report ride-related issues.

Drivers must pass centralized Driver Eligibility validation before receiving new ride requests.

Ride Management must not independently determine Driver eligibility.

## 3.3 TVDE_OPERATOR

TVDE Operators can:

- View rides associated with their Drivers.
- Monitor ride activity.
- View ride history.
- Monitor operational performance.
- Access relevant ride information for business operations.

Operators must only access rides belonging to their own Operator organization.

## 3.4 FLEET_MANAGER

Fleet Managers can:

- Monitor rides associated with their assigned Operator.
- View Driver ride activity.
- Monitor active and completed rides.
- Access ride information according to their active OperatorMember permissions.

Fleet Managers must not access rides belonging to another Operator.

## 3.5 ADMIN

Admins can:

- Monitor platform-wide ride activity.
- View ride details.
- Investigate ride-related issues.
- Review cancellation and failure records.
- Handle operational support cases.
- Perform authorized ride-management actions.

All privileged actions must be audited.

## 3.6 SUPER_ADMIN

Super Admins can:

- Access platform-wide ride management.
- Manage authorized global ride configurations.
- Review operational activities.
- Access authorized administrative controls.
- Monitor system-level ride statistics.

All privileged actions must be recorded in the audit log.

---

# 4\. Ride Request & Creation

## 4.1 Ride Request Information

A Customer ride request may contain:

| Field | Description |
| --- | --- |
| customerId | Authenticated Customer |
| pickup | Pickup location information |
| destination | Destination location information |
| vehicleCategory | Requested vehicle category, if supported |
| passengerCount | Number of passengers |
| customerInstructions | Optional instructions |
| paymentMethodReference | Reference to the selected payment method |
| rideType | Requested ride service type |
| scheduledPickupAt | Scheduled pickup time, if supported |
| idempotencyKey | Duplicate request prevention |

The authenticated Customer ID must be derived from the authenticated session or token. The backend must not trust an arbitrary Customer ID supplied by the client.

## 4.2 Location Information

Pickup and destination should contain:

- Address.
- Latitude.
- Longitude.
- Optional place reference.
- Optional additional location metadata.

Coordinates must be validated before saving.

The Ride module stores the location information required for the ride. Live location updates and historical GPS tracking belong to Part 15.

## 4.3 Ride Request Validation

Before creating a Ride, the backend must validate:

1. Customer is authenticated.
2. Customer account is active.
3. Pickup location is valid.
4. Destination location is valid.
5. Latitude and longitude are within valid geographic ranges.
6. Pickup and destination are not invalid or identical according to business rules.
7. Passenger count is valid.
8. Passenger count does not exceed the selected Vehicle capacity.
9. Requested vehicle category is supported.
10. Requested service is available in the pickup area.
11. Required payment conditions are satisfied.
12. Required customer information is available.
13. No duplicate ride request is created through repeated submission.

Scheduled ride validation must be applied only if scheduled rides are enabled.

## 4.4 Ride Creation Workflow

After successful validation:

1. Receive the Customer ride request.
2. Validate Customer account and request information.
3. Validate service availability.
4. Request estimated route and fare information from the relevant modules.
5. Create the Ride record.
6. Generate a unique ride reference.
7. Store pickup and destination information.
8. Store available estimated distance and duration.
9. Store the estimated fare snapshot or reference.
10. Set the initial Ride status.
11. Record the initial Ride history event.
12. Publish a dispatch initiation event.
13. Return the created Ride information to the Customer.

Ride creation and dispatch initiation must be reliable and protected against duplicate processing.

## 4.5 Idempotent Ride Creation

The Ride creation API must support idempotency.

Requirements:

- A repeated request with the same idempotency key must not create another Ride.
- The same key must not be reused for a different request payload.
- The system must return the existing request result when a valid duplicate request is received.
- Idempotency records must have a documented retention policy.
- Database constraints must protect against race conditions.

The exact idempotency storage design must follow the existing backend architecture.

---

# 5\. Ride Status Lifecycle

The Ride model must maintain a clearly defined status lifecycle.

## 5.1 Proposed Ride Statuses

The following statuses are proposed for the initial Ride Management implementation.

| Status | Description |
| --- | --- |
| REQUESTED | Ride request has been successfully created |
| SEARCHING | System is searching for an eligible Driver |
| DRIVER_ASSIGNED | A Driver has been successfully assigned |
| DRIVER_ARRIVING | Assigned Driver is travelling to pickup |
| DRIVER_ARRIVED | Driver has arrived at pickup |
| IN_PROGRESS | Ride has started |
| COMPLETED | Ride has been successfully completed |
| CANCELLED | Ride has been cancelled |
| NO_DRIVER_FOUND | No eligible Driver could be assigned |
| EXPIRED | Ride request expired without successful assignment |

These are proposed Ride Management statuses. They must be reconciled with the existing database enums and Dispatch System before implementation.

## 5.2 Primary Lifecycle

The expected primary lifecycle is:

REQUESTED → SEARCHING → DRIVER_ASSIGNED → DRIVER_ARRIVING → DRIVER_ARRIVED → IN_PROGRESS → COMPLETED

## 5.3 Alternative Outcomes

Possible alternative transitions include:

- REQUESTED → CANCELLED
- SEARCHING → CANCELLED
- SEARCHING → NO_DRIVER_FOUND
- SEARCHING → EXPIRED
- DRIVER_ASSIGNED → CANCELLED
- DRIVER_ARRIVING → CANCELLED
- DRIVER_ARRIVED → CANCELLED

Cancellation during IN_PROGRESS must only be allowed through an explicitly authorized exceptional workflow, subject to business and legal approval.

**ADR-015.** Customers and Drivers cannot cancel a Ride once it is `IN_PROGRESS`. Only an authorized Admin may force-cancel or force-complete an `IN_PROGRESS` Ride, as an exceptional action behind a Maker-Checker approval (Admin `MakerCheckerRequest`). Suspension of a Driver, Vehicle, Operator or Customer never triggers this path automatically (see §6.5).

## 5.4 Ride Status Transition Matrix

The following is the proposed initial transition matrix.

| Current Status | Action | Proposed Next Status | Actor |
| --- | --- | --- | --- |
| REQUESTED | Start Driver search | SEARCHING | System |
| REQUESTED | Cancel request | CANCELLED | Customer / Admin |
| SEARCHING | Assign Driver | DRIVER_ASSIGNED | System |
| SEARCHING | No eligible Driver | NO_DRIVER_FOUND | System |
| SEARCHING | Request expires | EXPIRED | System |
| SEARCHING | Cancel request | CANCELLED | Customer / Admin |
| DRIVER_ASSIGNED | Driver starts approaching | DRIVER_ARRIVING | Driver / System |
| DRIVER_ASSIGNED | Cancel ride | CANCELLED | Authorized Actor |
| DRIVER_ARRIVING | Driver confirms arrival | DRIVER_ARRIVED | Driver |
| DRIVER_ARRIVING | Cancel ride | CANCELLED | Authorized Workflow |
| DRIVER_ARRIVED | Start ride | IN_PROGRESS | Driver |
| DRIVER_ARRIVED | Cancel ride | CANCELLED | Authorized Workflow |
| IN_PROGRESS | Complete ride | COMPLETED | Driver |
| IN_PROGRESS | Exceptional cancellation (ADR-015) | CANCELLED | Admin only, with Maker-Checker approval |
| IN_PROGRESS | Exceptional completion (ADR-015) | COMPLETED | Admin only, with Maker-Checker approval |

This matrix must be finalized with the Dispatch, Cancellation and business workflows before implementation.

## 5.5 Status Transition Rules

The backend must:

- Validate every requested status transition.
- Reject invalid or unexpected transitions.
- Prevent unauthorized users from updating Ride statuses.
- Record who performed each status change.
- Store previous and new statuses.
- Record transition timestamps.
- Store cancellation or failure reasons where applicable.
- Prevent duplicate or conflicting transitions.
- Ensure all status changes pass through the centralized Ride Management service.

Ride status must never be updated directly by unrelated modules without using the authorized Ride Management workflow.

## 5.6 Terminal Statuses

The following statuses are terminal in the normal lifecycle:

- COMPLETED
- CANCELLED
- NO_DRIVER_FOUND
- EXPIRED

A terminal Ride must not silently return to an active status.

Any exceptional correction must use an explicitly authorized administrative workflow and preserve the original history.

---

# 6\. Driver Assignment Integration

Ride Management must integrate with Part 14 – Ride Matching & Dispatch.

Ride Management must not independently implement the complete Driver matching algorithm.

## 6.1 Assignment Process

1. Customer submits a ride request.
2. Ride is created.
3. Ride status changes to SEARCHING.
4. Ride Management requests Driver matching through Dispatch.
5. Dispatch searches for eligible Drivers.
6. Candidate Drivers are evaluated.
7. Ride offers are sent according to the configured dispatch strategy.
8. Driver accepts or rejects the offer through Dispatch.
9. Dispatch validates the final assignment.
10. Ride Management receives the confirmed assignment event.
11. Ride is associated with the assigned Driver and Vehicle.
12. Ride status changes to DRIVER_ASSIGNED.
13. Customer receives Driver and Vehicle information.

The exact division of final assignment authority must be defined in the Part 14 integration contract.

## 6.2 Assignment Validation

Before final assignment, the platform must validate:

- Driver account gate is open (`DriverAccountReader.accountGateOpen`, Part 4 §4A.9; ADR-009).
- Driver eligibility is currently ELIGIBLE.
- Driver has an active Operator association.
- Driver has a valid Vehicle assignment.
- Assigned Vehicle is approved and active.
- Required Driver documents are valid.
- Required Vehicle documents are valid.
- Operator licence is valid.
- Driver is available.
- Driver is not already assigned to an incompatible active Ride.

Centralized Driver Eligibility remains the authoritative source for eligibility.

Redis availability data must not be treated as the final authority for Driver eligibility.

## 6.3 Assignment Failure

If a Driver rejects or does not respond:

- Record the dispatch attempt in the Dispatch module.
- Mark the offer as rejected or expired.
- Continue searching according to Dispatch rules.
- Avoid repeatedly offering the same Ride to an unavailable Driver.
- Update the Customer about the request status where appropriate.

If no eligible Driver is available, the Ride should transition to NO_DRIVER_FOUND or EXPIRED according to configured business rules.

## 6.4 Reassignment

Reassignment must support:

- Driver rejection.
- Offer timeout.
- Driver becoming unavailable.
- Driver eligibility invalidation.
- Vehicle becoming unavailable.
- Operator suspension.
- Authorized operational reassignment.

Every reassignment must preserve the previous assignment history.

A Ride must have at most one final active assigned Driver at a time.

## 6.5 Suspension During an Active Ride (ADR-005)

This section answers open question 13 in §21.2.

| Situation | Ride status | Required behaviour |
| --- | --- | --- |
| Driver, Vehicle or Operator suspended or no longer eligible | `DRIVER_ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED` | The assignment is released through Part 13's authorized reassignment (§6.4) and the Ride returns to dispatch (Part 14 §9). If no replacement is found, §6.3 applies |
| Driver, Vehicle or Operator suspended or no longer eligible | `IN_PROGRESS` | Never cancelled, completed or reassigned automatically. The Ride finishes through §8 and payment follows Part 17 |
| Customer suspended | Before `IN_PROGRESS` | No new Ride requests. The existing Ride may be cancelled by the Customer under the cancellation policy (Part 21). Payment and refund settle normally |
| Customer suspended | `IN_PROGRESS` | The Ride finishes normally. The Customer cannot cancel it (ADR-015) |

Rules:

- Suspension blocks new offers and new assignments. It does not change the status of an `IN_PROGRESS` Ride.
- Reassignment preserves the previous assignment history (§6.4).
- An Admin may still use the exceptional path in §5.3 for an `IN_PROGRESS` Ride.

---

# 7\. Driver Arrival & Ride Start

## 7.1 Driver Arrival

When the Driver reaches the pickup location:

1. Driver submits arrival confirmation.
2. Backend validates the authenticated Driver.
3. Backend verifies that the Driver is assigned to the Ride.
4. Backend validates the current Ride status.
5. Arrival timestamp is recorded.
6. Ride status changes to DRIVER_ARRIVED.
7. Customer receives the relevant update.

Location-based arrival confirmation may be introduced using a configurable distance threshold through Part 15.

## 7.2 Ride Start

The Driver can start a Ride after passenger pickup.

Before starting:

- Verify the Driver is assigned to the Ride.
- Verify Ride status is DRIVER_ARRIVED.
- Verify the Ride has not been cancelled.
- Validate that the Driver account remains active.
- Ensure required operational conditions are satisfied.

This check applies to starting a Ride only. A later suspension never blocks completion of an `IN_PROGRESS` Ride (§6.5).

After successful validation:

- Store the Ride start timestamp.
- Store the starting location snapshot where appropriate.
- Change status to IN_PROGRESS.
- Record Ride history.
- Publish a Ride started event.
- Notify relevant users through Part 28 (Notification Management).

## 7.3 Ride Start Reliability

The backend must prevent:

- Duplicate ride-start requests.
- Starting a Ride assigned to another Driver.
- Starting a cancelled Ride.
- Starting a Ride that is already in progress.
- Unauthorized status changes.

---

# 8\. Ride Completion

When the Customer reaches the destination, the Driver can complete the Ride.

## 8.1 Completion Validation

Before completion:

- Verify the Driver is assigned to the Ride.
- Verify current status is IN_PROGRESS.
- Validate the completion request.
- Record the final location snapshot where appropriate.
- Request final distance and duration from the approved source.
- Request final fare calculation from Part 16.
- Validate any applicable pricing adjustments.

Ride Management must not independently implement the fare calculation algorithm.

## 8.2 Completion Processing

After successful validation:

1. Store Ride completion timestamp.
2. Store final distance.
3. Store final duration.
4. Store final fare information or reference.
5. Change Ride status to COMPLETED.
6. Record Ride history.
7. Publish a Ride completed event.
8. Trigger the Payment workflow.
9. Trigger Driver earnings calculation through the appropriate module.
10. Notify Customer and Driver.
11. Make the Ride eligible for rating and review.

## 8.3 Completion and Payment Separation

Ride completion and payment settlement must remain separate processes.

A Ride can be COMPLETED while payment is:

- PENDING
- PROCESSING
- SUCCEEDED
- FAILED
- REQUIRES_ACTION

These payment states belong to Part 17.

Payment failure must not silently change a completed Ride back to an active Ride.

## 8.4 Completion Idempotency

Repeated completion requests must not:

- Duplicate Ride completion events.
- Create duplicate payment requests.
- Duplicate earnings records.
- Duplicate Ride history entries.

Use idempotent event handling and database-level safeguards.

---

# 9\. Ride Cancellation Coordination

Ride Management coordinates the Ride cancellation lifecycle. Cancellation fees, refunds, and financial adjustments belong to their respective modules.

## 9.1 Customer Cancellation

Customers may request cancellation according to the configured cancellation policy.

Possible cancellation stages:

- Before Driver assignment.
- After Driver assignment.
- While Driver is travelling to pickup.
- After Driver arrival.
- During an active Ride (`IN_PROGRESS`): not available to the Customer (ADR-015). Only the Admin exceptional path in §5.3 applies.

## 9.2 Driver Cancellation

Drivers may request cancellation when permitted.

Possible reasons:

- Customer did not arrive.
- Vehicle issue.
- Safety concern.
- Emergency.
- Incorrect pickup information.
- Other authorized reasons.

Driver cancellation should not automatically be treated as final in every situation. The backend must apply the configured cancellation workflow.

A Driver cannot cancel a Ride once it is `IN_PROGRESS` (ADR-015).

## 9.3 Admin Cancellation

Authorized Admin users may cancel Rides for operational or safety reasons.

Every administrative cancellation must include:

- Admin ID.
- Cancellation reason.
- Timestamp.
- Previous Ride status.
- New Ride status.

An administrative cancellation or completion of an `IN_PROGRESS` Ride is an exceptional action. It also needs an approved Maker-Checker request reference (ADR-015). The cancellation event carries `terminationType: EXCEPTIONAL`.

## 9.4 Cancellation Processing

When cancellation is approved:

1. Validate cancellation permission.
2. Validate current Ride status.
3. Determine the cancellation workflow.
4. Request cancellation fee calculation from the relevant module, if applicable.
5. Store cancellation reason.
6. Store cancellation actor.
7. Update Ride status.
8. Stop further Dispatch attempts.
9. Publish cancellation event.
10. Notify relevant users.
11. Trigger refund or payment adjustment when necessary.
12. Record the action in the audit log.

Cancellation fees and refund rules must be configurable and subject to business and legal approval.

## 9.5 Cancellation and Refund Boundary

Ride Management owns:

- Cancellation request orchestration.
- Cancellation authorization.
- Ride status transition.
- Cancellation reason and actor history.
- Dispatch cancellation event.

Cancellation & Refund Management owns:

- Cancellation fee calculation.
- Refund eligibility.
- Refund calculation.
- Payment reversal.
- Refund processing.
- Financial adjustment records.

---

# 10\. Ride Data Model

The Ride model must store the complete Ride information while respecting existing Prisma and PostgreSQL conventions.

The following is a conceptual data design, not a claim that these fields or models already exist.

## 10.1 Suggested Ride Model

| Field | Description |
| --- | --- |
| id  | Unique Ride ID |
| rideReference | Human-readable unique Ride reference |
| customerId | Customer ID. This is `Customer.id`, not `User.id` (ADR-001) |
| driverId | Assigned Driver ID. This is `Driver.id`, not `User.id` (ADR-002). Nullable before assignment |
| operatorId | Relevant Operator ID, when assigned |
| vehicleId | Assigned Vehicle ID, nullable before assignment |
| rideType | Ride service type |
| vehicleCategory | Requested vehicle category |
| pickup | Pickup information |
| destination | Destination information |
| passengerCount | Number of passengers |
| customerInstructions | Optional instructions |
| estimatedDistance | Estimated distance |
| estimatedDuration | Estimated duration |
| estimatedFare | Estimated fare snapshot |
| finalDistance | Final distance |
| finalDuration | Final duration |
| finalFare | Final fare snapshot |
| currency | Ride currency |
| status | Current Ride status |
| cancellation | Cancellation information or relation |
| requestedAt | Request timestamp |
| assignedAt | Assignment timestamp |
| arrivedAt | Driver arrival timestamp |
| startedAt | Ride start timestamp |
| completedAt | Ride completion timestamp |
| cancelledAt | Cancellation timestamp |
| createdAt | Creation timestamp |
| updatedAt | Last update timestamp |

Final field types, relation names, decimal precision and constraints must follow the existing Prisma schema.

## 10.2 Location Structure

Pickup and destination should store:

- Address.
- Latitude.
- Longitude.
- Optional place reference.
- Optional additional location metadata.

Coordinates must be validated before saving.

Location history and live tracking must remain owned by Part 15.

## 10.3 Cancellation Structure

Suggested cancellation information:

- cancelledBy
- cancelledByRole
- cancellationReason
- cancellationNote
- cancellationFeeReference
- cancelledAt

Financial cancellation fee records must belong to the Cancellation & Refund module.

## 10.4 Supporting Models

The following supporting models may be required:

### RideStatusHistory

Stores every Ride status transition.

Suggested fields:

- id
- rideId
- previousStatus
- newStatus
- actorId
- actorRole
- actionSource
- reason
- metadata
- createdAt

### RideCancellation

Stores cancellation details and cancellation-related decisions.

Use a separate model only if the cancellation workflow requires independent lifecycle records.

### RideDispatchAttempt

Dispatch attempt records should normally belong to Part 14. Ride Management may reference the relevant assignment or dispatch records.

### RideEvent

A separate event store is optional. Do not introduce a duplicate event model if the existing Outbox or event architecture already satisfies the requirement.

## 10.5 Database Constraints

The implementation should consider:

- Unique Ride reference.
- Foreign keys for Customer, Driver, Operator and Vehicle.
- Valid status enum.
- Appropriate nullable relationships.
- Decimal precision for financial snapshots.
- Indexes for Ride status and ownership queries.
- Indexes for Customer ride history.
- Indexes for Driver active rides.
- Indexes for Operator ride queries.
- Unique constraints for idempotency.
- Appropriate deletion restrictions for historical Ride records.

Ride history must not be silently deleted or overwritten.

## 10.6 Data Retention

Ride records may contain personal and location-related information.

Retention, anonymization, deletion and legal preservation rules must be defined according to applicable Portugal and EU requirements.

Do not automatically delete Ride history without an approved retention policy.

---

# 11\. Ride Status History & Audit

Every important Ride action must be traceable.

The system should maintain:

- Ride ID.
- Previous status.
- New status.
- Actor ID.
- Actor role.
- Action source.
- Timestamp.
- Reason or metadata.

Examples:

- Customer created a Ride.
- System started Driver searching.
- Driver accepted an offer.
- System assigned a Driver.
- Driver arrived at pickup.
- Driver started the Ride.
- Driver completed the Ride.
- Customer cancelled the Ride.
- Admin cancelled the Ride.

Ride history must not be silently overwritten.

Administrative changes must also be recorded in the platform-wide audit log.

RideStatusHistory and platform-wide audit logging serve related but distinct purposes. Avoid duplicating the same records without a clear requirement.

---

# 12\. Notifications & Real-Time Updates

Ride Management must integrate with Part 28 (Notification Management) and Real-Time Communication systems.

It must not implement a separate notification delivery infrastructure.

## 12.1 Customer Notifications

Notify Customers about:

- Ride request confirmation.
- Driver searching.
- Driver assignment.
- Driver arrival.
- Ride started.
- Ride completed.
- Ride cancellation.
- No Driver found.
- Relevant payment status updates.

## 12.2 Driver Notifications

Notify Drivers about:

- New Ride offers through Dispatch.
- Ride assignment.
- Ride cancellation.
- Relevant Ride updates.

## 12.3 Operator & Fleet Manager Notifications

Authorized Operators and Fleet Managers may receive:

- Driver Ride activity updates.
- Ride completion summaries.
- Operational alerts.
- Relevant cancellation and safety alerts.

Notifications must respect Operator membership and permissions.

## 12.4 Real-Time Communication

[Socket.IO](http://Socket.IO) may be used to provide:

- Ride status updates.
- Driver assignment updates.
- Driver arrival updates.
- Ride progress.
- Ride cancellation updates.

The backend must verify room membership and resource access before broadcasting private Ride information.

Live GPS tracking must remain owned by Part 15.

---

# 13\. API Endpoint Requirements

The following endpoints are proposed. Final routes and naming conventions must follow the existing backend API architecture.

All endpoints should use the platform's existing API versioning, authentication, validation and error-handling conventions.

## 13.1 Customer APIs

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | /api/v1/rides | Create a Ride request |
| GET | /api/v1/rides | Get Customer Ride history |
| GET | /api/v1/rides/:rideId | Get Ride details |
| POST | /api/v1/rides/:rideId/cancel | Request Ride cancellation |
| GET | /api/v1/rides/:rideId/tracking | Get authorized tracking information |

The tracking endpoint must integrate with Part 15 rather than implement GPS tracking.

## 13.2 Driver APIs

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | /api/v1/driver/rides/current | Get current assigned Ride |
| GET | /api/v1/driver/rides/history | Get Driver Ride history |
| POST | /api/v1/driver/rides/:rideId/arrived | Confirm arrival |
| POST | /api/v1/driver/rides/:rideId/start | Start a Ride |
| POST | /api/v1/driver/rides/:rideId/complete | Complete a Ride |
| POST | /api/v1/driver/rides/:rideId/cancel | Request cancellation |

Driver offer acceptance and rejection endpoints should be defined within Part 14 unless the final architecture explicitly places them under Ride Management.

## 13.3 Operator & Fleet Manager APIs

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | /api/v1/operator/rides | Get Operator Rides |
| GET | /api/v1/operator/rides/:rideId | Get Ride details |
| GET | /api/v1/fleet-manager/rides | Get permitted Operator Rides |
| GET | /api/v1/fleet-manager/rides/:rideId | Get permitted Ride details |

All queries must enforce Operator ownership and active membership permissions.

## 13.4 Admin APIs

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | /api/v1/admin/rides | Search platform Rides |
| GET | /api/v1/admin/rides/:rideId | View Ride details |
| POST | /api/v1/admin/rides/:rideId/cancel | Perform authorized cancellation |
| GET | /api/v1/admin/rides/:rideId/history | View Ride history |

## 13.5 API Contract Requirements

Every endpoint must define:

- Authentication requirements.
- Required role.
- Resource-level authorization.
- Request schema.
- Response schema.
- Validation rules.
- Error codes.
- Idempotency requirements.
- Relevant audit behavior.

Do not expose internal database models directly as API responses.

Use consistent response structures from the existing backend.

---

# 14\. Security & Access Control

Ride Management must implement RBAC and resource-level authorization.

## 14.1 Customer

- Can access only their own Rides.
- Cannot access another Customer's Ride.
- Cannot modify Driver or Operator information.
- Cannot perform Driver-only Ride actions.

## 14.2 Driver

- Can access Rides assigned to them or offers explicitly made available through Dispatch.
- Can update Ride progress only through authorized actions.
- Cannot access another Driver's Ride information.
- Cannot complete a Ride assigned to another Driver.

## 14.3 TVDE_OPERATOR

- Can access Rides associated with their Operator's Drivers.
- Cannot access another Operator's records.

## 14.4 FLEET_MANAGER

- Can access Rides only within their active Operator membership.
- Must have the required permissions.
- Cannot access Rides from another Operator.

## 14.5 ADMIN

- Can access platform-wide Ride records according to Admin permissions.

## 14.6 SUPER_ADMIN

- Has authorized platform-wide administrative access.

## 14.7 Data Protection

Sensitive Customer and Driver information must be exposed only when necessary for the user's role and operational purpose.

Additional requirements:

- Enforce resource-level authorization on every read and write.
- Prevent insecure direct object references.
- Avoid leaking private location information.
- Audit privileged operations.
- Apply pagination and query limits.
- Avoid exposing unnecessary personal data to Operators and Fleet Managers.
- Apply appropriate data retention and privacy policies.

---

# 15\. Business Rules

The following rules must be enforced:

1. Every Ride must belong to one Customer.
2. A Ride can have at most one final active assigned Driver at a time.
3. A Driver must pass current eligibility validation before assignment.
4. A Driver must have a valid active Operator association.
5. The assigned Vehicle must be approved and eligible.
6. A Driver cannot start a Ride that is not assigned to them.
7. A Ride cannot be completed before it starts.
8. A completed Ride cannot be cancelled through the normal cancellation workflow.
9. Invalid status transitions must be rejected.
10. Every important status transition must be recorded.
11. Ride cancellation must stop future Dispatch attempts.
12. Ride completion must trigger the appropriate payment and earnings workflows.
13. Payment failure must not silently change a completed Ride back to an active Ride.
14. Operator and Fleet Manager access must respect ownership and membership permissions.
15. Existing active Rides must be handled separately from new Driver eligibility restrictions.
16. Duplicate requests must not create duplicate Rides.
17. Repeated completion requests must not trigger duplicate financial workflows.
18. Terminal Ride statuses must not silently return to active statuses.
19. Ride history must preserve previous assignments and status changes.
20. A Ride must not expose another Customer's or Driver's private information.

---

# 16\. Error Handling

The module should provide consistent error responses using the platform's centralized error-handling structure.

Suggested error codes:

| Error Code | Description |
| --- | --- |
| RIDE_NOT_FOUND | Ride does not exist |
| INVALID_RIDE_STATUS | Operation is not allowed in the current status |
| RIDE_ALREADY_ASSIGNED | Ride already has an active assigned Driver |
| DRIVER_NOT_ELIGIBLE | Driver is not currently eligible |
| DRIVER_NOT_AVAILABLE | Driver is unavailable |
| INVALID_PICKUP_LOCATION | Pickup information is invalid |
| INVALID_DESTINATION | Destination information is invalid |
| RIDE_CANCELLATION_NOT_ALLOWED | Cancellation is not permitted |
| RIDE_ALREADY_COMPLETED | Ride has already been completed |
| RIDE_ACCESS_DENIED | User cannot access this Ride |
| RIDE_ALREADY_STARTED | Ride has already started |
| RIDE_ASSIGNMENT_FAILED | Driver assignment failed |
| DUPLICATE_RIDE_REQUEST | Duplicate Ride request |
| INVALID_RIDE_TRANSITION | Requested status transition is invalid |
| RIDE_OPERATION_CONFLICT | Concurrent operation conflict |
| RIDE_SERVICE_UNAVAILABLE | Required dependent service is unavailable |

Errors must not expose internal stack traces, sensitive data, database details or provider credentials.

---

# 17\. Reliability, Transactions & Concurrency

Ride operations may receive concurrent requests from Customers, Drivers and system processes.

The backend must handle:

- Duplicate Ride creation requests.
- Duplicate Driver acceptance.
- Concurrent cancellation and assignment.
- Duplicate Ride-start requests.
- Duplicate Ride-completion requests.
- Multiple status updates.
- Dispatch timeout and retry.
- Notification delivery failures.
- External service timeouts.
- Database transaction failures.
- Duplicate event processing.

## 17.1 Recommended Approaches

- Idempotency keys for retried operations.
- Database transactions where multiple records must change atomically.
- Conditional updates or optimistic concurrency control.
- Unique constraints where appropriate.
- Transactional Outbox for reliable event publishing.
- Background retry mechanisms for recoverable failures.
- Explicit event ownership and idempotent event consumers.

## 17.2 Assignment Concurrency

The system must prevent two Drivers from becoming the final assigned Driver for the same Ride.

Concurrent Driver acceptance and reassignment must be protected by database-level consistency mechanisms.

Redis locks may be used where appropriate, but database constraints and transactional validation must remain the final consistency safeguards.

## 17.3 Ride Completion Reliability

Ride completion must be processed safely even if:

- The client retries the request.
- Payment service is temporarily unavailable.
- Notification delivery fails.
- Earnings processing fails.
- Event publishing is delayed.

A completed Ride must remain completed even when a downstream integration is temporarily unavailable.

Downstream processing must be recoverable and observable.

## 17.4 Transactional Outbox

Where the existing architecture supports an Outbox pattern, use it for reliable Ride domain event publishing.

Event names (ADR-004). The Platform Event Catalogue is the authority for names, publishers and consumers:

- ride.requested
- ride.search.started
- ride.driver.assigned
- ride.driver.reassigned
- ride.driver.arrived
- ride.started
- ride.completed
- ride.cancelled
- ride.no_driver_found
- ride.expired

Part 13 is the only publisher of terminal Ride status events. Payload field contracts must be finalized with the relevant consuming modules.

---

# 18\. Integration Contracts

Ride Management must coordinate with the following modules.

| Module | Responsibility | Ride Management Integration |
| --- | --- | --- |
| Part 23 (Authentication) | User authentication | Validate authenticated identity |
| Part 26 (Customer Management) | Customer profile | Validate Customer account |
| Driver Management | Driver profile | Retrieve Driver information |
| TVDE Operator | Operator information | Validate Operator relationship |
| Fleet Management | Vehicle and membership | Retrieve relevant assignments |
| Driver Eligibility | Driver eligibility | Request authoritative eligibility validation |
| Part 14: Dispatch | Driver matching and assignment | Initiate search and receive assignment events |
| Part 15: Location Tracking | GPS and location history | Consume authorized location information |
| Part 16: Fare Calculation | Fare estimation and final fare | Request fare calculations |
| Part 17: Payment | Payment processing | Trigger payment workflow |
| Part 18: Wallet | Financial transactions | Reference financial outcomes where needed |
| Part 28 (Notification Management) | Notification delivery | Publish Ride-related notification events |
| Part 30 (Rating & Review) | Ratings and reviews | Expose completed Ride eligibility |
| Part 24 (Admin Management) | Administrative operations | Enforce privileged access |

## 18.1 Integration Principles

- Each module owns its own business logic.
- Ride Management coordinates workflows rather than duplicating responsibilities.
- Cross-module operations must use documented contracts.
- Avoid direct manipulation of another module's database records.
- Events must have stable identifiers and documented payloads.
- Event consumers must be idempotent.
- Failure handling must be defined for every critical integration.

---

# 19\. Testing Requirements

The module must include unit, integration and end-to-end tests.

All database integration tests must use a throwaway local PostgreSQL database and isolated local dependencies.

Never run tests against production or hosted production databases.

## 19.1 Ride Creation

- Successful Ride creation.
- Invalid pickup location.
- Invalid destination.
- Inactive Customer.
- Invalid passenger count.
- Unsupported vehicle category.
- Unsupported service area.
- Duplicate submission.
- Concurrent duplicate submission.
- Invalid payment conditions.

## 19.2 Ride Lifecycle

- Valid status transitions.
- Invalid status transitions.
- Driver arrival.
- Ride start.
- Ride completion.
- Duplicate start requests.
- Duplicate completion requests.
- Terminal status protection.

## 19.3 Driver Assignment

- Eligible Driver assignment.
- Ineligible Driver rejection.
- Expired document during searching.
- Operator suspension during searching.
- Vehicle assignment invalidation.
- Concurrent Driver acceptance.
- Driver rejection.
- Offer timeout.
- Reassignment.

## 19.4 Cancellation

- Customer cancellation.
- Driver cancellation.
- Admin cancellation.
- Cancellation after completion.
- Cancellation during an active Ride.
- Duplicate cancellation requests.
- Cancellation during concurrent assignment.
- Dispatch cancellation event delivery.
- Refund integration failure.

## 19.5 Authorization

- Customer accessing another Customer's Ride.
- Driver accessing another Driver's Ride.
- Fleet Manager accessing another Operator's Ride.
- Operator accessing unrelated Rides.
- Inactive Operator membership.
- Admin permission enforcement.
- Super Admin permission enforcement.
- Unauthorized status update.

## 19.6 Reliability

- Database transaction failure.
- Dispatch timeout.
- Notification failure.
- Duplicate event processing.
- Concurrent Ride updates.
- Outbox publishing failure.
- External provider timeout.
- Retry and recovery behavior.

## 19.7 Completion Integration

- Ride completed while payment is pending.
- Payment failure after Ride completion.
- Earnings processing failure.
- Duplicate completion event.
- Recovery of failed downstream processing.

---

# 20\. Observability & Operational Monitoring

Ride Management must provide sufficient operational visibility.

Recommended metrics:

- Ride requests created.
- Rides currently searching.
- Successful Driver assignments.
- Driver assignment failures.
- Average assignment time.
- Active Rides.
- Completed Rides.
- Cancelled Rides.
- No Driver Found count.
- Ride completion failures.
- Ride status transition conflicts.
- Dispatch integration failures.
- Outbox publishing failures.
- Downstream payment and earnings processing failures.

Logs should include:

- Ride ID.
- Ride reference.
- Correlation ID.
- Event ID where available.
- Actor ID where appropriate.
- Operation name.
- Previous and new status.
- Error code.

Avoid logging unnecessary personal data, exact location details, payment credentials or sensitive information.

Operational metrics must not expose personal information.

---

# 21\. Pending Business Decisions

The following decisions must be confirmed before final implementation.

## 21.1 Ride Request

1. Which ride types will be supported initially?
2. Will scheduled Rides be supported in the first release?
3. Can Customers book Rides for other passengers?
4. What passenger limit applies to each Vehicle category?
5. Which service areas are initially supported?
6. What payment conditions must be satisfied before a Ride request is accepted?

## 21.2 Ride Lifecycle

7. What is the exact Ride status lifecycle?
8. What happens when a Driver rejects an offer?
9. What happens when a Driver arrives but the Customer does not appear?
10. Will Customer pickup confirmation require a PIN or OTP?
11. Will Ride completion require Customer confirmation?
12. Can a Driver cancel an active Ride? *Resolved by ADR-015: no. A Driver cannot cancel once the Ride is `IN_PROGRESS`.*
13. What happens when an active Ride's Driver, Vehicle or Operator becomes suspended? *Resolved by ADR-005. See §6.5.*

## 21.3 Cancellation

14. Which cancellation rules apply at each Ride stage?
15. Will cancellation fees be charged?
16. How will cancellation fees be calculated?
17. What is the procedure for Customer no-show?
18. What is the procedure for Driver no-show?
19. Which exceptional circumstances allow cancellation during an active Ride? *Partly resolved by ADR-015: only an Admin, behind Maker-Checker. The permitted circumstances and their financial treatment remain open.*

## 21.4 Fare & Location

20. What is the official source of final distance and duration?
21. How should route deviations affect the fare?
22. How should additional stops affect the fare?
23. How long should Ride location history be retained?

## 21.5 Dispatch

24. What is the Dispatch timeout?
25. What is the reassignment policy?
26. How many Drivers can receive an offer simultaneously?
27. What happens when no eligible Driver is available?

## 21.6 Access & Privacy

28. What information can Operators and Fleet Managers see about Customer Rides?
29. What Ride information must be hidden after completion?
30. What are the Ride history and personal data retention requirements?

These decisions must be confirmed with the business team and validated against applicable Portugal TVDE requirements.

---

# 22\. Implementation Phases

Part 13 should be implemented incrementally.

Each phase must be reviewed and accepted before moving to the next dependent phase.

## Phase 13A — Ride Database Foundation

Scope:

- Review existing Prisma schema.
- Define Ride model.
- Define Ride status enum.
- Define RideStatusHistory.
- Define required relations.
- Define database indexes and constraints.
- Define migration and rollback strategy.
- Add focused database tests.

Acceptance criteria:

- Prisma schema validates.
- Migration applies successfully on throwaway PostgreSQL.
- Existing data is preserved.
- Required constraints and indexes are verified.
- TypeScript types generate successfully.
- No unrelated schema changes are introduced.

## Phase 13B — Ride Request & Creation

Scope:

- Ride request validation.
- Customer authorization.
- Pickup and destination validation.
- Service availability validation.
- Idempotent Ride creation.
- Unique Ride reference.
- Initial Ride history.
- Dispatch initiation event.
- Customer Ride APIs.

Acceptance criteria:

- Valid Ride requests create one Ride.
- Invalid requests are rejected.
- Duplicate requests do not create duplicate Rides.
- Ride history is created reliably.
- Dispatch initiation is recoverable.

## Phase 13C — Ride Lifecycle & Status Management

Scope:

- Centralized Ride status service.
- Status transition matrix.
- Status transition validation.
- RideStatusHistory.
- Terminal status protection.
- Role-based status authorization.
- Concurrency safeguards.

Acceptance criteria:

- Valid transitions succeed.
- Invalid transitions fail.
- Unauthorized transitions are rejected.
- Concurrent transitions cannot corrupt Ride state.
- Every successful transition is auditable.

## Phase 13D — Driver Assignment Integration

Scope:

- Dispatch integration contract.
- Dispatch initiation.
- Assignment event handling.
- Driver and Vehicle assignment snapshots/references.
- Assignment validation.
- Reassignment handling.
- Assignment history integration.

Acceptance criteria:

- Only valid assignments update Ride state.
- Ineligible Drivers cannot be assigned.
- Duplicate assignment events are handled safely.
- Reassignment preserves previous assignment history.
- No duplicate active Driver assignment exists.

## Phase 13E — Driver Arrival & Ride Start

Scope:

- Driver arrival API.
- Arrival validation.
- Ride start API.
- Starting location snapshot.
- Status transition.
- Ride event publishing.
- Notification integration.

Acceptance criteria:

- Only the assigned Driver can confirm arrival.
- Only an eligible Ride state can be started.
- Duplicate start requests do not duplicate events.
- Unauthorized users cannot update Ride progress.

## Phase 13F — Ride Completion

Scope:

- Completion validation.
- Final distance and duration integration.
- Final fare integration.
- Completion timestamp.
- Completion history.
- Payment event integration.
- Driver earnings integration.
- Notification integration.

Acceptance criteria:

- Only an assigned Driver can complete the Ride.
- Ride cannot be completed before starting.
- Repeated completion requests are idempotent.
- Payment and earnings processing can recover from temporary failures.
- Completed Ride status is not reversed by downstream failures.

## Phase 13G — Cancellation Workflow

Scope:

- Customer cancellation.
- Driver cancellation request.
- Admin cancellation.
- Cancellation authorization.
- Cancellation reason and history.
- Dispatch cancellation integration.
- Refund integration.
- Audit logging.

Acceptance criteria:

- Unauthorized cancellation is rejected.
- Invalid cancellation stages are rejected.
- Dispatch receives cancellation events.
- Cancellation history is preserved.
- Refund processing is separate from Ride status management.

## Phase 13H — Final Integration & Acceptance

Scope:

- Operator and Fleet Manager Ride APIs.
- Admin Ride APIs.
- Ride history and audit verification.
- Real-time event integration.
- Observability.
- End-to-end testing.
- Security testing.
- Reliability testing.
- Documentation reconciliation.

Acceptance criteria:

- All required APIs work.
- Resource-level authorization is verified.
- Critical integrations are tested.
- Concurrency and idempotency tests pass.
- No critical security issues remain.
- All implementation documentation matches actual code.

---

# 23\. Final Architecture Principles

The Ride Management module must follow these principles:

1. Ride lifecycle must be centrally managed.
2. Ride status transitions must be validated.
3. Driver eligibility must come from the centralized Driver Eligibility service.
4. Driver assignment must be handled through Part 14 – Ride Matching & Dispatch.
5. Live GPS tracking must be handled through Part 15.
6. Fare calculation must be handled through Part 16.
7. Payment processing must be handled through Part 17.
8. Wallet and financial transactions must be handled through Part 18.
9. Ride completion and payment settlement must remain separate.
10. Operator and Fleet Manager access must follow ownership and membership permissions.
11. All important Ride actions must be auditable.
12. Critical operations must be idempotent and concurrency-safe.
13. Real-time updates must enforce resource-level authorization.
14. Existing active Rides must be handled independently from new Driver-dispatch eligibility.
15. Ride history must preserve important lifecycle events.
16. Cross-module integration must use documented contracts.
17. Personal and location data must follow applicable privacy and retention policies.
18. No module should duplicate another module's business logic.

---

# 24\. Related Specifications

The following documents define supporting or dependent modules:

- Part 1 – Basic Backend Setup
- Part 2 – TVDE Operator Management
- Part 3 – Fleet Manager Management
- Part 4 – Driver Registration
- Part 6 – Driver-Operator Association
- Part 7 – Vehicle Management
- Part 8 – Driver-Vehicle Assignment
- Part 9 – Driver Eligibility
- Part 10 – Dispatch Integration
- Part 11 – Notifications & Expiry Monitoring
- Part 12 – IMT Integration (deferred)
- Part 14 – Ride Matching & Dispatch System
- Part 15 – Real-Time Location Tracking System
- Part 16 – Fare Calculation & Pricing System
- Part 17 – Payment Management System
- Part 18 – Wallet & Transaction Management System
- Part 19 – Driver Earnings & Payout System
- Part 20 – Operator Revenue & Settlement
- Part 21 – Cancellation & Refund Management
- Part 27 – Security & GDPR Management
- Part 30 – Rating & Review Management
- Part 33 – Background Jobs & Scheduler

---

# 25\. Specification Completion Checklist

The specification is ready for implementation planning when:

- Ride lifecycle and status transition matrix are approved.
- Ride request requirements are approved.
- Database model and relationships are reviewed.
- Driver assignment ownership is confirmed.
- Cancellation workflow is approved.
- Fare and payment integration contracts are agreed.
- API contracts are reviewed.
- Operator and Fleet Manager access rules are approved.
- Privacy and retention requirements are documented.
- Implementation phases and acceptance criteria are approved.
- Dependencies with Parts 14–18 are documented.
- Existing backend architecture has been reviewed against this specification.

**Important:** This document defines the intended Part 13 architecture and requirements. It does not claim that the proposed Ride Management functionality, database models, endpoints, or workflows are already implemented. Actual implementation status must be established through repository inspection.

---

# 26\. ADR Alignment (Phase 4)

This section records the Architecture Decision Log decisions that changed this document.

| Decision | Change in this document |
| --- | --- |
| ADR-001 | `customerId` is `Customer.id` (§10.1) |
| ADR-002 | `driverId` is `Driver.id` (§10.1) |
| ADR-004 | Event names follow the Platform Event Catalogue (§17.4) |
| ADR-005 | New §6.5 and updates to §7.2 and §21.2 |
| ADR-009 | §6.2 uses `DriverAccountReader.accountGateOpen` |
| ADR-015 | §5.3, §5.4, §9.1, §9.2, §9.3 and §21.2 |
