-- Part 8 — Assignment API permissions and append-only audit history.

-- CreateEnum
CREATE TYPE "DriverVehicleAssignmentAction" AS ENUM ('CREATED', 'REPLACED', 'SUSPENDED', 'REACTIVATED', 'TERMINATED');

-- AlterEnum
-- Fleet Manager permissions for the assignment module. The Operator owner implicitly holds all of
-- them. Existing permissions are unchanged.
ALTER TYPE "FleetManagerPermission" ADD VALUE 'ASSIGNMENT_VIEW';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'ASSIGNMENT_CREATE';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'ASSIGNMENT_UPDATE';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'ASSIGNMENT_SUSPEND';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'ASSIGNMENT_REACTIVATE';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'ASSIGNMENT_TERMINATE';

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

-- CreateIndex
CREATE INDEX "driver_vehicle_assignment_history_assignmentId_createdAt_idx" ON "driver_vehicle_assignment_history"("assignmentId", "createdAt");

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignment_history" ADD CONSTRAINT "driver_vehicle_assignment_history_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "driver_vehicle_assignments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_vehicle_assignment_history" ADD CONSTRAINT "driver_vehicle_assignment_history_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
