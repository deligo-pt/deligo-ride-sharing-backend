import 'dotenv/config';
import bcrypt from 'bcrypt';
import {
  Prisma,
  PrismaClient,
  DiscountType,
  DocumentStatus,
  FleetManagerPermission,
  OperatorDocumentType,
  OperatorStatus,
  KycStatus,
  User,
  UserRole,
  UserStatus,
  VehicleApprovalStatus,
  VehicleClass,
  VehicleDocumentCategory,
  VehicleInspectionType,
  VehicleType,
  ZoneType,
} from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { WalletService } from '../src/modules/wallet/wallet.service';
import type { LedgerDb } from '../src/modules/wallet/wallet.interface';
import { AdminProfileProvisioner } from '../src/modules/admin/admin-profile.provisioner';
import { syncAdminPermissions } from '../src/modules/admin/admin-permission.registry';
import { ADMIN_PERMISSION_CATALOGUE } from '../src/modules/admin/admin-permission-catalogue';

const LOCAL_DB_HOSTS = new Set(['localhost', '127.0.0.1']);

const refuse = (reason: string): never => {
  console.error(`⛔ Refusing to run the dev seed: ${reason}`);
  process.exit(1);
};

const databaseHosts = (connectionString: string): string[] => {
  try {
    const url = new URL(connectionString);
    const overrides = url.searchParams.getAll('host');
    return (overrides.length > 0 ? overrides : [url.hostname]).map((host) => host.toLowerCase());
  } catch {
    return refuse('DATABASE_URL is not a valid connection URL.');
  }
};

const resolveSafeDatabaseUrl = (): string => {
  if (process.env.NODE_ENV === 'production') {
    refuse('NODE_ENV is "production".');
  }

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    return refuse('DATABASE_URL is not set.');
  }

  const remoteHosts = databaseHosts(connectionString).filter((host) => !LOCAL_DB_HOSTS.has(host));
  if (remoteHosts.length > 0) {
    const target = remoteHosts.join(', ') || '(no host in URL)';

    if (process.env.ALLOW_HOSTED_DB_SEED !== 'true') {
      refuse(
        `DATABASE_URL points to a non-local host: ${target}\n` +
          '   This seed creates accounts whose passwords are public in the repository.\n' +
          '   If you really mean to seed that database, run:\n' +
          '   ALLOW_HOSTED_DB_SEED=true pnpm run seed:dev',
      );
    }

    console.warn(`⚠️  ALLOW_HOSTED_DB_SEED=true: seeding the non-local database at ${target}\n`);
  }

  return connectionString;
};

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: resolveSafeDatabaseUrl() }),
});

const BCRYPT_SALT_ROUNDS = 12;
const CURRENCY = 'EUR';
const DOCUMENT_EXPIRY = new Date('2030-12-31');
const SAMPLE_DOCUMENT_URL = 'https://images.unsplash.com/photo-1544620347-c4fd4a3d5957?w=800';
const SAMPLE_SELFIE_URL = 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=800';
const LISBON_CENTRE = { lat: 38.7223, lng: -9.1393 };

const KYC_DOCUMENT_FIELDS = {
  drivingLicenseUrl: SAMPLE_DOCUMENT_URL,
  drivingLicenseExpiresAt: DOCUMENT_EXPIRY,
  nationalIdUrl: SAMPLE_DOCUMENT_URL,
  nationalIdExpiresAt: DOCUMENT_EXPIRY,
  driverSelfieUrl: SAMPLE_SELFIE_URL,
  proofOfAddressUrl: SAMPLE_DOCUMENT_URL,
  proofOfAddressExpiresAt: DOCUMENT_EXPIRY,
  taxIdUrl: SAMPLE_DOCUMENT_URL,
  taxIdExpiresAt: DOCUMENT_EXPIRY,
};

const PRICING_RULES: [VehicleType, number, number, number][] = [
  [VehicleType.Hatchback, 2.0, 1.5, 0.1],
  [VehicleType.Micro, 1.5, 1.2, 0.08],
  [VehicleType.Sedan, 3.0, 2.0, 0.15],
  [VehicleType.SUV, 5.0, 3.0, 0.25],
  [VehicleType.Motorcycle, 1.0, 0.9, 0.06],
  [VehicleType.PickupTruck, 4.0, 2.5, 0.2],
];

const ZONES: { name: string; surchargeAmount: number; polygon: [number, number][] }[] = [
  {
    name: 'Lisbon Airport (LIS)',
    surchargeAmount: 5.0,
    polygon: [
      [38.79, -9.145],
      [38.79, -9.12],
      [38.765, -9.12],
      [38.765, -9.145],
    ],
  },
  {
    name: 'Oriente Station',
    surchargeAmount: 2.5,
    polygon: [
      [38.77, -9.101],
      [38.77, -9.097],
      [38.766, -9.097],
      [38.766, -9.101],
    ],
  },
];

const PROMO_CODE = 'WELCOME20';
const PROMO_VALIDITY_DAYS = 365;

