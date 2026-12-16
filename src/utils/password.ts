import { hash, verify } from '@node-rs/argon2';
import bcrypt from 'bcrypt';
import { config } from '../config';

/**
 * Password hashing (Authentication spec 4.3): Argon2id, with its parameters stored in the PHC string.
 * Hashes written before this was introduced are bcrypt; they still verify, and are replaced at the
 * next successful password login, so nobody has to reset a password.
 */

// The library's default variant is Argon2id.
const argonOptions = () => ({
  memoryCost: config.argon2.memoryKib,
  timeCost: config.argon2.iterations,
  parallelism: config.argon2.parallelism,
});

export const hashPassword = (password: string): Promise<string> => hash(password, argonOptions());

/** False for a wrong password and for a hash that cannot be read. */
export const verifyPassword = async (password: string, stored: string): Promise<boolean> => {
  try {
    if (stored.startsWith('$argon2')) return await verify(stored, password);
    return await bcrypt.compare(password, stored);
  } catch {
    return false;
  }
};

/** True for a legacy bcrypt hash and for Argon2id written with weaker parameters than today's. */
export const needsRehash = (stored: string): boolean => {
  const match = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(stored);
  if (!match) return true;
  const [memory, iterations, parallelism] = match.slice(1).map(Number);
  return (
    memory < config.argon2.memoryKib ||
    iterations < config.argon2.iterations ||
    parallelism < config.argon2.parallelism
  );
};

/**
 * A failed password check answers no sooner than this. An unknown address, a legacy bcrypt hash and
 * an Argon2id hash cost different amounts of work; the floor keeps that from being measurable.
 */
export const FAILED_PASSWORD_CHECK_FLOOR_MS = 400;

export const padFailedCheck = async (startedAtMs: number): Promise<void> => {
  const remaining = FAILED_PASSWORD_CHECK_FLOOR_MS - (Date.now() - startedAtMs);
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
};
