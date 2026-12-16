-- M0: Restore database invariants lost in the migration squash (commit b85e420).
--
-- The squash replaced 51 migrations with one `prisma migrate dev`-generated init. Prisma cannot
-- express partial unique indexes, CHECK constraints or triggers, so everything hand-written was
-- dropped while the schema comments, ride.constant.ts and the test scripts still rely on it.
-- This migration restores exactly the final state of the old chain (14 partial unique indexes,
-- 45 CHECK constraints, 2 NOT NULL list columns, 8 triggers backed by 8 guard functions).
--
-- It also re-creates the one reference-data row the squash dropped (referral_program_config 'default').
--
-- Safe on BOTH kinds of database:
--   * created from the squashed init (objects missing)  -> they are created;
--   * created from the old chain (objects already there) -> every statement is a no-op.
--
-- Locking: lock_timeout makes a blocked DDL fail fast instead of queueing behind long transactions
-- (which would stall every writer on that table). Indexes use IF NOT EXISTS; CHECKs are added
-- NOT VALID (instant) and then VALIDATEd (SHARE UPDATE EXCLUSIVE: reads and writes continue).
-- For large production tables build the indexes first with online_indexes_concurrently.sql.

SET lock_timeout = '5s';
SET statement_timeout = '15min';

-- ─── 1. Abort before changing anything if existing data already violates an invariant ────────
DO $mig$
DECLARE
  m0_row record;
  m0_bad text := '';
BEGIN
  FOR m0_row IN
