import type {
  DocumentStatus,
  DocumentVerificationStatus,
  DriverDocument,
  DriverDocumentType,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AuthService } from '../auth/auth.service';
import { SUSPENDED_DOCUMENT_STATUSES } from '../kyc/kyc.policy';
import { AppError } from '../../utils/errors';
import {
  MANDATORY_DOCUMENT_TYPES,
  REQUIRED_FILE_ROLES,
  assertValidHistory,
  isExpired,
  isPrivateRef,
  isPrivateVersion,
  requiresExpiry,
  versionsOfType,
  type DocumentVersion,
} from './driver-document.policy';
import { LEGACY_COLUMNS } from './driver-document.projection';
import { LEGACY_UNIDENTIFIED_SIDES } from './driver-document.legacy';
import { loadHistory } from './driver-document.store';
import { driverUserId } from '../driver/driver.identity';

export const FLAG_REASONS = {
  UNIDENTIFIED_SIDES: LEGACY_UNIDENTIFIED_SIDES,
  SUSPENDED_ROW:
    'Backfilled from a suspended or blocked row: the status is the one recorded before it.',
  SUSPENDED_ROW_UNKNOWN_STATUS:
    'Backfilled from a suspended or blocked row with no earlier status recorded: treated as pending.',
  APPROVED_BUT_EXPIRED: 'Approved on the legacy row, but the expiry date has passed.',
  APPROVED_WITHOUT_EXPIRY: 'Approved on the legacy row without the required expiry date.',
  REJECTED_WITH_PRIVATE_DOCUMENTS:
    'The legacy row was rejected while the driver had private documents: this file may not be the one refused.',
} as const;

export type FlagReason = keyof typeof FLAG_REASONS;

export interface BackfillRecord {
  type: DriverDocumentType;
  url: string;
  status: Extract<DocumentVerificationStatus, 'VERIFIED' | 'SUBMITTED' | 'REJECTED'>;
  isCurrent: boolean;
  expiresAt: Date | null;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  flags: FlagReason[];
}

export interface BackfillPlan {
  create: BackfillRecord[];
  empty: number;
  privateReference: number;
  alreadyBackfilled: number;
  typeHasOtherVersions: DriverDocumentType[];
}

const STATUS_BY_LEGACY = {
  APPROVED: 'VERIFIED',
  PENDING: 'SUBMITTED',
  REJECTED: 'REJECTED',
} as const;

export const planBackfill = (
  row: DriverDocument,
  history: readonly DocumentVersion[],
  now: Date,
): BackfillPlan => {
  assertValidHistory(history);

  const suspended = SUSPENDED_DOCUMENT_STATUSES.has(row.verificationStatus);
  const recorded: DocumentStatus | null = suspended
    ? row.previousVerificationStatus
    : row.verificationStatus;
  const known = recorded === 'APPROVED' || recorded === 'REJECTED' || recorded === 'PENDING';
  const base: keyof typeof STATUS_BY_LEGACY = known ? recorded : 'PENDING';
  const hasPrivate = history.some(isPrivateVersion);

  const plan: BackfillPlan = {
    create: [],
    empty: 0,
    privateReference: 0,
    alreadyBackfilled: 0,
    typeHasOtherVersions: [],
  };

  for (const type of MANDATORY_DOCUMENT_TYPES) {
    const columns = LEGACY_COLUMNS[type];
    const url = row[columns.url];
    if (!url?.trim()) {
      plan.empty += 1;
      continue;
    }
    if (isPrivateRef(url)) {
      plan.privateReference += 1;
      continue;
    }
    const versions = versionsOfType(history, type);
    if (versions.length > 0) {
      if (versions.some((record) => record.files.some((file) => file.legacyUrl === url))) {
        plan.alreadyBackfilled += 1;
      } else {
        plan.typeHasOtherVersions.push(type);
      }
      continue;
    }

    const expiresAt = columns.expiry === null ? null : row[columns.expiry];
    const flags: FlagReason[] = [];
    if (REQUIRED_FILE_ROLES[type].length > 1) flags.push('UNIDENTIFIED_SIDES');
    if (suspended) flags.push(known ? 'SUSPENDED_ROW' : 'SUSPENDED_ROW_UNKNOWN_STATUS');
    if (base === 'APPROVED') {
      if (expiresAt === null) {
        if (requiresExpiry(type)) flags.push('APPROVED_WITHOUT_EXPIRY');
      } else if (isExpired(expiresAt, now)) {
        flags.push('APPROVED_BUT_EXPIRED');
      }
    }
    if (base === 'REJECTED' && hasPrivate) flags.push('REJECTED_WITH_PRIVATE_DOCUMENTS');

    plan.create.push({
      type,
      url,
      status: STATUS_BY_LEGACY[base],
      isCurrent: base === 'APPROVED',
      expiresAt,
      // A suspension overwrites the row's review time and reason with its own.
      reviewedAt: suspended || base === 'PENDING' ? null : row.reviewedAt,
      rejectionReason: !suspended && base === 'REJECTED' ? row.rejectionReason : null,
      flags,
    });
  }
  return plan;
};

