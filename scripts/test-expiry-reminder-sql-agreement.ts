/**
 * Part 11, Step 5.1: the TypeScript Lisbon conversion must agree with PostgreSQL's.
 *
 * The expiry columns are `TIMESTAMP(3)` WITHOUT time zone holding UTC. The SQL expression that
 * turns one into a Lisbon calendar date is
 *   ("expiresAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Lisbon'    -- then ::date
 * This script loads a TEMP table with a column of exactly that type, sweeps every 30 minutes from
 * 2029-01-01 to 2031-12-31 plus hand-picked DST and midnight boundaries, and requires the SQL
 * Lisbon date and wall-clock hour/minute to equal toLisbonDateTime() for every instant. It repeats
 * under several session time zones to prove the SQL result does not depend on the session's.
 *
 * SAFETY. It is opt-in and never reads .env or DATABASE_URL: you must pass a throwaway LOCAL
 * database explicitly in EXPIRY_REMINDER_SQL_TEST_URL. It refuses any host other than
 * localhost/127.0.0.1, uses only a TEMP table (dropped with the connection, nothing persists) and
 * touches no Redis. Example with a throwaway container:
 *   docker run -d --rm --name pg-expiry-test -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55432:5432 postgres:16
 *   EXPIRY_REMINDER_SQL_TEST_URL=postgresql://postgres:pw@127.0.0.1:55432/postgres \
 *     npm run test:expiry-reminder-sql
 */
import assert from 'node:assert/strict';
import { Client } from 'pg';
import {
  addLisbonDays,
  getLisbonDayStart,
  parseLisbonDate,
  toLisbonDateTime,
} from '../src/modules/expiry-reminder/expiry-reminder.date';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

const connectionString = process.env.EXPIRY_REMINDER_SQL_TEST_URL;
if (!connectionString) {
  console.error(
    'EXPIRY_REMINDER_SQL_TEST_URL is not set. Point it at a throwaway LOCAL PostgreSQL ' +
      '(see the header of this file). Nothing was run.',
  );
  process.exit(1);
}
try {
  const url = new URL(connectionString);
  const overrides = url.searchParams.getAll('host');
  if (!(overrides.length ? overrides : [url.hostname]).every((host) => LOCAL_HOSTS.has(host))) {
    throw new Error('host is not local');
  }
} catch {
  console.error(
    '⛔ Refusing to run: EXPIRY_REMINDER_SQL_TEST_URL must be a valid URL on localhost or 127.0.0.1.',
  );
  process.exit(1);
}

/** The hand-picked instants (UTC) around midnight and both 2029-2031 DST changes. */
const BOUNDARY_INSTANTS = [
  '2030-01-15 23:59:59.999',
  '2030-01-16 00:00:00.000',
  '2030-07-15 22:59:59.999',
  '2030-07-15 23:00:00.000',
  '2030-03-31 00:59:59.999',
  '2030-03-31 01:00:00.000',
  '2030-03-31 22:59:59.999',
  '2030-03-31 23:00:00.000',
  '2030-10-27 00:59:59.999',
  '2030-10-27 01:00:00.000',
  '2030-10-27 23:59:59.999',
  '2030-10-28 00:00:00.000',
  '2029-03-25 00:59:59.999',
  '2029-03-25 01:00:00.000',
  '2029-10-28 00:59:59.999',
  '2029-10-28 01:00:00.000',
  '2031-03-30 00:59:59.999',
  '2031-03-30 01:00:00.000',
  '2031-10-26 00:59:59.999',
  '2031-10-26 01:00:00.000',
  '2030-12-31 23:59:59.999',
  '2031-01-01 00:00:00.000',
];

interface Row {
  utc: string;
  lisbon_date: string;
  lisbon_hour: number;
  lisbon_minute: number;
  naive_date: string;
}

