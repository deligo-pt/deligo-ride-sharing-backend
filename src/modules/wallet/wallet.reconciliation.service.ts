import { randomBytes } from 'node:crypto';
import { Prisma, type WalletReconciliationCheck } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import {
  LEDGER_ACCOUNT_CODES,
  WALLET_ADVISORY_LOCK_RECONCILIATION,
  WALLET_RECONCILIATION_REFERENCE_PREFIX,
} from './wallet.constant';
import { LedgerService } from './ledger.service';

/**
 * Part 18 §21. The ledger is authoritative: this compares the cached balances and the wallet's
 * own records against it, records what differs, and never alters or deletes a ledger entry. A
 * discrepancy that survives several runs is escalated. Re-running is safe: an open finding is
 * updated, not duplicated, and a finding that stops being true is marked resolved.
 */

interface Finding {
  check: WalletReconciliationCheck;
  walletId: string | null;
  subjectType: string;
  subjectId: string;
  expected: string;
  actual: string;
  details?: Prisma.InputJsonObject;
}

const RUN_LEASE_MINUTES = 15;
const key = (f: Pick<Finding, 'check' | 'subjectType' | 'subjectId'>): string =>
  `${f.check}|${f.subjectType}|${f.subjectId}`;
const fmt = (value: Prisma.Decimal | null | undefined): string => (value ?? new Prisma.Decimal(0)).toFixed(2);

const zero = new Prisma.Decimal(0);

/** Per-wallet checks for one batch. */
const checkWallets = async (walletIds: readonly string[]): Promise<Finding[]> => {
  const findings: Finding[] = [];
  const wallets = await prisma.wallet.findMany({ where: { id: { in: [...walletIds] } } });

  const [reserved, pending, txSums, ledger] = await Promise.all([
    prisma.walletReservation.groupBy({
      by: ['walletId'],
      where: { walletId: { in: [...walletIds] }, status: 'ACTIVE' },
      _sum: { amount: true },
    }),
    prisma.walletTransaction.groupBy({
      by: ['walletId'],
      where: { walletId: { in: [...walletIds] }, type: 'TOP_UP', status: { in: ['PENDING', 'PROCESSING'] } },
      _sum: { grossAmount: true },
    }),
    prisma.walletTransaction.groupBy({
      by: ['walletId'],
      where: { walletId: { in: [...walletIds] } },
      _sum: { amount: true },
    }),
    prisma.ledgerEntry.groupBy({
      by: ['walletId'],
      where: {
        walletId: { in: [...walletIds] },
        account: { accountCode: LEDGER_ACCOUNT_CODES.CUSTOMER_WALLET_LIABILITY },
      },
      _sum: { debitAmount: true, creditAmount: true },
    }),
  ]);
  const reservedBy = new Map(reserved.map((row) => [row.walletId, row._sum.amount ?? zero]));
  const pendingBy = new Map(pending.map((row) => [row.walletId, row._sum.grossAmount ?? zero]));
  const txSumBy = new Map(txSums.map((row) => [row.walletId, row._sum.amount ?? zero]));
  const ledgerBy = new Map(
    ledger.map((row) => [
      row.walletId ?? '',
      (row._sum.creditAmount ?? zero).minus(row._sum.debitAmount ?? zero),
    ]),
  );

  for (const wallet of wallets) {
    const ledgerBalance = ledgerBy.get(wallet.id) ?? zero;
    if (!wallet.balance.equals(ledgerBalance)) {
      findings.push({
        check: 'BALANCE_MISMATCH',
        walletId: wallet.id,
        subjectType: 'WALLET',
        subjectId: wallet.id,
        expected: fmt(ledgerBalance),
        actual: fmt(wallet.balance),
        details: { source: 'ledger' },
      });
    }
    const txSum = txSumBy.get(wallet.id) ?? zero;
    if (!wallet.balance.equals(txSum)) {
      findings.push({
        check: 'BALANCE_MISMATCH',
        walletId: wallet.id,
        subjectType: 'WALLET_TRANSACTIONS',
        subjectId: wallet.id,
        expected: fmt(txSum),
        actual: fmt(wallet.balance),
        details: { source: 'wallet_transactions' },
      });
    }
    const activeReserved = reservedBy.get(wallet.id) ?? zero;
    if (!wallet.reservedBalance.equals(activeReserved)) {
      findings.push({
        check: 'RESERVED_MISMATCH',
        walletId: wallet.id,
        subjectType: 'WALLET',
        subjectId: wallet.id,
        expected: fmt(activeReserved),
        actual: fmt(wallet.reservedBalance),
      });
    }
    const pendingTopUps = pendingBy.get(wallet.id) ?? zero;
    if (!wallet.pendingBalance.equals(pendingTopUps)) {
      findings.push({
        check: 'PENDING_MISMATCH',
        walletId: wallet.id,
        subjectType: 'WALLET',
        subjectId: wallet.id,
        expected: fmt(pendingTopUps),
        actual: fmt(wallet.pendingBalance),
      });
    }
    if (wallet.balance.isNegative() || wallet.reservedBalance.greaterThan(wallet.balance)) {
      findings.push({
        check: 'NEGATIVE_BALANCE',
        walletId: wallet.id,
        subjectType: 'WALLET',
        subjectId: wallet.id,
        expected: '>= 0',
        actual: `${fmt(wallet.balance)} (reserved ${fmt(wallet.reservedBalance)})`,
      });
    }
  }
  return findings;
};

