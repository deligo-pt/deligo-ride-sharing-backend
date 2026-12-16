-- M0 PRE-FLIGHT: read-only. Run on the target database BEFORE the migration.
-- Every row must show violating_rows = 0. Safe in production: SELECT only, no locks beyond ACCESS SHARE.
-- Generated from the same spec as migration.sql (62 checks), so the two cannot disagree.
SELECT invariant, violating_rows
FROM (
SELECT 'operator_members_userId_tvdeOperatorId_live_key'::text AS invariant, count(*)::bigint AS violating_rows FROM (SELECT "userId", "tvdeOperatorId" FROM "operator_members" WHERE "status" <> 'REMOVED' GROUP BY "userId", "tvdeOperatorId" HAVING count(*) > 1) v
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
) r
WHERE violating_rows > 0
ORDER BY invariant;
-- Empty result = clean. To see the offending rows of one invariant, run its inner SELECT below.

-- [operator_members_userId_tvdeOperatorId_live_key]
-- SELECT "userId", "tvdeOperatorId" FROM "operator_members" WHERE "status" <> 'REMOVED' GROUP BY "userId", "tvdeOperatorId" HAVING count(*) > 1;
-- [operator_members_permissions_not_null_chk]
-- SELECT 1 FROM "operator_members" WHERE ("permissions" IS NOT NULL) IS FALSE;
-- [tvde_operator_documents_operatorId_type_current_key]
-- SELECT "operatorId", "type" FROM "tvde_operator_documents" WHERE "isCurrent" GROUP BY "operatorId", "type" HAVING count(*) > 1;
-- [driver_operator_associations_driverProfileId_live_key]
-- SELECT "driverProfileId" FROM "driver_operator_associations" WHERE "status" IN ('ACTIVE', 'SUSPENDED', 'TERMINATION_REQUESTED') GROUP BY "driverProfileId" HAVING count(*) > 1;
-- [driver_operator_associations_driver_operator_pending_key]
-- SELECT "driverProfileId", "tvdeOperatorId" FROM "driver_operator_associations" WHERE "status" IN ('INVITED', 'PENDING_ACCEPTANCE', 'PENDING_REVIEW') GROUP BY "driverProfileId", "tvdeOperatorId" HAVING count(*) > 1;
-- [driver_operator_associations_active_needs_consent_chk]
-- SELECT 1 FROM "driver_operator_associations" WHERE ("status" <> 'ACTIVE' OR ("driverConsentAt" IS NOT NULL AND "operatorApprovedAt" IS NOT NULL)) IS FALSE;
-- [driver_operator_associations_termination_request_chk]
-- SELECT 1 FROM "driver_operator_associations" WHERE ("status" <> 'TERMINATION_REQUESTED' OR ("terminationRequestedAt" IS NOT NULL AND "terminationRequestedByParty" IS NOT NULL)) IS FALSE;
-- [driver_operator_associations_signed_contract_chk]
-- SELECT 1 FROM "driver_operator_associations" WHERE ("contractStatus" <> 'SIGNED' OR ("contractSignedAt" IS NOT NULL AND "contractReference" IS NOT NULL)) IS FALSE;
-- [driver_registrations_invitation_requires_method_check]
-- SELECT 1 FROM "driver_registrations" WHERE ("invitationId" IS NULL OR "method" = 'OPERATOR_INVITED') IS FALSE;
-- [driver_invitations_accepted_consistency_check]
-- SELECT 1 FROM "driver_invitations" WHERE (("status" = 'ACCEPTED') = ("acceptedUserId" IS NOT NULL AND "acceptedAt" IS NOT NULL) AND ("acceptedUserId" IS NULL) = ("acceptedAt" IS NULL)) IS FALSE;
-- [driver_operator_contracts_content_chk]
-- SELECT 1 FROM "driver_operator_contracts" WHERE ("version" >= 1 AND "sizeBytes" > 0 AND "contentSha256" ~ '^[0-9a-f]{64}$' AND "storageKey" !~* '^[a-z][a-z0-9+.-]*:') IS FALSE;
-- [driver_operator_contract_acceptances_snapshot_chk]
-- SELECT 1 FROM "driver_operator_contract_acceptances" WHERE ("contractVersionSnapshot" >= 1 AND "contentSha256Snapshot" ~ '^[0-9a-f]{64}$') IS FALSE;
-- [driver_vehicle_assignments_driverProfileId_live_key]
-- SELECT "driverProfileId" FROM "driver_vehicle_assignments" WHERE "status" IN ('ACTIVE', 'SUSPENDED') GROUP BY "driverProfileId" HAVING count(*) > 1;
-- [driver_vehicle_assignments_vehicleId_live_key]
-- SELECT "vehicleId" FROM "driver_vehicle_assignments" WHERE "status" IN ('ACTIVE', 'SUSPENDED') GROUP BY "vehicleId" HAVING count(*) > 1;
-- [driver_vehicle_assignments_suspension_chk]
-- SELECT 1 FROM "driver_vehicle_assignments" WHERE ("status" <> 'SUSPENDED' OR ("suspendedAt" IS NOT NULL AND "suspensionReason" IS NOT NULL)) IS FALSE;
-- [driver_vehicle_assignments_closure_chk]
-- SELECT 1 FROM "driver_vehicle_assignments" WHERE ("status" NOT IN ('TERMINATED', 'REPLACED') OR ("terminatedAt" IS NOT NULL AND "terminationReason" IS NOT NULL)) IS FALSE;
-- [driver_vehicle_assignments_replacement_chain_chk]
-- SELECT 1 FROM "driver_vehicle_assignments" WHERE ("previousAssignmentId" IS NULL OR "previousAssignmentId" <> "id") IS FALSE;
-- [driver_eligibility_overrides_driverProfileId_kind_active_key]
-- SELECT "driverProfileId", "kind" FROM "driver_eligibility_overrides" WHERE "status" = 'ACTIVE' GROUP BY "driverProfileId", "kind" HAVING count(*) > 1;
-- [driver_eligibility_overrides_window_chk]
-- SELECT 1 FROM "driver_eligibility_overrides" WHERE ("expiresAt" IS NULL OR "expiresAt" > "startsAt") IS FALSE;
-- [driver_eligibility_overrides_kind_chk]
-- SELECT 1 FROM "driver_eligibility_overrides" WHERE (("kind" = 'BLOCK' AND cardinality("reasonCodes") = 0) OR ("kind" = 'EXEMPTION' AND cardinality("reasonCodes") > 0)) IS FALSE;
-- [driver_eligibility_overrides_revoked_chk]
-- SELECT 1 FROM "driver_eligibility_overrides" WHERE ("status" <> 'REVOKED' OR "revokedAt" IS NOT NULL) IS FALSE;
-- [driver_eligibility_overrides_expired_chk]
-- SELECT 1 FROM "driver_eligibility_overrides" WHERE ("status" <> 'EXPIRED' OR "expiresAt" IS NOT NULL) IS FALSE;
-- [driver_document_records_one_current_key]
-- SELECT "driverProfileId", "type" FROM "driver_document_records" WHERE "isCurrent" GROUP BY "driverProfileId", "type" HAVING count(*) > 1;
-- [driver_document_records_version_chk]
-- SELECT 1 FROM "driver_document_records" WHERE ("version" >= 1) IS FALSE;
-- [driver_document_records_dates_chk]
-- SELECT 1 FROM "driver_document_records" WHERE ("issuedAt" IS NULL OR "expiresAt" IS NULL OR "expiresAt" > "issuedAt") IS FALSE;
-- [driver_document_records_reviewer_chk]
-- SELECT 1 FROM "driver_document_records" WHERE ("reviewedById" IS NULL OR "reviewedAt" IS NOT NULL) IS FALSE;
-- [driver_document_records_superseded_chk]
-- SELECT 1 FROM "driver_document_records" WHERE (NOT ("isCurrent" AND "status" = 'SUPERSEDED')) IS FALSE;
-- [driver_document_records_reconciliation_chk]
-- SELECT 1 FROM "driver_document_records" WHERE (NOT "reconciliationRequired" OR ("reconciliationReason" IS NOT NULL AND btrim("reconciliationReason") <> '')) IS FALSE;
-- [driver_document_files_one_location_chk]
-- SELECT 1 FROM "driver_document_files" WHERE (num_nonnulls("storageKey", "legacyUrl") = 1) IS FALSE;
-- [driver_document_files_storage_key_chk]
-- SELECT 1 FROM "driver_document_files" WHERE ("storageKey" IS NULL OR (btrim("storageKey") <> '' AND "storageKey" !~ '://' AND "storageKey" !~ '^/')) IS FALSE;
-- [driver_document_files_legacy_url_chk]
-- SELECT 1 FROM "driver_document_files" WHERE ("legacyUrl" IS NULL OR btrim("legacyUrl") <> '') IS FALSE;
-- [driver_document_files_stored_metadata_chk]
-- SELECT 1 FROM "driver_document_files" WHERE ("storageKey" IS NULL OR ("mimeType" IS NOT NULL AND "sizeBytes" IS NOT NULL)) IS FALSE;
-- [driver_document_files_metadata_chk]
-- SELECT 1 FROM "driver_document_files" WHERE (("mimeType" IS NULL OR btrim("mimeType") <> '') AND ("sizeBytes" IS NULL OR "sizeBytes" > 0) AND ("contentSha256" IS NULL OR "contentSha256" ~ '^[0-9a-f]{64}$')) IS FALSE;
-- [vehicle_documents_vehicleId_category_current_key]
-- SELECT "vehicleId", "category" FROM "vehicle_documents" WHERE "isCurrent" = true GROUP BY "vehicleId", "category" HAVING count(*) > 1;
-- [vehicle_documents_version_positive_chk]
-- SELECT 1 FROM "vehicle_documents" WHERE ("version" > 0) IS FALSE;
-- [vehicle_documents_expiry_after_issue_chk]
-- SELECT 1 FROM "vehicle_documents" WHERE ("expiresAt" IS NULL OR "issuedAt" IS NULL OR "expiresAt" > "issuedAt") IS FALSE;
-- [vehicle_history_document_action_chk]
-- SELECT 1 FROM "vehicle_history" WHERE ("documentId" IS NULL OR "action" IN ('DOCUMENT_ADDED', 'DOCUMENT_REPLACED', 'DOCUMENT_UNDER_REVIEW', 'DOCUMENT_VERIFIED', 'DOCUMENT_REJECTED', 'DOCUMENT_EXPIRED')) IS FALSE;
-- [operator_licence_renewals_one_pending_key]
-- SELECT "tvdeOperatorId" FROM "operator_licence_renewals" WHERE "status" = 'PENDING' GROUP BY "tvdeOperatorId" HAVING count(*) > 1;
-- [rides_driverProfileId_active_key]
-- SELECT "driverProfileId" FROM "rides" WHERE "driverProfileId" IS NOT NULL AND "status" IN ('DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'ACCEPTED', 'EMERGENCY') GROUP BY "driverProfileId" HAVING count(*) > 1;
-- [rides_customerId_active_key]
-- SELECT "customerId" FROM "rides" WHERE "status" IN ('REQUESTED', 'SEARCHING', 'DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'ACCEPTED', 'EMERGENCY') GROUP BY "customerId" HAVING count(*) > 1;
-- [ride_assignments_active_ride_key]
-- SELECT "rideId" FROM "ride_assignments" WHERE "status" IN ('OFFERED', 'ACCEPTED', 'ACTIVE') GROUP BY "rideId" HAVING count(*) > 1;
-- [ride_assignments_active_driver_key]
-- SELECT "driverProfileId" FROM "ride_assignments" WHERE "status" = 'ACTIVE' GROUP BY "driverProfileId" HAVING count(*) > 1;
-- [rides_passenger_count_check]
-- SELECT 1 FROM "rides" WHERE ("passengerCount" >= 1 AND "passengerCount" <= 20) IS FALSE;
-- [rides_pickup_coordinates_check]
-- SELECT 1 FROM "rides" WHERE ("pickupLatitude" BETWEEN -90 AND 90 AND "pickupLongitude" BETWEEN -180 AND 180) IS FALSE;
-- [rides_dropoff_coordinates_check]
-- SELECT 1 FROM "rides" WHERE ("dropoffLatitude" BETWEEN -90 AND 90 AND "dropoffLongitude" BETWEEN -180 AND 180) IS FALSE;
-- [rides_fare_nonnegative_check]
-- SELECT 1 FROM "rides" WHERE ("estimatedFare" >= 0 AND ("finalFare" IS NULL OR "finalFare" >= 0)) IS FALSE;
-- [rides_version_nonnegative_check]
-- SELECT 1 FROM "rides" WHERE ("version" >= 0) IS FALSE;
-- [wallets_balance_non_negative]
-- SELECT 1 FROM "wallets" WHERE ("balance" >= 0) IS FALSE;
-- [wallet_transactions_amount_non_zero]
-- SELECT 1 FROM "wallet_transactions" WHERE ("amount" <> 0) IS FALSE;
-- [wallet_transactions_reward_has_referral]
-- SELECT 1 FROM "wallet_transactions" WHERE ("type" <> 'REFERRAL_REWARD' OR "referralId" IS NOT NULL) IS FALSE;
-- [referrals_not_self]
-- SELECT 1 FROM "referrals" WHERE ("referrerId" <> "refereeId") IS FALSE;
-- [referrals_qualified_has_details]
-- SELECT 1 FROM "referrals" WHERE ("status" NOT IN ('QUALIFIED', 'REWARDED') OR ("qualifiedAt" IS NOT NULL AND "referrerRewardAmount" IS NOT NULL AND "refereeRewardAmount" IS NOT NULL AND "rewardCurrency" IS NOT NULL)) IS FALSE;
-- [referrals_rewarded_has_time]
-- SELECT 1 FROM "referrals" WHERE (("status" = 'REWARDED') = ("rewardedAt" IS NOT NULL)) IS FALSE;
-- [referrals_voided_has_reason]
-- SELECT 1 FROM "referrals" WHERE ("status" <> 'VOIDED' OR "voidReason" IS NOT NULL) IS FALSE;
-- [referrals_reward_amounts_non_negative]
-- SELECT 1 FROM "referrals" WHERE (COALESCE("referrerRewardAmount", 0) >= 0 AND COALESCE("refereeRewardAmount", 0) >= 0) IS FALSE;
-- [referral_program_config_singleton]
-- SELECT 1 FROM "referral_program_config" WHERE ("id" = 'default') IS FALSE;
-- [referral_program_config_amounts_non_negative]
-- SELECT 1 FROM "referral_program_config" WHERE ("referrerRewardAmount" >= 0 AND "refereeRewardAmount" >= 0 AND "minQualifyingFare" >= 0) IS FALSE;
-- [referral_program_config_periods_positive]
-- SELECT 1 FROM "referral_program_config" WHERE ("qualificationWindowDays" > 0 AND "rewardCapWindowDays" > 0 AND "maxRewardsPerReferrer" > 0) IS FALSE;
-- [users_custom_referral_code_format]
-- SELECT 1 FROM "users" WHERE ("customReferralCode" IS NULL OR ("customReferralCode" ~ '^[A-Z0-9][A-Z0-9-]{2,18}[A-Z0-9]$' AND "customReferralCode" !~ '^DL' AND "customReferralCode" NOT LIKE 'DEV-%')) IS FALSE;
-- [driver_document_files_role_matches_type (trigger)]
-- SELECT f."id" FROM "driver_document_files" f JOIN "driver_document_records" r ON r."id" = f."documentRecordId" WHERE (r."type" IN ('DRIVING_LICENCE', 'IDENTITY_DOCUMENT') AND f."role" = 'SINGLE' AND f."legacyUrl" IS NULL) OR (r."type" IN ('DRIVER_SELFIE', 'PROOF_OF_ADDRESS', 'TAX_ID') AND f."role" <> 'SINGLE');
-- [operator_members.permissions NOT NULL]
-- SELECT 1 FROM "operator_members" WHERE "permissions" IS NULL;
-- [driver_eligibility_overrides.reasonCodes NOT NULL]
-- SELECT 1 FROM "driver_eligibility_overrides" WHERE "reasonCodes" IS NULL;
