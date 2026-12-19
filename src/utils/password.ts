import { hash, verify } from '@node-rs/argon2';
import bcrypt from 'bcrypt';
import { config } from '../config';

const argonOptions = () => ({
  memoryCost: config.argon2.memoryKib,
  timeCost: config.argon2.iterations,
  parallelism: config.argon2.parallelism,
});

export const hashPassword = (password: string): Promise<string> => hash(password, argonOptions());

export const verifyPassword = async (password: string, stored: string): Promise<boolean> => {
  try {
    if (stored.startsWith('$argon2')) return await verify(stored, password);
    return await bcrypt.compare(password, stored);
  } catch {
    return false;
  }
};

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

export const FAILED_PASSWORD_CHECK_FLOOR_MS = 400;

export const padFailedCheck = async (startedAtMs: number): Promise<void> => {
  const remaining = FAILED_PASSWORD_CHECK_FLOOR_MS - (Date.now() - startedAtMs);
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
};