const main = async (): Promise<void> => {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query(`CREATE TEMP TABLE reminder_instants ("expiresAt" TIMESTAMP(3) NOT NULL)`);
    await client.query(
      `INSERT INTO reminder_instants
         SELECT g FROM generate_series('2029-01-01 00:00:00'::timestamp, '2031-12-31 23:59:59'::timestamp, interval '30 minutes') AS g`,
    );
    await client.query(`INSERT INTO reminder_instants SELECT unnest($1::timestamp[])`, [
      BOUNDARY_INSTANTS,
    ]);

    const type = await client.query(`SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute
       WHERE attrelid = 'reminder_instants'::regclass AND attname = 'expiresAt'`);
    assert.equal(type.rows[0].t, 'timestamp(3) without time zone');

    const version = await client.query('SHOW server_version');
    console.log(
      `PostgreSQL ${version.rows[0].server_version}; ${BOUNDARY_INSTANTS.length} boundary instants + 30-minute sweep`,
    );

    for (const sessionZone of ['UTC', 'Asia/Dhaka', 'America/Los_Angeles', 'Europe/Lisbon']) {
      await client.query(`SET TIME ZONE '${sessionZone}'`); // fixed literals only
      const { rows } = await client.query<Row>(
        `SELECT to_char("expiresAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS utc,
                (lisbon)::date::text                                  AS lisbon_date,
                EXTRACT(hour FROM lisbon)::int                        AS lisbon_hour,
                EXTRACT(minute FROM lisbon)::int                      AS lisbon_minute,
                "expiresAt"::date::text                               AS naive_date
           FROM (SELECT "expiresAt",
                        ("expiresAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Lisbon' AS lisbon
                   FROM reminder_instants) q`,
      );

      let mismatches = 0;
      let naiveDifferences = 0;
      for (const row of rows) {
        const local = toLisbonDateTime(new Date(row.utc));
        if (
          local.date !== row.lisbon_date ||
          local.hour !== row.lisbon_hour ||
          local.minute !== row.lisbon_minute
        ) {
          mismatches += 1;
          if (mismatches <= 5) {
            console.error(
              `  mismatch at ${row.utc}: TS ${local.date} ${local.hour}:${local.minute}, SQL ${row.lisbon_date} ${row.lisbon_hour}:${row.lisbon_minute}`,
            );
          }
        }
        if (row.naive_date !== row.lisbon_date) naiveDifferences += 1;
      }
      assert.equal(
        mismatches,
        0,
        `${mismatches} TS/SQL mismatches under session zone ${sessionZone}`,
      );
      // Guard against a vacuous pass: the stored UTC date alone is NOT the Lisbon date in summer.
      assert.ok(
        naiveDifferences > 0,
        'expected summer instants whose UTC date differs from the Lisbon date',
      );
      console.log(
        `  ✓ session zone ${sessionZone}: ${rows.length} instants agree (UTC date != Lisbon date for ${naiveDifferences})`,
      );
    }

    // The start of each Lisbon day as a UTC instant (the bounds the readers filter on): TS vs SQL,
    // for every day of 2029-2031. SQL: a naive Lisbon midnight, labelled Lisbon, shown as naive UTC.
    await client.query(`SET TIME ZONE 'Asia/Dhaka'`);
    const days = await client.query<{ d: string; start_utc: string }>(
      `SELECT d::text AS d,
              to_char((d::timestamp AT TIME ZONE 'Europe/Lisbon') AT TIME ZONE 'UTC',
                      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS start_utc
         FROM (SELECT DATE '2029-01-01' + n AS d FROM generate_series(0, 1094) AS n) AS g`,
    );
    let date = parseLisbonDate('2029-01-01');
    for (const row of days.rows) {
      assert.equal(row.d, date);
      assert.equal(getLisbonDayStart(date).toISOString(), row.start_utc, `day start of ${date}`);
      date = addLisbonDays(date, 1);
    }
    console.log(`  ✓ getLisbonDayStart agrees with SQL for ${days.rows.length} Lisbon days`);
  } finally {
    await client.end();
  }
};

main().catch((error: unknown) => {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
