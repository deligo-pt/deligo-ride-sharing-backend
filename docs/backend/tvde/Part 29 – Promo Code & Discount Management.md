# Part 29 – Promo Code & Discount Management

## 1\. Introduction

The Promo Code & Discount Management module manages promotional offers, discount campaigns, coupon codes, and customer incentives across the ride-sharing platform.

The module is responsible for:

- Promo code creation and management.
- Coupon management.
- Discount rule configuration.
- Campaign management.
- Customer eligibility validation.
- Usage limits and restrictions.
- Discount calculation.
- Discount application during ride booking.
- Discount usage tracking.
- Campaign performance reporting.

The module must integrate with:

- Part 26 (Customer Management)
- Ride Management
- Fare Calculation & Pricing
- Payment Management
- Wallet & Transaction Management
- Operator Management
- Part 28 (Notification Management)
- Part 24 (Admin Management)
- Part 32 (Reporting & Analytics)

**Important:** Discount calculation, promotional funding, platform revenue, Operator revenue, and Driver earnings must remain separate financial concepts.

## 2\. User Roles

The platform supports six User roles:

1. CUSTOMER
2. DRIVER
3. TVDE_OPERATOR
4. FLEET_MANAGER
5. ADMIN
6. SUPER_ADMIN

### Role Responsibilities

**CUSTOMER**

- View available promotions.
- Apply eligible promo codes.
- View applied discounts.
- View promotion history.
- View applicable campaign terms.

**DRIVER**

- No direct permission to create or manage promotional campaigns.
- May view relevant operational information where required.

**TVDE_OPERATOR**

- View Operator-related promotions where authorized.
- Participate in Operator-specific campaigns if supported.
- View relevant promotional financial reports.

**FLEET_MANAGER**

- View relevant Operator campaign information according to permissions.
- Cannot independently create or modify platform-wide campaigns.

**ADMIN**

- Create and manage promotional campaigns.
- Create promo codes.
- Configure discount rules.
- Monitor campaign usage.
- Review campaign performance.

**SUPER_ADMIN**

- Manage global promotional configuration.
- Approve exceptional campaigns.
- Manage high-level discount permissions.
- Access platform-wide promotional reports.

## 3\. Promotion Types

The system should support multiple promotion types.

Suggested types:

- PROMO_CODE
- AUTOMATIC_DISCOUNT
- FIRST_RIDE_DISCOUNT
- REFERRAL_DISCOUNT
- OPERATOR_SPECIFIC_DISCOUNT
- SEASONAL_CAMPAIGN
- CUSTOMER_SEGMENT_DISCOUNT
- FIXED_AMOUNT_DISCOUNT
- PERCENTAGE_DISCOUNT

Each promotion type should have its own eligibility and calculation rules.

## 4\. Promo Code Management

A Promo Code is a code that a Customer enters during ride booking to receive an eligible discount.

Examples:

- WELCOME20
- FIRST_RIDE
- SUMMER15
- NEWCUSTOMER

### Promo Code Fields

Suggested fields:

- code
- name
- description
- promotionType
- discountType
- discountValue
- currency
- minimumRideFare
- maximumDiscount
- startDate
- endDate
- usageLimit
- usageLimitPerCustomer
- totalUsageCount
- targetAudience
- applicableRideTypes
- campaignId
- promotionStatus
- createdBy
- createdAt
- updatedAt

Promo codes must be normalized before validation, such as converting input to uppercase and trimming unnecessary whitespace.

## 5\. Discount Types

The system should support:

### 5.1 Fixed Amount Discount

Example:

- Ride fare: €20
- Discount: €5
- Customer payable fare: €15

### 5.2 Percentage Discount

Example:

- Ride fare: €20
- Discount: 20%
- Discount amount: €4
- Customer payable fare: €16

### 5.3 Percentage Discount with Maximum Limit

Example:

- Ride fare: €50
- Discount: 30%
- Maximum discount: €10
- Actual discount: €10

### 5.4 Free Ride or Full Discount

The system may support a 100% discount where explicitly permitted.

The platform must define which fare components are eligible for discounts.

Taxes, tolls, waiting charges, cancellation fees, and other charges must not automatically be treated as discountable.

## 6\. Promotion Campaign Management