interface SeedAccount {
  email: string;
  password: string;
  phone: string;
  referralCode: string;
  firstName: string;
  lastName: string;
  role: UserRole;
  status: UserStatus;
  isPhoneVerified?: boolean;
}

const SUPER_ADMIN: SeedAccount = {
  email: 'superadmin@deligo.test',
  password: 'SuperAdmin@123',
  phone: '+15550009001',
  referralCode: 'DEV-SADMIN',
  firstName: 'Super',
  lastName: 'Admin',
  role: UserRole.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
};

/// A regular ADMIN (not SUPER_ADMIN), used to exercise the ADMIN/SUPER_ADMIN boundary locally.
/// Production ADMINs are created through the invitation flow; this one exists only in the dev seed.
const ADMIN: SeedAccount = {
  email: 'admin@deligo.test',
  password: 'Admin@123',
  phone: '+15550009007',
  referralCode: 'DEV-ADMIN',
  firstName: 'Dev',
  lastName: 'Admin',
  role: UserRole.ADMIN,
  status: UserStatus.ACTIVE,
};

const PENDING_DRIVER: SeedAccount = {
  email: 'driver.pending@deligo.test',
  password: 'Driver@123',
  phone: '+15550009002',
  referralCode: 'DEV-DRVPND',
  firstName: 'Pending',
  lastName: 'Driver',
  role: UserRole.DRIVER,
  status: UserStatus.PENDING_VERIFICATION,
};

// The email predates Operators (it was a "fleet manager" onboarding for a business); it is kept so
// that re-running the seed after the Sprint 1 migration finds the same, converted, account.
const APPROVED_OPERATOR: SeedAccount = {
  email: 'operator.approved@deligo.test',
  password: 'Operator@123',
  phone: '+15550009005',
  referralCode: 'DEV-OPAPPR',
  firstName: 'Approved',
  lastName: 'Operator',
  role: UserRole.TVDE_OPERATOR,
  status: UserStatus.ACTIVE,
};

const PENDING_OPERATOR: SeedAccount = {
  email: 'fleet.pending@deligo.test',
  password: 'Fleet@123',
  phone: '+15550009003',
  referralCode: 'DEV-FLTPND',
  firstName: 'Pending',
  lastName: 'Operator',
  role: UserRole.TVDE_OPERATOR,
  status: UserStatus.PENDING_VERIFICATION,
};

/// A Fleet Manager appointed by the approved dev Operator. Part 6 gives the Operator owner the
/// ability to grant these permissions; the seed grants all of them so every association action can
/// be tried locally.
const FLEET_MANAGER: SeedAccount = {
  email: 'fleet.manager@deligo.test',
  password: 'Fleet@123',
  phone: '+15550009006',
  referralCode: 'DEV-FLTMGR',
  firstName: 'Fleet',
  lastName: 'Manager',
  role: UserRole.FLEET_MANAGER,
  status: UserStatus.ACTIVE,
  isPhoneVerified: true,
};

const FLEET_MANAGER_PERMISSIONS: FleetManagerPermission[] = [
  'DRIVER_VIEW',
  'DRIVER_INVITE',
  'ASSOCIATION_REVIEW',
  'ASSOCIATION_SUSPEND',
  'ASSOCIATION_REINSTATE',
  'ASSOCIATION_TERMINATE',
  'ASSOCIATION_TERMINATION_CONFIRM',
  'VEHICLE_VIEW',
  'VEHICLE_CREATE',
  'VEHICLE_UPDATE',
  'VEHICLE_DOCUMENT_MANAGE',
  'VEHICLE_SUSPEND',
  'VEHICLE_DEACTIVATE',
  'ASSIGNMENT_VIEW',
  'ASSIGNMENT_CREATE',
  'ASSIGNMENT_UPDATE',
  'ASSIGNMENT_SUSPEND',
  'ASSIGNMENT_REACTIVATE',
  'ASSIGNMENT_TERMINATE',
];

/// A Fleet Manager with read-only permissions. Used by the Part 7 collection to prove that a
/// Fleet Manager without VEHICLE_CREATE is refused, and by the Part 6 boundary checks.
const FLEET_MANAGER_LIMITED: SeedAccount = {
  email: 'fleet.limited@deligo.test',
  password: 'Fleet@123',
  phone: '+15550009008',
  referralCode: 'DEV-FLTLTD',
  firstName: 'Limited',
  lastName: 'Manager',
  role: UserRole.FLEET_MANAGER,
  status: UserStatus.ACTIVE,
  isPhoneVerified: true,
};

const FLEET_MANAGER_LIMITED_PERMISSIONS: FleetManagerPermission[] = ['DRIVER_VIEW', 'VEHICLE_VIEW'];

const READY_DRIVER: SeedAccount = {
  email: 'driver.ready@deligo.test',
  password: 'Driver@123',
  phone: '+351910000001',
  referralCode: 'DEV-DRVRDY',
  firstName: 'Ready',
  lastName: 'Driver',
  role: UserRole.DRIVER,
  status: UserStatus.ACTIVE,
  isPhoneVerified: true,
};

