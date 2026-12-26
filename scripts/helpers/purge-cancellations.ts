import type appPrisma from '../../src/config/db';

/**
 * Test cleanup only. The Part 21 records of a Ride are permanent: the database refuses to delete
 * them, or the Ride they belong to. This sets the `app.ledger_purge` switch their triggers honour for
 * deletes. Application code never sets it.
 */
export async function purgeCancellations(
  prisma: typeof appPrisma,
  rideIds: readonly string[],
): Promise<void> {
  if (rideIds.length === 0) return;
  const where = { rideId: { in: [...rideIds] } };
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.ledger_purge', 'on', true)`;
      await tx.cancellationAdjustmentInstruction.deleteMany({ where });
      await tx.refundDispute.deleteMany({ where });
      await tx.refundAttempt.deleteMany({ where: { refund: where } });
      await tx.refundHistory.deleteMany({ where: { refund: where } });
      await tx.refund.deleteMany({ where });
      await tx.rideNoShow.deleteMany({ where });
      await tx.cancellationHistory.deleteMany({ where });
      await tx.cancellationFee.deleteMany({ where });
      await tx.rideCancellation.deleteMany({ where });
    },
    { timeout: 60_000 },
  );
}
