# Part 16 – Fare Calculation & Pricing System

# Part 16 – Fare Calculation & Pricing System

**Priority:** P0  
**Module:** Fare Calculation & Pricing  
**Platform:** Portugal TVDE Ride-Sharing Platform  
**Document Type:** Backend Functional & Technical Specification  
**Dependencies:** Part 1–15

---

## 1\. Introduction

The Fare Calculation & Pricing module is responsible for calculating estimated and final ride fares based on configurable pricing rules.

It determines how much a Customer should pay for a Ride based on the applicable pricing configuration, estimated or verified ride distance, ride duration, waiting time, additional charges, approved discounts, and authorized pricing adjustments.

The module must provide consistent, transparent, accurate, and auditable fare calculations.

It must integrate with the existing Ride Management, Real-Time Location Tracking, Coupon & Offer Management, Payment Management, and future financial modules without duplicating their responsibilities.

### 1.1 Primary Objectives

- Calculate estimated Ride fares before booking.
- Calculate final Ride fares after completion.
- Support distance-based pricing.
- Support time-based pricing.
- Support configurable minimum fare.
- Support waiting charges.
- Support configurable additional charges.
- Support vehicle category-based pricing.
- Support service-area-based pricing where required.
- Support optional surge pricing.
- Support discounts and promotional pricing.
- Maintain pricing configuration history.
- Store immutable fare calculation snapshots.
- Generate detailed fare breakdowns.
- Integrate with Payment Management.
- Provide fare information to Driver Earnings and Operator Settlement modules.
- Support authorized fare adjustments.
- Maintain accurate financial calculation records.
- Ensure fare calculation is idempotent and recoverable.

### 1.2 Core Design Principles

- Pricing rules must be configurable.
- Estimated and final fare calculations must remain separate.
- Every fare calculation must have identifiable input sources.
- Historical fares must not change when pricing configurations change.
- Financial calculations must use safe monetary arithmetic.
- Final distance and duration must follow approved validation rules.
- Payment processing must remain separate from fare calculation.
- Driver earnings and Operator settlement must remain separate financial processes.

---

## 2\. Scope & Responsibility Boundaries

Part 16 must integrate with the existing architecture instead of duplicating responsibilities already implemented in previous modules.

### 2.1 Part 13 – Ride Management

Part 13 owns:

- Ride creation and lifecycle.
- Ride status transitions.
- Ride assignment records.
- Ride completion.
- Ride cancellation.
- Ride status history.
- Ride-level business rules.
- Final authorization of Ride state transitions.

Part 16 provides fare estimation and final fare calculation services to Ride Management.

When a Ride is completed:

1. Part 13 validates the Ride completion request.
2. Part 13 performs the authorized Ride status transition.
3. Part 13 triggers the final fare calculation workflow.
4. Part 16 calculates the final fare using validated Ride information.
5. Part 16 stores the final fare and calculation snapshot.
6. Part 16 emits the appropriate fare-calculated event.
7. Payment Management consumes the final payable amount through its own workflow.

Part 16 must not directly change Ride status.

Part 16 must not independently mark a Ride as completed.

### 2.2 Part 14 – Ride Matching & Dispatch

Part 14 owns:

- Driver availability.
- Driver eligibility filtering.
- Nearby Driver discovery.
- Matching and ranking.
- Ride offers.
- Driver reservation.
- Dispatch and reassignment workflows.

Part 16 may provide estimated fare information during Ride request creation where required.

However, Part 16 must not:

- Implement Driver matching.
- Manage Driver availability.
- Manage Ride dispatch.
- Assign Drivers.
- Duplicate dispatch pricing or reservation logic.

### 2.3 Part 15 – Real-Time Location Tracking

Part 15 owns:

- GPS location ingestion.
- Location validation.
- Latest Driver location.
- Location freshness.
- Ride tracking.
- Location history.
- Verified location information.
- Geofence verification.
- Location-based operational events.

Part 16 consumes approved trip distance and duration information from Part 15 or another explicitly approved source.

Part 16 must not implement a separate GPS tracking system.

Part 16 must not blindly trust Driver-submitted distance or duration.

### 2.4 Part 16 – Fare Calculation & Pricing

Part 16 owns:

- Pricing configuration.
- Pricing configuration versioning.
- Estimated fare calculation.
- Final fare calculation.
- Fare breakdown.
- Fare calculation snapshots.
- Pricing rule validation.
- Fare quote management.
- Pricing adjustments.
- Fare calculation audit history.
- Pricing-related monitoring.

### 2.5 Future Financial Modules

Part 16 provides the final payable amount and fare breakdown to Payment Management.

It may also provide relevant fare information to:

- Wallet & Transaction Management.
- Driver Earnings & Payout.
- Operator Revenue & Settlement.
- Fleet financial reporting.

However, Part 16 must not independently:

- Process card payments.
- Manage Customer wallets.
- Execute Driver payouts.
- Calculate final Operator settlements.
- Create financial ledger entries owned by other modules.
- Process refunds.
- Determine revenue recognition.
- Decide VAT ownership or commercial settlement allocation.

These responsibilities belong to their respective modules and approved accounting policies.

---

## 3\. User Roles & Responsibilities

### 3.1 CUSTOMER

Customers can:

- View estimated Ride fares.
- View applicable fare components.
- View the final fare after Ride completion.
- View detailed fare breakdowns.
- View applicable discounts and additional charges.
- View the applied currency.
- Raise fare-related disputes.
- View authorized fare adjustments.

Customers must not modify pricing rules.

Customers must only access fare information related to their own Rides.

### 3.2 DRIVER

Drivers can:

- View relevant Ride fare information according to platform policy.
- View authorized earnings-related fare summaries.
- View completed Ride fare summaries.
- Report fare-related issues.
- View relevant distance and duration information where authorized.

Drivers must not manually modify the calculated Ride fare.

Driver-submitted distance or duration must never be accepted as the authoritative final fare input without backend validation.

### 3.3 TVDE_OPERATOR

TVDE Operators can:

- View Rides and associated fare information for their Drivers.
- View permitted Operator revenue information.
- Monitor Ride pricing summaries.
- Access financial information according to permissions.
- Review authorized fare-related operational information.

### 3.4 FLEET_MANAGER

Fleet Managers can:

- View permitted Ride fare information.
- Monitor relevant Driver operational earnings information.
- Access financial summaries according to active OperatorMember permissions.

Fleet Managers must not modify platform-wide pricing configuration unless explicitly authorized.

### 3.5 ADMIN

Admins can:

- View platform-wide fare information according to permissions.
- Monitor fare calculation records.
- Investigate pricing disputes.
- Review pricing configurations according to assigned permissions.
- Apply authorized fare adjustments.
- Monitor pricing-related operational issues.

### 3.6 SUPER_ADMIN

Super Admins can:

- Manage global pricing configuration.
- Configure supported pricing strategies.
- Manage pricing rules and effective dates.
- Review platform-wide pricing activity.
- Authorize sensitive pricing configuration changes.

All administrative pricing changes and sensitive fare adjustments must be recorded in the audit log.

---

## 4\. Pricing Architecture

The pricing module should separate pricing configuration, fare estimation, final fare calculation, fare adjustment, and financial settlement.

### 4.1 Main Components

**Pricing Configuration**

Defines the active pricing rules and their effective periods.

**Fare Estimation**

Calculates an estimated fare before the Customer confirms a Ride.

**Fare Quote**

Stores the estimated fare, applied configuration, input information, and expiration details.

**Final Fare Calculation**

Calculates the final fare using approved Ride information.

**Fare Breakdown**

Stores individual fare components and calculation details.

**Pricing Snapshot**

Preserves the exact pricing rules and calculation inputs used for a fare.

