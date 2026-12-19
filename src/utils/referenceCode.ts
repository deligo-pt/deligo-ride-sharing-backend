import { randomBytes } from 'crypto';
import { Prisma } from '@prisma/client';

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
  const meta = JSON.stringify(err.meta ?? {});
  return REFERENCE_COLUMNS.some((column) => meta.includes(column));
};

export const retryOnReferenceCollision = async <T>(write: () => Promise<T>): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write();
    } catch (err) {
      if (attempt >= REFERENCE_CODE_ATTEMPTS || !isReferenceCodeCollision(err)) throw err;
    }
  }
};
