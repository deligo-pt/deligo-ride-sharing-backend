/**
 * Part 11, Step 5.5: the additive, result-returning Push sender for expiry reminders.
 *
 * `NotificationService.sendPush` stays as it is (it swallows every error and returns nothing); this
 * is a separate function with the same Firebase semantics that REPORTS what happened. It decides
 * nothing about milestones or recipients: it is told who to notify and what to say.
 *
 *  - The FCM token is read from the database at send time (`PushTokenStore.getFcmToken`), so a job
 *    payload never has to carry one and a token that was replaced or cleared since scheduling is
 *    never used.
 *  - A dead token is cleared exactly as NotificationService does it: only if the stored token is
 *    still the one that failed (`updateMany where id AND fcmToken = token`), so a token the device
 *    registered in the meantime survives. Nothing else is written: no KYC, document, Operator,
 *    Driver, account or eligibility state.
 *  - Nothing here logs a token, a message or a contact detail.
 *
 * Providers are injected (`PushSenderDeps`), so the logic is testable without Firebase, and this
 * file imports neither Firebase, Prisma nor config. See expiry-reminder.providers.ts for the
 * production wiring.
 */
import { isInvalidTokenError } from '../notification/notification.fcm-error';
import { failure, type ExpiryReminderSendResult } from './expiry-reminder.send-result';

export type PushSkipReason = 'NO_PUSH_TOKEN';

export type PushFailureCode =
  /** FCM says the token is dead (unregistered / invalid). Permanent; the stored token is cleared. */
  | 'PUSH_TOKEN_INVALID'
  /** FCM rejected the request itself (bad argument, payload, options, package name). Permanent. */
  | 'PUSH_REQUEST_REJECTED'
  /** Our Firebase credentials or APNs setup are refused. Permanent until configuration is fixed. */
  | 'PUSH_PROVIDER_AUTH'
  /** Send rate or quota exceeded. Transient. */
  | 'PUSH_RATE_LIMITED'
  /** FCM unavailable or internal error. Transient. */
  | 'PUSH_PROVIDER_UNAVAILABLE'
  /** The request did not reach FCM, or timed out. Transient. */
  | 'PUSH_NETWORK_ERROR'
  /** The token could not be read from the database. Transient. */
  | 'PUSH_TOKEN_LOOKUP_FAILED'
  /** An error this classifier does not recognise. Treated as transient (the caller bounds retries). */
  | 'PUSH_UNKNOWN_ERROR';

export type PushSendResult = ExpiryReminderSendResult<PushSkipReason, PushFailureCode>;

export interface PushMessage {
  token: string;
  notification: { title: string; body: string };
  data?: Record<string, string>;
}

/** What the sender needs from Firebase Admin: `admin.messaging()` satisfies it. */
export interface PushMessagingClient {
  send(message: PushMessage): Promise<string>;
}

export interface PushTokenStore {
  /** The recipient's CURRENT token, or null when they have none. */
  getFcmToken(userId: string): Promise<string | null>;
  /** Clears `token` for the user only if it is still the stored one. */
  clearFcmToken(userId: string, token: string): Promise<void>;
}

export interface PushSenderDeps {
  messaging: PushMessagingClient;
  tokens: PushTokenStore;
}

export interface SendExpiryReminderPushInput {
  userId: string;
  title: string;
  body: string;
  /** Machine-readable extras (FCM data values are strings). No personal data. */
  data?: Record<string, string>;
}

/** Firebase codes grouped by what retrying can do. Matched on `error.code` only. */
const RATE_LIMITED = new Set([
  'messaging/message-rate-exceeded',
  'messaging/device-message-rate-exceeded',
  'messaging/topics-message-rate-exceeded',
]);
// Not 'messaging/unknown-error': the SDK uses it for a response it cannot read (such as a gateway
// 502 or 504), after which the message may have been accepted, so it stays an unknown error.
const UNAVAILABLE = new Set(['messaging/server-unavailable', 'messaging/internal-error']);
const NETWORK = new Set(['app/network-error', 'app/network-timeout']);
const AUTH = new Set([
  'messaging/mismatched-credential',
  'messaging/third-party-auth-error',
  'messaging/authentication-error',
  'app/invalid-credential',
]);
const REJECTED = new Set([
  'messaging/invalid-argument',
  'messaging/invalid-recipient',
  'messaging/invalid-payload',
  'messaging/invalid-data-payload-key',
  'messaging/payload-size-limit-exceeded',
  'messaging/invalid-options',
  'messaging/invalid-package-name',
]);

