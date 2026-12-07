-- Integration of the dev Driver Registration / association-contract work into
-- Mesbah-part-6-and-7.
--
-- The dev schema introduced three additional Fleet Manager permission values. Part 6 owns the
-- single stored `operator_members.permissions` column (type "FleetManagerPermission"[]), so the
-- dev values are added here instead of adding a second column with a different type.
--
-- The dev "OperatorMemberPermission" enum is still created by
-- 20261207090000_add_association_contracts_schema and is kept in the Prisma schema for
-- compatibility. No application code writes it today.
--
-- Additive only: no table, column, index, constraint or row is changed.

ALTER TYPE "FleetManagerPermission" ADD VALUE 'ASSOCIATION_MANAGE';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'CONTRACT_UPLOAD';
ALTER TYPE "FleetManagerPermission" ADD VALUE 'CONTRACT_ACCEPT';