A Campaign groups one or more promotional offers under a common marketing or business objective.

Examples:

- New Customer Campaign.
- Summer Promotion.
- First Ride Campaign.
- Holiday Campaign.
- Operator-Specific Campaign.

### Campaign Fields

Suggested fields:

- name
- description
- campaignType
- startDate
- endDate
- targetAudience
- applicablePromotionIds
- totalBudget
- spentBudget
- campaignStatus
- createdBy
- approvedBy
- createdAt
- updatedAt

### Campaign Statuses

- DRAFT
- PENDING_APPROVAL
- SCHEDULED
- ACTIVE
- PAUSED
- COMPLETED
- CANCELLED
- EXPIRED

Campaign activation must respect configured start and end dates.

## 7\. Discount Eligibility Rules

The platform should support configurable eligibility conditions.

Possible conditions:

- New Customer only.
- First completed ride.
- Minimum ride fare.
- Specific ride type.
- Specific pickup location.
- Specific drop-off location.
- Specific date range.
- Specific time range.
- Specific Customer segment.
- Selected Operator.
- Selected referral campaign.
- Specific payment method, if supported.

The system must validate eligibility on the backend.

Frontend validation is not sufficient to authorize a discount.

## 8\. Customer Usage Limits

Promotions should support multiple usage restrictions.

Suggested limits:

- Total campaign usage.
- Total promo code usage.
- Per-Customer usage.
- Per-day usage.
- Per-ride usage.
- New Customer usage.
- Usage within a specified period.

The system must prevent usage beyond configured limits.

Usage counting must be based on an explicitly defined event, such as successful redemption or completed ride, depending on the promotion policy.

## 9\. Promo Code Validation

The backend must validate a promo code before applying it.

Validation checks should include:

1. Promo code exists.
2. Promo code is active.
3. Current date is within the validity period.
4. Campaign is active.
5. Customer is eligible.
6. Usage limit has not been exceeded.
7. Minimum fare requirement is satisfied.
8. Applicable ride type matches.
9. Promo code has not already been used where restricted.
10. Discount is applicable to the current fare.
11. Applicable budget remains available.

Suggested API:

`POST /promotions/validate`

Example request:

```
{
  "code": "WELCOME20",
  "rideId": "ride_id",
  "estimatedFare": 20,
  "currency": "EUR"
}
```

The response should include:

- valid
- promotionId
- discountType
- discountAmount
- originalFare
- discountedFare
- currency
- rejectionReason, if invalid

The backend must independently validate all relevant ride and fare information. Client-submitted fare values must not be trusted.

## 10\. Discount Calculation Engine

Discount calculation should be centralized.

Suggested calculation flow:

1. Retrieve the authoritative fare quote.
2. Resolve the applicable promotion.
3. Validate Customer eligibility.
4. Identify discountable fare components.
5. Calculate discount.
6. Apply maximum discount restrictions.
7. Apply minimum payable amount rules.
8. Return the final discounted fare.
9. Store the calculation snapshot when the promotion is redeemed.

### Calculation Rules

- Use decimal-safe or integer minor-unit arithmetic.
- Never trust a discount amount supplied by the frontend.
- Prevent negative payable fares.
- Apply maximum discount limits.
- Validate currency compatibility.
- Define promotion stacking rules.
- Preserve the original fare.
- Preserve the discount calculation breakdown.

The same promotion and fare snapshot must produce consistent results.

## 11\. Promotion Stacking

The system should define whether multiple discounts can be applied to one ride.

Possible policies:

- No stacking.
- One promo code per ride.
- Promo code plus automatic discount.
- Multiple compatible promotions.
- Highest-value eligible discount only.

Suggested initial recommendation: support one promo code per ride and keep stacking disabled until the business approves more complex rules.

Stacking rules must be explicit and must not be inferred by the calculation engine.

## 12\. Promotion Reservation and Redemption

The system must distinguish between:

- Promotion validation.
- Promotion reservation.
- Promotion redemption.
- Promotion release.

### 12.1 Validation

Checks whether a Customer can use a promotion.

Validation alone should not permanently consume a usage limit.

### 12.2 Reservation

Reserves a promotion usage slot during the booking/payment workflow where required.

Reservations should have an expiry time.

### 12.3 Redemption