SELECT 'operator_members_userId_live_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "userId" FROM "operator_members" WHERE "status" <> 'REMOVED' GROUP BY "userId" HAVING count(*) > 1) v
UNION ALL
SELECT 'operator_members_permissions_not_null_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "operator_members" WHERE ("permissions" IS NOT NULL) IS FALSE) v
UNION ALL
SELECT 'tvde_operator_documents_operatorId_type_current_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "operatorId", "type" FROM "tvde_operator_documents" WHERE "isCurrent" GROUP BY "operatorId", "type" HAVING count(*) > 1) v
UNION ALL
SELECT 'driver_operator_associations_driverProfileId_live_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "driverProfileId" FROM "driver_operator_associations" WHERE "status" IN ('ACTIVE', 'SUSPENDED', 'TERMINATION_REQUESTED') GROUP BY "driverProfileId" HAVING count(*) > 1) v
UNION ALL
SELECT 'driver_operator_associations_driver_operator_pending_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "driverProfileId", "tvdeOperatorId" FROM "driver_operator_associations" WHERE "status" IN ('INVITED', 'PENDING_ACCEPTANCE', 'PENDING_REVIEW') GROUP BY "driverProfileId", "tvdeOperatorId" HAVING count(*) > 1) v
UNION ALL
SELECT 'driver_operator_associations_active_needs_consent_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_operator_associations" WHERE ("status" <> 'ACTIVE' OR ("driverConsentAt" IS NOT NULL AND "operatorApprovedAt" IS NOT NULL)) IS FALSE) v
UNION ALL
SELECT 'driver_operator_associations_termination_request_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_operator_associations" WHERE ("status" <> 'TERMINATION_REQUESTED' OR ("terminationRequestedAt" IS NOT NULL AND "terminationRequestedByParty" IS NOT NULL)) IS FALSE) v
UNION ALL
SELECT 'driver_operator_associations_signed_contract_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_operator_associations" WHERE ("contractStatus" <> 'SIGNED' OR ("contractSignedAt" IS NOT NULL AND "contractReference" IS NOT NULL)) IS FALSE) v
UNION ALL
SELECT 'driver_registrations_invitation_requires_method_check'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_registrations" WHERE ("invitationId" IS NULL OR "method" = 'OPERATOR_INVITED') IS FALSE) v
UNION ALL
SELECT 'driver_invitations_accepted_consistency_check'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_invitations" WHERE (("status" = 'ACCEPTED') = ("acceptedUserId" IS NOT NULL AND "acceptedAt" IS NOT NULL) AND ("acceptedUserId" IS NULL) = ("acceptedAt" IS NULL)) IS FALSE) v
UNION ALL
SELECT 'driver_operator_contracts_content_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_operator_contracts" WHERE ("version" >= 1 AND "sizeBytes" > 0 AND "contentSha256" ~ '^[0-9a-f]{64}$' AND "storageKey" !~* '^[a-z][a-z0-9+.-]*:') IS FALSE) v
UNION ALL
SELECT 'driver_operator_contract_acceptances_snapshot_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_operator_contract_acceptances" WHERE ("contractVersionSnapshot" >= 1 AND "contentSha256Snapshot" ~ '^[0-9a-f]{64}$') IS FALSE) v
UNION ALL
SELECT 'driver_vehicle_assignments_driverProfileId_live_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "driverProfileId" FROM "driver_vehicle_assignments" WHERE "status" IN ('ACTIVE', 'SUSPENDED') GROUP BY "driverProfileId" HAVING count(*) > 1) v
UNION ALL
SELECT 'driver_vehicle_assignments_vehicleId_live_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "vehicleId" FROM "driver_vehicle_assignments" WHERE "status" IN ('ACTIVE', 'SUSPENDED') GROUP BY "vehicleId" HAVING count(*) > 1) v
UNION ALL
SELECT 'driver_vehicle_assignments_suspension_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_vehicle_assignments" WHERE ("status" <> 'SUSPENDED' OR ("suspendedAt" IS NOT NULL AND "suspensionReason" IS NOT NULL)) IS FALSE) v
UNION ALL
SELECT 'driver_vehicle_assignments_closure_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_vehicle_assignments" WHERE ("status" NOT IN ('TERMINATED', 'REPLACED') OR ("terminatedAt" IS NOT NULL AND "terminationReason" IS NOT NULL)) IS FALSE) v
UNION ALL
SELECT 'driver_vehicle_assignments_replacement_chain_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_vehicle_assignments" WHERE ("previousAssignmentId" IS NULL OR "previousAssignmentId" <> "id") IS FALSE) v
UNION ALL
SELECT 'driver_eligibility_overrides_driverProfileId_kind_active_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "driverProfileId", "kind" FROM "driver_eligibility_overrides" WHERE "status" = 'ACTIVE' GROUP BY "driverProfileId", "kind" HAVING count(*) > 1) v
UNION ALL
SELECT 'driver_eligibility_overrides_window_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_eligibility_overrides" WHERE ("expiresAt" IS NULL OR "expiresAt" > "startsAt") IS FALSE) v
UNION ALL
SELECT 'driver_eligibility_overrides_kind_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_eligibility_overrides" WHERE (("kind" = 'BLOCK' AND cardinality("reasonCodes") = 0) OR ("kind" = 'EXEMPTION' AND cardinality("reasonCodes") > 0)) IS FALSE) v
UNION ALL
SELECT 'driver_eligibility_overrides_revoked_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_eligibility_overrides" WHERE ("status" <> 'REVOKED' OR "revokedAt" IS NOT NULL) IS FALSE) v
UNION ALL
SELECT 'driver_eligibility_overrides_expired_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_eligibility_overrides" WHERE ("status" <> 'EXPIRED' OR "expiresAt" IS NOT NULL) IS FALSE) v
UNION ALL
SELECT 'driver_document_records_one_current_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "driverProfileId", "type" FROM "driver_document_records" WHERE "isCurrent" GROUP BY "driverProfileId", "type" HAVING count(*) > 1) v
UNION ALL
SELECT 'driver_document_records_version_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_document_records" WHERE ("version" >= 1) IS FALSE) v
UNION ALL
SELECT 'driver_document_records_dates_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_document_records" WHERE ("issuedAt" IS NULL OR "expiresAt" IS NULL OR "expiresAt" > "issuedAt") IS FALSE) v
UNION ALL
SELECT 'driver_document_records_reviewer_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_document_records" WHERE ("reviewedById" IS NULL OR "reviewedAt" IS NOT NULL) IS FALSE) v
UNION ALL
SELECT 'driver_document_records_superseded_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_document_records" WHERE (NOT ("isCurrent" AND "status" = 'SUPERSEDED')) IS FALSE) v
UNION ALL
SELECT 'driver_document_records_reconciliation_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_document_records" WHERE (NOT "reconciliationRequired" OR ("reconciliationReason" IS NOT NULL AND btrim("reconciliationReason") <> '')) IS FALSE) v
UNION ALL
SELECT 'driver_document_files_one_location_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_document_files" WHERE (num_nonnulls("storageKey", "legacyUrl") = 1) IS FALSE) v
UNION ALL
SELECT 'driver_document_files_storage_key_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_document_files" WHERE ("storageKey" IS NULL OR (btrim("storageKey") <> '' AND "storageKey" !~ '://' AND "storageKey" !~ '^/')) IS FALSE) v
UNION ALL
SELECT 'driver_document_files_legacy_url_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_document_files" WHERE ("legacyUrl" IS NULL OR btrim("legacyUrl") <> '') IS FALSE) v
UNION ALL
SELECT 'driver_document_files_stored_metadata_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_document_files" WHERE ("storageKey" IS NULL OR ("mimeType" IS NOT NULL AND "sizeBytes" IS NOT NULL)) IS FALSE) v
UNION ALL
SELECT 'driver_document_files_metadata_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_document_files" WHERE (("mimeType" IS NULL OR btrim("mimeType") <> '') AND ("sizeBytes" IS NULL OR "sizeBytes" > 0) AND ("contentSha256" IS NULL OR "contentSha256" ~ '^[0-9a-f]{64}$')) IS FALSE) v
UNION ALL
SELECT 'vehicle_documents_vehicleId_category_current_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "vehicleId", "category" FROM "vehicle_documents" WHERE "isCurrent" = true GROUP BY "vehicleId", "category" HAVING count(*) > 1) v
UNION ALL
SELECT 'vehicle_documents_version_positive_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "vehicle_documents" WHERE ("version" > 0) IS FALSE) v
UNION ALL
SELECT 'vehicle_documents_expiry_after_issue_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "vehicle_documents" WHERE ("expiresAt" IS NULL OR "issuedAt" IS NULL OR "expiresAt" > "issuedAt") IS FALSE) v
UNION ALL
SELECT 'vehicle_history_document_action_chk'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "vehicle_history" WHERE ("documentId" IS NULL OR "action" IN ('DOCUMENT_ADDED', 'DOCUMENT_REPLACED', 'DOCUMENT_UNDER_REVIEW', 'DOCUMENT_VERIFIED', 'DOCUMENT_REJECTED', 'DOCUMENT_EXPIRED')) IS FALSE) v
UNION ALL
SELECT 'operator_licence_renewals_one_pending_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "tvdeOperatorId" FROM "operator_licence_renewals" WHERE "status" = 'PENDING' GROUP BY "tvdeOperatorId" HAVING count(*) > 1) v
UNION ALL
SELECT 'rides_driverProfileId_active_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "driverProfileId" FROM "rides" WHERE "driverProfileId" IS NOT NULL AND "status" IN ('DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'ACCEPTED', 'EMERGENCY') GROUP BY "driverProfileId" HAVING count(*) > 1) v
UNION ALL
SELECT 'rides_customerId_active_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "customerId" FROM "rides" WHERE "status" IN ('REQUESTED', 'SEARCHING', 'DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'ACCEPTED', 'EMERGENCY') GROUP BY "customerId" HAVING count(*) > 1) v
UNION ALL
SELECT 'ride_assignments_active_ride_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "rideId" FROM "ride_assignments" WHERE "status" IN ('OFFERED', 'ACCEPTED', 'ACTIVE') GROUP BY "rideId" HAVING count(*) > 1) v
UNION ALL
SELECT 'ride_assignments_active_driver_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "driverProfileId" FROM "ride_assignments" WHERE "status" = 'ACTIVE' GROUP BY "driverProfileId" HAVING count(*) > 1) v
UNION ALL
SELECT 'rides_passenger_count_check'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "rides" WHERE ("passengerCount" >= 1 AND "passengerCount" <= 20) IS FALSE) v
UNION ALL
SELECT 'rides_pickup_coordinates_check'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "rides" WHERE ("pickupLatitude" BETWEEN -90 AND 90 AND "pickupLongitude" BETWEEN -180 AND 180) IS FALSE) v
UNION ALL
SELECT 'rides_dropoff_coordinates_check'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "rides" WHERE ("dropoffLatitude" BETWEEN -90 AND 90 AND "dropoffLongitude" BETWEEN -180 AND 180) IS FALSE) v
UNION ALL
SELECT 'rides_fare_nonnegative_check'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "rides" WHERE ("estimatedFare" >= 0 AND ("finalFare" IS NULL OR "finalFare" >= 0)) IS FALSE) v
UNION ALL
SELECT 'rides_version_nonnegative_check'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "rides" WHERE ("version" >= 0) IS FALSE) v
UNION ALL
SELECT 'wallets_balance_non_negative'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "wallets" WHERE ("balance" >= 0) IS FALSE) v
UNION ALL
SELECT 'wallet_transactions_amount_non_zero'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "wallet_transactions" WHERE ("amount" <> 0) IS FALSE) v
UNION ALL
SELECT 'wallet_transactions_reward_has_referral'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "wallet_transactions" WHERE ("type" <> 'REFERRAL_REWARD' OR "referralId" IS NOT NULL) IS FALSE) v
UNION ALL
SELECT 'referrals_not_self'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "referrals" WHERE ("referrerId" <> "refereeId") IS FALSE) v
UNION ALL
SELECT 'referrals_qualified_has_details'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "referrals" WHERE ("status" NOT IN ('QUALIFIED', 'REWARDED') OR ("qualifiedAt" IS NOT NULL AND "referrerRewardAmount" IS NOT NULL AND "refereeRewardAmount" IS NOT NULL AND "rewardCurrency" IS NOT NULL)) IS FALSE) v
UNION ALL
SELECT 'referrals_rewarded_has_time'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "referrals" WHERE (("status" = 'REWARDED') = ("rewardedAt" IS NOT NULL)) IS FALSE) v
UNION ALL
SELECT 'referrals_voided_has_reason'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "referrals" WHERE ("status" <> 'VOIDED' OR "voidReason" IS NOT NULL) IS FALSE) v
UNION ALL
SELECT 'referrals_reward_amounts_non_negative'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "referrals" WHERE (COALESCE("referrerRewardAmount", 0) >= 0 AND COALESCE("refereeRewardAmount", 0) >= 0) IS FALSE) v
UNION ALL
SELECT 'referral_program_config_singleton'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "referral_program_config" WHERE ("id" = 'default') IS FALSE) v
UNION ALL
SELECT 'referral_program_config_amounts_non_negative'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "referral_program_config" WHERE ("referrerRewardAmount" >= 0 AND "refereeRewardAmount" >= 0 AND "minQualifyingFare" >= 0) IS FALSE) v
UNION ALL
SELECT 'referral_program_config_periods_positive'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "referral_program_config" WHERE ("qualificationWindowDays" > 0 AND "rewardCapWindowDays" > 0 AND "maxRewardsPerReferrer" > 0) IS FALSE) v
UNION ALL
SELECT 'users_custom_referral_code_format'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "users" WHERE ("customReferralCode" IS NULL OR ("customReferralCode" ~ '^[A-Z0-9][A-Z0-9-]{2,18}[A-Z0-9]$' AND "customReferralCode" !~ '^DL' AND "customReferralCode" NOT LIKE 'DEV-%')) IS FALSE) v
UNION ALL
SELECT 'driver_document_files_role_matches_type (trigger)'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT f."id" FROM "driver_document_files" f JOIN "driver_document_records" r ON r."id" = f."documentRecordId"
     WHERE (r."type" IN ('DRIVING_LICENCE', 'IDENTITY_DOCUMENT') AND f."role" = 'SINGLE' AND f."legacyUrl" IS NULL)
        OR (r."type" IN ('DRIVER_SELFIE', 'PROOF_OF_ADDRESS', 'TAX_ID') AND f."role" <> 'SINGLE')) v
