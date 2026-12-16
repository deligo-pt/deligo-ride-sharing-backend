/**
 * Part 11, Step 5.4: batched recipient resolution for expiry candidates.
 *
 * Answers, per candidate: which users are ALLOWED to receive this reminder, why, and in which
 * language. It does not decide whether Push or Email is available (no FCM token or email address
 * is read), creates no ledger rows, enqueues nothing and writes nothing: only `findMany` SELECTs.
 *
 * Recipient policy (approved):
 *   DRIVER_DOCUMENT    the Driver (DRIVER_SELF), plus, when the Driver has an ACTIVE
 *                      DriverOperatorAssociation, every eligible ACTIVE Fleet Manager of THAT
 *                      Operator (FLEET_MANAGER); when that Operator has none, its owner instead
 *                      (OPERATOR_OWNER). PENDING / SUSPENDED / no association: the Driver only.
 *   OPERATOR_DOCUMENT  the Operator owner only.
 *   OPERATOR_LICENCE   the Operator owner and every eligible ACTIVE Fleet Manager of that Operator;
 *                      never a Driver.
 *
 * Eligibility is stricter than sign-in: the user must be ACTIVE, not deleted and hold the exact
 * role of the relationship (the predicates mirror operator.access.ts: an owner is
 * `TvdeOperator.userId` with role TVDE_OPERATOR; a Fleet Manager has an ACTIVE `OperatorMember` of
 * that Operator and role FLEET_MANAGER). The Operator's own status is not part of the approved
 * policy and is not filtered here.
 *
 * Batching. Candidates are processed in chunks (default 500). A chunk costs at most FIVE SELECTs
 * in three rounds, whatever its size, and a query is skipped when its id set is empty:
 *   round 1   DriverProfile (eligible Driver user)       DriverOperatorAssociation (ACTIVE)
 *   round 2   TvdeOperator (eligible owner user)         OperatorMember (ACTIVE, eligible FLEET_MANAGER)
 *   round 3   User.preferredLanguage of the chosen recipients, and nothing else about them
 * Eligibility is a relation filter inside each query (a join, not a second query); the queries
 * select ids only, so no nested relation load (which Prisma would issue as extra queries) is used.
 * Only the Operators a candidate needs are loaded, so unrelated members are never read. The policy
 * itself is applied in plain code, so it is deterministic.
 *
 * Output. One entry per input candidate, in input order. Recipients of a candidate are unique by
 * `userId` and ordered DRIVER_SELF, OPERATOR_OWNER, FLEET_MANAGER, then by `userId`.
 */
import { ExpiryReminderRecipientReason, PreferredLanguage } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import type { ExpiryCandidate } from './expiry-reminder.candidate';

export interface ExpiryRecipient {
  userId: string;
  recipientReason: ExpiryReminderRecipientReason;
  /** `User.preferredLanguage`, or the default when unset: the language to snapshot. */
  language: PreferredLanguage;
}

export interface ResolvedExpiryCandidate {
  candidate: ExpiryCandidate;
  recipients: ExpiryRecipient[];
}

export const DEFAULT_RECIPIENT_BATCH_SIZE = 500;
export const MAX_RECIPIENT_BATCH_SIZE = 1000;
export const DEFAULT_REMINDER_LANGUAGE: PreferredLanguage = PreferredLanguage.EN;

export interface ResolveExpiryRecipientsOptions {
  /** Candidates per chunk, 1..1000 (default 500). Bounds the `IN (...)` lists. */
  batchSize?: number;
}

type FindMany<Args, Row> = { findMany(args: Args): PromiseLike<Row[]> };

/** The only calls the resolver makes: five `findMany`s (plain, extended or transaction client). */
export interface ExpiryRecipientDb {
  driverProfile: FindMany<
    {
      where: Prisma.DriverProfileWhereInput;
      select: { id: true; userId: true };
      orderBy: Prisma.DriverProfileOrderByWithRelationInput[];
    },
    { id: string; userId: string | null }
  >;
  driverOperatorAssociation: FindMany<
    {
      where: Prisma.DriverOperatorAssociationWhereInput;
      select: { driverProfileId: true; tvdeOperatorId: true };
      orderBy: Prisma.DriverOperatorAssociationOrderByWithRelationInput[];
    },
    { driverProfileId: string; tvdeOperatorId: string }
  >;
  tvdeOperator: FindMany<
    {
      where: Prisma.TvdeOperatorWhereInput;
      select: { id: true; userId: true };
      orderBy: Prisma.TvdeOperatorOrderByWithRelationInput[];
    },
    { id: string; userId: string }
  >;
  operatorMember: FindMany<
    {
      where: Prisma.OperatorMemberWhereInput;
      select: { tvdeOperatorId: true; userId: true };
      orderBy: Prisma.OperatorMemberOrderByWithRelationInput[];
    },
    { tvdeOperatorId: string; userId: string | null }
  >;
  user: FindMany<
    {
      where: Prisma.UserWhereInput;
      select: { id: true; preferredLanguage: true };
      orderBy: Prisma.UserOrderByWithRelationInput[];
    },
    { id: string; preferredLanguage: PreferredLanguage | null }
  >;
}

