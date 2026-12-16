# 00A – Master Development Checklist

**Project:** Portugal TVDE Ride-Sharing Platform  
**Architecture:** Modular Monolith  
**Stack:** Node.js, TypeScript, PostgreSQL, Prisma, Redis, [Socket.IO](http://Socket.IO), BullMQ

**Status Legend:**

- ⬜ Not Started
- 🟡 In Progress
- ✅ Completed
- ⛔ Blocked

---

# Phase 0 — Project Foundation

**Priority: P0**

## Project Setup

- Initialize backend repository
- Configure TypeScript
- Configure package manager
- Configure environment variables
- Configure development and production environments
- Establish project folder structure
- Configure ESLint and Prettier
- Configure Git workflow

## Infrastructure

- Configure PostgreSQL
- Configure Prisma ORM
- Configure Redis
- Configure Docker
- Configure database migrations
- Configure centralized logging
- Configure global error handling
- Configure request validation
- Configure API response structure
- Configure API versioning
- Create health-check endpoint

## Testing & Deployment

- Configure testing framework
- Configure unit testing
- Configure integration testing
- Configure CI/CD pipeline
- Configure automated test execution
- Prepare deployment configuration

**Phase Completion:** \[ \] All foundation tasks completed

---

# Phase 1 — Authentication & User Management (Part 23)

**Priority: P0**

## User Management

- Create User model
- Implement user registration
- Implement user login
- Implement logout
- Implement profile management
- Implement account activation/deactivation
- Implement account suspension

## Authentication

- Implement password hashing
- Implement JWT access token
- Implement refresh token
- Implement refresh token rotation
- Implement password reset
- Implement email verification
- Implement phone verification
- Implement session management

## Role & Permission Management

- Define six primary User roles
- CUSTOMER
- DRIVER
- TVDE_OPERATOR
- FLEET_MANAGER
- ADMIN
- SUPER_ADMIN
- Implement RBAC
- Implement permission guards
- Implement resource-level authorization
- Implement role-based API access tests

**Phase Completion:** \[ \] All authentication and authorization tasks completed

---

# Phase 2 — Operator & Fleet Manager Management

**Priority: P0**

## Operator Management

- Create Operator model
- Link TVDE_OPERATOR User with Operator
- Implement Operator registration
- Implement Operator profile management
- Implement company information management
- Implement licence information management
- Implement Operator document upload
- Implement Operator verification
- Implement Operator approval workflow
- Implement Operator suspension
- Implement Operator audit history

## Fleet Manager Management

- Create OperatorMember model
- Implement Fleet Manager appointment
- Implement Fleet Manager invitation
- Implement Fleet Manager acceptance
- Implement permission assignment
- Implement membership activation/deactivation
- Implement Fleet Manager removal
- Implement Operator-scoped access
- Prevent unauthorized cross-Operator access
- Prevent Fleet Manager self-approval of Operator licence

**Phase Completion:** \[ \] Operator and Fleet Manager management completed

---

# Phase 3 — Driver Management

**Priority: P0**

## Driver Registration

- Create Driver model
- Implement Driver self-registration
- Implement Operator-initiated registration
- Implement Fleet Manager-initiated registration
- Implement Driver profile management
- Implement Driver account status (specified in Part 4 addendum §4A, ADR-009)
- Implement Admin approval of registration completion (`REGISTRATION_SUBMITTED` to `REGISTRATION_COMPLETED`, ADR-008)
- Implement Driver verification workflow

## Driver Documents

- Create DriverDocument model
- Create DriverDocumentVersion model
- Implement document upload
- Implement document replacement/versioning
- Implement document verification
- Implement document rejection
- Implement document expiry tracking
- Implement document expiry notifications

## Driver-Operator Association

- Create DriverOperatorAssociation model
- Implement association request
- Implement Driver consent
- Implement Operator approval
- Implement association activation
- Implement association suspension
- Implement association termination
- Maintain association history

**Phase Completion:** \[ \] Driver registration and association completed

---

# Phase 4 — Vehicle Management

**Priority: P0**

## Vehicle Management

- Create Vehicle model
- Implement Vehicle registration
- Implement Vehicle profile management
- Implement Vehicle approval
- Implement Vehicle status management
- Implement Operator ownership relationship

## Vehicle Documents

- Create VehicleDocument model
- Create VehicleDocumentVersion model
- Implement Vehicle document upload
- Implement document verification
- Implement document expiry tracking
- Implement expiry notifications

## Driver-Vehicle Assignment

- Create DriverVehicleAssignment model
- Implement Driver assignment
- Implement assignment approval if required
- Implement assignment termination
- Prevent conflicting assignments
- Maintain assignment history

**Phase Completion:** \[ \] Vehicle management completed

---

# Phase 5 — Driver Eligibility Management

**Priority: P0**

- Define Driver eligibility rules
- Implement centralized eligibility service
- Check Driver account status (through `DriverAccountReader`, ADR-009)
- Check Driver document validity
- Check Driver-Operator association
- Check Operator status
- Check Vehicle assignment
- Check Vehicle document validity
- Implement eligibility reason codes
- Implement eligibility history
- Implement automatic eligibility recalculation
- Implement eligibility change events
- Integrate eligibility with Driver availability
- Integrate eligibility with Dispatch
- Prevent ineligible Drivers from receiving new ride requests
- Handle active rides separately from new dispatch eligibility

**Phase Completion:** \[ \] Eligibility system completed and tested

---

# Phase 6 — Customer Management (Part 26)

**Priority: P0**

- Create Customer model
- Implement Customer registration
- Implement Customer profile management
- Implement Customer verification
- Implement saved addresses
- Implement emergency contacts
- Implement Customer preferences
- Implement Customer account status
- Implement Customer ride history
- Implement Customer deactivation
- Implement privacy and deletion workflow

**Phase Completion:** \[ \] Customer management completed

---

# Phase 7 — Location Tracking & Driver Availability

**Priority: P0**

## Location Tracking

- Implement Driver GPS update API
- Configure Redis GEO
- Implement Driver location storage
- Implement [Socket.IO](http://Socket.IO)
- Implement real-time location broadcasting
- Implement Customer live tracking
- Implement Operator/Fleet Manager location access
- Implement location history policy
- Implement stale location cleanup
- Implement location privacy controls

## Driver Availability

- Implement Online/Offline status
- Implement availability status
- Prevent ineligible Drivers from going available
- Implement active ride availability restrictions
- Implement Redis availability index
- Implement availability synchronization

**Phase Completion:** \[ \] Location and availability completed

---

# Phase 8 — Ride Management

**Priority: P0**

**Dependency (ADR-010):** the pricing configuration and fare quote items of Phase 10 must exist before Ride creation. The final fare calculation runs after `ride.completed`.

**Cancellation (ADR-015):** no Customer or Driver cancellation once a Ride is `IN_PROGRESS`. An exceptional Admin force-cancel or force-complete goes through Maker-Checker.

- Create Ride model
- Implement ride request
- Implement pickup location
- Implement destination location
- Implement ride status management
- Implement ride status history
- Implement ride cancellation
- Implement Driver arrival
- Implement ride start
- Implement ride completion
- Implement no-driver-found handling
- Implement ride history
- Validate all ride status transitions
- Implement ride lifecycle tests

**Phase Completion:** \[ \] Ride management completed

---

# Phase 9 — Ride Matching & Dispatch

**Priority: P0**

**Prerequisite (ADR-012):** the read-only `ConfigProvider` with seeded values must exist before this phase.

- Implement DispatchSession model
- Implement DispatchAttempt model
- Implement Driver candidate discovery
- Implement distance-based filtering
- Implement eligibility validation
- Implement Driver ranking
- Implement Driver offer system
- Implement Driver accept/reject
- Implement assignment reservation
- Prevent double assignment
- Implement dispatch timeout
- Implement Driver reassignment
- Implement no-driver-found workflow
- Implement dispatch retry rules
- Implement stale-state validation
- Test concurrent ride assignment

**Phase Completion:** \[ \] Dispatch system completed

---

# Phase 10 — Fare Calculation & Pricing

**Priority: P0**

- Create PricingConfig model
- Implement base fare
- Implement distance fare
- Implement time fare
- Implement minimum fare
- Implement waiting charge
- Implement additional charges
- Implement fare estimation
- Implement FareQuote
- Implement final fare calculation
- Save immutable fare snapshot
- Implement pricing configuration management
- Test rounding and calculation accuracy

**Phase Completion:** \[ \] Pricing system completed

---

# Phase 11 — Payment Management

**Priority: P0**

- Create Payment model
- Create PaymentAttempt model
- Select and verify payment gateway
- Implement payment initialization
- Implement payment authorization if supported
- Implement payment capture if supported
- Implement payment status management
- Implement payment webhook
- Verify webhook authenticity
- Implement webhook idempotency
- Implement payment reconciliation
- Implement payment failure handling
- Implement saved payment methods if supported
- Implement payment history
- Test duplicate payment prevention
- Test uncertain payment outcomes

**Phase Completion:** \[ \] Payment system completed

---

# Phase 12 — Wallet & Refund Management

**Priority: P0 (Release 1, ADR-007)**

Part 18 owns the single ledger and chart of accounts (ADR-013). Refund ownership is split between Part 21 (decision) and Part 17 (gateway execution), with a status mapping (ADR-003).

## Wallet & Ledger

- Create Wallet model
- Design LedgerAccount
- Design LedgerTransaction
- Design LedgerEntry
- Implement wallet balance
- Implement immutable ledger entries
- Implement wallet transaction history
- Implement wallet reconciliation
- Implement wallet adjustment workflow
- Confirm whether Customer wallet top-up is required

## Refund

- Create Refund model
- Implement refund eligibility
- Implement full refund
- Implement partial refund
- Implement gateway refund
- Implement wallet refund
- Implement refund approval
- Implement refund reconciliation
- Implement refund history

**Phase Completion:** \[ \] Wallet and refund systems completed

---

# Phase 13 — Driver Earnings & Payout

**Priority: P1 (Release 2, event consumer, ADR-007)**

- Create DriverEarning model
- Define Driver earning policy
- Implement completed ride earning calculation
- Implement earning history
- Implement payable balance
- Implement payout request
- Implement payout approval
- Implement payout processing
- Implement payout failure handling
- Implement payout reconciliation
- Implement Driver earning statement
- Confirm who is responsible for paying Drivers

**Phase Completion:** \[ \] Driver earnings and payout completed

---

# Phase 14 — Operator Revenue & Settlement

**Priority: P1**

- Define Operator commercial agreement
- Define revenue calculation policy
- Create OperatorRevenue model
- Create OperatorSettlement model
- Implement Operator revenue calculation
- Implement settlement cycle
- Implement settlement approval
- Implement settlement processing
- Implement failed settlement handling
- Implement settlement reconciliation
- Implement Operator financial statement
- Confirm VAT and accounting treatment

**Phase Completion:** \[ \] Operator financial management completed

---

# Phase 15 — Notification Management (Part 28)

**Priority: P1**

- Create Notification model
- Implement notification service
- Implement in-app notifications
- Implement push notifications
- Implement email notifications
- Implement SMS notifications
- Implement [Socket.IO](http://Socket.IO) events
- Implement notification templates
- Implement notification preferences
- Implement delivery status
- Implement retry mechanism
- Implement failed notification handling
- Implement transactional notifications
- Implement promotional consent/preferences

**Phase Completion:** \[ \] Notification system completed

---

# Phase 16 — Rating & Review Management (Part 30)

**Priority: P1**

- Create Rating model
- Implement Customer-to-Driver rating
- Implement Driver-to-Customer rating
- Implement review submission
- Implement rating calculation
- Implement rating history
- Implement review moderation
- Implement abuse prevention
- Restrict rating to eligible ride participants
- Integrate approved rating policy with dispatch

**Phase Completion:** \[ \] Rating system completed

---

# Phase 17 — Support & Dispute Management (Part 31)

**Priority: P1**

- Create SupportTicket model
- Implement ticket creation
- Implement ticket categories
- Implement ticket priority
- Implement ticket assignment
- Implement public messages
- Implement internal notes
- Implement evidence attachments
- Implement Ride dispute
- Implement Payment dispute
- Implement Refund dispute
- Implement Driver/Operator dispute
- Implement escalation workflow
- Implement resolution and reopening

**Phase Completion:** \[ \] Support system completed

---

# Phase 18 — Promo Code & Discount Management (Part 29)

**Priority: P1**

- Create PromoCode model
- Implement campaign management
- Implement percentage discount
- Implement fixed discount
- Implement eligibility rules
- Implement usage limits
- Implement redemption
- Implement discount reservation
- Implement discount release
- Implement discount funding allocation
- Integrate with fare calculation
- Integrate with payment
- Implement promotion reporting

**Phase Completion:** \[ \] Promotion system completed

---

# Phase 19 — Admin & Super Admin Management (Part 24)

**Priority: P0 / P1** (split defined in Part 24 (Admin) §1.5, ADR-011). P0: audit log, permission registry, admin provisioning, and the approval gate before financial go-live. Everything else is P1.

- Implement Admin dashboard
- Implement Super Admin controls
- Implement granular permissions
- Implement Admin account management
- Implement Customer management
- Implement Driver management
- Implement Operator management
- Implement Fleet Manager management
- Implement Vehicle monitoring
- Implement Ride monitoring
- Implement Dispatch monitoring
- Implement document verification dashboard
- Implement payment monitoring
- Implement refund monitoring
- Implement payout monitoring
- Implement settlement monitoring
- Implement platform configuration
- Implement audit logs
- Implement sensitive action approval workflows

**Phase Completion:** \[ \] Admin system completed

---

# Phase 20 — Reporting & Analytics (Part 32)

**Priority: P1**

- Implement platform dashboard metrics
- Implement Customer reports
- Implement Driver reports
- Implement Operator reports
- Implement Fleet reports
- Implement Ride reports
- Implement Dispatch reports
- Implement Payment reports
- Implement Refund reports
- Implement Driver earning reports
- Implement Payout reports
- Implement Operator settlement reports
- Implement Revenue reports
- Implement Support reports
- Implement CSV/Excel export
- Implement report access control
- Implement asynchronous report generation

**Phase Completion:** \[ \] Reporting system completed

---

# Phase 21 — External API Integrations (Part 34)

**Priority: P0 / P1**

- Design provider adapter architecture
- Integrate Maps provider
- Integrate Payment gateway
- Integrate Email provider
- Integrate SMS provider
- Integrate Push notification provider
- Integrate File storage provider
- Evaluate identity/document verification providers
- Evaluate IMT integration availability
- Implement provider error normalization
- Implement retry policies
- Implement timeout handling
- Implement circuit breaker where needed
- Implement provider monitoring

**Phase Completion:** \[ \] Required external integrations completed

---

# Phase 22 — Background Jobs & Scheduler (Part 33)

**Priority: P0 / P1**

- Configure BullMQ
- Configure Redis queues
- Implement worker architecture
- Implement job retry policy
- Implement job idempotency
- Implement failed job handling
- Implement dead-letter queue
- Implement document expiry jobs
- Implement eligibility recalculation jobs
- Implement dispatch timeout jobs
- Implement reservation expiry jobs
- Implement payment reconciliation jobs
- Implement refund reconciliation jobs
- Implement payout processing jobs
- Implement settlement processing jobs
- Implement notification retry jobs
- Implement analytics aggregation jobs
- Implement job monitoring

**Phase Completion:** \[ \] Background processing completed

---

# Phase 23 — Security, GDPR & Production Readiness (Part 27)

**Priority: P0**

## Security

- Implement rate limiting
- Implement brute-force protection
- Implement MFA for privileged accounts
- Secure token handling
- Implement resource-level authorization
- Implement secure file access
- Implement encryption requirements
- Secure secrets and environment variables
- Review sensitive data in logs
- Perform security testing

## GDPR

- Identify personal data categories
- Define processing purposes and legal basis
- Implement privacy request workflow
- Implement data export workflow
- Implement deletion/restriction workflow
- Define retention policies
- Protect Driver location data
- Review data access and audit logs
- Review data breach handling

## Production

- Configure production environment
- Configure database backup
- Test database restoration
- Configure monitoring
- Configure error tracking
- Configure alerting
- Perform load testing
- Perform concurrency testing
- Test disaster recovery
- Review deployment rollback process
- Complete production readiness review

**Phase Completion:** \[ \] Production readiness approved

---

# Final Release Checklist

## Release 1 — Core MVP

- Authentication
- User roles and permissions
- Operator management
- Fleet Manager management
- Driver management
- Driver documents
- Vehicle management
- Driver eligibility
- Customer management
- Location tracking
- Driver availability
- Ride management
- Matching and dispatch
- Fare calculation
- Payment integration
- Wallet and ledger (ADR-007)
- Cancellation and refund (ADR-007)
- Read-only configuration provider with seeded values (ADR-012)
- Admin audit log, permission registry and approval gate (ADR-011)
- Core notifications
- Admin monitoring

## Release 2 — Financial & Operational Completion

- Driver earnings
- Driver payout
- Operator revenue
- Operator settlement
- Rating and review
- Support and disputes
- Advanced notifications
- Operational reporting

## Release 3 — Advanced Capabilities

- Promo and discount management
- Advanced analytics
- Advanced dispatch ranking
- Advanced Admin controls
- Additional integrations
- Performance optimization
- Infrastructure scaling

---

# Important Project Rules

- Every module must have a clear owner.
- Every module must have API documentation.
- Every module must have unit and integration tests.
- Every sensitive endpoint must have authorization tests.
- Every critical financial operation must be idempotent.
- Every database change must use migrations.
- Every sensitive administrative action must be audited.
- Every module must follow GDPR and security requirements.
- No unconfirmed legal or accounting assumptions should be hardcoded.
- A phase should not be marked complete until its acceptance criteria pass.

**Project Completion:** \[ \] All required release milestones approved.