/** Platform-wide checks that are not about one wallet's balance. */
const checkGlobal = async (): Promise<Finding[]> => {
  const findings: Finding[] = [];
  const stuckBefore = new Date(Date.now() - config.wallet.stuckTransactionMinutes * 60_000);
  const reservationGrace = new Date(Date.now() - 2 * config.wallet.maintenanceIntervalSeconds * 1000);

  const unbalanced = await prisma.$queryRaw<
    Array<{ id: string; debits: Prisma.Decimal; credits: Prisma.Decimal }>
  >`
    SELECT "ledgerTransactionId" AS "id", SUM("debitAmount") AS "debits", SUM("creditAmount") AS "credits"
    FROM "ledger_entries" GROUP BY "ledgerTransactionId"
    HAVING SUM("debitAmount") <> SUM("creditAmount") LIMIT 200`;
  for (const row of unbalanced) {
    findings.push({
      check: 'UNBALANCED_JOURNAL',
      walletId: null,
      subjectType: 'LEDGER_TRANSACTION',
      subjectId: row.id,
      expected: fmt(new Prisma.Decimal(row.debits)),
      actual: fmt(new Prisma.Decimal(row.credits)),
    });
  }

  const missingLedger = await prisma.walletTransaction.findMany({
    where: {
      status: { in: ['COMPLETED', 'REVERSED'] },
      NOT: { amount: 0 },
      OR: [{ ledgerTransactionId: null }, { ledgerTransaction: { entries: { none: {} } } }],
    },
    select: { id: true, walletId: true, amount: true },
    take: 200,
  });
  for (const row of missingLedger) {
    findings.push({
      check: 'MISSING_LEDGER_ENTRIES',
      walletId: row.walletId,
      subjectType: 'WALLET_TRANSACTION',
      subjectId: row.id,
      expected: 'ledger entries',
      actual: 'none',
      details: { amount: fmt(row.amount) },
    });
  }

  const duplicateTopUps = await prisma.$queryRaw<Array<{ ref: string; n: bigint }>>`
    SELECT "paymentReference" AS "ref", COUNT(*) AS "n" FROM "wallet_transactions"
    WHERE "type"::text = 'TOP_UP' AND "status"::text IN ('COMPLETED', 'REVERSED') AND "paymentReference" IS NOT NULL
    GROUP BY "paymentReference" HAVING COUNT(*) > 1 LIMIT 100`;
  const duplicateRefunds = await prisma.$queryRaw<Array<{ ref: string; n: bigint }>>`
    SELECT "refundReference" AS "ref", COUNT(*) AS "n" FROM "wallet_transactions"
    WHERE "type"::text = 'REFUND' AND "status"::text IN ('COMPLETED', 'REVERSED') AND "refundReference" IS NOT NULL
    GROUP BY "walletId", "refundReference" HAVING COUNT(*) > 1 LIMIT 100`;
  for (const row of [...duplicateTopUps, ...duplicateRefunds]) {
    findings.push({
      check: 'DUPLICATE_TRANSACTION',
      walletId: null,
      subjectType: 'REFERENCE',
      subjectId: row.ref,
      expected: '1',
      actual: String(row.n),
    });
  }

  const stuck = await prisma.walletTransaction.findMany({
    where: { status: { in: ['PENDING', 'PROCESSING'] }, createdAt: { lte: stuckBefore } },
    select: { id: true, walletId: true, type: true, status: true, failureCode: true, createdAt: true },
    take: 200,
  });
  for (const row of stuck) {
    findings.push({
      check: 'STUCK_TRANSACTION',
      walletId: row.walletId,
      subjectType: 'WALLET_TRANSACTION',
      subjectId: row.id,
      expected: 'COMPLETED or FAILED',
      actual: row.status,
      details: { type: row.type, failureCode: row.failureCode, since: row.createdAt.toISOString() },
    });
  }

  const expired = await prisma.walletReservation.findMany({
    where: { status: 'ACTIVE', expiresAt: { lte: reservationGrace } },
    select: { id: true, walletId: true, expiresAt: true },
    take: 200,
  });
  for (const row of expired) {
    findings.push({
      check: 'EXPIRED_RESERVATION',
      walletId: row.walletId,
      subjectType: 'WALLET_RESERVATION',
      subjectId: row.id,
      expected: 'released',
      actual: 'ACTIVE',
      details: { expiresAt: row.expiresAt.toISOString() },
    });
  }

  const overRefunded = await prisma.$queryRaw<Array<{ id: string; walletId: string; gross: Prisma.Decimal; refunded: Prisma.Decimal }>>`
    SELECT o."id", o."walletId", o."grossAmount" AS "gross", SUM(r."grossAmount") AS "refunded"
    FROM "wallet_transactions" o JOIN "wallet_transactions" r ON r."originalTransactionId" = o."id"
    WHERE r."type"::text = 'REFUND' AND r."status"::text IN ('COMPLETED', 'REVERSED')
    GROUP BY o."id", o."walletId", o."grossAmount" HAVING SUM(r."grossAmount") > o."grossAmount" LIMIT 100`;
  for (const row of overRefunded) {
    findings.push({
      check: 'REFUND_INCONSISTENT',
      walletId: row.walletId,
      subjectType: 'WALLET_TRANSACTION',
      subjectId: row.id,
      expected: `<= ${fmt(new Prisma.Decimal(row.gross))}`,
      actual: fmt(new Prisma.Decimal(row.refunded)),
    });
  }

  // A completed top-up needs a captured payment, and a captured top-up payment needs a completed top-up.
  // A payment that was refunded or disputed is only healthy once its wallet credit has been
  // reversed: while the credit is still COMPLETED the customer holds money the platform gave back.
  const paymentMismatch = await prisma.$queryRaw<
    Array<{ id: string; walletId: string; kind: string; txStatus: string; paymentStatus: string | null }>
  >`
    SELECT t."id", t."walletId",
           CASE WHEN p."id" IS NOT NULL AND t."status"::text = 'COMPLETED'
                     AND p."status"::text IN ('REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED')
                THEN 'CREDIT_AFTER_REFUND' ELSE 'TX_WITHOUT_PAYMENT' END AS "kind",
           t."status"::text AS "txStatus", p."status"::text AS "paymentStatus"
    FROM "wallet_transactions" t LEFT JOIN "payments" p ON p."walletTransactionReference" = t."transactionReference"
    WHERE t."type"::text = 'TOP_UP' AND t."status"::text IN ('COMPLETED', 'REVERSED')
      AND (p."id" IS NULL
           OR p."amount" <> t."grossAmount"
           OR (t."status"::text = 'COMPLETED' AND p."status"::text NOT IN ('CAPTURED', 'SUCCEEDED'))
           OR (t."status"::text = 'REVERSED' AND p."status"::text NOT IN
                ('CAPTURED', 'SUCCEEDED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED')))
    UNION ALL
    SELECT t."id", t."walletId", 'PAYMENT_WITHOUT_CREDIT', t."status"::text, p."status"::text
    FROM "payments" p JOIN "wallet_transactions" t ON t."transactionReference" = p."walletTransactionReference"
    WHERE p."purpose"::text = 'WALLET_TOP_UP' AND p."status"::text IN ('CAPTURED', 'SUCCEEDED')
      AND t."status"::text NOT IN ('COMPLETED', 'REVERSED') AND p."updatedAt" <= ${stuckBefore}
    LIMIT 200`;
  for (const row of paymentMismatch) {
    findings.push({
      check: 'TOP_UP_PAYMENT_MISMATCH',
      walletId: row.walletId,
      subjectType: 'WALLET_TRANSACTION',
      subjectId: row.id,
      expected:
        row.kind === 'TX_WITHOUT_PAYMENT'
          ? 'captured payment'
          : row.kind === 'CREDIT_AFTER_REFUND'
            ? 'credit reversed after the payment was refunded or disputed'
            : 'completed top-up',
      actual: `${row.txStatus} / payment ${row.paymentStatus ?? 'none'}`,
      details: { kind: row.kind },
    });
  }
  return findings;
};

