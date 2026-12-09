/**
 * Part 11, Step 5.7: delivery of ledger rows.
 *
 * The ledger (PostgreSQL) is the source of truth for what must be, and has been, sent. A queue job
 * is only a trigger carrying a row id: everything about the delivery is read again here, so a stale,
 * duplicated or replayed job can never send something the database no longer says is due.
 *
 * `deliverExpiryReminder(deps, deliveryId)`, in order:
 *   1. Load the row. Only PENDING / RETRY_WAIT that is due, or SENDING whose lease expired, goes on;
 *      SENT, SKIPPED, CANCELLED and FAILED are terminal and are never touched. A recipient outside
 *      `deps.audience` (expiry-reminder.audience.ts) is held: nothing sent, nothing written.
 *   2. Delivery window (08:00-21:00 Lisbon): outside it nothing is sent and a waiting row is moved
 *      to the next opening.
 *   3. Claim: PENDING|RETRY_WAIT -> SENDING, compare-and-set on (status, attempts), with a lease.
 *      Of any number of concurrent jobs exactly one wins.
 *   4. Revalidate NOW with the same rules as the reconciler: the Step 5.3 reader for that owner
 *      (still approved / current / active / not past), same Lisbon expiry date (not renewed or
 *      changed), same current milestone (not superseded), and the Step 5.4 resolver still naming
 *      this user for the same reason. Otherwise CANCELLED with a fixed code; nothing is sent.
 *   5. Send through the Step 5.5 sender for the row's channel (it reads the token / address now).
 *   6. Persist: SENT only after the provider accepted; SKIPPED when the channel is gone; otherwise
 *      by kind of failure (times and codes: expiry-reminder.retry.ts):
 *        temporary or rate limit  RETRY_WAIT, at most 8 attempts in all, then FAILED
 *        daily quota              RETRY_WAIT until the next day; no attempt consumed
 *        configuration / auth     RETRY_WAIT on hold (`holdStartedAt`); no attempt consumed;
 *                                 FAILED / PROVIDER_HOLD_EXPIRED if still failing after 72 hours
 *        permanent                FAILED at once
 *      Codes only: no provider message, address or token. Terminal rows are never reset.
 *
 * Duplicates. The Resend `Idempotency-Key` is derived from the ledger row id, so every attempt of
 * one delivery uses the same key. `firstAttemptAt` records the first provider call, and just before
 * every call the row is marked in flight. A call is UNCERTAIN (the message may have left) when the
 * worker dies there, or it times out, loses the connection or fails unrecognisably:
 *   - PUSH has no idempotency, so it is never sent again (FAILED / DELIVERY_UNCONFIRMED);
 *   - EMAIL is sent again with the same key, which the provider de-duplicates, only within
 *     `EMAIL_IDEMPOTENCY_SAFE_MS` of `firstAttemptAt`; later it is FAILED / DELIVERY_UNCONFIRMED
 *     with `IDEMPOTENCY_WINDOW_EXPIRED`. While it waits, the row says `SEND_UNCERTAIN`. After a
 *     worker died there is one resend only.
 * Once uncertain, only a confirmed send changes the verdict: whatever else ends the row, it ends
 * as DELIVERY_UNCONFIRMED (the reason in `lastErrorCode`), never CANCELLED or SKIPPED, which would
 * claim that nothing was sent. An email the provider explicitly refused every time was never
 * accepted, so it may be retried after the window. This is still not exactly-once.
 *
 * Time is injected (`deps.now`); this file never reads the clock, imports no config, Firebase or
 * Resend, and logs nothing.
 */
