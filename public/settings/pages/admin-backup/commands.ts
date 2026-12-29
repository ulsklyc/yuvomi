/**
 * Module: the console commands of the backup sheet (phase 4, R1)
 * Purpose: restoring and backing up with Docker Compose, as text. The same commands stand in
 *          docs/installation.md; test/test-restore-swap.js and test/test-auto-secrets.js hold the
 *          two together and run them. No imports, so that a plain Node test can load it.
 */

/** Restore: stop the service, swap the database file, start again. */
export const RESTORE_COMMANDS = [
  'SERVICE=yuvomi',
  'BACKUP="$PWD/yuvomi-backup.db"',
  'docker compose stop "$SERVICE"',
  'docker compose run --rm -v "$BACKUP:/tmp/yuvomi-restore.db:ro" --entrypoint sh "$SERVICE" -c \'set -eu; node server/check-backup.js /tmp/yuvomi-restore.db; target="${DB_PATH:-/data/yuvomi.db}"; case "$target" in */oikos.db) target="${target%/oikos.db}/yuvomi.db";; esac; stamp=$(date -u +%Y%m%dT%H%M%SZ); if [ -f "$target" ]; then cp "$target" "$target.pre-restore-$stamp.0.partial"; sync; mv "$target.pre-restore-$stamp.0.partial" "$target.pre-restore-$stamp"; fi; staging="$target.restore-tmp-0-$stamp"; cp /tmp/yuvomi-restore.db "$staging"; chmod 600 "$staging" 2>/dev/null || true; chown node:node "$staging" 2>/dev/null || true; sync; if [ -f "$target-wal" ]; then if [ -s "$target" ]; then mv "$target-wal" "$target.pre-restore-$stamp-wal"; else mv "$target-wal" "$target.pre-restore-$stamp.wal-kept"; fi; fi; rm -f "$target-shm"; sync; mv "$staging" "$target"; sync\'',
  'docker compose up -d "$SERVICE"',
];

/** Backup of the running service, copied to the host. */
export const BACKUP_COMMANDS = [
  'docker compose exec yuvomi node --import ./server/utils/load-secrets-readonly.js -e "import(\'./server/db.js\').then(async db => { await db.backupToFile(\'/data/yuvomi-backup.db\'); process.exit(0); })"',
  'docker cp yuvomi:/data/yuvomi-backup.db ./yuvomi-backup.db',
];
