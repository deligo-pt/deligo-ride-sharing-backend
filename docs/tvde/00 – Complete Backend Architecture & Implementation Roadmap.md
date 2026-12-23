# 00 – Complete Backend Architecture & Implementation Roadmap

## Portugal TVDE Ride-Sharing Platform

**Document Type:** Backend Architecture & Development Roadmap  
**Project:** TVDE Ride-Sharing Platform  
**Scope:** Complete Backend System  
**Architecture Approach:** Modular Monolith  
**Status:** Proposed Implementation Roadmap

---

# Document Index

Part numbers identify specifications. They are not the implementation order, which is in §8.

| No. | Document |
| --- | --- |
| 00 | [Complete Backend Architecture & Implementation Roadmap](<00 – Complete Backend Architecture & Implementation Roadmap.md>) |
| 00A | [Master Development Checklist](<00A – Master Development Checklist.md>) |
| 00B | [Architecture Decision Log (ADR) – TVDE Backend](<00B – Architecture Decision Log (ADR) – TVDE Backend.md>) |
| 00C | [Platform Event Catalogue – TVDE Backend](<00C – Platform Event Catalogue – TVDE Backend.md>) |
| Part 1 | [Basic Backend Setup](<Part 1 – Basic Backend Setup.md>) |
| Part 2 | [TVDE Operator Management](<Part 2 – TVDE Operator Management.md>) |
| Part 3 | [Fleet Manager Management](<Part 3 – Fleet Manager Management.md>) |
| Part 4 | [Driver Registration](<Part 4 – Driver Registration.md>) |
| Part 5 | [Driver Document Management](<Part 5 – Driver Document Management.md>) |
| Part 6 | [Driver-Operator Association](<Part 6 – Driver-Operator Association.md>) |
| Part 7 | [Vehicle Management](<Part 7 – Vehicle Management.md>) |
| Part 8 | [Driver-Vehicle Assignment](<Part 8 – Driver-Vehicle Assignment.md>) |
| Part 9 | [Driver Eligibility](<Part 9 – Driver Eligibility.md>) |
| Part 10 | [Dispatch Integration](<Part 10 – Dispatch Integration.md>) |
| Part 11 | [Notifications & Expiry Monitoring](<Part 11 – Notifications & Expiry Monitoring.md>) |
| Part 12 | [IMT Integration](<Part 12 – IMT Integration.md>) |
| Part 13 | [Ride Management](<Part 13 – Ride Management.md>) |
| Part 14 | [Ride Matching & Dispatch System](<Part 14 – Ride Matching & Dispatch System.md>) |
| Part 15 | [Real-Time Location Tracking System](<Part 15 – Real-Time Location Tracking System.md>) |
| Part 16 | [Fare Calculation & Pricing System](<Part 16 – Fare Calculation & Pricing System.md>) |
| Part 17 | [Payment Management System](<Part 17 – Payment Management System.md>) |
| Part 18 | [Wallet & Transaction Management System](<Part 18 – Wallet & Transaction Management System.md>) |
| Part 19 | [Driver Earnings & Payout System](<Part 19 – Driver Earnings & Payout System.md>) |
| Part 20 | [Operator Revenue & Settlement](<Part 20 – Operator Revenue & Settlement.md>) |
| Part 21 | [Cancellation & Refund Management](<Part 21 – Cancellation & Refund Management.md>) |
| Part 22 | [System Architecture & Infrastructure](<Part 22 – System Architecture & Infrastructure.md>) |
| Part 23 | [Authentication, Users & RBAC Management](<Part 23 – Authentication, Users & RBAC Management.md>) |
| Part 24 | [Admin & Super Admin Management](<Part 24 – Admin & Super Admin Management.md>) |
| Part 25 | [Global Settings & Platform Configuration](<Part 25 – Global Settings & Platform Configuration.md>) |
| Part 26 | [Customer Management](<Part 26 – Customer Management.md>) |
| Part 27 | [Security & GDPR Management](<Part 27 – Security & GDPR Management.md>) |
| Part 28 | [Notification Management](<Part 28 – Notification Management.md>) |
| Part 29 | [Promo Code & Discount Management](<Part 29 – Promo Code & Discount Management.md>) |
| Part 30 | [Rating & Review Management](<Part 30 – Rating & Review Management.md>) |
| Part 31 | [Support & Dispute Management](<Part 31 – Support & Dispute Management.md>) |
| Part 32 | [Reporting & Analytics](<Part 32 – Reporting & Analytics.md>) |
| Part 33 | [Background Jobs & Scheduler](<Part 33 – Background Jobs & Scheduler.md>) |
| Part 34 | [External API & Third-Party Integrations](<Part 34 – External API & Third-Party Integrations.md>) |

---

# 1\. Project Overview

The objective is to build a scalable, secure, maintainable, and production-ready backend for a Portugal-based TVDE ride-sharing platform.

The platform will support Customers, Drivers, TVDE Operators, Fleet Managers, and platform administrators.

The backend must manage the complete ride-sharing lifecycle, including:

- User authentication and authorization
- Operator and Fleet Management
- Driver registration and verification
- Vehicle management
- Driver eligibility
- Real-time driver location
- Ride matching and dispatch
- Ride lifecycle management
- Fare calculation and pricing
- Payments and refunds
- Wallet and financial transactions
- Driver earnings and payouts
- Operator revenue and settlements
- Notifications
- Ratings and reviews
- Customer support and disputes
- Promotions and discounts
- Admin management
- Reporting and analytics
- External API integrations
- Security and GDPR compliance
- Background jobs and scheduled tasks

The system should initially follow a Modular Monolith architecture instead of starting with microservices.

---

# 2\. Core User Roles

The platform will have exactly six primary User roles.

| Role | Responsibility |
| --- | --- |
| CUSTOMER | Request rides, manage profile, payments, and ride history |
| DRIVER | Manage driver profile, documents, availability, and rides |
| TVDE_OPERATOR | Manage Operator business information, Drivers, and Vehicles |
| FLEET_MANAGER | Manage assigned Operator resources within granted permissions |
| ADMIN | Manage platform operations and administrative activities |
| SUPER_ADMIN | Full platform-level control and configuration |

## 2.1 Important Architectural Rules

1. `TVDE_OPERATOR` is a User role, not the Operator business entity itself.
2. `Operator` must be a separate database model.
3. A TVDE_OPERATOR User must be linked to the corresponding Operator entity.
4. An Operator can manage Drivers and Vehicles directly.
5. An Operator can appoint multiple Fleet Managers.
6. Fleet Managers must be Users with the `FLEET_MANAGER` role.
7. Fleet Manager membership must be maintained through a separate `OperatorMember` model.
8. Fleet Managers must only access resources belonging to their authorized Operator.
9. A separate Fleet model is not required initially.
10. Driver and Vehicle must remain independent domain entities.

## 2.2 Recommended Core Relationships

- User → Operator
- Operator → OperatorMember
- Operator → DriverOperatorAssociation
- Operator → Vehicle
- Driver → DriverVehicleAssignment
- Vehicle → DriverVehicleAssignment
- Driver → DriverDocument
- Vehicle → VehicleDocument

RBAC must be combined with resource ownership checks, Operator membership validation, and permission-based authorization.

---

# 3\. Recommended Technology Stack

