import { Prisma, type DriverFinanceCheck } from '@prisma/client';
import prisma from '../../config/db';
import { config } from '../../config';
import { LEDGER_ACCOUNT_CODES } from '../wallet/wallet.constant';
import { LEDGER_SOURCE } from './earning.constant';

/**
 * Compares earnings, adjustments, reservations and payouts with each other and with the ledger
 * (§23.6). It reports; it never changes money. A finding that disappears is resolved, one that
 * keeps coming back is escalated.
 */

interface Finding {
  check: DriverFinanceCheck;
  subjectType: string;
  subjectId: string;
  expected: string | null;
  actual: string | null;
}

/** Lists only the rows that disagree. A reversed journal no longer counts as posted. */
const findMismatches = (): Promise<Finding[]> =>
  prisma.$queryRaw<Finding[]>(Prisma.sql`
  WITH posted AS (
    SELECT t."sourceType", t."sourceId", sum(e."creditAmount" - e."debitAmount") AS "amount"
      FROM "ledger_transactions" t
      JOIN "ledger_entries" e ON e."ledgerTransactionId" = t."id"
      JOIN "ledger_accounts" a ON a."id" = e."accountId" AND a."accountCode" = ${LEDGER_ACCOUNT_CODES.DRIVER_PAYABLE}
     WHERE t."status" = 'COMPLETED'
       AND t."sourceType" IN (${LEDGER_SOURCE.EARNING}, ${LEDGER_SOURCE.ADJUSTMENT}, ${LEDGER_SOURCE.PAYOUT})
     GROUP BY 1, 2
  ), allocated AS (
    SELECT "earningId",
           COALESCE(sum("amount") FILTER (WHERE "status" = 'ACTIVE'), 0) AS "reserved",
           COALESCE(sum("amount") FILTER (WHERE "status" = 'CONSUMED'), 0) AS "paid"
      FROM "driver_payout_allocations" GROUP BY 1
  ), adjusted AS (
    SELECT "earningId", sum("amount") AS "amount"
      FROM "driver_earning_adjustments" WHERE "status" = 'APPLIED' GROUP BY 1
  )
  SELECT CASE WHEN p."amount" IS NULL THEN 'MISSING_LEDGER_POSTING' ELSE 'LEDGER_AMOUNT_MISMATCH' END AS "check",
         'DRIVER_EARNING' AS "subjectType", d."id" AS "subjectId",
         d."netEarningAmount"::text AS "expected", p."amount"::text AS "actual"
    FROM "driver_earnings" d
    LEFT JOIN posted p ON p."sourceType" = ${LEDGER_SOURCE.EARNING} AND p."sourceId" = d."id"
   WHERE d."payoutResponsibility" = 'PLATFORM' AND d."netEarningAmount" <> COALESCE(p."amount", 0)
  UNION ALL
  SELECT CASE WHEN p."amount" IS NULL THEN 'MISSING_LEDGER_POSTING' ELSE 'LEDGER_AMOUNT_MISMATCH' END,
         'DRIVER_EARNING_ADJUSTMENT', j."id", j."amount"::text, p."amount"::text
    FROM "driver_earning_adjustments" j
    JOIN "driver_earnings" d ON d."id" = j."earningId"
    LEFT JOIN posted p ON p."sourceType" = ${LEDGER_SOURCE.ADJUSTMENT} AND p."sourceId" = j."id"
   WHERE j."status" = 'APPLIED' AND d."payoutResponsibility" = 'PLATFORM' AND j."amount" <> COALESCE(p."amount", 0)
  UNION ALL
  SELECT 'PAYOUT_LEDGER_MISMATCH', 'DRIVER_PAYOUT', o."id", o."paidAmount"::text, (-p."amount")::text
    FROM "driver_payouts" o
    LEFT JOIN posted p ON p."sourceType" = ${LEDGER_SOURCE.PAYOUT} AND p."sourceId" = o."id"
   WHERE o."paidAmount" <> -COALESCE(p."amount", 0)
  UNION ALL
  SELECT 'ADJUSTMENT_MISMATCH', 'DRIVER_EARNING', d."id", COALESCE(s."amount", 0)::text, d."adjustmentAmount"::text
    FROM "driver_earnings" d LEFT JOIN adjusted s ON s."earningId" = d."id"
   WHERE d."adjustmentAmount" <> COALESCE(s."amount", 0)
  UNION ALL
  SELECT 'PAYABLE_BALANCE_MISMATCH', 'DRIVER_EARNING', d."id",
         'reserved ' || COALESCE(l."reserved", 0) || ', paid ' || COALESCE(l."paid", 0),
         'reserved ' || d."reservedAmount" || ', paid ' || d."paidAmount"
    FROM "driver_earnings" d LEFT JOIN allocated l ON l."earningId" = d."id"
   WHERE d."reservedAmount" <> COALESCE(l."reserved", 0) OR d."paidAmount" <> COALESCE(l."paid", 0)
  UNION ALL
  SELECT 'STALE_RESERVATION', 'DRIVER_PAYOUT', o."id", NULL, o."payoutStatus"::text
    FROM "driver_payouts" o
   WHERE o."payoutStatus" IN ('SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED')
     AND EXISTS (SELECT 1 FROM "driver_payout_allocations" l WHERE l."payoutId" = o."id" AND l."status" = 'ACTIVE')
  UNION ALL
  SELECT 'UNCERTAIN_PAYOUT', 'DRIVER_PAYOUT', o."id", NULL, o."reviewReason"
    FROM "driver_payouts" o
   WHERE o."payoutStatus" = 'REQUIRES_REVIEW' OR o."reviewReason" LIKE 'PROVIDER_REPORTED_%'`);