UNION ALL
SELECT 'operator_members.permissions NOT NULL'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "operator_members" WHERE "permissions" IS NULL) v
UNION ALL
SELECT 'driver_eligibility_overrides.reasonCodes NOT NULL'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT 1 FROM "driver_eligibility_overrides" WHERE "reasonCodes" IS NULL) v
  LOOP
    IF m0_row.violating_rows > 0 THEN
      m0_bad := m0_bad || E'\n  ' || m0_row.invariant || ': ' || m0_row.violating_rows || ' violating row(s)';
    END IF;
  END LOOP;
  IF m0_bad <> '' THEN
    RAISE EXCEPTION 'M0 aborted: existing data violates invariants (run preflight.sql for detail):%', m0_bad
      USING ERRCODE = 'check_violation';
  END IF;
END
$mig$;

-- ─── 2. Partial unique indexes ────────────────────────────────────────────────────────────────
-- A User has at most one non-REMOVED OperatorMember (manager.prisma). Relaxed by ADR-014 in M7.
CREATE UNIQUE INDEX IF NOT EXISTS "operator_members_userId_live_key"
  ON "operator_members"("userId")
  WHERE "status" <> 'REMOVED';
-- One current document per (operator, type).
CREATE UNIQUE INDEX IF NOT EXISTS "tvde_operator_documents_operatorId_type_current_key"
  ON "tvde_operator_documents"("operatorId", "type")
  WHERE "isCurrent";
-- A Driver has at most one live association (assignments.prisma).
CREATE UNIQUE INDEX IF NOT EXISTS "driver_operator_associations_driverProfileId_live_key"
  ON "driver_operator_associations"("driverProfileId")
  WHERE "status" IN ('ACTIVE', 'SUSPENDED', 'TERMINATION_REQUESTED');
