/**
 * Read views of a driver's document versions. A storage key is never returned and no link is signed
 * here: a private file is named by its id and the path that issues a link when it is opened. A
 * legacy file has no private copy, so its stored URL is returned.
 */
import type { DriverDocumentType, Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { NotFoundError } from '../../utils/errors';
import { MANDATORY_DOCUMENT_TYPES, isAwaitingReview, isExpired } from './driver-document.policy';
import type { DriverRecordsQuery, HistoryQuery } from './driver-document.validation';
import { QUALIFICATION_DOCUMENT_TYPES } from './driver-document.qualification';

export const recordSelect = {
  id: true,
  driverProfileId: true,
  type: true,
  version: true,
  status: true,
  isCurrent: true,
  documentNumber: true,
  issuedAt: true,
  expiresAt: true,
  submittedAt: true,
  createdAt: true,
  uploadedById: true,
  reviewedById: true,
  reviewedAt: true,
  rejectionReason: true,
  reconciliationRequired: true,
  reconciliationReason: true,
  files: {
    select: {
      id: true,
      role: true,
      mimeType: true,
      sizeBytes: true,
      storageKey: true,
      legacyUrl: true,
    },
    orderBy: { role: 'asc' },
  },
} as const satisfies Prisma.DriverDocumentRecordSelect;

type RecordRow = Prisma.DriverDocumentRecordGetPayload<{ select: typeof recordSelect }>;

const presentFile = ({ storageKey, legacyUrl, ...file }: RecordRow['files'][number]) => ({
  ...file,
  storage: storageKey ? ('PRIVATE' as const) : ('LEGACY' as const),
  legacyUrl,
  downloadPath: storageKey ? `/api/v1/driver-documents/files/${file.id}/download-url` : null,
});

/** What the driver sees: no reviewer, uploader or reconciliation notes. */
export const presentForDriver = (record: RecordRow, now: Date) => ({
  id: record.id,
  type: record.type,
  version: record.version,
  status: record.status,
  isCurrent: record.isCurrent,
  isExpired: isExpired(record.expiresAt, now),
  /** Accepted in a KYC review of the whole set, without being verified on its own. */
  acceptedInReview: isAwaitingReview(record.status) && record.reviewedAt !== null,
  documentNumber: record.documentNumber,
  issuedAt: record.issuedAt,
  expiresAt: record.expiresAt,
  submittedAt: record.submittedAt,
  createdAt: record.createdAt,
  reviewedAt: record.reviewedAt,
  rejectionReason: record.rejectionReason,
  files: record.files.map(presentFile),
});

export const presentForAdmin = (record: RecordRow, now: Date) => ({
  ...presentForDriver(record, now),
  driverProfileId: record.driverProfileId,
  uploadedById: record.uploadedById,
  reviewedById: record.reviewedById,
  reconciliationRequired: record.reconciliationRequired,
  reconciliationReason: record.reconciliationReason,
});

const ownProfileId = async (userId: string): Promise<string> => {
  const profile = await prisma.driverProfile.findUnique({
    where: { userId },
    select: { id: true, isDeleted: true },
  });
  if (!profile || profile.isDeleted) throw new NotFoundError('Driver profile');
  return profile.id;
};

/** By type, then oldest version first. */
const findPage = async (
  where: Prisma.DriverDocumentRecordWhereInput,
  { page, limit }: { page: number; limit: number },
) => {
  const [total, rows] = await prisma.$transaction([
    prisma.driverDocumentRecord.count({ where }),
    prisma.driverDocumentRecord.findMany({
      where,
      select: recordSelect,
      orderBy: [{ type: 'asc' }, { version: 'asc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  const totalPages = Math.ceil(total / limit) || 1;
  return { rows, meta: { page, limit, total, totalPages, totalPage: totalPages } };
};

/** Each document type: the version in force, and a newer one if there is one. */
const getMyDocuments = async (userId: string) => {
  const driverProfileId = await ownProfileId(userId);
  const records = await prisma.driverDocumentRecord.findMany({
    where: { driverProfileId },
    select: recordSelect,
    orderBy: { version: 'asc' },
  });
  const now = new Date();

  const summarise = (type: DriverDocumentType) => {
    const versions = records.filter((record) => record.type === type);
    const current = versions.find((record) => record.isCurrent);
    const latest = versions.at(-1);
    const newer = latest && (!current || latest.version > current.version) ? latest : null;
    return {
      type,
      currentRecord: current ? presentForDriver(current, now) : null,
      latestRecord: newer ? presentForDriver(newer, now) : null,
    };
  };

  return {
    /** The KYC documents. */
    documents: MANDATORY_DOCUMENT_TYPES.map(summarise),
    /** Certificates needed for ride eligibility, outside KYC onboarding. */
    qualifications: QUALIFICATION_DOCUMENT_TYPES.map(summarise),
  };
};

const getMyHistory = async (userId: string, { type, ...paging }: HistoryQuery) => {
  const driverProfileId = await ownProfileId(userId);
  const { rows, meta } = await findPage({ driverProfileId, type }, paging);
  const now = new Date();
  return { items: rows.map((record) => presentForDriver(record, now)), meta };
};

const getDriverRecords = async (
  driverProfileId: string,
  { type, reconciliationRequired, ...paging }: DriverRecordsQuery,
) => {
  const profile = await prisma.driverProfile.findUnique({
    where: { id: driverProfileId },
    select: { userId: true, isDeleted: true },
  });
  if (!profile || profile.isDeleted) throw new NotFoundError('Driver profile');

  const { rows, meta } = await findPage({ driverProfileId, type, reconciliationRequired }, paging);
  const now = new Date();
  return {
    driverProfileId,
    userId: profile.userId,
    items: rows.map((record) => presentForAdmin(record, now)),
    meta,
  };
};

export const DriverDocumentQueryService = {
  getMyDocuments,
  getMyHistory,
  getDriverRecords,
};
