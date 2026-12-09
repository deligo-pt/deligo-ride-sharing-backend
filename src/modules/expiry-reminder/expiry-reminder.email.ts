/**
 * Part 11, Step 5.5: the additive, result-returning Resend Email sender for expiry reminders.
 *
 * `NotificationService.sendEmail` (Resend, swallows errors, returns nothing) and `EmailService`
 * (SMTP, returns `{ success, messageId, error }`) are untouched. This one uses Resend, as approved,
 * and returns a typed outcome (see expiry-reminder.send-result.ts).
 *
 *  - The recipient's address and verification flag are read at send time
 *    (`EmailContactStore.getEmailContact`): a job payload never carries an address, and an address
 *    that was removed or became unverified since scheduling is not used.
 *  - No address, so SKIPPED / NO_EMAIL; not verified, so SKIPPED / EMAIL_NOT_VERIFIED. Only a
 *    strictly-true `isEmailVerified` passes.
 *  - Nothing here logs or returns an address, a subject, a body or a provider message.
 *
 * Resend errors. The installed SDK (resend 6.x) never throws for an API failure: it resolves
 * `{ data: null, error: { name, statusCode, message } }`, where `name` is a documented error key
 * and `statusCode` is the HTTP status, or null when the request never got an HTTP answer (the SDK
 * reports a failed fetch as `application_error` with `statusCode: null`). `classifyResendError`
 * decides by `name` first and falls back to the status only for names it does not know.
 *
 * Idempotency. resend 6.x supports it: `emails.send(payload, { idempotencyKey })` sends the key as
 * the `Idempotency-Key` header (verified in the installed SDK's request code and typings; it also
 * documents the error names `invalid_idempotency_key`, `invalid_idempotent_request` and
 * `concurrent_idempotent_requests`). The caller supplies the key; this sender does not know the
 * ledger and invents no key format. Limits to keep in mind: Resend's own documentation, not this
 * SDK, defines how long a key is remembered and its maximum length, so those are not assumed here;
 * a key only helps while the provider still remembers it; and no key can make delivery
 * exactly-once: if the process dies after the provider accepted a message but before the caller
 * records it, a later retry can still deliver a second copy once the key has expired.
 *
 * Providers are injected (`EmailSenderDeps`): this file imports neither Resend, Prisma nor config.
 * See expiry-reminder.providers.ts for the production wiring.
 */
import { failure, type ExpiryReminderSendResult } from './expiry-reminder.send-result';

export type EmailSkipReason = 'NO_EMAIL' | 'EMAIL_NOT_VERIFIED' | 'DEV_TEST_RECIPIENT';

export type EmailFailureCode =
  /** Resend refused the message itself (invalid or missing field, not found, ...). Permanent. */
  | 'EMAIL_REQUEST_REJECTED'
  /** API key, sender address or account access refused, or no Resend key configured. Permanent. */
  | 'EMAIL_PROVIDER_CONFIG'
  /** The monthly sending quota is used up. Not retryable until the plan or month changes. */
  | 'EMAIL_QUOTA_EXCEEDED'
  /** Resend blocked the message (security check). Permanent. */
  | 'EMAIL_BLOCKED'
  /** The idempotency key was rejected, or reused with a different message. Permanent. */
  | 'EMAIL_IDEMPOTENCY_KEY_REJECTED'
  /** Another request with the same idempotency key is still in progress. Transient. */
  | 'EMAIL_IDEMPOTENCY_IN_PROGRESS'
  /** Request-rate limit. Transient. */
  | 'EMAIL_RATE_LIMITED'
  /** The daily sending quota is used up. Transient: it frees up by the next day. */
  | 'EMAIL_DAILY_QUOTA_EXCEEDED'
  /** Resend 5xx, or the request got no HTTP answer (network, DNS, timeout). Transient. */
  | 'EMAIL_PROVIDER_UNAVAILABLE'
  /** The address could not be read from the database. Transient. */
  | 'EMAIL_CONTACT_LOOKUP_FAILED'
  /** The send call threw, or the error is not one this classifier knows. Transient. */
  | 'EMAIL_UNKNOWN_ERROR';

export type EmailSendResult = ExpiryReminderSendResult<EmailSkipReason, EmailFailureCode>;

export interface EmailContact {
  email: string | null;
  isEmailVerified: boolean;
}

export interface EmailContactStore {
  /** The recipient's CURRENT address and verification flag, or null when the user does not exist. */
  getEmailContact(userId: string): Promise<EmailContact | null>;
}

