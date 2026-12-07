/**
 * Part 11, Step 5.6: the DB-driven expiry reminder reconciler core.
 *
 * One run answers "which reminders are due right now, for whom, on which channel?" and records the
 * answer durably as ledger rows (`ExpiryReminderDelivery`). It sends nothing, enqueues nothing,
 * claims no leases and calls no provider: delivery is a later step that reads these rows.
 *
 * Pipeline, per source category and per page:
 *   1. Step 5.3 reader      candidates (Lisbon expiry date + the one current milestone)
 *   2. Step 5.4 resolver    recipients (user, reason, language snapshot) for the whole page
 *   3. channel availability two ids-only SELECTs on the recipients: who has a push token, who has an
 *                           email address and whether it is verified. Contact values are never
 *                           loaded, stored or returned.
 *   4. ledger insert        one row per (candidate, recipient, channel) with `createManyAndReturn`
 *                           + `skipDuplicates` (INSERT ... ON CONFLICT DO NOTHING)
 *
 * Source readers: the three Step 5.3 readers, unchanged. They enforce the approved scope (Driving
 * Licence only, the five allow-listed Operator document types, `TvdeOperator.licenceExpiresAt` for
 * the IMT licence) and the account / status rules; nothing here widens or re-implements them.
 *
 * Channels. Push and Email are independent rows. A channel that is unavailable now still gets a row,
 * `SKIPPED` with a fixed outcome code, so the ledger explains every recipient/channel:
 *   PUSH   no FCM token (null or empty)                  NO_PUSH_TOKEN
 *   EMAIL  no address (null or empty)                    NO_EMAIL
 *          address present but `isEmailVerified` != true EMAIL_NOT_VERIFIED
 * (the same codes as the Step 5.5 sender's skip reasons). Available channels are `PENDING`.
 * A SKIPPED row is terminal: a token or verification that appears later does not revive it.
 *
 * Idempotency. The ledger's own unique constraint (source type, owner, document kind, Lisbon expiry
 * date, milestone, recipient, channel) is the only deduplication. `ON CONFLICT DO NOTHING` never
 * touches an existing row, so SENT / FAILED / CANCELLED / SKIPPED / PENDING outcomes survive any
 * number of runs, and two runs racing on the same identity insert it exactly once. The identity has
 * no row id: a new Operator document version with the same expiry date is the same reminder, a
 * changed expiry date is a new one, and Representative ID front/back are separate kinds.
 *
 * Delivery window (08:00 inclusive to 21:00 exclusive, Europe/Lisbon). Strategy: ALWAYS record the
 * reminder, and set `nextAttemptAt` so it cannot be delivered outside the window:
 *   - inside the window  rows are due now: `nextAttemptAt = null`;
 *   - outside the window rows are `PENDING` with `nextAttemptAt` = the next window opening
 *                        (`getNextDeliveryTime`: 08:00 today before the window, 08:00 tomorrow
 *                        from 21:00).
 * Candidates are evaluated at that DELIVERY instant, not at `now`: a reminder is worth what it says
 * on the day it is delivered. At 22:00 a document expiring tomorrow is delivered tomorrow at 08:00,
 * when it is the "today" (0) reminder, not a stale "tomorrow" (1); a document expiring today is
 * past by the next window and gets no reminder. Evaluating at `now` instead would queue a message
 * whose text is wrong when it goes out, and the 08:00 run would then add the correct one as well.
 * Inside the window the delivery instant is `now`, so nothing changes. All time arithmetic is the
 * Step 5.1 utilities; no timezone code lives here.
 *
 * Batching. Keyset-paginated reads of `batchSize` candidates (default 500, max 1000: the readers'
 * and the resolver's own limits). Per page the cost is fixed whatever its size: 1 read + at most 5
 * resolver SELECTs + at most 2 channel SELECTs + ceil(rows / 1000) inserts. No per-candidate or
 * per-recipient query exists.
 *
 * Error isolation. Each source category runs in its own try/catch, so one failing category never
 * stops the others. Inside a category a failed READ stops it (the cursor cannot advance); a failure
 * while processing a page (resolve, channel lookup, insert) is recorded and the next page is still
 * processed, because the cursor is known and every insert is idempotent: a poisoned page cannot
 * starve the rest. Three failed pages in a row stop the category (the database is probably down).
 * Whatever was inserted stays: the next run completes the rest. Errors are reported as a fixed stage
 * name and a page count, never as an error message (a database error can quote row values).
 *
 * The result and anything this file could log contain only counts and fixed codes: no address,
 * token, name, licence number or user id. This file logs nothing.
 */
