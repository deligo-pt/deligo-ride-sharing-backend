import type {
  DriverPayoutDestination,
  DriverPayoutDestinationStatus,
  Prisma,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { buildPaginationMeta } from '../../types/api.types';
import { decryptValue, encryptValue, hashValue } from '../../utils/data-protection';
import type { TMeta } from '../../utils/sendResponse';
import { AdminAuditService } from '../admin/admin-audit.service';
import type { FinanceAdmin } from '../earning/earning.approval';
import { EARNING_CURRENCY } from '../earning/earning.constant';
import { notifyDriver } from '../earning/earning.notification';
import { lockDriverPayable, type FinanceActor } from '../earning/earning.state';
import { OPEN_PAYOUT_STATUSES } from './payout.constant';
import { PayoutErrors } from './payout.errors';
import type { DestinationBody, DestinationListQuery } from './payout.validation';

/**
 * Where a Driver is paid (§13). Bank details are encrypted and cannot be edited: another account is
 * another destination, verified again, so old payouts keep pointing at the account they used.
 */

const TRANSITIONS: Record<DriverPayoutDestinationStatus, readonly DriverPayoutDestinationStatus[]> =
  {
    PENDING_VERIFICATION: ['VERIFIED', 'REJECTED', 'DEACTIVATED'],
    VERIFIED: ['SUSPENDED', 'DEACTIVATED'],
    SUSPENDED: ['VERIFIED', 'REJECTED', 'DEACTIVATED'],
    REJECTED: ['DEACTIVATED'],
    DEACTIVATED: [],
  };

export interface AccountDetails {
  iban: string;
  bic: string | null;
}

export const readAccountDetails = (destination: DriverPayoutDestination): AccountDetails =>
  JSON.parse(decryptValue(destination.encryptedAccountDetails)) as AccountDetails;

/** What a payout keeps and what every response shows. */
export const maskedDestination = (
  destination: DriverPayoutDestination,
): {
  destinationType: string;
  bankName: string | null;
  maskedAccount: string;
  currency: string;
} => ({
  destinationType: destination.destinationType,
  bankName: destination.bankName,
  maskedAccount: `${destination.countryCode}** **** ${destination.accountLast4}`,
  currency: destination.currency,
});

const present = (destination: DriverPayoutDestination): Record<string, unknown> => ({
  id: destination.id,
  ...maskedDestination(destination),
  accountHolderName: destination.accountHolderName,
  verificationStatus: destination.verificationStatus,
  verifiedAt: destination.verifiedAt,
  statusReason: destination.statusReason,
  isDefault: destination.isDefault,
  createdAt: destination.createdAt,
});

const changeStatus = async (
  tx: TransactionClient,
  destination: DriverPayoutDestination,
  to: DriverPayoutDestinationStatus,
  actor: FinanceActor,
  reason: string | null,
  data: Prisma.DriverPayoutDestinationUncheckedUpdateInput = {},
): Promise<DriverPayoutDestination> => {
  if (!TRANSITIONS[destination.verificationStatus].includes(to)) {
    throw PayoutErrors.destinationTransition(destination.verificationStatus, to);
  }
  await tx.driverPayoutDestinationHistory.create({
    data: {
      destinationId: destination.id,
      action: to,
      previousStatus: destination.verificationStatus,
      newStatus: to,
      actorId: actor.userId,
      actorRole: actor.role,
      reason,
    },
  });
  return tx.driverPayoutDestination.update({
    where: { id: destination.id },
    data: { ...data, verificationStatus: to, statusReason: reason },
  });
};

const own = async (
  tx: TransactionClient,
  driverId: string,
  destinationId: string,
): Promise<DriverPayoutDestination> => {
  await lockDriverPayable(tx, driverId);
  const destination = await tx.driverPayoutDestination.findFirst({
    where: { id: destinationId, driverId, verificationStatus: { not: 'DEACTIVATED' } },
  });
  if (!destination) throw PayoutErrors.destinationNotFound();
  return destination;
};

const makeDefault = async (
  tx: TransactionClient,
  destination: DriverPayoutDestination,
  actor: FinanceActor,
): Promise<DriverPayoutDestination> => {
  if (destination.isDefault) return destination;
  await tx.driverPayoutDestination.updateMany({
    where: { driverId: destination.driverId, isDefault: true, id: { not: destination.id } },
    data: { isDefault: false },
  });
  await tx.driverPayoutDestinationHistory.create({
    data: {
      destinationId: destination.id,
      action: 'MADE_DEFAULT',
      previousStatus: destination.verificationStatus,
      newStatus: destination.verificationStatus,
      actorId: actor.userId,
      actorRole: actor.role,
    },
  });
  return tx.driverPayoutDestination.update({
    where: { id: destination.id },
    data: { isDefault: true },
  });
};

const listOwn = async (driverId: string): Promise<Record<string, unknown>[]> =>
  (
    await prisma.driverPayoutDestination.findMany({
      where: { driverId, verificationStatus: { not: 'DEACTIVATED' } },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    })
  ).map(present);

const create = async (
  driverId: string,
  userId: string,
  dto: DestinationBody,
): Promise<Record<string, unknown>> =>
  prisma.$transaction(async (tx) => {
    await lockDriverPayable(tx, driverId);
    const accountFingerprint = hashValue(`payout-account:${dto.iban}`);
    const known = await tx.driverPayoutDestination.findFirst({
      where: {
        driverId,
        accountFingerprint,
        verificationStatus: { notIn: ['DEACTIVATED', 'REJECTED'] },
      },
      select: { id: true },
    });
    if (known) throw PayoutErrors.destinationDuplicate();
    const details: AccountDetails = { iban: dto.iban, bic: dto.bic ?? null };
    const destination = await tx.driverPayoutDestination.create({
      data: {
        driverId,
        destinationType: 'BANK_TRANSFER',
        accountHolderName: dto.accountHolderName,
        bankName: dto.bankName ?? null,
        encryptedAccountDetails: encryptValue(JSON.stringify(details)),
        accountLast4: dto.iban.slice(-4),
        countryCode: dto.iban.slice(0, 2),
        accountFingerprint,
        currency: EARNING_CURRENCY,
      },
    });
    await tx.driverPayoutDestinationHistory.create({
      data: {
        destinationId: destination.id,
        action: 'CREATED',
        newStatus: 'PENDING_VERIFICATION',
        actorId: userId,
        actorRole: 'DRIVER',
      },
    });
    return present(destination);
  });

const setDefault = async (
  driverId: string,
  userId: string,
  destinationId: string,
): Promise<Record<string, unknown>> =>
  prisma.$transaction(async (tx) => {
    const destination = await own(tx, driverId, destinationId);
    if (destination.verificationStatus !== 'VERIFIED') {
      throw PayoutErrors.destinationNotVerified(destination.verificationStatus);
    }
    return present(await makeDefault(tx, destination, { userId, role: 'DRIVER' }));
  });

const deactivate = async (
  driverId: string,
  userId: string,
  destinationId: string,
): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    const destination = await own(tx, driverId, destinationId);
    const inUse = await tx.driverPayout.count({
      where: { payoutDestinationId: destinationId, payoutStatus: { in: OPEN_PAYOUT_STATUSES } },
    });
    if (inUse > 0) throw PayoutErrors.destinationInUse();
    await changeStatus(tx, destination, 'DEACTIVATED', { userId, role: 'DRIVER' }, null, {
      isDefault: false,
      deactivatedAt: new Date(),
    });
  });
};

