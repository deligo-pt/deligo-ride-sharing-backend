import type {
  DriverAccountStatus,
  DriverStatusReasonCode,
  DriverStatusSource,
  Prisma,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import type { AuthContext } from '../../types/auth-context';
import { registerAuditProjection } from '../admin/admin-audit.projection';
import { AdminAuditService } from '../admin/admin-audit.service';
import { driverAccountError } from './driver-account.errors';
import {
  findDriverObligations,
  type DriverObligation,
  type DriverWorkflow,
} from './driver-account.obligations';
import { DriverAccountReader, type DriverAccountState } from './driver-account.reader';
import { EligibilityService } from './eligibility.service';

/**
 * Driver account status transitions (Part 4 addendum §4A.4). Every transition locks the Driver row,
 * checks the version and writes the row; database triggers add the history row and the
 * `driver.account.status.changed` event in the same transaction. Transitions that follow the User
 * status, the DRIVER role and a completed registration (D1, D2, D6-D8, D13, D14) are triggers too.
 */

const RESOURCE = 'DRIVER_ACCOUNT';

registerAuditProjection(RESOURCE, [
  { path: 'accountStatus', masking: 'NONE' },
  { path: 'statusSource', masking: 'NONE' },
  { path: 'statusReasonCode', masking: 'NONE' },
  { path: 'version', masking: 'NONE' },
]);

const lockRow = async (tx: TransactionClient, driverId: string) => {
  await tx.$queryRaw`SELECT 1 FROM "driver_profiles" WHERE "id" = ${driverId} FOR UPDATE`;
  const row = await tx.driverProfile.findUnique({
    where: { id: driverId },
    include: {
      user: { select: { status: true, isDeleted: true, roleBindings: true } },
      registration: { select: { status: true } },
    },
  });
  if (!row) throw driverAccountError('DRIVER_NOT_FOUND', 'Driver not found.');
  return row;
};

type Locked = Awaited<ReturnType<typeof lockRow>>;

const assertVersion = (row: { version: number }, expectedVersion: number): void => {
  if (row.version !== expectedVersion) {
    throw driverAccountError(
      'DRIVER_VERSION_CONFLICT',
      'This Driver account changed since you loaded it. Reload and try again.',
    );
  }
};

const assertFrom = (row: Locked, from: readonly DriverAccountStatus[]): void => {
  if (row.accountStatus === 'DELETED_ANONYMIZED') {
    throw driverAccountError('DRIVER_ACCOUNT_ANONYMIZED', 'This Driver account has been erased.');
  }
  if (!from.includes(row.accountStatus)) {
    throw driverAccountError(
      'DRIVER_ACCOUNT_STATUS_TRANSITION_INVALID',
      'This status change is not allowed.',
      { status: [row.accountStatus] },
    );
  }
};

/** A restored account goes back to ACTIVE only if it has been there, or registration is done. */
const restorationTarget = (row: Locked): DriverAccountStatus =>
  row.activatedAt || row.registration?.status === 'COMPLETED' ? 'ACTIVE' : 'PENDING_ACTIVATION';

const assertNotBlocked = async (
  tx: TransactionClient,
  driverId: string,
): Promise<DriverObligation[]> => {
  const obligations = await findDriverObligations(tx, driverId, 'DEACTIVATION');
  const blocking = obligations.filter((obligation) => obligation.severity === 'BLOCKING');
  if (blocking.length > 0) {
    throw driverAccountError(
      'DRIVER_DEACTIVATION_BLOCKED',
      'Something is still open on this Driver account.',
      blocking.map((obligation) => ({ path: obligation.code, message: obligation.resolution })),
    );
  }
  return obligations;
};

interface Change {
  to: DriverAccountStatus;
  source: DriverStatusSource;
  reasonCode: DriverStatusReasonCode | null;
  note?: string | null;
  actorUserId: string;
}

const write = async (tx: TransactionClient, row: Locked, change: Change) => {
  const now = new Date();
  await tx.driverProfile.update({
    where: { id: row.id },
    data: {
      accountStatus: change.to,
      statusSource: change.source,
      statusReasonCode: change.reasonCode,
      statusNote: change.note ?? null,
      statusChangedAt: now,
      statusChangedByUserId: change.actorUserId,
      deactivatedAt: change.to === 'DEACTIVATED' ? now : null,
      activatedAt: change.to === 'ACTIVE' ? (row.activatedAt ?? now) : undefined,
      // A Driver who is no longer operational is offline at once, not only after re-evaluation.
      ...(change.to === 'ACTIVE' ? {} : { isAvailable: false, resumeOnlineAfterRide: false }),
      version: { increment: 1 },
    },
  });
};

/** The event written by the trigger picks this up as its `correlationId`. */
const setCorrelationId = async (tx: TransactionClient, requestId: string): Promise<void> => {
  await tx.$executeRaw`SELECT set_config('app.correlation_id', ${requestId}, true)`;
};

const readState = async (tx: TransactionClient, driverId: string): Promise<DriverAccountState> =>
  (await DriverAccountReader.getAccountState(driverId, tx))!;

export interface TransitionResult {
  outcome: 'APPLIED' | 'UNCHANGED';
  account: DriverAccountState;
}

/** Part 9 re-reads the account; an unqualified Driver is also taken out of dispatch there. */
const afterCommit = (result: TransitionResult): TransitionResult => {
  if (result.outcome === 'APPLIED') {
    void EligibilityService.observeDriverByProfileId(result.account.driverId, 'USER_STATUS_CHANGE');
  }
  return result;
};

// ---- the Driver's own transitions ----------------------------------------------------------------

const ownDriverId = async (userId: string): Promise<string> => {
  const driverId = await DriverAccountReader.resolveDriverId(userId);
  if (!driverId) throw driverAccountError('DRIVER_NOT_FOUND', 'Driver not found.');
  return driverId;
};

const getMine = async (userId: string): Promise<DriverAccountState> =>
  (await DriverAccountReader.getAccountState(await ownDriverId(userId)))!;

const deactivationPreview = async (userId: string) => {
  const driverId = await ownDriverId(userId);
  const [account, obligations] = await Promise.all([
    DriverAccountReader.getAccountState(driverId),
    findDriverObligations(prisma, driverId, 'DEACTIVATION'),
  ]);
  return {
    canDeactivate:
      (account!.accountStatus === 'PENDING_ACTIVATION' || account!.accountStatus === 'ACTIVE') &&
      obligations.every((obligation) => obligation.severity !== 'BLOCKING'),
    accountStatus: account!.accountStatus,
    version: account!.version,
    obligations,
  };
};

/** D9. A suspended Driver cannot close the profile to escape the suspension. */
const deactivateSelf = async (
  userId: string,
  requestId: string,
  expectedVersion: number,
): Promise<TransitionResult> => {
  const driverId = await ownDriverId(userId);
  const result = await prisma.$transaction(async (tx): Promise<TransitionResult> => {
    await setCorrelationId(tx, requestId);
    const row = await lockRow(tx, driverId);
    if (row.accountStatus === 'DEACTIVATED' && row.statusSource === 'SELF') {
      return { outcome: 'UNCHANGED', account: await readState(tx, driverId) };
    }
    assertFrom(row, ['PENDING_ACTIVATION', 'ACTIVE']);
    assertVersion(row, expectedVersion);
    await assertNotBlocked(tx, driverId);
    await write(tx, row, {
      to: 'DEACTIVATED',
      source: 'SELF',
      reasonCode: 'DRIVER_REQUEST',
      actorUserId: userId,
    });
    return { outcome: 'APPLIED', account: await readState(tx, driverId) };
  });
  return afterCommit(result);
};

/** D11: only what the Driver closed themselves. */
const reactivateSelf = async (
  userId: string,
  requestId: string,
  expectedVersion: number,
): Promise<TransitionResult> => {
  const driverId = await ownDriverId(userId);
  const result = await prisma.$transaction(async (tx): Promise<TransitionResult> => {
    await setCorrelationId(tx, requestId);
    const row = await lockRow(tx, driverId);
    const restored = row.accountStatus === 'ACTIVE' || row.accountStatus === 'PENDING_ACTIVATION';
    if (restored && row.statusSource === 'SELF') {
      return { outcome: 'UNCHANGED', account: await readState(tx, driverId) };
    }
    assertFrom(row, ['DEACTIVATED']);
    const hasRole = row.user?.roleBindings.some(
      (binding) => binding.role === 'DRIVER' && !binding.revokedAt,
    );
    if (row.statusSource !== 'SELF' || row.user?.status !== 'ACTIVE' || !hasRole) {
      throw driverAccountError(
        'DRIVER_REACTIVATION_NOT_ALLOWED',
        'This account cannot be reactivated here. Please contact support.',
      );
    }
    assertVersion(row, expectedVersion);
    await write(tx, row, {
      to: restorationTarget(row),
      source: 'SELF',
      reasonCode: 'DRIVER_REQUEST',
      actorUserId: userId,
    });
    return { outcome: 'APPLIED', account: await readState(tx, driverId) };
  });
  return afterCommit(result);
};

// ---- administrators ------------------------------------------------------------------------------

export interface AdminStatusChange {
  reasonCode: DriverStatusReasonCode;
  note?: string;
  expectedVersion: number;
}

export type AdminDriverAction = 'suspend' | 'reactivate' | 'deactivate';

const ADMIN_PERMISSIONS = {
  suspend: 'admin:driver:suspend',
  reactivate: 'admin:driver:reactivate',
  deactivate: 'admin:driver:deactivate',
} as const;

/** Returns null when the Driver already holds the requested status by an administrator's hand. */
const planAdminChange = (row: Locked, action: AdminDriverAction): DriverAccountStatus | null => {
  const byAdmin = row.statusSource === 'ADMIN';

  if (action === 'suspend') {
    if (row.accountStatus === 'SUSPENDED' && byAdmin) return null;
    assertFrom(row, ['PENDING_ACTIVATION', 'ACTIVE']); // D3
    return 'SUSPENDED';
  }
  if (action === 'deactivate') {
    if (row.accountStatus === 'DEACTIVATED' && byAdmin) return null;
    assertFrom(row, ['PENDING_ACTIVATION', 'ACTIVE', 'SUSPENDED']); // D10
    return 'DEACTIVATED';
  }
  if (byAdmin && (row.accountStatus === 'ACTIVE' || row.accountStatus === 'PENDING_ACTIVATION')) {
    return null;
  }
  assertFrom(row, ['SUSPENDED', 'DEACTIVATED']); // D4, D5, D12
  if (!byAdmin || row.user?.status !== 'ACTIVE') {
    throw driverAccountError(
      'DRIVER_REACTIVATION_NOT_ALLOWED',
      'Only an administrator’s own block can be lifted, and only while the user account is active.',
      { statusSource: [row.statusSource] },
    );
  }
  return restorationTarget(row);
};

const changeByAdmin = async (
  auth: AuthContext,
  driverId: string,
  action: AdminDriverAction,
  input: AdminStatusChange,
): Promise<TransitionResult> => {
  const permissionCode = ADMIN_PERMISSIONS[action];
  const result = await prisma.$transaction(async (tx): Promise<TransitionResult> => {
    await setCorrelationId(tx, auth.requestId);
    const row = await lockRow(tx, driverId);
    if (row.userId === auth.userId) {
      throw driverAccountError(
        'DRIVER_SELF_ACTION_FORBIDDEN',
        'You cannot change the status of your own Driver account.',
      );
    }
    const to = planAdminChange(row, action);
    if (!to) return { outcome: 'UNCHANGED', account: await readState(tx, driverId) };
    assertVersion(row, input.expectedVersion);
    if (action === 'deactivate') await assertNotBlocked(tx, driverId);

    await write(tx, row, {
      to,
      source: 'ADMIN',
      reasonCode: input.reasonCode,
      note: input.note,
      actorUserId: auth.userId,
    });
    const account = await readState(tx, driverId);

    // Codes only: the note is confidential and never reaches the audit log.
    const summary = (state: {
      accountStatus: DriverAccountStatus;
      statusSource: DriverStatusSource;
      statusReasonCode: DriverStatusReasonCode | null;
      version: number;
    }): Prisma.InputJsonObject => ({
      accountStatus: state.accountStatus,
      statusSource: state.statusSource,
      statusReasonCode: state.statusReasonCode,
      version: state.version,
    });
    await AdminAuditService.record(tx, {
      actor: {
        type: auth.actingRole === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
        userId: auth.userId,
        sessionId: auth.sessionId,
      },
      module: 'driver',
      eventType: 'driver.account.status.changed',
      action: 'STATUS_CHANGE',
      resourceType: RESOURCE,
      resourceId: driverId,
      targetUserId: row.userId,
      permissionCode,
      reason: input.reasonCode,
      changedFields: ['accountStatus', 'statusSource', 'statusReasonCode'],
      before: summary(row),
      after: summary(account),
      requestId: auth.requestId,
      stepUp: auth.stepUp ?? null,
    });
    return { outcome: 'APPLIED', account };
  });
  return afterCommit(result);
};

/** `+351 9******123` and `a***@domain`: enough to recognise the person, not to contact them. */
const maskEmail = (email: string): string => {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}***@${domain ?? '***'}`;
};
const maskPhone = (phone: string): string =>
  phone.length < 9 ? '***' : `${phone.slice(0, 4)} ${phone.slice(4, 5)}******${phone.slice(-3)}`;

const adminView = async (driverId: string) => {
  const account = await DriverAccountReader.getAccountState(driverId);
  if (!account) throw driverAccountError('DRIVER_NOT_FOUND', 'Driver not found.');
  const user = account.userId
    ? await prisma.user.findUnique({
        where: { id: account.userId },
        select: { email: true, phone: true },
      })
    : null;
  return {
    ...account,
    contact: {
      ...(user?.email ? { emailMasked: maskEmail(user.email) } : {}),
      ...(user?.phone ? { phoneMasked: maskPhone(user.phone) } : {}),
    },
  };
};

const history = async (driverId: string, page: number, limit: number) => {
  if (!(await DriverAccountReader.getAccountState(driverId))) {
    throw driverAccountError('DRIVER_NOT_FOUND', 'Driver not found.');
  }
  const [items, total] = await prisma.$transaction([
    prisma.driverAccountStatusHistory.findMany({
      where: { driverId },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.driverAccountStatusHistory.count({ where: { driverId } }),
  ]);
  return { items, total };
};

// ---- erasure hooks -------------------------------------------------------------------------------

/** For Authentication's erasure handshake: what stops this User's Driver data from being erased. */
const findBlockers = async (userId: string): Promise<string[]> => {
  const driverId = await DriverAccountReader.resolveDriverId(userId);
  if (!driverId) return [];
  const workflow: DriverWorkflow = 'ERASURE';
  const obligations = await findDriverObligations(prisma, driverId, workflow);
  return obligations.filter((o) => o.severity === 'BLOCKING').map((o) => o.code);
};

/**
 * D15/D16 (§4A.8). Irreversible and safe to repeat. The Driver row stays, so rides, earnings and
 * audit records keep a valid reference. Document files belong to Part 5 and are not touched here.
 */
const anonymize = async (
  driverId: string,
): Promise<{ anonymized: boolean; blockers: string[] }> => {
  const result = await prisma.$transaction(async (tx) => {
    const row = await lockRow(tx, driverId);
    if (row.anonymizedAt) return { anonymized: true, blockers: [], applied: false };
    const blockers = (await findDriverObligations(tx, driverId, 'ERASURE'))
      .filter((obligation) => obligation.severity === 'BLOCKING')
      .map((obligation) => obligation.code);
    if (blockers.length > 0) return { anonymized: false, blockers, applied: false };

    await tx.driverAddress.deleteMany({ where: { driverProfileId: driverId } });
    await tx.driverProfile.update({
      where: { id: driverId },
      data: {
        accountStatus: 'DELETED_ANONYMIZED',
        statusSource: 'ERASURE',
        statusReasonCode: 'ERASED',
        statusNote: null,
        statusChangedAt: new Date(),
        statusChangedByUserId: null,
        anonymizedAt: new Date(),
        dateOfBirth: null,
        nationality: null,
        nif: null,
        licenseNumber: null,
        licenseCategory: null,
        licenseIssueDate: null,
        licenseExpiresAt: null,
        imtDriverRegistrationNumber: null,
        imtRegistrationExpiresAt: null,
        currentLatitude: null,
        currentLongitude: null,
        isAvailable: false,
        resumeOnlineAfterRide: false,
        version: { increment: 1 },
      },
    });
    return { anonymized: true, blockers: [], applied: true };
  });
  if (result.applied) {
    void EligibilityService.observeDriverByProfileId(driverId, 'USER_STATUS_CHANGE');
  }
  return { anonymized: result.anonymized, blockers: result.blockers };
};

export const DriverAccountService = {
  getMine,
  deactivationPreview,
  deactivateSelf,
  reactivateSelf,
  changeByAdmin,
  adminView,
  history,
  findBlockers,
  anonymize,
};
