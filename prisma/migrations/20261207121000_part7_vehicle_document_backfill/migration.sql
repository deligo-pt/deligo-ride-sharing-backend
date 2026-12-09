-- Part 7 legacy backfill.
-- Existing vehicles keep their rows and status. The old registration/insurance URL columns are
-- mirrored into current VehicleDocument versions so the new document model does not lose evidence.
-- Vehicles with no legacy document URL simply have no backfilled document row.

WITH legacy_vehicles AS (
  SELECT
    v."id" AS vehicle_id,
    v."approvalStatus" AS vehicle_status,
    v."createdAt" AS created_at,
    v."updatedAt" AS updated_at,
    v."reviewedAt" AS reviewed_at,
    v."reviewedById" AS reviewed_by_id,
    v."adminNote" AS admin_note,
    v."registrationDocumentUrl" AS registration_url,
    v."registrationExpiryDate" AS registration_expires_at,
    v."insuranceDocumentUrl" AS insurance_url,
    v."insuranceExpiryDate" AS insurance_expires_at,
    COALESCE(
      v."createdById",
      op."userId",
      assignment_owner."userId",
      (
        SELECT u."id"
        FROM "users" u
        WHERE u."role" IN ('SUPER_ADMIN', 'ADMIN')
          AND u."isDeleted" = false
        ORDER BY CASE WHEN u."role" = 'SUPER_ADMIN' THEN 0 ELSE 1 END
        LIMIT 1
      )
    ) AS uploaded_by_id
  FROM "vehicles" v
  LEFT JOIN "tvde_operators" op ON op."id" = v."tvdeOperatorId"
  LEFT JOIN LATERAL (
    SELECT u."id" AS "userId"
    FROM "driver_vehicle_assignments" a
    JOIN "driver_profiles" dp ON dp."id" = a."driverProfileId"
    JOIN "users" u ON u."id" = dp."userId"
    WHERE a."vehicleId" = v."id"
    ORDER BY
      CASE WHEN a."status" = 'ACTIVE' THEN 0 ELSE 1 END,
      a."createdAt" DESC
    LIMIT 1
  ) assignment_owner ON true
)
INSERT INTO "vehicle_documents" (
  "id",
  "vehicleId",
  "category",
  "label",
  "documentNumber",
  "fileUrl",
  "issuedAt",
  "expiresAt",
  "version",
  "isCurrent",
  "status",
  "uploadedById",
  "submittedAt",
  "reviewedById",
  "reviewedAt",
  "rejectionReason",
  "createdAt",
  "updatedAt"
)
SELECT
  gen_random_uuid()::text,
  lv.vehicle_id,
  'VEHICLE_REGISTRATION_CERTIFICATE'::"VehicleDocumentCategory",
  NULL,
  NULL,
  lv.registration_url,
  NULL,
  lv.registration_expires_at,
  1,
  true,
  CASE
    WHEN lv.vehicle_status IN ('APPROVED', 'SUSPENDED') THEN 'VERIFIED'::"DocumentVerificationStatus"
    WHEN lv.vehicle_status = 'REJECTED' THEN 'REJECTED'::"DocumentVerificationStatus"
    ELSE 'SUBMITTED'::"DocumentVerificationStatus"
  END,
  lv.uploaded_by_id,
  lv.created_at,
  lv.reviewed_by_id,
  CASE
    WHEN lv.vehicle_status IN ('APPROVED', 'SUSPENDED', 'REJECTED') THEN lv.reviewed_at
    ELSE NULL
  END,
  CASE
    WHEN lv.vehicle_status = 'REJECTED' THEN lv.admin_note
    ELSE NULL
  END,
  lv.created_at,
  lv.updated_at
FROM legacy_vehicles lv
WHERE lv.registration_url IS NOT NULL
  AND lv.uploaded_by_id IS NOT NULL;