**Pricing History**

Maintains historical pricing configuration changes.

**Fare Adjustment**

Stores authorized changes to an already calculated fare.

**Payment Integration**

Provides the final payable amount to Payment Management.

**Earnings Integration**

Provides relevant fare information to Driver Earnings and Operator Settlement.

### 4.2 Separation of Responsibilities

The Fare Calculation module is responsible for calculating Ride prices.

It should not independently:

- Process card payments.
- Create or capture payment sessions.
- Manage Customer wallets.
- Execute Driver payouts.
- Calculate final Operator settlements.
- Calculate Fleet commissions.
- Handle refunds.
- Determine VAT ownership.
- Determine revenue recognition.
- Modify Ride lifecycle status.

### 4.3 Existing PricingService Reuse

Before implementation, inspect the existing codebase for the current `PricingService` and related fare calculation logic.

If an existing PricingService already handles fare calculations:

- Reuse and extend it.
- Audit its existing calculation rules.
- Preserve compatible public interfaces where possible.
- Fix existing validation and idempotency problems.
- Avoid creating a second pricing engine.
- Avoid duplicating fare formulas across Ride Management and Pricing modules.

The final architecture must have one authoritative pricing calculation service.

---

## 5\. Pricing Configuration

The platform must support configurable pricing rules.

Pricing configuration should be manageable through authorized Admin or Super Admin operations.

### 5.1 Suggested Pricing Configuration

**PricingConfig**

| Field | Description |
| --- | --- |
| id  | Unique configuration ID |
| name | Configuration name |
| version | Configuration version |
| serviceType | Applicable Ride service |
| vehicleCategory | Applicable vehicle category |
| serviceAreaId | Applicable service area, nullable |
| baseFare | Initial fare |
| pricePerKm | Distance rate |
| pricePerMinute | Time rate |
| minimumFare | Minimum Ride fare |
| waitingChargePerMinute | Waiting charge rate |
| freeWaitingMinutes | Included waiting time |
| bookingFee | Optional booking fee |
| surgeMultiplier | Optional surge multiplier |
| currency | Pricing currency |
| status | Configuration status |
| effectiveFrom | Start date |
| effectiveUntil | Optional end date |
| createdBy | Creator User ID |
| createdAt | Creation timestamp |
| updatedAt | Last update timestamp |

The exact fields must be adapted to the existing Prisma schema and final approved business pricing model.

### 5.2 Configuration Status

Suggested statuses:

| Status | Description |
| --- | --- |
| DRAFT | Configuration is being prepared |
| ACTIVE | Configuration is currently applicable |
| INACTIVE | Configuration is disabled |
| SCHEDULED | Configuration is scheduled for future activation |
| ARCHIVED | Configuration is retained for historical purposes |

Only valid and applicable configurations may be used for new fare calculations.

### 5.3 Pricing Configuration Rules

The system must:

- Support effective dates.
- Prevent conflicting active configurations.
- Validate all pricing values.
- Maintain configuration versions.
- Record who created or changed a configuration.
- Avoid modifying historical Ride fare calculations.
- Support different pricing rules for vehicle categories where required.
- Support different pricing rules for service areas where required.
- Support explicit currency configuration.
- Preserve the exact configuration used by every FareQuote and RideFare.

A pricing configuration used for an existing FareQuote must remain identifiable even after a new configuration becomes active.

### 5.4 Configuration Versioning

An activated pricing configuration must not be edited in a way that changes previously generated quotes or completed Ride fares.

When a material pricing rule changes:

1. Create a new configuration version.
2. Validate the new configuration.
3. Define its effective date.
4. Activate it through an authorized operation.
5. Preserve the previous version.
6. Ensure existing quotes and completed Rides retain their original configuration references or snapshots.

---

## 6\. Base Fare Calculation

Base Fare is the initial charge associated with a Ride.

It may cover the initial service charge before distance-based and time-based components are added.

### 6.1 Base Fare Rules

The base fare may vary according to:

- Vehicle category.
- Ride service type.
- Service area.
- Applicable pricing configuration.
- Effective date.

### 6.2 Calculation

The base fare is retrieved from the applicable PricingConfig.

It must not be hardcoded inside Ride Management, Dispatch, or Controller logic.

---

## 7\. Distance-Based Pricing

Distance-based pricing calculates the fare according to the approved Ride distance.

### 7.1 Distance Sources

The system must distinguish between:

- Estimated route distance.
- GPS-observed distance.
- Verified or approved final Ride distance.
- Driver-reported distance.
- Routing-service distance.

These sources are not interchangeable.

### 7.2 Estimated Distance

Estimated distance may be obtained from an approved routing service.

It is used for estimated fare calculation before Ride confirmation.

The routing provider and calculation method must be recorded where required.

### 7.3 Final Distance

Final distance must follow an approved methodology using reliable Ride information.

Part 15 is the primary source for GPS tracking and location history.

The final distance calculation may use:

- Validated GPS location history.
- Approved trip tracking records.
- Reliable routing information.
- An explicitly approved fallback methodology.

The calculation must account for:

- GPS interruptions.
- Poor location accuracy.
- Duplicate location updates.
- Out-of-order updates.
- Suspicious location jumps.
- Missing location records.
- Route deviations.
- Authorized additional stops.

A GPS-observed distance must not automatically be treated as the final billable distance without the approved validation methodology.

### 7.4 Distance Fare Formula

If pricing uses a per-kilometre rate:

DistanceFare = BillableDistanceKm × PricePerKm

Example:

- Billable distance: 12 km
- Price per km: €1.20

Distance fare:

12 × 1.20 = €14.40

The numbers are illustrative only and are not proposed production rates.

### 7.5 Distance Validation

The system must validate:

- Distance is non-negative.
- Distance is within configured limits.
- Ride has valid start and completion information.
- Final distance is available.
- Distance source is recorded.
- Distance is consistent with available tracking information.
- Distance does not exceed approved maximum limits without review.
- Suspicious or incomplete trip data is flagged.

### 7.6 Distance Input Security

The system must never accept an arbitrary Driver-submitted distance as the authoritative final fare input.

Distance must be resolved and validated by the backend.

Validation should include:

- Maximum billable distance.
- Maximum reasonable route duration.
- Distance-to-duration plausibility.
- Available Part 15 tracking data.
- Approved fallback rules.

If final distance cannot be verified, the system must follow an explicit fallback or manual review policy.

It must not silently calculate an unrestricted fare.

---

## 8\. Time-Based Pricing

Time-based pricing calculates a fare based on the billable Ride duration.

### 8.1 Time Sources

The system should use:

- Ride start timestamp.
- Ride completion timestamp.
- Approved Ride duration calculation.
- Validated tracking information where required.

The system should distinguish between:

- Total Ride duration.
- Billable Ride duration.
- Waiting duration.
- Pickup approach time.
- Other separately chargeable periods.

### 8.2 Time Fare Formula

TimeFare = BillableDurationMinutes × PricePerMinute

Example:

- Billable duration: 20 minutes
- Price per minute: €0.25

Time fare:

20 × 0.25 = €5.00

These values are illustrative only.

### 8.3 Time Calculation Rules

The system must define:

- Whether time starts when the Driver confirms Ride start.
- Whether stopped traffic is included.
- Whether waiting time is charged separately.
- Whether pickup approach time is chargeable.
- How incomplete tracking is handled.
- How interrupted tracking is handled.
- How timestamps are normalized and validated.
- How timezone differences are handled.

Waiting time must not be charged twice through both time fare and a separate waiting charge unless explicitly intended by the approved pricing model.

### 8.4 Time Input Validation

The backend must validate:

