-- Driver Registration Phase 4A: versioned Driver documents.
--
-- Additive only: two enums and two new, empty tables. No existing table, column, enum value or row
-- is changed, and nothing is backfilled. The legacy "driver_documents" table stays as it is.
--
-- The partial unique index, CHECK constraints and TRIGGERS below the generated DDL are
-- hand-written. Prisma cannot express them and "prisma migrate" does not detect them in a drift
-- comparison, so removing one would go unnoticed: scripts/test-driver-document-schema.ts covers
-- each of them.

-- CreateEnum
CREATE TYPE "DriverDocumentType" AS ENUM ('DRIVING_LICENCE', 'IDENTITY_DOCUMENT', 'DRIVER_SELFIE', 'PROOF_OF_ADDRESS', 'TAX_ID');

-- CreateEnum
CREATE TYPE "DriverDocumentFileRole" AS ENUM ('FRONT', 'BACK', 'SINGLE');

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


-- ---------------------------------------------------------------------------------------------
-- Hand-written: at most one current version per driver and document type
-- ---------------------------------------------------------------------------------------------
CREATE UNIQUE INDEX "driver_document_records_one_current_key"
  ON "driver_document_records"("driverProfileId", "type") WHERE "isCurrent";

-- ---------------------------------------------------------------------------------------------
-- Hand-written CHECK constraints
-- ---------------------------------------------------------------------------------------------
ALTER TABLE "driver_document_records"
  ADD CONSTRAINT "driver_document_records_version_chk"
    CHECK ("version" >= 1),
  ADD CONSTRAINT "driver_document_records_dates_chk"
    CHECK ("issuedAt" IS NULL OR "expiresAt" IS NULL OR "expiresAt" > "issuedAt"),
  -- The reverse is allowed: a legacy review has a time but no recorded reviewer.
  ADD CONSTRAINT "driver_document_records_reviewer_chk"
    CHECK ("reviewedById" IS NULL OR "reviewedAt" IS NOT NULL),
  ADD CONSTRAINT "driver_document_records_superseded_chk"
    CHECK (NOT ("isCurrent" AND "status" = 'SUPERSEDED')),
  ADD CONSTRAINT "driver_document_records_reconciliation_chk"
    CHECK (
      NOT "reconciliationRequired"
      OR ("reconciliationReason" IS NOT NULL AND btrim("reconciliationReason") <> '')
    );

ALTER TABLE "driver_document_files"
  ADD CONSTRAINT "driver_document_files_one_location_chk"
    CHECK (num_nonnulls("storageKey", "legacyUrl") = 1),
  ADD CONSTRAINT "driver_document_files_storage_key_chk"
    CHECK (
      "storageKey" IS NULL
      OR (btrim("storageKey") <> '' AND "storageKey" !~ '://' AND "storageKey" !~ '^/')
    ),
  ADD CONSTRAINT "driver_document_files_legacy_url_chk"
    CHECK ("legacyUrl" IS NULL OR btrim("legacyUrl") <> ''),
  ADD CONSTRAINT "driver_document_files_stored_metadata_chk"
    CHECK ("storageKey" IS NULL OR ("mimeType" IS NOT NULL AND "sizeBytes" IS NOT NULL)),
  ADD CONSTRAINT "driver_document_files_metadata_chk"
    CHECK (
      ("mimeType" IS NULL OR btrim("mimeType") <> '')
      AND ("sizeBytes" IS NULL OR "sizeBytes" > 0)
      AND ("contentSha256" IS NULL OR "contentSha256" ~ '^[0-9a-f]{64}$')
    );

-- ---------------------------------------------------------------------------------------------
-- Hand-written TRIGGERS
-- ---------------------------------------------------------------------------------------------
-- 1. Which driver, which document and which version a record is never changes.
CREATE FUNCTION "driver_document_records_identity_guard"() RETURNS trigger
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

CREATE TRIGGER "driver_document_records_identity_immutable"
  BEFORE UPDATE OF "driverProfileId", "type", "version" ON "driver_document_records"
  FOR EACH ROW EXECUTE FUNCTION "driver_document_records_identity_guard"();

-- 2. The file role must fit the document type (a rule across two tables, so not a CHECK). It runs
--    on insert and when the role or the record changes, NOT when a file's location changes: a
--    legacy SINGLE licence file can later be moved to private storage and keep its role.
CREATE FUNCTION "driver_document_files_role_guard"() RETURNS trigger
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

CREATE TRIGGER "driver_document_files_role_matches_type"
  BEFORE INSERT OR UPDATE OF "role", "documentRecordId" ON "driver_document_files"
  FOR EACH ROW EXECUTE FUNCTION "driver_document_files_role_guard"();
