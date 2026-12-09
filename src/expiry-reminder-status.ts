/**
 * Prints the expiry reminder ledger summary of the configured database. Read-only: counts and
 * fixed codes, no personal data. Works whether or not reminders are enabled.
 *
 *   npm run expiry-reminder:status          (development)
 *   node dist/expiry-reminder-status.js     (built image)
 */
import prisma from './config/db';
import {
  summarizeExpiryReminderLedger,
  type ExpiryStatusDb,
} from './modules/expiry-reminder/expiry-reminder.status';

const main = async (): Promise<void> => {
  try {
    // The app's extended client has the same `groupBy`; only Prisma's generic types differ.
    const db = prisma as unknown as ExpiryStatusDb;
    const summary = await summarizeExpiryReminderLedger(db, new Date());
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    await prisma.$disconnect();
  }
};

main().catch((error: unknown) => {
  console.error(`Status query failed (${error instanceof Error ? error.name : 'unknown error'})`);
  process.exit(1);
});