import type {
  ExpiryReminderChannel,
  ExpiryReminderDeliveryStatus,
  ExpiryReminderRecipientReason,
  PreferredLanguage,
  Prisma,
} from '@prisma/client';
import type { ExpiryCandidate } from './expiry-reminder.candidate';
import { EXPIRY_REMINDER_MILESTONES } from './expiry-reminder.constant';
import { getNextDeliveryTime, isInsideDeliveryWindow } from './expiry-reminder.date';
import {
  DEFAULT_RECIPIENT_BATCH_SIZE,
  MAX_RECIPIENT_BATCH_SIZE,
  resolveExpiryRecipients,
  type ExpiryRecipientDb,
} from './expiry-reminder.recipient';
import {
  DEFAULT_EXPIRY_PAGE_SIZE,
  MAX_EXPIRY_PAGE_SIZE,
  readDriverLicenceCandidates,
  readOperatorDocumentCandidates,
  readOperatorLicenceCandidates,
  type ExpiryCandidatePage,
  type ExpiryReaderCursor,
  type ExpirySourceDb,
  type ReadExpiryCandidatesOptions,
} from './expiry-reminder.source';

// ---- public types ---------------------------------------------------------------------------

export type ExpirySourceCategory = 'DRIVER_LICENCE' | 'OPERATOR_DOCUMENT' | 'OPERATOR_LICENCE';

/** Where in a category's pipeline a failure happened. */
export type ReconcileErrorStage = 'SOURCE_READ' | 'RECIPIENTS' | 'CHANNELS' | 'LEDGER';

/** Outcome codes stored on SKIPPED rows: the Step 5.5 sender's skip reasons. */
export type ChannelSkipCode = 'NO_PUSH_TOKEN' | 'NO_EMAIL' | 'EMAIL_NOT_VERIFIED';

export const DEFAULT_RECONCILE_BATCH_SIZE = Math.min(
  DEFAULT_EXPIRY_PAGE_SIZE,
  DEFAULT_RECIPIENT_BATCH_SIZE,
);
export const MAX_RECONCILE_BATCH_SIZE = Math.min(MAX_EXPIRY_PAGE_SIZE, MAX_RECIPIENT_BATCH_SIZE);
/** Rows per INSERT: ~17 bound parameters per row keeps a statement well under PostgreSQL's limit. */
export const LEDGER_INSERT_CHUNK_SIZE = 1000;
/** Consecutive failed pages after which a category is abandoned for this run. */
export const MAX_CONSECUTIVE_PAGE_FAILURES = 3;

type FindMany<Args, Row> = { findMany(args: Args): PromiseLike<Row[]> };

/** What a ledger insert reports back for each row it actually created (no identity, no PII). */
export interface InsertedLedgerRow {
  channel: ExpiryReminderChannel;
  status: ExpiryReminderDeliveryStatus;
  nextAttemptAt: Date | null;
}

/** The extra calls the reconciler makes beyond the readers and the resolver. */
export interface ExpiryReconcilerExtraDb {
  user: FindMany<
    {
      where: Prisma.UserWhereInput;
      select: { id: true };
      orderBy: Prisma.UserOrderByWithRelationInput[];
    },
    { id: string }
  > &
    FindMany<
      {
        where: Prisma.UserWhereInput;
        select: { id: true; isEmailVerified: true };
        orderBy: Prisma.UserOrderByWithRelationInput[];
      },
      { id: string; isEmailVerified: boolean }
    >;
  expiryReminderDelivery: {
    createManyAndReturn(args: {
      data: Prisma.ExpiryReminderDeliveryCreateManyInput[];
      skipDuplicates: true;
      select: { channel: true; status: true; nextAttemptAt: true };
    }): PromiseLike<InsertedLedgerRow[]>;
  };
}

/** Everything the reconciler touches: a plain, extended or transaction Prisma client satisfies it. */
export type ExpiryReconcilerDb = ExpirySourceDb & ExpiryRecipientDb & ExpiryReconcilerExtraDb;

export interface ReconcileExpiryRemindersOptions {
  /** The evaluation instant. Required: this module never reads the system clock. */
  now: Date;
  /** Candidates per page / recipient chunk, 1..1000 (default 500). */
  batchSize?: number;
}

