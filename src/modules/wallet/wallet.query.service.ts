import type { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { buildPaginationMeta } from '../../types/api.types';
import { WALLET_CURRENCY } from './wallet.constant';
import type { MyTransactionList, MyWalletView } from './wallet.interface';
import type { MyTransactionsQuery } from './wallet.validation';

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

export const WalletQueryService = { getMyWallet, listMyTransactions };
