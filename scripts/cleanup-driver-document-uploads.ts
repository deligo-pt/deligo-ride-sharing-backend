/**
 * Operator tool: removes private Driver Document uploads that were never submitted.
 *
 * It uses the configured database and private bucket, and they MUST belong to the same environment:
 * against another environment's database every upload in the bucket looks unreferenced. So it only
 * reports by default; check the numbers before adding --apply.
 *
 *   npm run cleanup:driver-document-uploads              # report only
 *   npm run cleanup:driver-document-uploads -- --apply   # delete
 */
import 'dotenv/config';
import prisma from '../src/config/db';
import { cleanupOrphanedUploads } from '../src/modules/driver-document/driver-document.cleanup';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== '--apply');
  if (unknown.length > 0) throw new Error(`Unknown argument: ${unknown.join(' ')}`);

  const result = await cleanupOrphanedUploads({ apply: args.includes('--apply') });
  console.log(JSON.stringify(result, null, 2));
  if (result.failed > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error('❌ Cleanup failed:', (err as Error).message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
