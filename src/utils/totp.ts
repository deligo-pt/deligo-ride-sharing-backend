import crypto from 'node:crypto';

/** Time-based one-time passwords (RFC 6238): HMAC-SHA1, 30 second steps, 6 digits. */

const STEP_SECONDS = 30;
const DIGITS = 6;
/** Steps accepted on either side of the current one, for clock drift. */
const WINDOW = 1;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const base32Encode = (bytes: Buffer): string => {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
};

export const base32Decode = (text: string): Buffer => {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text.toUpperCase().replace(/=+$/, '')) {
    const index = BASE32.indexOf(char);
    if (index === -1) throw new Error('Invalid base32 value');
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
};

/** 160 bits, the size RFC 4226 recommends. */
export const generateTotpSecret = (): string => base32Encode(crypto.randomBytes(20));

export const totpStep = (atMs: number = Date.now()): number =>
  Math.floor(atMs / 1000 / STEP_SECONDS);

export const totpCode = (secret: string, step: number): string => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
};

/**
 * The time step `code` belongs to, or null. `afterStep` is the last step already used: a code is
 * accepted once, so one seen over someone's shoulder cannot be replayed.
 */
export const matchTotp = (
  secret: string,
  code: string,
  afterStep: number | null,
  atMs: number = Date.now(),
): number | null => {
  if (!/^\d{6}$/.test(code)) return null;
  const now = totpStep(atMs);
  for (let step = now - WINDOW; step <= now + WINDOW; step += 1) {
    if (afterStep !== null && step <= afterStep) continue;
    if (crypto.timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(code))) return step;
  }
  return null;
};

export const otpauthUrl = (secret: string, account: string, issuer = 'Deligo'): string =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}` +
  `&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
