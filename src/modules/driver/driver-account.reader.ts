import type {
  DriverAccountStatus,
  DriverRegistrationStatus,
  DriverStatusReasonCode,
  DriverStatusSource,
  Prisma,
  UserStatus,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { driverAccountError } from './driver-account.errors';

/**
 * The read contract for the Driver account (Part 4 addendum §4A.9). It always reads the database:
 * a failure throws, so a caller can never treat an unreadable account as open.
 *
 * `accountGateOpen` is not eligibility. Part 9 alone decides whether a Driver may take rides.
 */
export interface DriverAccountState {
  driverId: string;
  driverReference: string;
  userId: string | null;
  accountStatus: DriverAccountStatus;
  registrationStatus: DriverRegistrationStatus | null;
  statusSource: DriverStatusSource;
  statusReasonCode: DriverStatusReasonCode | null;
  statusChangedAt: Date;
  reverificationRequired: boolean;
  userAccountStatus: UserStatus | null;
  accountGateOpen: boolean;
  version: number;
}

export const DRIVER_OPERATIONS = [
  'EDIT_PROFILE',
  'SUBMIT_REGISTRATION',
  'UPLOAD_DOCUMENT',
  'ACCEPT_ASSOCIATION_INVITATION',
  'GO_ONLINE',
  'RECEIVE_OFFER',
  'ACCEPT_OFFER',
  'START_RIDE',
  'COMPLETE_IN_PROGRESS_RIDE',
  'VIEW_OWN_RIDE_HISTORY',
  'VIEW_EARNINGS_AND_STATEMENTS',
  'RECEIVE_PAYOUT_OF_EXISTING_EARNINGS',
  'CHANGE_PAYOUT_DESTINATION',
  'OPEN_SUPPORT_REQUEST',
  'REQUEST_PROFILE_CORRECTION',
  'REQUEST_DEACTIVATION',
  'REACTIVATE_SELF',
  'SUBMIT_PRIVACY_REQUEST',
] as const;

export type DriverOperation = (typeof DRIVER_OPERATIONS)[number];

const ACTIVE_ONLY: readonly DriverAccountStatus[] = ['ACTIVE'];
const ONBOARDING: readonly DriverAccountStatus[] = ['PENDING_ACTIVATION', 'ACTIVE'];
const OPEN: readonly DriverAccountStatus[] = ['PENDING_ACTIVATION', 'ACTIVE', 'SUSPENDED'];
const NOT_ERASED: readonly DriverAccountStatus[] = [...OPEN, 'DEACTIVATED'];

/** The status-to-capability matrix of §4A.5. */
const CAPABILITIES: Record<DriverOperation, readonly DriverAccountStatus[]> = {
  EDIT_PROFILE: OPEN,
  SUBMIT_REGISTRATION: ['PENDING_ACTIVATION'],
  UPLOAD_DOCUMENT: OPEN,
  ACCEPT_ASSOCIATION_INVITATION: ONBOARDING,
  GO_ONLINE: ACTIVE_ONLY,
  RECEIVE_OFFER: ACTIVE_ONLY,
  ACCEPT_OFFER: ACTIVE_ONLY,
  START_RIDE: ACTIVE_ONLY,
  COMPLETE_IN_PROGRESS_RIDE: ['ACTIVE', 'SUSPENDED'],
  VIEW_OWN_RIDE_HISTORY: NOT_ERASED,
  VIEW_EARNINGS_AND_STATEMENTS: NOT_ERASED,
  RECEIVE_PAYOUT_OF_EXISTING_EARNINGS: NOT_ERASED,
  CHANGE_PAYOUT_DESTINATION: ACTIVE_ONLY,
  OPEN_SUPPORT_REQUEST: OPEN,
  REQUEST_PROFILE_CORRECTION: OPEN,
  REQUEST_DEACTIVATION: ONBOARDING,
  REACTIVATE_SELF: ['DEACTIVATED'],
  SUBMIT_PRIVACY_REQUEST: NOT_ERASED,
};

/** Work that also needs the User gate open. Onboarding work must not: the User is still pending. */
const NEEDS_USER_GATE: ReadonlySet<DriverOperation> = new Set<DriverOperation>([
  'GO_ONLINE',
  'RECEIVE_OFFER',
  'ACCEPT_OFFER',
  'START_RIDE',
  'CHANGE_PAYOUT_DESTINATION',
]);

export const isDriverOperationAllowed = (
  status: DriverAccountStatus,
  operation: DriverOperation,
): boolean => CAPABILITIES[operation].includes(status);

const select = {
  id: true,
  driverReference: true,
  userId: true,
  accountStatus: true,
  statusSource: true,
  statusReasonCode: true,
  statusChangedAt: true,
  reverificationRequired: true,
  version: true,
  registration: { select: { status: true } },
  user: { select: { status: true, isDeleted: true } },
} satisfies Prisma.DriverProfileSelect;

const toState = (
  row: Prisma.DriverProfileGetPayload<{ select: typeof select }>,
): DriverAccountState => {
  const userStatus = row.user?.status ?? null;
  return {
    driverId: row.id,
    driverReference: row.driverReference,
    userId: row.userId,
    accountStatus: row.accountStatus,
    registrationStatus: row.registration?.status ?? null,
    statusSource: row.statusSource,
    statusReasonCode: row.statusReasonCode,
    statusChangedAt: row.statusChangedAt,
    reverificationRequired: row.reverificationRequired,
    userAccountStatus: userStatus,
    accountGateOpen:
      row.accountStatus === 'ACTIVE' && userStatus === 'ACTIVE' && !row.user?.isDeleted,
    version: row.version,
  };
};

const resolveDriverId = async (
  userId: string,
  db: TransactionClient = prisma,
): Promise<string | null> =>
  (await db.driverProfile.findUnique({ where: { userId }, select: { id: true } }))?.id ?? null;

const getAccountState = async (
  driverId: string,
  db: TransactionClient = prisma,
): Promise<DriverAccountState | null> => {
  const row = await db.driverProfile.findUnique({ where: { id: driverId }, select });
  return row ? toState(row) : null;
};

const MAX_BATCH = 1_000;

const getAccountStates = async (
  driverIds: readonly string[],
  db: TransactionClient = prisma,
): Promise<Map<string, DriverAccountState>> => {
  const ids = [...new Set(driverIds)];
  if (ids.length > MAX_BATCH) throw new Error(`getAccountStates takes at most ${MAX_BATCH} ids`);
  const rows = await db.driverProfile.findMany({ where: { id: { in: ids } }, select });
  return new Map(rows.map((row) => [row.id, toState(row)]));
};

const REFUSALS = {
  PENDING_ACTIVATION: ['DRIVER_ACCOUNT_PENDING_ACTIVATION', 'is not active yet'],
  ACTIVE: ['DRIVER_ACCOUNT_STATUS_TRANSITION_INVALID', 'is already active'],
  SUSPENDED: ['DRIVER_ACCOUNT_SUSPENDED', 'is suspended'],
  DEACTIVATED: ['DRIVER_ACCOUNT_DEACTIVATED', 'is deactivated'],
  DELETED_ANONYMIZED: ['DRIVER_ACCOUNT_ANONYMIZED', 'has been erased'],
} as const;

/**
 * Throws unless the Driver may do `operation`. With `lock`, the Driver row is locked until the
 * transaction ends, so a suspension or deactivation cannot slip in between the check and the write.
 */
const assertCapability = async (
  driverId: string,
  operation: DriverOperation,
  db: TransactionClient = prisma,
  options: { lock?: boolean } = {},
): Promise<DriverAccountState> => {
  if (options.lock) await lockDriverAccount(db, driverId);
  const state = await getAccountState(driverId, db);
  if (!state) throw driverAccountError('DRIVER_NOT_FOUND', 'Driver not found.');
  if (!isDriverOperationAllowed(state.accountStatus, operation)) {
    const [code, reason] = REFUSALS[state.accountStatus];
    throw driverAccountError(code, `The Driver account ${reason}.`);
  }
  if (NEEDS_USER_GATE.has(operation) && state.userAccountStatus !== 'ACTIVE') {
    throw driverAccountError('DRIVER_USER_GATE_CLOSED', 'The user account is not active.');
  }
  return state;
};

/**
 * Throws unless the account is ACTIVE. Linking a Driver to an Operator or a Vehicle needs this;
 * it is deliberately stricter than the §4A.5 matrix, which lets a pending Driver accept an invitation.
 */
const assertActive = async (
  driverId: string,
  db: TransactionClient = prisma,
  options: { lock?: boolean } = {},
): Promise<DriverAccountState> => {
  if (options.lock) await lockDriverAccount(db, driverId);
  const state = await getAccountState(driverId, db);
  if (!state) throw driverAccountError('DRIVER_NOT_FOUND', 'Driver not found.');
  if (state.accountStatus !== 'ACTIVE') {
    const [code, reason] = REFUSALS[state.accountStatus];
    throw driverAccountError(code, `The Driver account ${reason}.`);
  }
  return state;
};

/** Serializes ride assignment and ride start with account status changes (§4A.8). */
export const lockDriverAccount = async (tx: TransactionClient, driverId: string): Promise<void> => {
  await tx.$queryRaw`SELECT 1 FROM "driver_profiles" WHERE "id" = ${driverId} FOR NO KEY UPDATE`;
};

export const DriverAccountReader = {
  resolveDriverId,
  getAccountState,
  getAccountStates,
  assertCapability,
  assertActive,
};
