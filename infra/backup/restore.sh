#!/bin/sh
# restore.sh <file> <database>: restores a backup into an existing, empty database. It never
# overwrites data: a database that holds tables is refused.
set -eu
set -o pipefail

file="${1:?Usage: restore.sh <file> <database>}"
database="${2:?Usage: restore.sh <file> <database>}"

cd /backups
sha256sum -c "$file.sha256" >&2

tables=$(psql -d "$database" -Atc "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")
if [ "$tables" -ne 0 ]; then
  echo "Database $database is not empty ($tables tables); restore into a new one" >&2
  exit 1
fi

openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE -in "$file" |
  pg_restore --dbname="$database" --no-owner --no-privileges --exit-on-error --single-transaction
echo "Restored $file into $database" >&2