/// An approved, eligible Driver with NO association, vehicle assignment or ride. Use this account
/// to run the Part 6 invitation -> acceptance -> activation workflow by hand; driver.ready already
/// has a live association with the approved dev Operator.
const FREE_DRIVER: SeedAccount = {
  email: 'driver.free@deligo.test',
  password: 'Driver@123',
  phone: '+15550009009',
  referralCode: 'DEV-DRVFREE',
  firstName: 'Free',
  lastName: 'Driver',
  role: UserRole.DRIVER,
  status: UserStatus.ACTIVE,
  isPhoneVerified: true,
};

/// Four unassociated Drivers used by the unified Part 6 Postman workflow. They are deliberately
/// separate from driver.ready (which already has an association and vehicle) and driver.free.
const PART6_DRIVERS: SeedAccount[] = [
  {
    email: 'driver.a@deligo.test',
    password: 'Driver@123',
    phone: '+15550009101',
    referralCode: 'DEV-DRVA',
    firstName: 'Driver',
    lastName: 'A',
    role: UserRole.DRIVER,
    status: UserStatus.ACTIVE,
    isPhoneVerified: true,
  },
  {
    email: 'driver.b@deligo.test',
    password: 'Driver@123',
    phone: '+15550009102',
    referralCode: 'DEV-DRVB',
    firstName: 'Driver',
    lastName: 'B',
    role: UserRole.DRIVER,
    status: UserStatus.ACTIVE,
    isPhoneVerified: true,
  },
  {
    email: 'driver.c@deligo.test',
    password: 'Driver@123',
    phone: '+15550009103',
    referralCode: 'DEV-DRVC',
    firstName: 'Driver',
    lastName: 'C',
    role: UserRole.DRIVER,
    status: UserStatus.ACTIVE,
    isPhoneVerified: true,
  },
  {
    email: 'driver.d@deligo.test',
    password: 'Driver@123',
    phone: '+15550009104',
    referralCode: 'DEV-DRVD',
    firstName: 'Driver',
    lastName: 'D',
    role: UserRole.DRIVER,
    status: UserStatus.ACTIVE,
    isPhoneVerified: true,
  },
];

const TEST_CUSTOMER: SeedAccount = {
  email: 'customer@deligo.test',
  password: 'Customer@123',
  phone: '+351910000002',
  referralCode: 'DEV-CUSTMR',
  firstName: 'Test',
  lastName: 'Customer',
  role: UserRole.CUSTOMER,
  status: UserStatus.ACTIVE,
  isPhoneVerified: true,
};

const report = (label: string, created: boolean): void => {
  console.log(`   ${created ? '➕ created ' : '✔️  kept    '} ${label}`);
};

/** The verifications an eligible Driver needs on top of KYC: Group 2, CMTVDE, IMT and criminal record. */
const seedDriverCompliance = async (
  tx: Tx,
  driverProfileId: string,
  userId: string,
): Promise<void> => {
  await tx.driverProfile.update({
    where: { id: driverProfileId },
    data: {
      imtRegistrationExpiresAt: DOCUMENT_EXPIRY,
      criminalRecordStatus: 'VALID',
      criminalRecordCheckedAt: new Date(),
      criminalRecordValidUntil: DOCUMENT_EXPIRY,
    },
  });
  for (const type of ['GROUP_2', 'CMTVDE'] as const) {
    const existing = await tx.driverDocumentRecord.findFirst({
      where: { driverProfileId, type },
      select: { id: true },
    });
    if (existing) continue;
    await tx.driverDocumentRecord.create({
      data: {
        driverProfileId,
        type,
        version: 1,
        isCurrent: true,
        status: 'VERIFIED',
        issuedAt: new Date('2022-01-15'),
        expiresAt: DOCUMENT_EXPIRY,
        submittedAt: new Date(),
        uploadedById: userId,
        reviewedAt: new Date(),
      },
    });
  }
};

const seedPricingRules = async (): Promise<void> => {
  console.log('💰 Pricing rules');
  for (const [vehicleType, baseFare, perKmRate, perMinRate] of PRICING_RULES) {
    const existing = await prisma.pricingRule.findUnique({ where: { vehicleType } });
    await prisma.pricingRule.upsert({
      where: { vehicleType },
      update: {},
      create: {
        vehicleType,
        baseFare,
        perKmRate,
        perMinRate,
        surgeMultiplier: 1.0,
        adminFeePercentage: 20.0,
      },
    });
    report(vehicleType, !existing);
  }
};

const LEGACY_TAX_POLICY = {
  mode: 'EXCLUSIVE',
  rate: '0.05',
  label: 'LEGACY_BASELINE_PENDING_APPROVAL',
  taxableComponents: [
    'BASE_FARE',
    'DISTANCE_FARE',
    'TIME_FARE',
    'WAITING_CHARGE',
    'ADDITIONAL_CHARGE',
    'SURGE_ADJUSTMENT',
    'BOOKING_FEE',
  ],
};

