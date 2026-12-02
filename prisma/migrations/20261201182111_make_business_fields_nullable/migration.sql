-- AlterTable
ALTER TABLE "tvde_operators" ALTER COLUMN "legalCompanyName" DROP NOT NULL,
ALTER COLUMN "companyRegistrationNum" DROP NOT NULL,
ALTER COLUMN "nif" DROP NOT NULL,
ALTER COLUMN "registeredAddress" DROP NOT NULL,
ALTER COLUMN "contactEmail" DROP NOT NULL,
ALTER COLUMN "contactPhone" DROP NOT NULL,
ALTER COLUMN "imtLicenceNumber" DROP NOT NULL,
ALTER COLUMN "representativeName" DROP NOT NULL,
ALTER COLUMN "representativeEmail" DROP NOT NULL;
