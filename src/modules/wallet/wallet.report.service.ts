import { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { LEDGER_ACCOUNT_CODES } from './wallet.constant';
import { money } from './wallet.presenter';

/**
 * Part 18 §23.5 and §24: a wallet summary for accounting review and monitoring. It reports wallet
 * liabilities only. It is not a platform financial statement: Driver and Operator payables,
 * platform revenue and gateway clearing are listed separately and belong to their own modules.
 */

const zero = new Prisma.Decimal(0);

const summary = async (from: Date, to: Date) => {
  const range = { gte: from, lt: to };
  const [byType, byStatus, wallets, balances, accounts, openFindings, expiredReservations] = await Promise.all([
    prisma.walletTransaction.groupBy({
      by: ['type'],
      where: { status: { in: ['COMPLETED', 'REVERSED'] }, createdAt: range },
      _sum: { grossAmount: true },
      _count: { _all: true },
    }),
    prisma.walletTransaction.groupBy({
      by: ['status'],
      where: { createdAt: range },
      _count: { _all: true },
    }),
    prisma.wallet.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.wallet.aggregate({
      where: { ownerType: 'CUSTOMER' },
      _sum: { balance: true, reservedBalance: true, pendingBalance: true },
    }),
    prisma.ledgerEntry.groupBy({
      by: ['accountId'],
      _sum: { debitAmount: true, creditAmount: true },
    }),
    prisma.walletReconciliationRecord.count({ where: { status: { in: ['OPEN', 'ESCALATED'] } } }),
    prisma.walletReservation.count({ where: { status: 'EXPIRED', releasedAt: range } }),
  ]);
  const accountRows = await prisma.ledgerAccount.findMany({ select: { id: true, accountCode: true, accountType: true } });
  const accountBy = new Map(accountRows.map((row) => [row.id, row]));

  const sum = (type: string): { count: number; amount: string } => {
    const row = byType.find((item) => item.type === type);
    return { count: row?._count._all ?? 0, amount: money(row?._sum.grossAmount ?? zero) };
  };
  const total = balances._sum.balance ?? zero;
  const reserved = balances._sum.reservedBalance ?? zero;

  return {
    period: { from: from.toISOString(), to: to.toISOString() },
    wallets: Object.fromEntries(wallets.map((row) => [row.status, row._count._all])),
    customerWalletLiabilities: {
      total: money(total),
      available: money(total.minus(reserved)),
      reserved: money(reserved),
      pending: money(balances._sum.pendingBalance ?? zero),
    },
    volume: {
      topUps: sum('TOP_UP'),
      walletPayments: sum('RIDE_PAYMENT'),
      refunds: sum('REFUND'),
      adjustments: sum('ADJUSTMENT'),
      reversals: sum('REVERSAL'),
    },
    transactionsByStatus: Object.fromEntries(byStatus.map((row) => [row.status, row._count._all])),
    expiredReservations,
    openReconciliationFindings: openFindings,
    // Each account is reported on its own; none is a wallet balance.
    ledgerAccounts: accounts
      .map((row) => {
        const account = accountBy.get(row.accountId);
        const debit = row._sum.debitAmount ?? zero;
        const credit = row._sum.creditAmount ?? zero;
        return {
          accountCode: account?.accountCode ?? row.accountId,
          accountType: account?.accountType ?? null,
          debit: money(debit),
          credit: money(credit),
          net: money(credit.minus(debit)),
        };
      })
      .sort((a, b) => a.accountCode.localeCompare(b.accountCode)),
    note: `Wallet report only; ${LEDGER_ACCOUNT_CODES.DRIVER_PAYABLE}, ${LEDGER_ACCOUNT_CODES.OPERATOR_PAYABLE} and ${LEDGER_ACCOUNT_CODES.PLATFORM_REVENUE} belong to Parts 19 and 20.`,
  };
};

export const WalletReportService = { summary };