-- One open request per (driver, operator).
CREATE UNIQUE INDEX IF NOT EXISTS "driver_operator_associations_driver_operator_pending_key"
  ON "driver_operator_associations"("driverProfileId", "tvdeOperatorId")
  WHERE "status" IN ('INVITED', 'PENDING_ACCEPTANCE', 'PENDING_REVIEW');
-- A Driver has at most one live assignment (assignments.prisma).
CREATE UNIQUE INDEX IF NOT EXISTS "driver_vehicle_assignments_driverProfileId_live_key"
  ON "driver_vehicle_assignments"("driverProfileId")
  WHERE "status" IN ('ACTIVE', 'SUSPENDED');
-- A Vehicle has at most one live assignment.
CREATE UNIQUE INDEX IF NOT EXISTS "driver_vehicle_assignments_vehicleId_live_key"
  ON "driver_vehicle_assignments"("vehicleId")
  WHERE "status" IN ('ACTIVE', 'SUSPENDED');
-- At most one ACTIVE override per (driver, kind) (eligibility.prisma).
CREATE UNIQUE INDEX IF NOT EXISTS "driver_eligibility_overrides_driverProfileId_kind_active_key"
  ON "driver_eligibility_overrides"("driverProfileId", "kind")
  WHERE "status" = 'ACTIVE';
-- One current record per (driver, type).
CREATE UNIQUE INDEX IF NOT EXISTS "driver_document_records_one_current_key"
  ON "driver_document_records"("driverProfileId", "type")
  WHERE "isCurrent";
-- One current document per (vehicle, category).
CREATE UNIQUE INDEX IF NOT EXISTS "vehicle_documents_vehicleId_category_current_key"
  ON "vehicle_documents"("vehicleId", "category")
  WHERE "isCurrent" = true;
-- One PENDING renewal per Operator (tvde.prisma).
CREATE UNIQUE INDEX IF NOT EXISTS "operator_licence_renewals_one_pending_key"
  ON "operator_licence_renewals"("tvdeOperatorId")
  WHERE "status" = 'PENDING';