WITH legacy_vehicles AS (
  SELECT
    v."id" AS vehicle_id,
    v."approvalStatus" AS vehicle_status,
    v."createdAt" AS created_at,
    v."updatedAt" AS updated_at,
    v."reviewedAt" AS reviewed_at,
    v."reviewedById" AS reviewed_by_id,
    v."adminNote" AS admin_note,
    v."insuranceDocumentUrl" AS insurance_url,
    v."insuranceExpiryDate" AS insurance_expires_at,
    COALESCE(
      v."createdById",
      op."userId",
      assignment_owner."userId",
      (
        SELECT u."id"
        FROM "users" u
        WHERE u."role" IN ('SUPER_ADMIN', 'ADMIN')
          AND u."isDeleted" = false
        ORDER BY CASE WHEN u."role" = 'SUPER_ADMIN' THEN 0 ELSE 1 END
        LIMIT 1
      )
    ) AS uploaded_by_id
  FROM "vehicles" v
  LEFT JOIN "tvde_operators" op ON op."id" = v."tvdeOperatorId"
  LEFT JOIN LATERAL (
    SELECT u."id" AS "userId"
    FROM "driver_vehicle_assignments" a
    JOIN "driver_profiles" dp ON dp."id" = a."driverProfileId"
    JOIN "users" u ON u."id" = dp."userId"
    WHERE a."vehicleId" = v."id"
    ORDER BY
      CASE WHEN a."status" = 'ACTIVE' THEN 0 ELSE 1 END,
      a."createdAt" DESC
    LIMIT 1
  ) assignment_owner ON true
)
INSERT INTO "vehicle_documents" (
  "id",
  "vehicleId",
  "category",
  "label",
  "documentNumber",
  "fileUrl",
  "issuedAt",
  "expiresAt",
  "version",
  "isCurrent",
  "status",
  "uploadedById",
  "submittedAt",
  "reviewedById",
  "reviewedAt",
  "rejectionReason",
  "createdAt",
  "updatedAt"
)
SELECT
  gen_random_uuid()::text,
  lv.vehicle_id,
  'INSURANCE_CERTIFICATE'::"VehicleDocumentCategory",
  NULL,
  NULL,
  lv.insurance_url,
  NULL,
  lv.insurance_expires_at,
  1,
  true,
  CASE
    WHEN lv.vehicle_status IN ('APPROVED', 'SUSPENDED') THEN 'VERIFIED'::"DocumentVerificationStatus"
    WHEN lv.vehicle_status = 'REJECTED' THEN 'REJECTED'::"DocumentVerificationStatus"
    ELSE 'SUBMITTED'::"DocumentVerificationStatus"
  END,
  lv.uploaded_by_id,
  lv.created_at,
  lv.reviewed_by_id,
  CASE
    WHEN lv.vehicle_status IN ('APPROVED', 'SUSPENDED', 'REJECTED') THEN lv.reviewed_at
    ELSE NULL
  END,
  CASE
    WHEN lv.vehicle_status = 'REJECTED' THEN lv.admin_note
    ELSE NULL
  END,
  lv.created_at,
  lv.updated_at
FROM legacy_vehicles lv
WHERE lv.insurance_url IS NOT NULL
  AND lv.uploaded_by_id IS NOT NULL;

-- Legacy lifecycle timestamps. Nothing is deleted or reclassified; only the new columns are filled
-- where their meaning is unambiguous.
UPDATE "vehicles"
SET
  "submittedAt" = CASE
    WHEN "approvalStatus" <> 'DRAFT' AND "submittedAt" IS NULL THEN "createdAt"
    ELSE "submittedAt"
  END,
  "approvedAt" = CASE
    WHEN "approvalStatus" IN ('APPROVED', 'SUSPENDED') AND "approvedAt" IS NULL
      THEN COALESCE("reviewedAt", "createdAt")
    ELSE "approvedAt"
  END,
  "rejectionReason" = CASE
    WHEN "approvalStatus" = 'REJECTED' AND "rejectionReason" IS NULL THEN "adminNote"
    ELSE "rejectionReason"
  END,
  "suspensionReason" = CASE
    WHEN "approvalStatus" = 'SUSPENDED' AND "suspensionReason" IS NULL THEN "adminNote"
    ELSE "suspensionReason"
  END;

-- One initial history row per legacy vehicle, so every vehicle has an attributable starting point.
INSERT INTO "vehicle_history" (
  "id",
  "vehicleId",
  "documentId",
  "action",
  "fromStatus",
  "toStatus",
  "fromDocumentStatus",
  "toDocumentStatus",
  "actorId",
  "actorRole",
  "reason",
  "metadata",
  "createdAt"
)
SELECT
  gen_random_uuid()::text,
  v."id",
  NULL,
  'CREATED'::"VehicleHistoryAction",
  NULL,
  v."approvalStatus",
  NULL,
  NULL,
  NULL,
  'SYSTEM',
  NULL,
  jsonb_build_object('source', 'legacy-backfill'),
  v."createdAt"
FROM "vehicles" v;

-- Document rows created from the legacy URL columns get one verification-history row each.
INSERT INTO "vehicle_history" (
  "id",
  "vehicleId",
  "documentId",
  "action",
  "fromStatus",
  "toStatus",
  "fromDocumentStatus",
  "toDocumentStatus",
  "actorId",
  "actorRole",
  "reason",
  "metadata",
  "createdAt"
)
SELECT
  gen_random_uuid()::text,
  vd."vehicleId",
  vd."id",
  'DOCUMENT_ADDED'::"VehicleHistoryAction",
  NULL,
  NULL,
  NULL,
  vd."status",
  NULL,
  'SYSTEM',
  NULL,
  jsonb_build_object('source', 'legacy-backfill', 'category', vd."category"),
  vd."createdAt"
FROM "vehicle_documents" vd;
