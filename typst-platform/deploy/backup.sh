#!/usr/bin/env sh
# Back up all Typst Platform state while the server keeps running: the SQLite database
# through SQLite's own backup (a consistent snapshot of a live database, WAL included), and
# the file directories (yjs documents, seeds, blobs, thumbnails) as tarballs.
#
# usage: deploy/backup.sh [BACKUP_DIR]            (default: ./backups, next to the repo)
#
# The data is found where the server finds it — AUTH_DB, TYPST_DATA_DIR, AUTH_DATA_DIR from
# the environment — else in the development data directory. In a container:
#   docker compose exec typst-app sh deploy/backup.sh /data/backups
#
# Cron (daily 04:00, keep 14 — BACKUP_KEEP overrides):
#   0 4 * * * /srv/typst/deploy/backup.sh /srv/typst/backups 2>&1 | tail -1
#
# Restore: deploy/restore.sh <backup directory>, with the server stopped.
set -eu
umask 077
# The JavaScript of the steps below runs on the server's runtime: Bun where it is installed (the
# image and the systemd unit run the server on Bun, and install no Node), else Node. Given on
# stdin, with the arguments after it.
JS="$(command -v bun 2>/dev/null || command -v node 2>/dev/null || true)"
[ -n "$JS" ] || { echo "backup: neither bun nor node is installed" >&2; exit 1; }
js_stdin() { case "$JS" in */bun) "$JS" run - "$@" ;; *) "$JS" - "$@" ;; esac; }
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DEV_DATA="$REPO/packages/backend/data"
DEST="${1:-$REPO/backups}"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$DEST/$STAMP"
KEEP="${BACKUP_KEEP:-14}"
# two backups within a second (a restore keeps one of what it replaces): the later is suffixed
n=0
while [ -e "$OUT" ]; do
  n=$((n + 1))
  OUT="$DEST/$STAMP-$n"
done

# Where the state lives: the database, and the directories of files — each once, with the
# role it plays, so that a restore can put them where THAT machine keeps them. An unset
# variable means the development data directory, as it does for the server.
DB="${AUTH_DB:-$DEV_DATA/auth.db}"
dir_of() { # the directory a role has here
  case "$1" in
    typst) echo "${TYPST_DATA_DIR:-$DEV_DATA}" ;;
    auth) echo "${AUTH_DATA_DIR:-$DEV_DATA}" ;;
  esac
}
[ -f "$DB" ] || { echo "backup: no database at $DB (set AUTH_DB)" >&2; exit 1; }
mkdir -p "$OUT"

# 1. the database: a consistent snapshot through SQLite itself, never a copy of files a writer
#    may be in the middle of. VACUUM INTO reads one transaction's view of the live database —
#    the WAL included — and writes it out whole and compact. Read-only where possible: a
#    database whose server has stopped may need its WAL replayed, which takes a writer.
js_stdin "$DB" "$OUT/auth.db" <<'EOF'
const [source, dest] = process.argv.slice(2);
const sqlite = require('node:sqlite');
const snapshot = (readOnly) => {
  const src = new sqlite.DatabaseSync(source, readOnly ? { readOnly: true } : {});
  try {
    src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
  } finally {
    try { src.close(); } catch {}
  }
};
try {
  try {
    snapshot(true);
  } catch {
    snapshot(false);
  }
} catch (e) {
  console.error(`backup: ${e.message}`);
  process.exit(1);
}
EOF

# 2. the files. Not the database files that may sit among them: they are the snapshot's.
n=0
SEEN=" "
: > "$OUT/manifest.txt"
for role in typst auth; do
  d="$(dir_of "$role")"
  [ -d "$d" ] || continue
  case "$SEEN" in *" $d "*) continue ;; esac # one directory under both roles: once
  SEEN="$SEEN$d "
  n=$((n + 1))
  tar -czf "$OUT/files-$n.tar.gz" -C "$(dirname "$d")" \
    --exclude='*.db' --exclude='*.db-wal' --exclude='*.db-shm' --exclude='backups' "$(basename "$d")"
  echo "files-$n.tar.gz $role" >> "$OUT/manifest.txt"
done

# 3. the snapshot must be whole, and hold what it should: checked before it is counted.
js_stdin "$OUT/auth.db" <<'EOF'
const sqlite = require('node:sqlite');
const db = new sqlite.DatabaseSync(process.argv[2], { readOnly: true });
const integrity = Object.values(db.prepare('PRAGMA integrity_check').get())[0];
if (integrity !== 'ok') { console.error(`backup: the snapshot failed its integrity check: ${integrity}`); process.exit(1); }
const count = (table) => { try { return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n; } catch { return '?'; } };
console.log(`        users ${count('users')}, projects ${count('projects')}, sessions ${count('sessions')}`);
EOF

# 4. prune old backups (portable across GNU and BSD)
ls -1d "$DEST"/20* 2>/dev/null | sort | awk -v keep="$KEEP" '{lines[NR]=$0} END {for (i=1; i<=NR-keep; i++) print lines[i]}' | while read -r old; do
  rm -rf "$old"
done

echo "backup ok: $OUT ($(du -sh "$OUT" | cut -f1)), database $DB, $(wc -l < "$OUT/manifest.txt" | tr -d ' ') file directory/directories"
