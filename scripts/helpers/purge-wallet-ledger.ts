import type appPrisma from '../../src/config/db';

type AppPrisma = typeof appPrisma;

/**
 * Test cleanup only. The ledger is append-only: the database refuses to delete a ledger entry or
 * transaction, and wallets that own ledger entries cannot be deleted. This helper sets the
 * `app.ledger_purge` switch that the append-only triggers honour for deletes, inside one
 * transaction, and removes every wallet record, wallets included, of the given users so the users can be deleted.
 * Application code never sets it.
 */
export async function purgeWalletData(prisma: AppPrisma, userIds: readonly string[]): Promise<void> {
  if (userIds.length === 0) return;
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.ledger_purge', 'on', true)`;
      const wallets = await tx.wallet.findMany({
        where: { userId: { in: [...userIds] } },
        select: { id: true },
      });
      const walletIds = wallets.map((wallet) => wallet.id);
      if (walletIds.length === 0) return;

      const transactions = await tx.walletTransaction.findMany({
        where: { walletId: { in: walletIds } },
        select: { ledgerTransactionId: true },
      });
      const entryJournals = await tx.ledgerEntry.findMany({
        where: { walletId: { in: walletIds } },
        select: { ledgerTransactionId: true },
      });
      const journalIds = [
        ...new Set(
          [...transactions.map((row) => row.ledgerTransactionId), ...entryJournals.map((row) => row.ledgerTransactionId)].filter(
            (id): id is string => id !== null,
          ),
        ),
      ];

      await tx.walletReconciliationRecord.deleteMany({ where: { walletId: { in: walletIds } } });
      await tx.walletAdjustment.deleteMany({ where: { walletId: { in: walletIds } } });
      await tx.walletTransaction.updateMany({
        where: { walletId: { in: walletIds } },
        data: { originalTransactionId: null, reservationId: null },
      });
      await tx.walletTransaction.deleteMany({ where: { walletId: { in: walletIds } } });
      await tx.walletReservation.deleteMany({ where: { walletId: { in: walletIds } } });
      if (journalIds.length > 0) {
        await tx.ledgerEntry.deleteMany({ where: { ledgerTransactionId: { in: journalIds } } });
        await tx.ledgerTransaction.deleteMany({
          where: { id: { in: journalIds }, reversalOfId: { not: null } },
        });
        await tx.ledgerTransaction.deleteMany({ where: { id: { in: journalIds } } });
      }
      // A wallet without its history would disagree with the ledger, so it goes too.
      await tx.wallet.deleteMany({ where: { id: { in: walletIds } } });
    },
    { timeout: 60_000 },
  );
}
