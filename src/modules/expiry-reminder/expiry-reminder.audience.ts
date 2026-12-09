/**
 * Part 11, pre-enable hardening: who the expiry reminder workers may notify.
 *
 * This is a second switch behind `ENABLE_EXPIRY_REMINDERS`, set by `EXPIRY_REMINDER_RECIPIENTS`:
 *   unset / empty   nobody. The ledger fills up, nothing is sent ("observe" mode).
 *   id1,id2,...     only these user ids (development, staging, a first production trial).
 *   all             everyone, and only when NODE_ENV=production; elsewhere it means nobody.
 *
 * A row for anyone else is HELD: nothing is sent and nothing is written, so a developer machine
 * pointed at a shared database neither notifies its users nor uses up their reminders. Nobody's
 * notification is ever redirected. It applies to Push and Email alike. A staging server that runs
 * with NODE_ENV=production must list ids and never say "all".
 *
 * Pure: no config, database or provider.
 */
export type ExpiryReminderAudience = 'ALL' | ReadonlySet<string>;

export const parseExpiryReminderAudience = (
  value: string | undefined,
  isProduction: boolean,
): ExpiryReminderAudience => {
  const entries = (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 1 && entries[0].toLowerCase() === 'all') {
    return isProduction ? 'ALL' : new Set<string>();
  }
  return new Set(entries);
};

export const isInAudience = (audience: ExpiryReminderAudience, userId: string): boolean =>
  audience === 'ALL' || audience.has(userId);

/** For the start-up log: a count, never the ids. */
export const describeExpiryReminderAudience = (audience: ExpiryReminderAudience): string => {
  if (audience === 'ALL') return 'everyone';
  if (audience.size === 0) return 'nobody (rows are recorded, nothing is sent)';
  return `${audience.size} allow-listed user(s)`;
};
