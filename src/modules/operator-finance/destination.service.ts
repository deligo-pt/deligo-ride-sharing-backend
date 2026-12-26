import type {
  OperatorDestinationStatus,
  OperatorSettlementDestination,
  Prisma,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { decryptValue, encryptValue, hashValue } from '../../utils/data-protection';
import type { FinanceActor } from '../earning/earning.state';
import type { AccountDetails } from '../payout/payout.destination.service';
import {
  DESTINATION_TRANSITIONS,
  OPEN_SETTLEMENT_STATUSES,
  OPERATOR_FINANCE_CURRENCY,
  SUBJECT,
} from './operator-finance.constant';
import { OperatorFinanceErrors } from './operator-finance.errors';
import { notifyOperator } from '../earning/earning.notification';
import { lockOperatorPayable, recordHistory } from './operator-finance.state';
import type { DestinationBody, DestinationPatchBody } from './operator-finance.validation';

/**
 * Where an Operator is settled (§15). Bank details are stored encrypted and shown masked. Changing
 * them needs a new verification, and is refused while a settlement is using them.
 */

export const readAccount = (destination: OperatorSettlementDestination): AccountDetails =>
  JSON.parse(decryptValue(destination.encryptedAccountDetails)) as AccountDetails;

export const presentDestination = (
  destination: OperatorSettlementDestination,
): Record<string, unknown> => ({
  id: destination.id,
  destinationType: destination.destinationType,
  accountHolderName: destination.accountHolderName,
  legalEntityName: destination.legalEntityName,
  bankName: destination.bankName,
  maskedAccountDetails: destination.maskedAccountDetails,
  currency: destination.currency,
  verificationStatus: destination.verificationStatus,
  verifiedAt: destination.verifiedAt,
  statusReason: destination.statusReason,
  isDefault: destination.isDefault,
  createdAt: destination.createdAt,
  updatedAt: destination.updatedAt,
});

/** Bound to the settlement: the transfer is refused when the account is no longer this one. */
export const destinationSnapshot = (
  destination: OperatorSettlementDestination,
): Prisma.InputJsonObject => ({
  destinationId: destination.id,
  destinationType: destination.destinationType,
  accountHolderName: destination.accountHolderName,
  legalEntityName: destination.legalEntityName,
  bankName: destination.bankName,
  maskedAccountDetails: destination.maskedAccountDetails,
  accountFingerprint: destination.accountFingerprint,
});

const ACTIVE_STATUSES: OperatorDestinationStatus[] = [
  'PENDING_VERIFICATION',
  'VERIFIED',
  'SUSPENDED',
];

const accountFields = (
  dto: Required<Pick<DestinationBody, 'iban'>> & { bic?: string | null },
): Pick<
  OperatorSettlementDestination,
  'encryptedAccountDetails' | 'maskedAccountDetails' | 'accountFingerprint'
> => ({
  encryptedAccountDetails: encryptValue(
    JSON.stringify({ iban: dto.iban, bic: dto.bic ?? null } satisfies AccountDetails),
  ),
  maskedAccountDetails: `${dto.iban.slice(0, 2)}** **** ${dto.iban.slice(-4)}`,
  accountFingerprint: hashValue(`operator-settlement-account:${dto.iban}`),
});

const assertNotDuplicate = async (
  tx: TransactionClient,
  operatorId: string,
  accountFingerprint: string,
  exceptId?: string,
): Promise<void> => {
  const known = await tx.operatorSettlementDestination.count({
    where: {
      operatorId,
      accountFingerprint,
      verificationStatus: { in: ACTIVE_STATUSES },
      ...(exceptId && { id: { not: exceptId } }),
    },
  });
  if (known > 0) throw OperatorFinanceErrors.destinationDuplicate();
};

const update = async (
  tx: TransactionClient,
  destination: OperatorSettlementDestination,
  action: string,
  actor: FinanceActor,
  reason: string | null,
  data: Prisma.OperatorSettlementDestinationUncheckedUpdateInput & {
    verificationStatus?: OperatorDestinationStatus;
  },
): Promise<OperatorSettlementDestination> => {
  const from = destination.verificationStatus;
  const to = data.verificationStatus ?? from;
  if (to !== from && !DESTINATION_TRANSITIONS[from].includes(to)) {
    throw OperatorFinanceErrors.destinationTransition(from, to);
  }
  const updated = await tx.operatorSettlementDestination.update({
    where: { id: destination.id },
    data: { ...data, ...(actor.userId && { updatedBy: actor.userId }) },
  });
  await recordHistory(tx, {
    operatorId: destination.operatorId,
    subjectType: SUBJECT.DESTINATION,
    subjectId: destination.id,
    action,
    previousStatus: from,
    newStatus: to,
    actor,
    reason,
    metadata: {
      account: updated.maskedAccountDetails,
      ...(updated.accountFingerprint !== destination.accountFingerprint && {
        previousAccount: destination.maskedAccountDetails,
      }),
    },
  });
  return updated;
};

const makeDefault = async (
  tx: TransactionClient,
  destination: OperatorSettlementDestination,
  actor: FinanceActor,
): Promise<OperatorSettlementDestination> => {
  if (destination.verificationStatus !== 'VERIFIED') {
    throw OperatorFinanceErrors.destinationNotVerified(destination.verificationStatus);
  }
  if (destination.isDefault) return destination;
  await tx.operatorSettlementDestination.updateMany({
    where: { operatorId: destination.operatorId, isDefault: true },
    data: { isDefault: false },
  });
  return update(tx, destination, 'MADE_DEFAULT', actor, null, { isDefault: true });
};

const audit = (
  tx: TransactionClient,
  actor: FinanceActor,
  destination: OperatorSettlementDestination,
  action: string,
): Promise<unknown> =>
  tx.auditLog.create({
    data: {
      actorId: actor.userId,
      actorRole: 'TVDE_OPERATOR',
      action: `OPERATOR_SETTLEMENT_DESTINATION_${action}`,
      resourceType: SUBJECT.DESTINATION,
      resourceId: destination.id,
      after: {
        verificationStatus: destination.verificationStatus,
        account: destination.maskedAccountDetails,
        isDefault: destination.isDefault,
      },
    },
  });

const list = async (operatorId: string): Promise<Record<string, unknown>[]> =>
  (
    await prisma.operatorSettlementDestination.findMany({
      where: { operatorId, verificationStatus: { not: 'DEACTIVATED' } },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    })
  ).map(presentDestination);

const create = async (
  operatorId: string,
  actor: FinanceActor,
  dto: DestinationBody,
): Promise<OperatorSettlementDestination> =>
  prisma.$transaction(async (tx) => {
    await lockOperatorPayable(tx, operatorId);
    const account = accountFields(dto);
    await assertNotDuplicate(tx, operatorId, account.accountFingerprint);
    const destination = await tx.operatorSettlementDestination.create({
      data: {
        operatorId,
        accountHolderName: dto.accountHolderName,
        legalEntityName: dto.legalEntityName ?? null,
        bankName: dto.bankName ?? null,
        ...account,
        currency: OPERATOR_FINANCE_CURRENCY,
        createdBy: actor.userId!,
        updatedBy: actor.userId!,
      },
    });
    await recordHistory(tx, {
      operatorId,
      subjectType: SUBJECT.DESTINATION,
      subjectId: destination.id,
      action: 'CREATED',
      newStatus: destination.verificationStatus,
      actor,
      metadata: { account: destination.maskedAccountDetails },
    });
    await audit(tx, actor, destination, 'CREATED');
    return destination;
  });

const assertUnused = async (tx: TransactionClient, destinationId: string): Promise<void> => {
  const open = await tx.operatorSettlement.count({
    where: {
      payoutDestinationId: destinationId,
      settlementStatus: { in: OPEN_SETTLEMENT_STATUSES },
    },
  });
  if (open > 0) throw OperatorFinanceErrors.destinationInUse();
};

const patch = async (
  operatorId: string,
  actor: FinanceActor,
  destinationId: string,
  dto: DestinationPatchBody,
): Promise<OperatorSettlementDestination> =>
  prisma.$transaction(async (tx) => {
    await lockOperatorPayable(tx, operatorId);
    const destination = await tx.operatorSettlementDestination.findFirst({
      where: { id: destinationId, operatorId, verificationStatus: { not: 'DEACTIVATED' } },
    });
    if (!destination) throw OperatorFinanceErrors.destinationNotFound();

    if (dto.isDefault) {
      const updated = await makeDefault(tx, destination, actor);
      await audit(tx, actor, updated, 'MADE_DEFAULT');
      return updated;
    }
    await assertUnused(tx, destinationId);
    if (dto.verificationStatus) {
      const updated = await update(tx, destination, 'DEACTIVATED', actor, null, {
        verificationStatus: 'DEACTIVATED',
        isDefault: false,
      });
      await audit(tx, actor, updated, 'DEACTIVATED');
      return updated;
    }
    const current = readAccount(destination);
    const account = accountFields({
      iban: dto.iban ?? current.iban,
      bic: dto.bic ?? (dto.iban ? null : current.bic),
    });
    await assertNotDuplicate(tx, operatorId, account.accountFingerprint, destinationId);
    const updated = await update(tx, destination, 'DETAILS_CHANGED', actor, null, {
      ...(dto.accountHolderName && { accountHolderName: dto.accountHolderName }),
      ...(dto.legalEntityName && { legalEntityName: dto.legalEntityName }),
      ...(dto.bankName && { bankName: dto.bankName }),
      ...account,
      providerAccountReference: null,
      verificationStatus: 'PENDING_VERIFICATION',
      verifiedAt: null,
      statusReason: null,
      isDefault: false,
    });
    await audit(tx, actor, updated, 'DETAILS_CHANGED');
    return updated;
  });

export type DestinationDecision = 'VERIFIED' | 'REJECTED' | 'SUSPENDED';

/** The first verified destination becomes the default; one that stops being verified never is. */
const decide = async (
  tx: TransactionClient,
  destinationId: string,
  to: DestinationDecision,
  actor: FinanceActor,
  reason: string,
): Promise<{ before: OperatorSettlementDestination; after: OperatorSettlementDestination }> => {
  const seen = await tx.operatorSettlementDestination.findUnique({
    where: { id: destinationId },
    select: { operatorId: true },
  });
  if (!seen) throw OperatorFinanceErrors.destinationNotFound();
  await lockOperatorPayable(tx, seen.operatorId);
  const before = await tx.operatorSettlementDestination.findUniqueOrThrow({
    where: { id: destinationId },
  });
  if (before.verificationStatus === to) {
    throw OperatorFinanceErrors.destinationTransition(before.verificationStatus, to);
  }
  let after = await update(tx, before, to, actor, reason, {
    verificationStatus: to,
    statusReason: reason,
    ...(to === 'VERIFIED' ? { verifiedAt: new Date() } : { isDefault: false }),
  });
  if (to === 'VERIFIED') {
    const defaults = await tx.operatorSettlementDestination.count({
      where: { operatorId: seen.operatorId, isDefault: true },
    });
    if (defaults === 0) after = await makeDefault(tx, after, actor);
  }
  return { before, after };
};

const DECISION_TEXT: Record<DestinationDecision, string> = {
  VERIFIED: 'was verified',
  REJECTED: 'was not accepted',
  SUSPENDED: 'cannot receive settlements for now',
};

const notifyDecision = (destination: OperatorSettlementDestination): void =>
  notifyOperator(
    destination.operatorId,
    'OPERATOR_SETTLEMENT_VIEW',
    'Settlement destination updated',
    `A settlement account ${DECISION_TEXT[destination.verificationStatus as DestinationDecision]}.`,
    { destinationId: destination.id, verificationStatus: destination.verificationStatus },
  );

/** The verified default destination, which every new settlement uses. */
const requireDefault = async (
  tx: TransactionClient,
  operatorId: string,
): Promise<OperatorSettlementDestination> => {
  const destination = await tx.operatorSettlementDestination.findFirst({
    where: { operatorId, verificationStatus: { not: 'DEACTIVATED' } },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
  });
  if (!destination) throw OperatorFinanceErrors.destinationRequired();
  if (destination.verificationStatus !== 'VERIFIED' || !destination.isDefault) {
    throw OperatorFinanceErrors.destinationNotVerified(destination.verificationStatus);
  }
  return destination;
};

export const OperatorDestinationService = {
  list,
  create,
  patch,
  decide,
  notifyDecision,
  requireDefault,
};
