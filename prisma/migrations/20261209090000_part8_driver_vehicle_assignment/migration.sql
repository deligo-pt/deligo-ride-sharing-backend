-- Part 8 — Driver-Vehicle Assignment: lifecycle columns and relations.
--
-- This migration only adds enum values and columns. The partial unique indexes and check
-- constraints that reference the new enum values live in the next migration, because PostgreSQL
-- does not allow a transaction to use an enum value added in the same transaction.
--
-- Existing rows are preserved. `status` keeps PENDING as a documented legacy value; the default
-- for new Part 8 assignments becomes ACTIVE.

-- AlterEnum
ALTER TYPE "DriverVehicleAssignmentStatus" ADD VALUE 'SUSPENDED';
ALTER TYPE "DriverVehicleAssignmentStatus" ADD VALUE 'REPLACED';

-- AlterTable
ALTER TABLE "driver_vehicle_assignments" ADD COLUMN     "notes" TEXT,
ADD COLUMN     "previousAssignmentId" TEXT,
ADD COLUMN     "suspendedAt" TIMESTAMP(3),
ADD COLUMN     "suspendedById" TEXT,
ADD COLUMN     "suspensionReason" TEXT,
ADD COLUMN     "tvdeOperatorId" TEXT,
ALTER COLUMN "status" SET DEFAULT 'ACTIVE';

-- CreateIndex
CREATE UNIQUE INDEX "driver_vehicle_assignments_previousAssignmentId_key" ON "driver_vehicle_assignments"("previousAssignmentId");

-- CreateIndex
CREATE INDEX "driver_vehicle_assignments_tvdeOperatorId_status_idx" ON "driver_vehicle_assignments"("tvdeOperatorId", "status");

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_tvdeOperatorId_fkey" FOREIGN KEY ("tvdeOperatorId") REFERENCES "tvde_operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_suspendedById_fkey" FOREIGN KEY ("suspendedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignments" ADD CONSTRAINT "driver_vehicle_assignments_previousAssignmentId_fkey" FOREIGN KEY ("previousAssignmentId") REFERENCES "driver_vehicle_assignments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
