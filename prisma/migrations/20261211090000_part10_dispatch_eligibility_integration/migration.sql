-- Part 10 — Dispatch Integration: audit actions for dispatch restriction, Redis invalidation,
-- pre-dispatch rejection and eligibility restoration. Additive and forward-only.

ALTER TYPE "DriverEligibilityAuditAction" ADD VALUE IF NOT EXISTS 'DISPATCH_RESTRICTED';
ALTER TYPE "DriverEligibilityAuditAction" ADD VALUE IF NOT EXISTS 'REDIS_INVALIDATED';
ALTER TYPE "DriverEligibilityAuditAction" ADD VALUE IF NOT EXISTS 'PRE_DISPATCH_REJECTED';
ALTER TYPE "DriverEligibilityAuditAction" ADD VALUE IF NOT EXISTS 'ELIGIBILITY_RESTORED';