Confirms the promotion has been successfully used according to the approved business rule.

### 12.4 Release

Releases a reserved usage slot when the associated booking or payment flow is abandoned or cancelled under the applicable policy.

The exact redemption point must be confirmed with the business.

## 13\. Ride Booking Integration

Promotion application should integrate with Fare Calculation & Pricing.

Suggested workflow:

1. Customer requests a fare estimate.
2. Pricing service calculates the original fare.
3. Customer submits a promo code.
4. Promotion service validates eligibility.
5. Discount engine calculates the discount.
6. Discounted fare is returned.
7. Customer confirms booking.
8. Promotion usage is reserved where applicable.
9. The final fare snapshot stores the discount details.
10. Promotion is redeemed at the approved lifecycle point.

The Ride and Fare records must retain the promotion reference and applied discount snapshot.

A later campaign change must not modify a previously confirmed fare.

## 14\. Payment Integration

The final payable amount must be passed to Payment Management.

The system must distinguish:

- Original fare.
- Discount amount.
- Customer payable amount.
- Amount paid.
- Refund amount.

Payment Management must charge the correct final amount.

Promo Code Management must not independently initiate payment transactions.

If payment fails, promotion reservation and usage must follow the configured release policy.

## 15\. Refund and Cancellation Integration

Cancellation and refund operations may affect promotion usage.

The platform must define:

- Whether a redeemed promotion is restored after cancellation.
- Whether a promo code can be reused after a refund.
- Whether partial refunds affect promotional value.
- Whether the discount is reversed.
- Whether campaign usage counts are restored.

Refund calculations must use the original fare and discount snapshot.

Do not automatically restore a promotion after every cancellation or refund.

## 16\. Referral Management

The system may support referral-based promotions.

Suggested referral flow:

1. Existing Customer receives a referral code.
2. Customer shares the code.
3. New Customer registers using the referral code.
4. Backend validates referral eligibility.
5. Referral relationship is recorded.
6. Required qualifying event occurs.
7. Referral rewards are generated.
8. Both parties receive eligible rewards where configured.

Potential referral rewards:

- Fixed discount.
- Percentage discount.
- Wallet credit.
- Ride credit.

Referral rewards must be managed through the appropriate Promotion or Wallet module.

The system must prevent self-referrals, duplicate referrals, and fraudulent referral activity.

Referral rewards should not be issued merely because a registration request was submitted unless that is the explicitly approved rule.

## 17\. Operator-Specific Promotions

The platform may support promotions restricted to selected Operators.

Examples:

- Operator-funded discount.
- Platform-funded discount.
- Shared-funded campaign.
- Selected Operator campaign.

The system must store:

- Operator reference.
- Funding responsibility.
- Applicable commercial agreement.
- Discount allocation.
- Campaign restrictions.

Operator-specific promotion access must respect Operator ownership and authorization.

Fleet Managers must not independently create platform-wide promotions.

## 18\. Discount Funding and Financial Allocation

Promotional discounts have a financial cost and must be allocated to the correct party.

Potential funding sources:

- Platform-funded discount.
- Operator-funded discount.
- Shared-funded discount.
- Third-party-funded campaign.

The system should record:

- Total discount amount.
- Platform-funded amount.
- Operator-funded amount.
- Third-party-funded amount.
- Funding source.
- Campaign reference.
- Financial allocation snapshot.

**Important:** Do not automatically deduct the full discount from Driver earnings or Operator revenue.

The allocation must follow the approved commercial agreement and accounting policy.

Promotional funding and VAT treatment must be confirmed with a qualified Portuguese accountant.

## 19\. Promotion Status Lifecycle

Suggested promotion statuses:

- DRAFT
- PENDING_APPROVAL
- SCHEDULED
- ACTIVE
- PAUSED
- EXHAUSTED
- EXPIRED
- CANCELLED

The backend must validate status transitions.

An expired or paused promotion must not be applied to a new booking.

Existing confirmed bookings must preserve their original discount snapshots unless an approved correction process applies.

## 20\. Data Models

### 20.1 PromotionCampaign

Suggested fields:

- name
- description
- campaignType
- startDate
- endDate
- targetAudience
- totalBudget
- spentBudget
- campaignStatus
- createdBy
- approvedBy
- createdAt
- updatedAt