-- A Driver has at most one active ride; mirrors ACTIVE_DRIVER_RIDE_STATUSES.
CREATE UNIQUE INDEX IF NOT EXISTS "rides_driverProfileId_active_key"
  ON "rides"("driverProfileId")
  WHERE "driverProfileId" IS NOT NULL AND "status" IN ('DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'ACCEPTED', 'EMERGENCY');
-- A Customer has at most one open ride (SCHEDULED excluded); mirrors ACTIVE_CUSTOMER_RIDE_STATUSES.
CREATE UNIQUE INDEX IF NOT EXISTS "rides_customerId_active_key"
  ON "rides"("customerId")
  WHERE "status" IN ('REQUESTED', 'SEARCHING', 'DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'ACCEPTED', 'EMERGENCY');
-- A Ride has at most one live assignment.
CREATE UNIQUE INDEX IF NOT EXISTS "ride_assignments_active_ride_key"
  ON "ride_assignments"("rideId")
  WHERE "status" IN ('OFFERED', 'ACCEPTED', 'ACTIVE');
-- A Driver has at most one ACTIVE assignment.
CREATE UNIQUE INDEX IF NOT EXISTS "ride_assignments_active_driver_key"
  ON "ride_assignments"("driverProfileId")
  WHERE "status" = 'ACTIVE';

-- ─── 3. CHECK constraints (NOT VALID, then VALIDATE) ──────────────────────────────────────────
-- Defensive; column is NOT NULL.
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'operator_members_permissions_not_null_chk' AND conrelid = '"operator_members"'::regclass) THEN
    ALTER TABLE "operator_members" ADD CONSTRAINT "operator_members_permissions_not_null_chk"
      CHECK ("permissions" IS NOT NULL) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "operator_members" VALIDATE CONSTRAINT "operator_members_permissions_not_null_chk";
-- ACTIVE needs both consents.
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_operator_associations_active_needs_consent_chk' AND conrelid = '"driver_operator_associations"'::regclass) THEN
    ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_active_needs_consent_chk"
      CHECK ("status" <> 'ACTIVE' OR ("driverConsentAt" IS NOT NULL AND "operatorApprovedAt" IS NOT NULL)) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_operator_associations" VALIDATE CONSTRAINT "driver_operator_associations_active_needs_consent_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_operator_associations_termination_request_chk' AND conrelid = '"driver_operator_associations"'::regclass) THEN
    ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_termination_request_chk"
      CHECK ("status" <> 'TERMINATION_REQUESTED' OR ("terminationRequestedAt" IS NOT NULL AND "terminationRequestedByParty" IS NOT NULL)) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_operator_associations" VALIDATE CONSTRAINT "driver_operator_associations_termination_request_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_operator_associations_signed_contract_chk' AND conrelid = '"driver_operator_associations"'::regclass) THEN
    ALTER TABLE "driver_operator_associations" ADD CONSTRAINT "driver_operator_associations_signed_contract_chk"
      CHECK ("contractStatus" <> 'SIGNED' OR ("contractSignedAt" IS NOT NULL AND "contractReference" IS NOT NULL)) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_operator_associations" VALIDATE CONSTRAINT "driver_operator_associations_signed_contract_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_registrations_invitation_requires_method_check' AND conrelid = '"driver_registrations"'::regclass) THEN
    ALTER TABLE "driver_registrations" ADD CONSTRAINT "driver_registrations_invitation_requires_method_check"
      CHECK ("invitationId" IS NULL OR "method" = 'OPERATOR_INVITED') NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_registrations" VALIDATE CONSTRAINT "driver_registrations_invitation_requires_method_check";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_invitations_accepted_consistency_check' AND conrelid = '"driver_invitations"'::regclass) THEN
    ALTER TABLE "driver_invitations" ADD CONSTRAINT "driver_invitations_accepted_consistency_check"
      CHECK (("status" = 'ACCEPTED') = ("acceptedUserId" IS NOT NULL AND "acceptedAt" IS NOT NULL) AND ("acceptedUserId" IS NULL) = ("acceptedAt" IS NULL)) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_invitations" VALIDATE CONSTRAINT "driver_invitations_accepted_consistency_check";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_operator_contracts_content_chk' AND conrelid = '"driver_operator_contracts"'::regclass) THEN
    ALTER TABLE "driver_operator_contracts" ADD CONSTRAINT "driver_operator_contracts_content_chk"
      CHECK ("version" >= 1 AND "sizeBytes" > 0 AND "contentSha256" ~ '^[0-9a-f]{64}$' AND "storageKey" !~* '^[a-z][a-z0-9+.-]*:') NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_operator_contracts" VALIDATE CONSTRAINT "driver_operator_contracts_content_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_operator_contract_acceptances_snapshot_chk' AND conrelid = '"driver_operator_contract_acceptances"'::regclass) THEN
    ALTER TABLE "driver_operator_contract_acceptances" ADD CONSTRAINT "driver_operator_contract_acceptances_snapshot_chk"
      CHECK ("contractVersionSnapshot" >= 1 AND "contentSha256Snapshot" ~ '^[0-9a-f]{64}$') NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_operator_contract_acceptances" VALIDATE CONSTRAINT "driver_operator_contract_acceptances_snapshot_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_vehicle_assignments_suspension_chk' AND conrelid = '"driver_vehicle_assignments"'::regclass) THEN
    ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_suspension_chk"
      CHECK ("status" <> 'SUSPENDED' OR ("suspendedAt" IS NOT NULL AND "suspensionReason" IS NOT NULL)) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_vehicle_assignments" VALIDATE CONSTRAINT "driver_vehicle_assignments_suspension_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_vehicle_assignments_closure_chk' AND conrelid = '"driver_vehicle_assignments"'::regclass) THEN
    ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_closure_chk"
      CHECK ("status" NOT IN ('TERMINATED', 'REPLACED') OR ("terminatedAt" IS NOT NULL AND "terminationReason" IS NOT NULL)) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_vehicle_assignments" VALIDATE CONSTRAINT "driver_vehicle_assignments_closure_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_vehicle_assignments_replacement_chain_chk' AND conrelid = '"driver_vehicle_assignments"'::regclass) THEN
    ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_replacement_chain_chk"
      CHECK ("previousAssignmentId" IS NULL OR "previousAssignmentId" <> "id") NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_vehicle_assignments" VALIDATE CONSTRAINT "driver_vehicle_assignments_replacement_chain_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_eligibility_overrides_window_chk' AND conrelid = '"driver_eligibility_overrides"'::regclass) THEN
    ALTER TABLE "driver_eligibility_overrides" ADD CONSTRAINT "driver_eligibility_overrides_window_chk"
      CHECK ("expiresAt" IS NULL OR "expiresAt" > "startsAt") NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_eligibility_overrides" VALIDATE CONSTRAINT "driver_eligibility_overrides_window_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_eligibility_overrides_kind_chk' AND conrelid = '"driver_eligibility_overrides"'::regclass) THEN
    ALTER TABLE "driver_eligibility_overrides" ADD CONSTRAINT "driver_eligibility_overrides_kind_chk"
      CHECK (("kind" = 'BLOCK' AND cardinality("reasonCodes") = 0) OR ("kind" = 'EXEMPTION' AND cardinality("reasonCodes") > 0)) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_eligibility_overrides" VALIDATE CONSTRAINT "driver_eligibility_overrides_kind_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_eligibility_overrides_revoked_chk' AND conrelid = '"driver_eligibility_overrides"'::regclass) THEN
    ALTER TABLE "driver_eligibility_overrides" ADD CONSTRAINT "driver_eligibility_overrides_revoked_chk"
      CHECK ("status" <> 'REVOKED' OR "revokedAt" IS NOT NULL) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_eligibility_overrides" VALIDATE CONSTRAINT "driver_eligibility_overrides_revoked_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_eligibility_overrides_expired_chk' AND conrelid = '"driver_eligibility_overrides"'::regclass) THEN
    ALTER TABLE "driver_eligibility_overrides" ADD CONSTRAINT "driver_eligibility_overrides_expired_chk"
      CHECK ("status" <> 'EXPIRED' OR "expiresAt" IS NOT NULL) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_eligibility_overrides" VALIDATE CONSTRAINT "driver_eligibility_overrides_expired_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_document_records_version_chk' AND conrelid = '"driver_document_records"'::regclass) THEN
    ALTER TABLE "driver_document_records" ADD CONSTRAINT "driver_document_records_version_chk"
      CHECK ("version" >= 1) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_document_records" VALIDATE CONSTRAINT "driver_document_records_version_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_document_records_dates_chk' AND conrelid = '"driver_document_records"'::regclass) THEN
    ALTER TABLE "driver_document_records" ADD CONSTRAINT "driver_document_records_dates_chk"
      CHECK ("issuedAt" IS NULL OR "expiresAt" IS NULL OR "expiresAt" > "issuedAt") NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_document_records" VALIDATE CONSTRAINT "driver_document_records_dates_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_document_records_reviewer_chk' AND conrelid = '"driver_document_records"'::regclass) THEN
    ALTER TABLE "driver_document_records" ADD CONSTRAINT "driver_document_records_reviewer_chk"
      CHECK ("reviewedById" IS NULL OR "reviewedAt" IS NOT NULL) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_document_records" VALIDATE CONSTRAINT "driver_document_records_reviewer_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_document_records_superseded_chk' AND conrelid = '"driver_document_records"'::regclass) THEN
    ALTER TABLE "driver_document_records" ADD CONSTRAINT "driver_document_records_superseded_chk"
      CHECK (NOT ("isCurrent" AND "status" = 'SUPERSEDED')) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_document_records" VALIDATE CONSTRAINT "driver_document_records_superseded_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_document_records_reconciliation_chk' AND conrelid = '"driver_document_records"'::regclass) THEN
    ALTER TABLE "driver_document_records" ADD CONSTRAINT "driver_document_records_reconciliation_chk"
      CHECK (NOT "reconciliationRequired" OR ("reconciliationReason" IS NOT NULL AND btrim("reconciliationReason") <> '')) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_document_records" VALIDATE CONSTRAINT "driver_document_records_reconciliation_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_document_files_one_location_chk' AND conrelid = '"driver_document_files"'::regclass) THEN
    ALTER TABLE "driver_document_files" ADD CONSTRAINT "driver_document_files_one_location_chk"
      CHECK (num_nonnulls("storageKey", "legacyUrl") = 1) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_document_files" VALIDATE CONSTRAINT "driver_document_files_one_location_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_document_files_storage_key_chk' AND conrelid = '"driver_document_files"'::regclass) THEN
    ALTER TABLE "driver_document_files" ADD CONSTRAINT "driver_document_files_storage_key_chk"
      CHECK ("storageKey" IS NULL OR (btrim("storageKey") <> '' AND "storageKey" !~ '://' AND "storageKey" !~ '^/')) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_document_files" VALIDATE CONSTRAINT "driver_document_files_storage_key_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_document_files_legacy_url_chk' AND conrelid = '"driver_document_files"'::regclass) THEN
    ALTER TABLE "driver_document_files" ADD CONSTRAINT "driver_document_files_legacy_url_chk"
      CHECK ("legacyUrl" IS NULL OR btrim("legacyUrl") <> '') NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_document_files" VALIDATE CONSTRAINT "driver_document_files_legacy_url_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_document_files_stored_metadata_chk' AND conrelid = '"driver_document_files"'::regclass) THEN
    ALTER TABLE "driver_document_files" ADD CONSTRAINT "driver_document_files_stored_metadata_chk"
      CHECK ("storageKey" IS NULL OR ("mimeType" IS NOT NULL AND "sizeBytes" IS NOT NULL)) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_document_files" VALIDATE CONSTRAINT "driver_document_files_stored_metadata_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'driver_document_files_metadata_chk' AND conrelid = '"driver_document_files"'::regclass) THEN
    ALTER TABLE "driver_document_files" ADD CONSTRAINT "driver_document_files_metadata_chk"
      CHECK (("mimeType" IS NULL OR btrim("mimeType") <> '') AND ("sizeBytes" IS NULL OR "sizeBytes" > 0) AND ("contentSha256" IS NULL OR "contentSha256" ~ '^[0-9a-f]{64}$')) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "driver_document_files" VALIDATE CONSTRAINT "driver_document_files_metadata_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vehicle_documents_version_positive_chk' AND conrelid = '"vehicle_documents"'::regclass) THEN
    ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_version_positive_chk"
      CHECK ("version" > 0) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "vehicle_documents" VALIDATE CONSTRAINT "vehicle_documents_version_positive_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vehicle_documents_expiry_after_issue_chk' AND conrelid = '"vehicle_documents"'::regclass) THEN
    ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_expiry_after_issue_chk"
      CHECK ("expiresAt" IS NULL OR "issuedAt" IS NULL OR "expiresAt" > "issuedAt") NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "vehicle_documents" VALIDATE CONSTRAINT "vehicle_documents_expiry_after_issue_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vehicle_history_document_action_chk' AND conrelid = '"vehicle_history"'::regclass) THEN
    ALTER TABLE "vehicle_history" ADD CONSTRAINT "vehicle_history_document_action_chk"
      CHECK ("documentId" IS NULL OR "action" IN ('DOCUMENT_ADDED', 'DOCUMENT_REPLACED', 'DOCUMENT_UNDER_REVIEW', 'DOCUMENT_VERIFIED', 'DOCUMENT_REJECTED', 'DOCUMENT_EXPIRED')) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "vehicle_history" VALIDATE CONSTRAINT "vehicle_history_document_action_chk";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rides_passenger_count_check' AND conrelid = '"rides"'::regclass) THEN
    ALTER TABLE "rides" ADD CONSTRAINT "rides_passenger_count_check"
      CHECK ("passengerCount" >= 1 AND "passengerCount" <= 20) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "rides" VALIDATE CONSTRAINT "rides_passenger_count_check";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rides_pickup_coordinates_check' AND conrelid = '"rides"'::regclass) THEN
    ALTER TABLE "rides" ADD CONSTRAINT "rides_pickup_coordinates_check"
      CHECK ("pickupLatitude" BETWEEN -90 AND 90 AND "pickupLongitude" BETWEEN -180 AND 180) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "rides" VALIDATE CONSTRAINT "rides_pickup_coordinates_check";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rides_dropoff_coordinates_check' AND conrelid = '"rides"'::regclass) THEN
    ALTER TABLE "rides" ADD CONSTRAINT "rides_dropoff_coordinates_check"
      CHECK ("dropoffLatitude" BETWEEN -90 AND 90 AND "dropoffLongitude" BETWEEN -180 AND 180) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "rides" VALIDATE CONSTRAINT "rides_dropoff_coordinates_check";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rides_fare_nonnegative_check' AND conrelid = '"rides"'::regclass) THEN
    ALTER TABLE "rides" ADD CONSTRAINT "rides_fare_nonnegative_check"
      CHECK ("estimatedFare" >= 0 AND ("finalFare" IS NULL OR "finalFare" >= 0)) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "rides" VALIDATE CONSTRAINT "rides_fare_nonnegative_check";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rides_version_nonnegative_check' AND conrelid = '"rides"'::regclass) THEN
    ALTER TABLE "rides" ADD CONSTRAINT "rides_version_nonnegative_check"
      CHECK ("version" >= 0) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "rides" VALIDATE CONSTRAINT "rides_version_nonnegative_check";