/** An account that may receive a reminder at all: ACTIVE and not deleted (plus the exact role). */
const eligibleUser = (role: 'DRIVER' | 'TVDE_OPERATOR' | 'FLEET_MANAGER') =>
  ({ role, status: 'ACTIVE', isDeleted: false }) as const;

const REASON_RANK: Record<ExpiryReminderRecipientReason, number> = {
  [ExpiryReminderRecipientReason.DRIVER_SELF]: 0,
  [ExpiryReminderRecipientReason.OPERATOR_OWNER]: 1,
  [ExpiryReminderRecipientReason.FLEET_MANAGER]: 2,
};

const resolveBatchSize = (batchSize: number | undefined): number => {
  const size = batchSize ?? DEFAULT_RECIPIENT_BATCH_SIZE;
  if (!Number.isInteger(size) || size < 1 || size > MAX_RECIPIENT_BATCH_SIZE) {
    throw new RangeError(`batchSize must be an integer from 1 to ${MAX_RECIPIENT_BATCH_SIZE}`);
  }
  return size;
};

const unique = (values: Iterable<string>): string[] => [...new Set(values)].sort();

/** Everything one chunk needs, keyed for lookup; built by the (at most) five queries. */
interface ChunkData {
  drivers: Map<string, string>; // DriverProfile.id -> eligible Driver's User.id
  activeOperatorsOfDriver: Map<string, string[]>; // DriverProfile.id -> ACTIVE association operator ids
  owners: Map<string, string>; // TvdeOperator.id -> eligible owner's User.id
  managers: Map<string, string[]>; // TvdeOperator.id -> eligible ACTIVE Fleet Managers' User.ids
  languages: Map<string, PreferredLanguage>; // User.id -> language (only users later chosen)
}

const loadChunk = async (
  db: ExpiryRecipientDb,
  candidates: ExpiryCandidate[],
): Promise<ChunkData> => {
  const driverProfileIds = new Set<string>();
  const ownerOperatorIds = new Set<string>(); // operators whose owner may be notified
  const managerOperatorIds = new Set<string>(); // operators whose Fleet Managers may be notified

  for (const candidate of candidates) {
    switch (candidate.sourceType) {
      case 'DRIVER_DOCUMENT':
        driverProfileIds.add(candidate.ownerId);
        break;
      case 'OPERATOR_DOCUMENT':
        ownerOperatorIds.add(candidate.ownerId);
        break;
      case 'OPERATOR_LICENCE':
        ownerOperatorIds.add(candidate.ownerId);
        managerOperatorIds.add(candidate.ownerId);
        break;
      default: {
        const unreachable: never = candidate.sourceType;
        throw new Error(`Unsupported expiry source type: ${String(unreachable)}`);
      }
    }
  }

  // Round 1: the Drivers, and their ACTIVE associations (the only ones that reach an Operator).
  const driverIds = unique(driverProfileIds);
  const [driverRows, associationRows] = driverIds.length
    ? await Promise.all([
        db.driverProfile.findMany({
          where: { id: { in: driverIds }, isDeleted: false, user: eligibleUser('DRIVER') },
          select: { id: true, userId: true },
          orderBy: [{ id: 'asc' }],
        }),
        db.driverOperatorAssociation.findMany({
          where: { driverProfileId: { in: driverIds }, status: 'ACTIVE' },
          select: { driverProfileId: true, tvdeOperatorId: true },
          orderBy: [{ driverProfileId: 'asc' }, { tvdeOperatorId: 'asc' }],
        }),
      ])
    : [[], []];

  const drivers = new Map<string, string>();
  // The `user` filter above already leaves out a Driver with no account.
  for (const row of driverRows) if (row.userId) drivers.set(row.id, row.userId);

  const activeOperatorsOfDriver = new Map<string, string[]>();
  for (const row of associationRows) {
    // Kept for every requested Driver: the Operator side is judged on its own eligibility.
    const operators = activeOperatorsOfDriver.get(row.driverProfileId) ?? [];
    operators.push(row.tvdeOperatorId);
    activeOperatorsOfDriver.set(row.driverProfileId, operators);
    ownerOperatorIds.add(row.tvdeOperatorId); // owner = the fallback when it has no Fleet Manager
    managerOperatorIds.add(row.tvdeOperatorId);
  }

  // Round 2: the owners and Fleet Managers of exactly the Operators that are needed.
  const ownerIds = unique(ownerOperatorIds);
  const managerIds = unique(managerOperatorIds);
  const [ownerRows, memberRows] = await Promise.all([
    ownerIds.length
      ? db.tvdeOperator.findMany({
          where: { id: { in: ownerIds }, user: eligibleUser('TVDE_OPERATOR') },
          select: { id: true, userId: true },
          orderBy: [{ id: 'asc' }],
        })
      : [],
    managerIds.length
      ? db.operatorMember.findMany({
          where: {
            tvdeOperatorId: { in: managerIds },
            status: 'ACTIVE',
            user: eligibleUser('FLEET_MANAGER'),
          },
          select: { tvdeOperatorId: true, userId: true },
          orderBy: [{ tvdeOperatorId: 'asc' }, { userId: 'asc' }],
        })
      : [],
  ]);

  const owners = new Map<string, string>();
  for (const row of ownerRows) owners.set(row.id, row.userId);

  const managers = new Map<string, string[]>();
  for (const row of memberRows) {
    // An invitation nobody has accepted has no user. An ACTIVE member always has one.
    if (!row.userId) continue;
    const list = managers.get(row.tvdeOperatorId) ?? [];
    list.push(row.userId);
    managers.set(row.tvdeOperatorId, list);
  }

  // Round 3: the language of the users who can be chosen, nothing else about them.
  const languageUserIds = unique([
    ...drivers.values(),
    ...owners.values(),
    ...[...managers.values()].flat(),
  ]);
  const languageRows = languageUserIds.length
    ? await db.user.findMany({
        where: { id: { in: languageUserIds } },
        select: { id: true, preferredLanguage: true },
        orderBy: [{ id: 'asc' }],
      })
    : [];
  const languages = new Map<string, PreferredLanguage>();
  for (const row of languageRows) {
    languages.set(row.id, row.preferredLanguage ?? DEFAULT_REMINDER_LANGUAGE);
  }

  return { drivers, activeOperatorsOfDriver, owners, managers, languages };
};

