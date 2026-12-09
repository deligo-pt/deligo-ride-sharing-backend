/**
 * Part 11, Step 5.3: read-only expiry source readers.
 *
 * Three readers, one per approved source. Each takes a Prisma client and an injected `now`, runs
 * ONE query per page, and returns normalized candidates (see expiry-reminder.candidate.ts). They
 * only SELECT: no ledger rows, no recipients, no notifications, no status changes, and no call to
 * EligibilityService.
 *
 *   readDriverLicenceCandidates      DriverDocument.drivingLicenseExpiresAt
 *   readOperatorDocumentCandidates   TvdeOperatorDocument.expiresAt (five allow-listed types)
 *   readOperatorLicenceCandidates    TvdeOperator.licenceExpiresAt (the IMT licence)
 *
 * Date filtering. The expiry columns are TIMESTAMP(3) WITHOUT TIME ZONE holding UTC. A row can have
 * a reminder exactly when the Lisbon date of its expiry is today..today+30, i.e. when the instant
 * lies in [start of Lisbon today, start of Lisbon today+31). That is a plain range on the column
 * (no function wraps it, so the existing indexes apply); the exact Lisbon date, days remaining and
 * milestone are then computed by the Step 5.1 utilities. The filter is exact, so nothing is
 * dropped or added by the application-side step, which only builds the candidate.
 *
 * Paging. Keyset pagination on (expiry, id), ascending: stable under concurrent inserts, no
 * OFFSET, and rows with the same expiry are ordered by id so none is skipped or repeated. Pass the
 * previous page's `nextCursor` to continue; `null` means the last page.
 */
import type { OperatorDocumentType, Prisma } from '@prisma/client';
import type { ExpiryReminderDocumentKind } from '@prisma/client';
import {
  ONBOARDING_DOCUMENT_EXPIRY_FIELDS,
  ONBOARDING_DOCUMENT_FIELDS,
} from '../operator/operator.constant';
import { buildExpiryCandidate, type ExpiryCandidate } from './expiry-reminder.candidate';
import { getReminderExpiryWindow } from './expiry-reminder.date';

type FindMany<Args, Row> = { findMany(args: Args): PromiseLike<Row[]> };

/**
 * The only calls the readers make: three `findMany`s. A structural type rather than
 * `Pick<PrismaClient, ...>` so the app's extended client, a plain client and a transaction client
 * are all accepted.
 */
export interface ExpirySourceDb {
  driverDocument: FindMany<
    {
      where: Prisma.DriverDocumentWhereInput;
      select: { id: true; driverProfileId: true; drivingLicenseExpiresAt: true };
      orderBy: Prisma.DriverDocumentOrderByWithRelationInput[];
      take: number;
    },
    { id: string; driverProfileId: string; drivingLicenseExpiresAt: Date | null }
  >;
  tvdeOperatorDocument: FindMany<
    {
      where: Prisma.TvdeOperatorDocumentWhereInput;
      select: { id: true; operatorId: true; type: true; expiresAt: true };
      orderBy: Prisma.TvdeOperatorDocumentOrderByWithRelationInput[];
      take: number;
    },
    { id: string; operatorId: string; type: OperatorDocumentType; expiresAt: Date | null }
  >;
  tvdeOperator: FindMany<
    {
      where: Prisma.TvdeOperatorWhereInput;
      select: { id: true; licenceExpiresAt: true };
      orderBy: Prisma.TvdeOperatorOrderByWithRelationInput[];
      take: number;
    },
    { id: string; licenceExpiresAt: Date | null }
  >;
}

/**
 * Operator onboarding documents that may carry an expiry, derived from the single source of truth
 * (`ONBOARDING_DOCUMENT_EXPIRY_FIELDS`) rather than listed again. The IMT licence certificate is
 * absent from it on purpose and is therefore never read from a document row.
 */
export const OPERATOR_DOCUMENT_REMINDER_TYPES: readonly OperatorDocumentType[] = Object.freeze(
  (
    Object.keys(ONBOARDING_DOCUMENT_EXPIRY_FIELDS) as Array<
      keyof typeof ONBOARDING_DOCUMENT_EXPIRY_FIELDS
    >
  ).map((field) => ONBOARDING_DOCUMENT_FIELDS[field]),
);

/** Document type -> reminder document kind. Exhaustive over the allow-list, checked by the compiler. */
const OPERATOR_DOCUMENT_KIND: Record<
  (typeof ONBOARDING_DOCUMENT_FIELDS)[keyof typeof ONBOARDING_DOCUMENT_EXPIRY_FIELDS],
  ExpiryReminderDocumentKind