-- The database refuses a negative balance (users.prisma).
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallets_balance_non_negative' AND conrelid = '"wallets"'::regclass) THEN
    ALTER TABLE "wallets" ADD CONSTRAINT "wallets_balance_non_negative"
      CHECK ("balance" >= 0) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "wallets" VALIDATE CONSTRAINT "wallets_balance_non_negative";
-- Ledger amount is never zero.
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallet_transactions_amount_non_zero' AND conrelid = '"wallet_transactions"'::regclass) THEN
    ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_amount_non_zero"
      CHECK ("amount" <> 0) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "wallet_transactions" VALIDATE CONSTRAINT "wallet_transactions_amount_non_zero";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallet_transactions_reward_has_referral' AND conrelid = '"wallet_transactions"'::regclass) THEN
    ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_reward_has_referral"
      CHECK ("type" <> 'REFERRAL_REWARD' OR "referralId" IS NOT NULL) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "wallet_transactions" VALIDATE CONSTRAINT "wallet_transactions_reward_has_referral";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'referrals_not_self' AND conrelid = '"referrals"'::regclass) THEN
    ALTER TABLE "referrals" ADD CONSTRAINT "referrals_not_self"
      CHECK ("referrerId" <> "refereeId") NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "referrals" VALIDATE CONSTRAINT "referrals_not_self";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'referrals_qualified_has_details' AND conrelid = '"referrals"'::regclass) THEN
    ALTER TABLE "referrals" ADD CONSTRAINT "referrals_qualified_has_details"
      CHECK ("status" NOT IN ('QUALIFIED', 'REWARDED') OR ("qualifiedAt" IS NOT NULL AND "referrerRewardAmount" IS NOT NULL AND "refereeRewardAmount" IS NOT NULL AND "rewardCurrency" IS NOT NULL)) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "referrals" VALIDATE CONSTRAINT "referrals_qualified_has_details";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'referrals_rewarded_has_time' AND conrelid = '"referrals"'::regclass) THEN
    ALTER TABLE "referrals" ADD CONSTRAINT "referrals_rewarded_has_time"
      CHECK (("status" = 'REWARDED') = ("rewardedAt" IS NOT NULL)) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "referrals" VALIDATE CONSTRAINT "referrals_rewarded_has_time";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'referrals_voided_has_reason' AND conrelid = '"referrals"'::regclass) THEN
    ALTER TABLE "referrals" ADD CONSTRAINT "referrals_voided_has_reason"
      CHECK ("status" <> 'VOIDED' OR "voidReason" IS NOT NULL) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "referrals" VALIDATE CONSTRAINT "referrals_voided_has_reason";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'referrals_reward_amounts_non_negative' AND conrelid = '"referrals"'::regclass) THEN
    ALTER TABLE "referrals" ADD CONSTRAINT "referrals_reward_amounts_non_negative"
      CHECK (COALESCE("referrerRewardAmount", 0) >= 0 AND COALESCE("refereeRewardAmount", 0) >= 0) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "referrals" VALIDATE CONSTRAINT "referrals_reward_amounts_non_negative";
