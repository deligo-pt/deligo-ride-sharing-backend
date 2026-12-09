export const REDACTED = '[REDACTED]';

const SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  'password',
  'newpassword',
  'oldpassword',
  'currentpassword',
  'confirmpassword',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'otp',
  'secret',
  'clientsecret',
  'apikey',
  'authorization',
  'cookie',
  'setcookie',
]);

const SENSITIVE_SUFFIXES = ['password', 'token', 'secret'] as const;

const PERSONAL_KEYS: ReadonlySet<string> = new Set([
  'email',
  'phone',
  'phonenumber',
  'contactnumber',
  'firstname',
  'lastname',
  'fullname',
  'name',
  'nif',
  'nifnumber',
  'iban',
  'licensenumber',
  'licencenumber',
  'nationalid',
  'idnumber',
  'address',
  'registeredaddress',
  'dateofbirth',
  'birthdate',
  'fcmtoken',
  'referralcode',
  'imtdriverregistrationnumber',
]);

const PERSONAL_SUFFIXES = [
  'email',
  'phone',
  'url',
  'storagekey',
  'storagekeys',
  'documentnumber',
] as const;

const MAX_DEPTH = 8;

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[-_\s]/g, '');

/** A query parameter of a signed storage link. */
const isSignatureParam = (key: string): boolean => key.toLowerCase().startsWith('x-amz-');

export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key);
  return (
    SENSITIVE_KEYS.has(normalized) ||
    SENSITIVE_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
  );
}

export function redact(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? value.toString() : value;
  }
  if (depth >= MAX_DEPTH) return '[MAX_DEPTH]';
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);

  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1, seen));

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) {
    out[key] = isSensitiveKey(key) ? REDACTED : redact(val, depth + 1, seen);
  }
  return out;
}

const isPersonalKey = (key: string): boolean => {
  const normalized = normalizeKey(key);
  return (
    PERSONAL_KEYS.has(normalized) ||
    PERSONAL_SUFFIXES.some((suffix) => normalized.endsWith(suffix)) ||
    isSignatureParam(key)
  );
};

/**
 * `redact`, plus personal fields hidden by name and any e-mail address or phone number left in a
 * string value. For what is written to logs and the error table.
 */
export function redactForLog(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (typeof value === 'string') return redactContacts(value);
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? value.toString() : value;
  }
  if (depth >= MAX_DEPTH) return '[MAX_DEPTH]';
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);

  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => redactForLog(item, depth + 1, seen));

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) {
    out[key] =
      isSensitiveKey(key) || isPersonalKey(key) ? REDACTED : redactForLog(val, depth + 1, seen);
  }
  return out;
}

/** The whole query of a signed link goes; its path is left to the storage key rule. */
const maskSignedUrls = (text: string): string =>
  text
    .replace(/https?:\/\/[^\s"'<>]+/gi, (url) =>
      /x-amz-/i.test(url) && url.includes('?')
        ? `${url.slice(0, url.indexOf('?'))}?${REDACTED}`
        : url,
    )
    // A signature quoted without its URL.
    .replace(/(x-amz-(?:signature|credential|security-token)=)[^&\s"'<>[]+/gi, `$1${REDACTED}`);

/** Private Driver Document keys. API paths under /driver-documents/ do not match. */
const STORAGE_KEY =
  /driver-documents\/[^/\s"'<>?]+\/(?:DRIVING_LICENCE|IDENTITY_DOCUMENT|DRIVER_SELFIE|PROOF_OF_ADDRESS|TAX_ID)\/[^\s"'<>?]+/g;

/** `documentNumber: "..."` and the like, as database and parser errors quote them. */
const QUOTED_FIELD =
  /((?:storageKey|documentNumber|imtDriverRegistrationNumber)["']?\s*[:=]\s*)(["'])[^"']*\2/gi;

/**
 * Masks what can be recognised in free text, such as a provider's error message: email addresses,
 * phone numbers, signed link queries, private storage keys and quoted document numbers. A document
 * number written bare in a sentence cannot be recognised.
 */
export function redactContacts(text: string): string {
  return maskSignedUrls(text)
    .replace(STORAGE_KEY, REDACTED)
    .replace(QUOTED_FIELD, `$1$2${REDACTED}$2`)
    .replace(/[^\s@<>"'(),:;=]+@[^\s@<>"'(),:;=]+|\+\d{7,15}/g, REDACTED);
}

export function redactUrl(url: string): string {
  const queryStart = url.indexOf('?');
  if (queryStart === -1) return url;

  const hashStart = url.indexOf('#', queryStart);
  const query = url.slice(queryStart + 1, hashStart === -1 ? undefined : hashStart);
  const suffix = hashStart === -1 ? '' : url.slice(hashStart);

  const cleaned = query
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=');
      if (eq === -1) return pair;
      let key = pair.slice(0, eq);
      try {
        key = decodeURIComponent(key);
      } catch {
        /* keep raw key */
      }
      return isSensitiveKey(key) || isSignatureParam(key)
        ? `${pair.slice(0, eq)}=${REDACTED}`
        : pair;
    })
    .join('&');

  return `${url.slice(0, queryStart)}?${cleaned}${suffix}`;
}