const list = async (
  query: DestinationListQuery,
): Promise<{ destinations: Record<string, unknown>[]; meta: TMeta }> => {
  const where: Prisma.DriverPayoutDestinationWhereInput = {
    ...(query.status && { verificationStatus: query.status }),
    ...(query.driverId && { driverId: query.driverId }),
  };
  const [rows, total] = await Promise.all([
    prisma.driverPayoutDestination.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.driverPayoutDestination.count({ where }),
  ]);
  return {
    destinations: rows.map((row) => ({ ...present(row), driverId: row.driverId })),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const detail = async (destinationId: string): Promise<Record<string, unknown>> => {
  const destination = await prisma.driverPayoutDestination.findUnique({
    where: { id: destinationId },
    include: { history: { orderBy: { createdAt: 'asc' } } },
  });
  if (!destination) throw PayoutErrors.destinationNotFound();
  return { ...present(destination), driverId: destination.driverId, history: destination.history };
};

const DECISIONS = {
  VERIFIED: { action: 'VERIFY', title: 'Payout account verified', text: 'can now receive payouts' },
  REJECTED: { action: 'REJECT', title: 'Payout account rejected', text: 'was not accepted' },
  SUSPENDED: {
    action: 'STATUS_CHANGE',
    title: 'Payout account suspended',
    text: 'cannot receive payouts for now',
  },
} as const;

/** The first verified destination becomes the default; one that stops being verified never is. */
const decide = async (
  admin: FinanceAdmin,
  destinationId: string,
  to: keyof typeof DECISIONS,
  reason: string,
): Promise<Record<string, unknown>> => {
  const updated = await prisma.$transaction(async (tx) => {
    const seen = await tx.driverPayoutDestination.findUnique({
      where: { id: destinationId },
      select: { driverId: true, driver: { select: { userId: true } } },
    });
    if (!seen) throw PayoutErrors.destinationNotFound();
    await lockDriverPayable(tx, seen.driverId);
    const destination = await tx.driverPayoutDestination.findUniqueOrThrow({
      where: { id: destinationId },
    });
    let changed = await changeStatus(
      tx,
      destination,
      to,
      admin,
      reason,
      to === 'VERIFIED'
        ? { verifiedAt: new Date(), verifiedById: admin.userId }
        : { isDefault: false },
    );
    if (to === 'VERIFIED') {
      const hasDefault = await tx.driverPayoutDestination.count({
        where: { driverId: seen.driverId, isDefault: true },
      });
      if (hasDefault === 0) changed = await makeDefault(tx, changed, admin);
    }
    await AdminAuditService.record(tx, {
      actor: { type: admin.role, userId: admin.userId, sessionId: admin.sessionId ?? null },
      module: 'payout',
      eventType: `payout.destination.${to.toLowerCase()}`,
      action: DECISIONS[to].action,
      resourceType: 'DRIVER_PAYOUT_DESTINATION',
      resourceId: destinationId,
      targetUserId: seen.driver.userId,
      permissionCode: 'admin:payout-destination:verify',
      stepUp: admin.stepUp ?? null,
      reason,
      changedFields: ['verificationStatus'],
      before: { verificationStatus: destination.verificationStatus },
      after: { verificationStatus: to },
      requestId: admin.requestId ?? null,
    });
    return changed;
  });
  const { title, text } = DECISIONS[to];
  notifyDriver(updated.driverId, title, `Your account ending in ${updated.accountLast4} ${text}.`, {
    destinationId,
    verificationStatus: to,
  });
  return present(updated);
};

export const PayoutDestinationService = {
  listOwn,
  create,
  setDefault,
  deactivate,
  list,
  detail,
  decide,
};