const errorCode = (err: unknown): string => {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : '';
};

/**
 * Maps a Firebase error to a failure. Reuses NotificationService's invalid-token test, then the
 * documented FCM / Firebase Admin codes; anything unrecognised is retryable (a reminder is worth
 * a bounded retry more than it is worth dropping on an error nobody has classified).
 * Reads `code` (and, via the shared test, `message`) but never returns or logs either.
 */
export const classifyPushError = (
  err: unknown,
): { code: PushFailureCode; retryable: boolean; clearToken: boolean } => {
  if (isInvalidTokenError(err)) {
    return { code: 'PUSH_TOKEN_INVALID', retryable: false, clearToken: true };
  }
  const code = errorCode(err);
  if (RATE_LIMITED.has(code))
    return { code: 'PUSH_RATE_LIMITED', retryable: true, clearToken: false };
  if (UNAVAILABLE.has(code)) {
    return { code: 'PUSH_PROVIDER_UNAVAILABLE', retryable: true, clearToken: false };
  }
  if (NETWORK.has(code)) return { code: 'PUSH_NETWORK_ERROR', retryable: true, clearToken: false };
  if (AUTH.has(code)) return { code: 'PUSH_PROVIDER_AUTH', retryable: false, clearToken: false };
  if (REJECTED.has(code)) {
    return { code: 'PUSH_REQUEST_REJECTED', retryable: false, clearToken: false };
  }
  return { code: 'PUSH_UNKNOWN_ERROR', retryable: true, clearToken: false };
};

export const sendExpiryReminderPush = async (
  deps: PushSenderDeps,
  input: SendExpiryReminderPushInput,
): Promise<PushSendResult> => {
  let token: string | null;
  try {
    token = await deps.tokens.getFcmToken(input.userId);
  } catch {
    return failure('PUSH_TOKEN_LOOKUP_FAILED', true);
  }
  if (!token || token.trim() === '') return { outcome: 'SKIPPED', reason: 'NO_PUSH_TOKEN' };

  try {
    const messageId = await deps.messaging.send({
      token,
      notification: { title: input.title, body: input.body },
      ...(input.data && Object.keys(input.data).length > 0 && { data: input.data }),
    });
    return typeof messageId === 'string' && messageId !== ''
      ? { outcome: 'SENT', providerMessageId: messageId }
      : { outcome: 'SENT' };
  } catch (err: unknown) {
    const classified = classifyPushError(err);
    if (classified.clearToken) {
      try {
        await deps.tokens.clearFcmToken(input.userId, token);
      } catch {
        // The send result matters more than the housekeeping: report it, note the cleanup gap.
        console.warn('[EXPIRY-REMINDER][PUSH] could not clear a dead push token (will be retried)');
      }
    }
    return failure(classified.code, classified.retryable);
  }
};

/** The slice of a Prisma client the token store uses (a plain, extended or transaction client). */
export interface PushTokenDb {
  user: {
    findUnique(args: {
      where: { id: string };
      select: { fcmToken: true };
    }): PromiseLike<{ fcmToken: string | null } | null>;
    updateMany(args: {
      where: { id: string; fcmToken: string };
      data: { fcmToken: null };
    }): PromiseLike<unknown>;
  };
}

/** Same queries as NotificationService.sendPush: read the token, clear it only if unchanged. */
export const createPrismaPushTokenStore = (db: PushTokenDb): PushTokenStore => ({
  getFcmToken: async (userId): Promise<string | null> => {
    const user = await db.user.findUnique({ where: { id: userId }, select: { fcmToken: true } });
    return user?.fcmToken ?? null;
  },
  clearFcmToken: async (userId, token): Promise<void> => {
    await db.user.updateMany({
      where: { id: userId, fcmToken: token },
      data: { fcmToken: null },
    });
  },
});