export interface ReconcileCounts {
  /** Candidates returned by the source readers. */
  candidatesExamined: number;
  /** Of those, the ones with a valid current milestone (the readers pre-filter, so normally all). */
  candidatesDue: number;
  /** Due candidates for which no eligible recipient exists. */
  candidatesWithoutRecipients: number;
  /** Recipients across all due candidates (a user counts once per candidate). */
  recipientsResolved: number;
  /** Rows the run tried to create: due candidates x recipients x 2 channels. */
  rowsPlanned: number;
  /** Rows this run actually created. */
  rowsInserted: number;
  /** Planned rows that already existed in the ledger (any status): left untouched. */
  duplicateRowsSkipped: number;
  /** Newly created PUSH rows that are SKIPPED (no token). */
  pushRowsSkipped: number;
  /** Newly created EMAIL rows that are SKIPPED (no address, or not verified). */
  emailRowsSkipped: number;
  /** Newly created PENDING rows held back by `nextAttemptAt` because the run was outside the window. */
  rowsDeferred: number;
  /** Pages fully processed. */
  pages: number;
}

export interface ReconcileCategoryResult extends ReconcileCounts {
  category: ExpirySourceCategory;
  /** True when the category stopped before its last page (read failure or repeated page failures). */
  stoppedEarly: boolean;
}

export interface ReconcileErrorSummary {
  stage: ReconcileErrorStage;
  /** How many pages failed at this stage. */
  pages: number;
}

export interface ExpiryReconcileResult {
  /** The `now` the run was given. */
  evaluatedAt: Date;
  /** `now` is inside 08:00-21:00 Lisbon. */
  insideDeliveryWindow: boolean;
  /** When rows become deliverable: `now` inside the window, else the next opening. Candidates are evaluated at this instant. */
  deliveryInstant: Date;
  batchSize: number;
  /** Sum over all categories. */
  totals: ReconcileCounts;
  categories: ReconcileCategoryResult[];
  /** Failures by source category. Empty arrays mean none. */
  errorsBySource: Record<ExpirySourceCategory, ReconcileErrorSummary[]>;
  /** True when no category recorded an error. */
  ok: boolean;
}

// ---- internals ------------------------------------------------------------------------------

const emptyCounts = (): ReconcileCounts => ({
  candidatesExamined: 0,
  candidatesDue: 0,
  candidatesWithoutRecipients: 0,
  recipientsResolved: 0,
  rowsPlanned: 0,
  rowsInserted: 0,
  duplicateRowsSkipped: 0,
  pushRowsSkipped: 0,
  emailRowsSkipped: 0,
  rowsDeferred: 0,
  pages: 0,
});

const addCounts = (into: ReconcileCounts, from: ReconcileCounts): void => {
  for (const key of Object.keys(into) as Array<keyof ReconcileCounts>) into[key] += from[key];
};

type Reader = (
  db: ExpirySourceDb,
  options: ReadExpiryCandidatesOptions,
) => Promise<ExpiryCandidatePage>;

const CATEGORIES: ReadonlyArray<{ category: ExpirySourceCategory; read: Reader }> = [
  { category: 'DRIVER_LICENCE', read: readDriverLicenceCandidates },
  { category: 'OPERATOR_DOCUMENT', read: readOperatorDocumentCandidates },
  { category: 'OPERATOR_LICENCE', read: readOperatorLicenceCandidates },
];

const resolveBatchSize = (batchSize: number | undefined): number => {
  const size = batchSize ?? DEFAULT_RECONCILE_BATCH_SIZE;
  if (!Number.isInteger(size) || size < 1 || size > MAX_RECONCILE_BATCH_SIZE) {
    throw new RangeError(`batchSize must be an integer from 1 to ${MAX_RECONCILE_BATCH_SIZE}`);
  }
  return size;
};

const isValidMilestone = (milestone: number): boolean =>
  (EXPIRY_REMINDER_MILESTONES as readonly number[]).includes(milestone);

/** The stored Lisbon expiry date: a DATE column, so UTC midnight of the calendar date. */
const toDateColumn = (date: string): Date => new Date(`${date}T00:00:00.000Z`);

interface ChannelAvailability {
  /** Users with a non-empty FCM token. */
  hasPushToken: Set<string>;
  /** Users with a non-empty email address -> whether it is verified. */
  emailVerified: Map<string, boolean>;
}

/**
 * Two SELECTs that return ids (and the verified flag) only: whether a token / address EXISTS is all
 * the ledger needs, so the token and the address themselves are never read into memory.
 */
