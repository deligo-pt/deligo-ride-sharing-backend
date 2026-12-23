# Part 30 – Rating & Review Management

## 1\. Introduction

The Rating & Review Management module allows Customers and Drivers to provide feedback about completed rides.

The module manages:

- Customer-to-Driver ratings.
- Driver-to-Customer ratings.
- Written reviews.
- Rating summaries.
- Review moderation.
- Inappropriate content reporting.
- Rating dispute management.
- Rating-based operational insights.
- Rating history and analytics.

The module must integrate with:

- Part 26 (Customer Management)
- Driver Management
- Ride Management
- Ride Matching & Dispatch
- Part 28 (Notification Management)
- Part 24 (Admin Management)
- Part 32 (Reporting & Analytics)

**Important:** Ratings and reviews are feedback records. They must not directly modify Driver eligibility, account status, or dispatch availability without an explicitly approved business policy.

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

- Rate a Driver after an eligible completed ride.
- Submit a written review.
- View submitted reviews where permitted.
- Report an inappropriate review or rating-related issue.

**DRIVER**

- Rate a Customer after an eligible completed ride.
- Submit feedback about a Customer.
- View personal rating summaries.
- View reviews according to platform privacy rules.
- Report abusive or inaccurate feedback.

**TVDE_OPERATOR**

- View rating summaries of associated Drivers within authorized scope.
- Monitor feedback trends.
- Access permitted Driver performance reports.

**FLEET_MANAGER**

- View ratings and reviews of Drivers under the assigned Operator, subject to permissions.
- Monitor feedback trends.
- Cannot access another Operator's Driver feedback.

**ADMIN**

- Moderate reviews.
- Investigate reported content.
- Handle rating disputes.
- Manage moderation actions.
- Review rating-related operational reports.

**SUPER_ADMIN**

- Manage rating and moderation configuration.
- Manage exceptional moderation permissions.
- Access platform-wide rating analytics.

## 3\. Rating System

The platform should support a configurable rating scale.

Recommended initial scale:

- Minimum rating: 1 star.
- Maximum rating: 5 stars.

Each rating must be associated with:

- Ride.
- Reviewer.
- Reviewee.
- Reviewer role.
- Reviewee role.
- Rating value.
- Submission timestamp.

The rating scale should be configurable for future requirements.

## 4\. Two-Way Rating

The platform should support two-way feedback.

### 4.1 Customer Rates Driver

After a completed ride, the Customer may:

- Submit a star rating.
- Write an optional review.
- Select predefined feedback tags.
- Submit additional feedback.

Suggested Driver feedback tags:

- PROFESSIONAL_DRIVER
- FRIENDLY
- CLEAN_VEHICLE
- SAFE_DRIVING
- ON_TIME
- GOOD_COMMUNICATION
- UNPROFESSIONAL
- LATE_ARRIVAL
- UNSAFE_DRIVING
- VEHICLE_CLEANLINESS_ISSUE

### 4.2 Driver Rates Customer

After a completed ride, the Driver may:

- Submit a star rating.
- Write optional feedback.
- Select predefined feedback tags.

Suggested Customer feedback tags:

- RESPECTFUL
- READY_ON_TIME
- CLEAR_PICKUP_LOCATION
- GOOD_COMMUNICATION
- RUDE_BEHAVIOR
- NO_SHOW
- UNSAFE_BEHAVIOR
- OTHER

Feedback tags must be configurable.

## 5\. Rating Eligibility

A rating must only be submitted for an eligible ride.

Suggested rules:

- Ride must belong to the authenticated reviewer.
- Ride must be completed.
- Reviewer must be a participant in the ride.
- Reviewee must be the other eligible participant.
- Reviewer must not have already submitted the same type of rating for that ride.
- Submission must be within the configured rating window.
- Cancelled rides must not qualify for ordinary ride ratings.

The system must validate eligibility on the backend. Frontend restrictions alone are insufficient.

## 6\. Rating Submission Window

The platform should support a configurable time window for submitting ratings.

Suggested configuration:

- ratingSubmissionWindowHours
- allowLateSubmission
- allowReviewEditing
- editingWindowHours
- allowRatingWithoutComment

The actual submission and editing periods must be confirmed by the business.

After the submission window expires, the rating should be locked unless an authorized moderation process permits a correction.

## 7\. Review Management

A written review is optional unless the business explicitly requires it.

Suggested review fields:

- Rating value.
- Review text.
- Feedback tags.
- Submission timestamp.
- Review status.

### Review Statuses

- PUBLISHED
- PENDING_MODERATION
- HIDDEN
- REMOVED
- REJECTED

The platform should support automatic publication and moderation-based publication.

Do not assume that every review requires manual approval.