- Start time exists.
- Completion time exists.
- Completion time is after start time.
- Duration is non-negative.
- Duration is within configured limits.
- Duration is consistent with Ride lifecycle records.
- Driver-provided duration cannot override authoritative backend timestamps.

An invalid or unreasonable duration must not produce an unrestricted final fare.

---

## 9\. Minimum Fare

Minimum Fare defines the lowest permitted Ride fare before applicable additional charges, discounts, taxes, or other adjustments, according to the approved pricing policy.

### 9.1 Minimum Fare Formula

If the base fare, distance fare, and time fare are below the minimum fare:

CalculatedFare = max(MinimumFare, BaseFare + DistanceFare + TimeFare)

Additional pricing components must be applied according to the approved calculation order.

### 9.2 Minimum Fare Rules

- Minimum fare should be configurable.
- It may vary by vehicle category.
- It may vary by service area.
- It must be applied consistently to estimates and final calculations.
- The system must record whether the minimum fare was applied.
- The calculation snapshot must preserve the applicable minimum fare.

---

## 10\. Waiting Charge

Waiting Charge represents an additional charge for eligible waiting time.

### 10.1 Waiting Time Scenarios

Possible scenarios:

- Driver arrives at pickup.
- Customer takes additional time to arrive.
- Customer requests a stop during the Ride.
- Driver waits at an authorized intermediate location.

The platform must define which scenarios are chargeable.

### 10.2 Waiting Charge Formula

BillableWaitingMinutes = max(0, TotalWaitingMinutes - FreeWaitingMinutes)

WaitingCharge = BillableWaitingMinutes × WaitingChargePerMinute

Example:

- Total waiting time: 8 minutes
- Free waiting time: 3 minutes
- Chargeable waiting time: 5 minutes
- Waiting charge per minute: €0.20

Waiting charge:

5 × 0.20 = €1.00

These values are illustrative only.

### 10.3 Waiting Time Validation

The system must define:

- When waiting time starts.
- When waiting time ends.
- Whether Driver confirmation is required.
- Whether Customer notification is required.
- How waiting time is recorded.
- Whether Part 15 tracking evidence is required.
- How disputed waiting time is handled.
- Whether waiting time is included in time-based fare.

### 10.4 Duplicate Waiting Charges

The system must prevent the same waiting period from being charged more than once.

Waiting charge records must preserve:

- Start timestamp.
- End timestamp.
- Billable duration.
- Free waiting duration.
- Applied rate.
- Calculated amount.
- Applicable Ride ID.

---

## 11\. Additional Charges

The pricing system may support additional fare components.

Possible components:

- Booking fee.
- Airport surcharge.
- Special service fee.
- Additional stop charge.
- Toll charges.
- Other approved service-related charges.

### 11.1 Additional Charge Structure

Each additional charge should include:

- Charge type.
- Charge amount.
- Calculation method.
- Applicability conditions.
- Effective period.
- Currency.
- Tax treatment.
- Description.
- Evidence or reference where required.

### 11.2 Additional Charge Rules

Additional charges must:

- Be explicitly configured.
- Have a valid business purpose.
- Be shown in the fare breakdown when applicable.
- Avoid duplicate application.
- Follow approved pricing and legal requirements.
- Preserve their calculation source.
- Be auditable.

No additional charge should be introduced merely through an undocumented hardcoded calculation.

### 11.3 Pass-Through Charges

Tolls and other pass-through charges may require separate commercial and accounting treatment.

The platform must distinguish:

- Customer charge.
- Actual external cost.
- Platform revenue.
- Operator or Driver entitlement, where applicable.

Part 16 calculates the applicable Customer fare component.

The financial ownership and settlement treatment must be handled by the relevant financial modules and approved accounting policy.

---

## 12\. Surge Pricing

Surge Pricing may increase Ride fares when demand exceeds available Driver supply.

This feature should be optional and disabled until the business approves the strategy.

### 12.1 Surge Pricing Factors

Possible factors:

- Number of active Ride requests.
- Number of eligible online Drivers.
- Demand within a geographical area.
- Vehicle category.
- Time period.
- Special operational conditions.

### 12.2 Surge Multiplier

Example formula:

SurgeAdjustedFare = EligibleFareComponents × SurgeMultiplier

The business must decide which fare components are affected by surge pricing.

### 12.3 Surge Rules

- Surge multiplier must be configurable.
- Maximum surge multiplier must be configurable.
- Applicable area and time window must be recorded.
- Customer must see the estimated surge adjustment before confirming the Ride.
- Applied surge value must be stored with the FareQuote.
- Final calculation must follow the approved surge policy.
- Surge changes must not silently modify an already accepted fare quote.
- Expired quotes must be recalculated according to current applicable rules.

### 12.4 Surge Pricing Transparency

The platform should clearly communicate when surge pricing applies.

The system must not apply an undisclosed surge multiplier after Ride completion.

---

## 13\. Estimated Fare Calculation

Estimated Fare is calculated before the Customer confirms a Ride request.

### 13.1 Required Information

- Pickup location.
- Destination location.
- Estimated route distance.
- Estimated travel duration.
- Vehicle category.
- Ride service type.
- Applicable PricingConfig.
- Applicable additional charges.
- Applicable surge multiplier.
- Applicable discounts, where supported.
- Currency.
- Applicable tax treatment.

### 13.2 Estimated Fare Workflow

1. Customer submits pickup and destination.
2. Backend validates locations.
3. Routing service provides estimated distance and duration.
4. Backend selects applicable pricing configuration.
5. Validate pricing configuration.
6. Calculate base fare.
7. Calculate estimated distance fare.
8. Calculate estimated time fare.
9. Apply minimum fare.
10. Apply applicable waiting assumptions, if supported.
11. Apply applicable additional charges.
12. Apply approved surge pricing.
13. Apply applicable discounts according to approved rules.
14. Apply applicable taxes according to the approved tax model.
15. Generate fare breakdown.
16. Store the FareQuote.
17. Return estimated fare to Customer.

### 13.3 Estimated Fare Consistency

The same input and pricing configuration must produce a deterministic result.

The system must record:

- Estimated distance.
- Estimated duration.
- Distance source.
- Duration source.
- Pricing configuration version.
- Applied rates.
- Applied adjustments.
- Calculation timestamp.

### 13.4 Fare Quote

The system should create a FareQuote record.

Suggested fields:

| Field | Description |
| --- | --- |
| id  | Quote ID |
| customerId | Customer ID. This is `Customer.id`, not `User.id` (ADR-001) |
| pricingConfigId | Applied pricing configuration |
| pricingConfigVersion | Configuration version |
| pickup | Pickup information |
| destination | Destination information |
| estimatedDistance | Estimated distance |
| estimatedDuration | Estimated duration |
| distanceSource | Routing source |
| durationSource | Routing source |
| fareBreakdown | Detailed calculation |
| estimatedFare | Estimated payable fare |
| currency | Currency |
| surgeMultiplier | Applied multiplier |
| discountSnapshot | Applied discount information |
| taxSnapshot | Applicable tax information |
| expiresAt | Quote expiration |
| status | Quote status |
| createdAt | Creation timestamp |

The final model must follow the existing Prisma schema and database conventions.

### 13.5 Suggested Quote Statuses

- ACTIVE
- EXPIRED
- ACCEPTED
- CANCELLED

### 13.6 Quote Expiration

Fare quotes must have a configurable expiration period.

If a quote expires before Ride confirmation:

- Customer must request a new estimate.
- The system must recalculate using the currently applicable pricing configuration.
- The Customer must see the updated estimate before confirming.
- The expired quote must remain available for historical audit purposes.

### 13.7 Quote Acceptance

If the existing Ride creation workflow accepts a FareQuote:

