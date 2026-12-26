#!/bin/sh
# Writes one encrypted dump of $PGDATABASE to /backups and prints its name.
set -eu
set -o pipefail

if [ -z "${BACKUP_PASSPHRASE:-}" ]; then
  echo 'BACKUP_PASSPHRASE must be set: a backup is never written unencrypted' >&2
  exit 1
fi

umask 077
name="${PGDATABASE}-$(date -u +%Y%m%dT%H%M%SZ).dump.enc"
partial="/backups/.${name}.partial"
trap 'rm -f "$partial"' EXIT

pg_dump --format=custom --no-owner --no-privileges |
  openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:BACKUP_PASSPHRASE -out "$partial"
mv "$partial" "/backups/$name"
cd /backups
sha256sum "$name" >"$name.sha256"

# 0 keeps every backup, because the retention period is not decided yet.
if [ "${BACKUP_RETENTION_DAYS:-0}" -gt 0 ]; then
  find /backups -maxdepth 1 -name "${PGDATABASE}-*.dump.enc*" -mtime "+${BACKUP_RETENTION_DAYS}" -delete
fi

echo "$name"