-- Exactly one config row (referrals.prisma).
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'referral_program_config_singleton' AND conrelid = '"referral_program_config"'::regclass) THEN
    ALTER TABLE "referral_program_config" ADD CONSTRAINT "referral_program_config_singleton"
      CHECK ("id" = 'default') NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "referral_program_config" VALIDATE CONSTRAINT "referral_program_config_singleton";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'referral_program_config_amounts_non_negative' AND conrelid = '"referral_program_config"'::regclass) THEN
    ALTER TABLE "referral_program_config" ADD CONSTRAINT "referral_program_config_amounts_non_negative"
      CHECK ("referrerRewardAmount" >= 0 AND "refereeRewardAmount" >= 0 AND "minQualifyingFare" >= 0) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "referral_program_config" VALIDATE CONSTRAINT "referral_program_config_amounts_non_negative";
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'referral_program_config_periods_positive' AND conrelid = '"referral_program_config"'::regclass) THEN
    ALTER TABLE "referral_program_config" ADD CONSTRAINT "referral_program_config_periods_positive"
      CHECK ("qualificationWindowDays" > 0 AND "rewardCapWindowDays" > 0 AND "maxRewardsPerReferrer" > 0) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "referral_program_config" VALIDATE CONSTRAINT "referral_program_config_periods_positive";
-- Vanity codes cannot enter the generated "DL…" space (users.prisma).
DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_custom_referral_code_format' AND conrelid = '"users"'::regclass) THEN
    ALTER TABLE "users" ADD CONSTRAINT "users_custom_referral_code_format"
      CHECK ("customReferralCode" IS NULL OR ("customReferralCode" ~ '^[A-Z0-9][A-Z0-9-]{2,18}[A-Z0-9]$' AND "customReferralCode" !~ '^DL' AND "customReferralCode" NOT LIKE 'DEV-%')) NOT VALID;
  END IF;
END $mig$;
ALTER TABLE "users" VALIDATE CONSTRAINT "users_custom_referral_code_format";

-- ─── 3b. NOT NULL on scalar-list columns (Prisma emits them nullable; the old chain had NOT NULL) ──
ALTER TABLE "operator_members" ALTER COLUMN "permissions" SET NOT NULL;
ALTER TABLE "driver_eligibility_overrides" ALTER COLUMN "reasonCodes" SET NOT NULL;

-- ─── 4. Append-only / immutability guards (functions + triggers) ──────────────────────────────
-- CREATE OR REPLACE / DROP TRIGGER IF EXISTS: re-runnable, and a no-op in effect on databases that
-- were built from the pre-squash migration chain and already have them.

CREATE OR REPLACE FUNCTION "driver_operator_association_events_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD."actorUserId" IS NOT NULL
     AND NEW."actorUserId" IS NULL
     AND (to_jsonb(NEW) - 'actorUserId') = (to_jsonb(OLD) - 'actorUserId') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'driver_operator_association_events is append-only: % rejected', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
DROP TRIGGER IF EXISTS "driver_operator_association_events_append_only" ON "driver_operator_association_events";
CREATE TRIGGER "driver_operator_association_events_append_only"
  BEFORE UPDATE OR DELETE ON "driver_operator_association_events"
  FOR EACH ROW EXECUTE FUNCTION "driver_operator_association_events_guard"();