- Validate Customer ownership.
- Validate quote status.
- Validate expiration.
- Validate that the quote has not already been consumed.
- Preserve the accepted quote reference with the Ride.
- Preserve the applied pricing snapshot.
- Prevent duplicate quote consumption where the business rules require it.

Do not create a second quote acceptance workflow if Ride Management already provides equivalent functionality.

---

## 14\. Final Fare Calculation

Final Fare is calculated after the Ride is completed.

### 14.1 Required Information

- Ride ID.
- Customer ID.
- Assigned Driver ID.
- Applicable PricingConfig snapshot.
- Verified final distance.
- Approved final duration.
- Chargeable waiting duration.
- Additional charges.
- Approved discounts.
- Applicable surge pricing.
- Applicable tax treatment.
- Accepted FareQuote, where applicable.

### 14.2 Final Fare Workflow

1. Part 13 validates Ride completion.
2. Part 13 triggers final fare calculation.
3. Part 16 retrieves the authoritative Ride information.
4. Part 16 retrieves the accepted pricing snapshot.
5. Part 16 retrieves verified distance information from Part 15 or an approved fallback source.
6. Part 16 validates final distance.
7. Part 16 calculates final duration.
8. Part 16 validates duration.
9. Part 16 determines chargeable waiting time.
10. Part 16 calculates base fare.
11. Part 16 calculates distance fare.
12. Part 16 calculates time fare.
13. Part 16 applies minimum fare.
14. Part 16 applies waiting charges.
15. Part 16 applies additional charges.
16. Part 16 applies approved surge pricing.
17. Part 16 applies approved discounts.
18. Part 16 calculates applicable taxes according to the approved tax model.
19. Part 16 generates the final fare breakdown.
20. Part 16 stores the immutable final fare.
21. Part 16 emits the appropriate fare-calculated event.
22. Payment Management receives the final payable amount.
23. Relevant financial modules receive the required fare information through their own integration workflows.

### 14.3 Final Fare Calculation Authority

Part 16 must be the single authoritative service for final fare calculation.

Part 13 may trigger or coordinate the calculation but must not duplicate fare formulas.

Part 15 provides tracking data but must not calculate the Customer's final fare.

### 14.4 Fare Calculation Snapshot

Every completed Ride must retain an immutable snapshot of the pricing rules used.

This snapshot should include:

- Pricing configuration ID.
- Pricing configuration version.
- Base fare.
- Price per kilometre.
- Price per minute.
- Minimum fare.
- Waiting charge rules.
- Additional charges.
- Surge multiplier.
- Discount details.
- Tax details.
- Distance input.
- Duration input.
- Waiting time input.
- Input source information.
- Calculation timestamp.
- Calculation version.
- Final fare breakdown.

A later pricing configuration change must not alter an existing completed Ride's fare.

### 14.5 Final Fare Calculation Failure

If final fare calculation fails:

- The Ride completion workflow must follow the approved Part 13 orchestration policy.
- The system must not silently generate an arbitrary fare.
- The Ride must not receive a duplicate final fare record.
- The failure must be recorded.
- A retryable failure must be recoverable.
- An unrecoverable or unverifiable input must be flagged for review.
- Payment Management must not receive an unverified payable amount.

The system must define whether Ride completion can finish while final fare calculation is pending.

That decision must be consistent with the existing Part 13 Ride lifecycle.

---

## 15\. Fare Breakdown

The system must provide a transparent fare breakdown.

### 15.1 Suggested Fare Breakdown

| Component | Amount |
| --- | --- |
| Base Fare | Calculated amount |
| Distance Fare | Calculated amount |
| Time Fare | Calculated amount |
| Waiting Charge | Calculated amount |
| Additional Charges | Calculated amount |
| Surge Adjustment | Calculated amount |
| Discount | Deducted amount |
| Tax | According to approved tax model |
| Final Payable Amount | Calculated total |

The displayed breakdown must reflect the actual calculation method.

### 15.2 Fare Component Structure

Each fare component should preserve:

- Component type.
- Description.
- Calculation method.
- Input quantity.
- Applied rate.
- Calculated amount.
- Currency.
- Tax treatment.
- Source.
- Whether it increases or decreases the total.

### 15.3 Fare Breakdown Requirements

- Store every applicable component.
- Store the calculation method.
- Store the applied rate.
- Store the input quantity.
- Store the calculated amount.
- Store the currency.
- Store whether the component is taxable.
- Clearly distinguish additions and deductions.
- Preserve the original calculation result.
- Provide a Customer-friendly representation.

The system must not display a breakdown that differs from the actual stored calculation.

---

## 16\. Discounts & Pricing Adjustments

The pricing system must support integration with Coupon and Offer Management.

### 16.1 Discount Types

Possible discount types:

- Fixed amount discount.
- Percentage discount.
- Promotional discount.
- Coupon-based discount.
- Other approved promotional adjustments.

### 16.2 Discount Validation

Before applying a discount, validate:

- Coupon or promotion is active.
- Customer is eligible.
- Applicable service type matches.
- Vehicle category matches, if restricted.
- Minimum fare conditions are satisfied.
- Usage limit is not exceeded.
- Expiration date is valid.
- Discount does not exceed the permitted amount.
- Discount is not already consumed.
- Applicable Ride or quote ownership is correct.

### 16.3 Discount Application

The system must store:

- Discount ID.
- Promotion or coupon ID.
- Discount type.
- Discount value.
- Calculated discount amount.
- Applicable fare components.
- Calculation order.
- Application timestamp.
- Pricing snapshot reference.

### 16.4 Discount Integration Boundary

Coupon & Offer Management remains responsible for:

- Coupon validity.
- Promotion eligibility.
- Usage limits.
- Redemption rules.
- Promotion lifecycle.

Part 16 is responsible for applying the approved discount amount to the fare calculation.

Part 16 must not duplicate Coupon & Offer validation logic.

### 16.5 Discount Idempotency

A repeated fare calculation must not consume or apply the same coupon multiple times.

The discount redemption workflow must be idempotent and integrated with the existing Coupon & Offer module.

---

## 17\. Currency & Rounding

The pricing system must use a consistent currency and monetary calculation strategy.

### 17.1 Currency

The initial Portugal market configuration is expected to use EUR.

Currency must be stored explicitly with:

- FareQuote.
- RideFare.
- FareAdjustment.
- PricingConfig.
- FareBreakdown.

The system must not assume that all future markets will use the same currency.

### 17.2 Monetary Precision

The backend should use a safe decimal or integer-minor-unit strategy for financial calculations.

Avoid ordinary floating-point arithmetic for financial totals.

Use the existing project's established monetary representation where possible.

### 17.3 Rounding Rules

The platform must define:

- Precision for intermediate calculations.
- Final currency rounding.
- Discount rounding.
- Tax rounding.
- Component-level versus total-level rounding.
- Rounding behavior for partial minutes and distance units.

All rounding rules must be applied consistently across estimates, final fares, payments, and financial reports.

### 17.4 Calculation Determinism

The same:

- Pricing configuration.
- Input distance.
- Input duration.
- Waiting time.
- Additional charges.
- Discounts.
- Tax rules.

Must produce the same result under the same calculation version.

---

## 18\. Pricing Configuration Management

Pricing configuration changes must be controlled.

### 18.1 Admin APIs

Suggested endpoints:

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | /admin/pricing/configs | Create pricing configuration |
| GET | /admin/pricing/configs | List pricing configurations |
| GET | /admin/pricing/configs/:configId | Get configuration details |
| PATCH | /admin/pricing/configs/:configId | Update draft configuration |
| POST | /admin/pricing/configs/:configId/activate | Activate configuration |
| POST | /admin/pricing/configs/:configId/deactivate | Deactivate configuration |
| GET | /admin/pricing/history | View configuration history |