> = {
  REPRESENTATIVE_ID_FRONT: 'REPRESENTATIVE_ID_FRONT',
  REPRESENTATIVE_ID_BACK: 'REPRESENTATIVE_ID_BACK',
  PROOF_OF_REGISTERED_ADDRESS: 'PROOF_OF_REGISTERED_ADDRESS',
  COMPANY_REGISTRATION_CERTIFICATE: 'COMPANY_REGISTRATION_CERTIFICATE',
  IBAN_PROOF: 'IBAN_PROOF',
};

// Defensive, load-time: the allow-list must be exactly the five approved types and never IMT.
if (
  OPERATOR_DOCUMENT_REMINDER_TYPES.length !== Object.keys(OPERATOR_DOCUMENT_KIND).length ||
  OPERATOR_DOCUMENT_REMINDER_TYPES.some((type) => !(type in OPERATOR_DOCUMENT_KIND)) ||
  (OPERATOR_DOCUMENT_REMINDER_TYPES as readonly string[]).includes('IMT_LICENCE_CERTIFICATE')
) {
  throw new Error('Operator document reminder allow-list is out of sync with its kind map');
}

/**
 * An account that may be reminded: ACTIVE and not soft-deleted. Deliberately stricter than the
 * sign-in policy (`getAccountBlock`), which also lets an unfinished onboarding account in.
 */
const ACTIVE_ACCOUNT = { status: 'ACTIVE', isDeleted: false } as const;

export const DEFAULT_EXPIRY_PAGE_SIZE = 500;
export const MAX_EXPIRY_PAGE_SIZE = 1000;

/** Position of the last row read: the expiry instant and the row id (the tie-breaker). */
export interface ExpiryReaderCursor {
  expiresAt: Date;
  id: string;
}

export interface ReadExpiryCandidatesOptions {
  /** The evaluation instant; the readers never read the system clock. */
  now: Date;
  /** `nextCursor` of the previous page; omit for the first page. */
  cursor?: ExpiryReaderCursor | null;
  /** 1..1000, default 500. */
  pageSize?: number;
  /**
   * Restrict to one source owner (DriverProfile.id for Driver documents, TvdeOperator.id for the
   * Operator sources). Delivery-time revalidation uses it so that it applies exactly the rules of
   * the scan; omit it to scan everything.
   */
  ownerId?: string;
}

export interface ExpiryCandidatePage {
  /** In ascending (expiryInstant, row id) order. */
  candidates: ExpiryCandidate[];
  /** Pass to the next call, or null when there are no more rows. */
  nextCursor: ExpiryReaderCursor | null;
}

const resolvePageSize = (pageSize: number | undefined): number => {
  const size = pageSize ?? DEFAULT_EXPIRY_PAGE_SIZE;
  if (!Number.isInteger(size) || size < 1 || size > MAX_EXPIRY_PAGE_SIZE) {
    throw new RangeError(`pageSize must be an integer from 1 to ${MAX_EXPIRY_PAGE_SIZE}`);
  }
  return size;
};

interface SourceRow {
  /** Row id: the tie-breaker of the keyset order. */
  id: string;
  expiresAt: Date;
}

/** Turns `pageSize + 1` fetched rows into a page: the extra row only proves there is more. */
const toPage = <Row extends SourceRow>(
  fetched: Row[],
  pageSize: number,
  now: Date,
  build: (row: Row) => Parameters<typeof buildExpiryCandidate>[0],
): ExpiryCandidatePage => {
  const hasMore = fetched.length > pageSize;
  const rows = hasMore ? fetched.slice(0, pageSize) : fetched;
  const candidates: ExpiryCandidate[] = [];
  for (const row of rows) {
    const candidate = buildExpiryCandidate(build(row), now);
    if (candidate) candidates.push(candidate);
  }
  const last = rows[rows.length - 1];
  return {
    candidates,
    nextCursor: hasMore && last ? { expiresAt: last.expiresAt, id: last.id } : null,
  };
};

/**
 * Driver Driving Licence: `DriverDocument.drivingLicenseExpiresAt`, for an APPROVED document of a
 * non-deleted DriverProfile whose User is ACTIVE and not deleted. The other three Driver expiry
 * columns and the legacy `DriverProfile.licenseExpiresAt` are never read.
 */
