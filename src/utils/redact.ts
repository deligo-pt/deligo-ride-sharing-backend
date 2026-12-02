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

/**
 * Personal data that has no business in an error log: it identifies a person, and the log outlives
 * the request. Used with `redactForLog`, never by the API-facing `redact` (which only hides secrets).
 */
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
]);

const PERSONAL_SUFFIXES = ['email', 'phone', 'url'] as const;

const MAX_DEPTH = 8;

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[-_\s]/g, '');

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
    PERSONAL_KEYS.has(normalized) || PERSONAL_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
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

/** Masks email addresses and phone numbers in free text, such as a provider's error message. */
export function redactContacts(text: string): string {
  return text.replace(/[^\s@<>"'(),:;=]+@[^\s@<>"'(),:;=]+|\+\d{7,15}/g, REDACTED);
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
      return isSensitiveKey(key) ? `${pair.slice(0, eq)}=${REDACTED}` : pair;
    })
    .join('&');

  return `${url.slice(0, queryStart)}?${cleaned}${suffix}`;
}