Activated pricing configurations should not be edited in a way that changes historical fare calculations.

A new version should be created when a material pricing rule changes.

### 18.2 Customer APIs

Suggested endpoints:

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | /pricing/estimate | Calculate estimated fare |
| GET | /pricing/quotes/:quoteId | Retrieve fare quote |
| POST | /pricing/quotes/:quoteId/accept | Accept fare quote, if required by workflow |

The actual routes must follow existing API conventions.

If equivalent routes already exist, extend them instead of creating duplicates.

### 18.3 Internal Service Operations

Suggested internal operations:

- Resolve pricing configuration.
- Calculate estimated fare.
- Calculate final fare.
- Validate fare inputs.
- Validate distance.
- Validate duration.
- Validate discount result.
- Calculate waiting charge.
- Generate fare breakdown.
- Store pricing snapshot.
- Calculate authorized fare adjustment.
- Retrieve historical fare calculation.

### 18.4 Internal Service Boundaries

Controllers should not contain fare formulas.

Ride Management should call the PricingService through a clear service interface.

The PricingService must remain the single calculation authority.

---

## 19\. Fare Adjustment & Dispute Management

The platform may need to handle fare disputes and authorized adjustments.

### 19.1 Possible Scenarios

- Incorrect route distance.
- Incorrect waiting time.
- Incorrect additional charge.
- Incorrect discount.
- Payment calculation discrepancy.
- Approved Customer complaint.
- Operational correction.
- Verified tracking-data correction.

### 19.2 Adjustment Rules

An adjustment must include:

- Ride ID.
- Original fare.
- Adjustment amount.
- Adjustment reason.
- Adjustment type.
- Authorized actor.
- Approval status where required.
- Timestamp.
- Supporting evidence where applicable.
- Related original fare reference.

### 19.3 Adjustment Types

Possible types:

- ADDITIONAL_CHARGE.
- DISCOUNT.
- REFUND_REQUESTED.
- MANUAL_CORRECTION.
- OTHER_APPROVED_ADJUSTMENT.

The final enum must follow the approved business model.

### 19.4 Adjustment Integrity

The original fare calculation must remain preserved.

An adjustment must create a separate record rather than silently overwriting the original fare.

The system must preserve:

- Original fare snapshot.
- Adjustment amount.
- Adjusted payable amount.
- Adjustment reason.
- Authorized actor.
- Approval information.
- Related payment reference, if applicable.

### 19.5 Payment Integration

If a fare adjustment occurs after payment:

- Determine whether additional payment is required.
- Determine whether a partial or full refund is required.
- Trigger the appropriate Payment Management workflow.
- Record the adjustment reference.
- Preserve the original payment and fare records.

Part 16 determines the fare adjustment amount.

Payment Management performs the actual payment or refund operation.

---

## 20\. Integration With Other Modules

| Module | Integration |
| --- | --- |
| Ride Management (Part 13) | Ride lifecycle, completion, and final fare calculation trigger |
| Ride Matching & Dispatch (Part 14) | Estimated pricing context where required |
| Real-Time Location Tracking (Part 15) | Verified distance, duration, and tracking information |
| Part 26 (Customer Management) | Customer information and ownership |
| Vehicle Management | Vehicle category |
| Coupon & Offer Management | Discount and promotion validation |
| Payment Management | Final payable amount and fare adjustment requests |
| Wallet & Transaction Management | Required fare information for financial workflows |
| Driver Earnings & Payout | Fare information required for earnings calculations |
| Operator Revenue & Settlement | Fare information required for settlement calculations |
| Part 28 (Notification Management) | Fare and payment notifications |
| Part 24 (Admin Management) | Pricing configuration and adjustments |
| Part 25 (Global Settings) | Approved pricing-related configuration |

Each module must maintain its own responsibilities.

### 20.1 Part 13 Integration

Part 13 triggers final fare calculation after authorized Ride completion.

Part 16 returns:

- Final fare.
- Fare breakdown.
- Calculation status.
- Pricing snapshot reference.
- Calculation reference.

Part 13 remains the authority for Ride lifecycle.

### 20.2 Part 15 Integration

Part 16 consumes validated trip information from Part 15.

The integration should provide:

- Verified or approved distance.
- Ride duration.
- Tracking data quality.
- Location history reference.
- Distance calculation method.
- Data completeness status.

Part 16 must not directly access arbitrary GPS updates as if they were already verified final distance.

### 20.3 Payment Management Integration

Part 16 provides:

- Ride ID.
- Customer ID.
- Final payable amount.
- Currency.
- Fare breakdown reference.
- Fare calculation reference.
- Payment idempotency reference.

Payment Management remains responsible for payment initialization, processing, reconciliation, and payment status.

### 20.4 Driver Earnings & Operator Settlement Integration

Part 16 provides fare calculation information.

Driver Earnings and Operator Settlement must independently apply their approved financial allocation rules.

Part 16 must not assume that the full Customer fare belongs to the platform or Driver.

---

## 21\. Security & Access Control

The system must enforce resource-level authorization and role-based access control.

### 21.1 CUSTOMER

- Can request estimated fares.
- Can view their own fare quotes.
- Can view fare breakdowns for their own Rides.
- Can view authorized adjustments.
- Cannot change pricing configuration.
- Cannot access another Customer's fare information.

### 21.2 DRIVER

- Can view authorized Ride fare information.
- Can view permitted earnings summaries.
- Cannot change calculated fare.
- Cannot submit arbitrary final distance or duration.

### 21.3 TVDE_OPERATOR

- Can view permitted fare and operational financial information.
- Cannot modify global pricing rules.
- Cannot access another Operator's financial information.

### 21.4 FLEET_MANAGER

- Can view permitted financial information within their active Operator membership.
- Cannot access another Operator's financial records.
- Cannot modify platform-wide pricing rules without explicit authorization.

### 21.5 ADMIN

- Can manage pricing configuration only with required permissions.
- Can perform authorized fare adjustments.
- Must provide an adjustment reason where required.

### 21.6 SUPER_ADMIN

- Can manage global pricing policies and sensitive configuration changes.
- Sensitive operations must be auditable.

### 21.7 Audit Requirements

Record:

- Pricing configuration creation.
- Pricing configuration updates.
- Configuration activation.
- Configuration deactivation.
- Pricing rule changes.
- Manual fare adjustments.
- Authorized fare recalculation.
- Sensitive fare access where required.

---

## 22\. Reliability, Idempotency & Data Consistency

The pricing system must handle:

- Duplicate fare calculation requests.
- Repeated Ride completion events.
- Pricing configuration changes during active Rides.
- Fare quote expiration.
- Duplicate discount application.
- Payment retries.
- Post-payment fare adjustments.
- Concurrent pricing configuration activation.
- Background worker failures.
- Redis or database interruptions where relevant.

### 22.1 Final Fare Idempotency

Final fare calculation must be idempotent.

For a Ride:

- One authoritative final fare calculation must exist.
- Repeated completion events must not create duplicate final fare records.
- Repeated requests must return the existing final fare when appropriate.
- A retry must not create duplicate discount redemption.
- A retry must not create duplicate payment requests.
- Calculation state must be recoverable.

Use a stable Ride-based idempotency key or an equivalent existing project convention.

### 22.2 Idempotency Lookup Order

The system must check an existing idempotent result before resolving new calculation inputs that may have changed.

For example:

1. Receive final fare calculation request.
2. Validate request identity and authorization.
3. Check whether a final fare already exists for the Ride.
4. If an existing completed result exists, return that result.
5. Otherwise resolve the applicable pricing snapshot and validated inputs.
6. Perform calculation.
7. Persist the result atomically.
8. Return the stored result.

This prevents a repeated request from failing merely because a temporary fare quote or cached estimate has expired.