const writeRecord = (
  tx: TransactionClient,
  driverProfileId: string,
  userId: string,
  { type, url, flags, ...record }: BackfillRecord,
) =>
  tx.driverDocumentRecord.create({
    data: {
      ...record,
      driverProfileId,
      type,
      version: 1,
      uploadedById: userId,
      reconciliationRequired: flags.length > 0,
      reconciliationReason:
        flags.length > 0 ? flags.map((flag) => FLAG_REASONS[flag]).join(' ') : null,
      files: { create: { role: 'SINGLE', legacyUrl: url, uploadedById: userId } },
    },
  });

export interface BackfillResult {
  dryRun: boolean;
  rowsScanned: number;
  rowsEligible: number;
  slots: {
    empty: number;
    privateReference: number;
    alreadyBackfilled: number;
    typeHasOtherVersions: number;
  };
  recordsToCreate: number;
  recordsCreated: number;
  recordsFlagged: number;
  recordsByStatus: Record<BackfillRecord['status'], number>;
  flaggedByReason: Partial<Record<FlagReason, number>>;
  notRecorded: { driverProfileId: string; type: DriverDocumentType }[];
  failed: { driverProfileId: string; error: string }[];
}

const describeError = (err: unknown): string => {
  if (err instanceof AppError) return err.message;
  const { name, code } = err as { name?: string; code?: string };
  return [name ?? 'Error', code].filter(Boolean).join(' ');
};

export const backfillDriverDocuments = async (
  options: {
    apply?: boolean;
    now?: Date;
    batchSize?: number;
  } = {},
): Promise<BackfillResult> => {
  const { apply = false, now = new Date(), batchSize = 200 } = options;
  const result: BackfillResult = {
    dryRun: !apply,
    rowsScanned: 0,
    rowsEligible: 0,
    slots: { empty: 0, privateReference: 0, alreadyBackfilled: 0, typeHasOtherVersions: 0 },
    recordsToCreate: 0,
    recordsCreated: 0,
    recordsFlagged: 0,
    recordsByStatus: { VERIFIED: 0, SUBMITTED: 0, REJECTED: 0 },
    flaggedByReason: {},
    notRecorded: [],
    failed: [],
  };

  const backfillDriver = (driverProfileId: string, userId: string) =>
    prisma.$transaction(async (tx) => {
      if (apply) await AuthService.lockUserSessions(tx, userId);
      const row = await tx.driverDocument.findUnique({ where: { driverProfileId } });
      if (!row) return null;
      const plan = planBackfill(row, await loadHistory(tx, driverProfileId), now);
      if (apply) {
        for (const record of plan.create) await writeRecord(tx, driverProfileId, userId, record);
      }
      return plan;
    });

  let after: string | undefined;
  for (;;) {
    const rows = await prisma.driverDocument.findMany({
      where: after ? { id: { gt: after } } : {},
      orderBy: { id: 'asc' },
      take: batchSize,
      select: {
        id: true,
        driverProfileId: true,
        driverProfile: { select: { userId: true } },
      },
    });
    if (rows.length === 0) break;
    after = rows[rows.length - 1].id;

    for (const { driverProfileId, driverProfile } of rows) {
      result.rowsScanned += 1;
      let plan: BackfillPlan | null;
      try {
        plan = await backfillDriver(driverProfileId, driverUserId(driverProfile));
      } catch (err) {
        result.failed.push({ driverProfileId, error: describeError(err) });
        continue;
      }
      if (!plan) continue;

      result.slots.empty += plan.empty;
      result.slots.privateReference += plan.privateReference;
      result.slots.alreadyBackfilled += plan.alreadyBackfilled;
      result.slots.typeHasOtherVersions += plan.typeHasOtherVersions.length;
      result.notRecorded.push(
        ...plan.typeHasOtherVersions.map((type) => ({ driverProfileId, type })),
      );
      if (plan.create.length > 0) result.rowsEligible += 1;
      result.recordsToCreate += plan.create.length;
      if (apply) result.recordsCreated += plan.create.length;
      for (const record of plan.create) {
        result.recordsByStatus[record.status] += 1;
        if (record.flags.length > 0) result.recordsFlagged += 1;
        for (const flag of record.flags) {
          result.flaggedByReason[flag] = (result.flaggedByReason[flag] ?? 0) + 1;
        }
      }
    }
  }

  return result;
};
