/**
 * Part 11, Step 5.5: production wiring of the expiry-reminder senders to the app's existing
 * Firebase Admin, Prisma and Resend configuration.
 *
 * Kept apart from the sender logic so that logic stays free of config, Firebase and database
 * imports and can be tested with stubs. Importing this file loads the app config and initialises
 * Firebase (as `NotificationService` does), so nothing in a test imports it. Used by
 * src/queues/expiry-reminder.worker.ts.
 */
import { getMessaging } from 'firebase-admin/messaging';
import { Resend } from 'resend';
import { config } from '../../config';
import prisma from '../../config/db';
import { isDevTestRecipient } from '../../utils/devTestRecipient';
import { firebaseApp } from '../../utils/firebase';
import { createPrismaEmailContactStore, type EmailSenderDeps } from './expiry-reminder.email';
import { createPrismaPushTokenStore, type PushSenderDeps } from './expiry-reminder.push';

export const createExpiryReminderPushDeps = (): PushSenderDeps => ({
  messaging: getMessaging(firebaseApp),
  tokens: createPrismaPushTokenStore(prisma),
});

/** `resend` is null when RESEND_API_KEY is not set: the sender then reports a config failure. */
export const createExpiryReminderEmailDeps = (): EmailSenderDeps => ({
  resend: config.resend.apiKey ? new Resend(config.resend.apiKey) : null,
  from: config.email.fromAddress,
  contacts: createPrismaEmailContactStore(prisma),
  isSuppressedAddress: isDevTestRecipient,
});
