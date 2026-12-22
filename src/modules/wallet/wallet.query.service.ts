import type { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { buildPaginationMeta } from '../../types/api.types';
import { WALLET_CURRENCY } from './wallet.constant';
import { WalletErrors } from './wallet.errors';
import type {
  MyTransactionList,
  MyWalletView,
  WalletBalanceView,
  WalletTransactionList,
  WalletView,
} from './wallet.interface';
import { presentWallet } from './wallet.presenter';
import { WalletAdminService } from './wallet.admin.service';
import { WalletService } from './wallet.service';
import type { CustomerTransactionsQuery, MyTransactionsQuery } from './wallet.validation';

/** Amounts leave the API as strings with exactly 2 decimals, so no client ever rounds a float. */
const money = (value: Prisma.Decimal): string => value.toFixed(2);

/**
 * The caller's balance. A user who never earned anything has no wallet row yet; that reads as zero,
 * and reading never creates one.
 */
const getMyWallet = async (userId: string): Promise<MyWalletView> => {
  const wallet = await prisma.wallet.findUnique({
    where: { userId },
    select: { balance: true, currency: true, updatedAt: true },
  });
  return {
    balance: wallet ? money(wallet.balance) : '0.00',
    currency: wallet?.currency ?? WALLET_CURRENCY,
    updatedAt: wallet?.updatedAt ?? null,
  };
};

/**
 * The caller's ledger, newest first. `reference` (the ride that triggered a reward) is left out on
 * purpose: for a referral reward it points at another person's ride.
 */
const listMyTransactions = async (
  userId: string,
  query: MyTransactionsQuery,
): Promise<MyTransactionList> => {
  const where: Prisma.WalletTransactionWhereInput = {
    wallet: { userId },
    ...(query.type && { type: query.type }),
  };
  const [total, rows] = await Promise.all([
    prisma.walletTransaction.count({ where }),
    prisma.walletTransaction.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: {
        id: true,
        type: true,
        amount: true,
        currency: true,
        balanceAfter: true,
        description: true,
        referralId: true,
        createdAt: true,
      },
    }),
  ]);

  return {
    transactions: rows.map((row) => ({
      id: row.id,
      type: row.type,
      amount: money(row.amount),
      currency: row.currency,
      balanceAfter: row.balanceAfter === null ? null : money(row.balanceAfter),
      description: row.description,
      referralId: row.type === 'REFERRAL_REWARD' ? row.referralId : null,
      createdAt: row.createdAt,
    })),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

/**
 * The Customer's own wallet (Part 18 §19.1). Always the caller's: the wallet is found from the
 * authenticated user, never from the request. It is created on first use if it does not exist.
 */
const getCustomerWallet = async (userId: string): Promise<WalletView> => {
  // A read takes no row lock, so polling a balance never waits for, or delays, a money movement.
  const existing = await prisma.wallet.findUnique({ where: { userId } });
  if (existing) {
    if (existing.ownerType !== 'CUSTOMER') throw WalletErrors.accessDenied();
    return presentWallet(existing);
  }
  // First use: only now is a wallet created (the insert is idempotent under concurrent first reads).
  const wallet = await prisma.$transaction(async (tx) => {
    await WalletService.lockCustomerWallet(tx, userId);
    return tx.wallet.findUniqueOrThrow({ where: { userId } });
  });
  return presentWallet(wallet);
};

const getCustomerBalance = async (userId: string): Promise<WalletBalanceView> => {
  const wallet = await getCustomerWallet(userId);
  return {
    walletReference: wallet.walletReference,
    currency: wallet.currency,
    availableBalance: wallet.availableBalance,
    status: wallet.status,
  };
};

const listCustomerTransactions = async (
  userId: string,
  query: CustomerTransactionsQuery,
): Promise<WalletTransactionList> => {
  const wallet = await prisma.wallet.findUnique({
    where: { userId },
    select: { id: true, walletReference: true, ownerType: true },
  });
  if (!wallet || wallet.ownerType !== 'CUSTOMER') throw WalletErrors.notFound();
  return WalletAdminService.listTransactionsForWallet(wallet.id, wallet.walletReference, query);
};

export const WalletQueryService = {
  getMyWallet,
  listMyTransactions,
  getCustomerWallet,
  getCustomerBalance,
  listCustomerTransactions,
};
