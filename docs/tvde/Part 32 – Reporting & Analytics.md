# Part 32 – Reporting & Analytics

## 1\. Introduction

The Reporting & Analytics module provides centralized reporting, business intelligence, operational insights, and performance monitoring across the entire TVDE ride-sharing platform.

It collects and processes relevant data from different backend modules and transforms it into meaningful reports, dashboards, KPIs, and analytical insights.

The module should support:

- Business performance reporting.
- Operational analytics.
- Customer analytics.
- Driver performance analytics.
- Operator performance analytics.
- Fleet Manager activity reporting.
- Ride and dispatch analytics.
- Financial reporting.
- Payment and refund analytics.
- Driver earnings and payout reports.
- Operator revenue and settlement reports.
- Support and dispute analytics.
- Promotion and campaign analytics.
- Admin activity reporting.
- System performance monitoring.

The module must provide accurate, consistent, permission-controlled, and auditable reporting.

## 2\. User Roles and Reporting Access

The platform has six primary User roles:

1. CUSTOMER
2. DRIVER
3. TVDE_OPERATOR
4. FLEET_MANAGER
5. ADMIN
6. SUPER_ADMIN

Reporting access must be based on both role and resource ownership.

### 2.1 CUSTOMER

Customers may access their own:

- Ride history.
- Ride spending summary.
- Payment history.
- Refund history.
- Promotion usage.
- Rating and review history.

Customers must never access other Customers' private reports.

### 2.2 DRIVER

Drivers may access their own:

- Completed rides.
- Cancelled rides.
- Earnings summary.
- Payout history.
- Rating summary.
- Online and active time, where collected.
- Performance metrics.
- Document expiry information.

Drivers must not access other Drivers' private financial or personal information.

### 2.3 TVDE_OPERATOR

An Operator account may access reports belonging to its own Operator business entity.

Reports may include:

- Associated Driver performance.
- Vehicle utilization.
- Ride statistics.
- Operator revenue.
- Settlement history.
- Driver association statistics.
- Fleet performance.
- Compliance summaries.

Operator reports must be scoped to the linked Operator entity, not merely the TVDE_OPERATOR User account.

### 2.4 FLEET_MANAGER

Fleet Managers may access reports only within their active Operator membership and granted permissions.

Possible reports:

- Assigned Driver performance.
- Assigned Vehicle utilization.
- Ride statistics.
- Driver availability.
- Document expiry.
- Operational activity.

Fleet Managers must not automatically receive access to Operator financial reports.

### 2.5 ADMIN

Admin users may access reporting data according to assigned permissions and scopes.

### 2.6 SUPER_ADMIN

Super Admin users may access platform-wide reporting, subject to security and privacy restrictions.

## 3\. Analytics Architecture

The Reporting & Analytics module should be separated from the core transactional business logic.

Recommended architecture:

1. Domain modules generate business events.
2. Events are published through a reliable event mechanism.
3. Analytics consumers process relevant events.
4. Analytical records are stored in reporting-oriented tables or data stores.
5. Aggregation jobs calculate KPIs.
6. Reporting APIs expose authorized results.
7. Admin dashboards visualize reports.

### 3.1 Recommended Data Flow

Domain Modules → Transactional Outbox → Event Processing → Analytics Storage → Aggregation → Reporting APIs → Dashboard

### 3.2 Important Architecture Rules

- Reporting must not directly modify transactional business data.
- Analytics processing must be idempotent.
- Reports must not depend exclusively on Redis.
- Financial reports must use authoritative financial records.
- Ride reports must use authoritative Ride records.
- Reporting calculations must have documented definitions.
- Analytics failures must not interrupt ride creation, dispatch, payments, or other core transactions.
- The system must distinguish real-time metrics from delayed or periodically aggregated metrics.

## 4\. Reporting Categories

The module should support the following reporting categories:

1. Business Reports.
2. Operational Reports.
3. Customer Reports.
4. Driver Reports.
5. Operator Reports.
6. Fleet Reports.
7. Ride Reports.
8. Dispatch Reports.
9. Financial Reports.
10. Payment Reports.
11. Refund Reports.
12. Driver Earnings Reports.
13. Operator Settlement Reports.
14. Support Reports.
15. Promotion Reports.
16. Admin Activity Reports.
17. System Performance Reports.

## 5\. Business Performance Analytics

Business analytics provide an overall view of platform performance.

### 5.1 Business KPIs

Suggested metrics:

