/**
 * READ-ONLY preview of what the Sprint 1 migration (20261202120000_reconcile_tvde_schema) will do
 * to every legacy FLEET_MANAGER account. Run it BEFORE applying that migration.
 *
 *   DATABASE_URL=... npx ts-node scripts/preview-fleet-manager-mapping.ts [--json]
 *
 * It never writes: the whole run is one `BEGIN READ ONLY` transaction, so PostgreSQL itself rejects
 * any write. It prints user IDs and yes/no flags only: no e-mail, phone, IBAN, licence number or
 * NIF value ever leaves the database. The mapping rules below must stay identical to the ones in
 * the migration's SQL (the migration test compares the two).
 */
import 'dotenv/config';
import { Client } from 'pg';

type Proposal = 'TVDE_OPERATOR' | 'FLEET_MANAGER';

interface Row {
  id: string;
  role: string;
  status: string;
  user_deleted: boolean;
  has_profile: boolean;
  has_licence: boolean;
  has_nif: boolean;
  has_iban: boolean;
  has_business_name: boolean;
  profile_deleted: boolean;
}

interface Mapping extends Row {
  proposedRole: Proposal;
  reason: string;
  manualReview: boolean;
}

/** A genuine licensed Operator business has BOTH an IMT licence number and a NIF on file. */
const classify = (row: Row): Pick<Mapping, 'proposedRole' | 'reason' | 'manualReview'> => {
  if (!row.has_profile) {
    return {
      proposedRole: 'FLEET_MANAGER',
      reason: 'No legacy business profile: nothing shows an Operator business, kept as a manager.',
      manualReview: false,
    };
  }

  if (row.has_licence && row.has_nif) {
    const notes = [
      row.has_iban ? null : 'no IBAN yet (needed later for payouts)',
      row.profile_deleted ? 'profile was soft-deleted, so the Operator becomes DEACTIVATED' : null,
    ].filter((note): note is string => note !== null);

    return {
      proposedRole: 'TVDE_OPERATOR',
      reason: `Has an IMT licence number and a NIF: a licensed business${notes.length ? ` (${notes.join('; ')})` : ''}.`,
      manualReview: false,
    };
  }

  if (row.has_licence || row.has_nif || row.has_iban || row.has_business_name) {
    const missing = [row.has_licence ? null : 'licence number', row.has_nif ? null : 'NIF']
      .filter((m): m is string => m !== null)
      .join(' and ');
    return {
      proposedRole: 'FLEET_MANAGER',
      reason: `Partial business data but no ${missing}: cannot tell an Operator from an individual.`,
      manualReview: true,
    };
  }

  return {
    proposedRole: 'FLEET_MANAGER',
    reason: 'Profile holds no business data: kept as a manager, profile archived.',
    manualReview: false,
  };
};

const SQL = `
SELECT
  u."id", u."role"::text AS role, u."status"::text AS status, u."isDeleted" AS user_deleted,
  (f."id" IS NOT NULL) AS has_profile,
  (nullif(btrim(f."licenseNumber"), '') IS NOT NULL) AS has_licence,
  (nullif(btrim(f."nifNumber"), '') IS NOT NULL) AS has_nif,
  (nullif(btrim(f."iban"), '') IS NOT NULL) AS has_iban,
  (nullif(btrim(f."businessName"), '') IS NOT NULL
     OR nullif(btrim(f."legalBusinessName"), '') IS NOT NULL) AS has_business_name,
  coalesce(f."isDeleted", false) AS profile_deleted
FROM "users" u
LEFT JOIN "fleet_manager_profiles" f ON f."userId" = u."id"
WHERE u."role"::text = 'FLEET_MANAGER'
ORDER BY u."createdAt", u."id"`;

const yn = (value: boolean): string => (value ? 'yes' : 'no');

async function main(): Promise<void> {
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!url) {
    console.error('Set DIRECT_URL or DATABASE_URL.');
    process.exit(1);
  }

  const client = new Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
  await client.connect();

  try {
    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '30s'");

    const legacy = await client.query<{ present: boolean }>(
      `SELECT to_regclass('public.fleet_manager_profiles') IS NOT NULL AS present`,
    );
    if (!legacy.rows[0]?.present) {
      console.log(
        'This database has no fleet_manager_profiles table: the legacy structure is already gone, nothing to preview.',
      );
      return;
    }

    const { rows } = await client.query<Row>(SQL);
    const mappings: Mapping[] = rows.map((row) => ({ ...row, ...classify(row) }));

    if (process.argv.includes('--json')) {
      console.log(JSON.stringify(mappings, null, 2));
    } else {
      console.log(`Legacy FLEET_MANAGER accounts: ${mappings.length}\n`);
      console.log(
        [
          'user id'.padEnd(38),
          'role'.padEnd(14),
          'profile'.padEnd(8),
          'licence'.padEnd(8),
          'NIF'.padEnd(5),
          'IBAN'.padEnd(5),
          'proposed role'.padEnd(15),
          'review'.padEnd(7),
          'reason',
        ].join(' '),
      );
      for (const m of mappings) {
        console.log(
          [
            m.id.padEnd(38),
            m.role.padEnd(14),
            yn(m.has_profile).padEnd(8),
            yn(m.has_licence).padEnd(8),
            yn(m.has_nif).padEnd(5),
            yn(m.has_iban).padEnd(5),
            m.proposedRole.padEnd(15),
            yn(m.manualReview).padEnd(7),
            m.reason,
          ].join(' '),
        );
      }

      const count = (predicate: (m: Mapping) => boolean): number =>
        mappings.filter(predicate).length;
      console.log(
        `\nSummary: ${count((m) => m.proposedRole === 'TVDE_OPERATOR')} -> TVDE_OPERATOR, ` +
          `${count((m) => m.proposedRole === 'FLEET_MANAGER')} stay FLEET_MANAGER ` +
          `(${count((m) => m.manualReview)} of them need manual review).`,
      );
    }
  } finally {
    // Nothing was written; ROLLBACK just ends the read-only transaction.
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

void main().catch((err: unknown) => {
  console.error('Preview failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