import { randomUUID } from 'node:crypto';
import type {
  ExpiryReminderChannel,
  ExpiryReminderDeliveryStatus,
  ExpiryReminderDocumentKind,
  ExpiryReminderRecipientReason,
  ExpiryReminderSourceType,
  PreferredLanguage,
  Prisma,
} from '@prisma/client';
import { isInAudience, type ExpiryReminderAudience } from './expiry-reminder.audience';
import type { ExpiryCandidate } from './expiry-reminder.candidate';
import {
  EXPIRY_REMINDER_MILESTONES,
  type ExpiryReminderMilestone,
} from './expiry-reminder.constant';
import { buildExpiryReminderContent, buildExpiryReminderPushData } from './expiry-reminder.content';
import {
  getNextDeliveryTime,
  isInsideDeliveryWindow,
  parseLisbonDate,
  toLisbonDate,
  type LisbonDate,
} from './expiry-reminder.date';
import {
  sendExpiryReminderEmail,
  type EmailSenderDeps,
  type ResendEmailResponse,
} from './expiry-reminder.email';
import { renderExpiryReminderEmailHtml } from './expiry-reminder.email-template';
import { sendExpiryReminderPush, type PushSenderDeps } from './expiry-reminder.push';
import { resolveExpiryRecipients, type ExpiryRecipientDb } from './expiry-reminder.recipient';
import {
  DAILY_QUOTA_CODE,
  HOLD_CODES,
  holdRecheckAt,
  MAX_DELIVERY_ATTEMPTS,
  MAX_HOLD_MS,
  nextRetryAt,
  quotaRetryAt,
  RATE_LIMIT_CODES,
  UNCERTAIN_EMAIL_CODES,
  UNCERTAIN_PUSH_CODES,
} from './expiry-reminder.retry';
import type { ExpiryReminderSendResult } from './expiry-reminder.send-result';
import {
  MAX_EXPIRY_PAGE_SIZE,
  readDriverLicenceCandidates,
  readOperatorDocumentCandidates,
  readOperatorLicenceCandidates,
  type ExpiryCandidatePage,
  type ExpirySourceDb,
  type ReadExpiryCandidatesOptions,
} from './expiry-reminder.source';

// ---- constants ------------------------------------------------------------------------------

/** How long a claim lasts. Far longer than a send can take (see SEND_TIMEOUT_MS). */
export const DELIVERY_LEASE_MS = 5 * 60_000;
/** A provider call that has not answered by then is treated as a retryable failure. */
export const SEND_TIMEOUT_MS = 30_000;
/**
 * How long after the first provider call an uncertain email is still re-sent with the same
 * Idempotency-Key. Resend documents 24 hours of key retention (not verifiable from the SDK), so
 * stay inside it.
 */
export const EMAIL_IDEMPOTENCY_SAFE_MS = 23 * 60 * 60_000;
export const DEFAULT_DISPATCH_BATCH_SIZE = 500;
export const MAX_DISPATCH_BATCH_SIZE = 1000;

const SEND_IN_FLIGHT = 'SEND_IN_FLIGHT';
/** The one resend after a worker died mid-send is under way. */
const RESEND_IN_FLIGHT = 'RESEND_IN_FLIGHT';
/** Waiting to retry an email that an earlier call may already have delivered. */
const SEND_UNCERTAIN = 'SEND_UNCERTAIN';
const DELIVERY_UNCONFIRMED = 'DELIVERY_UNCONFIRMED';
const IDEMPOTENCY_WINDOW_EXPIRED = 'IDEMPOTENCY_WINDOW_EXPIRED';

/** The Resend idempotency key of a ledger row: the same for every attempt of that delivery. */
export const expiryReminderIdempotencyKey = (deliveryId: string): string =>
  `expiry-reminder-${deliveryId}`;

// ---- types ----------------------------------------------------------------------------------

export interface LedgerDeliveryRow {
  id: string;
  sourceType: ExpiryReminderSourceType;
  ownerId: string;
  documentKind: ExpiryReminderDocumentKind;
  expiryLocalDate: Date;
  milestone: number;
  recipientUserId: string;
  recipientReason: ExpiryReminderRecipientReason;
  channel: ExpiryReminderChannel;
  language: PreferredLanguage;
  status: ExpiryReminderDeliveryStatus;
  attempts: number;
  nextAttemptAt: Date | null;
  leaseUntil: Date | null;
  outcomeCode: string | null;
  lastErrorCode: string | null;
  firstAttemptAt: Date | null;
  holdStartedAt: Date | null;
  createdAt: Date;
}