export interface ResendEmailPayload {
  from: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
}

export interface ResendEmailResponse {
  data: { id?: string } | null;
  error: { name?: string; statusCode?: number | null } | null;
  /** Response headers, lower-cased names (the SDK sets null when there was no HTTP answer). */
  headers?: Record<string, string> | null;
}

/** What the sender needs from the Resend SDK: `new Resend(key)` satisfies it. */
export interface ResendClient {
  emails: {
    send(
      payload: ResendEmailPayload,
      options?: { idempotencyKey?: string },
    ): Promise<ResendEmailResponse>;
  };
}

export interface EmailSenderDeps {
  /** null when no Resend API key is configured. */
  resend: ResendClient | null;
  /** The `from` address, as the existing Resend sender uses it (`config.email.fromAddress`). */
  from: string;
  contacts: EmailContactStore;
  /**
   * Addresses that must never be mailed (production wiring: the app's `isDevTestRecipient`, as
   * `NotificationService.sendEmail` applies it). Such a send is SKIPPED, never reported as sent.
   */
  isSuppressedAddress?: (address: string) => boolean;
}

export interface SendExpiryReminderEmailInput {
  userId: string;
  subject: string;
  html: string;
  /** Plain-text alternative. */
  text?: string;
  /**
   * Caller-chosen stable key for this logical message, sent as `Idempotency-Key`. Printable ASCII,
   * no spaces. Optional: without it a retry after an ambiguous failure can duplicate the email.
   */
  idempotencyKey?: string;
}

type Classified = { code: EmailFailureCode; retryable: boolean };

const BY_NAME: Record<string, Classified> = {
  validation_error: { code: 'EMAIL_REQUEST_REJECTED', retryable: false },
  invalid_parameter: { code: 'EMAIL_REQUEST_REJECTED', retryable: false },
  missing_required_field: { code: 'EMAIL_REQUEST_REJECTED', retryable: false },
  invalid_attachment: { code: 'EMAIL_REQUEST_REJECTED', retryable: false },
  invalid_region: { code: 'EMAIL_REQUEST_REJECTED', retryable: false },
  not_found: { code: 'EMAIL_REQUEST_REJECTED', retryable: false },
  method_not_allowed: { code: 'EMAIL_REQUEST_REJECTED', retryable: false },
  missing_api_key: { code: 'EMAIL_PROVIDER_CONFIG', retryable: false },
  invalid_api_key: { code: 'EMAIL_PROVIDER_CONFIG', retryable: false },
  restricted_api_key: { code: 'EMAIL_PROVIDER_CONFIG', retryable: false },
  invalid_from_address: { code: 'EMAIL_PROVIDER_CONFIG', retryable: false },
  invalid_access: { code: 'EMAIL_PROVIDER_CONFIG', retryable: false },
  monthly_quota_exceeded: { code: 'EMAIL_QUOTA_EXCEEDED', retryable: false },
  security_error: { code: 'EMAIL_BLOCKED', retryable: false },
  invalid_idempotency_key: { code: 'EMAIL_IDEMPOTENCY_KEY_REJECTED', retryable: false },
  invalid_idempotent_request: { code: 'EMAIL_IDEMPOTENCY_KEY_REJECTED', retryable: false },
  concurrent_idempotent_requests: { code: 'EMAIL_IDEMPOTENCY_IN_PROGRESS', retryable: true },
  rate_limit_exceeded: { code: 'EMAIL_RATE_LIMITED', retryable: true },
  daily_quota_exceeded: { code: 'EMAIL_DAILY_QUOTA_EXCEEDED', retryable: true },
  internal_server_error: { code: 'EMAIL_PROVIDER_UNAVAILABLE', retryable: true },
};

/**
 * Maps a Resend `{ name, statusCode }` error to a failure. Known names win. `application_error` is
 * the SDK's catch-all (non-JSON error body, or no HTTP answer at all), so it and any name this
 * version does not know are judged by the status: none, 408, 425, 429 or 5xx can heal; any other
 * 4xx cannot. A 401 or 403 is our account or sender setup (Resend answers an unverified sending
 * domain with `validation_error` 403). Only `name` and `statusCode` are read: the message is never
 * used or returned.
 */