- Total registered Customers.
- Total registered Drivers.
- Total Operators.
- Total Vehicles.
- Total rides.
- Completed rides.
- Cancelled rides.
- Total payment volume.
- Platform revenue.
- Driver earnings.
- Operator revenue.
- Average ride value.
- Active Customers.
- Active Drivers.

### 5.2 Growth Analytics

Suggested reports:

- Daily registration growth.
- Weekly registration growth.
- Monthly registration growth.
- Customer growth.
- Driver growth.
- Operator growth.
- Ride volume growth.
- Revenue growth.

### 5.3 Business Performance Trends

The dashboard should support:

- Daily trends.
- Weekly trends.
- Monthly trends.
- Quarterly trends.
- Yearly trends.
- Custom date ranges.

Growth calculations must define their comparison periods and handle zero-value previous periods safely.

## 6\. Ride Analytics

Ride analytics provide insights into ride activity and lifecycle performance.

### 6.1 Ride Statistics

Suggested metrics:

- Total ride requests.
- Accepted rides.
- Assigned rides.
- Completed rides.
- Cancelled rides.
- Expired rides.
- No-driver-found rides.
- In-progress rides.
- Average ride duration.
- Average ride distance.
- Average fare.

### 6.2 Ride Status Analytics

Reports should support grouping by:

- REQUESTED
- SEARCHING
- DRIVER_ASSIGNED
- DRIVER_ARRIVING
- DRIVER_ARRIVED
- IN_PROGRESS
- COMPLETED
- CANCELLED
- NO_DRIVER_FOUND
- EXPIRED

The report must use the actual Ride lifecycle definitions from Ride Management.

### 6.3 Ride Cancellation Analytics

Suggested metrics:

- Customer cancellations.
- Driver cancellations.
- Admin cancellations.
- System cancellations.
- Cancellation rate.
- Cancellation reasons.
- Cancellation timing.
- No-show count.

Cancellation analytics must use the Cancellation Management module's authoritative records.

## 7\. Dispatch Analytics

Dispatch analytics measure the effectiveness of Driver matching and ride assignment.

### 7.1 Dispatch KPIs

Suggested metrics:

- Total dispatch sessions.
- Successful assignments.
- Failed dispatch sessions.
- No-driver-found count.
- Average assignment time.
- Average number of dispatch attempts.
- Driver acceptance rate.
- Driver rejection rate.
- Driver timeout rate.
- Reassignment rate.

### 7.2 Dispatch Performance

Reports should identify:

- Dispatch failures.
- Repeated Driver rejection.
- High assignment latency.
- Candidate availability issues.
- Driver eligibility failures.
- Reassignment patterns.

Analytics must not treat a Redis candidate result as proof of successful assignment.

The final assignment outcome must come from authoritative Dispatch records.

## 8\. Customer Analytics

Customer analytics should help understand customer acquisition, activity, and retention.

### 8.1 Customer KPIs

- Total Customers.
- New Customers.
- Active Customers.
- Inactive Customers.
- Suspended Customers.
- Verified Customers.
- Customers with completed rides.
- Average rides per Customer.

### 8.2 Customer Behavior

Suggested reports:

- Registration trends.
- First ride conversion.
- Repeat ride rate.
- Customer retention.
- Ride frequency.
- Average spending.
- Cancellation behavior.
- Promotion usage.

### 8.3 Customer Retention

The system may calculate retention using cohort analysis.

Example:

- Customers registered in January.
- Percentage who completed another ride in February.
- Percentage who completed another ride in March.

The business must define whether retention means any activity, a completed ride, or another measurable event.

## 9\. Driver Performance Analytics

Driver analytics provide insights into Driver activity and operational performance.

### 9.1 Driver KPIs

- Total Drivers.
- Active Drivers.
- Eligible Drivers.
- Drivers currently available.
- Drivers assigned to rides.
- Drivers under document review.
- Drivers with expiring documents.
- Suspended Drivers.

### 9.2 Driver Performance Metrics

Suggested metrics:

- Completed rides.
- Accepted ride requests.
- Rejected ride requests.
- Driver cancellation rate.
- Average ride duration.
- Total distance.
- Average rating.
- Customer complaints.
- Earnings.
- Payout history.

### 9.3 Driver Activity

Where appropriate and legally permitted:

- Online duration.
- Available duration.
- Time assigned to rides.
- Time spent on active rides.
- Ride acceptance patterns.

The platform must not equate online time with working time or legally compliant driving time without a validated definition.

