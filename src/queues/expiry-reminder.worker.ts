import { config } from '../config';
import prisma from '../config/db';
import {
  describeExpiryReminderAudience,
  parseExpiryReminderAudience,
} from '../modules/expiry-reminder/expiry-reminder.audience';
import {
  createExpiryReminderEmailDeps,
  createExpiryReminderPushDeps,
} from '../modules/expiry-reminder/expiry-reminder.providers';
import { createExpiryReminderRuntime, type ExpiryReminderRuntime } from './expiry-reminder.runtime';
import { bullmqConnection } from './ride.queue';

export const startExpiryReminderWorkers = async (): Promise<ExpiryReminderRuntime | null> => {
  if (!config.expiryReminders.enabled) {
    console.info('ℹ️ Expiry reminders disabled (set ENABLE_EXPIRY_REMINDERS=true to enable)');
    return null;
  }
  const audience = parseExpiryReminderAudience(
    config.expiryReminders.recipients,
    config.isProduction,
  );
  const runtime = createExpiryReminderRuntime({
    audience,
    connection: bullmqConnection,
    db: prisma,
    now: () => new Date(),
    push: createExpiryReminderPushDeps(),
    email: createExpiryReminderEmailDeps(),
    log: (message) => console.info(`[ExpiryReminder] ${message}`),
  });
  await runtime.schedule();
  console.info(
    `⏰ Expiry reminder workers started (reconcile every 15 minutes), ` +
      `sending to: ${describeExpiryReminderAudience(audience)}`,
  );
  return runtime;
};
