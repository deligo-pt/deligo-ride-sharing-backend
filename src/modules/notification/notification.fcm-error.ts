/**
 * The FCM error that means the stored Firebase Installation ID (FID) is dead and must be cleared.
 * Pure (no Firebase, database or config import) so NotificationService and the expiry-reminder push
 * sender share ONE definition.
 */
export const isInvalidTokenError = (err: unknown): boolean =>
  (err as { code?: unknown } | null | undefined)?.code ===
  'messaging/installation-id-not-registered';