export const readDriverLicenceCandidates = async (
  db: ExpirySourceDb,
  { now, cursor, pageSize, ownerId }: ReadExpiryCandidatesOptions,
): Promise<ExpiryCandidatePage> => {
  const size = resolvePageSize(pageSize);
  const { from, to } = getReminderExpiryWindow(now);
  const rows = await db.driverDocument.findMany({
    where: {
      verificationStatus: 'APPROVED',
      drivingLicenseExpiresAt: { gte: from, lt: to },
      ...(ownerId !== undefined && { driverProfileId: ownerId }),
      driverProfile: { isDeleted: false, user: ACTIVE_ACCOUNT },
      ...(cursor
        ? {
            OR: [
              { drivingLicenseExpiresAt: { gt: cursor.expiresAt } },
              { drivingLicenseExpiresAt: cursor.expiresAt, id: { gt: cursor.id } },
            ],
          }
        : {}),
    },
    select: { id: true, driverProfileId: true, drivingLicenseExpiresAt: true },
    orderBy: [{ drivingLicenseExpiresAt: 'asc' }, { id: 'asc' }],
    take: size + 1,
  });
  return toPage(
    rows.flatMap((row) =>
      row.drivingLicenseExpiresAt
        ? [{ id: row.id, expiresAt: row.drivingLicenseExpiresAt, ownerId: row.driverProfileId }]
        : [],
    ),
    size,
    now,
    (row) => ({
      sourceType: 'DRIVER_DOCUMENT',
      ownerId: row.ownerId,
      documentKind: 'DRIVING_LICENCE',
      expiryInstant: row.expiresAt,
      sourceRowId: row.id,
    }),
  );
};

/**
 * Operator onboarding documents: `TvdeOperatorDocument.expiresAt` for the five allow-listed types,
 * only on the current VERIFIED row, of an APPROVED Operator whose owner User is ACTIVE and not
 * deleted. Representative ID front and back are separate rows and so separate candidates. Rows of
 * any other type, including the IMT licence certificate (whose migrated rows may hold a copied,
 * non-authoritative date), are excluded by the `type` allow-list in the query itself.
 */
export const readOperatorDocumentCandidates = async (
  db: ExpirySourceDb,
  { now, cursor, pageSize, ownerId }: ReadExpiryCandidatesOptions,
): Promise<ExpiryCandidatePage> => {
  const size = resolvePageSize(pageSize);
  const { from, to } = getReminderExpiryWindow(now);
  const rows = await db.tvdeOperatorDocument.findMany({
    where: {
      type: { in: [...OPERATOR_DOCUMENT_REMINDER_TYPES] },
      ...(ownerId !== undefined && { operatorId: ownerId }),
      isCurrent: true,
      status: 'VERIFIED',
      expiresAt: { gte: from, lt: to },
      operator: { status: 'APPROVED', user: ACTIVE_ACCOUNT },
      ...(cursor
        ? {
            OR: [
              { expiresAt: { gt: cursor.expiresAt } },
              { expiresAt: cursor.expiresAt, id: { gt: cursor.id } },
            ],
          }
        : {}),
    },
    select: { id: true, operatorId: true, type: true, expiresAt: true },
    orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
    take: size + 1,
  });
  return toPage(
    rows.flatMap((row) => (row.expiresAt ? [{ ...row, expiresAt: row.expiresAt }] : [])),
    size,
    now,
    (row) => ({
      sourceType: 'OPERATOR_DOCUMENT',
      ownerId: row.operatorId,
      documentKind: OPERATOR_DOCUMENT_KIND[row.type as keyof typeof OPERATOR_DOCUMENT_KIND],
      expiryInstant: row.expiresAt,
      sourceRowId: row.id,
    }),
  );
};

/**
 * Operator IMT licence: `TvdeOperator.licenceExpiresAt`, for an APPROVED Operator whose owner User
 * is ACTIVE and not deleted. The expiry lives on the Operator itself, so `sourceRowId` is null and
 * no document row is queried or joined.
 */
export const readOperatorLicenceCandidates = async (
  db: ExpirySourceDb,
  { now, cursor, pageSize, ownerId }: ReadExpiryCandidatesOptions,
): Promise<ExpiryCandidatePage> => {
  const size = resolvePageSize(pageSize);
  const { from, to } = getReminderExpiryWindow(now);
  const rows = await db.tvdeOperator.findMany({
    where: {
      status: 'APPROVED',
      licenceExpiresAt: { gte: from, lt: to },
      ...(ownerId !== undefined && { id: ownerId }),
      user: ACTIVE_ACCOUNT,
      ...(cursor
        ? {
            OR: [
              { licenceExpiresAt: { gt: cursor.expiresAt } },
              { licenceExpiresAt: cursor.expiresAt, id: { gt: cursor.id } },
            ],
          }
        : {}),
    },
    select: { id: true, licenceExpiresAt: true },
    orderBy: [{ licenceExpiresAt: 'asc' }, { id: 'asc' }],
    take: size + 1,
  });
  return toPage(
    rows.flatMap((row) =>
      row.licenceExpiresAt ? [{ id: row.id, expiresAt: row.licenceExpiresAt }] : [],
    ),
    size,
    now,
    (row) => ({
      sourceType: 'OPERATOR_LICENCE',
      ownerId: row.id,
      documentKind: 'IMT_LICENCE',
      expiryInstant: row.expiresAt,
      sourceRowId: null,
    }),
  );
};
