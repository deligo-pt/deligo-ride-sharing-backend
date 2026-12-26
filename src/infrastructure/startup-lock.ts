import prisma from '../config/db';

const TIMEOUT_MS = 120_000;

/**
 * Runs a startup step on one instance at a time. Instances of a new release start together, and two
 * that register the same missing row at once would make one of them stop. The lock belongs to a
 * transaction, so it is released even when the process dies.
 */
export const withStartupLock = (work: () => Promise<void>): Promise<void> =>
  prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('deligo:startup'))`;
      await work();
    },
    { maxWait: TIMEOUT_MS, timeout: TIMEOUT_MS },
  );
