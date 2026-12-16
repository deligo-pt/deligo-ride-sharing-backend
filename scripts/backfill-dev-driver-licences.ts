/**
 * Fills placeholder driving licence details on DEV / TEST Drivers that have none, so data created
 * before the licence was collected can still be assigned and found eligible.
 *
 * It refuses to run outside a development database on this machine: a licence number is regulated
 * data and must never be invented for a real Driver (the M11 migration copies real ones from
 * verified documents instead). Drivers without an account (pending invitations) are left alone.
 *
 *   npm run backfill:dev-driver-licences            # report only
 *   npm run backfill:dev-driver-licences -- --apply
 */
import 'dotenv/config';
import prisma from '../src/config/db';
import { isLocalUrl } from './helpers/local-only-rules';

const assertLocalDevelopment = (): void => {
  const urls = [process.env.DATABASE_URL, process.env.DIRECT_URL].filter(
    (url): url is string => !!url,
  );
  if (process.env.NODE_ENV !== 'development' || urls.length === 0 || !urls.every(isLocalUrl)) {
    console.error(
      '⛔ Refusing to run: needs NODE_ENV=development and a database on localhost or 127.0.0.1.',
    );
    process.exit(1);
  }
};

const main = async (): Promise<void> => {
  assertLocalDevelopment();
  const apply = process.argv.includes('--apply');

  const drivers = await prisma.driverProfile.findMany({
    where: {
      userId: { not: null },
      isDeleted: false,
      anonymizedAt: null,
      OR: [{ licenseNumber: null }, { licenseCategory: null }, { licenseIssueDate: null }],
    },
    select: { id: true, licenseNumber: true, licenseCategory: true, licenseIssueDate: true },
  });
  console.info(`${drivers.length} driver(s) with incomplete licence details.`);

  if (apply) {
    for (const driver of drivers) {
      await prisma.driverProfile.update({
        where: { id: driver.id },
        data: {
          licenseNumber: driver.licenseNumber ?? `DEV-${driver.id.toUpperCase()}`.slice(0, 32),
          licenseCategory: driver.licenseCategory ?? 'B',
          licenseIssueDate: driver.licenseIssueDate ?? new Date('2015-01-15'),
        },
      });
    }
    console.info(`Updated ${drivers.length} driver(s) with placeholder values.`);
  } else {
    console.info('Report only. Pass --apply to write placeholder values.');
  }
  await prisma.$disconnect();
};

main().then(
  () => process.exit(0),
  (err: unknown) => {
    console.error(err);
    process.exit(1);
  },
);
