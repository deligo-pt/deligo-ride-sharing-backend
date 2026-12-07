-- Part 7 follow-up: the first schema migration omitted the registration document number column.
-- It is nullable, so adding it is safe for existing rows.

ALTER TABLE "vehicles"
ADD COLUMN "registrationNumber" TEXT;
