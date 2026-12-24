import { Prisma, type OperatorFinanceCheck } from '@prisma/client';
import prisma from '../../config/db';
import { config } from '../../config';
import { LEDGER_ACCOUNT_CODES } from '../wallet/wallet.constant';
import { HOLD_REFERENCE, LEDGER_SOURCE } from './operator-finance.constant';
import { notifyFinanceAdmins } from './operator-finance.notification';

/**
 * Compares revenue, adjustments, reservations and settlements with each other and with the ledger
 * (§9.3, §24). It reports; it never changes money. A finding that disappears is resolved, one that
 * keeps coming back is escalated. Some findings also block settlements of that Operator.
 */

interface Finding {
  operatorId: string;
  check: OperatorFinanceCheck;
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
      JOIN "ledger_accounts" a ON a."id" = e."accountId" AND a."accountCode" = ${LEDGER_ACCOUNT_CODES.OPERATOR_PAYABLE}
     WHERE t."status" = 'COMPLETED'
       AND t."sourceType" IN (${LEDGER_SOURCE.REVENUE}, ${LEDGER_SOURCE.ADJUSTMENT}, ${LEDGER_SOURCE.SETTLEMENT})
     GROUP BY 1, 2
  ), allocated AS (
    SELECT COALESCE("operatorRevenueId", "adjustmentId") AS "id",
           COALESCE(sum("amount") FILTER (WHERE "status" = 'ACTIVE'), 0) AS "reserved",
           COALESCE(sum("amount") FILTER (WHERE "status" = 'CONSUMED'), 0) AS "settled"
      FROM "operator_settlement_allocations" GROUP BY 1
  ), adjusted AS (
    SELECT "operatorRevenueId" AS "id", sum("amount") AS "amount"
      FROM "operator_settlement_adjustments"
     WHERE "status" = 'APPLIED' AND "operatorRevenueId" IS NOT NULL GROUP BY 1
  ), owed AS (
    SELECT "operatorId", sum("amount") AS "amount" FROM (
      SELECT "operatorId", "operatorRevenue" - "settledAmount" AS "amount"
        FROM "operator_revenues" WHERE "ledgerPostedAt" IS NOT NULL
      UNION ALL
      SELECT "operatorId", "amount" - "settledAmount"
        FROM "operator_settlement_adjustments" WHERE "ledgerPostedAt" IS NOT NULL) x
     GROUP BY 1
  ), booked AS (
    SELECT "operatorId", sum(CASE WHEN "direction" = 'CREDIT' THEN "amount" ELSE -"amount" END) AS "amount"
      FROM "operator_payable_transactions" GROUP BY 1
  )
  SELECT r."operatorId",
         CASE WHEN p."amount" IS NULL THEN 'MISSING_LEDGER_POSTING' ELSE 'LEDGER_AMOUNT_MISMATCH' END AS "check",
         'OPERATOR_REVENUE' AS "subjectType", r."id" AS "subjectId",
         r."operatorRevenue"::text AS "expected", p."amount"::text AS "actual"
    FROM "operator_revenues" r
    LEFT JOIN posted p ON p."sourceType" = ${LEDGER_SOURCE.REVENUE} AND p."sourceId" = r."id"
   WHERE r."ledgerPostedAt" IS NOT NULL AND r."operatorRevenue" <> COALESCE(p."amount", 0)
  UNION ALL
  SELECT j."operatorId",
         CASE WHEN p."amount" IS NULL THEN 'MISSING_LEDGER_POSTING' ELSE 'LEDGER_AMOUNT_MISMATCH' END,
         'OPERATOR_ADJUSTMENT', j."id", j."amount"::text, p."amount"::text
    FROM "operator_settlement_adjustments" j
    LEFT JOIN posted p ON p."sourceType" = ${LEDGER_SOURCE.ADJUSTMENT} AND p."sourceId" = j."id"
   WHERE j."ledgerPostedAt" IS NOT NULL AND j."amount" <> COALESCE(p."amount", 0)
  UNION ALL
  SELECT s."operatorId", 'SETTLEMENT_LEDGER_MISMATCH', 'OPERATOR_SETTLEMENT', s."id",
         (CASE WHEN s."settlementStatus" = 'SUCCEEDED' THEN s."settlementAmount" ELSE 0 END)::text,
         (-p."amount")::text
    FROM "operator_settlements" s
    LEFT JOIN posted p ON p."sourceType" = ${LEDGER_SOURCE.SETTLEMENT} AND p."sourceId" = s."id"
   WHERE CASE WHEN s."settlementStatus" = 'SUCCEEDED' THEN s."settlementAmount" ELSE 0 END <> -COALESCE(p."amount", 0)
  UNION ALL
  SELECT r."operatorId", 'ADJUSTMENT_MISMATCH', 'OPERATOR_REVENUE', r."id",
         COALESCE(d."amount", 0)::text, r."adjustments"::text
    FROM "operator_revenues" r LEFT JOIN adjusted d ON d."id" = r."id"
   WHERE r."adjustments" <> COALESCE(d."amount", 0)
  UNION ALL
  SELECT x."operatorId", 'PAYABLE_BALANCE_MISMATCH', x."type", x."id",
         'reserved ' || COALESCE(l."reserved", 0) || ', settled ' || COALESCE(l."settled", 0),
         'reserved ' || x."reservedAmount" || ', settled ' || x."settledAmount"
    FROM (SELECT "operatorId", 'OPERATOR_REVENUE' AS "type", "id", "reservedAmount", "settledAmount" FROM "operator_revenues"
          UNION ALL
          SELECT "operatorId", 'OPERATOR_ADJUSTMENT', "id", "reservedAmount", "settledAmount" FROM "operator_settlement_adjustments") x
    LEFT JOIN allocated l ON l."id" = x."id"
   WHERE x."reservedAmount" <> COALESCE(l."reserved", 0) OR x."settledAmount" <> COALESCE(l."settled", 0)
  UNION ALL
  SELECT COALESCE(o."operatorId", b."operatorId"), 'PAYABLE_BALANCE_MISMATCH', 'OPERATOR',
         COALESCE(o."operatorId", b."operatorId"), COALESCE(o."amount", 0)::text, COALESCE(b."amount", 0)::text
    FROM owed o FULL JOIN booked b ON b."operatorId" = o."operatorId"
   WHERE COALESCE(o."amount", 0) <> COALESCE(b."amount", 0)
  UNION ALL
  SELECT s."operatorId", 'STALE_RESERVATION', 'OPERATOR_SETTLEMENT', s."id", NULL, s."settlementStatus"::text
    FROM "operator_settlements" s
   WHERE s."settlementStatus" IN ('SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED')
     AND EXISTS (SELECT 1 FROM "operator_settlement_allocations" l WHERE l."settlementId" = s."id" AND l."status" = 'ACTIVE')
  UNION ALL
  SELECT s."operatorId", 'UNCERTAIN_SETTLEMENT', 'OPERATOR_SETTLEMENT', s."id", NULL, s."reviewReason"
    FROM "operator_settlements" s
   WHERE s."settlementStatus" = 'REQUIRES_REVIEW' OR s."reviewReason" LIKE 'PROVIDER_REPORTED_%'
  UNION ALL
  SELECT h."operatorId",
         CASE h."referenceType" WHEN ${HOLD_REFERENCE.REFUND} THEN 'REFUND_REVIEW_REQUIRED' ELSE 'CHARGEBACK_REVIEW_REQUIRED' END,
         'OPERATOR_FINANCIAL_HOLD', h."id", NULL, h."referenceId"
    FROM "operator_financial_holds" h
   WHERE h."status" = 'ACTIVE' AND h."createdBy" IS NULL
     AND h."referenceType" IN (${HOLD_REFERENCE.REFUND}, ${HOLD_REFERENCE.DISPUTE})`);

const keyOf = (row: Pick<Finding, 'check' | 'subjectType' | 'subjectId'>): string =>
  `${row.check}|${row.subjectType}|${row.subjectId}`;

/** A waiting refund or dispute was already announced when its hold was placed. */
const ANNOUNCED_ELSEWHERE: OperatorFinanceCheck[] = [
  'REFUND_REVIEW_REQUIRED',
  'CHARGEBACK_REVIEW_REQUIRED',
  'UNCERTAIN_SETTLEMENT',
];

const notify = (finding: Finding, escalated: boolean): void => {
  const { check, subjectType, subjectId, operatorId } = finding;
  notifyFinanceAdmins(
    'admin:operator-finance:view',
    check === 'STALE_RESERVATION' ? 'Stale settlement reservation' : 'Reconciliation discrepancy',
    `${check} on ${subjectType}${escalated ? ' is still open and was escalated' : ''}.`,
    { check, subjectType, subjectId, operatorId },
  );
};

const record = async (finding: Finding, now: Date, isNewRun: Date): Promise<void> => {
  const { operatorId, check, subjectType, subjectId, expected, actual } = finding;
  const values = { expectedValue: expected, actualValue: actual };
  const open = await prisma.operatorFinanceReconciliationRecord.findFirst({
    where: { check, subjectType, subjectId, status: { not: 'RESOLVED' } },
  });
  if (!open) {
    const { count } = await prisma.operatorFinanceReconciliationRecord.createMany({
      data: [{ operatorId, check, subjectType, subjectId, ...values }],
      skipDuplicates: true,
    });
    if (count > 0 && !ANNOUNCED_ELSEWHERE.includes(check)) notify(finding, false);
    return;
  }
  // Another worker already counted this finding in the current interval.
  const counted = open.lastSeenAt > isNewRun;
  const occurrences = open.occurrences + (counted ? 0 : 1);
  const escalate =
    open.status === 'OPEN' && occurrences >= config.operatorFinance.escalateAfterRuns;
  await prisma.operatorFinanceReconciliationRecord.update({
    where: { id: open.id },
    data: {
      ...values,
      occurrences,
      lastSeenAt: counted ? undefined : now,
      ...(escalate && { status: 'ESCALATED', escalatedAt: now }),
    },
  });
  if (escalate) {
    console.error('[operator-finance] reconciliation finding escalated', keyOf(finding));
    notify(finding, true);
  }
};

/** Returns the number of current findings. */
const run = async (): Promise<number> => {
  const now = new Date();
  const isNewRun = new Date(
    now.getTime() - (config.operatorFinance.reconciliationIntervalMinutes * 60_000) / 2,
  );
  const findings = await findMismatches();
  for (const finding of findings) await record(finding, now, isNewRun);

  const current = new Set(findings.map(keyOf));
  const open = await prisma.operatorFinanceReconciliationRecord.findMany({
    where: { status: { not: 'RESOLVED' } },
  });
  const gone = open.filter((row) => !current.has(keyOf(row))).map((row) => row.id);
  if (gone.length > 0) {
    await prisma.operatorFinanceReconciliationRecord.updateMany({
      where: { id: { in: gone } },
      data: { status: 'RESOLVED', resolvedAt: now },
    });
  }
  return findings.length;
};

export const OperatorFinanceReconciliationService = { run };