const ROW_SELECT = {
  id: true,
  sourceType: true,
  ownerId: true,
  documentKind: true,
  expiryLocalDate: true,
  milestone: true,
  recipientUserId: true,
  recipientReason: true,
  channel: true,
  language: true,
  status: true,
  attempts: true,
  nextAttemptAt: true,
  leaseUntil: true,
  outcomeCode: true,
  lastErrorCode: true,
  firstAttemptAt: true,
  holdStartedAt: true,
  createdAt: true,
} as const;

export interface ExpiryDeliveryLedgerDb {
  expiryReminderDelivery: {
    findUnique(args: {
      where: { id: string };
      select: typeof ROW_SELECT;
    }): PromiseLike<LedgerDeliveryRow | null>;
    findMany(args: {
      where: Prisma.ExpiryReminderDeliveryWhereInput;
      select: { id: true };
      orderBy: Prisma.ExpiryReminderDeliveryOrderByWithRelationInput[];
      take: number;
    }): PromiseLike<Array<{ id: string }>>;
    updateMany(args: {
      where: Prisma.ExpiryReminderDeliveryWhereInput;
      data: Prisma.ExpiryReminderDeliveryUpdateManyMutationInput;
    }): PromiseLike<{ count: number }>;
  };
}

export type ExpiryDeliveryDb = ExpirySourceDb & ExpiryRecipientDb & ExpiryDeliveryLedgerDb;

export interface ExpiryDeliveryDeps {
  db: ExpiryDeliveryDb;
  now: () => Date;
  /** Who may be notified. Required, so no caller can send to everyone by omission. */
  audience: ExpiryReminderAudience;
  push: PushSenderDeps;
  email: EmailSenderDeps;
  /** Default `SEND_TIMEOUT_MS`. */
  sendTimeoutMs?: number;
  /** Retry jitter, in [0, 1). Default `Math.random`. */
  random?: () => number;
}

export type DeliveryOutcome =
  | 'SENT'
  | 'SKIPPED'
  | 'CANCELLED'
  | 'RETRY_SCHEDULED'
  | 'FAILED'
  /** Nothing was sent and the row's state was not decided by this call. */
  | 'NOT_PROCESSED';

export interface DeliveryResult {
  outcome: DeliveryOutcome;
  /** A fixed machine code; absent only for SENT. */
  code?: string;
}

// ---- helpers --------------------------------------------------------------------------------

const notProcessed = (code: string): DeliveryResult => ({ outcome: 'NOT_PROCESSED', code });

const isDue = (row: LedgerDeliveryRow, now: Date): boolean => {
  if (row.status === 'PENDING' || row.status === 'RETRY_WAIT') {
    return row.nextAttemptAt === null || row.nextAttemptAt <= now;
  }
  return row.status === 'SENDING' && (row.leaseUntil === null || row.leaseUntil <= now);
};

const READERS: Record<
  ExpiryReminderSourceType,
  (db: ExpirySourceDb, options: ReadExpiryCandidatesOptions) => Promise<ExpiryCandidatePage>
> = {
  DRIVER_DOCUMENT: readDriverLicenceCandidates,
  OPERATOR_DOCUMENT: readOperatorDocumentCandidates,
  OPERATOR_LICENCE: readOperatorLicenceCandidates,
};

type Revalidation = { ok: true; candidate: ExpiryCandidate } | { ok: false; code: string };

/** Is this row's reminder still true, for this person, at `now`? Same rules as the reconciler. */
const revalidate = async (
  db: ExpiryDeliveryDb,
  row: LedgerDeliveryRow,
  expiryLocalDate: LisbonDate,
  now: Date,
): Promise<Revalidation> => {
  const { candidates } = await READERS[row.sourceType](db, {
    now,
    ownerId: row.ownerId,
    pageSize: MAX_EXPIRY_PAGE_SIZE,
  });
  const ofKind = candidates.filter((c) => c.documentKind === row.documentKind);
  // Renewed, re-reviewed, suspended, deactivated or past: the reader no longer returns it.
  if (ofKind.length === 0) return { ok: false, code: 'SOURCE_NOT_ELIGIBLE' };
  const sameDate = ofKind.find((c) => c.expiryLocalDate === expiryLocalDate);
  if (!sameDate) return { ok: false, code: 'EXPIRY_CHANGED' };
  if (sameDate.milestone !== row.milestone) return { ok: false, code: 'MILESTONE_SUPERSEDED' };

  const [resolved] = await resolveExpiryRecipients(db, [sameDate]);
  const stillRecipient = resolved?.recipients.some(
    (r) => r.userId === row.recipientUserId && r.recipientReason === row.recipientReason,
  );
  if (!stillRecipient) return { ok: false, code: 'RECIPIENT_NOT_ELIGIBLE' };
  return { ok: true, candidate: sameDate };
};

