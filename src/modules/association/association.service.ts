import {
  Prisma,
  type AssociationContractStatus,
  type AssociationContractType,
  type AssociationHistoryAction,
  type DriverOperatorAssociationStatus,
  type OperatorStatus,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { disconnectUserSockets } from '../../sockets/socket.control';
import { AssociationConfig } from './association.config';
import { loadOperatorLicenceExpiryRequired } from '../eligibility/eligibility.policy-config';
import { AppError, BadRequestError, ForbiddenError, NotFoundError } from '../../utils/errors';
import { buildPaginationMeta } from '../../types/api.types';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { EligibilityService } from '../driver/eligibility.service';
import { closeAssignmentsForAssociation } from '../assignment/assignment.closure';
import { writeOperatorAudit } from '../operator/operator.audit';
import {
  AssociationAccess,
  type AssociationActor,
  type OperatorContext,
} from './association.access';
import {
  CONTRACT_EDITABLE_STATUSES,
  DRIVER_RESPONSE_STATUSES,
  LIVE_ASSOCIATION_STATUSES,
  OPEN_ASSOCIATION_STATUSES,
} from './association.constant';
import {
  associationBaseSelect,
  associationDetailSelect,
  isOperatorReadyForActivation,
  presentAssociation,
  presentAssociationDetail,
  userSummarySelect,
  type AssociationBaseRow,
} from './association.util';
import type {
  AdminListAssociationsQuery,
  AvailableOperatorsQuery,
  ConfirmAssociationInput,
  CreateInvitationInput,
  DriverRejectInput,
  DriverRequestInput,
  ListAssociationsQuery,
  OperatorDriversQuery,
  OperatorRejectInput,
  ReinstateAssociationInput,
  SuspendAssociationInput,
  TerminationConfirmInput,
  TerminationDeclineInput,
  TerminationRequestInput,
  UpdateContractInput,
  UpdateMemberPermissionsInput,
} from './association.validation';
import { driverUser, driverUserId } from '../driver/driver.identity';
import { DriverAccountReader } from '../driver/driver-account.reader';
import { adminAuditContext, type AdminActionContext } from '../admin/admin-actor';
import { registerAuditProjection } from '../admin/admin-audit.projection';
import { AdminAuditService } from '../admin/admin-audit.service';

type Db = TransactionClient;

interface HistoryActor {
  id: string | null;
  role: string;
}

interface HistoryEntry {
  action: AssociationHistoryAction;
  fromStatus?: DriverOperatorAssociationStatus | null;
  toStatus?: DriverOperatorAssociationStatus | null;
  reason?: string | null;
  metadata?: Prisma.InputJsonValue;
}

interface OperatorLicenceRow {
  id: string;
  userId: string;
  tradingName: string | null;
  legalCompanyName: string | null;
  status: OperatorStatus;
  imtLicenceNumber: string | null;
  licenceExpiresAt: Date | null;
}

interface ContractValues {
  contractType: AssociationContractType | null;
  contractReference: string | null;
  contractStartDate: Date | null;
  contractEndDate: Date | null;
  contractDocumentUrl: string | null;
  contractStatus: AssociationContractStatus;
  contractSignedAt: Date | null;
}

const operatorSelect = {
  id: true,
  userId: true,
  tradingName: true,
  legalCompanyName: true,
  status: true,
  imtLicenceNumber: true,
  licenceExpiresAt: true,
} as const;

const systemActor = (): HistoryActor => ({ id: null, role: 'SYSTEM' });

const actorFrom = (actor: AssociationActor): HistoryActor => ({ id: actor.id, role: actor.role });

const addHistory = async (
  tx: Db,
  associationId: string,
  actor: HistoryActor,
  entry: HistoryEntry,
): Promise<void> => {
  await tx.driverOperatorAssociationHistory.create({
    data: {
      associationId,
      action: entry.action,
      fromStatus: entry.fromStatus ?? null,
      toStatus: entry.toStatus ?? null,
      actorId: actor.id,
      actorRole: actor.role,
      reason: entry.reason ?? null,
      metadata: entry.metadata,
    },
  });
};

const invalidState = (status: DriverOperatorAssociationStatus, action: string): AppError =>
  new AppError(
    `Cannot ${action} an association in ${status} status.`,
    409,
    'ASSOCIATION_INVALID_STATE',
  );

const notEligible = (message: string, code = 'OPERATOR_NOT_ELIGIBLE'): AppError =>
  new AppError(message, 409, code);

registerAuditProjection('DRIVER_OPERATOR_ASSOCIATION', [{ path: 'status', masking: 'NONE' }]);

export const getOperatorRow = async (
  db: Db | typeof prisma,
  operatorId: string,
): Promise<OperatorLicenceRow> => {
  const operator = await db.tvdeOperator.findUnique({
    where: { id: operatorId },
    select: operatorSelect,
  });
  if (!operator) throw new NotFoundError('Operator');
  return operator;
};

export const assertOperatorCanInvite = (operator: OperatorLicenceRow, now = new Date()): void => {
  if (operator.status !== 'APPROVED') {
    throw notEligible('Only an approved Operator can invite or request Driver associations.');
  }
  if (!operator.imtLicenceNumber) {
    throw notEligible('The Operator has no IMT TVDE licence number on file.');
  }
  if (operator.licenceExpiresAt && operator.licenceExpiresAt.getTime() <= now.getTime()) {
    throw notEligible('The Operator IMT TVDE licence has expired.', 'OPERATOR_LICENCE_EXPIRED');
  }
};

const assertOperatorReadyForActivation = (operator: OperatorLicenceRow, now = new Date()): void => {
  if (!isOperatorReadyForActivation(operator, now)) {
    if (operator.status !== 'APPROVED') {
      throw notEligible('Only an approved Operator can activate a Driver association.');
    }
    if (!operator.imtLicenceNumber) {
      throw notEligible(
        'The Operator has no IMT TVDE licence number on file.',
        'OPERATOR_LICENCE_MISSING',
      );
    }
    if (!operator.licenceExpiresAt) {
      throw notEligible(
        'The Operator IMT licence expiry date is missing.',
        'OPERATOR_LICENCE_EXPIRY_MISSING',
      );
    }
    throw notEligible('The Operator IMT TVDE licence has expired.', 'OPERATOR_LICENCE_EXPIRED');
  }
};

const contractCreateData = (input: {
  contractType?: AssociationContractType;
  contractReference?: string;
  contractStartDate?: string;
  contractEndDate?: string;
  contractDocumentUrl?: string;
  contractStatus?: AssociationContractStatus;
  contractSignedAt?: string;
}): ContractValues => {
  const status = input.contractStatus ?? 'NOT_PROVIDED';
  return {
    contractType: input.contractType ?? null,
    contractReference: input.contractReference ?? null,
    contractStartDate: input.contractStartDate ? new Date(input.contractStartDate) : null,
    contractEndDate: input.contractEndDate ? new Date(input.contractEndDate) : null,
    contractDocumentUrl: input.contractDocumentUrl ?? null,
    contractStatus: status,
    contractSignedAt:
      status === 'SIGNED'
        ? input.contractSignedAt
          ? new Date(input.contractSignedAt)
          : new Date()
        : input.contractSignedAt
          ? new Date(input.contractSignedAt)
          : null,
  };
};

const contractIsProvided = (contract: ContractValues): boolean =>
  Boolean(
    contract.contractType ||
    contract.contractReference ||
    contract.contractStartDate ||
    contract.contractEndDate ||
    contract.contractDocumentUrl ||
    contract.contractSignedAt ||
    contract.contractStatus !== 'NOT_PROVIDED',
  );

const contractIsComplete = (contract: {
  contractType: AssociationContractType | null;
  contractReference: string | null;
  contractStartDate: Date | null;
  contractEndDate: Date | null;
  contractDocumentUrl: string | null;
  contractStatus: AssociationContractStatus;
  contractSignedAt: Date | null;
}): string[] => {
  const missing: string[] = [];
  if (!contract.contractType) missing.push('contractType');
  if (!contract.contractReference) missing.push('contractReference');
  if (!contract.contractStartDate) missing.push('contractStartDate');
  if (!contract.contractDocumentUrl) missing.push('contractDocumentUrl');
  if (contract.contractStatus !== 'SIGNED') missing.push('contractStatus (SIGNED)');
  else if (!contract.contractSignedAt) missing.push('contractSignedAt');
  return missing;
};

const assertSignedContractHasReference = (contract: {
  contractStatus: AssociationContractStatus;
  contractReference: string | null;
}): void => {
  if (contract.contractStatus === 'SIGNED' && !contract.contractReference) {
    throw new BadRequestError(
      'A signed contract requires a contract reference.',
      [{ path: 'contractReference', message: 'Required when contractStatus is SIGNED' }],
      'ASSOCIATION_CONTRACT_INVALID',
    );
  }
};

const assertContractDates = (contract: {
  contractStartDate: Date | null;
  contractEndDate: Date | null;
}): void => {
  if (
    contract.contractStartDate &&
    contract.contractEndDate &&
    contract.contractEndDate.getTime() <= contract.contractStartDate.getTime()
  ) {
    throw new BadRequestError(
      'contractEndDate must be after contractStartDate',
      [{ path: 'contractEndDate', message: 'contractEndDate must be after contractStartDate' }],
      'ASSOCIATION_CONTRACT_INVALID',
    );
  }
};

const assertContractForActivation = (contract: {
  contractType: AssociationContractType | null;
  contractReference: string | null;
  contractStartDate: Date | null;
  contractEndDate: Date | null;
  contractDocumentUrl: string | null;
  contractStatus: AssociationContractStatus;
  contractSignedAt: Date | null;
},
  required: boolean,
): void => {
  assertContractDates(contract);

  if (!required) return;

  const missing = contractIsComplete(contract);
  if (missing.length > 0) {
    throw new AppError(
      `A signed contract is required before this association can be activated. Missing: ${missing.join(', ')}.`,
      400,
      'ASSOCIATION_CONTRACT_REQUIRED',
    );
  }
};

const personName = (user: {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
}): string => [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email || 'Driver';

const operatorName = (operator: {
  tradingName: string | null;
  legalCompanyName: string | null;
}): string => operator.tradingName || operator.legalCompanyName || 'Operator';

const associationData = (row: AssociationBaseRow): Record<string, unknown> => ({
  associationId: row.id,
  operatorId: row.tvdeOperatorId,
  driverProfileId: row.driverProfileId,
  status: row.status,
});

const notifyUser = (
  userId: string,
  title: string,
  message: string,
  data: Record<string, unknown>,
): void => {
  void NotificationService.dispatch({
    userId,
    type: 'SYSTEM',
    title,
    message,
    data,
  }).catch(logNotificationFailure('association'));
};

const notifyOperator = (row: AssociationBaseRow, title: string, message: string): void => {
  notifyUser(row.tvdeOperator.userId, title, message, associationData(row));
};

const notifyDriver = (row: AssociationBaseRow, title: string, message: string): void => {
  notifyUser(driverUser(row.driverProfile).id, title, message, associationData(row));
};

const getDriverProfile = async (userId: string): Promise<{ id: string; userId: string }> => {
  const profile = await prisma.driverProfile.findUnique({
    where: { userId },
    select: {
      id: true,
      userId: true,
      user: { select: { role: true, status: true, isDeleted: true } },
    },
  });
  if (!profile?.user || profile.user.role !== 'DRIVER' || profile.user.isDeleted) {
    throw new NotFoundError('Driver profile', {
      message: 'Driver profile not found. You must be a registered driver.',
    });
  }
  // Defense-in-depth: a Driver whose account is no longer active must not be able to create or act
  // on an association, even if an access token was issued before the account state changed.
  if (profile.user.status === 'SUSPENDED' || profile.user.status === 'DEACTIVATED') {
    throw new AppError(
      'This Driver account is not active and cannot manage associations.',
      409,
      'DRIVER_NOT_ELIGIBLE',
    );
  }
  return { id: profile.id, userId: driverUserId(profile) };
};

const detailById = async (id: string) => {
  const row = await prisma.driverOperatorAssociation.findUnique({
    where: { id },
    select: associationDetailSelect,
  });
  if (!row) throw new NotFoundError('Association');
  return presentAssociationDetail(row, await loadOperatorLicenceExpiryRequired());
};

const findForOperator = async (
  ctx: OperatorContext,
  id: string,
  db: Db | typeof prisma = prisma,
): Promise<AssociationBaseRow> => {
  const row = await db.driverOperatorAssociation.findFirst({
    where: { id, tvdeOperatorId: ctx.operatorId },
    select: associationBaseSelect,
  });
  if (!row) throw new NotFoundError('Association');
  return row;
};

const findForDriver = async (
  driverProfileId: string,
  id: string,
  db: Db | typeof prisma = prisma,
): Promise<AssociationBaseRow> => {
  const row = await db.driverOperatorAssociation.findFirst({
    where: { id, driverProfileId },
    select: associationBaseSelect,
  });
  if (!row) throw new NotFoundError('Association');
  return row;
};

const findForAdmin = async (
  id: string,
  db: Db | typeof prisma = prisma,
): Promise<AssociationBaseRow> => {
  const row = await db.driverOperatorAssociation.findUnique({
    where: { id },
    select: associationBaseSelect,
  });
  if (!row) throw new NotFoundError('Association');
  return row;
};

const applicableDriverStatuses = (row: AssociationBaseRow): DriverOperatorAssociationStatus[] =>
  row.status === 'PENDING' && row.initiatedBy === 'OPERATOR'
    ? [...DRIVER_RESPONSE_STATUSES, 'PENDING']
    : DRIVER_RESPONSE_STATUSES;

// ---------------------------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------------------------

const createInvitation = async (actor: AssociationActor, input: CreateInvitationInput) => {
  const ctx = await AssociationAccess.getOperatorContext(actor);
  AssociationAccess.requirePermission(ctx, 'DRIVER_INVITE');

  const operator = await getOperatorRow(prisma, ctx.operatorId);
  assertOperatorCanInvite(operator);

  const driver = await prisma.driverProfile.findUnique({
    where: { id: input.driverProfileId },
    select: {
      id: true,
      user: {
        select: {
          id: true,
          role: true,
          status: true,
          isDeleted: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      },
    },
  });

  if (!driver?.user || driver.user.role !== 'DRIVER' || driver.user.isDeleted) {
    throw new NotFoundError('Driver profile');
  }
  if (driver.user.status === 'SUSPENDED') {
    throw new AppError(
      'This Driver account is suspended and cannot receive association invitations.',
      409,
      'DRIVER_NOT_ELIGIBLE',
    );
  }

  const duplicate = await prisma.driverOperatorAssociation.findFirst({
    where: {
      driverProfileId: driver.id,
      OR: [
        { status: { in: LIVE_ASSOCIATION_STATUSES } },
        { status: { in: OPEN_ASSOCIATION_STATUSES }, tvdeOperatorId: ctx.operatorId },
      ],
    },
    select: { status: true },
  });
  if (duplicate) {
    throw new AppError(
      'This Driver already has a live association or an open request with this Operator.',
      409,
      'ASSOCIATION_DUPLICATE',
    );
  }

  const contract = contractCreateData(input);
  assertSignedContractHasReference(contract);
  assertContractDates(contract);

  const association = await prisma.$transaction(async (tx) => {
    await DriverAccountReader.assertActive(driver.id, tx, { lock: true });

    const created = await tx.driverOperatorAssociation.create({
      data: {
        driverProfileId: driver.id,
        tvdeOperatorId: ctx.operatorId,
        status: 'INVITED',
        initiatedBy: 'OPERATOR',
        requestedById: actor.id,
        ...contract,
        contractVersion: 1,
        contractRequired: contractIsProvided(contract),
      },
      select: { id: true },
    });

    await addHistory(tx, created.id, actorFrom(actor), {
      action: 'INVITED',
      toStatus: 'INVITED',
      metadata: { contractVersion: 1, contractStatus: contract.contractStatus },
    });

    return created;
  });

  const invitationMessage =
    input.message?.trim() ||
    `${operatorName(operator)} invited you to associate as a Driver. Review the contract and accept or reject the invitation.`;

  await NotificationService.dispatch({
    userId: driverUser(driver).id,
    type: 'SYSTEM',
    title: 'Driver association invitation',
    message: invitationMessage,
    data: {
      associationId: association.id,
      operatorId: ctx.operatorId,
      status: 'PENDING_ACCEPTANCE',
      action: 'ASSOCIATION_INVITATION',
    },
  });

  // INVITED is only the instant before the in-app notification is safely stored. If storing failed
  // (NotificationService logs and never throws), the record stays INVITED so it can be investigated.
  const stored = await prisma.notification.findFirst({
    where: {
      userId: driverUser(driver).id,
      data: { path: ['associationId'], equals: association.id },
    },
    select: { id: true },
  });

  if (stored) {
    const moved = await prisma.driverOperatorAssociation.updateMany({
      where: { id: association.id, status: 'INVITED' },
      data: { status: 'PENDING_ACCEPTANCE' },
    });
    if (moved.count > 0) {
      await addHistory(prisma, association.id, systemActor(), {
        action: 'NOTIFICATION_SENT',
        fromStatus: 'INVITED',
        toStatus: 'PENDING_ACCEPTANCE',
      });
    }
  }

  return detailById(association.id);
};

const requestAssociation = async (actor: AssociationActor, input: DriverRequestInput) => {
  if (!(await AssociationConfig.allowDriverInitiated())) {
    throw new AppError(
      'Driver-initiated associations are disabled. Wait for an Operator invitation.',
      403,
      'DRIVER_INITIATION_DISABLED',
    );
  }

  const driver = await getDriverProfile(actor.id);
  const operator = await getOperatorRow(prisma, input.operatorId);
  assertOperatorCanInvite(operator);

  const duplicate = await prisma.driverOperatorAssociation.findFirst({
    where: {
      driverProfileId: driver.id,
      OR: [
        { status: { in: LIVE_ASSOCIATION_STATUSES } },
        { status: { in: OPEN_ASSOCIATION_STATUSES }, tvdeOperatorId: input.operatorId },
      ],
    },
    select: { status: true },
  });
  if (duplicate) {
    throw new AppError(
      'You already have a live association or an open request with this Operator.',
      409,
      'ASSOCIATION_DUPLICATE',
    );
  }

  const association = await prisma.$transaction(async (tx) => {
    await DriverAccountReader.assertActive(driver.id, tx, { lock: true });

    const created = await tx.driverOperatorAssociation.create({
      data: {
        driverProfileId: driver.id,
        tvdeOperatorId: input.operatorId,
        status: 'PENDING_REVIEW',
        initiatedBy: 'DRIVER',
        requestedById: actor.id,
        contractStatus: 'NOT_PROVIDED',
      },
      select: { id: true },
    });

    await addHistory(tx, created.id, actorFrom(actor), {
      action: 'REQUESTED',
      toStatus: 'PENDING_REVIEW',
      reason: input.message ?? null,
      metadata: { initiatedBy: 'DRIVER' },
    });

    return created;
  });

  const driverProfile = await prisma.driverProfile.findUniqueOrThrow({
    where: { id: driver.id },
    select: { user: { select: { firstName: true, lastName: true, email: true } } },
  });

  notifyUser(
    operator.userId,
    'New Driver association request',
    `${personName(driverUser(driverProfile))} asked to associate with ${operatorName(operator)}. Review the Driver and prepare the contract.`,
    {
      associationId: association.id,
      operatorId: input.operatorId,
      driverProfileId: driver.id,
      status: 'PENDING_REVIEW',
      action: 'ASSOCIATION_REQUESTED',
    },
  );

  return detailById(association.id);
};

// ---------------------------------------------------------------------------------------------
// Driver actions
// ---------------------------------------------------------------------------------------------

const acceptInvitation = async (actor: AssociationActor, id: string) => {
  const driver = await getDriverProfile(actor.id);

  const contractRequired = await AssociationConfig.requireContractOnActivation();

  const result = await prisma.$transaction(async (tx) => {
    const row = await findForDriver(driver.id, id, tx);
    const allowed = applicableDriverStatuses(row);
    if (!allowed.includes(row.status)) {
      throw invalidState(row.status, 'accept');
    }
    await DriverAccountReader.assertActive(driver.id, tx, { lock: true });

    const operator = await getOperatorRow(tx, row.tvdeOperatorId);
    assertOperatorReadyForActivation(operator);
    assertContractForActivation(row, contractRequired);

    const now = new Date();
    const activates = row.operatorApprovedAt !== null;
    const nextStatus: DriverOperatorAssociationStatus = activates ? 'ACTIVE' : 'PENDING_REVIEW';

    const updated = await tx.driverOperatorAssociation.updateMany({
      where: { id: row.id, status: row.status },
      data: {
        status: nextStatus,
        driverConsentAt: now,
        ...(activates ? { activatedAt: now } : {}),
      },
    });
    if (updated.count === 0) throw invalidState(row.status, 'accept');

    await addHistory(tx, row.id, actorFrom(actor), {
      action: 'ACCEPTED',
      fromStatus: row.status,
      toStatus: nextStatus,
    });

    return { row, activates };
  });

  if (result.activates) {
    notifyOperator(
      result.row,
      'Driver association active',
      `${personName(driverUser(result.row.driverProfile))} accepted the contract and the association is now active.`,
    );
    void EligibilityService.observeDriverByProfileId(
      result.row.driverProfileId,
      'ASSOCIATION_CHANGE',
    );
  } else {
    notifyOperator(
      result.row,
      'Driver accepted the association',
      `${personName(driverUser(result.row.driverProfile))} accepted the association. Review and confirm it to activate it.`,
    );
  }

  return detailById(id);
};

const rejectInvitation = async (actor: AssociationActor, id: string, input: DriverRejectInput) => {
  const driver = await getDriverProfile(actor.id);

  const row = await prisma.$transaction(async (tx) => {
    const current = await findForDriver(driver.id, id, tx);
    if (!applicableDriverStatuses(current).includes(current.status)) {
      throw invalidState(current.status, 'reject');
    }

    const updated = await tx.driverOperatorAssociation.updateMany({
      where: { id: current.id, status: current.status },
      data: {
        status: 'REJECTED',
        rejectedAt: new Date(),
        rejectionReason: input.reason ?? null,
      },
    });
    if (updated.count === 0) throw invalidState(current.status, 'reject');

    await addHistory(tx, current.id, actorFrom(actor), {
      action: 'REJECTED',
      fromStatus: current.status,
      toStatus: 'REJECTED',
      reason: input.reason ?? null,
    });

    return current;
  });

  notifyOperator(
    row,
    'Driver rejected the association',
    `${personName(driverUser(row.driverProfile))} rejected the association invitation${input.reason ? `: ${input.reason}` : '.'}`,
  );

  return detailById(id);
};

// ---------------------------------------------------------------------------------------------
// Operator review actions
// ---------------------------------------------------------------------------------------------

const confirmAssociation = async (
  actor: AssociationActor,
  id: string,
  input: ConfirmAssociationInput,
) => {
  const ctx = await AssociationAccess.getOperatorContext(actor);
  AssociationAccess.requirePermission(ctx, 'ASSOCIATION_REVIEW');

  const contractRequired = await AssociationConfig.requireContractOnActivation();

  const result = await prisma.$transaction(async (tx) => {
    const row = await findForOperator(ctx, id, tx);
    if (row.status !== 'PENDING_REVIEW') throw invalidState(row.status, 'confirm');
    await DriverAccountReader.assertActive(row.driverProfileId, tx, { lock: true });

    const operator = await getOperatorRow(tx, ctx.operatorId);
    assertOperatorReadyForActivation(operator);
    assertContractForActivation(row, contractRequired);

    const now = new Date();
    const needsDriverConsent = row.initiatedBy === 'DRIVER' && row.driverConsentAt === null;

    if (needsDriverConsent) {
      const updated = await tx.driverOperatorAssociation.updateMany({
        where: { id: row.id, status: 'PENDING_REVIEW' },
        data: {
          status: 'PENDING_ACCEPTANCE',
          operatorApprovedAt: now,
          operatorApprovedById: actor.id,
        },
      });
      if (updated.count === 0) throw invalidState(row.status, 'confirm');

      await addHistory(tx, row.id, actorFrom(actor), {
        action: 'OPERATOR_APPROVED',
        fromStatus: 'PENDING_REVIEW',
        toStatus: 'PENDING_ACCEPTANCE',
        reason: input.note ?? null,
      });

      return { row, status: 'PENDING_ACCEPTANCE' as const };
    }

    if (!row.driverConsentAt) {
      throw new AppError(
        'The Driver must accept the association before it can be activated.',
        409,
        'ASSOCIATION_CONSENT_REQUIRED',
      );
    }

    const updated = await tx.driverOperatorAssociation.updateMany({
      where: { id: row.id, status: 'PENDING_REVIEW' },
      data: {
        status: 'ACTIVE',
        operatorApprovedAt: row.operatorApprovedAt ?? now,
        operatorApprovedById: row.operatorApprovedById ?? actor.id,
        activatedAt: now,
      },
    });
    if (updated.count === 0) throw invalidState(row.status, 'confirm');

    await addHistory(tx, row.id, actorFrom(actor), {
      action: 'CONFIRMED',
      fromStatus: 'PENDING_REVIEW',
      toStatus: 'ACTIVE',
      reason: input.note ?? null,
    });

    return { row, status: 'ACTIVE' as const };
  });

  if (result.status === 'ACTIVE') {
    notifyDriver(
      result.row,
      'Driver association active',
      `Your association with ${operatorName(result.row.tvdeOperator)} is now active.`,
    );
  } else {
    notifyDriver(
      result.row,
      'Association approved - accept to activate',
      `${operatorName(result.row.tvdeOperator)} approved your request. Review the final contract and accept it to activate the association.`,
    );
  }
  void EligibilityService.observeDriverByProfileId(
    result.row.driverProfileId,
    'ASSOCIATION_CHANGE',
  );

  return detailById(id);
};

const rejectAssociation = async (
  actor: AssociationActor,
  id: string,
  input: OperatorRejectInput,
) => {
  const ctx = await AssociationAccess.getOperatorContext(actor);
  AssociationAccess.requirePermission(ctx, 'ASSOCIATION_REVIEW');

  const result = await prisma.$transaction(async (tx) => {
    const current = await findForOperator(ctx, id, tx);
    // Before the Driver responds, the Operator can withdraw the invitation. After acceptance it
    // is a review decision (reject the pending association).
    const cancellable = current.status === 'INVITED' || current.status === 'PENDING_ACCEPTANCE';
    if (!cancellable && current.status !== 'PENDING_REVIEW') {
      throw invalidState(current.status, 'reject');
    }

    const updated = await tx.driverOperatorAssociation.updateMany({
      where: { id: current.id, status: current.status },
      data: {
        status: 'REJECTED',
        rejectedAt: new Date(),
        rejectionReason: input.reason,
      },
    });
    if (updated.count === 0) throw invalidState(current.status, 'reject');

    await addHistory(tx, current.id, actorFrom(actor), {
      action: 'REJECTED',
      fromStatus: current.status,
      toStatus: 'REJECTED',
      reason: input.reason,
    });

    return { row: current, cancelledInvitation: cancellable };
  });

  if (result.cancelledInvitation) {
    notifyDriver(
      result.row,
      'Driver association invitation cancelled',
      `${operatorName(result.row.tvdeOperator)} cancelled the association invitation. Reason: ${input.reason}.`,
    );
  } else {
    notifyDriver(
      result.row,
      'Driver association rejected',
      `${operatorName(result.row.tvdeOperator)} rejected the association request. Reason: ${input.reason}.`,
    );
  }

  return detailById(id);
};

const setDriverOffline = async (tx: Db, driverProfileId: string): Promise<void> => {
  await tx.driverProfile.updateMany({
    where: { id: driverProfileId },
    data: { isAvailable: false, resumeOnlineAfterRide: false },
  });
};

const closeLiveAssignments = async (
  tx: TransactionClient,
  association: { driverProfileId: string; tvdeOperatorId: string },
  actor: AssociationActor,
  reason: string,
): Promise<void> => {
  await closeAssignmentsForAssociation(tx, {
    driverProfileId: association.driverProfileId,
    tvdeOperatorId: association.tvdeOperatorId,
    actor: { id: actor.id, role: actor.role },
    reason,
  });
};

const suspendAssociation = async (
  actor: AssociationActor,
  id: string,
  input: SuspendAssociationInput,
) => {
  const ctx = await AssociationAccess.getOperatorContext(actor);
  AssociationAccess.requirePermission(ctx, 'ASSOCIATION_SUSPEND');

  const row = await prisma.$transaction(async (tx) => {
    const current = await findForOperator(ctx, id, tx);
    if (current.status !== 'ACTIVE') throw invalidState(current.status, 'suspend');

    const updated = await tx.driverOperatorAssociation.updateMany({
      where: { id: current.id, status: 'ACTIVE' },
      data: {
        status: 'SUSPENDED',
        previousStatus: 'ACTIVE',
        suspendedAt: new Date(),
        suspendedById: actor.id,
        suspensionReason: input.reason,
      },
    });
    if (updated.count === 0) throw invalidState(current.status, 'suspend');

    await setDriverOffline(tx, current.driverProfileId);
    await closeLiveAssignments(tx, current, actor, `Association suspended: ${input.reason}`);

    await addHistory(tx, current.id, actorFrom(actor), {
      action: 'SUSPENDED',
      fromStatus: 'ACTIVE',
      toStatus: 'SUSPENDED',
      reason: input.reason,
    });

    return current;
  });

  notifyDriver(
    row,
    'Driver association suspended',
    `Your association with ${operatorName(row.tvdeOperator)} was suspended. Reason: ${input.reason}.`,
  );
  void EligibilityService.observeDriverByProfileId(row.driverProfileId, 'ASSOCIATION_CHANGE');

  return detailById(id);
};

const reinstateAssociation = async (
  actor: AssociationActor,
  id: string,
  input: ReinstateAssociationInput,
) => {
  const ctx = await AssociationAccess.getOperatorContext(actor);
  AssociationAccess.requirePermission(ctx, 'ASSOCIATION_REINSTATE');

  const row = await prisma.$transaction(async (tx) => {
    const current = await findForOperator(ctx, id, tx);
    if (current.status !== 'SUSPENDED') throw invalidState(current.status, 'reinstate');
    await DriverAccountReader.assertActive(current.driverProfileId, tx, { lock: true });

    const operator = await getOperatorRow(tx, ctx.operatorId);
    assertOperatorReadyForActivation(operator);

    const restore: DriverOperatorAssociationStatus =
      current.previousStatus === 'TERMINATION_REQUESTED' ? 'TERMINATION_REQUESTED' : 'ACTIVE';

    const updated = await tx.driverOperatorAssociation.updateMany({
      where: { id: current.id, status: 'SUSPENDED' },
      data: {
        status: restore,
        previousStatus: null,
        suspendedAt: null,
        suspendedById: null,
        suspensionReason: null,
      },
    });
    if (updated.count === 0) throw invalidState(current.status, 'reinstate');

    await addHistory(tx, current.id, actorFrom(actor), {
      action: 'REINSTATED',
      fromStatus: 'SUSPENDED',
      toStatus: restore,
      reason: input.note ?? null,
    });

    return current;
  });

  notifyDriver(
    row,
    'Driver association reinstated',
    `Your association with ${operatorName(row.tvdeOperator)} is active again. You may go online if you are otherwise eligible.`,
  );
  void EligibilityService.observeDriverByProfileId(row.driverProfileId, 'ASSOCIATION_CHANGE');

  return detailById(id);
};

const updateContract = async (actor: AssociationActor, id: string, input: UpdateContractInput) => {
  const ctx = await AssociationAccess.getOperatorContext(actor);
  AssociationAccess.requireAnyPermission(ctx, ['DRIVER_INVITE', 'ASSOCIATION_REVIEW']);

  const result = await prisma.$transaction(async (tx) => {
    const current = await findForOperator(ctx, id, tx);
    if (!CONTRACT_EDITABLE_STATUSES.includes(current.status)) {
      throw invalidState(current.status, 'change the contract of');
    }

    const merged: ContractValues = {
      contractType: input.contractType ?? current.contractType,
      contractReference: input.contractReference ?? current.contractReference,
      contractStartDate: input.contractStartDate
        ? new Date(input.contractStartDate)
        : current.contractStartDate,
      contractEndDate: input.contractEndDate
        ? new Date(input.contractEndDate)
        : current.contractEndDate,
      contractDocumentUrl: input.contractDocumentUrl ?? current.contractDocumentUrl,
      contractStatus: input.contractStatus ?? current.contractStatus,
      contractSignedAt: input.contractSignedAt
        ? new Date(input.contractSignedAt)
        : current.contractSignedAt,
    };

    assertSignedContractHasReference(merged);
    if (merged.contractStatus === 'SIGNED' && !merged.contractSignedAt) {
      merged.contractSignedAt = new Date();
    }
    assertContractDates(merged);

    const consentReset = current.driverConsentAt !== null;
    const nextStatus: DriverOperatorAssociationStatus = consentReset
      ? 'PENDING_ACCEPTANCE'
      : current.status;

    const changedFields = Object.entries(merged)
      .filter(([key, value]) => value !== current[key as keyof AssociationBaseRow])
      .map(([key]) => key);

    const updated = await tx.driverOperatorAssociation.updateMany({
      where: { id: current.id, status: current.status },
      data: {
        ...merged,
        contractRequired: true,
        contractVersion: current.contractVersion + 1,
        ...(consentReset ? { status: nextStatus, driverConsentAt: null } : {}),
      },
    });
    if (updated.count === 0) throw invalidState(current.status, 'change the contract of');

    await addHistory(tx, current.id, actorFrom(actor), {
      action: 'CONTRACT_UPDATED',
      fromStatus: current.status,
      toStatus: nextStatus,
      reason: input.reason ?? null,
      metadata: {
        contractVersion: current.contractVersion + 1,
        changedFields,
        consentReset,
      },
    });

    return { row: current, consentReset };
  });

  if (result.consentReset) {
    notifyDriver(
      result.row,
      'Association contract updated',
      `${operatorName(result.row.tvdeOperator)} updated the association contract. Please review it and accept it again.`,
    );
  }
  void EligibilityService.observeDriverByProfileId(result.row.driverProfileId, 'CONTRACT_CHANGE');

  return detailById(id);
};

// ---------------------------------------------------------------------------------------------
// Termination
// ---------------------------------------------------------------------------------------------

const requestTermination = async (params: {
  actor: AssociationActor;
  row: AssociationBaseRow;
  party: 'DRIVER' | 'OPERATOR';
  reason: string;
}) => {
  const { actor, row, party, reason } = params;

  const needsConfirmation = await AssociationConfig.requireTerminationConfirmation();

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.driverOperatorAssociation.findUnique({
      where: { id: row.id },
      select: associationBaseSelect,
    });
    if (!current) throw new NotFoundError('Association');
    if (current.status !== 'ACTIVE' && current.status !== 'SUSPENDED') {
      throw invalidState(current.status, 'request termination of');
    }

    const now = new Date();

    if (!needsConfirmation) {
      const updated = await tx.driverOperatorAssociation.updateMany({
        where: { id: current.id, status: current.status },
        data: {
          status: 'TERMINATED',
          previousStatus: null,
          terminatedAt: now,
          terminatedById: actor.id,
          terminationReason: reason,
        },
      });
      if (updated.count === 0) throw invalidState(current.status, 'terminate');

      await setDriverOffline(tx, current.driverProfileId);
      await closeLiveAssignments(tx, current, actor, `Association terminated: ${reason}`);

      await addHistory(tx, current.id, actorFrom(actor), {
        action: 'TERMINATED',
        fromStatus: current.status,
        toStatus: 'TERMINATED',
        reason,
        metadata: { direct: true, requestedByParty: party },
      });

      return { row: current, terminated: true };
    }

    const updated = await tx.driverOperatorAssociation.updateMany({
      where: { id: current.id, status: current.status },
      data: {
        status: 'TERMINATION_REQUESTED',
        previousStatus: current.status,
        terminationRequestedAt: now,
        terminationRequestedById: actor.id,
        terminationRequestedByParty: party,
        terminationRequestReason: reason,
        terminationConfirmedAt: null,
        terminationConfirmedById: null,
        terminationRejectedAt: null,
        terminationRejectionReason: null,
      },
    });
    if (updated.count === 0) throw invalidState(current.status, 'request termination of');

    await addHistory(tx, current.id, actorFrom(actor), {
      action: 'TERMINATION_REQUESTED',
      fromStatus: current.status,
      toStatus: 'TERMINATION_REQUESTED',
      reason,
      metadata: { requestedByParty: party },
    });

    return { row: current, terminated: false };
  });

  if (result.terminated) {
    if (party === 'DRIVER') {
      notifyOperator(
        result.row,
        'Driver association terminated',
        `${personName(driverUser(result.row.driverProfile))} terminated the association. Reason: ${reason}.`,
      );
    } else {
      notifyDriver(
        result.row,
        'Driver association terminated',
        `${operatorName(result.row.tvdeOperator)} terminated the association. Reason: ${reason}.`,
      );
    }
  } else if (party === 'DRIVER') {
    notifyOperator(
      result.row,
      'Driver requested termination',
      `${personName(driverUser(result.row.driverProfile))} requested to terminate the association. Reason: ${reason}.`,
    );
  } else {
    notifyDriver(
      result.row,
      'Association termination requested',
      `${operatorName(result.row.tvdeOperator)} requested to terminate the association. Reason: ${reason}.`,
    );
  }
  void EligibilityService.observeDriverByProfileId(
    result.row.driverProfileId,
    'ASSOCIATION_CHANGE',
  );

  return detailById(row.id);
};

const confirmTermination = async (params: {
  actor: AssociationActor;
  row: AssociationBaseRow;
  party: 'DRIVER' | 'OPERATOR';
  reason?: string;
}) => {
  const { actor, row, party, reason } = params;

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.driverOperatorAssociation.findUnique({
      where: { id: row.id },
      select: associationBaseSelect,
    });
    if (!current) throw new NotFoundError('Association');
    if (current.status !== 'TERMINATION_REQUESTED') {
      throw invalidState(current.status, 'confirm termination of');
    }
    if (current.terminationRequestedByParty === party) {
      throw new ForbiddenError('The requesting party cannot confirm its own termination request.');
    }

    const now = new Date();
    const updated = await tx.driverOperatorAssociation.updateMany({
      where: { id: current.id, status: 'TERMINATION_REQUESTED' },
      data: {
        status: 'TERMINATED',
        previousStatus: null,
        terminatedAt: now,
        terminatedById: actor.id,
        terminationReason: reason ?? current.terminationRequestReason,
        terminationConfirmedAt: now,
        terminationConfirmedById: actor.id,
      },
    });
    if (updated.count === 0) throw invalidState(current.status, 'confirm termination of');

    await setDriverOffline(tx, current.driverProfileId);
    await closeLiveAssignments(
      tx,
      current,
      actor,
      `Association terminated: ${reason ?? current.terminationRequestReason ?? 'confirmed'}`,
    );

    await addHistory(tx, current.id, actorFrom(actor), {
      action: 'TERMINATION_CONFIRMED',
      fromStatus: 'TERMINATION_REQUESTED',
      toStatus: 'TERMINATED',
      reason: reason ?? current.terminationRequestReason,
      metadata: { requestedByParty: current.terminationRequestedByParty },
    });

    return current;
  });

  if (result.terminationRequestedByParty === 'DRIVER') {
    notifyOperator(
      result,
      'Driver association terminated',
      `${personName(driverUser(result.driverProfile))}'s termination request was confirmed. The association is now terminated.`,
    );
  } else {
    notifyDriver(
      result,
      'Driver association terminated',
      `${operatorName(result.tvdeOperator)} confirmed the termination. Your association is now terminated.`,
    );
  }
  void EligibilityService.observeDriverByProfileId(result.driverProfileId, 'ASSOCIATION_CHANGE');

  return detailById(row.id);
};

