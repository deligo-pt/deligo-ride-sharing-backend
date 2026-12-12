/**
 * Recalculates Drivers whose eligibility changed only because time passed: a licence, document,
 * certificate, contract, criminal-record validity or override that expired with no request to
 * notice it. Dispatch already re-checks live, so this keeps the stored state, history, audit,
 * the online switch and Redis truthful.
 *
 * "Newly expired" needs no watermark of its own: a Driver is due when something expired after
 * their eligibility was last calculated, so a missed run is picked up by the next one.
 */
import prisma from '../../config/db';
import { EligibilityService } from '../driver/eligibility.service';
import { EligibilityManagementService } from './eligibility.service';

const BATCH_SIZE = 200;

const findDueDriverProfileIds = async (now: Date, after: string): Promise<string[]> => {
  // Columns are `timestamp without time zone` holding UTC.
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    WITH clock AS (SELECT (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC') AS now),
    live AS (
      SELECT * FROM "driver_operator_associations"
      WHERE "status" IN ('ACTIVE', 'SUSPENDED', 'TERMINATION_REQUESTED')
    ),
    assigned AS (
      SELECT a."driverProfileId" AS driver_id, v.*
      FROM "driver_vehicle_assignments" a
      JOIN "vehicles" v ON v."id" = a."vehicleId"
      WHERE a."status" = 'ACTIVE'
    ),
    sources AS (
      SELECT a."driverProfileId" AS id, o."licenceExpiresAt" AS expired_at
      FROM live a JOIN "tvde_operators" o ON o."id" = a."tvdeOperatorId"
      UNION ALL
      SELECT a."driverProfileId", a."contractEndDate" FROM live a WHERE a."contractRequired"
      UNION ALL
      SELECT p."id", x.expired_at FROM "driver_profiles" p
      CROSS JOIN LATERAL (VALUES
        (p."licenseExpiresAt"), (p."imtRegistrationExpiresAt"), (p."criminalRecordValidUntil")
      ) AS x(expired_at)
      UNION ALL
      SELECT d."driverProfileId", x.expired_at FROM "driver_documents" d
      CROSS JOIN LATERAL (VALUES
        (d."drivingLicenseExpiresAt"), (d."nationalIdExpiresAt"),
        (d."proofOfAddressExpiresAt"), (d."taxIdExpiresAt")
      ) AS x(expired_at)
      UNION ALL
      SELECT r."driverProfileId", r."expiresAt" FROM "driver_document_records" r
      WHERE r."isCurrent"
      UNION ALL
      SELECT v.driver_id, x.expired_at FROM assigned v
      CROSS JOIN LATERAL (VALUES
        (v."registrationExpiryDate"), (v."insuranceExpiryDate"),
        (v."inspectionExpiryDate"), (v."tvdeRegistrationExpiryDate")
      ) AS x(expired_at)
      UNION ALL
      SELECT v.driver_id, d."expiresAt" FROM assigned v
      JOIN "vehicle_documents" d ON d."vehicleId" = v."id" AND d."isCurrent"
    )
    SELECT DISTINCT s.id
    FROM sources s
    CROSS JOIN clock
    JOIN "driver_profiles" p ON p."id" = s.id AND NOT p."isDeleted"
    LEFT JOIN "driver_eligibility" e ON e."driverProfileId" = s.id
    WHERE s.expired_at <= clock.now
      AND (e."calculatedAt" IS NULL OR e."calculatedAt" < s.expired_at)
      AND s.id > ${after}
    ORDER BY s.id
    LIMIT ${BATCH_SIZE}
  `;
  return rows.map((row) => row.id);
};

/** Marks lapsed overrides EXPIRED (audited), which re-evaluates their Drivers. */
const expireOverrides = async (now: Date): Promise<number> => {
  const lapsed = await prisma.driverEligibilityOverride.findMany({
    where: { status: 'ACTIVE', expiresAt: { not: null, lte: now } },
    select: { driverProfileId: true },
    distinct: ['driverProfileId'],
  });
  for (const { driverProfileId } of lapsed) {
    await EligibilityManagementService.syncExpiredOverrides(driverProfileId);
  }
  return lapsed.length;
};

const run = async (now = new Date()) => {
  const overrideDrivers = await expireOverrides(now);

  let reevaluated = 0;
  let cursor = '';
  for (;;) {
    const ids = await findDueDriverProfileIds(now, cursor);
    if (ids.length === 0) break;
    await EligibilityService.observeDriverProfiles(ids, 'EXPIRY_SWEEP');
    reevaluated += ids.length;
    cursor = ids[ids.length - 1];
  }

  return { overrideDrivers, reevaluated };
};

export const EligibilitySweepService = { run };
