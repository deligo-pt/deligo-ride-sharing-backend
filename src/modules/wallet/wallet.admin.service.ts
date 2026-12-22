import { Prisma, type WalletStatus } from '@prisma/client';
import prisma from '../../config/db';
import { buildPaginationMeta } from '../../types/api.types';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { AdminAuditService } from '../admin/admin-audit.service';
import { WALLET_EVENT_NAMES } from './wallet.constant';
import { WalletErrors } from './wallet.errors';
import type { WalletTransactionList, WalletView } from './wallet.interface';
import { money, presentTransaction, presentWallet } from './wallet.presenter';
import { WalletService } from './wallet.service';
import type {
  AdminLedgerQuery,
  AdminReconciliationQuery,
  AdminTransactionsQuery,
  AdminWalletsQuery,
} from './wallet.validation';

/** Part 18 §19.5 — what an authorised administrator can investigate. Permission checks sit on the routes. */

const STATUS_TRANSITIONS: Record<WalletStatus, readonly WalletStatus[]> = {
  ACTIVE: ['FROZEN', 'SUSPENDED', 'CLOSED'],
  FROZEN: ['ACTIVE', 'SUSPENDED', 'CLOSED'],
  SUSPENDED: ['ACTIVE', 'FROZEN', 'CLOSED'],
  CLOSED: [],
};

export interface AdminWalletView extends WalletView {
  ownerType: string;
  ownerId: string;
  userId: string;
  statusReason: string | null;
  statusChangedAt: Date | null;
  activeReservations: number;
  createdAt: Date;
}

const presentAdminWallet = (
  wallet: Parameters<typeof presentWallet>[0] & {
    ownerType: string;
    ownerId: string;
    userId: string;
    statusReason: string | null;
    statusChangedAt: Date | null;
    createdAt: Date;
  },
  activeReservations: number,
): AdminWalletView => ({
  ...presentWallet(wallet),
  ownerType: wallet.ownerType,
  ownerId: wallet.ownerId,
  userId: wallet.userId,
  statusReason: wallet.statusReason,
  statusChangedAt: wallet.statusChangedAt,
  activeReservations,
  createdAt: wallet.createdAt,
});