const seedPricingConfigs = async (): Promise<void> => {
  console.log('🏷️  Pricing configs');
  for (const [vehicleType] of PRICING_RULES) {
    const rule = await prisma.pricingRule.findUnique({ where: { vehicleType } });
    if (!rule) continue;
    const name = `baseline-${vehicleType.toLowerCase()}`;
    const existing = await prisma.pricingConfig.findUnique({
      where: { name_version: { name, version: 1 } },
    });
    if (!existing) {
      const config = await prisma.pricingConfig.create({
        data: {
          name,
          version: 1,
          vehicleCategory: vehicleType,
          baseFare: rule.baseFare,
          pricePerKm: rule.perKmRate,
          pricePerMinute: rule.perMinRate,
          minimumFare: 0,
          waitingChargePerMinute: 0,
          freeWaitingMinutes: 0,
          bookingFee: 0.5,
          surgeMultiplier: 1,
          surgeEnabled: false,
          surgeEligibleComponents: [],
          currency: CURRENCY,
          taxPolicy: LEGACY_TAX_POLICY,
          status: 'ACTIVE',
          effectiveFrom: new Date(),
          createdBy: 'SYSTEM',
        },
      });
      await prisma.pricingHistory.create({
        data: {
          pricingConfigId: config.id,
          version: 1,
          action: 'CREATED',
          afterSnapshot: {
            name: config.name,
            version: config.version,
            vehicleCategory: config.vehicleCategory,
            status: config.status,
            currency: config.currency,
          },
          reason: 'Development seed baseline configuration',
        },
      });
    }
    report(name, !existing);
  }
};

const seedZones = async (): Promise<void> => {
  console.log('🌍 Surcharge zones');
  for (const zone of ZONES) {
    const existing = await prisma.zone.findFirst({ where: { name: zone.name } });
    if (!existing) {
      await prisma.zone.create({ data: { ...zone, type: ZoneType.SURCHARGE, isActive: true } });
    }
    report(`${zone.name} (+${zone.surchargeAmount.toFixed(2)} ${CURRENCY})`, !existing);
  }
};

const seedPromoCode = async (): Promise<void> => {
  console.log('🎟️  Promo code');
  const existing = await prisma.promoCode.findUnique({ where: { code: PROMO_CODE } });
  const validFrom = new Date();
  const validUntil = new Date(validFrom.getTime() + PROMO_VALIDITY_DAYS * 24 * 60 * 60 * 1000);

  await prisma.promoCode.upsert({
    where: { code: PROMO_CODE },
    update: {},
    create: {
      code: PROMO_CODE,
      discountType: DiscountType.PERCENTAGE,
      discountValue: 20,
      maxDiscountCap: 5,
      minRideValue: 0,
      maxGlobalUses: 1000,
      validFrom,
      validUntil,
      isActive: true,
    },
  });
  report(`${PROMO_CODE} (20% off, up to 5.00 ${CURRENCY})`, !existing);
};

class SeedConflict extends Error {}

type Tx = Prisma.TransactionClient;

const ensureUser = async (tx: Tx, account: SeedAccount, passwordHash: string): Promise<User> => {
  let user = await tx.user.findUnique({ where: { email: account.email } });

  if (user && (user.role !== account.role || user.isDeleted)) {
    throw new SeedConflict(
      `${account.email} already exists as ${user.isDeleted ? 'a deleted user' : user.role}.`,
    );
  }

  if (!user) {
    const holder = await tx.user.findFirst({
      where: { OR: [{ phone: account.phone }, { referralCode: account.referralCode }] },
      select: { id: true },
    });
    if (holder) {
      throw new SeedConflict(
        `phone ${account.phone} or referral code ${account.referralCode} belongs to user ${holder.id}.`,
      );
    }

    user = await tx.user.create({
      data: {
        email: account.email,
        phone: account.phone,
        firstName: account.firstName,
        lastName: account.lastName,
        role: account.role,
        status: account.status,
        isEmailVerified: true,
        isPhoneVerified: account.isPhoneVerified ?? false,
        referralCode: account.referralCode,
      },
    });
  }

  await tx.account.upsert({
    where: {
      provider_providerAccountId: { provider: 'CREDENTIALS', providerAccountId: user.id },
    },
    update: {},
    create: {
      userId: user.id,
      provider: 'CREDENTIALS',
      providerAccountId: user.id,
      email: account.email,
      passwordHash,
    },
  });

  return user;
};

// The balance is only ever changed through the ledger, so an opening balance is an ADJUSTMENT entry
// (idempotent: re-running the seed does not credit it again). The wallet itself starts at zero.
const ensureWallet = async (tx: Tx, userId: string, balance: number): Promise<void> => {
  await tx.wallet.upsert({
    where: { userId },
    update: {},
    create: { userId, balance: 0, currency: CURRENCY },
  });
  if (balance > 0) {
    await WalletService.postEntry(tx as unknown as LedgerDb, {
      userId,
      amount: balance.toFixed(2),
      type: 'ADJUSTMENT',
      idempotencyKey: `seed:opening-balance:${userId}`,
      description: 'Dev seed opening balance',
    });
  }
};