const declineTermination = async (params: {
  actor: AssociationActor;
  row: AssociationBaseRow;
  party: 'DRIVER' | 'OPERATOR';
  reason?: string;
}) => {
  const { actor, row, party, reason } = params;

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.driverOperatorAssociation.findUnique({
      where: { id: row.id },
      select: associationBaseSelect,
    });
    if (!current) throw new NotFoundError('Association');
    if (current.status !== 'TERMINATION_REQUESTED') {
      throw invalidState(current.status, 'decline termination of');
    }
    if (current.terminationRequestedByParty === party) {
      throw new ForbiddenError('The requesting party cannot decline its own termination request.');
    }

    const restore: DriverOperatorAssociationStatus =
      current.previousStatus === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE';

    const updated = await tx.driverOperatorAssociation.updateMany({
      where: { id: current.id, status: 'TERMINATION_REQUESTED' },
      data: {
        status: restore,
        previousStatus: null,
        terminationRejectedAt: new Date(),
        terminationRejectionReason: reason ?? null,
      },
    });
    if (updated.count === 0) throw invalidState(current.status, 'decline termination of');

    await addHistory(tx, current.id, actorFrom(actor), {
      action: 'TERMINATION_DECLINED',
      fromStatus: 'TERMINATION_REQUESTED',
      toStatus: restore,
      reason: reason ?? null,
    });

    return current;
  });

  if (result.terminationRequestedByParty === 'DRIVER') {
    notifyOperator(
      result,
      'Termination request declined',
      `The termination request from ${personName(driverUser(result.driverProfile))} was declined. The association remains ${result.previousStatus === 'SUSPENDED' ? 'suspended' : 'active'}.`,
    );
  } else {
    notifyDriver(
      result,
      'Termination request declined',
      `${operatorName(result.tvdeOperator)} declined the termination request. The association remains ${result.previousStatus === 'SUSPENDED' ? 'suspended' : 'active'}.`,
    );
  }
  void EligibilityService.observeDriverByProfileId(result.driverProfileId, 'ASSOCIATION_CHANGE');

  return detailById(row.id);
};