type SendOutcome = ExpiryReminderSendResult<string, string>;

const withTimeout = async (
  send: Promise<SendOutcome>,
  ms: number,
  onTimeout: () => void,
): Promise<SendOutcome> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<SendOutcome>((resolve) => {
    timer = setTimeout(() => {
      onTimeout();
      resolve({ outcome: 'FAILED', retryable: true, code: 'PROVIDER_TIMEOUT' });
    }, ms);
  });
  try {
    return await Promise.race([send, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

// ---- delivery -------------------------------------------------------------------------------

export const deliverExpiryReminder = async (
  deps: ExpiryDeliveryDeps,
  deliveryId: string,
): Promise<DeliveryResult> => {
  const { db } = deps;
  const ledger = db.expiryReminderDelivery;
  const now = deps.now();

  const row = await ledger.findUnique({ where: { id: deliveryId }, select: ROW_SELECT });
  if (!row) return notProcessed('NOT_FOUND');
  if (row.status !== 'PENDING' && row.status !== 'RETRY_WAIT' && row.status !== 'SENDING') {
    return notProcessed('TERMINAL');
  }
  if (!isInAudience(deps.audience, row.recipientUserId)) return notProcessed('RECIPIENT_HELD');
  if (!isDue(row, now)) {
    return notProcessed(row.status === 'SENDING' ? 'CLAIMED_ELSEWHERE' : 'NOT_DUE');
  }

  // `nextAttemptAt` too: a hold gives its attempt back, so status and attempts alone can repeat.
  const version = {
    id: row.id,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
  };
  const random = deps.random ?? Math.random;

  if (!isInsideDeliveryWindow(now)) {
    if (row.status !== 'SENDING') {
      await ledger.updateMany({
        where: version,
        data: { nextAttemptAt: getNextDeliveryTime(now) },
      });
    }
    return notProcessed('OUTSIDE_WINDOW');
  }

  const isEmail = row.channel === 'EMAIL';
  // An earlier worker died between marking the provider call and recording its result.
  const crashed =
    row.status === 'SENDING' &&
    (row.outcomeCode === SEND_IN_FLIGHT || row.outcomeCode === RESEND_IN_FLIGHT);
  /** May an earlier provider call have delivered this message? */
  let uncertain =
    crashed ||
    row.outcomeCode === SEND_UNCERTAIN ||
    // A row from before `firstAttemptAt` existed, whose last email call had an unknown result.
    (isEmail && row.firstAttemptAt === null && UNCERTAIN_EMAIL_CODES.has(row.lastErrorCode ?? ''));
  const inFlightMark = crashed ? RESEND_IN_FLIGHT : SEND_IN_FLIGHT;
  // For a crashed row from before the column existed, the claim started just before the call.
  const firstCallAt =
    row.firstAttemptAt ??
    (crashed && row.leaseUntil ? new Date(row.leaseUntil.getTime() - DELIVERY_LEASE_MS) : null);

  const leaseOwner = randomUUID();
  const claimed = await ledger.updateMany({
    where: version,
    data: {
      status: 'SENDING',
      attempts: row.attempts + 1,
      maxAttempts: MAX_DELIVERY_ATTEMPTS,
      leaseOwner,
      leaseUntil: new Date(now.getTime() + DELIVERY_LEASE_MS),
      nextAttemptAt: null,
      // Set with the claim, so that a crash at any later point cannot allow a second resend.
      ...(crashed && { outcomeCode: RESEND_IN_FLIGHT, firstAttemptAt: firstCallAt }),
    },
  });
  if (claimed.count !== 1) return notProcessed('CLAIMED_ELSEWHERE');
  const attempts = row.attempts + 1;

  const mine = { id: row.id, status: 'SENDING' as const, leaseOwner };
  const released = { leaseOwner: null, leaseUntil: null };
  type Extra = { attempts?: number; holdStartedAt?: Date | null };

  /** Writes a terminal state, only while the claim is still ours. */
  const finish = async (
    status: 'SKIPPED' | 'CANCELLED' | 'FAILED',
    code: string,
    lastErrorCode?: string,
    extra: Extra = {},
  ): Promise<DeliveryResult> => {
    // An earlier call may have delivered: keep saying so, and record why we stopped.
    const final =
      uncertain && code !== DELIVERY_UNCONFIRMED
        ? { status: 'FAILED' as const, code: DELIVERY_UNCONFIRMED, error: lastErrorCode ?? code }
        : { status, code, error: lastErrorCode };
    const written = await ledger.updateMany({
      where: mine,
      data: {
        ...released,
        ...extra,
        status: final.status,
        outcomeCode: final.code,
        nextAttemptAt: null,
        ...(final.error !== undefined && { lastErrorCode: final.error }),
      },
    });
    return written.count === 1
      ? { outcome: final.status, code: final.code }
      : notProcessed('LEASE_LOST');
  };

  const waitUntil = async (
    nextAttemptAt: Date,
    code: string,
    extra: Extra = {},
  ): Promise<DeliveryResult> => {
    const written = await ledger.updateMany({
      where: mine,
      data: {
        ...released,
        ...extra,
        status: 'RETRY_WAIT',
        outcomeCode: uncertain ? SEND_UNCERTAIN : null,
        lastErrorCode: code,
        nextAttemptAt,
      },
    });
    return written.count === 1 ? { outcome: 'RETRY_SCHEDULED', code } : notProcessed('LEASE_LOST');
  };

  // The three ways of waiting. After a crash there is one resend only, so none of them waits.
  const retryOrGiveUp = async (
    code: string,
    retryAfterMs?: number,
    extra: Extra = {},
  ): Promise<DeliveryResult> => {
    if (crashed) return finish('FAILED', DELIVERY_UNCONFIRMED, code);
    if (attempts >= MAX_DELIVERY_ATTEMPTS) {
      return finish('FAILED', 'RETRIES_EXHAUSTED', code, extra);
    }
    return waitUntil(nextRetryAt(deps.now(), attempts, retryAfterMs, random), code, extra);
  };
  const deferForQuota = async (code: string, retryAfterMs?: number): Promise<DeliveryResult> => {
    if (crashed) return finish('FAILED', DELIVERY_UNCONFIRMED, code);
    return waitUntil(quotaRetryAt(deps.now(), retryAfterMs, random), code, {
      attempts: row.attempts, // not consumed
      holdStartedAt: null, // the provider accepted our credentials
    });
  };
  const hold = async (code: string): Promise<DeliveryResult> => {
    if (crashed) return finish('FAILED', DELIVERY_UNCONFIRMED, code);
    const failedAt = deps.now();
    const since = row.holdStartedAt ?? failedAt;
    if (failedAt.getTime() - since.getTime() > MAX_HOLD_MS) {
      return finish('FAILED', 'PROVIDER_HOLD_EXPIRED', code, { attempts: row.attempts });
    }
    return waitUntil(holdRecheckAt(failedAt, random), code, {
      attempts: row.attempts, // not consumed
      holdStartedAt: since,
    });
  };

  if (uncertain) {
    if (!isEmail || row.outcomeCode === RESEND_IN_FLIGHT) {
      return finish('FAILED', DELIVERY_UNCONFIRMED);
    }
    if (!firstCallAt || now.getTime() - firstCallAt.getTime() > EMAIL_IDEMPOTENCY_SAFE_MS) {
      return finish('FAILED', DELIVERY_UNCONFIRMED, IDEMPOTENCY_WINDOW_EXPIRED);
    }
  }
  if (attempts > MAX_DELIVERY_ATTEMPTS) return finish('FAILED', 'RETRIES_EXHAUSTED');

  if (!(EXPIRY_REMINDER_MILESTONES as readonly number[]).includes(row.milestone)) {
    return finish('FAILED', 'INVALID_MILESTONE');
  }
  const milestone = row.milestone as ExpiryReminderMilestone;
  const expiryLocalDate = parseLisbonDate(row.expiryLocalDate.toISOString().slice(0, 10));

  let validity: Revalidation;
  try {
    validity = await revalidate(db, row, expiryLocalDate, now);
  } catch {
    return retryOrGiveUp('REVALIDATION_FAILED');
  }
  if (!validity.ok) return finish('CANCELLED', validity.code);

  // The sender reads the token or address first; the row is marked, and `firstAttemptAt` set, only
  // when it actually calls the provider.
  let providerCalled = false;
  let abandoned = false;
  let markProblem: { error?: Error } | undefined;
  const beforeProviderCall = async (): Promise<void> => {
    if (!abandoned) {
      try {
        const marked = await ledger.updateMany({
          where: mine,
          data: {
            outcomeCode: inFlightMark,
            ...(!firstCallAt && { firstAttemptAt: deps.now() }),
          },
        });
        if (marked.count !== 1) markProblem = {};
      } catch (error) {
        markProblem = { error: error as Error };
      }
    }
    // `abandoned`: the attempt already timed out and was recorded, so it must not send now.
    if (abandoned || markProblem) throw new Error('PROVIDER_CALL_NOT_STARTED');
    providerCalled = true;
  };

  let send: () => Promise<SendOutcome>;
  try {
    const content = buildExpiryReminderContent({
      language: row.language,
      documentKind: row.documentKind,
      recipientReason: row.recipientReason,
      expiryLocalDate,
      milestone,
    });
    if (row.channel === 'PUSH') {
      const data = buildExpiryReminderPushData({
        documentKind: row.documentKind,
        expiryLocalDate,
        milestone,
      });
      const push: PushSenderDeps = {
        tokens: deps.push.tokens,
        messaging: {
          send: async (message): Promise<string> => {
            await beforeProviderCall();
            return deps.push.messaging.send(message);
          },
        },
      };
      send = (): Promise<SendOutcome> =>
        sendExpiryReminderPush(push, {
          userId: row.recipientUserId,
          title: content.push.title,
          body: content.push.body,
          data,
        });
    } else {
      const html = await renderExpiryReminderEmailHtml(
        content,
        Number(toLisbonDate(row.createdAt).slice(0, 4)),
      );
      const { resend } = deps.email;
      const email: EmailSenderDeps = {
        ...deps.email,
        resend: resend && {
          emails: {
            send: async (payload, options): Promise<ResendEmailResponse> => {
              await beforeProviderCall();
              return resend.emails.send(payload, options);
            },
          },
        },
      };
      send = (): Promise<SendOutcome> =>
        sendExpiryReminderEmail(email, {
          userId: row.recipientUserId,
          subject: content.subject,
          html,
          text: content.text,
          idempotencyKey: expiryReminderIdempotencyKey(row.id),
        });
    }
  } catch {
    return retryOrGiveUp('CONTENT_FAILED');
  }

  let sent: SendOutcome;
  try {
    sent = await withTimeout(send(), deps.sendTimeoutMs ?? SEND_TIMEOUT_MS, () => {
      abandoned = true;
    });
  } catch {
    sent = { outcome: 'FAILED', retryable: true, code: 'SENDER_ERROR' };
  }

  if (markProblem) {
    if (markProblem.error) throw markProblem.error; // the lease expires and the row is taken over
    return notProcessed('LEASE_LOST');
  }
  if (sent.outcome === 'SKIPPED') return finish('SKIPPED', sent.reason);
  if (sent.outcome === 'FAILED') {
    let { code } = sent;
    // Nothing left this process, so these are not the uncertain kind.
    if (!providerCalled && code === 'PROVIDER_TIMEOUT') code = 'PRE_SEND_TIMEOUT';
    if (!providerCalled && code === 'SENDER_ERROR') code = 'PRE_SEND_ERROR';

    if (providerCalled && !isEmail && UNCERTAIN_PUSH_CODES.has(code)) {
      return finish('FAILED', DELIVERY_UNCONFIRMED, code);
    }
    // A rejected key after an earlier call means the provider holds another message under it.
    if (
      providerCalled &&
      isEmail &&
      (UNCERTAIN_EMAIL_CODES.has(code) ||
        (code === 'EMAIL_IDEMPOTENCY_KEY_REJECTED' && firstCallAt !== null))
    ) {
      uncertain = true;
    }
    if (HOLD_CODES.has(code)) return hold(code);
    if (code === DAILY_QUOTA_CODE) return deferForQuota(code, sent.retryAfterMs);
    if (!sent.retryable) return finish('FAILED', code, code, { holdStartedAt: null });
    return retryOrGiveUp(
      code,
      sent.retryAfterMs,
      RATE_LIMIT_CODES.has(code) ? { holdStartedAt: null } : {},
    );
  }

  // The provider accepted it. If this write fails, the job fails and the in-flight mark
  // decides what happens when the lease expires (see the header).
  const written = await ledger.updateMany({
    where: mine,
    data: {
      ...released,
      status: 'SENT',
      outcomeCode: null,
      holdStartedAt: null,
      sentAt: deps.now(),
      nextAttemptAt: null,
      providerMessageId: sent.providerMessageId ?? null,
    },
  });
  return written.count === 1 ? { outcome: 'SENT' } : notProcessed('LEASE_LOST');
};

// ---- dispatch -------------------------------------------------------------------------------

export interface DispatchDueOptions {
  now: Date;
  /** Rows of anyone else are not handed out. */
  audience: ExpiryReminderAudience;
  /** Row ids per page, 1..1000 (default 500). */
  batchSize?: number;
  /** Called once per page with the ids to trigger; it must tolerate being given an id twice. */
  enqueue: (deliveryIds: string[]) => Promise<void>;
}

export interface DispatchDueResult {
  insideDeliveryWindow: boolean;
  enqueued: number;
  pages: number;
}

/**
 * Hands the ids of every deliverable row to `enqueue`, page by page (keyset on id, so memory is
 * bounded). Outside the delivery window it does nothing. It changes no row: claiming, revalidating
 * and sending all happen per row in `deliverExpiryReminder`.
 */
export const dispatchDueDeliveries = async (
  db: ExpiryDeliveryLedgerDb,
  { now, audience, batchSize, enqueue }: DispatchDueOptions,
): Promise<DispatchDueResult> => {
  const size = batchSize ?? DEFAULT_DISPATCH_BATCH_SIZE;
  if (!Number.isInteger(size) || size < 1 || size > MAX_DISPATCH_BATCH_SIZE) {
    throw new RangeError(`batchSize must be an integer from 1 to ${MAX_DISPATCH_BATCH_SIZE}`);
  }
  const result: DispatchDueResult = {
    insideDeliveryWindow: isInsideDeliveryWindow(now),
    enqueued: 0,
    pages: 0,
  };
  if (!result.insideDeliveryWindow) return result;
  if (audience !== 'ALL' && audience.size === 0) return result;
  const recipients = audience === 'ALL' ? null : [...audience];

  let after: string | null = null;
  for (;;) {
    const rows: Array<{ id: string }> = await db.expiryReminderDelivery.findMany({
      where: {
        ...(after !== null && { id: { gt: after } }),
        ...(recipients && { recipientUserId: { in: recipients } }),
        OR: [
          {
            status: { in: ['PENDING', 'RETRY_WAIT'] },
            OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
          },
          { status: 'SENDING', leaseUntil: { lte: now } },
        ],
      },
      select: { id: true },
      orderBy: [{ id: 'asc' }],
      take: size,
    });
    if (rows.length === 0) break;
    await enqueue(rows.map((r) => r.id));
    result.enqueued += rows.length;
    result.pages += 1;
    if (rows.length < size) break;
    after = rows[rows.length - 1].id;
  }
  return result;
};
