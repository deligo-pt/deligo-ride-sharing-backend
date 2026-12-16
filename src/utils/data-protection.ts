import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { config } from '../config';
import { AppError } from './errors';

/**
 * Application-level encryption of stored personal identifiers (AES-256-GCM) and the keyed hash used
 * to find duplicates. Both keys are derived from DATA_ENCRYPTION_KEY. Production has no fallback.
 */

const VERSION = 'v1';

const masterKey = (): Buffer => {
  const configured = config.security.dataEncryptionKey;
  if (configured) return Buffer.from(configured, 'base64');
  if (config.isProduction) {
    // Production start-up refuses a missing key (see config/env.ts); this is the last line.
    throw new AppError(
      'This feature is temporarily unavailable.',
      503,
      'CUSTOMER_CONTACT_ENCRYPTION_UNAVAILABLE',
    );
  }
  // Local development and tests only: a fixed key, so nobody has to configure one.
  return Buffer.alloc(32, 'deligo-local-development-only-key');
};

const derive = (purpose: string): Buffer =>
  Buffer.from(hkdfSync('sha256', masterKey(), Buffer.alloc(0), purpose, 32));

export const encryptValue = (plain: string): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derive('encrypt'), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), body]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64')))
    .join(':');
};

export const decryptValue = (stored: string): string => {
  const [version, iv, tag, body] = stored.split(':');
  if (version !== VERSION || !iv || !tag || body === undefined) {
    throw new Error('Unknown encrypted value format');
  }
  const decipher = createDecipheriv('aes-256-gcm', derive('encrypt'), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString(
    'utf8',
  );
};

export const hashValue = (plain: string): string =>
  createHmac('sha256', derive('hash')).update(plain).digest('hex');
