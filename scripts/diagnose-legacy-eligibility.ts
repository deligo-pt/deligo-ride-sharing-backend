/**
 * LOCAL-ONLY diagnostic: how do legacy drivers fare under the driver eligibility rules?
 *
 * Load representative legacy rows into a local database, apply the migrations, then run this.
 * It never writes: the "what-if" phases create Operator associations inside a transaction that is
 * always rolled back. It refuses to start unless DATABASE_URL and REDIS_URL are local
 * (see helpers/local-only-env.ts), so it cannot be pointed at a hosted database.
 *
 * Phases
 *   A  as migrated            nothing has been associated with an Operator yet
 *   B  Operator rules off     what is left once the Operator association is not the blocker
 *   C  all drivers -> an APPROVED Operator          (rolled back)
 *   D  all drivers -> a not-yet-approved Operator   (rolled back)
 *   E  as C, with every optional strict flag on     (rolled back)
 */
import './helpers/local-only-env';
import prisma from '../src/config/db';
import { EligibilityService } from '../src/modules/driver/eligibility.service';
import type { EligibilityResult } from '../src/modules/driver/eligibility.service';

type Policy = NonNullable<Parameters<typeof EligibilityService.evaluate>[2]>['policy'];

/** The six categories asked for, plus the blockers that sit next to them. */
const CATEGORIES: ReadonlyArray<{ label: string; codes: readonly string[] }> = [
  { label: 'Missing driving licence expiry', codes: ['DRIVER_DOCUMENT_EXPIRY_MISSING'] },
  { label: 'Missing Operator association', codes: ['OPERATOR_ASSOCIATION_MISSING'] },
  { label: 'Unapproved Operator', codes: ['OPERATOR_NOT_APPROVED', 'OPERATOR_SUSPENDED'] },
  { label: 'Missing vehicle assignment', codes: ['VEHICLE_ASSIGNMENT_MISSING'] },
  {
    label: 'Missing vehicle document expiry',
    codes: ['VEHICLE_DOCUMENT_EXPIRY_MISSING'],
  },
  {
    label: 'Expired documents (driver or vehicle)',
    codes: ['DRIVER_DOCUMENT_EXPIRED', 'VEHICLE_DOCUMENT_EXPIRED'],
  },
  { label: 'Vehicle document missing', codes: ['VEHICLE_DOCUMENT_MISSING'] },
  { label: 'Vehicle not approved', codes: ['VEHICLE_NOT_APPROVED'] },
  { label: 'Vehicle not owned by the Operator', codes: ['VEHICLE_OPERATOR_MISMATCH'] },
  {
    label: 'Operator licence expiry missing/expired',
    codes: ['OPERATOR_LICENCE_EXPIRY_MISSING', 'OPERATOR_LICENCE_EXPIRED'],
  },
  {
    label: 'KYC / documents not approved',
    codes: [
      'KYC_NOT_APPROVED',
      'DRIVER_DOCUMENTS_PENDING',
      'DRIVER_DOCUMENTS_REJECTED',
      'DRIVER_DOCUMENTS_MISSING',
    ],
  },
  {
    label: 'User or driver suspended / not active',
    codes: ['USER_NOT_ACTIVE', 'USER_SUSPENDED', 'DRIVER_SUSPENDED', 'DRIVER_BLOCKED'],
  },
  { label: 'Driver on an active ride', codes: ['DRIVER_HAS_ACTIVE_RIDE'] },
];

const names = new Map<string, string>();

const summarise = (title: string, results: Map<string, EligibilityResult>): void => {
  const all = [...results.values()];
  console.log(`\n=== ${title}`);
  console.log(
    `drivers evaluated: ${all.length}   eligible: ${all.filter((r) => r.eligible).length}   blocked: ${all.filter((r) => !r.eligible).length}`,
  );
  console.log('category'.padEnd(44) + 'blocking  warning');
  for (const c of CATEGORIES) {
    const blocking = all.filter((r) => r.reasons.some((x) => c.codes.includes(x.code))).length;
    const warning = all.filter((r) => r.warnings.some((x) => c.codes.includes(x.code))).length;
    if (blocking === 0 && warning === 0) continue;
    console.log(
      `  ${c.label.padEnd(42)}${String(blocking).padStart(6)}${String(warning).padStart(9)}`,
    );
  }
};

