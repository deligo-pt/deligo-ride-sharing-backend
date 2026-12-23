/**
 * Test-only in-memory Redis stand-in for the association integration suite.
 *
 * The suite exercises authentication and the shared rate limiter, which touch a small Redis command
 * surface (GET/SET/MGET/DEL/KEYS/EVAL and a few counters). Running a real Redis is not required for
 * the association logic, so the suite installs this stand-in before importing the app.
 *
 * This does NOT test Redis itself. Other integration scripts in this repository remain the place
 * where a real Redis connection is exercised.
 */
import Module from 'node:module';

// The second factor of an administrator sign-in needs its short-lived tokens to be read back.
const mfaKeys = new Map<string, string>();

class FakeRedis {
  on(): this {
    return this;
  }

  async get(key: string): Promise<string | null> {
    return mfaKeys.get(key) ?? null;
  }

  async set(key: string, value: unknown): Promise<'OK'> {
    if (String(key).startsWith('auth:mfa-')) mfaKeys.set(key, String(value));
    return 'OK';
  }

  /** Only the MFA attempt counter uses a transaction; every attempt counts as the first. */
  multi() {
    const transaction = {
      set: () => transaction,
      incr: () => transaction,
      exec: async () => [
        [null, 'OK'],
        [null, 1],
      ],
    };
    return transaction;
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    return keys.map(() => null);
  }

  async del(...keys: string[]): Promise<number> {
    for (const key of keys) mfaKeys.delete(key);
    return 1;
  }

  async keys(): Promise<string[]> {
    return [];
  }

  /** The rate limiter's Lua script returns [count, ttl]. One allowed request is enough here. */
  async eval(): Promise<[number, number]> {
    return [1, 60_000];
  }

  async decr(): Promise<number> {
    return 0;
  }

  async incr(): Promise<number> {
    return 1;
  }

  async expire(): Promise<number> {
    return 1;
  }

  async pexpire(): Promise<number> {
    return 1;
  }

  async geoadd(): Promise<number> {
    return 1;
  }

  async geosearch(): Promise<string[]> {
    return [];
  }

  async smembers(): Promise<string[]> {
    return [];
  }

  async zrem(): Promise<number> {
    return 1;
  }

  async zscore(): Promise<string | null> {
    return null;
  }

  async exists(): Promise<number> {
    return 0;
  }

  async disconnect(): Promise<void> {
    // no-op
  }

  async quit(): Promise<'OK'> {
    return 'OK';
  }
}

let installed = false;

export const installFakeRedis = (): void => {
  if (installed) return;
  installed = true;

  const moduleWithLoad = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const originalLoad = moduleWithLoad._load;

  moduleWithLoad._load = function (request: string, parent: unknown, isMain: boolean): unknown {
    if (request === 'ioredis') {
      return { __esModule: true, default: FakeRedis };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
};