// ---------------------------------------------------------------------------------------------
// Driver-facing termination entry points
// ---------------------------------------------------------------------------------------------

const driverRequestTermination = async (
  actor: AssociationActor,
  id: string,
  input: TerminationRequestInput,
) => {
  const driver = await getDriverProfile(actor.id);
  const row = await findForDriver(driver.id, id);
  return requestTermination({ actor, row, party: 'DRIVER', reason: input.reason });
};

const driverConfirmTermination = async (
  actor: AssociationActor,
  id: string,
  input: TerminationConfirmInput,
) => {
  const driver = await getDriverProfile(actor.id);
  const row = await findForDriver(driver.id, id);
  return confirmTermination({ actor, row, party: 'DRIVER', reason: input.reason });
};

const driverDeclineTermination = async (
  actor: AssociationActor,
  id: string,
  input: TerminationDeclineInput,
) => {
  const driver = await getDriverProfile(actor.id);
  const row = await findForDriver(driver.id, id);
  return declineTermination({ actor, row, party: 'DRIVER', reason: input.reason });
};

// ---------------------------------------------------------------------------------------------
// Operator-facing termination entry points
// ---------------------------------------------------------------------------------------------

const operatorRequestTermination = async (
  actor: AssociationActor,
  id: string,
  input: TerminationRequestInput,
) => {
  const ctx = await AssociationAccess.getOperatorContext(actor);
  AssociationAccess.requirePermission(ctx, 'ASSOCIATION_TERMINATE');
  const row = await findForOperator(ctx, id);
  return requestTermination({ actor, row, party: 'OPERATOR', reason: input.reason });
};