### 22.3 Fare Calculation Snapshot

The final fare calculation must preserve:

- Original inputs.
- Applied configuration.
- Calculation version.
- Calculation result.
- Calculation timestamp.
- Source references.

A retry must not silently recalculate an already finalized fare using a newer pricing configuration.

### 22.4 Transactional Consistency

Where appropriate:

- Store the final fare.
- Store the calculation snapshot.
- Store related fare breakdown records.
- Create downstream event/outbox records.

These operations should use an appropriate database transaction.

Use the existing event/outbox infrastructure.

Do not introduce a duplicate event delivery system.

### 22.5 Concurrency Protection

The system must protect against:

- Concurrent final fare calculations for the same Ride.
- Concurrent pricing configuration activation.
- Concurrent quote acceptance.
- Duplicate discount application.
- Concurrent fare adjustments.

Use appropriate database transactions, unique constraints, and locking strategies.

A Redis lock alone must not be treated as sufficient protection for financial integrity.

---

## 23\. Suggested Database Models

The following models are recommended.

The final implementation must reconcile these suggestions with the existing Prisma schema and current codebase.

### 23.1 PricingConfig

Stores pricing rules and configuration versions.

Suggested fields:

- id
- name
- version
- serviceType
- vehicleCategory
- serviceAreaId
- baseFare
- pricePerKm
- pricePerMinute
- minimumFare
- waitingChargePerMinute
- freeWaitingMinutes
- bookingFee
- surgeMultiplier
- currency
- status
- effectiveFrom
- effectiveUntil
- createdBy
- createdAt
- updatedAt

### 23.2 FareQuote

Stores estimated fare information before Ride confirmation.

Suggested fields:

- id
- customerId
- pricingConfigId
- pricingConfigVersion
- pickup
- destination
- estimatedDistance
- estimatedDuration
- distanceSource
- durationSource
- fareBreakdown
- estimatedFare
- currency
- surgeMultiplier
- discountSnapshot
- taxSnapshot
- status
- expiresAt
- createdAt

### 23.3 RideFare

Stores final fare calculation for a Ride.

Suggested fields:

- id
- rideId
- customerId
- driverId
- pricingConfigId
- pricingConfigVersion
- distance
- duration
- waitingDuration
- distanceSource
- durationSource
- fareBreakdown
- subtotal
- discountAmount
- taxAmount
- finalPayableAmount
- currency
- calculationVersion
- calculatedAt
- createdAt

A unique constraint should prevent multiple authoritative final fare records for the same Ride, according to the approved adjustment model.

### 23.4 FareAdjustment

Stores authorized fare adjustments.

Suggested fields:

- id
- rideId
- rideFareId
- adjustmentType
- originalAmount
- adjustmentAmount
- adjustedAmount
- reason
- actorId
- approvalStatus
- evidenceReference
- createdAt
- updatedAt

### 23.5 PricingHistory

Stores pricing configuration changes and activation history, if not already handled through versioned configuration records and audit logs.

### 23.6 FareBreakdown

This may be an embedded JSON structure inside FareQuote and RideFare rather than a separate database model.

The final model design should avoid unnecessary duplication.

### 23.7 Database Design Requirements

- Follow existing Prisma conventions.
- Use appropriate decimal or integer monetary types.
- Add indexes for Ride ID, Customer ID, configuration ID, and status where required.
- Add appropriate unique constraints.
- Preserve historical snapshots.
- Avoid unnecessary duplicate relations.
- Use database transactions for financial consistency.

---

## 24\. Background Jobs

Suggested background jobs:

### 24.1 Fare Quote Expiration

- Identify expired quotes.
- Update quote status.
- Prevent expired quotes from being accepted.
- Preserve quote history.

### 24.2 Pricing Configuration Activation

- Activate scheduled configurations.
- Deactivate superseded configurations where appropriate.
- Validate effective dates.
- Prevent conflicting active configurations.

### 24.3 Fare Calculation Recovery

- Identify completed Rides without a final fare.
- Retry safe fare calculation.
- Check existing final fare before retrying.
- Prevent duplicate financial records.
- Flag unrecoverable cases for review.

### 24.4 Pricing Reconciliation

- Compare final fare records with payment requests.
- Identify amount inconsistencies.
- Identify missing downstream events.
- Generate operational alerts.

### 24.5 Fare Adjustment Processing

Where asynchronous processing is required:

- Identify pending authorized adjustments.
- Trigger appropriate Payment Management workflows.
- Track processing results.
- Prevent duplicate adjustment processing.

Jobs must be idempotent and safe for multiple worker instances.

---

## 25\. Monitoring & Analytics

The platform should monitor:

- Total fare calculations.
- Estimated versus final fare differences.
- Average Ride fare.
- Average distance fare.
- Average time fare.
- Waiting charge totals.
- Additional charge totals.
- Discount totals.
- Surge pricing usage.
- Fare calculation failures.
- Fare adjustment frequency.
- Pricing configuration changes.
- Payment amount discrepancies.
- Invalid distance inputs.
- Invalid duration inputs.
- Unverified tracking data.
- Duplicate calculation requests.
- Failed fare calculation recovery jobs.
- Fare calculation processing latency.

These metrics should support financial and operational reporting.

Sensitive Customer or Driver information must not be unnecessarily included in monitoring logs.

---

## 26\. Testing Requirements

Testing must cover unit, integration, security, concurrency, and failure-recovery scenarios.

All tests must use isolated local test infrastructure.

Use a dedicated throwaway PostgreSQL database, local Redis, and mocked external providers where applicable.

Never run tests against production or hosted Supabase databases.

### 26.1 Estimated Fare

- Valid fare estimation.
- Different vehicle categories.
- Different pricing configurations.
- Different service areas.
- Minimum fare application.
- Surge pricing.
- Discount application.
- Expired quote.
- Invalid pickup location.
- Invalid destination.
- Invalid route information.
- Invalid currency configuration.
- Configuration effective-date validation.

### 26.2 Distance-Based Fare

- Valid estimated distance.
- Valid verified final distance.
- Zero distance.
- Negative distance.
- Excessive distance.
- Missing distance.
- Invalid distance source.
- Unverified Driver-submitted distance.
- GPS tracking interruption.
- Incomplete location history.
- Suspicious location jump.
- Route deviation.
- Maximum distance validation.

A very large arbitrary distance must never produce an unrestricted fare.

### 26.3 Time-Based Fare

- Valid Ride duration.
- Zero duration.
- Negative duration.
- Completion timestamp before start timestamp.
- Excessive duration.
- Missing timestamps.
- Invalid Driver-submitted duration.
- Interrupted tracking.
- Waiting time separation.
- Duplicate waiting time prevention.

### 26.4 Final Fare

- Distance-based calculation.
- Time-based calculation.
- Waiting charge.
- Minimum fare.
- Additional charges.
- Discounts.
- Surge pricing.
- Tax calculation.
- Correct rounding.
- Pricing snapshot preservation.
- Final fare calculation after Ride completion.

### 26.5 Pricing Configuration

- Create configuration.
- Update draft configuration.
- Activate configuration.
- Deactivate configuration.
- Scheduled activation.
- Conflicting configurations.
- Effective-date validation.
- Historical configuration preservation.
- Unauthorized configuration changes.
- Concurrent configuration activation.

### 26.6 Fare Quote

- Create quote.
- Retrieve own quote.
- Prevent cross-Customer access.
- Accept valid quote.
- Reject expired quote.
- Prevent duplicate quote consumption.
- Preserve accepted pricing snapshot.
- Recalculate expired quote.

### 26.7 Reliability & Idempotency