const loadChannelAvailability = async (
  db: ExpiryReconcilerExtraDb,
  userIds: readonly string[],
): Promise<ChannelAvailability> => {
  const availability: ChannelAvailability = {
    hasPushToken: new Set(),
    emailVerified: new Map(),
  };
  if (userIds.length === 0) return availability;
  const ids = [...userIds].sort();
  const [pushRows, emailRows] = await Promise.all([
    db.user.findMany({
      where: { id: { in: ids }, fcmToken: { not: null }, NOT: { fcmToken: '' } },
      select: { id: true },
      orderBy: [{ id: 'asc' }],
    }),
    db.user.findMany({
      where: { id: { in: ids }, email: { not: null }, NOT: { email: '' } },
      select: { id: true, isEmailVerified: true },
      orderBy: [{ id: 'asc' }],
    }),
  ]);
  for (const row of pushRows) availability.hasPushToken.add(row.id);
  for (const row of emailRows) availability.emailVerified.set(row.id, row.isEmailVerified === true);
  return availability;
};

type LedgerRow = Prisma.ExpiryReminderDeliveryCreateManyInput;

const buildRows = (
  candidate: ExpiryCandidate,
  recipient: {
    userId: string;
    recipientReason: ExpiryReminderRecipientReason;
    language: PreferredLanguage;
  },
  availability: ChannelAvailability,
  deferUntil: Date | null,
): LedgerRow[] => {
  const base = {
    sourceType: candidate.sourceType,
    ownerId: candidate.ownerId,
    documentKind: candidate.documentKind,
    expiryLocalDate: toDateColumn(candidate.expiryLocalDate),
    expiryInstant: candidate.expiryInstant,
    sourceRowId: candidate.sourceRowId,
    milestone: candidate.milestone,
    recipientUserId: recipient.userId,
    recipientReason: recipient.recipientReason,
    language: recipient.language,
  } as const;

  const skipped = (channel: 'PUSH' | 'EMAIL', code: ChannelSkipCode): LedgerRow => ({
    ...base,
    channel,
    status: 'SKIPPED',
    outcomeCode: code,
    nextAttemptAt: null,
  });
  const pending = (channel: 'PUSH' | 'EMAIL'): LedgerRow => ({
    ...base,
    channel,
    status: 'PENDING',
    nextAttemptAt: deferUntil,
  });

  const push = availability.hasPushToken.has(recipient.userId)
    ? pending('PUSH')
    : skipped('PUSH', 'NO_PUSH_TOKEN');

  const verified = availability.emailVerified.get(recipient.userId);
  const email =
    verified === undefined
      ? skipped('EMAIL', 'NO_EMAIL')
      : verified
        ? pending('EMAIL')
        : skipped('EMAIL', 'EMAIL_NOT_VERIFIED');

  return [push, email];
};

const identityKey = (row: LedgerRow): string =>
  [
    row.sourceType,
    row.ownerId,
    row.documentKind,
    (row.expiryLocalDate as Date).toISOString(),
    row.milestone,
    row.recipientUserId,
    row.channel,
  ].join('|');

interface PageContext {
  db: ExpiryReconcilerDb;
  batchSize: number;
  deferUntil: Date | null;
}

class PageStageError extends Error {
  constructor(readonly stage: ReconcileErrorStage) {
    super(stage); // the stage only: never the underlying error's text
  }
}

const atStage = async <T>(stage: ReconcileErrorStage, fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch {
    throw new PageStageError(stage);
  }
};

/** Resolves, checks channels and inserts for one page of candidates. Throws a `PageStageError`. */
const processPage = async (
  ctx: PageContext,
  candidates: readonly ExpiryCandidate[],
): Promise<ReconcileCounts> => {
  const counts = emptyCounts();
  counts.candidatesExamined = candidates.length;
  const due = candidates.filter((candidate) => isValidMilestone(candidate.milestone));
  counts.candidatesDue = due.length;
  if (due.length === 0) return counts;

  const resolved = await atStage('RECIPIENTS', () =>
    resolveExpiryRecipients(ctx.db, due, { batchSize: ctx.batchSize }),
  );

  const userIds = new Set<string>();
  for (const { recipients } of resolved) {
    for (const recipient of recipients) userIds.add(recipient.userId);
    counts.recipientsResolved += recipients.length;
    if (recipients.length === 0) counts.candidatesWithoutRecipients += 1;
  }
  if (userIds.size === 0) return counts;

  const availability = await atStage('CHANNELS', () =>
    loadChannelAvailability(ctx.db, [...userIds]),
  );

  const rows = new Map<string, LedgerRow>();
  for (const { candidate, recipients } of resolved) {
    for (const recipient of recipients) {
      for (const row of buildRows(candidate, recipient, availability, ctx.deferUntil)) {
        counts.rowsPlanned += 1;
        rows.set(identityKey(row), row); // the same identity twice in one run is one row
      }
    }
  }

  const all = [...rows.values()];
  const inserted: InsertedLedgerRow[] = [];
  await atStage('LEDGER', async () => {
    for (let start = 0; start < all.length; start += LEDGER_INSERT_CHUNK_SIZE) {
      inserted.push(
        ...(await ctx.db.expiryReminderDelivery.createManyAndReturn({
          data: all.slice(start, start + LEDGER_INSERT_CHUNK_SIZE),
          skipDuplicates: true,
          select: { channel: true, status: true, nextAttemptAt: true },
        })),
      );
    }
  });

  counts.rowsInserted = inserted.length;
  counts.duplicateRowsSkipped = counts.rowsPlanned - inserted.length;
  for (const row of inserted) {
    if (row.status === 'SKIPPED') {
      if (row.channel === 'PUSH') counts.pushRowsSkipped += 1;
      else counts.emailRowsSkipped += 1;
    } else if (row.nextAttemptAt !== null) {
      counts.rowsDeferred += 1;
    }
  }
  return counts;
};

