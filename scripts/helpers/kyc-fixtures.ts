/**
 * Shared set-up for the Driver KYC integration tests (test-kyc-transitions, test-kyc-suspension).
 * Import it AFTER './local-only-env' (or './isolated-redis-db'): it opens the database.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type {
  DocumentStatus,
  KycStatus,
  OperatorStatus,
  User as UserRow,
  UserStatus,
} from '@prisma/client';
import prisma from '../../src/config/db';
import { redis } from '../../src/utils/redis';
import { config } from '../../src/config';
import { AuthService } from '../../src/modules/auth/auth.service';
import type { SingleDocumentPayload } from '../../src/modules/kyc/kyc.interface';
import { grantAdminPermissions } from './admin-permissions';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

export const RUN = crypto.randomBytes(3).toString('hex');
let counter = 0;
const createdUserIds = new Set<string>();

export interface DriverFixtureOptions {
  userStatus?: UserStatus;
  previousStatus?: UserStatus | null;
  kycStatus?: KycStatus;
  previousKycStatus?: KycStatus | null;
  /** null: the driver has no document row. */
  documentStatus?: DocumentStatus | null;
  previousDocumentStatus?: DocumentStatus | null;
  isAvailable?: boolean;
  resumeOnlineAfterRide?: boolean;
  rejectionReason?: string | null;
}

export interface DriverFixture {
  user: User;
  profileId: string;
  documentId: string | null;
}

const newEmail = (label: string): string => `${label}-${RUN}-${++counter}@deligo.test`;

export const mkUser = async (
  role: 'ADMIN' | 'DRIVER' | 'TVDE_OPERATOR',
  status: UserStatus = 'ACTIVE',
  previousStatus: UserStatus | null = null,
): Promise<User> => {
  const user = await prisma.user.create({
    data: {
      email: newEmail(role.toLowerCase().replace(/_/g, '-')),
      role,
      status,
      previousStatus,
      isEmailVerified: true,
      referralCode: `K${RUN}${++counter}`.toUpperCase(),
    },
  });
  createdUserIds.add(user.id);
  return user;
};

export const mkAdmin = async (): Promise<User> => {
  const user = await mkUser('ADMIN');
  await grantAdminPermissions(user.id);
  return user;
};

/** A Driver in exactly the stored state a test describes, without going through the service. */
export const mkDriver = async (options: DriverFixtureOptions = {}): Promise<DriverFixture> => {
  const user = await mkUser(
    'DRIVER',
    options.userStatus ?? 'PENDING_VERIFICATION',
    options.previousStatus ?? null,
  );
  const documentStatus = options.documentStatus === undefined ? 'PENDING' : options.documentStatus;

  const profile = await prisma.driverProfile.create({
    data: {
      userId: user.id,
      kycStatus: options.kycStatus ?? (documentStatus === null ? 'NOT_SUBMITTED' : 'UNDER_REVIEW'),
      previousKycStatus: options.previousKycStatus ?? null,
      isAvailable: options.isAvailable ?? false,
      resumeOnlineAfterRide: options.resumeOnlineAfterRide ?? false,
    },
  });

  let documentId: string | null = null;
  if (documentStatus !== null) {
    const document = await prisma.driverDocument.create({
      data: {
        driverProfileId: profile.id,
        verificationStatus: documentStatus,
        previousVerificationStatus: options.previousDocumentStatus ?? null,
        rejectionReason: options.rejectionReason ?? null,
      },
    });
    documentId = document.id;
  }
  return { user, profileId: profile.id, documentId };
};

/** The three fields that describe a Driver, plus the snapshot columns, as stored now. */
export const readDriver = async (userId: string) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const profile = await prisma.driverProfile.findUniqueOrThrow({
    where: { userId },
    include: { document: true },
  });
  return {
    user: user.status,
    previousUser: user.previousStatus,
    kyc: profile.kycStatus,
    previousKyc: profile.previousKycStatus,
    document: profile.document?.verificationStatus ?? null,
    previousDocument: profile.document?.previousVerificationStatus ?? null,
    reviewedAt: profile.document?.reviewedAt ?? null,
    rejectionReason: profile.document?.rejectionReason ?? null,
    isAvailable: profile.isAvailable,
    resumeOnlineAfterRide: profile.resumeOnlineAfterRide,
  };
};

export const standing = async (userId: string): Promise<string> => {
  const s = await readDriver(userId);
  return `${s.user}/${s.kyc}/${s.document ?? 'none'}`;
};

export const expectStanding = async (userId: string, expected: string, label = ''): Promise<void> =>
  assert.equal(await standing(userId), expected, label);

