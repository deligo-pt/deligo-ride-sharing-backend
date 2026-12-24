#!/bin/sh
# verify-backup.sh <file>: proves that a backup can be restored. It uses a temporary database, which
# it creates and drops, and prints what was found in it.
set -eu

file="${1:?Usage: verify-backup.sh <file>}"
database="restore_check_$(date -u +%Y%m%d%H%M%S)_$$"

psql -d postgres -qc "CREATE DATABASE \"$database\""
trap 'psql -d postgres -qc "DROP DATABASE \"$database\""' EXIT

restore.sh "$file" "$database"
psql -d "$database" -v ON_ERROR_STOP=1 -At -F ' ' <<'SQL'
SELECT 'tables', count(*) FROM pg_tables WHERE schemaname = 'public';
SELECT 'migrations', count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL;
SELECT 'users', count(*) FROM users;
SELECT 'rides', count(*) FROM rides;
SQL
echo 'verified'
