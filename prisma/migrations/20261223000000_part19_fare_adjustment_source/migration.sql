-- Part 19: an approved Part 16 fare adjustment changes the earning.
ALTER TYPE "DriverEarningAdjustmentSource" ADD VALUE IF NOT EXISTS 'FARE_ADJUSTMENT';