## 8\. Review Content Validation

The system must validate review content before accepting it.

Validation may include:

- Maximum review length.
- Minimum review length, if required.
- Empty content handling.
- Unsupported content.
- Spam detection.
- Abuse and harassment detection.
- Personal information exposure.
- URLs and suspicious content.
- Prohibited language.

The platform should avoid exposing sensitive personal information through public reviews.

## 9\. Rating Calculation

The platform must calculate rating summaries using valid rating records.

Suggested metrics:

- Average rating.
- Total number of ratings.
- Rating distribution.
- Recent average rating.
- Rating trend.
- Category-specific feedback counts.

### 9.1 Average Rating

Conceptually:

Average Rating = Sum of Valid Rating Values / Total Valid Ratings

Only ratings included under the approved calculation policy should affect the displayed average.

For example, hidden or removed ratings may be excluded depending on the moderation policy.

### 9.2 Rating Distribution

The system should support:

- 1-star count.
- 2-star count.
- 3-star count.
- 4-star count.
- 5-star count.

### 9.3 Rating Summary Storage

Rating summaries may be cached or stored for performance.

However:

- Individual rating records remain authoritative.
- Summary values must be recalculable.
- Summary updates must be reliable.
- Duplicate events must not increment counts twice.

## 10\. Driver Rating Profile

Each Driver should have a rating summary.

Suggested information:

- Average rating.
- Total ratings.
- Rating distribution.
- Recent rating trend.
- Feedback tag summaries.
- Published review count.

The rating profile must be separate from the Driver's registration, account status, document verification, and eligibility records.

A low rating must not automatically suspend a Driver or change eligibility unless an approved policy explicitly defines such behavior.

## 11\. Customer Rating Profile

The platform may maintain a Customer rating summary.

Suggested information:

- Average rating.
- Total ratings.
- Rating distribution.
- Feedback tag summaries.
- Relevant historical feedback.

Customer ratings must not be exposed publicly without an approved privacy policy.

## 12\. Rating Privacy

The platform must define who can see ratings and reviews.

Suggested visibility:

**Customer**

- Can view personal submitted reviews.
- Can view public Driver rating summaries.

**Driver**

- Can view personal rating summaries.
- Can view reviews according to the platform's disclosure policy.
- Should not receive unnecessary personal information about reviewers.

**TVDE_OPERATOR**

- Can view relevant Driver rating summaries for associated Drivers.

**FLEET_MANAGER**

- Can view relevant Driver rating summaries within assigned Operator scope and granted permissions.

**ADMIN / SUPER_ADMIN**

- Can access records required for moderation and investigation.

The platform should support anonymized or pseudonymous review display where appropriate.

## 13\. Review Moderation

Authorized Admin users should be able to moderate reviews.

Possible moderation actions:

- Approve review.
- Hide review.
- Reject review.
- Remove review.
- Restore review.
- Request additional information.

Every moderation action must record:

- Review ID.
- Moderator ID.
- Action.
- Reason.
- Previous status.
- New status.
- Timestamp.

A review should not be permanently deleted without following the approved retention and legal policy.

## 14\. Rating and Review Reporting

Users should be able to report problematic ratings or reviews.

Possible report reasons:

- HARASSMENT
- ABUSIVE_LANGUAGE
- PERSONAL_INFORMATION
- SPAM
- FALSE_INFORMATION
- IRRELEVANT_CONTENT
- RETALIATORY_REVIEW
- OTHER

Suggested report statuses:

- SUBMITTED
- UNDER_REVIEW
- RESOLVED
- REJECTED
- CLOSED

A report must not automatically remove a review or change a rating.

Authorized moderation decisions must determine the final outcome.

## 15\. Rating Dispute Management

The platform should support disputes related to ratings and reviews.

Possible dispute scenarios:

- Incorrect ride association.
- Abusive or threatening content.
- Personal information exposure.
- Retaliatory review.
- Duplicate submission.
- Rating manipulation.
- Review submitted by an unauthorized user.

The dispute workflow should support:

1. Dispute submission.
2. Evidence collection.
3. Admin review.
4. Investigation.
5. Decision.
6. Review visibility update, if applicable.
7. Notification to relevant parties.
8. Audit record creation.

The system should not allow users to directly edit or delete another user's rating.

## 16\. Rating Manipulation Prevention

The system should prevent fraudulent rating activity.

Potential protections:

- One rating per reviewer per ride per direction.
- Backend ride participation validation.
- Authenticated submission.
- Rate limiting.
- Duplicate request prevention.
- Suspicious activity detection.
- Unusual rating pattern detection.
- Review spam detection.
- Audit logging.

The system should not allow rating submissions from users who did not participate in the ride.