- Duplicate final fare calculation.
- Repeated Ride completion event.
- Existing final fare replay.
- Fare quote expiration before retry.
- Duplicate discount application.
- Concurrent final fare requests.
- Database transaction failure.
- Failed downstream event delivery.
- Fare calculation recovery.
- Payment retry without duplicate fare calculation.

### 26.8 Fare Adjustment

- Authorized adjustment.
- Unauthorized adjustment.
- Missing adjustment reason.
- Invalid adjustment amount.
- Adjustment after payment.
- Preserve original fare.
- Duplicate adjustment prevention.
- Adjustment audit history.

### 26.9 Security

- Customer accessing another Customer's fare.
- Driver accessing unauthorized fare data.
- Fleet Manager cross-Operator access.
- Unauthorized pricing configuration changes.
- Unauthorized fare adjustments.
- Unauthorized quote acceptance.
- Unauthorized historical fare access.

### 26.10 Integration

- Part 13 triggers final fare calculation.
- Part 13 remains Ride lifecycle authority.
- Part 14 does not duplicate pricing logic.
- Part 15 provides validated trip information.
- Unverified distance is rejected or flagged.
- Payment Management receives correct final payable amount.
- Coupon & Offer validation is reused.
- Driver Earnings receives required fare information.
- Operator Settlement receives required fare information.

### 26.11 Performance

- Multiple concurrent fare estimates.
- Multiple concurrent final fare requests.
- Large historical fare queries.
- Pricing configuration lookup performance.
- Fare calculation processing latency.
- Background recovery performance.

---

## 27\. Pending Business & Accounting Decisions

The following decisions must be confirmed before final production implementation.

### 27.1 Pricing Rules

1. What is the approved base fare?
2. What is the price per kilometre?
3. What is the price per minute?
4. What is the minimum fare?
5. Will pricing vary by vehicle category?
6. Will pricing vary by service area?
7. Will waiting charges apply?
8. How many free waiting minutes are allowed?
9. Will booking fees be charged?
10. Which additional charges are permitted?
11. Will surge pricing be enabled?
12. Which fare components will be affected by surge pricing?

### 27.2 Distance & Duration

13. How will estimated distance be calculated?
14. What is the authoritative source of final distance?
15. Will final distance use GPS-observed distance, routing distance, or another approved methodology?
16. How will route deviations be handled?
17. How will additional stops affect fare?
18. How will interrupted GPS tracking affect final fare?
19. What is the maximum acceptable billable distance?
20. What is the maximum acceptable Ride duration?
21. What fallback should be used when verified distance is unavailable?

### 27.3 Fare Calculation Policy

22. What is the official fare rounding policy?
23. How should waiting time interact with time-based pricing?
24. What is the approved order for minimum fare, discounts, additional charges, and taxes?
25. Can an accepted estimated fare change after Ride completion?
26. Under which conditions can the final fare differ from the estimate?
27. What is the approved fare adjustment policy?
28. What is the quote expiration period?

### 27.4 Portugal Tax & Accounting

29. How will VAT and other applicable taxes be calculated?
30. Are displayed prices tax-inclusive or tax-exclusive?
31. How should discounts interact with VAT?
32. Which fare components are taxable?
33. How should tolls and other pass-through charges be handled?
34. Which amounts belong to the platform, Operator, Fleet, or Driver under the approved commercial model?
35. Which fare components are included in Driver earnings?
36. How should Operator and Fleet commissions be calculated by their respective financial modules?
37. How should post-payment fare adjustments be treated for accounting and tax purposes?

These decisions must be confirmed with the business team and a Portugal-qualified accountant or relevant legal professional where tax and regulatory treatment is involved.

The software architecture must not assume a VAT, revenue-recognition, or settlement treatment without an approved accounting policy.

---

## 28\. Final Architecture Principles

The Fare Calculation & Pricing module must follow these principles:

1. Pricing rules must be configurable.
2. Estimated and final fare calculations must remain separate.
3. Every fare must retain its pricing configuration snapshot.
4. Historical Ride fares must not change when pricing configuration changes.
5. Financial calculations must use safe monetary arithmetic.
6. Distance and time inputs must have identifiable sources.
7. Final distance must follow an approved validation methodology.
8. Driver-submitted distance and duration must not be blindly trusted.
9. Fare breakdown must be transparent.
10. Discounts and additional charges must follow approved rules.
11. Tax treatment must be confirmed before production implementation.
12. Fare calculation must be idempotent.
13. Repeated calculation requests must return the existing final result when appropriate.
14. Payment processing must remain a separate responsibility.
15. Driver earnings and Operator settlement must remain separate financial processes.
16. Authorized fare adjustments must preserve the original calculation.
17. All pricing configuration changes must be auditable.
18. Part 13 remains the authority for Ride lifecycle and completion.
19. Part 14 remains the authority for Driver matching and dispatch.
20. Part 15 remains the authority for GPS tracking and validated location information.
21. Existing PricingService must be reused where available.
22. No duplicate pricing engine or financial settlement logic should be introduced.
23. All downstream integrations must be reliable and idempotent.
24. Financial integrity must be protected through database-level constraints and transactions.

---

## 29\. Implementation Dependencies & Existing Architecture Reconciliation

Before implementation, the developer must inspect the existing codebase and identify reusable components.

### 29.1 Existing Modules to Reuse

- Part 23 (Authentication and RBAC).
- Part 26 (Customer Management).
- Driver Management.
- Vehicle Management.
- Ride Management.
- Ride Assignment.
- Ride Status History.
- Ride Matching & Dispatch.
- Real-Time Location Tracking.
- Existing PricingService.
- Coupon & Offer Management.
- Payment Management.
- Wallet & Transaction infrastructure, where available.
- Existing Global Settings.
- Existing Redis infrastructure.
- Existing background job infrastructure.
- Existing event/outbox infrastructure.
- Existing audit logging.
- Existing monetary utilities and validation schemas.

### 29.2 Mandatory Integration Rules

- Reuse the existing Ride model.
- Reuse the existing Ride lifecycle.
- Reuse the existing Ride completion workflow.
- Reuse the existing PricingService if present.
- Reuse existing fare calculation interfaces where appropriate.
- Reuse the existing Driver and Vehicle relationships.
- Reuse Part 15's verified tracking data.
- Reuse Coupon & Offer validation.
- Reuse Payment Management integration.
- Reuse existing event/outbox infrastructure.
- Follow existing Prisma schema and migration conventions.
- Do not introduce a duplicate pricing engine.
- Do not introduce a duplicate Ride completion workflow.
- Do not introduce duplicate payment processing.
- Do not implement Driver earnings or Operator settlement inside Pricing.

### 29.3 Mandatory Pre-Implementation Audit

Before creating or modifying files, inspect:

1. Current Ride model and relations.
2. Current Ride completion workflow.
3. Existing PricingService.
4. Existing fare estimation logic.
5. Existing fare calculation logic.
6. Existing FareQuote or equivalent model.
7. Existing Ride fare storage.
8. Existing fare breakdown structure.
9. Existing pricing configuration.
10. Existing Coupon & Offer integration.
11. Existing Payment integration.
12. Part 15 location tracking and verified trip data interfaces.
13. Existing monetary utility functions.
14. Existing Decimal or currency representation.
15. Existing background jobs.
16. Existing event/outbox infrastructure.
17. Existing audit logging.
18. Existing Prisma indexes and migration history.

The implementation must adapt to the actual codebase rather than assuming every proposed component is missing.

### 29.4 Known Part 13 Audit Findings to Address

The previous Part 13 audit identified a critical fare integrity issue:

- Driver-supplied distance and duration were insufficiently bounded.
- An extremely large submitted distance could produce an unreasonable final fare.
- Fare idempotency replay could fail after the temporary fare cache expired because the quote was resolved before the existing idempotency result was checked.