### 9.4 Driver Eligibility Analytics

Reports may show:

- Eligible Drivers.
- Ineligible Drivers.
- Drivers with expired documents.
- Drivers without active Operator association.
- Drivers without valid Vehicle assignment.
- Drivers with account restrictions.

Eligibility reason codes must come from the centralized Driver Eligibility module.

## 10\. Operator Analytics

Operator analytics provide business and operational insights for each TVDE Operator.

### 10.1 Operator KPIs

- Total associated Drivers.
- Active associated Drivers.
- Eligible Drivers.
- Total Vehicles.
- Active Vehicles.
- Completed rides.
- Cancelled rides.
- Total Operator revenue.
- Pending settlements.
- Completed settlements.

### 10.2 Operator Performance

Suggested metrics:

- Ride completion rate.
- Driver acceptance rate.
- Driver cancellation rate.
- Vehicle utilization.
- Average Driver rating.
- Document compliance.
- Driver association activity.

### 10.3 Operator Comparison

Authorized Admin users may compare Operators using:

- Ride volume.
- Completion rate.
- Revenue.
- Driver count.
- Vehicle count.
- Compliance status.

Operator comparison must not expose confidential Operator data to another Operator.

## 11\. Fleet Analytics

Fleet analytics provide visibility into Vehicle and Driver utilization.

### 11.1 Fleet KPIs

- Total Vehicles.
- Active Vehicles.
- Inactive Vehicles.
- Vehicles assigned to Drivers.
- Unassigned Vehicles.
- Vehicles with expiring documents.
- Active Driver-Vehicle assignments.

### 11.2 Vehicle Utilization

Suggested metrics:

- Rides per Vehicle.
- Active usage duration.
- Completed ride distance.
- Vehicle assignment duration.
- Vehicle inactivity.
- Assignment history.

### 11.3 Fleet Manager Activity

Where permitted:

- Driver management actions.
- Vehicle assignment actions.
- Document review activity.
- Driver availability monitoring.
- Fleet operational activity.

Fleet reports must respect OperatorMember membership and granted permissions.

## 12\. Financial Analytics

Financial analytics must use authoritative financial records.

### 12.1 Financial KPIs

Suggested metrics:

- Total payment volume.
- Successful payment volume.
- Failed payment volume.
- Pending payment volume.
- Total refunds.
- Platform revenue.
- Driver payable.
- Operator payable.
- Total payouts.
- Total settlements.
- Outstanding financial obligations.

### 12.2 Financial Reporting Principles

The following concepts must remain separate:

- Customer payment.
- Platform revenue.
- Driver earnings.
- Operator revenue.
- Driver payout.
- Operator settlement.
- Refund.
- Chargeback.
- Wallet transaction.

Payment volume must not be automatically treated as revenue.

### 12.3 Revenue Analytics

Suggested reports:

- Daily platform revenue.
- Monthly platform revenue.
- Revenue by Operator.
- Revenue by ride type.
- Revenue by pricing category.
- Revenue trends.

Revenue calculations must follow the approved commercial and accounting policy.

### 12.4 Financial Reconciliation

The system should identify differences between:

- Payment gateway transactions.
- Internal Payment records.
- Wallet ledger entries.
- Driver earning records.
- Driver payout records.
- Operator settlement records.

Financial reconciliation must be performed by the relevant financial modules. Analytics may display reconciliation results but must not independently alter financial balances.

## 13\. Payment and Refund Analytics

### Payment Reports

Suggested metrics:

- Successful payments.
- Failed payments.
- Pending payments.
- Payment success rate.
- Payment failure rate.
- Gateway response patterns.
- Authentication-required payments.
- Average payment amount.

### Refund Reports

Suggested metrics:

- Total refund requests.
- Approved refunds.
- Rejected refunds.
- Pending refunds.
- Successful refunds.
- Failed refunds.
- Average refund processing time.
- Refund reasons.

Payment and refund statuses must use the authoritative Payment Management and Cancellation & Refund Management modules.

## 14\. Driver Earnings and Payout Analytics

Suggested reports:

- Total Driver earnings.
- Pending earnings.
- Approved earnings.
- Payable balance.
- Payout requests.
- Successful payouts.
- Failed payouts.
- Average payout amount.
- Payout processing time.

Reports must distinguish earned amounts from paid amounts.

The module must not independently calculate or modify Driver payable balances.

## 15\. Operator Revenue and Settlement Analytics

