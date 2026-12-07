/**
 * FCM errors that mean the stored registration token is dead and must be cleared. Pure (no
 * Firebase, database or config import) so NotificationService and the expiry-reminder push sender
 * share ONE definition. Moved verbatim out of notification.service.ts, behaviour unchanged.
 */
export const isInvalidTokenError = (err: unknown): boolean => {
  const { code = '', message = '' } = (err ?? {}) as { code?: string; message?: string };
  return (
    code === 'messaging/registration-token-not-registered' ||
    code === 'messaging/invalid-registration-token' ||
    (code === 'messaging/invalid-argument' && /registration token/i.test(message))
  );
};