const keyOf = (row: Pick<Finding, 'check' | 'subjectType' | 'subjectId'>): string =>
  `${row.check}|${row.subjectType}|${row.subjectId}`;

const record = async (finding: Finding, now: Date, isNewRun: Date): Promise<void> => {
  const { check, subjectType, subjectId, expected, actual } = finding;
  const values = { expectedValue: expected, actualValue: actual };
  const open = await prisma.driverFinanceReconciliationRecord.findFirst({
    where: { check, subjectType, subjectId, status: { not: 'RESOLVED' } },
  });
  if (!open) {
    await prisma.driverFinanceReconciliationRecord
      .create({ data: { check, subjectType, subjectId, ...values } })
      .catch((err: { code?: string }) => {
        if (err.code !== 'P2002') throw err;
      });
    return;
  }
  // Another worker already counted this finding in the current interval.
  const counted = open.lastSeenAt > isNewRun;
  const occurrences = open.occurrences + (counted ? 0 : 1);
  const escalate = open.status === 'OPEN' && occurrences >= config.driverEarnings.escalateAfterRuns;
  await prisma.driverFinanceReconciliationRecord.update({
    where: { id: open.id },
    data: {
      ...values,
      occurrences,
      lastSeenAt: counted ? undefined : now,
      ...(escalate && { status: 'ESCALATED', escalatedAt: now }),
    },
  });
  if (escalate) console.error('[driver-earnings] reconciliation finding escalated', keyOf(finding));
};

/** Returns the number of current findings. */
const run = async (): Promise<number> => {
  const now = new Date();
  const isNewRun = new Date(
    now.getTime() - (config.driverEarnings.reconciliationIntervalMinutes * 60_000) / 2,
  );
  const findings = await findMismatches();
  for (const finding of findings) await record(finding, now, isNewRun);

  const current = new Set(findings.map(keyOf));
  const open = await prisma.driverFinanceReconciliationRecord.findMany({
    where: { status: { not: 'RESOLVED' }, check: { not: 'REFUND_REVIEW_REQUIRED' } },
  });
  const gone = open.filter((row) => !current.has(keyOf(row))).map((row) => row.id);
  if (gone.length > 0) {
    await prisma.driverFinanceReconciliationRecord.updateMany({
      where: { id: { in: gone } },
      data: { status: 'RESOLVED', resolvedAt: now },
    });
  }
  return findings.length;
};

export const EarningReconciliationService = { run };