Suggested reports:

- Operator gross revenue.
- Operator payable.
- Pending settlements.
- Approved settlements.
- Completed settlements.
- Failed settlements.
- Settlement history.
- Settlement processing time.

Operator financial data must only be accessible to the relevant Operator and authorized administrative users.

Financial reporting must preserve the approved commercial model and accounting definitions.

## 16\. Rating and Review Analytics

Suggested metrics:

- Average Customer rating.
- Average Driver rating.
- Total reviews.
- Rating distribution.
- Low-rating count.
- Review moderation count.
- Reported reviews.
- Rating trends.

Reports may identify potential quality issues.

Rating analytics must not directly suspend Drivers or modify Driver eligibility.

## 17\. Support and Dispute Analytics

Suggested metrics:

- Total support tickets.
- Open tickets.
- Resolved tickets.
- Pending tickets.
- Escalated tickets.
- Average first response time.
- Average resolution time.
- SLA breach count.
- Dispute categories.
- Refund-related disputes.
- Safety-related incidents.

Support reporting must respect ticket visibility and sensitive incident access restrictions.

## 18\. Promotion and Campaign Analytics

Suggested metrics:

- Total active campaigns.
- Total promo codes.
- Total redemptions.
- Successful redemptions.
- Failed redemptions.
- Discount value.
- Campaign usage.
- Customer acquisition through campaigns.
- Campaign conversion rate.

Discount funding allocation must follow the approved Part 29 (Promo Code & Discount Management) policy.

Analytics must not automatically deduct promotional costs from Driver earnings or Operator revenue.

## 19\. Admin Activity Analytics

Authorized Super Admin users may access:

- Admin login activity.
- Failed login attempts.
- Admin actions.
- Permission changes.
- Account suspension activity.
- Operator approval activity.
- Financial approval activity.
- Configuration changes.
- Approval request history.

Sensitive audit data must be restricted to authorized roles.

## 20\. Reporting Filters

Reports should support reusable filters.

Suggested filters:

- Start date.
- End date.
- Timezone.
- Operator ID.
- Driver ID.
- Vehicle ID.
- Customer ID.
- Ride status.
- Payment status.
- Refund status.
- Settlement status.
- Department.
- Report category.

Filters must be validated and scoped to the authenticated User's permissions.

All date ranges must have clearly defined timezone semantics. Store timestamps consistently, preferably in UTC, and convert them for display and reporting using the selected timezone.

## 21\. Report Export

The system should support exporting authorized reports.

Supported formats:

- CSV.
- XLSX.
- PDF.

### Export Requirements

- Validate report permissions before generating an export.
- Apply the same filters and scope as the displayed report.
- Prevent unauthorized bulk data extraction.
- Generate large exports asynchronously.
- Store generated files securely.
- Use temporary download links with expiry.
- Record export activity.
- Avoid including unnecessary personal or sensitive information.

Export jobs should have statuses:

- PENDING
- PROCESSING
- COMPLETED
- FAILED
- EXPIRED

## 22\. Data Models

The reporting architecture may use separate analytical models.

### 22.1 AnalyticsEvent

Suggested fields:

- eventId
- eventType
- sourceModule
- aggregateType
- aggregateId
- payload
- occurredAt
- processedAt
- processingStatus

### 22.2 RideAnalytics

Suggested fields:

- rideId
- customerId
- driverId
- operatorId
- vehicleId
- rideStatus
- requestedAt
- assignedAt
- startedAt
- completedAt
- distance
- duration
- fareAmount
- currency
- updatedAt

### 22.3 DriverAnalytics

Suggested fields:

- driverId
- operatorId
- completedRides
- cancelledRides
- acceptedRequests
- rejectedRequests
- averageRating
- totalEarnings
- lastCalculatedAt

### 22.4 OperatorAnalytics

Suggested fields:

- operatorId
- totalDrivers
- eligibleDrivers
- totalVehicles
- completedRides
- cancelledRides
- revenue
- payable
- lastCalculatedAt

### 22.5 FinancialAnalytics

Suggested fields:

- reportingPeriod
- currency
- paymentVolume
- refundVolume
- platformRevenue
- driverPayable
- operatorPayable
- payoutVolume
- settlementVolume
- lastCalculatedAt

### 22.6 ReportExport

Suggested fields:

- requestedBy
- reportType
- filters
- fileFormat
- fileLocation
- exportStatus
- expiresAt
- completedAt
- createdAt