### 20.2 PromoCode

Suggested fields:

- code
- campaignId
- promotionType
- discountType
- discountValue
- currency
- minimumRideFare
- maximumDiscount
- usageLimit
- usageLimitPerCustomer
- totalUsageCount
- applicableRideTypes
- targetAudience
- startDate
- endDate
- promotionStatus
- createdAt
- updatedAt

### 20.3 PromotionUsage

Suggested fields:

- promotionId
- promoCodeId
- customerId
- rideId
- campaignId
- originalFare
- discountAmount
- discountedFare
- currency
- usageStatus
- reservedAt
- redeemedAt
- releasedAt
- createdAt

### 20.4 PromotionReservation

Suggested fields:

- promotionId
- customerId
- rideId
- reservationReference
- reservationStatus
- expiresAt
- createdAt
- releasedAt

### 20.5 PromotionRule

Suggested fields:

- promotionId
- ruleType
- operator
- value
- configuration
- isActive
- createdAt
- updatedAt

### 20.6 PromotionFundingAllocation

Suggested fields:

- promotionId
- campaignId
- rideId
- fundingSource
- operatorId
- platformAmount
- operatorAmount
- thirdPartyAmount
- currency
- allocationStatus
- createdAt

### 20.7 Referral

Suggested fields:

- referrerCustomerId
- referredCustomerId
- referralCode
- referralStatus
- qualifyingEvent
- rewardStatus
- createdAt
- qualifiedAt

### 20.8 PromotionHistory

Suggested fields:

- promotionId
- action
- previousStatus
- newStatus
- actorId
- actorRole
- reason
- metadata
- createdAt

Use appropriate unique constraints and indexes to prevent duplicate promo codes, referrals, and usage records.

## 21\. API Endpoints

### Customer

- GET /promotions/available
- POST /promotions/validate
- GET /customer/promotions/history
- GET /customer/referrals
- GET /customer/referrals/code

### Admin

- POST /admin/promotions
- GET /admin/promotions
- GET /admin/promotions/:promotionId
- PATCH /admin/promotions/:promotionId
- POST /admin/promotions/:promotionId/activate
- POST /admin/promotions/:promotionId/pause
- POST /admin/promotions/:promotionId/cancel
- GET /admin/promotions/:promotionId/usage
- GET /admin/promotions/:promotionId/analytics

### Operator

- GET /operator/promotions
- GET /operator/promotions/:promotionId/usage

Operator promotion management endpoints should only be introduced if Operator-specific campaign creation is approved.

All endpoints must validate authentication, permissions, ownership, and promotion eligibility.

## 22\. Reporting and Analytics

The system should provide promotion performance reports.

Suggested metrics:

- Total campaigns.
- Active campaigns.
- Total promo codes created.
- Total promo codes redeemed.
- Total discount amount.
- Average discount per ride.
- Unique Customers using promotions.
- First-ride conversion.
- Campaign usage rate.
- Remaining campaign budget.
- Platform-funded discount.
- Operator-funded discount.
- Failed validation attempts.
- Referral conversion rate.

Support filtering by:

- Campaign.
- Promo code.
- Date range.
- Customer segment.
- Operator.
- Promotion type.
- Redemption status.

Reports must distinguish promotional usage from actual completed rides and settled financial transactions.

## 23\. Background Jobs

Suggested background jobs:

- Activate scheduled campaigns.
- Expire ended campaigns.
- Expire promo codes.
- Release expired reservations.
- Reconcile promotion usage.
- Update campaign budget usage.
- Process qualifying referral rewards.
- Generate campaign analytics.
- Detect suspicious promotion activity.

All background jobs must be idempotent and retry-safe.

## 24\. Security and Fraud Prevention

Requirements:

- Validate promo codes on the backend.
- Prevent code guessing and brute-force attempts.
- Apply rate limiting.
- Prevent duplicate redemption.
- Prevent self-referrals.
- Detect suspicious account patterns.
- Prevent unauthorized campaign modification.
- Protect campaign budget limits.
- Enforce Operator ownership and permissions.
- Audit manual promotional adjustments.
- Validate campaign activation permissions.

Do not rely only on frontend visibility to protect a promotion.

## 25\. Concurrency and Reliability

