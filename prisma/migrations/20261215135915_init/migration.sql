-- CreateEnum
CREATE TYPE "DriverOperatorAssociationStatus" AS ENUM ('PENDING', 'INVITED', 'PENDING_ACCEPTANCE', 'PENDING_REVIEW', 'ACTIVE', 'SUSPENDED', 'REJECTED', 'TERMINATION_REQUESTED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "AssociationInitiator" AS ENUM ('DRIVER', 'OPERATOR');

-- CreateEnum
CREATE TYPE "AssociationParty" AS ENUM ('DRIVER', 'OPERATOR');

-- CreateEnum
CREATE TYPE "AssociationContractType" AS ENUM ('EMPLOYMENT', 'SERVICE_PROVISION', 'PARTNERSHIP', 'OTHER');

-- CreateEnum
CREATE TYPE "AssociationContractStatus" AS ENUM ('NOT_PROVIDED', 'DRAFT', 'PENDING_SIGNATURE', 'SIGNED', 'ACTIVE', 'EXPIRED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "AssociationHistoryAction" AS ENUM ('REQUESTED', 'INVITED', 'NOTIFICATION_SENT', 'ACCEPTED', 'REJECTED', 'OPERATOR_APPROVED', 'CONFIRMED', 'CONTRACT_UPDATED', 'SUSPENDED', 'REINSTATED', 'TERMINATION_REQUESTED', 'TERMINATION_CONFIRMED', 'TERMINATION_DECLINED', 'TERMINATED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "DriverVehicleAssignmentStatus" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED', 'TERMINATED', 'REPLACED');

-- CreateEnum
CREATE TYPE "DriverVehicleAssignmentAction" AS ENUM ('CREATED', 'REPLACED', 'SUSPENDED', 'REACTIVATED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "ContractAcceptanceParty" AS ENUM ('DRIVER', 'OPERATOR');

-- CreateEnum
CREATE TYPE "AssociationEventType" AS ENUM ('REQUESTED', 'CONTRACT_ASSIGNED', 'DRIVER_CONTRACT_ACCEPTED', 'OPERATOR_CONTRACT_ACCEPTED', 'ACTIVATED', 'SUSPENDED', 'REINSTATED', 'REJECTED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "Gender" AS ENUM ('MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY');

-- CreateEnum
CREATE TYPE "ZoneType" AS ENUM ('RESTRICTED', 'SURCHARGE');

-- CreateEnum
CREATE TYPE "DriverDocumentType" AS ENUM ('DRIVING_LICENCE', 'IDENTITY_DOCUMENT', 'DRIVER_SELFIE', 'PROOF_OF_ADDRESS', 'TAX_ID', 'GROUP_2', 'CMTVDE');

-- CreateEnum
CREATE TYPE "DriverDocumentFileRole" AS ENUM ('FRONT', 'BACK', 'SINGLE');

-- CreateEnum
CREATE TYPE "DriverRegistrationMethod" AS ENUM ('SELF', 'OPERATOR_INVITED');

-- CreateEnum
CREATE TYPE "DriverRegistrationStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DriverInvitationContactType" AS ENUM ('EMAIL');

-- CreateEnum
CREATE TYPE "DriverInvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED');

-- CreateEnum
CREATE TYPE "KycStatus" AS ENUM ('NOT_SUBMITTED', 'PENDING_DOCS', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "VehicleApprovalStatus" AS ENUM ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'EXPIRED', 'SUSPENDED', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED', 'TEMPORARILY_BLOCKED');

-- CreateEnum
CREATE TYPE "ComplianceCheckStatus" AS ENUM ('NOT_REQUIRED', 'PENDING', 'VALID', 'EXPIRED', 'REJECTED');

-- CreateEnum
CREATE TYPE "EligibilityTrigger" AS ENUM ('AVAILABILITY_REQUEST', 'DISPATCH_DISCOVERY', 'SCHEDULED_DISPATCH', 'RIDE_ACCEPTANCE', 'RIDE_CLOSED', 'MANUAL_CHECK', 'KYC_REVIEW', 'DOCUMENT_REVIEW', 'ASSOCIATION_CHANGE', 'OPERATOR_CHANGE', 'VEHICLE_CHANGE', 'ASSIGNMENT_CHANGE', 'OVERRIDE_CHANGE', 'USER_STATUS_CHANGE', 'REGISTRATION_CHANGE', 'CONTRACT_CHANGE', 'DISPATCH_CHECK', 'EXPIRY_SWEEP');

-- CreateEnum
CREATE TYPE "DriverEligibilityStatus" AS ENUM ('NOT_ELIGIBLE', 'ELIGIBILITY_REVIEW', 'ELIGIBLE', 'TEMPORARILY_BLOCKED');

-- CreateEnum
CREATE TYPE "DriverEligibilityOverrideKind" AS ENUM ('BLOCK', 'EXEMPTION');

-- CreateEnum
CREATE TYPE "DriverEligibilityOverrideStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "DriverEligibilityAuditAction" AS ENUM ('RECHECKED', 'OVERRIDE_CREATED', 'OVERRIDE_REVOKED', 'OVERRIDE_EXPIRED', 'STATUS_CHANGED', 'DISPATCH_RESTRICTED', 'REDIS_INVALIDATED', 'PRE_DISPATCH_REJECTED', 'ELIGIBILITY_RESTORED', 'COMPLIANCE_VERIFIED');

-- CreateEnum
CREATE TYPE "ExpiryReminderSourceType" AS ENUM ('DRIVER_DOCUMENT', 'OPERATOR_DOCUMENT', 'OPERATOR_LICENCE');

-- CreateEnum
CREATE TYPE "ExpiryReminderDocumentKind" AS ENUM ('DRIVING_LICENCE', 'REPRESENTATIVE_ID_FRONT', 'REPRESENTATIVE_ID_BACK', 'PROOF_OF_REGISTERED_ADDRESS', 'COMPANY_REGISTRATION_CERTIFICATE', 'IBAN_PROOF', 'IMT_LICENCE');

-- CreateEnum
CREATE TYPE "ExpiryReminderRecipientReason" AS ENUM ('DRIVER_SELF', 'OPERATOR_OWNER', 'FLEET_MANAGER');

-- CreateEnum
CREATE TYPE "ExpiryReminderChannel" AS ENUM ('PUSH', 'EMAIL');

-- CreateEnum
CREATE TYPE "ExpiryReminderDeliveryStatus" AS ENUM ('PENDING', 'SENDING', 'RETRY_WAIT', 'SENT', 'SKIPPED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "OperatorMemberStatus" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED', 'REMOVED');

-- CreateEnum
CREATE TYPE "FleetManagerPermission" AS ENUM ('DRIVER_VIEW', 'DRIVER_INVITE', 'ASSOCIATION_REVIEW', 'ASSOCIATION_SUSPEND', 'ASSOCIATION_REINSTATE', 'ASSOCIATION_TERMINATE', 'ASSOCIATION_TERMINATION_CONFIRM', 'ASSOCIATION_MANAGE', 'CONTRACT_UPLOAD', 'CONTRACT_ACCEPT', 'VEHICLE_VIEW', 'VEHICLE_CREATE', 'VEHICLE_UPDATE', 'VEHICLE_DOCUMENT_MANAGE', 'VEHICLE_SUSPEND', 'VEHICLE_DEACTIVATE', 'ASSIGNMENT_VIEW', 'ASSIGNMENT_CREATE', 'ASSIGNMENT_UPDATE', 'ASSIGNMENT_SUSPEND', 'ASSIGNMENT_REACTIVATE', 'ASSIGNMENT_TERMINATE');

-- CreateEnum
CREATE TYPE "OperatorMemberPermission" AS ENUM ('DRIVER_INVITE', 'ASSOCIATION_MANAGE', 'CONTRACT_UPLOAD', 'CONTRACT_ACCEPT');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('RIDE_REQUEST', 'RIDE_ACCEPTED', 'RIDE_COMPLETED', 'RIDE_CANCELLED', 'RIDE_UPDATE', 'PAYMENT', 'PROMO', 'SYSTEM', 'SECURITY');

-- CreateEnum
CREATE TYPE "DiscountType" AS ENUM ('FLAT', 'PERCENTAGE');

-- CreateEnum
CREATE TYPE "ReferralStatus" AS ENUM ('PENDING', 'QUALIFIED', 'REWARDED', 'EXPIRED', 'VOIDED', 'LEGACY_NO_REWARD');

-- CreateEnum
CREATE TYPE "ReferralAdminAction" AS ENUM ('CONFIG_UPDATED', 'REFERRAL_VOIDED', 'CUSTOM_CODE_SET', 'CUSTOM_CODE_CLEARED');

-- CreateEnum
CREATE TYPE "RideStatus" AS ENUM ('SCHEDULED', 'REQUESTED', 'SEARCHING', 'DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_DRIVER_FOUND', 'EXPIRED', 'ACCEPTED', 'EMERGENCY');

-- CreateEnum
CREATE TYPE "RideActionSource" AS ENUM ('CUSTOMER_APP', 'DRIVER_APP', 'ADMIN_API', 'DISPATCH', 'SCHEDULER', 'SYSTEM', 'API');

-- CreateEnum
CREATE TYPE "RideAssignmentStatus" AS ENUM ('OFFERED', 'ACCEPTED', 'ACTIVE', 'REASSIGNED', 'RELEASED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "RideEventType" AS ENUM ('RIDE_REQUESTED', 'RIDE_SEARCH_STARTED', 'RIDE_DRIVER_ASSIGNED', 'RIDE_DRIVER_REASSIGNED', 'RIDE_DRIVER_ARRIVING', 'RIDE_DRIVER_ARRIVED', 'RIDE_STARTED', 'RIDE_COMPLETED', 'RIDE_CANCELLED', 'RIDE_NO_DRIVER_FOUND', 'RIDE_EXPIRED');

-- CreateEnum
CREATE TYPE "RideEventStatus" AS ENUM ('PENDING', 'PUBLISHED', 'FAILED');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'CARD', 'WALLET');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "RideStopStatus" AS ENUM ('PENDING', 'ARRIVED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "RideOfferStatus" AS ENUM ('ACTIVE', 'ACCEPTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "TicketType" AS ENUM ('SAFETY', 'COMPLAINT', 'LOST_ITEM', 'GENERAL');

-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED');

-- CreateEnum
CREATE TYPE "TicketPriority" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "AlertInitiatorRole" AS ENUM ('CUSTOMER', 'DRIVER');

-- CreateEnum
CREATE TYPE "EmergencyAlertStatus" AS ENUM ('ACTIVE', 'RESOLVED', 'FALSE_ALARM');

-- CreateEnum
CREATE TYPE "OperatorStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "OperatorDocumentType" AS ENUM ('COMPANY_REGISTRATION_CERTIFICATE', 'NIF_CERTIFICATE', 'IMT_LICENCE_CERTIFICATE', 'PROOF_OF_REGISTERED_ADDRESS', 'REPRESENTATIVE_AUTHORITY', 'REPRESENTATIVE_ID_FRONT', 'REPRESENTATIVE_ID_BACK', 'IBAN_PROOF', 'OPERATOR_LIABILITY_INSURANCE', 'OTHER');

-- CreateEnum
CREATE TYPE "DocumentVerificationStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED', 'EXPIRED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "OperatorSignerType" AS ENUM ('MYSELF', 'AUTHORIZED_REPRESENTATIVE');

-- CreateEnum
CREATE TYPE "VehicleClass" AS ENUM ('ECONOMY', 'COMFORT', 'PREMIUM');

-- CreateEnum
CREATE TYPE "VehicleType" AS ENUM ('SUV', 'Sedan', 'Hatchback', 'Micro', 'Motorcycle', 'PickupTruck');

-- CreateEnum
CREATE TYPE "VehicleDocumentCategory" AS ENUM ('VEHICLE_REGISTRATION_CERTIFICATE', 'INSURANCE_CERTIFICATE', 'PERIODIC_INSPECTION_CERTIFICATE', 'TVDE_REGISTRATION_EVIDENCE', 'OTHER');

-- CreateEnum
CREATE TYPE "VehicleInspectionType" AS ENUM ('PERIODIC', 'EXTRAORDINARY', 'INITIAL', 'OTHER');

-- CreateEnum
CREATE TYPE "VehicleHistoryAction" AS ENUM ('CREATED', 'UPDATED', 'SUBMITTED', 'RESUBMITTED', 'DOCUMENT_ADDED', 'DOCUMENT_REPLACED', 'DOCUMENT_UNDER_REVIEW', 'DOCUMENT_VERIFIED', 'DOCUMENT_REJECTED', 'DOCUMENT_EXPIRED', 'APPROVED', 'REJECTED', 'SUSPENDED', 'REINSTATED', 'DEACTIVATED', 'REACTIVATED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "OperatorLicenceRenewalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "OperatorAuditAction" AS ENUM ('LICENCE_RENEWAL_SUBMITTED', 'LICENCE_RENEWAL_APPROVED', 'LICENCE_RENEWAL_REJECTED', 'LICENCE_EXPIRY_SET_BY_ADMIN', 'MEMBER_PERMISSIONS_CHANGED');

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('CUSTOMER', 'DRIVER', 'TVDE_OPERATOR', 'FLEET_MANAGER', 'ADMIN', 'SUPER_ADMIN');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'PENDING_VERIFICATION', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "AccessLabel" AS ENUM ('SUPPORT', 'REGIONAL');

-- CreateEnum
CREATE TYPE "AuthProvider" AS ENUM ('CREDENTIALS', 'GOOGLE', 'APPLE', 'FACEBOOK');

-- CreateEnum
CREATE TYPE "SessionRevocationReason" AS ENUM ('ROTATED', 'LOGGED_OUT', 'REVOKED');

-- CreateEnum
CREATE TYPE "PreferredLanguage" AS ENUM ('EN', 'PT');

-- CreateEnum
CREATE TYPE "WalletTransactionType" AS ENUM ('REFERRAL_REWARD', 'ADJUSTMENT');

-- CreateTable
CREATE TABLE "driver_operator_associations" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "tvdeOperatorId" TEXT NOT NULL,
    "status" "DriverOperatorAssociationStatus" NOT NULL DEFAULT 'PENDING_ACCEPTANCE',
    "initiatedBy" "AssociationInitiator" NOT NULL,
    "requestedById" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "driverConsentAt" TIMESTAMP(3),
    "operatorApprovedAt" TIMESTAMP(3),
    "operatorApprovedById" TEXT,
    "activatedAt" TIMESTAMP(3),
    "suspendedAt" TIMESTAMP(3),
    "suspendedById" TEXT,
    "suspensionReason" TEXT,
    "previousStatus" "DriverOperatorAssociationStatus",
    "rejectedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "contractType" "AssociationContractType",
    "contractReference" TEXT,
    "contractStartDate" TIMESTAMP(3),
    "contractEndDate" TIMESTAMP(3),
    "contractDocumentUrl" TEXT,
    "contractStatus" "AssociationContractStatus" NOT NULL DEFAULT 'NOT_PROVIDED',
    "contractSignedAt" TIMESTAMP(3),
    "contractVersion" INTEGER NOT NULL DEFAULT 1,
    "contractRequired" BOOLEAN NOT NULL DEFAULT false,
    "terminationRequestedAt" TIMESTAMP(3),
    "terminationRequestedById" TEXT,
    "terminationRequestedByParty" "AssociationParty",
    "terminationRequestReason" TEXT,
    "terminationConfirmedAt" TIMESTAMP(3),
    "terminationConfirmedById" TEXT,
    "terminationRejectedAt" TIMESTAMP(3),
    "terminationRejectionReason" TEXT,
    "terminatedAt" TIMESTAMP(3),
    "terminatedById" TEXT,
    "terminationReason" TEXT,
    "contractId" TEXT,
    "invitationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_operator_associations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_operator_association_history" (
    "id" TEXT NOT NULL,
    "associationId" TEXT NOT NULL,
    "action" "AssociationHistoryAction" NOT NULL,
    "fromStatus" "DriverOperatorAssociationStatus",
    "toStatus" "DriverOperatorAssociationStatus",
    "actorId" TEXT,
    "actorRole" TEXT,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_operator_association_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_vehicle_assignments" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "tvdeOperatorId" TEXT,
    "status" "DriverVehicleAssignmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "assignedById" TEXT,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedAt" TIMESTAMP(3),
    "notes" TEXT,
    "suspendedAt" TIMESTAMP(3),
    "suspendedById" TEXT,
    "suspensionReason" TEXT,
    "terminatedAt" TIMESTAMP(3),
    "terminatedById" TEXT,
    "terminationReason" TEXT,
    "previousAssignmentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_vehicle_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_vehicle_assignment_history" (
    "id" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "action" "DriverVehicleAssignmentAction" NOT NULL,
    "fromStatus" "DriverVehicleAssignmentStatus",
    "toStatus" "DriverVehicleAssignmentStatus",
    "actorId" TEXT,
    "actorRole" TEXT,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_vehicle_assignment_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_operator_contracts" (
    "id" TEXT NOT NULL,
    "tvdeOperatorId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "fileName" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(127) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "contentSha256" VARCHAR(64) NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_operator_contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_operator_contract_acceptances" (
    "id" TEXT NOT NULL,
    "associationId" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "party" "ContractAcceptanceParty" NOT NULL,
    "acceptedByUserId" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "contractVersionSnapshot" INTEGER NOT NULL,
    "contentSha256Snapshot" VARCHAR(64) NOT NULL,

    CONSTRAINT "driver_operator_contract_acceptances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_operator_association_events" (
    "id" TEXT NOT NULL,
    "associationId" TEXT NOT NULL,
    "eventType" "AssociationEventType" NOT NULL,
    "fromStatus" "DriverOperatorAssociationStatus",
    "toStatus" "DriverOperatorAssociationStatus",
    "actorUserId" TEXT,
    "actorRoleSnapshot" "UserRole",
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_operator_association_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "actorId" TEXT,
    "actorRole" "UserRole",
    "action" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "rideId" TEXT,
    "description" TEXT,
    "before" JSONB,
    "after" JSONB,
    "metadata" JSONB,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pricing_rules" (
    "id" TEXT NOT NULL,
    "vehicleType" "VehicleType" NOT NULL,
    "baseFare" DOUBLE PRECISION NOT NULL,
    "perKmRate" DOUBLE PRECISION NOT NULL,
    "perMinRate" DOUBLE PRECISION NOT NULL,
    "surgeMultiplier" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "adminFeePercentage" DOUBLE PRECISION NOT NULL DEFAULT 20.0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pricing_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "zones" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "polygon" JSONB NOT NULL,
    "type" "ZoneType" NOT NULL,
    "surchargeAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "zones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_document_records" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "type" "DriverDocumentType" NOT NULL,
    "version" INTEGER NOT NULL,
    "isCurrent" BOOLEAN NOT NULL DEFAULT false,
    "status" "DocumentVerificationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "documentNumber" VARCHAR(64),
    "issuedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "uploadedById" TEXT NOT NULL,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "reconciliationRequired" BOOLEAN NOT NULL DEFAULT false,
    "reconciliationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_document_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_document_files" (
    "id" TEXT NOT NULL,
    "documentRecordId" TEXT NOT NULL,
    "role" "DriverDocumentFileRole" NOT NULL,
    "storageKey" VARCHAR(1024),
    "legacyUrl" TEXT,
    "mimeType" VARCHAR(127),
    "sizeBytes" INTEGER,
    "contentSha256" VARCHAR(64),
    "uploadedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_document_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_addresses" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "streetName" VARCHAR(255) NOT NULL,
    "buildingNumber" VARCHAR(32) NOT NULL,
    "addressLine2" VARCHAR(255),
    "postalCode" VARCHAR(16) NOT NULL,
    "city" VARCHAR(120) NOT NULL,
    "municipality" VARCHAR(120),
    "district" VARCHAR(120),
    "countryCode" VARCHAR(2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_registrations" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "method" "DriverRegistrationMethod" NOT NULL,
    "status" "DriverRegistrationStatus" NOT NULL DEFAULT 'DRAFT',
    "initiatedByUserId" TEXT NOT NULL,
    "invitationId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_registrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_invitations" (
    "id" TEXT NOT NULL,
    "tvdeOperatorId" TEXT NOT NULL,
    "invitedById" TEXT NOT NULL,
    "contactType" "DriverInvitationContactType" NOT NULL DEFAULT 'EMAIL',
    "contactValue" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "status" "DriverInvitationStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedUserId" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_profiles" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "licenseNumber" TEXT,
    "licenseExpiresAt" TIMESTAMP(3),
    "totalRides" INTEGER NOT NULL DEFAULT 0,
    "totalReviews" INTEGER NOT NULL DEFAULT 0,
    "averageRating" DOUBLE PRECISION NOT NULL DEFAULT 5.0,
    "kycStatus" "KycStatus" NOT NULL DEFAULT 'NOT_SUBMITTED',
    "previousKycStatus" "KycStatus",
    "isAvailable" BOOLEAN NOT NULL DEFAULT false,
    "resumeOnlineAfterRide" BOOLEAN NOT NULL DEFAULT false,
    "currentLatitude" DOUBLE PRECISION,
    "currentLongitude" DOUBLE PRECISION,
    "dateOfBirth" DATE,
    "nationality" VARCHAR(2),
    "nif" VARCHAR(20),
    "imtDriverRegistrationNumber" VARCHAR(50),
    "imtRegistrationExpiresAt" TIMESTAMP(3),
    "criminalRecordStatus" "ComplianceCheckStatus",
    "criminalRecordCheckedAt" TIMESTAMP(3),
    "criminalRecordValidUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "driver_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_documents" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "drivingLicenseUrl" TEXT,
    "drivingLicenseExpiresAt" TIMESTAMP(3),
    "nationalIdUrl" TEXT,
    "nationalIdExpiresAt" TIMESTAMP(3),
    "driverSelfieUrl" TEXT,
    "proofOfAddressUrl" TEXT,
    "proofOfAddressExpiresAt" TIMESTAMP(3),
    "taxIdUrl" TEXT,
    "taxIdExpiresAt" TIMESTAMP(3),
    "verificationStatus" "DocumentStatus" NOT NULL DEFAULT 'PENDING',
    "previousVerificationStatus" "DocumentStatus",
    "reviewNote" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_eligibility_history" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "previousEligible" BOOLEAN,
    "eligible" BOOLEAN NOT NULL,
    "reasonCodes" TEXT[],
    "previousStatus" "DriverEligibilityStatus",
    "status" "DriverEligibilityStatus" NOT NULL,
    "reasons" JSONB,
    "calculatedAt" TIMESTAMP(3) NOT NULL,
    "trigger" "EligibilityTrigger" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_eligibility_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_eligibility" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "status" "DriverEligibilityStatus" NOT NULL,
    "reasonCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reasons" JSONB,
    "calculatedAt" TIMESTAMP(3) NOT NULL,
    "trigger" "EligibilityTrigger" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_eligibility_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_eligibility_overrides" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "kind" "DriverEligibilityOverrideKind" NOT NULL,
    "status" "DriverEligibilityOverrideStatus" NOT NULL DEFAULT 'ACTIVE',
    "reasonCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reason" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "createdById" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,
    "revocationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_eligibility_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_eligibility_audit" (
    "id" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "action" "DriverEligibilityAuditAction" NOT NULL,
    "actorId" TEXT,
    "actorRole" TEXT,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_eligibility_audit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "error_logs" (
    "id" TEXT NOT NULL,
    "statusCode" INTEGER NOT NULL,
    "code" TEXT,
    "message" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "userId" TEXT,
    "ip" TEXT,
    "userAgent" TEXT,
    "requestBody" JSONB,
    "requestQuery" JSONB,
    "errorSources" JSONB,
    "stack" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "error_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expiry_reminder_deliveries" (
    "id" TEXT NOT NULL,
    "sourceType" "ExpiryReminderSourceType" NOT NULL,
    "ownerId" TEXT NOT NULL,
    "documentKind" "ExpiryReminderDocumentKind" NOT NULL,
    "expiryLocalDate" DATE NOT NULL,
    "expiryInstant" TIMESTAMP(3) NOT NULL,
    "sourceRowId" TEXT,
    "milestone" INTEGER NOT NULL,
    "recipientUserId" TEXT NOT NULL,
    "recipientReason" "ExpiryReminderRecipientReason" NOT NULL,
    "channel" "ExpiryReminderChannel" NOT NULL,
    "language" "PreferredLanguage" NOT NULL DEFAULT 'EN',
    "status" "ExpiryReminderDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextAttemptAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "leaseOwner" TEXT,
    "firstAttemptAt" TIMESTAMP(3),
    "holdStartedAt" TIMESTAMP(3),
    "outcomeCode" TEXT,
    "lastErrorCode" TEXT,
    "providerMessageId" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "expiry_reminder_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_members" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tvdeOperatorId" TEXT NOT NULL,
    "status" "OperatorMemberStatus" NOT NULL DEFAULT 'PENDING',
    "previousStatus" "OperatorMemberStatus",
    "permissions" "FleetManagerPermission"[] DEFAULT ARRAY[]::"FleetManagerPermission"[],
    "invitedById" TEXT,
    "invitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedAt" TIMESTAMP(3),
    "suspendedAt" TIMESTAMP(3),
    "suspensionReason" TEXT,
    "removedAt" TIMESTAMP(3),
    "removedById" TEXT,
    "removalReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legacy_fleet_manager_profiles" (
    "userId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "archivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legacy_fleet_manager_profiles_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "data" JSONB,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promo_codes" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "discountType" "DiscountType" NOT NULL,
    "discountValue" DOUBLE PRECISION NOT NULL,
    "maxDiscountCap" DOUBLE PRECISION,
    "minRideValue" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "maxGlobalUses" INTEGER NOT NULL,
    "currentUses" INTEGER NOT NULL DEFAULT 0,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promo_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promo_usages" (
    "id" TEXT NOT NULL,
    "promoCodeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "rideId" TEXT,
    "discountApplied" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promo_usages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referrals" (
    "id" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "refereeId" TEXT NOT NULL,
    "codeUsed" TEXT NOT NULL,
    "refereeRole" "UserRole" NOT NULL,
    "status" "ReferralStatus" NOT NULL DEFAULT 'PENDING',
    "qualifyingRideId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "qualifiedAt" TIMESTAMP(3),
    "rewardedAt" TIMESTAMP(3),
    "referrerRewardAmount" DECIMAL(12,2),
    "refereeRewardAmount" DECIMAL(12,2),
    "rewardCurrency" TEXT,
    "voidReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_program_config" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "referrerRewardAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "refereeRewardAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "minQualifyingFare" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "qualificationWindowDays" INTEGER NOT NULL DEFAULT 30,
    "maxRewardsPerReferrer" INTEGER NOT NULL DEFAULT 20,
    "rewardCapWindowDays" INTEGER NOT NULL DEFAULT 30,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "referral_program_config_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_admin_events" (
    "id" TEXT NOT NULL,
    "action" "ReferralAdminAction" NOT NULL,
    "actorId" TEXT,
    "referralId" TEXT,
    "targetUserId" TEXT,
    "details" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referral_admin_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reviews" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rides" (
    "id" TEXT NOT NULL,
    "rideReference" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "driverProfileId" TEXT,
    "operatorId" TEXT,
    "vehicleId" TEXT,
    "vehicleClass" "VehicleClass" NOT NULL DEFAULT 'ECONOMY',
    "vehicleType" "VehicleType" NOT NULL DEFAULT 'Hatchback',
    "rideType" TEXT DEFAULT 'STANDARD',
    "status" "RideStatus" NOT NULL DEFAULT 'REQUESTED',
    "version" INTEGER NOT NULL DEFAULT 0,
    "pickupAddress" TEXT NOT NULL,
    "pickupLatitude" DOUBLE PRECISION NOT NULL,
    "pickupLongitude" DOUBLE PRECISION NOT NULL,
    "pickupPlaceReference" TEXT,
    "pickupMetadata" JSONB,
    "dropoffAddress" TEXT NOT NULL,
    "dropoffLatitude" DOUBLE PRECISION NOT NULL,
    "dropoffLongitude" DOUBLE PRECISION NOT NULL,
    "dropoffPlaceReference" TEXT,
    "dropoffMetadata" JSONB,
    "passengerCount" INTEGER NOT NULL DEFAULT 1,
    "customerInstructions" TEXT,
    "paymentMethod" "PaymentMethod",
    "paymentMethodReference" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "estimatedFare" DECIMAL(10,2) NOT NULL,
    "finalFare" DECIMAL(10,2),
    "finalFareBreakdown" JSONB,
    "estimatedDistance" DOUBLE PRECISION,
    "estimatedDuration" INTEGER,
    "distanceKm" DOUBLE PRECISION,
    "durationMinutes" INTEGER,
    "scheduledAt" TIMESTAMP(3),
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "searchStartedAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "assignedAt" TIMESTAMP(3),
    "driverArrivingAt" TIMESTAMP(3),
    "arrivedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "noDriverFoundAt" TIMESTAMP(3),
    "expiredAt" TIMESTAMP(3),
    "cancellationReason" TEXT,
    "cancelledById" TEXT,
    "cancelledByRole" "UserRole",
    "cancellationNote" TEXT,
    "cancellationFeeReference" TEXT,
    "ratingEligible" BOOLEAN NOT NULL DEFAULT false,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "zoneSurcharges" JSONB NOT NULL DEFAULT '[]',
    "promoDiscount" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "promoCodeId" TEXT,

    CONSTRAINT "rides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ride_status_history" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "previousStatus" "RideStatus",
    "newStatus" "RideStatus" NOT NULL,
    "actorId" TEXT,
    "actorRole" "UserRole",
    "actionSource" "RideActionSource" NOT NULL,
    "action" TEXT NOT NULL,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ride_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ride_assignments" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "vehicleId" TEXT,
    "operatorId" TEXT,
    "status" "RideAssignmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "assignedById" TEXT,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "previousAssignmentId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ride_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ride_idempotency_records" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "responseSnapshot" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ride_idempotency_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ride_event_outbox" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "eventType" "RideEventType" NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "RideEventStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ride_event_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ride_offers" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "driverProfileId" TEXT NOT NULL,
    "status" "RideOfferStatus" NOT NULL DEFAULT 'ACTIVE',
    "offeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawnAt" TIMESTAMP(3),

    CONSTRAINT "ride_offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "transactionRef" TEXT,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ride_stops" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "sequence" INTEGER NOT NULL,
    "status" "RideStopStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ride_stops_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recurring_ride_profiles" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "vehicleType" "VehicleType" NOT NULL,
    "pickupAddress" TEXT NOT NULL,
    "pickupLat" DOUBLE PRECISION NOT NULL,
    "pickupLng" DOUBLE PRECISION NOT NULL,
    "dropoffAddress" TEXT NOT NULL,
    "dropoffLat" DOUBLE PRECISION NOT NULL,
    "dropoffLng" DOUBLE PRECISION NOT NULL,
    "daysOfWeek" INTEGER[],
    "timeOfDay" TEXT NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recurring_ride_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "emergency_contacts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phoneNumber" TEXT NOT NULL,
    "relation" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "emergency_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "rideId" TEXT,
    "subject" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "type" "TicketType" NOT NULL,
    "status" "TicketStatus" NOT NULL DEFAULT 'OPEN',
    "priority" "TicketPriority" NOT NULL DEFAULT 'MEDIUM',
    "adminId" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_messages" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ticket_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "emergency_alerts" (
    "id" TEXT NOT NULL,
    "rideId" TEXT,
    "initiatorId" TEXT NOT NULL,
    "initiatorRole" "AlertInitiatorRole" NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "status" "EmergencyAlertStatus" NOT NULL DEFAULT 'ACTIVE',
    "resolvedById" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "emergency_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tvde_operators" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tradingName" TEXT,
    "legalCompanyName" TEXT,
    "companyRegistrationNum" TEXT,
    "nif" TEXT,
    "imtLicenceNumber" TEXT,
    "licenceIssuedAt" TIMESTAMP(3),
    "licenceExpiresAt" TIMESTAMP(3),
    "contactEmail" TEXT,
    "contactPhone" TEXT,
    "photoUrl" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "street" TEXT,
    "city" TEXT,
    "district" TEXT,
    "state" TEXT,
    "postalCode" TEXT,
    "country" TEXT,
    "accountHolderName" TEXT,
    "iban" TEXT,
    "signerType" "OperatorSignerType",
    "representativeName" TEXT,
    "representativeEmail" TEXT,
    "representativePhone" TEXT,
    "representativeRole" TEXT,
    "representativeIdNumber" TEXT,
    "signatureUrl" TEXT,
    "termsAcceptedAt" TIMESTAMP(3),
    "privacyAcceptedAt" TIMESTAMP(3),
    "status" "OperatorStatus" NOT NULL DEFAULT 'DRAFT',
    "previousStatus" "OperatorStatus",
    "rejectionReason" TEXT,
    "suspensionReason" TEXT,
    "adminNote" TEXT,
    "submittedAt" TIMESTAMP(3),
    "reviewedAt" TIMESTAMP(3),
    "lastVerifiedAt" TIMESTAMP(3),
    "nextReverificationAt" TIMESTAMP(3),
    "reviewedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tvde_operators_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tvde_operator_documents" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "type" "OperatorDocumentType" NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "isCurrent" BOOLEAN NOT NULL DEFAULT true,
    "status" "DocumentVerificationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "issuedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "uploadedById" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tvde_operator_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicles" (
    "id" TEXT NOT NULL,
    "tvdeOperatorId" TEXT,
    "vehicleClass" "VehicleClass" NOT NULL,
    "vehicleType" "VehicleType" NOT NULL,
    "brand" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "color" TEXT NOT NULL,
    "licensePlate" TEXT NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 4,
    "registrationNumber" TEXT,
    "registrationAuthority" TEXT,
    "registrationDate" TIMESTAMP(3),
    "registrationDocumentUrl" TEXT,
    "registrationExpiryDate" TIMESTAMP(3),
    "insuranceProvider" TEXT,
    "insurancePolicyNumber" TEXT,
    "insuranceStartDate" TIMESTAMP(3),
    "insuranceDocumentUrl" TEXT,
    "insuranceExpiryDate" TIMESTAMP(3),
    "inspectionType" "VehicleInspectionType",
    "inspectionDate" TIMESTAMP(3),
    "inspectionExpiryDate" TIMESTAMP(3),
    "inspectionDocumentUrl" TEXT,
    "imtRegistrationNumber" TEXT,
    "imtRegistrationDate" TIMESTAMP(3),
    "tvdeRegistrationNumber" TEXT,
    "tvdeRegistrationDate" TIMESTAMP(3),
    "tvdeRegistrationExpiryDate" TIMESTAMP(3),
    "tvdeRegistrationEvidenceUrl" TEXT,
    "vin" TEXT,
    "photoUrls" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "approvalStatus" "VehicleApprovalStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "previousStatus" "VehicleApprovalStatus",
    "adminNote" TEXT,
    "rejectionReason" TEXT,
    "suspensionReason" TEXT,
    "deactivationReason" TEXT,
    "submittedAt" TIMESTAMP(3),
    "reviewedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "suspendedAt" TIMESTAMP(3),
    "deactivatedAt" TIMESTAMP(3),
    "expiredAt" TIMESTAMP(3),
    "createdById" TEXT,
    "reviewedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vehicles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_documents" (
    "id" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "category" "VehicleDocumentCategory" NOT NULL,
    "label" TEXT,
    "documentNumber" TEXT,
    "fileUrl" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "isCurrent" BOOLEAN NOT NULL DEFAULT true,
    "status" "DocumentVerificationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "uploadedById" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vehicle_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_history" (
    "id" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "documentId" TEXT,
    "action" "VehicleHistoryAction" NOT NULL,
    "fromStatus" "VehicleApprovalStatus",
    "toStatus" "VehicleApprovalStatus",
    "fromDocumentStatus" "DocumentVerificationStatus",
    "toDocumentStatus" "DocumentVerificationStatus",
    "actorId" TEXT,
    "actorRole" TEXT,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicle_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_licence_renewals" (
    "id" TEXT NOT NULL,
    "tvdeOperatorId" TEXT NOT NULL,
    "licenceIssuedAt" TIMESTAMP(3),
    "licenceExpiresAt" TIMESTAMP(3) NOT NULL,
    "documentUrl" TEXT,
    "status" "OperatorLicenceRenewalStatus" NOT NULL DEFAULT 'PENDING',
    "submittedById" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_licence_renewals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_audit_logs" (
    "id" TEXT NOT NULL,
    "tvdeOperatorId" TEXT NOT NULL,
    "action" "OperatorAuditAction" NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "operator_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" "AuthProvider" NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "passwordHash" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "firstName" TEXT,
    "lastName" TEXT,
    "role" "UserRole" NOT NULL DEFAULT 'CUSTOMER',
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "previousStatus" "UserStatus",
    "profilePicture" TEXT,
    "preferredLanguage" "PreferredLanguage" DEFAULT 'EN',
    "countryCode" VARCHAR(2),
    "referralCode" TEXT NOT NULL,
    "customReferralCode" TEXT,
    "referrerId" TEXT,
    "createdById" TEXT,
    "fcmToken" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "isEmailVerified" BOOLEAN NOT NULL DEFAULT false,
    "isPhoneVerified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "rememberMe" BOOLEAN NOT NULL DEFAULT false,
    "userAgent" TEXT,
    "ipAddress" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "isRevoked" BOOLEAN NOT NULL DEFAULT false,
    "revokedReason" "SessionRevocationReason",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_profiles" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "totalRides" INTEGER NOT NULL DEFAULT 0,
    "totalReviews" INTEGER NOT NULL DEFAULT 0,
    "averageRating" DOUBLE PRECISION NOT NULL DEFAULT 5.0,
    "homeAddress" TEXT,
    "workAddress" TEXT,
    "emergencyContactNumber" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_profiles" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accessLabel" "AccessLabel" DEFAULT 'SUPPORT',
    "assignedRegion" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admin_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallets" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "balance" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_transactions" (
    "id" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "type" "WalletTransactionType" NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "description" TEXT,
    "reference" TEXT,
    "balanceAfter" DECIMAL(12,2),
    "referralId" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "driver_operator_associations_invitationId_key" ON "driver_operator_associations"("invitationId");

-- CreateIndex
CREATE INDEX "driver_operator_associations_driverProfileId_status_idx" ON "driver_operator_associations"("driverProfileId", "status");

-- CreateIndex
CREATE INDEX "driver_operator_associations_tvdeOperatorId_status_idx" ON "driver_operator_associations"("tvdeOperatorId", "status");

-- CreateIndex
CREATE INDEX "driver_operator_associations_contractId_idx" ON "driver_operator_associations"("contractId");

-- CreateIndex
CREATE INDEX "driver_operator_association_history_associationId_createdAt_idx" ON "driver_operator_association_history"("associationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "driver_vehicle_assignments_previousAssignmentId_key" ON "driver_vehicle_assignments"("previousAssignmentId");

-- CreateIndex
CREATE INDEX "driver_vehicle_assignments_driverProfileId_status_idx" ON "driver_vehicle_assignments"("driverProfileId", "status");

-- CreateIndex
CREATE INDEX "driver_vehicle_assignments_vehicleId_status_idx" ON "driver_vehicle_assignments"("vehicleId", "status");

-- CreateIndex
CREATE INDEX "driver_vehicle_assignments_tvdeOperatorId_status_idx" ON "driver_vehicle_assignments"("tvdeOperatorId", "status");

-- CreateIndex
CREATE INDEX "driver_vehicle_assignment_history_assignmentId_createdAt_idx" ON "driver_vehicle_assignment_history"("assignmentId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "driver_operator_contracts_storageKey_key" ON "driver_operator_contracts"("storageKey");

-- CreateIndex
CREATE INDEX "driver_operator_contracts_uploadedById_idx" ON "driver_operator_contracts"("uploadedById");

-- CreateIndex
CREATE UNIQUE INDEX "driver_operator_contracts_tvdeOperatorId_version_key" ON "driver_operator_contracts"("tvdeOperatorId", "version");

-- CreateIndex
CREATE INDEX "driver_operator_contract_acceptances_contractId_idx" ON "driver_operator_contract_acceptances"("contractId");

-- CreateIndex
CREATE INDEX "driver_operator_contract_acceptances_acceptedByUserId_idx" ON "driver_operator_contract_acceptances"("acceptedByUserId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_operator_contract_acceptances_associationId_contract_key" ON "driver_operator_contract_acceptances"("associationId", "contractId", "party");

-- CreateIndex
CREATE INDEX "driver_operator_association_events_associationId_createdAt_idx" ON "driver_operator_association_events"("associationId", "createdAt");

-- CreateIndex
CREATE INDEX "driver_operator_association_events_actorUserId_idx" ON "driver_operator_association_events"("actorUserId");

-- CreateIndex
CREATE INDEX "audit_logs_actorId_createdAt_idx" ON "audit_logs"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "audit_logs_resourceType_resourceId_createdAt_idx" ON "audit_logs"("resourceType", "resourceId", "createdAt");

-- CreateIndex
CREATE INDEX "audit_logs_rideId_createdAt_idx" ON "audit_logs"("rideId", "createdAt");

-- CreateIndex
CREATE INDEX "audit_logs_action_createdAt_idx" ON "audit_logs"("action", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "pricing_rules_vehicleType_key" ON "pricing_rules"("vehicleType");

-- CreateIndex
CREATE INDEX "driver_document_records_status_expiresAt_idx" ON "driver_document_records"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "driver_document_records_type_status_expiresAt_idx" ON "driver_document_records"("type", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "driver_document_records_uploadedById_idx" ON "driver_document_records"("uploadedById");

-- CreateIndex
CREATE INDEX "driver_document_records_reviewedById_idx" ON "driver_document_records"("reviewedById");

-- CreateIndex
CREATE UNIQUE INDEX "driver_document_records_driverProfileId_type_version_key" ON "driver_document_records"("driverProfileId", "type", "version");

-- CreateIndex
CREATE INDEX "driver_document_files_storageKey_idx" ON "driver_document_files"("storageKey");

-- CreateIndex
CREATE INDEX "driver_document_files_uploadedById_idx" ON "driver_document_files"("uploadedById");

-- CreateIndex
CREATE UNIQUE INDEX "driver_document_files_documentRecordId_role_key" ON "driver_document_files"("documentRecordId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "driver_addresses_driverProfileId_key" ON "driver_addresses"("driverProfileId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_registrations_driverProfileId_key" ON "driver_registrations"("driverProfileId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_registrations_invitationId_key" ON "driver_registrations"("invitationId");

-- CreateIndex
CREATE INDEX "driver_registrations_status_idx" ON "driver_registrations"("status");

-- CreateIndex
CREATE INDEX "driver_registrations_initiatedByUserId_idx" ON "driver_registrations"("initiatedByUserId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_invitations_tokenHash_key" ON "driver_invitations"("tokenHash");

-- CreateIndex
CREATE INDEX "driver_invitations_tvdeOperatorId_status_idx" ON "driver_invitations"("tvdeOperatorId", "status");

-- CreateIndex
CREATE INDEX "driver_invitations_status_expiresAt_idx" ON "driver_invitations"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "driver_invitations_contactValue_status_idx" ON "driver_invitations"("contactValue", "status");

-- CreateIndex
CREATE INDEX "driver_invitations_invitedById_idx" ON "driver_invitations"("invitedById");

-- CreateIndex
CREATE INDEX "driver_invitations_acceptedUserId_idx" ON "driver_invitations"("acceptedUserId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_profiles_userId_key" ON "driver_profiles"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "driver_profiles_licenseNumber_key" ON "driver_profiles"("licenseNumber");

-- CreateIndex
CREATE UNIQUE INDEX "driver_profiles_nif_key" ON "driver_profiles"("nif");

-- CreateIndex
CREATE UNIQUE INDEX "driver_documents_driverProfileId_key" ON "driver_documents"("driverProfileId");

-- CreateIndex
CREATE INDEX "driver_eligibility_history_driverProfileId_createdAt_idx" ON "driver_eligibility_history"("driverProfileId", "createdAt");

-- CreateIndex
CREATE INDEX "driver_eligibility_history_driverProfileId_status_idx" ON "driver_eligibility_history"("driverProfileId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "driver_eligibility_history_driverProfileId_seq_key" ON "driver_eligibility_history"("driverProfileId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "driver_eligibility_driverProfileId_key" ON "driver_eligibility"("driverProfileId");

-- CreateIndex
CREATE INDEX "driver_eligibility_status_idx" ON "driver_eligibility"("status");

-- CreateIndex
CREATE INDEX "driver_eligibility_calculatedAt_idx" ON "driver_eligibility"("calculatedAt");

-- CreateIndex
CREATE INDEX "driver_eligibility_overrides_driverProfileId_status_idx" ON "driver_eligibility_overrides"("driverProfileId", "status");

-- CreateIndex
CREATE INDEX "driver_eligibility_overrides_driverProfileId_kind_status_idx" ON "driver_eligibility_overrides"("driverProfileId", "kind", "status");

-- CreateIndex
CREATE INDEX "driver_eligibility_overrides_status_expiresAt_idx" ON "driver_eligibility_overrides"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "driver_eligibility_audit_driverProfileId_createdAt_idx" ON "driver_eligibility_audit"("driverProfileId", "createdAt");

-- CreateIndex
CREATE INDEX "error_logs_statusCode_createdAt_idx" ON "error_logs"("statusCode", "createdAt");

-- CreateIndex
CREATE INDEX "error_logs_createdAt_idx" ON "error_logs"("createdAt");

-- CreateIndex
CREATE INDEX "expiry_reminder_deliveries_status_nextAttemptAt_idx" ON "expiry_reminder_deliveries"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "expiry_reminder_deliveries_leaseUntil_idx" ON "expiry_reminder_deliveries"("leaseUntil");

-- CreateIndex
CREATE INDEX "expiry_reminder_deliveries_recipientUserId_createdAt_idx" ON "expiry_reminder_deliveries"("recipientUserId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "expiry_reminder_deliveries_identity_key" ON "expiry_reminder_deliveries"("sourceType", "ownerId", "documentKind", "expiryLocalDate", "milestone", "recipientUserId", "channel");

-- CreateIndex
CREATE INDEX "operator_members_tvdeOperatorId_status_idx" ON "operator_members"("tvdeOperatorId", "status");

-- CreateIndex
CREATE INDEX "operator_members_userId_status_idx" ON "operator_members"("userId", "status");

-- CreateIndex
CREATE INDEX "notifications_userId_isRead_idx" ON "notifications"("userId", "isRead");

-- CreateIndex
CREATE UNIQUE INDEX "promo_codes_code_key" ON "promo_codes"("code");

-- CreateIndex
CREATE INDEX "promo_usages_promoCodeId_idx" ON "promo_usages"("promoCodeId");

-- CreateIndex
CREATE INDEX "promo_usages_userId_idx" ON "promo_usages"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "referrals_refereeId_key" ON "referrals"("refereeId");

-- CreateIndex
CREATE INDEX "referrals_referrerId_status_idx" ON "referrals"("referrerId", "status");

-- CreateIndex
CREATE INDEX "referrals_status_expiresAt_idx" ON "referrals"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "referrals_qualifyingRideId_refereeRole_key" ON "referrals"("qualifyingRideId", "refereeRole");

-- CreateIndex
CREATE INDEX "referral_admin_events_referralId_idx" ON "referral_admin_events"("referralId");

-- CreateIndex
CREATE INDEX "referral_admin_events_targetUserId_idx" ON "referral_admin_events"("targetUserId");

-- CreateIndex
CREATE INDEX "referral_admin_events_action_createdAt_idx" ON "referral_admin_events"("action", "createdAt");

-- CreateIndex
CREATE INDEX "reviews_targetId_idx" ON "reviews"("targetId");

-- CreateIndex
CREATE UNIQUE INDEX "reviews_rideId_authorId_key" ON "reviews"("rideId", "authorId");

-- CreateIndex
CREATE UNIQUE INDEX "rides_rideReference_key" ON "rides"("rideReference");

-- CreateIndex
CREATE INDEX "rides_customerId_status_idx" ON "rides"("customerId", "status");

-- CreateIndex
CREATE INDEX "rides_driverProfileId_status_idx" ON "rides"("driverProfileId", "status");

-- CreateIndex
CREATE INDEX "rides_operatorId_status_idx" ON "rides"("operatorId", "status");

-- CreateIndex
CREATE INDEX "rides_vehicleId_idx" ON "rides"("vehicleId");

-- CreateIndex
CREATE INDEX "rides_status_scheduledAt_idx" ON "rides"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "rides_status_createdAt_idx" ON "rides"("status", "createdAt");

-- CreateIndex
CREATE INDEX "rides_customerId_createdAt_idx" ON "rides"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "rides_driverProfileId_completedAt_idx" ON "rides"("driverProfileId", "completedAt");

-- CreateIndex
CREATE INDEX "ride_status_history_rideId_createdAt_idx" ON "ride_status_history"("rideId", "createdAt");

-- CreateIndex
CREATE INDEX "ride_status_history_newStatus_createdAt_idx" ON "ride_status_history"("newStatus", "createdAt");

-- CreateIndex
CREATE INDEX "ride_status_history_actorId_createdAt_idx" ON "ride_status_history"("actorId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ride_assignments_previousAssignmentId_key" ON "ride_assignments"("previousAssignmentId");

-- CreateIndex
CREATE INDEX "ride_assignments_rideId_status_idx" ON "ride_assignments"("rideId", "status");

-- CreateIndex
CREATE INDEX "ride_assignments_driverProfileId_status_idx" ON "ride_assignments"("driverProfileId", "status");

-- CreateIndex
CREATE INDEX "ride_assignments_vehicleId_status_idx" ON "ride_assignments"("vehicleId", "status");

-- CreateIndex
CREATE INDEX "ride_assignments_operatorId_status_idx" ON "ride_assignments"("operatorId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ride_idempotency_records_rideId_key" ON "ride_idempotency_records"("rideId");

-- CreateIndex
CREATE INDEX "ride_idempotency_records_expiresAt_idx" ON "ride_idempotency_records"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ride_idempotency_records_customerId_idempotencyKey_key" ON "ride_idempotency_records"("customerId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ride_event_outbox_idempotencyKey_key" ON "ride_event_outbox"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ride_event_outbox_status_availableAt_idx" ON "ride_event_outbox"("status", "availableAt");

-- CreateIndex
CREATE INDEX "ride_event_outbox_rideId_eventType_idx" ON "ride_event_outbox"("rideId", "eventType");

-- CreateIndex
CREATE INDEX "ride_offers_rideId_status_idx" ON "ride_offers"("rideId", "status");

-- CreateIndex
CREATE INDEX "ride_offers_driverProfileId_idx" ON "ride_offers"("driverProfileId");

-- CreateIndex
CREATE UNIQUE INDEX "ride_offers_rideId_driverProfileId_key" ON "ride_offers"("rideId", "driverProfileId");

-- CreateIndex
CREATE UNIQUE INDEX "payments_rideId_key" ON "payments"("rideId");

-- CreateIndex
CREATE UNIQUE INDEX "payments_transactionRef_key" ON "payments"("transactionRef");

-- CreateIndex
CREATE INDEX "ride_stops_rideId_sequence_idx" ON "ride_stops"("rideId", "sequence");

-- CreateIndex
CREATE INDEX "recurring_ride_profiles_userId_isActive_idx" ON "recurring_ride_profiles"("userId", "isActive");

-- CreateIndex
CREATE INDEX "emergency_contacts_userId_idx" ON "emergency_contacts"("userId");

-- CreateIndex
CREATE INDEX "support_tickets_userId_status_idx" ON "support_tickets"("userId", "status");

-- CreateIndex
CREATE INDEX "support_tickets_status_priority_idx" ON "support_tickets"("status", "priority");

-- CreateIndex
CREATE INDEX "ticket_messages_ticketId_idx" ON "ticket_messages"("ticketId");

-- CreateIndex
CREATE INDEX "emergency_alerts_status_createdAt_idx" ON "emergency_alerts"("status", "createdAt");

-- CreateIndex
CREATE INDEX "emergency_alerts_initiatorId_idx" ON "emergency_alerts"("initiatorId");

-- CreateIndex
CREATE UNIQUE INDEX "tvde_operators_userId_key" ON "tvde_operators"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "tvde_operators_companyRegistrationNum_key" ON "tvde_operators"("companyRegistrationNum");

-- CreateIndex
CREATE UNIQUE INDEX "tvde_operators_nif_key" ON "tvde_operators"("nif");

-- CreateIndex
CREATE UNIQUE INDEX "tvde_operators_imtLicenceNumber_key" ON "tvde_operators"("imtLicenceNumber");

-- CreateIndex
CREATE INDEX "tvde_operators_status_licenceExpiresAt_idx" ON "tvde_operators"("status", "licenceExpiresAt");

-- CreateIndex
CREATE INDEX "tvde_operators_status_nextReverificationAt_idx" ON "tvde_operators"("status", "nextReverificationAt");

-- CreateIndex
CREATE INDEX "tvde_operator_documents_operatorId_type_isCurrent_idx" ON "tvde_operator_documents"("operatorId", "type", "isCurrent");

-- CreateIndex
CREATE INDEX "tvde_operator_documents_status_expiresAt_idx" ON "tvde_operator_documents"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "tvde_operator_documents_operatorId_type_version_key" ON "tvde_operator_documents"("operatorId", "type", "version");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_licensePlate_key" ON "vehicles"("licensePlate");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_vin_key" ON "vehicles"("vin");

-- CreateIndex
CREATE INDEX "vehicles_tvdeOperatorId_approvalStatus_idx" ON "vehicles"("tvdeOperatorId", "approvalStatus");

-- CreateIndex
CREATE INDEX "vehicles_approvalStatus_insuranceExpiryDate_idx" ON "vehicles"("approvalStatus", "insuranceExpiryDate");

-- CreateIndex
CREATE INDEX "vehicles_approvalStatus_inspectionExpiryDate_idx" ON "vehicles"("approvalStatus", "inspectionExpiryDate");

-- CreateIndex
CREATE INDEX "vehicles_approvalStatus_registrationExpiryDate_idx" ON "vehicles"("approvalStatus", "registrationExpiryDate");

-- CreateIndex
CREATE INDEX "vehicle_documents_vehicleId_category_isCurrent_idx" ON "vehicle_documents"("vehicleId", "category", "isCurrent");

-- CreateIndex
CREATE INDEX "vehicle_documents_status_expiresAt_idx" ON "vehicle_documents"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_documents_vehicleId_category_version_key" ON "vehicle_documents"("vehicleId", "category", "version");

-- CreateIndex
CREATE INDEX "vehicle_history_vehicleId_createdAt_idx" ON "vehicle_history"("vehicleId", "createdAt");

-- CreateIndex
CREATE INDEX "vehicle_history_documentId_createdAt_idx" ON "vehicle_history"("documentId", "createdAt");

-- CreateIndex
CREATE INDEX "operator_licence_renewals_tvdeOperatorId_submittedAt_idx" ON "operator_licence_renewals"("tvdeOperatorId", "submittedAt");

-- CreateIndex
CREATE INDEX "operator_licence_renewals_status_idx" ON "operator_licence_renewals"("status");

-- CreateIndex
CREATE INDEX "operator_audit_logs_tvdeOperatorId_createdAt_idx" ON "operator_audit_logs"("tvdeOperatorId", "createdAt");

-- CreateIndex
CREATE INDEX "accounts_userId_idx" ON "accounts"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_provider_providerAccountId_key" ON "accounts"("provider", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "users_referralCode_key" ON "users"("referralCode");

-- CreateIndex
CREATE UNIQUE INDEX "users_customReferralCode_key" ON "users"("customReferralCode");

-- CreateIndex
CREATE INDEX "users_referrerId_idx" ON "users"("referrerId");

-- CreateIndex
CREATE INDEX "users_createdById_idx" ON "users"("createdById");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_tokenHash_key" ON "sessions"("tokenHash");

-- CreateIndex
CREATE INDEX "sessions_userId_idx" ON "sessions"("userId");

-- CreateIndex
CREATE INDEX "sessions_expiresAt_idx" ON "sessions"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "customer_profiles_userId_key" ON "customer_profiles"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "admin_profiles_userId_key" ON "admin_profiles"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "wallets_userId_key" ON "wallets"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_transactions_idempotencyKey_key" ON "wallet_transactions"("idempotencyKey");

-- CreateIndex
CREATE INDEX "wallet_transactions_walletId_idx" ON "wallet_transactions"("walletId");

-- CreateIndex
CREATE INDEX "wallet_transactions_referralId_idx" ON "wallet_transactions"("referralId");

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_operatorApprovedById_fkey" FOREIGN KEY ("operatorApprovedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_suspendedById_fkey" FOREIGN KEY ("suspendedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_terminationRequestedById_fkey" FOREIGN KEY ("terminationRequestedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_terminationConfirmedById_fkey" FOREIGN KEY ("terminationConfirmedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_terminatedById_fkey" FOREIGN KEY ("terminatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "driver_operator_contracts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "driver_invitations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_association_history" ADD CONSTRAINT "driver_operator_association_history_associationId_fkey" FOREIGN KEY ("associationId") REFERENCES "driver_operator_associations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_association_history" ADD CONSTRAINT "driver_operator_association_history_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_suspendedById_fkey" FOREIGN KEY ("suspendedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_terminatedById_fkey" FOREIGN KEY ("terminatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_previousAssignmentId_fkey" FOREIGN KEY ("previousAssignmentId") REFERENCES "driver_vehicle_assignments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignment_history" ADD CONSTRAINT "driver_vehicle_assignment_history_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "driver_vehicle_assignments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignment_history" ADD CONSTRAINT "driver_vehicle_assignment_history_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_contracts" ADD CONSTRAINT "driver_operator_contracts_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_contracts" ADD CONSTRAINT "driver_operator_contracts_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_contract_acceptances" ADD CONSTRAINT "driver_operator_contract_acceptances_associationId_fkey" FOREIGN KEY ("associationId") REFERENCES "driver_operator_associations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_contract_acceptances" ADD CONSTRAINT "driver_operator_contract_acceptances_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "driver_operator_contracts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_contract_acceptances" ADD CONSTRAINT "driver_operator_contract_acceptances_acceptedByUserId_fkey" FOREIGN KEY ("acceptedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_association_events" ADD CONSTRAINT "driver_operator_association_events_associationId_fkey" FOREIGN KEY ("associationId") REFERENCES "driver_operator_associations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_operator_association_events" ADD CONSTRAINT "driver_operator_association_events_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_document_records" ADD CONSTRAINT "driver_document_records_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_document_records" ADD CONSTRAINT "driver_document_records_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_document_records" ADD CONSTRAINT "driver_document_records_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_document_files" ADD CONSTRAINT "driver_document_files_documentRecordId_fkey" FOREIGN KEY ("documentRecordId") REFERENCES "driver_document_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_document_files" ADD CONSTRAINT "driver_document_files_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_addresses" ADD CONSTRAINT "driver_addresses_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_registrations" ADD CONSTRAINT "driver_registrations_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_registrations" ADD CONSTRAINT "driver_registrations_initiatedByUserId_fkey" FOREIGN KEY ("initiatedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_registrations" ADD CONSTRAINT "driver_registrations_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "driver_invitations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_invitations" ADD CONSTRAINT "driver_invitations_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_invitations" ADD CONSTRAINT "driver_invitations_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_invitations" ADD CONSTRAINT "driver_invitations_acceptedUserId_fkey" FOREIGN KEY ("acceptedUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_profiles" ADD CONSTRAINT "driver_profiles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_documents" ADD CONSTRAINT "driver_documents_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_eligibility_history" ADD CONSTRAINT "driver_eligibility_history_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_eligibility" ADD CONSTRAINT "driver_eligibility_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_eligibility_overrides" ADD CONSTRAINT "driver_eligibility_overrides_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_eligibility_overrides" ADD CONSTRAINT "driver_eligibility_overrides_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_eligibility_overrides" ADD CONSTRAINT "driver_eligibility_overrides_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_eligibility_audit" ADD CONSTRAINT "driver_eligibility_audit_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_eligibility_audit" ADD CONSTRAINT "driver_eligibility_audit_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expiry_reminder_deliveries" ADD CONSTRAINT "expiry_reminder_deliveries_recipientUserId_fkey" FOREIGN KEY ("recipientUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_members" ADD CONSTRAINT "operator_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_members" ADD CONSTRAINT "operator_members_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_members" ADD CONSTRAINT "operator_members_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_members" ADD CONSTRAINT "operator_members_removedById_fkey" FOREIGN KEY ("removedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legacy_fleet_manager_profiles" ADD CONSTRAINT "legacy_fleet_manager_profiles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_usages" ADD CONSTRAINT "promo_usages_promoCodeId_fkey" FOREIGN KEY ("promoCodeId") REFERENCES "promo_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_usages" ADD CONSTRAINT "promo_usages_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_refereeId_fkey" FOREIGN KEY ("refereeId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_qualifyingRideId_fkey" FOREIGN KEY ("qualifyingRideId") REFERENCES "rides"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_admin_events" ADD CONSTRAINT "referral_admin_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rides" ADD CONSTRAINT "rides_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customer_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rides" ADD CONSTRAINT "rides_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rides" ADD CONSTRAINT "rides_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rides" ADD CONSTRAINT "rides_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rides" ADD CONSTRAINT "rides_promoCodeId_fkey" FOREIGN KEY ("promoCodeId") REFERENCES "promo_codes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_status_history" ADD CONSTRAINT "ride_status_history_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_assignments" ADD CONSTRAINT "ride_assignments_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_assignments" ADD CONSTRAINT "ride_assignments_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_assignments" ADD CONSTRAINT "ride_assignments_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_assignments" ADD CONSTRAINT "ride_assignments_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_assignments" ADD CONSTRAINT "ride_assignments_previousAssignmentId_fkey" FOREIGN KEY ("previousAssignmentId") REFERENCES "ride_assignments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_idempotency_records" ADD CONSTRAINT "ride_idempotency_records_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customer_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_idempotency_records" ADD CONSTRAINT "ride_idempotency_records_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_event_outbox" ADD CONSTRAINT "ride_event_outbox_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_offers" ADD CONSTRAINT "ride_offers_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_offers" ADD CONSTRAINT "ride_offers_driverProfileId_fkey" FOREIGN KEY ("driverProfileId") REFERENCES "driver_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ride_stops" ADD CONSTRAINT "ride_stops_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_contacts" ADD CONSTRAINT "emergency_contacts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "rides"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_alerts" ADD CONSTRAINT "emergency_alerts_initiatorId_fkey" FOREIGN KEY ("initiatorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "emergency_alerts" ADD CONSTRAINT "emergency_alerts_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tvde_operators" ADD CONSTRAINT "tvde_operators_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tvde_operators" ADD CONSTRAINT "tvde_operators_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tvde_operator_documents" ADD CONSTRAINT "tvde_operator_documents_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tvde_operator_documents" ADD CONSTRAINT "tvde_operator_documents_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_history" ADD CONSTRAINT "vehicle_history_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_history" ADD CONSTRAINT "vehicle_history_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "vehicle_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_history" ADD CONSTRAINT "vehicle_history_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_licence_renewals" ADD CONSTRAINT "operator_licence_renewals_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_audit_logs" ADD CONSTRAINT "operator_audit_logs_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_profiles" ADD CONSTRAINT "admin_profiles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_referralId_fkey" FOREIGN KEY ("referralId") REFERENCES "referrals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