const runCategory = async (
  ctx: PageContext,
  evaluationNow: Date,
  category: ExpirySourceCategory,
  read: Reader,
): Promise<{ result: ReconcileCategoryResult; errors: ReconcileErrorSummary[] }> => {
  const counts = emptyCounts();
  const errorPages = new Map<ReconcileErrorStage, number>();
  const noteError = (stage: ReconcileErrorStage): void => {
    errorPages.set(stage, (errorPages.get(stage) ?? 0) + 1);
  };

  let cursor: ExpiryReaderCursor | null = null;
  let consecutiveFailures = 0;
  let stoppedEarly = false;

  for (;;) {
    let page: ExpiryCandidatePage;
    try {
      page = await read(ctx.db, { now: evaluationNow, cursor, pageSize: ctx.batchSize });
    } catch {
      noteError('SOURCE_READ'); // the cursor cannot advance past an unreadable page
      stoppedEarly = true;
      break;
    }

    try {
      addCounts(counts, await processPage(ctx, page.candidates));
      counts.pages += 1;
      consecutiveFailures = 0;
    } catch (error) {
      noteError(error instanceof PageStageError ? error.stage : 'LEDGER');
      counts.candidatesExamined += page.candidates.length; // seen, even though not recorded
      consecutiveFailures += 1;
      if (consecutiveFailures >= MAX_CONSECUTIVE_PAGE_FAILURES) {
        stoppedEarly = true;
        break;
      }
    }

    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }

  return {
    result: { category, ...counts, stoppedEarly },
    errors: [...errorPages].map(([stage, pages]) => ({ stage, pages })),
  };
};

// ---- entry point ----------------------------------------------------------------------------

/**
 * Records every reminder that is due at `now` as ledger rows and reports what happened. Safe to run
 * repeatedly and concurrently. Throws only for invalid options (before any query); database
 * failures are isolated per source category and reported in `errorsBySource`.
 */
export const reconcileExpiryReminders = async (
  db: ExpiryReconcilerDb,
  options: ReconcileExpiryRemindersOptions,
): Promise<ExpiryReconcileResult> => {
  const { now } = options;
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError('now must be a valid Date');
  }
  const batchSize = resolveBatchSize(options.batchSize);

  const insideDeliveryWindow = isInsideDeliveryWindow(now);
  const deliveryInstant = insideDeliveryWindow ? new Date(now.getTime()) : getNextDeliveryTime(now);
  const ctx: PageContext = {
    db,
    batchSize,
    deferUntil: insideDeliveryWindow ? null : deliveryInstant,
  };

  const totals = emptyCounts();
  const categories: ReconcileCategoryResult[] = [];
  const errorsBySource: Record<ExpirySourceCategory, ReconcileErrorSummary[]> = {
    DRIVER_LICENCE: [],
    OPERATOR_DOCUMENT: [],
    OPERATOR_LICENCE: [],
  };

  for (const { category, read } of CATEGORIES) {
    try {
      const { result, errors } = await runCategory(ctx, deliveryInstant, category, read);
      categories.push(result);
      errorsBySource[category] = errors;
      addCounts(totals, result);
    } catch {
      // Defensive: runCategory handles its own failures; this keeps the other categories running.
      categories.push({ category, ...emptyCounts(), stoppedEarly: true });
      errorsBySource[category] = [{ stage: 'SOURCE_READ', pages: 1 }];
    }
  }

  return {
    evaluatedAt: new Date(now.getTime()),
    insideDeliveryWindow,
    deliveryInstant,
    batchSize,
    totals,
    categories,
    errorsBySource,
    ok: CATEGORIES.every(({ category }) => errorsBySource[category].length === 0),
  };
};