Part 16 implementation must address these findings.

Required safeguards:

- Validate distance and duration on the backend.
- Use Part 15 verified trip information where available.
- Apply configured maximum limits.
- Reject or flag implausible inputs.
- Check existing final fare or idempotency result before recalculating.
- Preserve the original pricing snapshot.
- Ensure repeated completion events cannot create a different final fare.
- Ensure no arbitrary Driver-submitted value can determine the final payable amount.

These safeguards must be integrated with Part 13 rather than implemented as a competing Ride lifecycle.

---

## 30\. Suggested Implementation Phases

The implementation should be divided into manageable phases.

### Phase 16A — Architecture Audit & Pricing Foundation

- Audit existing PricingService.
- Audit existing fare estimation and final calculation logic.
- Audit existing Ride completion integration.
- Identify reusable fare models and utilities.
- Define pricing configuration structure.
- Define pricing configuration versioning.
- Define monetary calculation strategy.
- Define calculation interfaces.
- Define ownership boundaries with Part 13, 14, and 15.

### Phase 16B — Pricing Configuration Management

- Implement or extend PricingConfig.
- Implement configuration validation.
- Implement configuration versioning.
- Implement effective-date handling.
- Implement configuration activation.
- Implement configuration history.
- Implement authorized Admin operations.
- Implement audit logging.

### Phase 16C — Estimated Fare & Fare Quote

- Implement or extend estimated fare calculation.
- Integrate approved routing information.
- Calculate base fare.
- Calculate distance fare.
- Calculate time fare.
- Apply minimum fare.
- Apply approved additional charges.
- Apply approved surge pricing.
- Integrate discounts.
- Generate fare breakdown.
- Store FareQuote.
- Implement quote expiration.
- Implement quote ownership and acceptance validation.

### Phase 16D — Final Fare Calculation

- Integrate with Part 13 Ride completion.
- Integrate with Part 15 verified trip data.
- Implement distance validation.
- Implement duration validation.
- Implement waiting charge calculation.
- Implement additional charge calculation.
- Apply approved discounts.
- Apply approved tax rules.
- Generate final fare breakdown.
- Store immutable pricing snapshot.
- Implement final fare idempotency.

### Phase 16E — Fare Adjustment & Dispute Support

- Implement authorized fare adjustments.
- Preserve original fare records.
- Store adjustment reasons.
- Implement adjustment authorization.
- Integrate with Payment Management for post-payment adjustments.
- Implement adjustment audit history.

### Phase 16F — Financial Module Integration

- Integrate final payable amount with Payment Management.
- Provide required fare information to Wallet & Transaction Management.
- Provide required fare information to Driver Earnings.
- Provide required fare information to Operator Settlement.
- Ensure no duplicate financial calculations.
- Implement reliable downstream event delivery.

### Phase 16G — Reliability, Monitoring & Testing

- Implement fare calculation recovery.
- Implement quote expiration jobs.
- Implement pricing configuration activation jobs.
- Implement reconciliation.
- Implement monitoring metrics.
- Complete integration tests.
- Complete security tests.
- Complete idempotency and concurrency tests.
- Verify all monetary calculations.
- Verify failure recovery.

---

## 31\. Definition of Done

Part 16 will be considered complete only when:

- [ ] Existing PricingService has been audited and reused or appropriately extended.
- [ ] No duplicate pricing engine has been introduced.
- [ ] Pricing configurations are manageable through authorized operations.
- [ ] Pricing configuration versioning works correctly.
- [ ] Effective-date rules are enforced.
- [ ] Historical pricing configurations remain preserved.
- [ ] Estimated fare calculation works correctly.
- [ ] FareQuote creation and retrieval work correctly.
- [ ] Fare quote expiration works correctly.
- [ ] Customer quote ownership is enforced.
- [ ] Base fare calculation works correctly.
- [ ] Distance-based pricing works correctly.
- [ ] Time-based pricing works correctly.
- [ ] Minimum fare works correctly.
- [ ] Waiting charges work correctly.
- [ ] Additional charges work correctly.
- [ ] Surge pricing remains disabled unless approved.
- [ ] Discount integration works correctly.
- [ ] Final fare calculation integrates with Part 13.
- [ ] Final distance uses approved and validated information.
- [ ] Part 15 tracking data is integrated where available.
- [ ] Unbounded distance and duration inputs are rejected or flagged.
- [ ] Final fare calculation is idempotent.
- [ ] Repeated completion events cannot create duplicate final fares.
- [ ] Existing final fare results are returned during safe retries.
- [ ] Pricing snapshots are immutable.
- [ ] Fare breakdown is transparent and accurate.
- [ ] Currency and rounding rules are consistently applied.
- [ ] Tax calculation follows the approved accounting policy.
- [ ] Authorized fare adjustments preserve the original fare.
- [ ] Payment Management receives the correct final payable amount.
- [ ] Driver Earnings and Operator Settlement remain separate responsibilities.
- [ ] Downstream event delivery is reliable.
- [ ] Monitoring and recovery jobs work correctly.
- [ ] Role-based and resource-level authorization works correctly.
- [ ] Sensitive pricing operations are auditable.
- [ ] All critical integration and security tests pass.
- [ ] Type-check, lint, formatting, and relevant test suites pass.
- [ ] Tests use isolated local throwaway infrastructure.
- [ ] No production or hosted database has been used for testing.
- [ ] All approved business and accounting decisions are documented.
- [ ] No duplicate Ride lifecycle, dispatch, tracking, payment, or settlement logic has been introduced.

---

## 32\. Related Implementation Documents

This module depends on:

1. Basic Backend Setup
2. Part 26 (Customer Management)
3. TVDE Operator Management
4. Fleet Manager Management
5. Driver Registration
6. Driver Document Management & Verification
7. Driver-Operator Association
8. Vehicle Management
9. Driver-Vehicle Assignment
10. Driver Eligibility Management
11. Driver Eligibility & Dispatch Integration
12. Notifications & Expiry Monitoring
13. IMT Integration & Verification
14. Ride Management
15. Ride Matching & Dispatch System
16. Real-Time Location Tracking

### Next Recommended Specifications

- **Part 17 – Payment Management System**
- **Part 18 – Wallet & Transaction Management System**
- **Cancellation & Refund Management System**
- **Driver Earnings & Payout**
- **Operator Revenue & Settlement**

---

**Important Implementation Note**

Part 16 must not be implemented as an isolated pricing system.

It must extend the existing backend architecture and reuse the existing PricingService where available.

Part 13 remains responsible for Ride lifecycle and completion. Part 14 remains responsible for matching and dispatch. Part 15 remains responsible for location tracking and verified trip information.

Part 16 is the single authority for fare calculation, while Payment Management, Wallet & Transactions, Driver Earnings, and Operator Settlement remain separate financial responsibilities.

No production VAT, tax, revenue-recognition, or settlement assumptions should be introduced without approval from the business team and a Portugal-qualified accountant.

---

## ADR Alignment (Phase 4)

**Order (ADR-010).** The dependency order is `PricingConfig → FareQuote → Ride`. A quote is issued from the pricing configuration before a Ride exists. The final fare is calculated after Part 13 publishes `ride.completed`. Part 16 does not depend on the Ride module to issue a quote.

**Events (ADR-004).** Part 16 consumes `ride.completed` and publishes `fare.quote.created`, `fare.final.calculated` and `fare.adjusted` (Platform Event Catalogue §5.4). Parts 17, 19 and 20 consume `fare.final.calculated`.

| Decision | Change in this document |
| --- | --- |
| ADR-001 | `customerId` is `Customer.id` (§13) |
| ADR-004 | Events (this section) |
| ADR-010 | Dependency order (this section) |
