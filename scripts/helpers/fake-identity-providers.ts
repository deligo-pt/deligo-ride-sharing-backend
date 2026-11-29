// Import after './local-only-env' and before anything from src/: it must run before the app reads
// its configuration and before the auth service asks `jose` for Apple's public keys.
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

export const APPLE_TEST_AUDIENCE = 'com.deligo.test.app';
const APPLE_ISSUER = 'https://appleid.apple.com';

// Override anything loaded from .env: no real mail, and placeholder provider credentials.
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.APPLE_CLIENT_ID = APPLE_TEST_AUDIENCE;
process.env.APPLE_BUNDLE_ID = '';
process.env.GOOGLE_CLIENT_ID = 'local-test.apps.googleusercontent.com';
process.env.FACEBOOK_APP_ID = 'local-test-facebook-app';
process.env.FACEBOOK_APP_SECRET = 'local-test-facebook-secret';
// A stale setting must have no effect: demo mode no longer exists.
process.env.APPLE_DEMO_MODE = 'true';

const appleKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const attackerKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

/** Every key-set URL the application asked for, so tests can check it is Apple's. */
export const requestedKeySetUrls: string[] = [];

// Only Apple's key download is replaced (by a local test key). Signature, issuer, audience and
// expiry are still checked by the real `jose.jwtVerify`.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the module object is patched
const jose = require('jose') as Record<string, unknown>;
require.cache[require.resolve('jose')]!.exports = {
  ...jose,
  createRemoteJWKSet: (url: URL) => {
    requestedKeySetUrls.push(url.href);
    return () => Promise.resolve(appleKeys.publicKey);
  },
};

export interface AppleTokenOptions {
  sub: string;
  email?: string;
  audience?: string;
  issuer?: string;
  expiresInSeconds?: number;
  signWithAttackerKey?: boolean;
  /** Apple's `email_verified` claim. Defaults to true. */
  emailVerified?: boolean;
}

export const signAppleToken = (options: AppleTokenOptions): string =>
  jwt.sign(
    {
      sub: options.sub,
      ...(options.email
        ? { email: options.email, email_verified: String(options.emailVerified ?? true) }
        : {}),
    },
    options.signWithAttackerKey ? attackerKeys.privateKey : appleKeys.privateKey,
    {
      algorithm: 'RS256',
      issuer: options.issuer ?? APPLE_ISSUER,
      audience: options.audience ?? APPLE_TEST_AUDIENCE,
      expiresIn: options.expiresInSeconds ?? 300,
    },
  );