const listWallets = async (
  query: AdminWalletsQuery,
): Promise<{ wallets: AdminWalletView[]; meta: ReturnType<typeof buildPaginationMeta> }> => {
  const search = query.search?.trim();
  const where: Prisma.WalletWhereInput = {
    ...(query.status && { status: query.status }),
    ...(query.walletType && { walletType: query.walletType }),
    ...(search && {
      OR: [{ walletReference: { contains: search, mode: 'insensitive' } }, { ownerId: search }, { userId: search }],
    }),
  };
  const [total, rows] = await Promise.all([
    prisma.wallet.count({ where }),
    prisma.wallet.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      include: { _count: { select: { reservations: { where: { status: 'ACTIVE' } } } } },
    }),
  ]);
  return {
    wallets: rows.map((row) => presentAdminWallet(row, row._count.reservations)),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const getWallet = async (walletId: string): Promise<AdminWalletView> => {
  const row = await prisma.wallet.findUnique({
    where: { id: walletId },
    include: { _count: { select: { reservations: { where: { status: 'ACTIVE' } } } } },
  });
  if (!row) throw WalletErrors.notFound();
  return presentAdminWallet(row, row._count.reservations);
};

const transactionWhere = (
  walletId: string,
  query: Pick<AdminTransactionsQuery, 'type' | 'status' | 'from' | 'to'>,
): Prisma.WalletTransactionWhereInput => ({
  walletId,
  ...(query.type && { type: query.type }),
  ...(query.status && { status: query.status }),
  ...((query.from || query.to) && {
    createdAt: { ...(query.from && { gte: query.from }), ...(query.to && { lte: query.to }) },
  }),
});

const TRANSACTION_SELECT = {
  id: true,
  transactionReference: true,
  type: true,
  direction: true,
  grossAmount: true,
  currency: true,
  status: true,
  sourceType: true,
  sourceId: true,
  rideId: true,
  paymentReference: true,
  refundReference: true,
  originalTransactionId: true,
  balanceAfter: true,
  description: true,
  createdAt: true,
  completedAt: true,
  derivedTransactions: {
    where: { type: 'REVERSAL' as const },
    select: { id: true },
    take: 1,
  },
} satisfies Prisma.WalletTransactionSelect;

/** One wallet's history, newest first. Shared by the Customer and admin views. */
const listTransactionsForWallet = async (
  walletId: string,
  walletReference: string,
  query: Pick<AdminTransactionsQuery, 'page' | 'limit' | 'type' | 'status' | 'from' | 'to'>,
): Promise<WalletTransactionList> => {
  const where = transactionWhere(walletId, query);
  const [total, rows] = await Promise.all([
    prisma.walletTransaction.count({ where }),
    prisma.walletTransaction.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: TRANSACTION_SELECT,
    }),
  ]);
  return {
    transactions: rows.map((row) =>
      presentTransaction(row, walletReference, row.derivedTransactions[0]?.id ?? null),
    ),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const listWalletTransactions = async (
  walletId: string,
  query: AdminTransactionsQuery,
): Promise<WalletTransactionList> => {
  const wallet = await prisma.wallet.findUnique({ where: { id: walletId }, select: { walletReference: true } });
  if (!wallet) throw WalletErrors.notFound();
  return listTransactionsForWallet(walletId, wallet.walletReference, query);
};

const listLedgerTransactions = async (query: AdminLedgerQuery) => {
  const where: Prisma.LedgerTransactionWhereInput = {
    ...(query.sourceType && { sourceType: query.sourceType }),
    ...(query.sourceId && { sourceId: query.sourceId }),
    ...(query.status && { status: query.status }),
    ...(query.accountCode && { entries: { some: { account: { accountCode: query.accountCode } } } }),
    ...((query.from || query.to) && {
      createdAt: { ...(query.from && { gte: query.from }), ...(query.to && { lte: query.to }) },
    }),
  };
  const [total, rows] = await Promise.all([
    prisma.ledgerTransaction.count({ where }),
    prisma.ledgerTransaction.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      include: { entries: { include: { account: { select: { accountCode: true, accountName: true } } } } },
    }),
  ]);
  return {
    transactions: rows.map((row) => ({
      id: row.id,
      transactionReference: row.transactionReference,
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      description: row.description,
      currency: row.currency,
      status: row.status,
      reversalOfId: row.reversalOfId,
      createdAt: row.createdAt,
      completedAt: row.completedAt,
      entries: row.entries.map((entry) => ({
        id: entry.id,
        accountCode: entry.account.accountCode,
        accountName: entry.account.accountName,
        walletId: entry.walletId,
        debitAmount: money(entry.debitAmount),
        creditAmount: money(entry.creditAmount),
        currency: entry.currency,
      })),
    })),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const getReconciliation = async (query: AdminReconciliationQuery) => {
  const where: Prisma.WalletReconciliationRecordWhereInput = {
    ...(query.status && { status: query.status }),
    ...(query.check && { check: query.check }),
    ...(query.walletId && { walletId: query.walletId }),
  };
  const [latestRun, total, records] = await Promise.all([
    prisma.walletReconciliationRun.findFirst({
      orderBy: { startedAt: 'desc' },
      // `errorMessage` is left out on purpose: it can carry a raw database or provider error.
      select: {
        id: true,
        runReference: true,
        status: true,
        trigger: true,
        walletsChecked: true,
        discrepancies: true,
        escalated: true,
        startedAt: true,
        completedAt: true,
      },
    }),
    prisma.walletReconciliationRecord.count({ where }),
    prisma.walletReconciliationRecord.findMany({
      where,
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
  ]);
  return {
    latestRun,
    records: records.map((record) => ({
      id: record.id,
      runId: record.runId,
      walletId: record.walletId,
      check: record.check,
      subjectType: record.subjectType,
      subjectId: record.subjectId,
      expectedValue: record.expectedValue,
      actualValue: record.actualValue,
      status: record.status,
      occurrences: record.occurrences,
      firstSeenAt: record.firstSeenAt,
      lastSeenAt: record.lastSeenAt,
      escalatedAt: record.escalatedAt,
      resolvedAt: record.resolvedAt,
      resolutionNote: record.resolutionNote,
    })),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

export interface StatusActor {
  userId: string;
  role: 'ADMIN' | 'SUPER_ADMIN';
  sessionId?: string | null;
  requestId?: string | null;
  stepUp?: { scope: string; verifiedAt: Date } | null;
}

const changeStatus = async (
  actor: StatusActor,
  walletId: string,
  next: WalletStatus,
  reason: string,
): Promise<AdminWalletView> => {
  const updated = await WalletService.withWallet(walletId, async (tx, wallet) => {
    if (wallet.ownerType !== 'CUSTOMER') {
      throw WalletErrors.adjustmentInvalid('Only a Customer wallet has a managed status.');
    }
    if (wallet.status === next) throw WalletErrors.statusUnchanged(wallet.status);
    if (!STATUS_TRANSITIONS[wallet.status].includes(next)) {
      throw WalletErrors.statusTransitionInvalid(wallet.status, next);
    }
    if (next === 'CLOSED') {
      const active = await tx.walletReservation.count({ where: { walletId, status: 'ACTIVE' } });
      if (!wallet.balance.isZero() || !wallet.reservedBalance.isZero() || !wallet.pendingBalance.isZero() || active > 0) {
        throw WalletErrors.closeBlocked(
          'A wallet can only be closed with no balance, reservation or pending amount.',
        );
      }
    }
    const row = await tx.wallet.update({
      where: { id: walletId },
      data: {
        status: next,
        statusReason: reason.trim(),
        statusChangedAt: new Date(),
        statusChangedBy: actor.userId,
      },
    });
    await AdminAuditService.record(tx, {
      actor: { type: actor.role, userId: actor.userId, sessionId: actor.sessionId ?? null },
      module: 'wallet',
      eventType: 'wallet.status.changed',
      action: 'STATUS_CHANGE',
      resourceType: 'WALLET',
      resourceId: walletId,
      targetUserId: wallet.userId,
      permissionCode: 'admin:wallet:status-change',
      stepUp: actor.stepUp ?? null,
      reason,
      changedFields: ['status'],
      before: { status: wallet.status, walletReference: wallet.walletReference },
      after: { status: next, walletReference: wallet.walletReference },
      requestId: actor.requestId ?? null,
    });
    await enqueueOutboxEvent(tx, {
      eventName: WALLET_EVENT_NAMES.STATUS_CHANGED,
      aggregateType: 'WALLET',
      aggregateId: walletId,
      actorId: actor.userId,
      payload: {
        walletId,
        walletReference: wallet.walletReference,
        customerId: wallet.ownerId,
        previousStatus: wallet.status,
        status: next,
        reason: reason.trim().slice(0, 300),
      },
    });
    return row;
  });
  return getWallet(updated.id);
};

export const WalletAdminService = {
  listWallets,
  getWallet,
  listWalletTransactions,
  listTransactionsForWallet,
  listLedgerTransactions,
  getReconciliation,
  changeStatus,
};