const startRun = async (trigger: string): Promise<string | null> =>
  prisma.$transaction(async (tx: TransactionClient) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${WALLET_ADVISORY_LOCK_RECONCILIATION}))`;
    const cutoff = new Date(Date.now() - RUN_LEASE_MINUTES * 60_000);
    const running = await tx.walletReconciliationRun.findFirst({
      where: { status: 'RUNNING', startedAt: { gte: cutoff } },
      select: { id: true },
    });
    if (running) return null;
    await tx.walletReconciliationRun.updateMany({
      where: { status: 'RUNNING', startedAt: { lt: cutoff } },
      data: { status: 'FAILED', completedAt: new Date(), errorMessage: 'Abandoned: the worker stopped' },
    });
    const run = await tx.walletReconciliationRun.create({
      data: {
        runReference: `${WALLET_RECONCILIATION_REFERENCE_PREFIX}-${randomBytes(6).toString('hex').toUpperCase()}`,
        trigger,
      },
    });
    return run.id;
  });

export interface ReconciliationOutcome {
  runId: string | null;
  skipped: boolean;
  walletsChecked: number;
  discrepancies: number;
  escalated: number;
  resolved: number;
}

const run = async (trigger = 'SCHEDULED'): Promise<ReconciliationOutcome> => {
  const runId = await startRun(trigger);
  if (!runId) return { runId: null, skipped: true, walletsChecked: 0, discrepancies: 0, escalated: 0, resolved: 0 };

  try {
    const findings: Finding[] = [];
    let walletsChecked = 0;
    let cursor: string | undefined;
    for (;;) {
      const batch = await prisma.wallet.findMany({
        select: { id: true },
        orderBy: { id: 'asc' },
        take: config.wallet.reconciliationBatchSize,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (batch.length === 0) break;
      findings.push(...(await checkWallets(batch.map((row) => row.id))));
      walletsChecked += batch.length;
      cursor = batch[batch.length - 1].id;
    }
    findings.push(...(await checkGlobal()));

    const seen = new Set(findings.map(key));
    let escalated = 0;
    for (const finding of findings) {
      const existing = await prisma.walletReconciliationRecord.findFirst({
        where: {
          check: finding.check,
          subjectType: finding.subjectType,
          subjectId: finding.subjectId,
          status: { in: ['OPEN', 'ESCALATED'] },
        },
      });
      if (existing) {
        const occurrences = existing.occurrences + 1;
        const shouldEscalate =
          existing.status === 'OPEN' && occurrences >= config.wallet.reconciliationEscalateAfterRuns;
        await prisma.walletReconciliationRecord.update({
          where: { id: existing.id },
          data: {
            runId,
            occurrences,
            lastSeenAt: new Date(),
            expectedValue: finding.expected,
            actualValue: finding.actual,
            ...(shouldEscalate ? { status: 'ESCALATED', escalatedAt: new Date() } : {}),
          },
        });
        if (shouldEscalate) escalated += 1;
      } else {
        await prisma.walletReconciliationRecord.create({
          data: {
            runId,
            walletId: finding.walletId,
            check: finding.check,
            subjectType: finding.subjectType,
            subjectId: finding.subjectId,
            expectedValue: finding.expected,
            actualValue: finding.actual,
            ...(finding.details ? { details: finding.details } : {}),
          },
        });
      }
    }

    // A finding that is no longer true is resolved by the run that noticed.
    const stillOpen = await prisma.walletReconciliationRecord.findMany({
      where: { status: { in: ['OPEN', 'ESCALATED'] } },
      select: { id: true, check: true, subjectType: true, subjectId: true },
    });
    const gone = stillOpen.filter(
      (record) => !seen.has(key({ check: record.check, subjectType: record.subjectType ?? '', subjectId: record.subjectId ?? '' })),
    );
    if (gone.length > 0) {
      await prisma.walletReconciliationRecord.updateMany({
        where: { id: { in: gone.map((record) => record.id) } },
        data: { status: 'RESOLVED', resolvedAt: new Date(), resolutionNote: 'No longer detected by reconciliation' },
      });
    }

    await prisma.walletReconciliationRun.update({
      where: { id: runId },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        walletsChecked,
        discrepancies: findings.length,
        escalated,
      },
    });
    if (findings.length > 0) {
      console.warn(
        `[wallet] reconciliation found ${findings.length} discrepancies (${escalated} escalated) across ${walletsChecked} wallets`,
      );
    }
    return { runId, skipped: false, walletsChecked, discrepancies: findings.length, escalated, resolved: gone.length };
  } catch (err) {
    await prisma.walletReconciliationRun.update({
      where: { id: runId },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        errorMessage: (err instanceof Error ? err.message : 'unknown').slice(0, 300),
      },
    });
    throw err;
  }
};

/** Whether the scheduled interval has passed since the last finished run. */
const isDue = async (): Promise<boolean> => {
  const last = await prisma.walletReconciliationRun.findFirst({
    where: { status: 'COMPLETED' },
    orderBy: { startedAt: 'desc' },
    select: { startedAt: true },
  });
  return !last || Date.now() - last.startedAt.getTime() >= config.wallet.reconciliationIntervalMinutes * 60_000;
};

export const WalletReconciliationService = { run, isDue, checkWallets, checkGlobal, getLedgerBalance: LedgerService.getWalletLedgerBalance };