export const classifyResendError = (error: unknown): Classified => {
  const { name, statusCode } = (error ?? {}) as { name?: unknown; statusCode?: unknown };
  if (name === 'validation_error' && statusCode === 403) {
    return { code: 'EMAIL_PROVIDER_CONFIG', retryable: false };
  }
  const known = typeof name === 'string' ? BY_NAME[name] : undefined;
  if (known) return known;

  if (typeof statusCode !== 'number') {
    return name === 'application_error'
      ? { code: 'EMAIL_PROVIDER_UNAVAILABLE', retryable: true } // the request got no HTTP answer
      : { code: 'EMAIL_UNKNOWN_ERROR', retryable: true };
  }
  if (statusCode === 429) return { code: 'EMAIL_RATE_LIMITED', retryable: true };
  if (statusCode === 408 || statusCode === 425 || statusCode >= 500) {
    return { code: 'EMAIL_PROVIDER_UNAVAILABLE', retryable: true };
  }
  if (statusCode === 401 || statusCode === 403) {
    return { code: 'EMAIL_PROVIDER_CONFIG', retryable: false };
  }
  if (statusCode >= 400) return { code: 'EMAIL_REQUEST_REJECTED', retryable: false };
  return { code: 'EMAIL_UNKNOWN_ERROR', retryable: true };
};

const HTTP_DATE_PATTERN = /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * The wait a `Retry-After` header asks for: whole seconds, or an HTTP date measured against the
 * response's own `Date` header. Anything missing, malformed or already past gives undefined.
 */
export const parseRetryAfterMs = (
  headers: Record<string, string> | null | undefined,
): number | undefined => {
  const value = headers?.['retry-after']?.trim();
  if (!value) return undefined;
  let ms: number;
  if (/^\d+$/.test(value)) ms = Number(value) * 1000;
  else if (HTTP_DATE_PATTERN.test(value)) {
    const answeredAt = Date.parse(headers?.date ?? '');
    ms = Date.parse(value) - (Number.isNaN(answeredAt) ? Date.now() : answeredAt);
  } else return undefined;
  return ms > 0 ? ms : undefined;
};

const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7e]+$/;

export const sendExpiryReminderEmail = async (
  deps: EmailSenderDeps,
  input: SendExpiryReminderEmailInput,
): Promise<EmailSendResult> => {
  let contact: EmailContact | null;
  try {
    contact = await deps.contacts.getEmailContact(input.userId);
  } catch {
    return failure('EMAIL_CONTACT_LOOKUP_FAILED', true);
  }

  const address = contact?.email?.trim();
  if (!address) return { outcome: 'SKIPPED', reason: 'NO_EMAIL' };
  if (contact?.isEmailVerified !== true)
    return { outcome: 'SKIPPED', reason: 'EMAIL_NOT_VERIFIED' };
  if (deps.isSuppressedAddress?.(address)) {
    return { outcome: 'SKIPPED', reason: 'DEV_TEST_RECIPIENT' };
  }

  if (input.idempotencyKey !== undefined && !IDEMPOTENCY_KEY_PATTERN.test(input.idempotencyKey)) {
    return failure('EMAIL_IDEMPOTENCY_KEY_REJECTED', false);
  }
  if (!deps.resend) return failure('EMAIL_PROVIDER_CONFIG', false);

  try {
    const response = await deps.resend.emails.send(
      {
        from: deps.from,
        to: address,
        subject: input.subject,
        html: input.html,
        ...(input.text !== undefined && { text: input.text }),
      },
      input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : undefined,
    );
    if (response.error) {
      const classified = classifyResendError(response.error);
      return failure(classified.code, classified.retryable, parseRetryAfterMs(response.headers));
    }
    const id = response.data?.id;
    return typeof id === 'string' && id !== ''
      ? { outcome: 'SENT', providerMessageId: id }
      : { outcome: 'SENT' };
  } catch {
    // The SDK reports API failures as `error`, so a throw is unexpected and the outcome unknown.
    return failure('EMAIL_UNKNOWN_ERROR', true);
  }
};

/** The slice of a Prisma client the contact store uses. */
export interface EmailContactDb {
  user: {
    findUnique(args: {
      where: { id: string };
      select: { email: true; isEmailVerified: true };
    }): PromiseLike<{ email: string | null; isEmailVerified: boolean } | null>;
  };
}

export const createPrismaEmailContactStore = (db: EmailContactDb): EmailContactStore => ({
  getEmailContact: async (userId): Promise<EmailContact | null> => {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { email: true, isEmailVerified: true },
    });
    return user ? { email: user.email, isEmailVerified: user.isEmailVerified } : null;
  },
});