const operatorConfirmTermination = async (
  actor: AssociationActor,
  id: string,
  input: TerminationConfirmInput,
) => {
  const ctx = await AssociationAccess.getOperatorContext(actor);
  AssociationAccess.requirePermission(ctx, 'ASSOCIATION_TERMINATION_CONFIRM');
  const row = await findForOperator(ctx, id);
  return confirmTermination({ actor, row, party: 'OPERATOR', reason: input.reason });
};

const operatorDeclineTermination = async (
  actor: AssociationActor,
  id: string,
  input: TerminationDeclineInput,
) => {
  const ctx = await AssociationAccess.getOperatorContext(actor);
  AssociationAccess.requirePermission(ctx, 'ASSOCIATION_TERMINATION_CONFIRM');
  const row = await findForOperator(ctx, id);
  return declineTermination({ actor, row, party: 'OPERATOR', reason: input.reason });
};

// ---------------------------------------------------------------------------------------------
// Admin oversight (view, force-suspend, force-terminate; never approve)
// ---------------------------------------------------------------------------------------------

const adminListAssociations = async (
  actor: AssociationActor,
  query: AdminListAssociationsQuery,
) => {
  AssociationAccess.assertAdmin(actor);

  const { page, limit, status, search, operatorId, driverProfileId } = query;
  const where: Prisma.DriverOperatorAssociationWhereInput = {
    ...(status ? { status } : {}),
    ...(operatorId ? { tvdeOperatorId: operatorId } : {}),
    ...(driverProfileId ? { driverProfileId } : {}),
  };

  if (search) {
    where.OR = [
      {
        driverProfile: {
          OR: [
            { licenseNumber: { contains: search, mode: 'insensitive' } },
            {
              user: {
                OR: [
                  { firstName: { contains: search, mode: 'insensitive' } },
                  { lastName: { contains: search, mode: 'insensitive' } },
                  { email: { contains: search, mode: 'insensitive' } },
                  { phone: { contains: search, mode: 'insensitive' } },
                ],
              },
            },
          ],
        },
      },
      {
        tvdeOperator: {
          OR: [
            { tradingName: { contains: search, mode: 'insensitive' } },
            { legalCompanyName: { contains: search, mode: 'insensitive' } },
            { imtLicenceNumber: { contains: search, mode: 'insensitive' } },
          ],
        },
      },
    ];
  }

  const [total, rows] = await prisma.$transaction([
    prisma.driverOperatorAssociation.count({ where }),
    prisma.driverOperatorAssociation.findMany({
      where,
      select: associationBaseSelect,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  const requireLicenceExpiry = await loadOperatorLicenceExpiryRequired();
  return {
    items: rows.map((row) => presentAssociation(row, requireLicenceExpiry)),
    meta: buildPaginationMeta(total, page, limit),
  };
};

const adminGetAssociation = async (actor: AssociationActor, id: string) => {
  AssociationAccess.assertAdmin(actor);
  await findForAdmin(id);
  return detailById(id);
};

/** In the transaction that makes the change: no audit entry, no change. */
const auditAdminAssociation = (
  tx: TransactionClient,
  admin: AdminActionContext,
  kind: 'suspend' | 'terminate',
  association: { id: string; status: string; driverProfile: { user: { id: string } | null } },
  reason: string,
) =>
  AdminAuditService.record(tx, {
    ...adminAuditContext(admin),
    module: 'association',
    eventType: kind === 'suspend' ? 'association.suspended' : 'association.terminated',
    action: 'STATUS_CHANGE',
    resourceType: 'DRIVER_OPERATOR_ASSOCIATION',
    resourceId: association.id,
    targetUserId: association.driverProfile.user?.id ?? null,
    permissionCode:
      kind === 'suspend' ? 'admin:association:suspend' : 'admin:association:terminate',
    reason,
    before: { status: association.status },
    after: { status: kind === 'suspend' ? 'SUSPENDED' : 'TERMINATED' },
  });

const adminSuspendAssociation = async (
  actor: AssociationActor,
  id: string,
  input: SuspendAssociationInput,
  admin: AdminActionContext,
) => {
  AssociationAccess.assertAdmin(actor);

  const row = await prisma.$transaction(async (tx) => {
    const current = await findForAdmin(id, tx);
    if (current.status !== 'ACTIVE') throw invalidState(current.status, 'force-suspend');

    const updated = await tx.driverOperatorAssociation.updateMany({
      where: { id: current.id, status: 'ACTIVE' },
      data: {
        status: 'SUSPENDED',
        previousStatus: 'ACTIVE',
        suspendedAt: new Date(),
        suspendedById: actor.id,
        suspensionReason: input.reason,
      },
    });
    if (updated.count === 0) throw invalidState(current.status, 'force-suspend');

    await setDriverOffline(tx, current.driverProfileId);
    await closeLiveAssignments(tx, current, actor, `Association suspended: ${input.reason}`);

    await addHistory(tx, current.id, actorFrom(actor), {
      action: 'SUSPENDED',
      fromStatus: 'ACTIVE',
      toStatus: 'SUSPENDED',
      reason: input.reason,
      metadata: { forcedBy: 'ADMIN' },
    });
    await auditAdminAssociation(tx, admin, 'suspend', current, input.reason);

    return current;
  });

  notifyDriver(
    row,
    'Driver association suspended',
    `An administrator suspended your association with ${operatorName(row.tvdeOperator)}. Reason: ${input.reason}.`,
  );
  void EligibilityService.observeDriverByProfileId(row.driverProfileId, 'ASSOCIATION_CHANGE');

  return detailById(id);
};

const adminTerminateAssociation = async (
  actor: AssociationActor,
  id: string,
  input: TerminationRequestInput,
  admin: AdminActionContext,
) => {
  AssociationAccess.assertAdmin(actor);

  const row = await prisma.$transaction(async (tx) => {
    const current = await findForAdmin(id, tx);
    if (!LIVE_ASSOCIATION_STATUSES.includes(current.status)) {
      throw invalidState(current.status, 'force-terminate');
    }

    const updated = await tx.driverOperatorAssociation.updateMany({
      where: { id: current.id, status: current.status },
      data: {
        status: 'TERMINATED',
        previousStatus: null,
        terminatedAt: new Date(),
        terminatedById: actor.id,
        terminationReason: input.reason,
      },
    });
    if (updated.count === 0) throw invalidState(current.status, 'force-terminate');

    await setDriverOffline(tx, current.driverProfileId);
    await closeLiveAssignments(tx, current, actor, `Association terminated: ${input.reason}`);

    await addHistory(tx, current.id, actorFrom(actor), {
      action: 'TERMINATED',
      fromStatus: current.status,
      toStatus: 'TERMINATED',
      reason: input.reason,
      metadata: { forcedBy: 'ADMIN' },
    });
    await auditAdminAssociation(tx, admin, 'terminate', current, input.reason);

    return current;
  });

  notifyDriver(
    row,
    'Driver association terminated',
    `An administrator terminated your association with ${operatorName(row.tvdeOperator)}. Reason: ${input.reason}.`,
  );
  notifyOperator(
    row,
    'Driver association terminated by an administrator',
    `An administrator terminated the association with ${personName(driverUser(row.driverProfile))}. Reason: ${input.reason}.`,
  );
  void EligibilityService.observeDriverByProfileId(row.driverProfileId, 'ASSOCIATION_CHANGE');

  return detailById(id);
};

// ---------------------------------------------------------------------------------------------
// Lists and reads
// ---------------------------------------------------------------------------------------------

const listOperatorAssociations = async (actor: AssociationActor, query: ListAssociationsQuery) => {
  const ctx = await AssociationAccess.getOperatorContext(actor);
  AssociationAccess.requirePermission(ctx, 'DRIVER_VIEW');

  const { page, limit, status, search } = query;
  const where: Prisma.DriverOperatorAssociationWhereInput = {
    tvdeOperatorId: ctx.operatorId,
    ...(status ? { status } : {}),
  };

  if (search) {
    where.OR = [
      { driverProfile: { licenseNumber: { contains: search, mode: 'insensitive' } } },
      {
        driverProfile: {
          user: {
            OR: [
              { firstName: { contains: search, mode: 'insensitive' } },
              { lastName: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
              { phone: { contains: search, mode: 'insensitive' } },
            ],
          },
        },
      },
    ];
  }

  const [total, rows] = await prisma.$transaction([
    prisma.driverOperatorAssociation.count({ where }),
    prisma.driverOperatorAssociation.findMany({
      where,
      select: associationBaseSelect,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  const requireLicenceExpiry = await loadOperatorLicenceExpiryRequired();
  return {
    items: rows.map((row) => presentAssociation(row, requireLicenceExpiry)),
    meta: buildPaginationMeta(total, page, limit),
  };
};

const getOperatorAssociation = async (actor: AssociationActor, id: string) => {
  const ctx = await AssociationAccess.getOperatorContext(actor);
  AssociationAccess.requirePermission(ctx, 'DRIVER_VIEW');
  await findForOperator(ctx, id);
  return detailById(id);
};

const listDriverAssociations = async (actor: AssociationActor, query: ListAssociationsQuery) => {
  const driver = await getDriverProfile(actor.id);
  const { page, limit, status } = query;

  const where: Prisma.DriverOperatorAssociationWhereInput = {
    driverProfileId: driver.id,
    ...(status ? { status } : {}),
  };

  const [total, rows] = await prisma.$transaction([
    prisma.driverOperatorAssociation.count({ where }),
    prisma.driverOperatorAssociation.findMany({
      where,
      select: associationBaseSelect,
      orderBy: { updatedAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  const requireLicenceExpiry = await loadOperatorLicenceExpiryRequired();
  return {
    items: rows.map((row) => presentAssociation(row, requireLicenceExpiry)),
    meta: buildPaginationMeta(total, page, limit),
  };
};

const getDriverAssociation = async (actor: AssociationActor, id: string) => {
  const driver = await getDriverProfile(actor.id);
  await findForDriver(driver.id, id);
  return detailById(id);
};

const listOperatorDrivers = async (actor: AssociationActor, query: OperatorDriversQuery) => {
  const ctx = await AssociationAccess.getOperatorContext(actor);
  AssociationAccess.requirePermission(ctx, 'DRIVER_VIEW');

  const { page, limit, search } = query;
  const and: Prisma.DriverProfileWhereInput[] = [{ user: { role: 'DRIVER', isDeleted: false } }];

  if (search) {
    and.push({
      OR: [
        { licenseNumber: { contains: search, mode: 'insensitive' } },
        {
          user: {
            OR: [
              { firstName: { contains: search, mode: 'insensitive' } },
              { lastName: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
              { phone: { contains: search, mode: 'insensitive' } },
            ],
          },
        },
      ],
    });
  }

  const where: Prisma.DriverProfileWhereInput = { AND: and };

  const [total, rows] = await prisma.$transaction([
    prisma.driverProfile.count({ where }),
    prisma.driverProfile.findMany({
      where,
      select: {
        id: true,
        licenseNumber: true,
        kycStatus: true,
        accountStatus: true,
        isAvailable: true,
        user: { select: { ...userSummarySelect, status: true } },
        operatorAssociations: {
          where: {
            status: { in: [...LIVE_ASSOCIATION_STATUSES, ...OPEN_ASSOCIATION_STATUSES] },
          },
          orderBy: { updatedAt: 'desc' },
          select: {
            id: true,
            status: true,
            tvdeOperatorId: true,
            updatedAt: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  const items = rows.map((row) => {
    const latestForOperator =
      row.operatorAssociations.find((a) => a.tvdeOperatorId === ctx.operatorId) ?? null;
    const hasLive = row.operatorAssociations.some((a) =>
      LIVE_ASSOCIATION_STATUSES.includes(a.status),
    );
    const hasOpenWithOperator = row.operatorAssociations.some(
      (a) => a.tvdeOperatorId === ctx.operatorId && OPEN_ASSOCIATION_STATUSES.includes(a.status),
    );

    return {
      id: row.id,
      licenseNumber: row.licenseNumber,
      kycStatus: row.kycStatus,
      isAvailable: row.isAvailable,
      user: row.user,
      latestAssociation: latestForOperator
        ? {
            id: latestForOperator.id,
            status: latestForOperator.status,
            updatedAt: latestForOperator.updatedAt,
          }
        : null,
      availableForInvitation: row.accountStatus === 'ACTIVE' && !hasLive && !hasOpenWithOperator,
    };
  });

  return { items, meta: buildPaginationMeta(total, page, limit) };
};

const listAvailableOperators = async (actor: AssociationActor, query: AvailableOperatorsQuery) => {
  const driver = await getDriverProfile(actor.id);
  const { page, limit, search } = query;

  const where: Prisma.TvdeOperatorWhereInput = {
    status: 'APPROVED',
    imtLicenceNumber: { not: null },
    licenceExpiresAt: { gt: new Date() },
    user: { isDeleted: false },
  };

  if (search) {
    where.OR = [
      { tradingName: { contains: search, mode: 'insensitive' } },
      { legalCompanyName: { contains: search, mode: 'insensitive' } },
      { city: { contains: search, mode: 'insensitive' } },
    ];
  }

  const [total, rows] = await prisma.$transaction([
    prisma.tvdeOperator.count({ where }),
    prisma.tvdeOperator.findMany({
      where,
      select: {
        id: true,
        tradingName: true,
        legalCompanyName: true,
        city: true,
        photoUrl: true,
        imtLicenceNumber: true,
        licenceExpiresAt: true,
      },
      orderBy: { tradingName: 'asc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  const ids = rows.map((row) => row.id);
  const relationships =
    ids.length === 0
      ? []
      : await prisma.driverOperatorAssociation.findMany({
          where: {
            driverProfileId: driver.id,
            tvdeOperatorId: { in: ids },
            status: { in: [...LIVE_ASSOCIATION_STATUSES, ...OPEN_ASSOCIATION_STATUSES] },
          },
          select: { tvdeOperatorId: true, status: true },
        });

  const items = rows.map((row) => {
    const related = relationships.filter((r) => r.tvdeOperatorId === row.id);
    const live = related.find((r) => LIVE_ASSOCIATION_STATUSES.includes(r.status));
    const open = related.find((r) => OPEN_ASSOCIATION_STATUSES.includes(r.status));

    return {
      ...row,
      relationshipStatus: live?.status ?? open?.status ?? null,
      hasOpenRequest: Boolean(open),
    };
  });

  return { items, meta: buildPaginationMeta(total, page, limit) };
};

// ---------------------------------------------------------------------------------------------
// Operator members and their permissions (owner only)
// ---------------------------------------------------------------------------------------------

const getOwnOperatorId = async (actor: AssociationActor): Promise<string> => {
  if (actor.role !== 'TVDE_OPERATOR') {
    throw new ForbiddenError('Only the Operator owner can manage Fleet Manager permissions.');
  }
  const operator = await prisma.tvdeOperator.findUnique({
    where: { userId: actor.id },
    select: { id: true },
  });
  if (!operator) throw new NotFoundError('Operator profile');
  return operator.id;
};

const listMembers = async (actor: AssociationActor) => {
  const operatorId = await getOwnOperatorId(actor);

  const members = await prisma.operatorMember.findMany({
    where: { tvdeOperatorId: operatorId },
    select: {
      id: true,
      status: true,
      permissions: true,
      invitedEmail: true,
      invitedAt: true,
      invitationExpiresAt: true,
      suspendedByAdmin: true,
      deactivatedAt: true,
      activatedAt: true,
      suspendedAt: true,
      suspensionReason: true,
      removedAt: true,
      removalReason: true,
      user: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          role: true,
          status: true,
        },
      },
    },
    orderBy: { invitedAt: 'desc' },
  });

  return { members, total: members.length };
};

const updateMemberPermissions = async (
  actor: AssociationActor,
  memberId: string,
  input: UpdateMemberPermissionsInput,
) => {
  const operatorId = await getOwnOperatorId(actor);

  const result = await prisma.$transaction(async (tx) => {
    const member = await tx.operatorMember.findFirst({
      where: { id: memberId, tvdeOperatorId: operatorId },
      select: { id: true, status: true, permissions: true },
    });
    if (!member) throw new NotFoundError('Operator member');
    if (member.status === 'REMOVED') {
      throw new BadRequestError('Permissions cannot be granted to a removed Fleet Manager.');
    }

    const updated = await tx.operatorMember.update({
      where: { id: member.id },
      data: { permissions: input.permissions },
      select: {
        id: true,
        status: true,
        permissions: true,
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            role: true,
            status: true,
          },
        },
      },
    });

    await writeOperatorAudit(tx, {
      tvdeOperatorId: operatorId,
      action: 'MEMBER_PERMISSIONS_CHANGED',
      actorId: actor.id,
      actorRole: actor.role,
      metadata: {
        memberId: member.id,
        previous: member.permissions,
        next: updated.permissions,
      },
    });

    return updated;
  });

  // Without DRIVER_VIEW the Fleet Manager must leave the live location and ride rooms at once.
  if (result.user && !result.permissions.includes('DRIVER_VIEW')) {
    disconnectUserSockets(result.user.id);
  }
  return result;
};

export const AssociationService = {
  // creation
  createInvitation,
  requestAssociation,
  // driver
  acceptInvitation,
  rejectInvitation,
  listDriverAssociations,
  getDriverAssociation,
  driverRequestTermination,
  driverConfirmTermination,
  driverDeclineTermination,
  listAvailableOperators,
  // operator
  confirmAssociation,
  rejectAssociation,
  suspendAssociation,
  reinstateAssociation,
  updateContract,
  operatorRequestTermination,
  operatorConfirmTermination,
  operatorDeclineTermination,
  listOperatorAssociations,
  getOperatorAssociation,
  listOperatorDrivers,
  // admin
  adminListAssociations,
  adminGetAssociation,
  adminSuspendAssociation,
  adminTerminateAssociation,
  // members
  listMembers,
  updateMemberPermissions,
};
