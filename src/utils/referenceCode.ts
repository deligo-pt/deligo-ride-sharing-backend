import { randomBytes } from 'crypto';
import { Prisma } from '@prisma/client';

/**
 * Human-readable reference codes for Customers, Drivers and TVDE Operators: `<PREFIX>-XXXXXXXX`
 * (eight uppercase hex characters).
 * They are for people (support, invoices, screens). Primary keys stay UUIDs, and nothing may use a
 * reference code as a foreign key.
 *
 * Every column also has a database default in the same shape, for rows the database itself creates.
 */

export const REFERENCE_PREFIXES = {
  customer: 'C',
  driver: 'D',
  operator: 'TO',
} as const;

export type ReferenceKind = keyof typeof REFERENCE_PREFIXES;

export const REFERENCE_CODE_ATTEMPTS = 5;

export const generateReferenceCode = (kind: ReferenceKind): string =>
  `${REFERENCE_PREFIXES[kind]}-${randomBytes(4).toString('hex').toUpperCase()}`;

const REFERENCE_COLUMNS = ['customerReference', 'driverReference', 'operatorReference'];

export const isReferenceCodeCollision = (err: unknown): boolean => {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return false;
  // Where the column name sits in `meta` depends on the driver adapter, so the whole of it is read.
  const meta = JSON.stringify(err.meta ?? {});
  return REFERENCE_COLUMNS.some((column) => meta.includes(column));
};

/**
 * Runs a write again, with fresh codes, when a code is already taken. Wrap the whole transaction:
 * after a unique violation PostgreSQL accepts nothing more in the same one.
 */
export const retryOnReferenceCollision = async <T>(write: () => Promise<T>): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write();
    } catch (err) {
      if (attempt >= REFERENCE_CODE_ATTEMPTS || !isReferenceCodeCollision(err)) throw err;
    }
  }
};