CREATE OR REPLACE FUNCTION "driver_operator_association_events_truncate_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'driver_operator_association_events is append-only: TRUNCATE rejected'
    USING ERRCODE = 'restrict_violation';
END;
$$;
DROP TRIGGER IF EXISTS "driver_operator_association_events_no_truncate" ON "driver_operator_association_events";
CREATE TRIGGER "driver_operator_association_events_no_truncate"
  BEFORE TRUNCATE ON "driver_operator_association_events"
  FOR EACH STATEMENT EXECUTE FUNCTION "driver_operator_association_events_truncate_guard"();

CREATE OR REPLACE FUNCTION "driver_operator_contract_acceptances_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'driver_operator_contract_acceptances is immutable: % rejected', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
DROP TRIGGER IF EXISTS "driver_operator_contract_acceptances_immutable" ON "driver_operator_contract_acceptances";
CREATE TRIGGER "driver_operator_contract_acceptances_immutable"
  BEFORE UPDATE OR DELETE ON "driver_operator_contract_acceptances"
  FOR EACH ROW EXECUTE FUNCTION "driver_operator_contract_acceptances_guard"();

CREATE OR REPLACE FUNCTION "driver_operator_contract_acceptances_truncate_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'driver_operator_contract_acceptances is immutable: TRUNCATE rejected'
    USING ERRCODE = 'restrict_violation';
END;
$$;
DROP TRIGGER IF EXISTS "driver_operator_contract_acceptances_no_truncate" ON "driver_operator_contract_acceptances";
CREATE TRIGGER "driver_operator_contract_acceptances_no_truncate"
  BEFORE TRUNCATE ON "driver_operator_contract_acceptances"
  FOR EACH STATEMENT EXECUTE FUNCTION "driver_operator_contract_acceptances_truncate_guard"();

CREATE OR REPLACE FUNCTION "driver_operator_contracts_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'driver_operator_contracts: a contract version cannot be deleted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."tvdeOperatorId" IS DISTINCT FROM OLD."tvdeOperatorId"
     OR NEW."version" IS DISTINCT FROM OLD."version"
     OR NEW."storageKey" IS DISTINCT FROM OLD."storageKey"
     OR NEW."fileName" IS DISTINCT FROM OLD."fileName"
     OR NEW."mimeType" IS DISTINCT FROM OLD."mimeType"
     OR NEW."sizeBytes" IS DISTINCT FROM OLD."sizeBytes"
     OR NEW."contentSha256" IS DISTINCT FROM OLD."contentSha256"
     OR NEW."uploadedById" IS DISTINCT FROM OLD."uploadedById"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'driver_operator_contracts: contract content is immutable; publish a new version'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS "driver_operator_contracts_immutable" ON "driver_operator_contracts";
CREATE TRIGGER "driver_operator_contracts_immutable"
  BEFORE UPDATE OR DELETE ON "driver_operator_contracts"
  FOR EACH ROW EXECUTE FUNCTION "driver_operator_contracts_guard"();

CREATE OR REPLACE FUNCTION "driver_operator_contracts_truncate_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'driver_operator_contracts: contract versions cannot be truncated'
    USING ERRCODE = 'restrict_violation';
END;
$$;
DROP TRIGGER IF EXISTS "driver_operator_contracts_no_truncate" ON "driver_operator_contracts";
CREATE TRIGGER "driver_operator_contracts_no_truncate"
  BEFORE TRUNCATE ON "driver_operator_contracts"
  FOR EACH STATEMENT EXECUTE FUNCTION "driver_operator_contracts_truncate_guard"();

CREATE OR REPLACE FUNCTION "driver_document_records_identity_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."driverProfileId", NEW."type", NEW."version")
     IS DISTINCT FROM (OLD."driverProfileId", OLD."type", OLD."version") THEN
    RAISE EXCEPTION 'driverProfileId, type and version of a driver document record are immutable'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS "driver_document_records_identity_immutable" ON "driver_document_records";
CREATE TRIGGER "driver_document_records_identity_immutable"
  BEFORE UPDATE OF "driverProfileId", "type", "version" ON "driver_document_records"
  FOR EACH ROW EXECUTE FUNCTION "driver_document_records_identity_guard"();

CREATE OR REPLACE FUNCTION "driver_document_files_role_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  record_type "DriverDocumentType";
BEGIN
  SELECT "type" INTO record_type
    FROM "driver_document_records" WHERE "id" = NEW."documentRecordId";

  -- No such record: the foreign key rejects the row.
  IF record_type IS NULL THEN
    RETURN NEW;
  END IF;

  IF (record_type IN ('DRIVING_LICENCE', 'IDENTITY_DOCUMENT')
        AND NEW."role" = 'SINGLE' AND NEW."legacyUrl" IS NULL)
     OR (record_type IN ('DRIVER_SELFIE', 'PROOF_OF_ADDRESS', 'TAX_ID')
        AND NEW."role" <> 'SINGLE') THEN
    RAISE EXCEPTION 'file role % is not allowed for a % document', NEW."role", record_type
      USING ERRCODE = 'check_violation', CONSTRAINT = 'driver_document_files_role_type_chk';
  END IF;

  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS "driver_document_files_role_matches_type" ON "driver_document_files";
CREATE TRIGGER "driver_document_files_role_matches_type"
  BEFORE INSERT OR UPDATE OF "role", "documentRecordId" ON "driver_document_files"
  FOR EACH ROW EXECUTE FUNCTION "driver_document_files_role_guard"();

-- ─── 5. Reference data lost in the squash: the single referral program config row ─────────────
-- Created disabled with both rewards at 0.00 (the old add_referral_model migration did the same).
-- ON CONFLICT DO NOTHING: databases that already have the row, or an admin-edited one, are untouched.
INSERT INTO "referral_program_config" ("id", "updatedAt") VALUES ('default', now())
  ON CONFLICT ("id") DO NOTHING;

RESET lock_timeout;
RESET statement_timeout;