## 17\. Integration with Ride Management

Rating eligibility must be derived from authoritative Ride records.

When a ride is completed:

1. Ride Management confirms completion.
2. The system creates or publishes a rating eligibility event.
3. Eligible participants receive a rating opportunity.
4. Customer and Driver may submit feedback independently.
5. Submitted feedback is linked to the completed ride.

Rating submission must not modify the ride's completion status.

Cancelled or expired rides should not enter the normal rating workflow unless a separate feedback policy explicitly permits it.

## 18\. Integration with Driver Management

Driver rating summaries may be displayed in Driver profiles and relevant Operator dashboards.

However:

- Rating data must remain separate from Driver documents.
- Rating data must remain separate from Driver eligibility.
- Rating data must remain separate from account suspension.
- A rating dispute must not automatically change Driver status.
- Any performance-based operational action must follow a separately approved policy.

## 19\. Integration with Dispatch

The platform may eventually use Driver ratings as one factor in dispatch ranking.

If implemented, the system must define:

- Minimum rating sample size.
- Rating calculation method.
- Rating freshness.
- Weight of rating in candidate ranking.
- Treatment of new Drivers.
- Treatment of disputed or moderated ratings.
- Protection against rating manipulation.

Rating must not replace mandatory Driver eligibility checks.

Dispatch must always enforce authoritative eligibility independently of rating.

## 20\. Data Models

### 20.1 RideRating

Suggested fields:

- rideId
- reviewerId
- reviewerRole
- revieweeId
- revieweeRole
- ratingValue
- ratingDirection
- feedbackTags
- createdAt
- updatedAt

Create a unique constraint for:

- rideId
- reviewerId
- revieweeId
- ratingDirection

This prevents duplicate rating submissions for the same direction.

### 20.2 RideReview

Suggested fields:

- rideRatingId
- rideId
- reviewerId
- revieweeId
- reviewText
- reviewStatus
- visibility
- publishedAt
- createdAt
- updatedAt

### 20.3 RatingSummary

Suggested fields:

- userId
- userRole
- averageRating
- totalRatings
- oneStarCount
- twoStarCount
- threeStarCount
- fourStarCount
- fiveStarCount
- lastCalculatedAt

The summary must be recalculable from authoritative rating records.

### 20.4 ReviewReport

Suggested fields:

- reviewId
- reportedBy
- reportReason
- reportDescription
- evidence
- reportStatus
- assignedModeratorId
- resolvedAt
- createdAt

### 20.5 ReviewModerationHistory

Suggested fields:

- reviewId
- moderatorId
- action
- previousStatus
- newStatus
- reason
- metadata
- createdAt

### 20.6 RatingDispute

Suggested fields:

- rideId
- ratingId
- submittedBy
- disputeReason
- description
- evidence
- disputeStatus
- assignedAdminId
- resolution
- resolvedAt
- createdAt

## 21\. API Endpoints

### Customer

- POST /rides/:rideId/ratings/driver
- GET /customer/ratings
- GET /customer/ratings/:ratingId
- POST /reviews/:reviewId/report

### Driver

- POST /driver/rides/:rideId/ratings/customer
- GET /driver/ratings/summary
- GET /driver/ratings
- GET /driver/reviews

### Operator

- GET /operator/drivers/:driverId/ratings
- GET /operator/ratings/summary

### Fleet Manager

- GET /fleet-manager/drivers/:driverId/ratings
- GET /fleet-manager/ratings/summary

### Admin

- GET /admin/ratings
- GET /admin/reviews
- GET /admin/reviews/:reviewId
- POST /admin/reviews/:reviewId/moderate
- GET /admin/review-reports
- POST /admin/review-reports/:reportId/resolve
- GET /admin/rating-disputes
- POST /admin/rating-disputes/:disputeId/resolve

All endpoints must validate authorization, ride participation, ownership, and applicable permissions.

## 22\. Background Jobs

Suggested background jobs:

- Recalculate rating summaries.
- Process pending moderation tasks.
- Detect suspicious rating patterns.
- Detect duplicate or abusive review submissions.
- Close expired rating opportunities.
- Generate rating analytics.
- Send rating reminder notifications.

All jobs must be idempotent and retry-safe.

## 23\. Notifications

Notify users about:

- Rating submission opportunity.
- New review received, subject to privacy settings.
- Review reported.
- Review moderation outcome.
- Rating dispute submitted.
- Rating dispute resolved.
- Relevant feedback or moderation updates.

Notifications must not expose private review or dispute information to unauthorized users.

## 24\. Reporting & Analytics

The platform should provide rating analytics.

Suggested metrics:

**Driver analytics**