| Layer | Recommended Technology |
| --- | --- |
| Runtime | Node.js |
| Language | TypeScript |
| Backend Framework | NestJS or Express.js |
| Database | PostgreSQL |
| ORM | Prisma |
| Cache | Redis |
| Real-time Communication | [Socket.IO](http://Socket.IO) |
| Background Jobs | BullMQ |
| API Style | REST API |
| Authentication | JWT with refresh-token rotation |
| Validation | Zod or class-validator |
| File Storage | S3-compatible object storage |
| Push Notifications | FCM / APNs |
| Email | AWS SES or another provider |
| SMS | Configurable SMS provider |
| Payment Gateway | Provider adapter, subject to gateway verification |
| Logging | Structured application logging |
| Monitoring | Error tracking and metrics |
| Containerization | Docker |
| CI/CD | Automated testing and deployment pipeline |

Technology choices should be finalized according to the existing repository, team experience, hosting environment, and project requirements.

---

# 4\. High-Level System Architecture

The initial architecture should be a Modular Monolith.

```
                    CLIENT APPLICATIONS
              ┌──────────┬──────────┬──────────┐
              │ Customer │  Driver  │ Operator │
              └──────────┴──────────┴──────────┘
                            |
                            v
                     API GATEWAY / APP
                            |
          ┌─────────────────┼─────────────────┐
          |                 |                 |
          v                 v                 v
     AUTH MODULE       USER MODULE       ADMIN MODULE
          |
          v
    BUSINESS MODULES
          |
  ┌───────┼─────────────────────────────────────┐
  |       |             |                       |
  v       v             v                       v
Driver  Operator      Vehicle                  Customer
  |       |             |                       |
  └───────┴─────────────┴───────────────────────┘
                          |
                          v
                 RIDE & DISPATCH SYSTEM
                          |
              ┌───────────┼───────────┐
              |           |           |
              v           v           v
          Location      Matching     Ride
          Tracking      Engine       Management
                          |
                          v
                  PRICING & PAYMENT
                          |
              ┌───────────┼───────────┐
              |           |           |
              v           v           v
           Payment      Wallet      Refund
              |
              v
         FINANCIAL MODULES
              |
       ┌──────┴───────────┐
       |                  |
       v                  v
 Driver Earnings    Operator Settlement

          SHARED INFRASTRUCTURE
   ┌──────────┬──────────┬───────────┐
   │PostgreSQL│  Redis   │ BullMQ    │
   └──────────┴──────────┴───────────┘
              |
       ┌──────┴───────────────┐
       |                      |
       v                      v
  Socket.IO             External APIs
```

## 4.1 Architecture Principles

- PostgreSQL is the authoritative source for transactional business data.
- Redis is used for caching, temporary state, geospatial discovery, and performance optimization.
- [Socket.IO](http://Socket.IO) is used for real-time communication, not permanent data storage.
- BullMQ handles background processing.
- Transactional Outbox is recommended for reliable event publishing.
- Each module owns its business logic and database operations.
- Modules communicate through well-defined services and events.
- External providers must be accessed through adapters.
- Financial records must be traceable and auditable.

---

# 5\. Module Dependency Architecture

The following dependency structure determines the recommended development order.

| Module | Depends On |
| --- | --- |
| Part 23 (Authentication) | User, Database |
| Part 23 (Authorization / RBAC) | Authentication, User |
| Operator Management | User, RBAC |
| Fleet Manager Management | User, Operator, RBAC |
| Driver Management | User, Operator |
| Driver Documents | Driver, Storage |
| Vehicle Management | Operator, Storage |
| Driver-Operator Association | Driver, Operator |
| Driver-Vehicle Assignment | Driver, Vehicle |
| Driver Eligibility | Driver, Documents, Association, Assignment |
| Part 26 (Customer Management) | User, Authentication |
| Location Tracking | Driver, Redis. Linked to Ride through events (ADR-010) |
| Driver Availability | Driver Eligibility, Location |
| Ride Management | Customer, Driver, Fare Quote (ADR-010) |
| Matching & Dispatch | Driver Eligibility, Availability, Location, Ride |
| Fare Calculation | Pricing Configuration. Quotes are issued before a Ride exists. The final fare is calculated after `ride.completed` (ADR-010) |
| Payment Management | Ride, Fare, Payment Gateway |
| Wallet Management | User, Ledger, Payment. Part 18 owns the single ledger (ADR-013) |
| Refund Management | Payment, Wallet |
| Driver Earnings | Ride, Payment, Earnings Policy |
| Driver Payout | Driver Earnings, Payment Provider |
| Operator Settlement | Operator, Ledger, Earnings, Settlement Policy |
| Part 28 (Notification Management) | Business Events, Notification Providers |
| Part 30 (Rating & Review) | Ride, Customer, Driver |
| Part 29 (Promo & Discount) | Customer, Ride, Pricing, Payment |
| Part 31 (Support & Dispute) | Customer, Driver, Ride, Payment |
| Part 24 (Admin Management) | Authentication, RBAC, Audit. Audit log, permission registry, admin provisioning and the approval gate are P0 (ADR-011) |
| Part 32 (Reporting & Analytics) | All relevant business modules |
| Part 27 (Security & GDPR) | All modules |
| External Integrations | Provider adapters, relevant business modules |
| Part 33 (Background Jobs) | Redis, Queue Workers, relevant business modules |

**Important:** Security, authorization, logging, auditing, and testing are cross-cutting requirements. They must be implemented from the beginning, not postponed until the final phase.

---

# 6\. Development Phases

## Phase 0 — Architecture & Project Foundation

**Priority: P0**

### Modules and Tasks

- Repository structure
- TypeScript configuration
- Environment configuration
- Database connection
- PostgreSQL setup
- Prisma configuration
- Redis setup
- Docker development environment
- Centralized error handling
- Request validation
- Structured logging
- API response standards
- API versioning
- Health-check endpoints
- CI/CD pipeline
- Initial database migration strategy
- Testing framework
- Security baseline

### Deliverables

- Running backend application
- Connected PostgreSQL database
- Connected Redis
- Docker-based development environment
- Standardized API structure
- Automated test execution
- Environment-specific configuration

### Exit Criteria

- Application starts successfully.
- Database migrations run successfully.
- Redis connection works.
- Health checks return correct status.
- CI pipeline passes.
- No secrets are committed to source control.

---

## Phase 1 — Authentication, User & Role Management

**Priority: P0**

### Modules

1. User Management
2. Part 23 (Authentication)
3. Part 23 (Authorization / RBAC)
4. Operator Management
5. Fleet Manager Management
6. Part 24 (Admin & Super Admin Management) — foundational capabilities

### Implementation Tasks

- User registration
- Login and logout
- Access-token generation
- Refresh-token rotation
- Password reset
- Email and phone verification
- Role assignment
- Permission management
- Account activation and suspension
- Operator business registration
- Operator profile management
- Operator licence information
- Operator approval workflow
- Fleet Manager appointment
- OperatorMember relationship
- Operator-scoped authorization
- Admin audit logging

### Exit Criteria

- All six primary roles work correctly.
- Operator User and Operator entity are separate.
- Operators can appoint multiple Fleet Managers.
- Fleet Manager access is restricted to assigned Operator resources.
- Sensitive administrative actions are audited.
- Unauthorized access tests pass.

---

## Phase 2 — Driver, Vehicle & Eligibility Management

**Priority: P0**

### Modules

1. Driver Management
2. Driver Registration
3. Driver Document Management
4. Vehicle Management
5. Driver-Operator Association
6. Driver-Vehicle Assignment
7. Driver Eligibility Management
8. Document Expiry Monitoring

### Implementation Tasks

- Driver registration
- Driver profile creation
- Driver account lifecycle
- Driver document upload
- Document verification
- Document version history
- Document expiration tracking
- Vehicle registration
- Vehicle document management
- Vehicle approval
- Driver-Operator association
- Driver consent workflow
- Association history
- Driver-Vehicle assignment
- Assignment history
- Driver eligibility calculation
- Eligibility reason codes
- Eligibility history
- Eligibility recalculation events

### Important Rule

Driver registration, account status, document verification, Operator association, Vehicle assignment, and ride eligibility must remain separate processes.

A Driver must not become eligible simply because their account is active.

Eligibility should be centrally calculated from the required business conditions.

### Exit Criteria

- Driver registration works.
- Documents can be uploaded and verified.
- Operators can manage their Drivers and Vehicles.
- Fleet Managers can manage authorized resources.
- Assignment conflicts are prevented.
- Eligibility is calculated consistently.
- Ineligible Drivers cannot become available for dispatch.

---

## Phase 3 — Location, Availability, Ride & Dispatch

**Priority: P0**

### Modules

1. Real-Time Location Tracking
2. Driver Availability
3. Ride Management
4. Ride Matching & Dispatch
5. Driver Assignment
6. Dispatch Timeout and Reassignment

**Dependency (ADR-010).** The pricing configuration and fare quote part of Fare Calculation & Pricing (Phase 4, module 1) must exist before Ride creation. The final fare calculation runs after `ride.completed`, so it does not need to precede Ride. Location Tracking is linked to Ride through events.

**Configuration (ADR-012).** The read-only `ConfigProvider` with seeded values must exist before Dispatch (Part 25 (Global Settings) §1.4 row 21).

### Implementation Tasks

- Driver GPS updates
- Redis GEO integration
- [Socket.IO](http://Socket.IO) location broadcasting
- Customer live tracking
- Driver availability management
- Online / Offline status
- Driver candidate discovery
- Distance-based candidate filtering
- Eligibility verification
- Driver ranking
- Ride request creation
- Dispatch session management
- Driver ride offers
- Accept / Reject workflow
- Assignment reservation
- Double-assignment prevention
- Dispatch timeout
- Reassignment
- No-driver-found handling
- Ride arrival
- Ride start
- Ride completion
- Ride cancellation

### Critical Dispatch Rules

- Redis must not be the final authority for Driver eligibility.
- Eligibility must be revalidated before creating an assignment.
- Database-level concurrency controls must prevent multiple active assignments.
- A Driver's active ride must not be cancelled automatically when their eligibility changes.
- New dispatch must be blocked when the Driver is no longer eligible.
- Location data must be protected by role and resource authorization.
- Customer live tracking must stop after the applicable ride lifecycle ends.

### Exit Criteria

- Customer can request a ride.
- Eligible Drivers can receive offers.
- Drivers can accept or reject requests.
- A Driver cannot receive conflicting active assignments.
- Location updates work in real time.
- Ride lifecycle transitions are validated.
- Dispatch timeout and reassignment work reliably.

---

## Phase 4 — Pricing, Payment, Wallet & Refund

**Priority: P0**

### Modules

1. Fare Calculation & Pricing
2. Payment Management
3. Wallet & Transaction Management
4. Cancellation & Refund Management
5. Payment Gateway Integration

### Implementation Tasks

- Pricing configuration
- Fare estimation
- Base fare calculation
- Distance and time charges
- Minimum fare
- Waiting charges
- Additional charges
- Fare snapshot
- Payment intent/session
- Payment authorization
- Payment capture
- 3DS or authentication flow, if supported
- Payment webhooks
- Payment reconciliation
- Saved payment methods
- Wallet ledger
- Wallet balance management
- Refund eligibility
- Full and partial refunds
- Wallet refunds
- Gateway refunds
- Payment failure handling
- Transaction history

### Financial Architecture Rules

- Payment and Ride must have separate lifecycle states.
- A completed Ride does not automatically mean payment succeeded.
- Frontend redirect success must never be treated as proof of payment.
- Gateway webhooks must be verified and idempotent.
- Financial operations must use safe decimal or integer minor-unit arithmetic.
- Wallet movements must use immutable ledger entries.
- Uncertain payment outcomes must be reconciled before retrying.
- Financial records must never be modified by directly editing historical ledger entries.

### Exit Criteria

- Fare calculation is reproducible.
- Payment lifecycle works.
- Payment webhooks are verified.
- Duplicate charges are prevented through idempotency.
- Refund processing is traceable.
- Wallet transactions reconcile correctly.
- Payment and Ride statuses remain independent.

---

## Phase 5 — Driver Earnings & Operator Financial Management

**Priority: P1**

### Modules

1. Driver Earnings
2. Driver Payout
3. Operator Revenue
4. Operator Settlement
5. Financial Reporting

### Implementation Tasks

- Driver earning policy
- Completed ride earning calculation
- Earning records
- Payable balance
- Payout request
- Payout approval
- Payout processing
- Payout failure handling
- Operator commercial agreement
- Operator revenue calculation
- Operator payable records
- Settlement cycle
- Settlement approval
- Settlement processing
- Refund and chargeback adjustments
- Financial reconciliation
- Operator statements
- Driver earnings statements

### Important Financial Distinctions

The system must keep the following separate:

- Customer payment
- Platform revenue
- Driver earnings
- Operator revenue
- Platform payable
- Driver payout
- Operator settlement
- Refund and chargeback

The platform's commercial model must determine who is responsible for paying Drivers.

### Exit Criteria

- Driver earnings are generated from eligible completed rides.
- Operator revenue is calculated according to approved agreements.
- Payouts and settlements are ledger-backed.
- Failed payouts are safely reconciled.
- Financial reports can be reproduced from authoritative records.

---

## Phase 6 — Notifications, Ratings, Support & Promotions

**Priority: P1**

### Modules

1. Part 28 (Notification Management)
2. Part 30 (Rating & Review Management)
3. Part 31 (Support & Dispute Management)
4. Part 29 (Promo Code & Discount Management)

### Implementation Tasks

**Notifications**

- Push notifications
- Email notifications
- SMS notifications
- In-app notifications
- [Socket.IO](http://Socket.IO) real-time events
- Notification templates
- Delivery retry
- Notification preferences

**Ratings**

- Customer-to-Driver rating
- Driver-to-Customer rating
- Review submission
- Rating calculation
- Review moderation
- Abuse prevention

**Support**

- Support ticket creation
- Ticket assignment
- Public messages
- Internal notes
- Ride disputes
- Payment disputes
- Refund disputes
- Safety incident escalation

**Promotions**

- Promo code creation
- Discount campaigns
- Eligibility rules
- Usage limits
- Redemption
- Discount allocation
- Referral support, if required

### Exit Criteria

- Business events trigger appropriate notifications.
- Notifications support retry and delivery tracking.
- Only eligible Ride participants can submit ratings.
- Support agents cannot bypass financial or Driver eligibility workflows.
- Promo usage limits are concurrency-safe.
- Discount funding is traceable.

---

## Phase 7 — Admin Dashboard, Reporting & Analytics

**Priority: P1**

### Modules

1. Part 24 (Admin Management)
2. Part 32 (Reporting & Analytics)
3. Operational Monitoring
4. Financial Reporting
5. Audit Management

### Implementation Tasks

- Platform dashboard
- Customer management
- Driver management
- Operator management
- Fleet Manager management
- Vehicle monitoring
- Ride monitoring
- Dispatch monitoring
- Document verification dashboard
- Payment monitoring
- Refund monitoring
- Driver payout monitoring
- Operator settlement monitoring
- Support dashboard
- Revenue reports
- Ride analytics
- Driver performance reports
- Operator reports
- Export functionality
- Admin activity reports

### Exit Criteria

- Admin actions respect permissions.
- Sensitive actions are audited.
- Operator reports enforce data isolation.
- Financial metrics use authoritative financial records.
- Exports are permission-controlled and audited.
- Reports do not overload transactional operations.

---

## Phase 8 — Security, GDPR, Integrations & Production Hardening

**Priority: P0 / P1**

This phase represents final production hardening, but security, GDPR, and observability work must already be active from Phase 0.

### Modules

1. Part 27 (Security & GDPR Management)
2. Part 34 (External API Integration Management)
3. Part 33 (Background Jobs & Scheduler Management)
4. Infrastructure & Deployment
5. Monitoring & Reliability

### Implementation Tasks

**Security**

- MFA for privileged accounts
- Rate limiting
- Brute-force protection
- Secure token management
- Resource-level authorization
- Audit log protection
- Secrets management
- Encryption
- Security testing

**GDPR**

- Data classification
- Privacy policy versioning
- Consent management where applicable
- Data export requests
- Data deletion workflows
- Retention policies
- Location-data privacy
- Data breach management

**External Integrations**

- Maps provider
- Payment gateway
- Email provider
- SMS provider
- Push notification provider
- File storage
- Identity/document verification providers
- IMT integration, if an official supported integration is available

**Background Jobs**

- Document expiry checks
- Eligibility recalculation
- Dispatch timeout
- Reservation expiry
- Payment reconciliation
- Refund reconciliation
- Payout processing
- Settlement processing
- Notification retries
- Analytics aggregation

**Infrastructure**

- Production Docker configuration
- CI/CD deployment
- Database backups
- Redis persistence/configuration
- Worker scaling
- Application monitoring
- Error tracking
- Performance monitoring
- Disaster recovery
- Load testing

### Exit Criteria

- Critical security tests pass.
- GDPR workflows have been reviewed.
- Background jobs are idempotent and observable.
- Financial reconciliation is operational.
- Backups and recovery procedures are tested.
- Production monitoring and alerting work.
- Load and reliability tests meet agreed targets.

---

# 7\. Priority Classification

Priority represents implementation and release criticality, not simply development difficulty.

| Priority | Meaning | Examples |
| --- | --- | --- |
| P0  | Required for core platform and initial operational release | Auth, Operator, Driver, Vehicle, Eligibility, Ride, Dispatch, Pricing, Payment |
| P1  | Required for a complete operational and commercial platform | Wallet, Earnings, Payout, Settlement, Notifications, Support, Ratings |
| P2  | Advanced capabilities or optional improvements | Advanced BI, sophisticated promotions, advanced ranking, microservices migration |

**Note:** Some security and infrastructure tasks are P0 even when they are listed under the final hardening phase. They must not be delayed until that phase.

---

# 8\. Recommended Implementation Order

The following is the recommended practical sequence for development.

| Order | Module | Priority |
| --- | --- | --- |
| 1   | Project Setup & Architecture | P0  |
| 2   | Database & Infrastructure | P0  |
| 3   | User Management | P0  |
| 4   | Part 23 (Authentication) | P0  |
| 5   | Part 23 (RBAC & Authorization) | P0  |
| 6   | Operator Management | P0  |
| 7   | Fleet Manager Management | P0  |
| 8   | Driver Management | P0  |
| 9   | Driver Document Management | P0  |
| 10  | Vehicle Management | P0  |
| 11  | Driver-Operator Association | P0  |
| 12  | Driver-Vehicle Assignment | P0  |
| 13  | Driver Eligibility Management | P0  |
| 14  | Part 26 (Customer Management) | P0  |
| 15  | Location Tracking | P0  |
| 16  | Driver Availability | P0  |
| 17  | Fare Calculation & Pricing (configuration and quotes first, ADR-010) | P0  |
| 18  | Ride Management | P0  |
| 19  | Matching & Dispatch | P0  |
| 20  | Payment Management | P0  |
| 21  | Cancellation & Refund | P0  |
| 22  | Wallet & Transactions | P0 (Release 1, ADR-007) |
| 23  | Driver Earnings | P1  |
| 24  | Driver Payout | P1  |
| 25  | Operator Revenue | P1  |
| 26  | Operator Settlement | P1  |
| 27  | Part 28 (Notification Management) | P1  |
| 28  | Part 30 (Rating & Review) | P1  |
| 29  | Part 31 (Support & Dispute) | P1  |
| 30  | Part 29 (Promo & Discount) | P1  |
| 31  | Part 24 (Admin Management) | P1 (the primitives in Part 24 (Admin) §1.5 are P0, ADR-011) |
| 32  | Part 32 (Reporting & Analytics) | P1  |
| 33  | Part 34 (External API Integrations) | P0 / P1 |
| 34  | Part 27 (Security & GDPR) Hardening | P0 / P1 |
| 35  | Part 33 (Background Jobs & Scheduler) | P0 / P1 |
| 36  | Production Infrastructure Hardening | P0  |

This is a dependency-aware sequence. Some modules can be developed in parallel after their dependencies and contracts are established.

**Phase 4 changes (ADR-007, ADR-010, ADR-011, ADR-012).** Wallet & Transactions is P0 and Release 1. Items 17 to 19 are reordered so that the fare quote precedes Ride creation. The Admin P0 primitives (audit log, permission registry, admin provisioning, approval gate) ship before the financial go-live. A read-only `ConfigProvider` with seeded values ships before item 19 (Matching & Dispatch).

---

# 9\. Database Design Principles

## 9.1 Core Database

PostgreSQL should be the primary transactional database.

Prisma should manage schema definitions, migrations, and database access.

## 9.2 Recommended Core Models

**Identity**

- User
- RefreshToken
- Role / Permission
- UserPermission

**Operator & Fleet**

- Operator
- OperatorMember
- OperatorDocument
- OperatorApprovalHistory

**Driver**

- Driver
- DriverDocument
- DriverDocumentVersion
- DriverOperatorAssociation
- DriverEligibilityHistory

**Vehicle**

- Vehicle
- VehicleDocument
- VehicleDocumentVersion
- DriverVehicleAssignment

**Customer**

- Customer
- CustomerAddress
- EmergencyContact

**Ride & Dispatch**

- Ride
- RideStatusHistory
- DispatchSession
- DispatchAttempt
- RideAssignment
- DriverAvailability
- DriverLocationHistory

**Pricing & Payment**

- PricingConfig
- FareQuote
- Payment
- PaymentAttempt
- PaymentWebhookEvent
- Refund
- RefundHistory

**Financial**

- Wallet
- LedgerAccount
- LedgerTransaction
- LedgerEntry
- DriverEarning
- Payout
- OperatorRevenue
- OperatorSettlement

**Platform**

- Notification
- NotificationTemplate
- NotificationPreference
- Rating
- Review
- SupportTicket
- SupportMessage
- PromoCode
- DiscountRedemption
- AdminAuditLog (defined in Part 24 (Admin) §8.4, P0 in Phase 1, ADR-011)
- PrivacyRequest
- OutboxEvent
- BackgroundJobReference

These are proposed domain models. Exact fields, indexes, relations, constraints, and ownership rules must be finalized during schema design.

---

# 10\. Cross-Cutting Engineering Standards

Every module must follow these standards.

## 10.1 Validation

- Validate all incoming request data.
- Validate business rules at service level.
- Never trust frontend-provided role, price, eligibility, or financial values.

## 10.2 Authorization

- Verify role permissions.
- Verify resource ownership.
- Verify Operator membership.
- Verify granted Fleet Manager permissions.
- Enforce tenant isolation.

## 10.3 Error Handling

- Use standardized error responses.
- Define domain-specific error codes.
- Avoid exposing internal stack traces.
- Log unexpected errors with correlation IDs.

## 10.4 Transaction Management

Use database transactions for operations that require atomicity, especially:

- Driver assignment
- Vehicle assignment
- Ride assignment
- Payment state changes
- Wallet ledger entries
- Refund operations
- Payout reservation
- Operator settlement

## 10.5 Idempotency

Use idempotency keys or equivalent deduplication mechanisms for:

- Payment initialization
- Payment webhooks
- Refund requests
- Wallet transactions
- Payout processing
- Settlement processing
- Background job execution

## 10.6 Audit Logging

Audit sensitive operations, including:

- Role changes
- Operator approval
- Document verification
- Driver eligibility changes
- Ride intervention
- Payment adjustments
- Refund approval
- Payout approval
- Settlement approval
- Admin configuration changes

## 10.7 Testing

Every module should include:

- Unit tests
- Service-level tests
- Integration tests
- API tests
- Authorization tests
- Negative test cases
- Concurrency tests where relevant

---

# 11\. Testing & Quality Gates

A module should not be considered complete merely because its API works.

It must pass the following quality gates.

| Gate | Requirement |
| --- | --- |
| Type Safety | No unresolved TypeScript errors |
| Schema | Migrations execute successfully |
| Unit Tests | Core business logic covered |
| Integration Tests | Database and external dependencies tested |
| Authorization | Role and ownership tests pass |
| Validation | Invalid requests rejected |
| Concurrency | Critical duplicate operations prevented |
| Idempotency | Repeated requests handled safely |
| Audit | Sensitive actions recorded |
| Documentation | API and module behavior documented |
| Observability | Errors and critical operations measurable |

Financial modules require additional reconciliation and failure-recovery tests.

Dispatch requires concurrent assignment and stale-state tests.

Eligibility requires document-expiry, association, assignment, and status-change tests.

---

# 12\. Recommended API Structure

Use versioned REST APIs.

```
/api/v1/auth
/api/v1/users
/api/v1/customers
/api/v1/operators
/api/v1/fleet-managers
/api/v1/drivers
/api/v1/driver-documents
/api/v1/vehicles
/api/v1/driver-operator-associations
/api/v1/driver-vehicle-assignments
/api/v1/driver-eligibility
/api/v1/locations
/api/v1/availability
/api/v1/rides
/api/v1/dispatch
/api/v1/pricing
/api/v1/payments
/api/v1/wallets
/api/v1/refunds
/api/v1/earnings
/api/v1/payouts
/api/v1/operator-revenue
/api/v1/settlements
/api/v1/notifications
/api/v1/ratings
/api/v1/support
/api/v1/promotions
/api/v1/admin
/api/v1/reports
/api/v1/privacy
/api/v1/integrations
```

Internal services should communicate through module contracts rather than making unnecessary HTTP requests to other modules inside the same application.

---

# 13\. Suggested Project Structure

```
src/
├── app/
│   ├── app.module.ts
│   └── bootstrap.ts
│
├── common/
│   ├── decorators/
│   ├── guards/
│   ├── interceptors/
│   ├── filters/
│   ├── validators/
│   ├── exceptions/
│   └── utils/
│
├── config/
│
├── infrastructure/
│   ├── database/
│   ├── redis/
│   ├── storage/
│   ├── queues/
│   ├── socket/
│   ├── logging/
│   └── monitoring/
│
├── modules/
│   ├── auth/
│   ├── users/
│   ├── permissions/
│   ├── operators/
│   ├── fleet-managers/
│   ├── drivers/
│   ├── driver-documents/
│   ├── vehicles/
│   ├── customers/
│   ├── driver-associations/
│   ├── driver-assignments/
│   ├── driver-eligibility/
│   ├── locations/
│   ├── availability/
│   ├── rides/
│   ├── dispatch/
│   ├── pricing/
│   ├── payments/
│   ├── wallets/
│   ├── refunds/
│   ├── earnings/
│   ├── payouts/
│   ├── operator-revenue/
│   ├── settlements/
│   ├── notifications/
│   ├── ratings/
│   ├── support/
│   ├── promotions/
│   ├── admin/
│   ├── analytics/
│   ├── privacy/
│   └── integrations/
│
├── jobs/
│   ├── workers/
│   ├── processors/
│   └── schedulers/
│
├── events/
│   ├── publishers/
│   ├── subscribers/
│   └── outbox/
│
├── prisma/
│   ├── schema.prisma
│   └── migrations/
│
└── tests/
```

The exact structure should follow the selected framework and repository conventions.

---

# 14\. Release Strategy

## Release 1 — Core MVP

Focus on the minimum operational ride-sharing journey.

**Included:**

- Authentication and authorization
- Customer management
- Operator management
- Driver registration
- Driver documents
- Vehicle management
- Driver eligibility
- Driver availability
- Location tracking
- Ride request
- Dispatch
- Ride lifecycle
- Basic pricing
- Payment integration
- Wallet and ledger (Part 18, ADR-007)
- Cancellation and refund (Part 21, ADR-007)
- Read-only configuration provider with seeded values (ADR-012)
- Admin audit log, permission registry and approval gate (Part 24 (Admin) §1.5, ADR-011)
- Core notifications
- Admin monitoring

**Goal:** A Customer can request a ride, an eligible Driver can accept it, the ride can be completed, and payment can be processed reliably.

## Release 2 — Financial & Operational Completion

**Included:**

- Driver earnings
- Driver payout
- Operator revenue
- Operator settlement
- Support and disputes
- Ratings and reviews
- Advanced notification workflows
- Operational reporting

Refund management and the wallet and ledger moved to Release 1 (ADR-007). Driver earnings, payouts, Operator revenue and settlement consume the Release 1 events and ledger.

**Goal:** Complete the financial and operational lifecycle of the platform.

## Release 3 — Advanced Platform Capabilities

**Included:**

- Promotions and referral campaigns
- Advanced analytics
- Advanced dispatch ranking
- Enhanced admin controls
- Additional provider integrations
- Advanced monitoring
- Performance optimization
- Infrastructure scaling

**Goal:** Improve platform efficiency, business intelligence, and scalability.

---

# 15\. Pending Business, Legal & Technical Decisions

The following decisions must not be silently assumed during implementation.

## Business Decisions

1. Can one Fleet Manager manage multiple Operators?
2. Can a Driver have multiple active Operator associations?
3. Who is responsible for paying Drivers: Platform or Operator?
4. What is the Operator commission structure?
5. What is the platform revenue model?
6. What are the settlement periods?
7. Are Customer wallet top-ups supported?
8. Are cash payments supported? **Decided: no.** The platform is prepaid-only.
9. Are promo discounts funded by the Platform, Operator, or both?
10. What are the cancellation and no-show policies?
11. What is the approved fare calculation formula?
12. What is the Driver ranking policy in dispatch?

## Portugal Legal & Accounting Decisions

1. Confirm the applicable TVDE licensing requirements.
2. Confirm the Operator's legal responsibilities.
3. Confirm Driver and Vehicle documentation requirements.
4. Confirm the contractual relationship between Platform, Operator, and Driver.
5. Confirm payment and invoice ownership.
6. Confirm VAT treatment for each revenue stream.
7. Confirm the accounting treatment of wallet and ledger balances.
8. Confirm the legal basis and retention periods for personal and location data.
9. Confirm applicable consumer cancellation and refund obligations.
10. Confirm whether any official IMT integration is available and authorized.

These matters require review by appropriately qualified Portuguese legal and accounting professionals.

## Technical Decisions

1. NestJS or Express.js?
2. REST only or REST plus selected internal event interfaces?
3. Which payment gateway and which gateway capabilities are confirmed?
4. Which Maps provider will be used?
5. Which SMS and push providers will be selected?
6. Which storage provider will be used?
7. What are the expected concurrent Drivers and Customers?
8. What are the required uptime, RTO, and RPO targets?
9. What are the expected location update frequency and retention rules?

---

# 16\. Final Development Guidelines

The development team should follow these rules throughout implementation:

1. Build the system module by module.
2. Finalize dependencies before starting a module.
3. Do not mix unrelated domain logic.
4. Keep business rules inside the responsible module.
5. Avoid direct database manipulation from unrelated modules.
6. Use database transactions for critical operations.
7. Use events and an Outbox pattern for reliable asynchronous workflows.
8. Keep financial records immutable and auditable.
9. Treat Redis as a supporting infrastructure, not the final source of truth for critical business decisions.
10. Implement authorization at both role and resource levels.
11. Write tests alongside implementation.
12. Do not implement unconfirmed legal or commercial assumptions as fixed business rules.
13. Keep API documentation updated.
14. Use database migrations for every schema change.
15. Review security and GDPR implications during each module's development.
16. Keep the system modular so individual modules can be extracted into services later if justified by scale or operational needs.

---

# 17\. Definition of Project Completion

The backend can be considered production-ready when:

- All six User roles operate correctly.
- Operators can manage their Drivers and Vehicles.
- Fleet Managers have controlled, Operator-scoped access.
- Driver registration and verification workflows work.
- Driver eligibility is centrally calculated.
- Ride matching and dispatch prevent conflicting assignments.
- Real-time tracking works securely.
- Ride lifecycle is reliable.
- Fare calculation is reproducible.
- Payments and refunds are idempotent and reconciled.
- Wallet and financial records are auditable.
- Driver earnings and Operator settlements follow approved commercial policies.
- Notifications, support, and ratings work.
- Admin operations are permission-controlled and audited.
- Reporting uses authoritative data.
- GDPR and security requirements have been reviewed and implemented as applicable.
- Background jobs are monitored and recoverable.
- Database backups and disaster recovery are tested.
- Critical unit, integration, authorization, concurrency, and end-to-end tests pass.
- Production monitoring and alerting are operational.

---

# Conclusion

This roadmap provides a dependency-aware implementation strategy for the complete Portugal TVDE Ride-Sharing Backend.

The recommended approach is to begin with a secure Modular Monolith, establish the six-role and Operator-centric architecture, complete Driver and Vehicle management, and then build the Ride, Dispatch, Pricing, and Payment lifecycle.

Financial settlement, advanced operations, analytics, and additional integrations should follow on top of stable core foundations.

The architecture must prioritize correctness, security, traceability, and maintainability over premature complexity. Microservices should only be considered when real scaling or organizational requirements justify the additional operational overhead.