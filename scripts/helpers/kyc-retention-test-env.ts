// In-memory stand-ins for everything `KycService.submitAllDocuments` would otherwise open, so the
// retention test needs no database, Redis, queue or storage server. Must be the first import.
import './rustfs-test-env';
import { S3Client } from '@aws-sdk/client-s3';

const stub = (modulePath: string, exports: Record<string, unknown>): void => {
  const id = require.resolve(modulePath);
  require.cache[id] = { id, filename: id, loaded: true, exports } as unknown as NodeJS.Module;
};

/** Object keys currently in the fake bucket, and every command sent to it. */
export const storage = { objects: new Set<string>(), commands: [] as string[] };

(S3Client.prototype as unknown as { send: unknown }).send = async (command: {
  constructor: { name: string };
  input: { Key: string };
}) => {
  const { name } = command.constructor;
  storage.commands.push(name);
  if (name === 'PutObjectCommand') storage.objects.add(command.input.Key);
  else if (name === 'DeleteObjectCommand') storage.objects.delete(command.input.Key);
  else throw new Error(`fake storage does not support ${name}`);
  return {};
};

type Row = Record<string, unknown>;

/** The one driver's rows, and the order of the calls made inside the transaction. */
export const db = {
  document: null as Row | null,
  profile: { id: 'profile-1' } as Row,
  user: { status: 'ACTIVE', previousStatus: null } as Row,
  calls: [] as string[],
};

const tx = {
  // Versions are written beside the legacy row; this test is about files and the legacy row.
  driverDocumentRecord: {
    findMany: async () => [],
    create: async () => ({}),
  },
  user: {
    findUniqueOrThrow: async () => ({ ...db.user }),
    update: async ({ data }: { data: Row }) => {
      db.calls.push('user.update');
      Object.assign(db.user, data);
    },
  },
  driverProfile: {
    // The account check before documents are stored: an ACTIVE Driver.
    findUnique: async () => ({
      id: db.profile.id,
      accountStatus: 'ACTIVE',
      user: { status: db.user.status, isDeleted: false },
    }),
    update: async ({ data }: { data: Row }) => {
      db.calls.push('driverProfile.update');
      Object.assign(db.profile, data);
    },
  },
  driverDocument: {
    findUnique: async () => (db.document ? { ...db.document } : null),
    upsert: async ({ create, update }: { create: Row; update: Row }) => {
      db.calls.push('driverDocument.upsert');
      db.document = db.document ? { ...db.document, ...update } : { id: 'document-1', ...create };
      return { ...db.document };
    },
  },
};

stub('../../src/config/db', {
  __esModule: true,
  default: {
    driverProfile: { findUnique: async () => ({ id: db.profile.id }) },
    $transaction: async (run: (client: typeof tx) => unknown) => run(tx),
  },
});
stub('../../src/modules/auth/auth.service', {
  AuthService: {
    lockUserSessions: async () => {
      db.calls.push('lockUserSessions');
    },
  },
});
// Imported by the KYC service but not used by a submission.
stub('../../src/modules/notification/notification.service', {
  NotificationService: {},
  logNotificationFailure: () => undefined,
});
stub('../../src/modules/operator/operator.service', { currentDocumentsInclude: {} });
stub('../../src/modules/kyc/kyc.transition', { transitionDriverKyc: undefined });