- Average Driver rating.
- Total Driver ratings.
- Rating distribution.
- Recent rating trend.
- Common positive feedback.
- Common negative feedback.

**Customer analytics**

- Average Customer rating.
- Total ratings received.
- Rating distribution.
- Relevant feedback trends.

**Platform analytics**

- Average platform Driver rating.
- Average Customer rating.
- Rating submission rate.
- Review reporting rate.
- Moderation volume.
- Dispute resolution time.
- Suspicious rating activity.

Analytics must respect privacy and access-control rules.

## 25\. Security and Compliance

Requirements:

- Enforce authenticated rating submission.
- Verify ride participation.
- Restrict moderation permissions.
- Prevent unauthorized review modification.
- Protect personal information.
- Apply rate limiting.
- Maintain audit history.
- Apply GDPR data minimization and retention requirements.
- Define appropriate review visibility and deletion policies.

## 26\. Concurrency and Reliability

The system must handle:

- Duplicate rating submissions.
- Simultaneous rating requests.
- Duplicate review reports.
- Concurrent moderation actions.
- Rating summary update conflicts.
- Background job retries.
- Repeated ride completion events.

Use:

- Database unique constraints.
- Idempotency where appropriate.
- Atomic updates.
- Reliable event processing.
- Recalculable rating summaries.
- Audit logging.

## 27\. Testing Requirements

### Rating Tests

- Customer rates Driver.
- Driver rates Customer.
- Rating after completed ride.
- Rating before ride completion must fail.
- Rating for unrelated ride must fail.
- Duplicate rating must fail.
- Invalid rating value must fail.
- Expired rating window must follow configured policy.

### Review Tests

- Valid written review.
- Empty review where optional.
- Maximum length validation.
- Invalid content rejection.
- Review visibility.
- Moderation actions.
- Report submission.

### Rating Summary Tests

- Correct average rating.
- Correct rating distribution.
- Excluded hidden or removed ratings according to policy.
- Summary recalculation.
- Duplicate event protection.

### Authorization Tests

- Customer can rate only eligible Drivers.
- Driver can rate only eligible Customers.
- Operator can access only authorized Driver ratings.
- Fleet Manager access respects membership and permissions.
- Unauthorized moderation must fail.

### Integration Tests

- Ride completion triggers rating eligibility.
- Rating submission updates summary.
- Review report enters moderation workflow.
- Moderation action updates review visibility.
- Rating data does not bypass Driver eligibility.

## 28\. Pending Business Decisions

The following decisions must be confirmed before final implementation:

1. Will both Customer and Driver rate each other?
2. Is written feedback optional?
3. What is the rating submission window?
4. Can users edit ratings after submission?
5. Should ratings be visible immediately or after both parties submit?
6. Should reviewer identity be hidden?
7. Will Drivers see written reviews?
8. Can Operators see written reviews or only rating summaries?
9. What content requires manual moderation?
10. Can a review be removed after a successful dispute?
11. What is the rating retention policy?
12. Will low ratings affect Driver operational status?
13. Will ratings influence dispatch ranking?
14. What minimum rating sample size is required for dispatch ranking?
15. Should Customer ratings influence booking or dispatch decisions?
16. How should rating manipulation be detected?
17. What privacy and GDPR requirements apply to rating visibility and retention?

These decisions should be confirmed with the business team and qualified legal advisors where necessary.

## 29\. Final Architecture Rules

- Only eligible ride participants can submit ratings.
- Ratings must be linked to completed rides.
- Customer and Driver ratings must be independently recorded.
- One reviewer can submit only one rating per eligible direction per ride.
- Review moderation must be auditable.
- Report submission does not automatically remove a review.
- Rating summaries must be recalculable.
- Ratings must not automatically override Driver eligibility.
- Dispatch may use ratings only through an explicitly approved ranking policy.
- Operator and Fleet Manager access must respect Operator ownership and permissions.
- Rating and review records must follow privacy and retention requirements.

## 30\. Related Backend Modules

This module depends on:

- Part 1: Basic Backend Setup
- Part 26 (Customer Management)
- Driver Management
- Ride Management
- Ride Matching & Dispatch
- Part 28 (Notification Management)
- Part 24 (Admin Management)
- Part 32 (Reporting & Analytics)

**Priority:** P1 – User Experience, Feedback, and Platform Quality

**ADR Alignment (Phase 4).** ADR-001 and ADR-002: when `reviewerRole` or `revieweeRole` is `CUSTOMER`, the ID is `Customer.id`. When it is `DRIVER`, the ID is `Driver.id`. The ID type for other roles is not decided here. ADR-009: a rating dispute never changes a Driver account status. ADR-004: the trigger `NEW_REVIEW_RECEIVED` still needs a domain event name (Platform Event Catalogue §7).
