/**
 * Operator tool: records the documents of the legacy `DriverDocument` rows as document versions.
 * See `driver-document.backfill` for the rules. It only reports by default, and a repeated run adds
 * nothing.
 *
 *   npm run backfill:driver-documents              # report only
 *   npm run backfill:driver-documents -- --apply   # write
 */
import 'dotenv/config';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { backfillDriverDocuments } from '../src/modules/driver-document/driver-document.backfill';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== '--apply');
  if (unknown.length > 0) throw new Error(`Unknown argument: ${unknown.join(' ')}`);

  const result = await backfillDriverDocuments({ apply: args.includes('--apply') });
  console.log(JSON.stringify(result, null, 2));
  if (result.failed.length > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error('❌ Backfill failed:', (err as Error).message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });
