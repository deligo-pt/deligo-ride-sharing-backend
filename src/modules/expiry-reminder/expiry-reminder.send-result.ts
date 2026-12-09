/**
 * Part 11, Step 5.5: the typed outcome every expiry-reminder sender returns.
 *
 * A sender never throws for a delivery problem and never returns a raw provider error, an email
 * address, a push token or any message text: only one of these four shapes, so the (later)
 * delivery step can map it straight onto a ledger status.
 *
 *   SENT     the provider ACCEPTED the message. This is acceptance, not delivery: no push or email
 *            provider can promise the user saw it, and a crash after acceptance cannot be told
 *            apart from one before it (see the idempotency notes in expiry-reminder.email.ts).
 *   SKIPPED  the recipient has no usable channel data. Nothing was sent and retrying cannot help
 *            until the recipient's data changes. Not an error.
 *   FAILED   the provider (or its configuration) rejected or could not take the message.
 *            `retryable: true`  transient: the same send may succeed later (rate limit, outage,
 *                               network). The caller bounds the attempts.
 *            `retryable: false` permanent: retrying the same send cannot succeed.
 *            `code` is a fixed machine-readable string, safe to store and log.
 *            `retryAfterMs`     the wait the provider asked for, when it said.
 */
export type ExpiryReminderSendResult<Reason extends string, Code extends string> =
  | { outcome: 'SENT'; providerMessageId?: string }
  | { outcome: 'SKIPPED'; reason: Reason }
  | ExpiryReminderFailure<Code>;

export type ExpiryReminderFailure<Code extends string> = {
  outcome: 'FAILED';
  retryable: boolean;
  code: Code;
  retryAfterMs?: number;
};

export const failure = <Code extends string>(
  code: Code,
  retryable: boolean,
  retryAfterMs?: number,
): ExpiryReminderFailure<Code> => ({
  outcome: 'FAILED',
  retryable,
  code,
  ...(retryAfterMs !== undefined && { retryAfterMs }),
});