const perDriver = (results: Map<string, EligibilityResult>): void => {
  for (const [id, r] of [...results].sort((a, b) =>
    (names.get(a[0]) ?? '').localeCompare(names.get(b[0]) ?? ''),
  )) {
    const reasons = r.reasons.map((x) => x.code).join(', ') || '-';
    const warnings = r.warnings.map((x) => x.code).join(', ');
    console.log(
      `  ${(names.get(id) ?? id).padEnd(6)} ${r.eligible ? 'ELIGIBLE' : 'blocked '}  ${reasons}${warnings ? `   [warn: ${warnings}]` : ''}`,
    );
  }
};

class Rollback extends Error {}

/** Runs `work` in a transaction that is always rolled back. */
const whatIf = async (
  work: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<void>,
): Promise<void> => {
  try {
    await prisma.$transaction(async (tx) => {
      await work(tx);
      throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
};

const associateAll = async (
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  operatorUserEmail: string,
): Promise<string[]> => {
  const operator = await tx.tvdeOperator.findFirstOrThrow({
    where: { user: { email: operatorUserEmail } },
  });
  const drivers = await tx.driverProfile.findMany({
    where: { userId: { not: null } },
    select: { id: true, userId: true },
  });
  const now = new Date();
  for (const d of drivers) {
    await tx.driverOperatorAssociation.create({
      data: {
        driverProfileId: d.id,
        tvdeOperatorId: operator.id,
        status: 'ACTIVE',
        initiatedBy: 'OPERATOR',
        driverConsentAt: now,
        operatorApprovedAt: now,
        activatedAt: now,
      },
    });
  }
  await tx.vehicle.updateMany({ data: { tvdeOperatorId: operator.id } });
  return drivers.map((d) => d.userId!);
};

const main = async (): Promise<void> => {
  const users = await prisma.user.findMany({
    where: { role: 'DRIVER' },
    select: { id: true, email: true },
  });
  for (const u of users) names.set(u.id, (u.email ?? u.id).split('@')[0].toUpperCase());
  const ids = users.map((u) => u.id);
  console.log(`Local legacy diagnostic. Drivers in this database: ${ids.length}`);

  const a = await EligibilityService.evaluate(prisma, ids);
  summarise('A. As migrated (no Operator associations exist yet)', a);
  perDriver(a);

  const b = await EligibilityService.evaluate(prisma, ids, {
    policy: { requireApprovedOperator: false },
  });
  summarise('B. Operator rules switched off: what remains', b);
  perDriver(b);

  await whatIf(async (tx) => {
    const driverIds = await associateAll(tx, 'f1@legacy.test');
    const c = await EligibilityService.evaluate(tx, driverIds);
    summarise('C. What-if: every driver ACTIVE with the APPROVED Operator (rolled back)', c);
    perDriver(c);

    const strict: Policy = {
      requireVehicleDocuments: true,
      requireVehicleDocumentExpiry: true,
      requireOperatorLicenceExpiry: true,
    };
    const e = await EligibilityService.evaluate(tx, driverIds, { policy: strict });
    summarise('E. As C, with every optional strict flag on (rolled back)', e);
  });

  await whatIf(async (tx) => {
    const driverIds = await associateAll(tx, 'f2@legacy.test');
    const d = await EligibilityService.evaluate(tx, driverIds);
    summarise('D. What-if: every driver ACTIVE with a NOT-yet-approved Operator (rolled back)', d);
  });

  const stillThere = await prisma.driverOperatorAssociation.count();
  console.log(
    `\nAssociation rows after the run (must equal the count before it, 0 for a fresh legacy load): ${stillThere}`,
  );
};

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit(process.exitCode ?? 0);
  });