The system must handle:

- Multiple Customers redeeming the same promo code simultaneously.
- Campaign budget exhaustion.
- Per-Customer usage limits.
- Duplicate reservation requests.
- Duplicate redemption events.
- Concurrent campaign status changes.
- Payment failures after reservation.
- Refunds after redemption.

Use:

- Database transactions.
- Atomic usage counter updates.
- Unique constraints.
- Idempotency keys.
- Reservation expiry.
- Reliable background processing.
- Transactional outbox where appropriate.

A promotion must never exceed its configured usage or budget limits because of concurrent requests.

## 26\. Testing Requirements

### Promo Code Tests

- Valid promo code.
- Invalid promo code.
- Expired promo code.
- Inactive promo code.
- Minimum fare validation.
- Maximum discount validation.
- Per-Customer usage limit.
- Total usage limit.
- Unsupported ride type.
- Currency mismatch.

### Discount Calculation Tests

- Fixed amount discount.
- Percentage discount.
- Maximum percentage discount.
- Full discount.
- Discount greater than fare.
- Decimal precision.
- Discount stacking rules.
- Non-discountable fare components.

### Reservation Tests

- Successful reservation.
- Reservation expiry.
- Duplicate reservation.
- Concurrent usage limit validation.
- Release after payment failure.
- Successful redemption.
- Duplicate redemption event.

### Campaign Tests

- Draft campaign.
- Scheduled campaign activation.
- Pause campaign.
- Expired campaign.
- Budget exhaustion.
- Unauthorized activation.

### Integration Tests

- Fare quote with promotion.
- Booking with promotion.
- Payment failure and reservation release.
- Cancellation and promotion restoration policy.
- Refund with promotional discount.
- Operator-funded promotion allocation.
- Referral reward generation.

## 27\. Pending Business Decisions

The following decisions must be confirmed before final implementation:

1. Which promotion types are required for the initial release?
2. Can Customers use multiple promotions on one ride?
3. Are promo codes case-insensitive?
4. What is the default minimum ride fare?
5. Should discounts apply to the full fare or selected components?
6. Can promotions cover 100% of a ride?
7. What is the initial promotion usage policy?
8. When is a promo code considered redeemed?
9. Should failed payments release promo reservations?
10. Should cancelled rides restore promotional usage?
11. What happens to promotional value after a refund?
12. Who funds promotional discounts: platform, Operator, or both?
13. Can Operators create their own campaigns?
14. Can Operators restrict campaigns to their associated Drivers or Customers?
15. Will referral rewards be included in the initial release?
16. What is the campaign budget limit?
17. Who can approve high-value promotional campaigns?
18. How should discounts affect Operator settlement?
19. How should discounts affect Driver earnings?
20. What are the applicable Portuguese VAT and invoicing requirements for discounts?

These decisions should be confirmed with the business team and qualified Portuguese legal/accounting advisors.

## 28\. Final Architecture Rules

- Promotion validation must happen on the backend.
- Discount calculation must be centralized.
- Original fare and discounted fare must remain separately traceable.
- Promo usage must be protected against concurrency.
- Validation, reservation, and redemption must be separate operations.
- Promotion stacking must follow explicit business rules.
- Existing confirmed fare snapshots must not change when campaigns are updated.
- Promotional funding must be traceable.
- Discounts must not automatically reduce Driver earnings or Operator revenue without an approved allocation policy.
- Referral rewards must follow qualifying-event rules.
- Campaign and promo code changes must be auditable.

## 29\. Related Backend Modules

This module depends on:

- Part 1: Basic Backend Setup
- Part 26 (Customer Management)
- Ride Management
- Fare Calculation & Pricing
- Payment Management
- Wallet & Transaction Management
- Cancellation & Refund Management
- Operator Revenue & Settlement
- Part 28 (Notification Management)
- Part 24 (Admin Management)
- Part 32 (Reporting & Analytics)

**Priority:** P1 – Revenue Growth and Customer Acquisition

**ADR Alignment (Phase 4).** ADR-001: `customerId`, `referrerCustomerId` and `referredCustomerId` are `Customer.id`. ADR-004: promotion events must use the Platform Event Catalogue naming. The boundary with Part 16 §16.2 and §16.4 is not decided here (ISSUE-026).
