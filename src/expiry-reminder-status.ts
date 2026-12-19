import prisma from './config/db';
import {
  summarizeExpiryReminderLedger,
  type ExpiryStatusDb,
} from './modules/expiry-reminder/expiry-reminder.status';

const main = async (): Promise<void> => {
  try {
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
