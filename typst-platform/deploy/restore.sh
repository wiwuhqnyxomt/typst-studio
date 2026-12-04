#!/usr/bin/env sh
# Restore a backup made by deploy/backup.sh.
#
# usage: deploy/restore.sh <backup directory>
#
# The server must be stopped: a database file replaced under a running server corrupts what
# it writes next. The state that is replaced is backed up first, next to the other backups.
# The data is placed where the server finds it — AUTH_DB, TYPST_DATA_DIR, AUTH_DATA_DIR from
# the environment — else in the development data directory. So a new machine is restored with
# the same environment as the old one; in Docker:
#   docker compose run --rm typst-app sh deploy/restore.sh /data/backups/<backup>
set -eu
umask 077
# The JavaScript of the steps below runs on the server's runtime: Bun where it is installed (the
# image and the systemd unit run the server on Bun, and install no Node), else Node. Given on
# stdin, with the arguments after it.
JS="$(command -v bun 2>/dev/null || command -v node 2>/dev/null || true)"
[ -n "$JS" ] || { echo "restore: neither bun nor node is installed" >&2; exit 1; }
js_stdin() { case "$JS" in */bun) "$JS" run - "$@" ;; *) "$JS" - "$@" ;; esac; }
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DEV_DATA="$REPO/packages/backend/data"
BACKUP="${1:-}"
[ -n "$BACKUP" ] && [ -f "$BACKUP/auth.db" ] || { echo "usage: deploy/restore.sh <backup directory>   (one made by deploy/backup.sh)" >&2; exit 1; }
BACKUP="$(cd "$BACKUP" && pwd)"

if pgrep -f 'dist/server.js' > /dev/null 2>&1; then
  echo "restore: the server is running. Stop it first: a database replaced under it is corrupted by its next write." >&2
  exit 1
fi

# Nothing is touched before the backup is known to be whole.
js_stdin "$BACKUP/auth.db" <<'EOF'
const sqlite = require('node:sqlite');
const db = new sqlite.DatabaseSync(process.argv[2], { readOnly: true });
const integrity = Object.values(db.prepare('PRAGMA integrity_check').get())[0];
if (integrity !== 'ok') { console.error(`restore: the backup failed its integrity check: ${integrity}`); process.exit(1); }
EOF

DB="${AUTH_DB:-$DEV_DATA/auth.db}"

# What is replaced is kept first, next to the other backups. On a new machine there is nothing
# to keep yet, and that must not stop the restore.
if [ -f "$DB" ]; then
  sh "$REPO/deploy/backup.sh" "$(dirname "$BACKUP")" > /dev/null || { echo "restore: could not back up the current state; nothing is replaced." >&2; exit 1; }
else
  echo "restore: no database at $DB yet: nothing to keep."
fi

# 1. the database: copied beside the old one and moved into its place whole, without the
#    leftovers of the one it replaces
mkdir -p "$(dirname "$DB")"
cp "$BACKUP/auth.db" "$DB.restoring"
rm -f "$DB-wal" "$DB-shm"
mv -f "$DB.restoring" "$DB"

# 2. the files: each archive into the directory its role has on this machine (the manifest
#    names the role, not a path, so a new machine gets them where it keeps them). They are laid
#    over what is there: a file made after the backup stays.
dir_of() {
  case "$1" in
    typst) echo "${TYPST_DATA_DIR:-$DEV_DATA}" ;;
    auth) echo "${AUTH_DATA_DIR:-$DEV_DATA}" ;;
    /*) echo "$1" ;; # a manifest of the first hour of this script, which named a path
    *) echo "" ;;
  esac
}
while read -r archive role; do
  [ -f "$BACKUP/$archive" ] || continue
  dir="$(dir_of "$role")"
  if [ -z "$dir" ]; then echo "restore: $archive is for '$role', which this deployment has no directory for: skipped." >&2; continue; fi
  mkdir -p "$dir"
  tar -xzf "$BACKUP/$archive" -C "$(dirname "$dir")"
  echo "restore: $archive ($role) -> $dir"
done < "$BACKUP/manifest.txt"

echo "restore ok: $BACKUP -> database $DB. Start the server."