/** Applies the approved policy to one candidate. Pure: no I/O. */
const recipientsFor = (candidate: ExpiryCandidate, data: ChunkData): ExpiryRecipient[] => {
  const found = new Map<string, ExpiryRecipient>(); // by userId: a user appears once
  const add = (userId: string | undefined, reason: ExpiryReminderRecipientReason): void => {
    if (!userId || found.has(userId)) return;
    found.set(userId, {
      userId,
      recipientReason: reason,
      language: data.languages.get(userId) ?? DEFAULT_REMINDER_LANGUAGE,
    });
  };

  switch (candidate.sourceType) {
    case 'DRIVER_DOCUMENT': {
      add(data.drivers.get(candidate.ownerId), ExpiryReminderRecipientReason.DRIVER_SELF);
      for (const operatorId of data.activeOperatorsOfDriver.get(candidate.ownerId) ?? []) {
        const managers = data.managers.get(operatorId) ?? [];
        if (managers.length > 0) {
          for (const manager of managers) add(manager, ExpiryReminderRecipientReason.FLEET_MANAGER);
        } else {
          add(data.owners.get(operatorId), ExpiryReminderRecipientReason.OPERATOR_OWNER);
        }
      }
      break;
    }
    case 'OPERATOR_DOCUMENT':
      add(data.owners.get(candidate.ownerId), ExpiryReminderRecipientReason.OPERATOR_OWNER);
      break;
    case 'OPERATOR_LICENCE':
      add(data.owners.get(candidate.ownerId), ExpiryReminderRecipientReason.OPERATOR_OWNER);
      for (const manager of data.managers.get(candidate.ownerId) ?? []) {
        add(manager, ExpiryReminderRecipientReason.FLEET_MANAGER);
      }
      break;
    default: {
      const unreachable: never = candidate.sourceType;
      throw new Error(`Unsupported expiry source type: ${String(unreachable)}`);
    }
  }

  return [...found.values()].sort(
    (a, b) =>
      REASON_RANK[a.recipientReason] - REASON_RANK[b.recipientReason] ||
      (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0),
  );
};

/**
 * The recipients of every candidate, in input order. Read-only; a chunk of any size costs at most
 * five queries (see the file header), so the query count grows with the number of chunks, not
 * candidates.
 */
export const resolveExpiryRecipients = async (
  db: ExpiryRecipientDb,
  candidates: readonly ExpiryCandidate[],
  options: ResolveExpiryRecipientsOptions = {},
): Promise<ResolvedExpiryCandidate[]> => {
  const batchSize = resolveBatchSize(options.batchSize);
  const resolved: ResolvedExpiryCandidate[] = [];
  for (let start = 0; start < candidates.length; start += batchSize) {
    const chunk = candidates.slice(start, start + batchSize);
    const data = await loadChunk(db, chunk);
    for (const candidate of chunk) {
      resolved.push({ candidate, recipients: recipientsFor(candidate, data) });
    }
  }
  return resolved;
};
