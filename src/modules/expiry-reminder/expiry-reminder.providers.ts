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
import { callProvider } from '../../infrastructure/providers/provider.client';
import { isDevTestRecipient } from '../../utils/devTestRecipient';
import { firebaseApp } from '../../utils/firebase';
import { createPrismaEmailContactStore, type EmailSenderDeps } from './expiry-reminder.email';
import { createPrismaPushTokenStore, type PushSenderDeps } from './expiry-reminder.push';

// Measured only: the delivery ledger already decides when a reminder is sent again.
const measured = { operation: 'expiry-reminder', protect: false } as const;

export const createExpiryReminderPushDeps = (): PushSenderDeps => ({
  messaging: {
    send: (message) =>
      callProvider({ provider: 'FCM_PUSH', ...measured }, () =>
        getMessaging(firebaseApp).send(message),
      ),
  },
  tokens: createPrismaPushTokenStore(prisma),
});

/** `resend` is null when RESEND_API_KEY is not set: the sender then reports a config failure. */
export const createExpiryReminderEmailDeps = (): EmailSenderDeps => {
  const resend = config.resend.apiKey ? new Resend(config.resend.apiKey) : null;
  return {
    resend: resend && {
      emails: {
        send: (payload, options) =>
          callProvider({ provider: 'RESEND_EMAIL', ...measured }, () =>
            resend.emails.send(payload, options),
          ),
      },
    },
    from: config.email.fromAddress,
    contacts: createPrismaEmailContactStore(prisma),
    isSuppressedAddress: isDevTestRecipient,
  };
};