/** An Operator in the state a test describes (user ACTIVE or not, operator status). */
export const mkOperator = async (
  status: OperatorStatus = 'SUBMITTED',
  userStatus: UserStatus = 'PENDING_VERIFICATION',
) => {
  const user = await mkUser('TVDE_OPERATOR', userStatus);
  const operator = await prisma.tvdeOperator.create({ data: { userId: user.id, status } });
  return { user, operatorId: operator.id };
};

export const mkSession = async (userId: string): Promise<string> => {
  const session = await prisma.session.create({
    data: {
      userId,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
      // An administrator's session is only accepted once its second factor has been checked.
      mfaVerifiedAt: new Date(),
    },
  });
  return session.id;
};

export const liveSessions = (userId: string): Promise<number> =>
  prisma.session.count({ where: { userId, isRevoked: false } });

export const validDocuments = (tag: string): SingleDocumentPayload[] =>
  (['DRIVING_LICENSE', 'NATIONAL_ID', 'DRIVER_SELFIE', 'PROOF_OF_ADDRESS', 'TAX_ID'] as const).map(
    (documentType) => ({
      documentType,
      documentUrl: `${config.rustfs.endpoint}/${config.rustfs.bucket}/kyc-documents/${tag}-${documentType}.jpg`,
      ...(documentType === 'DRIVING_LICENSE' ? { expiryDate: '2030-12-31T00:00:00Z' } : {}),
    }),
  );

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Holds the user's row lock (the one every KYC decision takes) while `inside` runs. */
export const holdingUserLock = async (
  userId: string,
  inside: () => Promise<void>,
  whileHeld: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<void>,
): Promise<void> => {
  await prisma.$transaction(
    async (tx) => {
      await AuthService.lockUserSessions(tx, userId);
      await whileHeld(tx);
      // Everything started in `inside` has by now reached the lock and is waiting on it.
      await inside();
    },
    { timeout: 20_000 },
  );
};

/** Collects what the code logs through console.info while `action` runs. */
export const capturingLog = async <T>(
  action: () => Promise<T>,
): Promise<{ result: T; lines: string[] }> => {
  const lines: string[] = [];
  const original = console.info;
  console.info = (...args: unknown[]): void => {
    lines.push(args.map(String).join(' '));
  };
  try {
    return { result: await action(), lines };
  } finally {
    console.info = original;
  }
};

export const runner = () => {
  const failures: string[] = [];
  let passed = 0;
  return {
    section: (title: string): void => {
      process.stdout.write(`\n── ${title}\n`);
    },
    test: async (name: string, body: () => Promise<void>): Promise<void> => {
      try {
        await body();
        passed += 1;
        process.stdout.write(`✅ ${name}\n`);
      } catch (err) {
        failures.push(name);
        process.stdout.write(
          `❌ ${name}\n   ${(err as Error).message.split('\n').join('\n   ')}\n`,
        );
      }
    },
    finish: (): number => {
      process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
      for (const name of failures) process.stdout.write(`  ✗ ${name}\n`);
      return failures.length === 0 ? 0 : 1;
    },
  };
};

export const cleanup = async (): Promise<void> => {
  const ids = [...createdUserIds];
  try {
    await prisma.driverRegistration.deleteMany({
      where: {
        OR: [{ initiatedByUserId: { in: ids } }, { driverProfile: { userId: { in: ids } } }],
      },
    });
    await prisma.driverRegistration.updateMany({
      where: { invitation: { invitedById: { in: ids } } },
      data: { invitationId: null },
    });
    await prisma.driverOperatorAssociation.updateMany({
      where: { invitation: { invitedById: { in: ids } } },
      data: { invitationId: null },
    });
    await prisma.driverInvitation.deleteMany({
      where: { OR: [{ invitedById: { in: ids } }, { acceptedUserId: { in: ids } }] },
    });
    // Operators and their reviewers are protected by foreign keys, so they go first.
    await prisma.tvdeOperatorDocument.deleteMany({ where: { operator: { userId: { in: ids } } } });
    await prisma.tvdeOperator.deleteMany({ where: { userId: { in: ids } } });
    await prisma.tvdeOperator.updateMany({
      where: { reviewedById: { in: ids } },
      data: { reviewedById: null },
    });
    await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
    await prisma.session.deleteMany({ where: { userId: { in: ids } } });
    const owned = { driverProfile: { userId: { in: ids } } };
    await prisma.driverDocumentFile.deleteMany({ where: { documentRecord: owned } });
    await prisma.driverDocumentRecord.deleteMany({ where: owned });
    await prisma.driverProfile.deleteMany({ where: { userId: { in: ids } } });
    await prisma.account.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });

    const keys: string[] = [];
    for (const id of ids) {
      const [, found] = await redis.scan('0', 'MATCH', `*${id}*`, 'COUNT', 1000);
      keys.push(...found);
    }
    if (keys.length > 0) await redis.del(...keys);
  } catch (err) {
    console.warn('Cleanup warning:', (err as Error).message);
  }
};
