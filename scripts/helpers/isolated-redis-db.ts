/**
 * Gives a test its own local Redis database, so it can clear its rate-limit counters without
 * touching any other key. Import it right after `./local-only-env` and before anything from `src/`:
 * the app reads REDIS_URL when it is first imported.
 *
 * If REDIS_URL names no database, database 14 is used. If it already names one, that choice is
 * kept and `isolatedRedisDb` reports it, so the test can refuse to delete anything from database 0.
 */
import './local-only-env';

const DEDICATED_DB = 14;

const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
if (url.pathname === '' || url.pathname === '/') {
  url.pathname = `/${DEDICATED_DB}`;
  process.env.REDIS_URL = url.toString();
}

export const isolatedRedisDb = Number(url.pathname.replace(/^\//, '')) || 0;