### 22.7 AnalyticsAggregation

Suggested fields:

- aggregationType
- period
- dimensions
- metrics
- calculationVersion
- calculatedAt

These are suggested analytical structures. They should be adapted to the chosen database and reporting architecture rather than duplicating all transactional records.

## 23\. API Endpoints

### Business Analytics

- GET /analytics/business/overview
- GET /analytics/business/growth
- GET /analytics/business/revenue-trends

### Ride Analytics

- GET /analytics/rides/overview
- GET /analytics/rides/status-distribution
- GET /analytics/rides/cancellations
- GET /analytics/rides/trends

### Dispatch Analytics

- GET /analytics/dispatch/overview
- GET /analytics/dispatch/performance
- GET /analytics/dispatch/failures

### Customer Analytics

- GET /analytics/customers/overview
- GET /analytics/customers/growth
- GET /analytics/customers/retention

### Driver Analytics

- GET /analytics/drivers/overview
- GET /analytics/drivers/performance
- GET /analytics/drivers/eligibility

### Operator Analytics

- GET /analytics/operators/overview
- GET /analytics/operators/:operatorId/performance
- GET /analytics/operators/:operatorId/financial

### Fleet Analytics

- GET /analytics/fleet/overview
- GET /analytics/fleet/vehicles
- GET /analytics/fleet/utilization

### Financial Analytics

- GET /analytics/financial/overview
- GET /analytics/financial/revenue
- GET /analytics/financial/payments
- GET /analytics/financial/refunds
- GET /analytics/financial/reconciliation

### Earnings and Settlement Analytics

- GET /analytics/earnings/drivers
- GET /analytics/earnings/payouts
- GET /analytics/settlements/operators

### Support Analytics

- GET /analytics/support/overview
- GET /analytics/support/resolution-time
- GET /analytics/support/disputes

### Promotion Analytics

- GET /analytics/promotions/overview
- GET /analytics/promotions/performance

### Report Export

- POST /analytics/exports
- GET /analytics/exports
- GET /analytics/exports/:exportId
- GET /analytics/exports/:exportId/download

Every endpoint must enforce role, permission, and resource-level access restrictions.

## 24\. Background Jobs

Suggested jobs:

- Analytics event processing.
- Daily KPI aggregation.
- Hourly operational aggregation.
- Weekly business reports.
- Monthly financial reports.
- Customer retention calculation.
- Driver performance aggregation.
- Operator performance aggregation.
- Fleet utilization aggregation.
- Report export generation.
- Export expiry cleanup.
- Failed event reprocessing.
- Analytics reconciliation.
- Data quality checks.

Jobs must be retry-safe and idempotent.

Financial aggregations must be traceable to their source records and calculation version.

## 25\. Real-Time vs Periodic Analytics

Not every report needs real-time computation.

### Real-Time or Near Real-Time

Potential metrics:

- Active rides.
- Current dispatch sessions.
- Currently available Drivers.
- Current payment processing status.
- Open critical incidents.

### Periodic Aggregation

Potential metrics:

- Monthly revenue.
- Customer retention.
- Driver performance trends.
- Operator comparisons.
- Fleet utilization.
- Historical financial summaries.

The API should clearly communicate the last update time of aggregated data.

## 26\. Data Accuracy and Consistency

The system must define a single authoritative source for each metric.

Examples:

| Metric | Authoritative Source |
| --- | --- |
| Total Customers | Part 26 (Customer Management) |
| Driver eligibility | Driver Eligibility Management |
| Completed rides | Ride Management |
| Dispatch success | Dispatch Management |
| Payment volume | Payment Management |
| Refund volume | Refund Management |
| Driver earnings | Driver Earnings & Payout |
| Operator revenue | Operator Revenue & Settlement |
| Ratings | Part 30 (Rating & Review Management) |
| Support tickets | Part 31 (Support & Dispute Management) |
| Promotion redemptions | Part 29 (Promo Code & Discount Management) |

### Important Rules

- Do not count duplicate events.
- Handle delayed and out-of-order events.
- Support correction and replay of analytics events.
- Keep calculation versions.
- Track aggregation timestamps.
- Reconcile important financial metrics.
- Clearly distinguish provisional and finalized figures.

## 27\. Performance and Scalability

Reporting queries must not overload transactional databases.

Recommended practices:

- Indexed reporting tables.
- Materialized views where supported.
- Pre-aggregated metrics.
- Read replicas where appropriate.
- Asynchronous export jobs.
- Pagination.
- Date-range limits.
- Query timeouts.
- Caching for frequently requested dashboards.
- Partitioning for large historical datasets.

Avoid running expensive analytics queries directly against core production collections or tables during high traffic.

## 28\. Security and GDPR

Requirements:

- Enforce role-based report access.
- Apply Operator-level data isolation.
- Apply Driver and Customer data restrictions.
- Minimize personal data in analytics.
- Use anonymization or pseudonymization where appropriate.
- Encrypt sensitive exported files.
- Apply export expiry.
- Audit sensitive report access.
- Define data retention policies.
- Support applicable GDPR rights.
- Restrict access to financial and safety-related reports.

Analytics storage must not become a way to bypass source-module access restrictions.

## 29\. Testing Requirements

### Business Analytics Tests

- Total ride calculations.
- Revenue calculations.
- Growth calculations.
- Date-range filters.
- Timezone handling.

### Ride Analytics Tests

- Ride status distribution.
- Completed ride count.
- Cancellation statistics.
- Average ride duration.
- Duplicate event handling.

### Driver Analytics Tests

- Driver performance calculations.
- Eligibility reporting.
- Earnings aggregation.
- Operator-scoped access.

### Operator Analytics Tests

- Operator data isolation.
- Driver aggregation.
- Vehicle utilization.
- Settlement reporting.

### Financial Analytics Tests

- Payment volume.
- Refund aggregation.
- Revenue definitions.
- Payout reporting.
- Reconciliation results.
- Currency separation.

### Export Tests

- CSV export.
- XLSX export.
- PDF export.
- Large report processing.
- Unauthorized export rejection.
- Expired download links.

### Reliability Tests

- Duplicate event delivery.
- Out-of-order events.
- Failed aggregation recovery.
- Job retry.
- Event replay.
- Data reconciliation.

## 30\. Pending Business and Technical Decisions

The following decisions must be confirmed:

1. Which KPIs are mandatory for the first release?
2. Which dashboard metrics must be real-time?
3. Which reports can be updated hourly or daily?
4. What is the primary reporting timezone?
5. Should Operator reports include financial data by default?
6. Which Fleet Manager reports are permitted?
7. What is the official definition of an active Customer?
8. What is the official definition of an active Driver?
9. How should Customer retention be calculated?
10. How should Driver acceptance rate be calculated?
11. How should Driver utilization be calculated?
12. What is the approved definition of platform revenue?
13. Which accounting reports are required?
14. What is the historical data retention period?
15. Which export formats are required for the first release?
16. Should the platform use a dedicated analytics database or data warehouse?
17. Is an external BI tool required?
18. What are the expected reporting data volumes?
19. Should reports support multiple currencies?
20. What data anonymization rules apply to analytics?
21. How should corrected or reversed financial records affect historical reports?
22. Which reports require approval before export?

## 31\. Final Architecture Rules

- Reporting & Analytics must remain separate from transactional business logic.
- Each metric must have a documented authoritative source.
- Analytics event processing must be idempotent.
- Financial reports must use authoritative financial records.
- Payment volume must not be treated as platform revenue.
- Driver earnings and Operator revenue must remain separate.
- Operator reports must enforce Operator-level isolation.
- Fleet Manager reports must respect active membership and permissions.
- Customer and Driver reports must respect resource ownership.
- Dashboard metrics must expose their data freshness.
- Historical calculations must be reproducible.
- Large report exports must be asynchronous.
- Sensitive exports must be protected and audited.
- Analytics failures must not interrupt core ride-sharing operations.

## 32\. Related Backend Modules

This module integrates with:

- Part 23 (Authentication & Authorization).
- Part 26 (Customer Management).
- Driver Management.
- TVDE Operator Management.
- Fleet Manager Management.
- Vehicle Management.
- Driver Eligibility Management.
- Ride Management.
- Ride Matching & Dispatch.
- Real-Time Location Tracking.
- Fare Calculation & Pricing.
- Payment Management.
- Wallet & Transaction Management.
- Cancellation & Refund Management.
- Driver Earnings & Payout.
- Operator Revenue & Settlement.
- Part 30 (Rating & Review Management).
- Part 28 (Notification Management).
- Part 29 (Promo Code & Discount Management).
- Part 31 (Support & Dispute Management).
- Part 24 (Admin & Super Admin Management).

**Priority:** P1 – Business Intelligence, Operational Visibility, and Financial Reporting