const skippedAccounts: string[] = [];

const seedAccount = async (
  account: SeedAccount,
  createRelated: (tx: Tx, user: User) => Promise<void>,
): Promise<void> => {
  const existed = await prisma.user.findUnique({
    where: { email: account.email },
    select: { id: true },
  });
  const passwordHash = await bcrypt.hash(account.password, BCRYPT_SALT_ROUNDS);

  try {
    await prisma.$transaction(
      async (tx) => {
        const user = await ensureUser(tx, account, passwordHash);
        await createRelated(tx, user);
      },
      { maxWait: 10_000, timeout: 30_000 },
    );
    report(account.email, !existed);
  } catch (err) {
    const isUniqueClash =
      err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
    if (!(err instanceof SeedConflict) && !isUniqueClash) throw err;

    skippedAccounts.push(account.email);
    console.warn(
      `   ⚠️  skipped  ${account.email}: ${
        err instanceof SeedConflict
          ? err.message
          : 'a unique value (licence plate, licence or tax number) is already in use.'
      } Nothing was changed for this account.`,
    );
  }
};

/**
 * The ADMIN role alone grants nothing, so the dev Admin gets every code an ADMIN may hold. Local
 * development only: real accounts are granted codes by a SUPER_ADMIN.
 */
const grantDevAdminPermissions = async (
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> => {
  // The seed uses a plain client; the registry is typed for the application's extended one.
  await syncAdminPermissions(
    tx as unknown as Parameters<typeof syncAdminPermissions>[0],
    ADMIN_PERMISSION_CATALOGUE,
  );
  const grantor = await tx.user.findUniqueOrThrow({
    where: { email: SUPER_ADMIN.email },
    select: { id: true },
  });
  const permissions = await tx.permission.findMany({
    where: {
      code: { in: ADMIN_PERMISSION_CATALOGUE.filter((d) => !d.superAdminOnly).map((d) => d.code) },
    },
    select: { id: true },
  });
  await tx.userPermission.createMany({
    data: permissions.map((permission) => ({
      userId,
      permissionId: permission.id,
      scopeType: 'PLATFORM' as const,
      scopeKey: 'PLATFORM',
      grantedByUserId: grantor.id,
    })),
    skipDuplicates: true,
  });
};

const seedAccounts = async (): Promise<void> => {
  console.log('👤 Accounts');

  await seedAccount(SUPER_ADMIN, async (tx, user) => {
    await AdminProfileProvisioner.ensure(tx, {
      userId: user.id,
      role: 'SUPER_ADMIN',
      displayName: 'Dev Super Admin',
      accessLabel: null,
      assignedRegion: 'Global',
    });
  });

  await seedAccount(ADMIN, async (tx, user) => {
    await AdminProfileProvisioner.ensure(tx, {
      userId: user.id,
      role: 'ADMIN',
      displayName: 'Dev Admin',
      accessLabel: 'SUPPORT',
      assignedRegion: 'Lisbon',
    });
    await grantDevAdminPermissions(tx, user.id);
  });

  await seedAccount(PENDING_DRIVER, async (tx, user) => {
    const profile = await tx.driverProfile.upsert({
      where: { userId: user.id },
      update: {},
      create: {
        userId: user.id,
        kycStatus: KycStatus.UNDER_REVIEW,
        licenseNumber: 'DL-DEV-999999',
        licenseCategory: 'B',
        licenseIssueDate: new Date('2015-01-15'),
        licenseExpiresAt: DOCUMENT_EXPIRY,
        isAvailable: false,
      },
    });
    await tx.driverDocument.upsert({
      where: { driverProfileId: profile.id },
      update: {},
      create: {
        driverProfileId: profile.id,
        verificationStatus: DocumentStatus.PENDING,
        ...KYC_DOCUMENT_FIELDS,
      },
    });
  });

  await seedAccount(PENDING_OPERATOR, async (tx, user) => {
    const operator = await tx.tvdeOperator.upsert({
      where: { userId: user.id },
      update: {},
      create: {
        userId: user.id,
        tradingName: 'Deligo Urban Fleet Solutions',
        legalCompanyName: 'Deligo Urban Fleet Solutions Lda',
        imtLicenceNumber: 'FLT-DEV-888888',
        nif: 'NIF-DEV-777777',
        licenceIssuedAt: new Date('2025-01-01'),
        licenceExpiresAt: DOCUMENT_EXPIRY,
        contactEmail: PENDING_OPERATOR.email,
        contactPhone: '+15550005555',
        status: OperatorStatus.UNDER_REVIEW,
        submittedAt: new Date(),
      },
    });

    for (const type of [
      OperatorDocumentType.IMT_LICENCE_CERTIFICATE,
      OperatorDocumentType.REPRESENTATIVE_ID_FRONT,
      OperatorDocumentType.PROOF_OF_REGISTERED_ADDRESS,
      OperatorDocumentType.COMPANY_REGISTRATION_CERTIFICATE,
      OperatorDocumentType.IBAN_PROOF,
    ]) {
      await tx.tvdeOperatorDocument.upsert({
        where: { operatorId_type_version: { operatorId: operator.id, type, version: 1 } },
        update: {},
        create: {
          operatorId: operator.id,
          type,
          fileUrl: SAMPLE_DOCUMENT_URL,
          uploadedById: user.id,
          status: 'UNDER_REVIEW',
        },
      });
    }
  });

  // Driver eligibility needs an approved Operator in every environment (there is no development
  // shortcut), so the ready driver below belongs to this one.
  await seedAccount(APPROVED_OPERATOR, async (tx, user) => {
    await tx.tvdeOperator.upsert({
      where: { userId: user.id },
      update: {},
      create: {
        userId: user.id,
        tradingName: 'Deligo Dev Operator',
        legalCompanyName: 'Deligo Dev Operator Lda',
        imtLicenceNumber: 'IMT-DEV-100000',
        nif: 'NIF-DEV-100000',
        licenceIssuedAt: new Date('2025-01-01'),
        licenceExpiresAt: DOCUMENT_EXPIRY,
        contactEmail: APPROVED_OPERATOR.email,
        status: OperatorStatus.APPROVED,
        submittedAt: new Date(),
        reviewedAt: new Date(),
      },
    });
  });

  await seedAccount(FLEET_MANAGER, async (tx, user) => {
    const operator = await tx.tvdeOperator.findFirst({
      where: { user: { email: APPROVED_OPERATOR.email } },
      select: { id: true, userId: true },
    });
    if (!operator) throw new SeedConflict('the approved dev Operator was not seeded.');

    const existing = await tx.operatorMember.findFirst({
      where: { userId: user.id, status: { not: 'REMOVED' } },
      select: { id: true, tvdeOperatorId: true, permissions: true },
    });

    if (existing) {
      if (existing.tvdeOperatorId !== operator.id) {
        throw new SeedConflict('the dev Fleet Manager already belongs to another Operator.');
      }
      const missingNewPermissions = FLEET_MANAGER_PERMISSIONS.filter(
        (permission) => !existing.permissions.includes(permission),
      );

      await tx.operatorMember.update({
        where: { id: existing.id },
        data: {
          status: 'ACTIVE',
          activatedAt: new Date(),
          // Never overwrite a permission set the owner deliberately changed. An empty set left by
          // an older seed run gets the full default; an existing set only receives permissions
          // introduced by a newer part (Part 7 vehicles, Part 8 assignments) so local testing works
          // after an upgrade.
          permissions:
            existing.permissions.length === 0
              ? FLEET_MANAGER_PERMISSIONS
              : [...existing.permissions, ...missingNewPermissions],
        },
      });
      return;
    }

    await tx.operatorMember.create({
      data: {
        userId: user.id,
        tvdeOperatorId: operator.id,
        status: 'ACTIVE',
        invitedById: operator.userId,
        activatedAt: new Date(),
        permissions: FLEET_MANAGER_PERMISSIONS,
      },
    });
  });

  await seedAccount(FLEET_MANAGER_LIMITED, async (tx, user) => {
    const operator = await tx.tvdeOperator.findFirst({
      where: { user: { email: APPROVED_OPERATOR.email } },
      select: { id: true, userId: true },
    });
    if (!operator) throw new SeedConflict('the approved dev Operator was not seeded.');

    const existing = await tx.operatorMember.findFirst({
      where: { userId: user.id, status: { not: 'REMOVED' } },
      select: { id: true, tvdeOperatorId: true },
    });

    if (existing) {
      if (existing.tvdeOperatorId !== operator.id) {
        throw new SeedConflict(
          'the limited dev Fleet Manager already belongs to another Operator.',
        );
      }
      await tx.operatorMember.update({
        where: { id: existing.id },
        data: {
          status: 'ACTIVE',
          activatedAt: new Date(),
          permissions: FLEET_MANAGER_LIMITED_PERMISSIONS,
        },
      });
      return;
    }

    await tx.operatorMember.create({
      data: {
        userId: user.id,
        tvdeOperatorId: operator.id,
        status: 'ACTIVE',
        invitedById: operator.userId,
        activatedAt: new Date(),
        permissions: FLEET_MANAGER_LIMITED_PERMISSIONS,
      },
    });
  });

  await seedAccount(READY_DRIVER, async (tx, user) => {
    const operator = await tx.tvdeOperator.findFirst({
      where: { user: { email: APPROVED_OPERATOR.email } },
      select: { id: true, userId: true },
    });
    if (!operator) throw new SeedConflict('the approved dev Operator was not seeded.');
    const profile = await tx.driverProfile.upsert({
      where: { userId: user.id },
      update: { imtDriverRegistrationNumber: 'IMT-DRV-100001' },
      create: {
        userId: user.id,
        kycStatus: KycStatus.APPROVED,
        accountStatus: 'ACTIVE',
        licenseNumber: 'DL-DEV-100001',
        licenseCategory: 'B',
        licenseIssueDate: new Date('2015-01-15'),
        licenseExpiresAt: DOCUMENT_EXPIRY,
        imtDriverRegistrationNumber: 'IMT-DRV-100001',
        isAvailable: true,
        currentLatitude: LISBON_CENTRE.lat,
        currentLongitude: LISBON_CENTRE.lng,
      },
    });
    await tx.driverDocument.upsert({
      where: { driverProfileId: profile.id },
      update: {},
      create: {
        driverProfileId: profile.id,
        verificationStatus: DocumentStatus.APPROVED,
        reviewedAt: new Date(),
        ...KYC_DOCUMENT_FIELDS,
      },
    });
    await seedDriverCompliance(tx, profile.id, user.id);
    const seededOn = new Date('2022-01-15');
    const vehicle = await tx.vehicle.upsert({
      where: { licensePlate: 'AA-12-BB' },
      update: {},
      create: {
        tvdeOperatorId: operator.id,
        vehicleType: VehicleType.Sedan,
        vehicleClass: VehicleClass.COMFORT,
        brand: 'Toyota',
        model: 'Corolla',
        year: 2022,
        color: 'White',
        licensePlate: 'AA-12-BB',
        capacity: 4,
        vin: 'WVWZZZ1JZXW000001',
        registrationNumber: 'REG-DEV-100001',
        registrationAuthority: 'IMT',
        registrationDate: seededOn,
        registrationDocumentUrl: SAMPLE_DOCUMENT_URL,
        registrationExpiryDate: DOCUMENT_EXPIRY,
        insuranceProvider: 'Deligo Seguros',
        insurancePolicyNumber: 'POL-DEV-100001',
        insuranceStartDate: new Date('2025-01-01'),
        insuranceDocumentUrl: SAMPLE_DOCUMENT_URL,
        insuranceExpiryDate: DOCUMENT_EXPIRY,
        inspectionType: VehicleInspectionType.PERIODIC,
        inspectionDate: new Date('2025-01-10'),
        inspectionDocumentUrl: SAMPLE_DOCUMENT_URL,
        inspectionExpiryDate: DOCUMENT_EXPIRY,
        imtRegistrationNumber: 'IMT-VEH-100001',
        imtRegistrationDate: seededOn,
        tvdeRegistrationNumber: 'TVDE-VEH-100001',
        tvdeRegistrationDate: seededOn,
        tvdeRegistrationEvidenceUrl: SAMPLE_DOCUMENT_URL,
        tvdeRegistrationExpiryDate: DOCUMENT_EXPIRY,
        photoUrls: [SAMPLE_DOCUMENT_URL],
        approvalStatus: VehicleApprovalStatus.APPROVED,
        submittedAt: seededOn,
        reviewedAt: new Date(),
        approvedAt: new Date(),
        createdById: operator.userId,
      },
    });

    const seededDocuments = [
      {
        category: VehicleDocumentCategory.VEHICLE_REGISTRATION_CERTIFICATE,
        documentNumber: 'REG-DEV-100001',
        issuedAt: seededOn,
        expiresAt: DOCUMENT_EXPIRY,
      },
      {
        category: VehicleDocumentCategory.INSURANCE_CERTIFICATE,
        documentNumber: 'POL-DEV-100001',
        issuedAt: new Date('2025-01-01'),
        expiresAt: DOCUMENT_EXPIRY,
      },
      {
        category: VehicleDocumentCategory.PERIODIC_INSPECTION_CERTIFICATE,
        documentNumber: 'INSP-DEV-100001',
        issuedAt: new Date('2025-01-10'),
        expiresAt: DOCUMENT_EXPIRY,
      },
      {
        category: VehicleDocumentCategory.TVDE_REGISTRATION_EVIDENCE,
        documentNumber: 'TVDE-VEH-100001',
        issuedAt: seededOn,
        expiresAt: DOCUMENT_EXPIRY,
      },
    ];

    for (const document of seededDocuments) {
      await tx.vehicleDocument.upsert({
        where: {
          vehicleId_category_version: {
            vehicleId: vehicle.id,
            category: document.category,
            version: 1,
          },
        },
        update: {},
        create: {
          vehicleId: vehicle.id,
          category: document.category,
          documentNumber: document.documentNumber,
          fileUrl: SAMPLE_DOCUMENT_URL,
          issuedAt: document.issuedAt,
          expiresAt: document.expiresAt,
          version: 1,
          isCurrent: true,
          status: 'VERIFIED',
          uploadedById: operator.userId,
          submittedAt: seededOn,
          reviewedAt: new Date(),
        },
      });
    }

    const vehicleHistoryCount = await tx.vehicleHistory.count({
      where: { vehicleId: vehicle.id },
    });
    if (vehicleHistoryCount === 0) {
      await tx.vehicleHistory.create({
        data: {
          vehicleId: vehicle.id,
          action: 'CREATED',
          toStatus: 'APPROVED',
          actorId: operator.userId,
          actorRole: 'TVDE_OPERATOR',
          metadata: { source: 'dev-seed' },
        },
      });
    }
    const association = await tx.driverOperatorAssociation.findFirst({
      where: { driverProfileId: profile.id, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!association) {
      await tx.driverOperatorAssociation.create({
        data: {
          driverProfileId: profile.id,
          tvdeOperatorId: operator.id,
          status: 'ACTIVE',
          initiatedBy: 'OPERATOR',
          requestedById: user.id,
          driverConsentAt: new Date(),
          operatorApprovedAt: new Date(),
          activatedAt: new Date(),
        },
      });
    }
    // The vehicle and the driver's use of it are separate records.
    const assignment = await tx.driverVehicleAssignment.findFirst({
      where: { driverProfileId: profile.id, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!assignment) {
      await tx.driverVehicleAssignment.create({
        data: {
          driverProfileId: profile.id,
          vehicleId: vehicle.id,
          tvdeOperatorId: operator.id,
          status: 'ACTIVE',
          assignedById: user.id,
          assignedAt: new Date(),
          activatedAt: new Date(),
        },
      });
    }
    await ensureWallet(tx, user.id, 0);
  });

  await seedAccount(FREE_DRIVER, async (tx, user) => {
    const profile = await tx.driverProfile.upsert({
      where: { userId: user.id },
      update: { imtDriverRegistrationNumber: 'IMT-DRV-100002' },
      create: {
        userId: user.id,
        kycStatus: KycStatus.APPROVED,
        accountStatus: 'ACTIVE',
        licenseNumber: 'DL-DEV-100002',
        licenseCategory: 'B',
        licenseIssueDate: new Date('2015-01-15'),
        licenseExpiresAt: DOCUMENT_EXPIRY,
        imtDriverRegistrationNumber: 'IMT-DRV-100002',
        isAvailable: false,
      },
    });
    await tx.driverDocument.upsert({
      where: { driverProfileId: profile.id },
      update: {},
      create: {
        driverProfileId: profile.id,
        verificationStatus: DocumentStatus.APPROVED,
        reviewedAt: new Date(),
        ...KYC_DOCUMENT_FIELDS,
      },
    });
    await seedDriverCompliance(tx, profile.id, user.id);
    // Deliberately no association and no vehicle assignment: the Part 6 manual workflow starts
    // with an Operator invitation to this Driver.
    await ensureWallet(tx, user.id, 0);
  });

  for (const account of PART6_DRIVERS) {
    await seedAccount(account, async (tx, user) => {
      await tx.driverProfile.upsert({
        where: { userId: user.id },
        update: {},
        create: {
          userId: user.id,
          kycStatus: KycStatus.PENDING_DOCS,
          isAvailable: false,
        },
      });
      // No association and no vehicle: the Part 6 collection starts each Driver from scratch.
      await ensureWallet(tx, user.id, 0);
    });
  }

  await seedAccount(TEST_CUSTOMER, async (tx, user) => {
    await tx.customerProfile.upsert({
      where: { userId: user.id },
      update: {},
      create: {
        userId: user.id,
        homeAddress: 'Rua Augusta 100, 1100-053 Lisboa',
        workAddress: 'Avenida da Liberdade 200, 1250-147 Lisboa',
        emergencyContactNumber: '+351910000099',
      },
    });
    await ensureWallet(tx, user.id, 100);
  });
};

const printSummary = (): void => {
  console.log('\n═════════════════════════════════════════════════════════════════');
  console.log('  DEV LOGINS (passwords apply only to accounts this seed created)');
  console.log('═════════════════════════════════════════════════════════════════');
  for (const account of [
    SUPER_ADMIN,
    ADMIN,
    READY_DRIVER,
    FREE_DRIVER,
    PENDING_DRIVER,
    APPROVED_OPERATOR,
    PENDING_OPERATOR,
    FLEET_MANAGER,
    FLEET_MANAGER_LIMITED,
    ...PART6_DRIVERS,
    TEST_CUSTOMER,
  ]) {
    console.log(`  ${account.email.padEnd(28)} ${account.password.padEnd(16)} ${account.role}`);
  }
  console.log('─────────────────────────────────────────────────────────────────');
  console.log('  • Customers sign in with a one-time code (/auth/customer/request-otp);');
  console.log('    the API has no password login for them.');
  console.log('    With NODE_ENV=development the code for @deligo.test emails and');
  console.log('    +35191000000X phones is 123456, and no email or SMS is sent.');
  console.log('  • Before requesting a ride, send the ready driver’s location with');
  console.log('    PATCH /api/v1/rides/location (it is not stored by this seed).');
  console.log('═════════════════════════════════════════════════════════════════\n');
};

async function main(): Promise<void> {
  console.log('🌱 Starting the non-destructive development seed...\n');

  await seedPricingRules();
  await seedPricingConfigs();
  await seedZones();
  await seedPromoCode();
  await seedAccounts();
  printSummary();

  if (skippedAccounts.length > 0) {
    console.error(`❌ Finished with skipped accounts: ${skippedAccounts.join(', ')}`);
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error('❌ Error during dev seeding:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
