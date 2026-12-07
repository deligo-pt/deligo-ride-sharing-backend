/**
 * The rules a script must satisfy before it may write data. Pure: no imports with side effects, no
 * process.exit, no reading of files. `local-only-env.ts` applies them to `process.env`, and
 * `test-safety.ts` calls them directly with made-up environments.
 */

export const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1']);

/**
 * A database an integration test may write to must be named with this prefix. "Any database on
 * localhost" is not enough: a developer's real local database is on localhost too.
 */
export const THROWAWAY_DB_PREFIX = 'throwaway';

export type GuardEnv = Readonly<Record<string, string | undefined>>;

interface ParsedConnection {
  hosts: string[];
  database: string;
  protocol: string;
}

const parseConnection = (value: string): ParsedConnection => {
  const url = new URL(value);
  // `?host=` (node-postgres, ioredis style) can override the host in the authority part.
  const overrides = url.searchParams.getAll('host');
  return {
    hosts: overrides.length > 0 ? overrides : [url.hostname],
    database: decodeURIComponent(url.pathname.replace(/^\//, '')),
    protocol: url.protocol,
  };
};

const checkHosts = (name: string, hosts: string[], problems: string[]): void => {
  if (!hosts.every((host) => LOCAL_HOSTS.has(host.toLowerCase()))) {
    problems.push(`${name} must point to localhost or 127.0.0.1`);
  }
};

const checkPostgres = (name: string, value: string | undefined, problems: string[]): void => {
  if (!value) {
    problems.push(`${name} is missing`);
    return;
  }
  let connection: ParsedConnection;
  try {
    connection = parseConnection(value);
  } catch {
    problems.push(`${name} is not a valid URL`);
    return;
  }
  if (connection.protocol !== 'postgresql:' && connection.protocol !== 'postgres:') {
    problems.push(`${name} must be a postgresql:// URL`);
  }
  checkHosts(name, connection.hosts, problems);
  if (!connection.database.toLowerCase().startsWith(THROWAWAY_DB_PREFIX)) {
    problems.push(
      `${name} must name a throwaway database (its name must start with "${THROWAWAY_DB_PREFIX}")`,
    );
  }
};

/** Returns every reason the environment is not a safe, local, throwaway test environment. */
export const evaluateLocalOnlyEnv = (env: GuardEnv): string[] => {
  const problems: string[] = [];

  if (env.NODE_ENV !== 'development') {
    problems.push(
      env.NODE_ENV === 'production'
        ? 'NODE_ENV is "production"; it must be "development"'
        : 'NODE_ENV must be "development"',
    );
  }

  checkPostgres('DATABASE_URL', env.DATABASE_URL, problems);
  // The Prisma CLI prefers DIRECT_URL, so a hosted DIRECT_URL would redirect any migration command.
  if (env.DIRECT_URL) checkPostgres('DIRECT_URL', env.DIRECT_URL, problems);

  const redisUrl = env.REDIS_URL ?? 'redis://localhost:6379';
  try {
    checkHosts('REDIS_URL', parseConnection(redisUrl).hosts, problems);
  } catch {
    problems.push('REDIS_URL is not a valid URL');
  }

  return problems;
};

/** True only for a URL whose host is this machine. Anything unparsable is treated as external. */
export const isLocalUrl = (value: string): boolean => {
  try {
    return LOCAL_HOSTS.has(new URL(value).hostname.toLowerCase());
  } catch {
    return false;
  }
};
