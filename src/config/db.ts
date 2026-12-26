import 'dotenv/config';
import { PrismaClient, Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { config } from './index';
import { log } from '../infrastructure/monitoring/logger';
import { dbErrors, dbQueryDuration, dbSlowQueries } from '../infrastructure/monitoring/metrics';
import { recordSpan } from '../infrastructure/monitoring/tracing';

const SOFT_DELETE_MODELS = new Set(['User', 'Ride', 'SupportTicket', 'PromoCode']);

function withNotDeleted(model: string, args: Record<string, unknown>): Record<string, unknown> {
  if (!SOFT_DELETE_MODELS.has(model)) return args;
  const where = (args.where ?? {}) as Record<string, unknown>;
  if (where['isDeleted'] === true) return args;
  return { ...args, where: { ...where, isDeleted: false } };
}

const softDeleteExtension = Prisma.defineExtension({
  name: 'softDelete',
  query: {
    $allModels: {
      async delete({ model, operation, args, query }) {
        void operation;
        void model;
        return query(args);
      },

      async deleteMany({ model, operation, args, query }) {
        void operation;
        void model;
        return query(args);
      },

      async findUnique({ model, operation, args, query }) {
        void operation;
        return query(withNotDeleted(model, args) as typeof args);
      },

      async findFirst({ model, operation, args, query }) {
        void operation;
        return query(withNotDeleted(model, args));
      },

      async findMany({ model, operation, args, query }) {
        void operation;
        return query(withNotDeleted(model, args));
      },

      async count({ model, operation, args, query }) {
        void operation;
        return query(withNotDeleted(model, args));
      },
    },
  },
});

/** `fid` is a device address: it is left out of every user row unless a query selects it. */
const OMIT = { user: { fid: true } } as const;

function createBaseClient() {
  const { url, poolMax, connectionTimeoutMs, logQueries, slowQueryMs } = config.database;
  const client = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: url,
      max: poolMax,
      connectionTimeoutMillis: connectionTimeoutMs,
    }),
    omit: OMIT,
    log: [
      { emit: 'event', level: 'query' },
      { emit: 'event', level: 'error' },
      { emit: 'stdout', level: 'warn' },
      { emit: 'stdout', level: 'error' },
      ...(logQueries ? [{ emit: 'stdout' as const, level: 'query' as const }] : []),
    ],
  });

  client.$on('query', ({ duration, query }) => {
    dbQueryDuration.observe(duration / 1_000);
    recordSpan('db.query', duration);
    if (slowQueryMs === 0 || duration < slowQueryMs) return;
    dbSlowQueries.inc();
    // The statement only: parameters can hold personal data.
    log('warn', 'db.slow_query', { durationMs: duration, statement: query.slice(0, 1_000) });
  });
  client.$on('error', () => dbErrors.inc());
  return client;
}

function buildExtendedClient(base: ReturnType<typeof createBaseClient>) {
  return base.$extends(softDeleteExtension);
}

type ExtendedPrismaClient = ReturnType<typeof buildExtendedClient>;

declare global {
  var __prisma: ExtendedPrismaClient | undefined;
}

function createPrismaClient(): ExtendedPrismaClient {
  return buildExtendedClient(createBaseClient());
}

const prisma: ExtendedPrismaClient = global.__prisma ?? createPrismaClient();

if (!config.isProduction) {
  global.__prisma = prisma;
}

type TransactionClient = Parameters<Parameters<ExtendedPrismaClient['$transaction']>[0]>[0];

export default prisma;
export type { ExtendedPrismaClient, TransactionClient };
