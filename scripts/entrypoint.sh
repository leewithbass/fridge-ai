#!/bin/sh
set -e

DB_FILE="${DATABASE_PATH:-/data/fridge.db}"
DATA_DIR="$(dirname "$DB_FILE")"
BACKUPS_DIR="$DATA_DIR/backups"
LAST_DAILY_FILE="$BACKUPS_DIR/.last_daily_backup"

echo "[entrypoint] 1. validating SETTINGS_SECRET & APP_ACCESS_TOKEN..."
node -e "
const raw = (process.env.SETTINGS_SECRET || '').trim();
if (!raw) { console.error('[entrypoint] ERROR: SETTINGS_SECRET is required'); process.exit(1); }
const key = Buffer.from(raw, 'base64');
if (key.length !== 32) { console.error('[entrypoint] ERROR: SETTINGS_SECRET must decode to 32 bytes (Base64)'); process.exit(1); }
const tok = (process.env.APP_ACCESS_TOKEN || '').trim();
if (tok.length < 16) { console.error('[entrypoint] ERROR: APP_ACCESS_TOKEN must be at least 16 chars'); process.exit(1); }
console.log('[entrypoint] secrets validation ok');
"

echo "[entrypoint] 2. verifying /data write permissions (UID $(id -u))..."
mkdir -p "$BACKUPS_DIR/daily" "$BACKUPS_DIR/pre-migrate" "$DATA_DIR/retained" 2>/dev/null || true
if ! touch "$DATA_DIR/.write_test" 2>/dev/null; then
  echo "[entrypoint] ERROR: $DATA_DIR is not writable by UID $(id -u). On host/ZSpace NAS run: mkdir -p ./data && chown -R 1001:1001 ./data"
  exit 1
fi
rm -f "$DATA_DIR/.write_test"

echo "[entrypoint] 3. verifying native modules and drizzle migrations..."
node -e "require('better-sqlite3'); require('sharp'); console.log('[entrypoint] native modules ok');"
test -d /app/drizzle && ls /app/drizzle/*.sql >/dev/null 2>&1

# P0 fix: pre-migration backup goes to /data/backups/pre-migrate/ and MUST abort startup on failure
if [ -f "$DB_FILE" ]; then
  echo "[entrypoint] 4. running mandatory pre-migrate backup..."
  node /app/scripts/backup.mjs --pre-migrate || {
    echo "[entrypoint] FATAL: pre-migrate backup failed, aborting startup to protect database"
    exit 1
  }
fi

echo "[entrypoint] 5. running migrations..."
node /app/scripts/migrate.mjs

# P1 fix: restart-safe daily backup scheduler based on persisted .last_daily_backup timestamp
INTERVAL_HOURS="${AUTO_BACKUP_INTERVAL_HOURS:-24}"
should_run_daily() {
  node -e "
    const fs = require('node:fs');
    const hours = Number(process.argv[1] || 24);
    const f = process.argv[2];
    if (!fs.existsSync(f)) process.exit(0);
    const last = Date.parse(fs.readFileSync(f, 'utf8').trim());
    if (!Number.isFinite(last) || (Date.now() - last) >= hours * 3600 * 1000) process.exit(0);
    process.exit(1);
  " "$INTERVAL_HOURS" "$LAST_DAILY_FILE"
}

if [ "$INTERVAL_HOURS" -gt 0 ] 2>/dev/null; then
  if should_run_daily; then
    node /app/scripts/backup.mjs --daily || echo "[scheduler] initial daily backup failed"
  fi
  (
    while true; do
      sleep 3600
      if should_run_daily; then
        echo "[scheduler] 24h elapsed since last daily backup, running now..."
        node /app/scripts/backup.mjs --daily || echo "[scheduler] daily backup failed"
      fi
    done
  ) &
  echo "[entrypoint] daily backup scheduler started (checks hourly, interval=${INTERVAL_HOURS}h)"
fi

echo "[entrypoint] 6. starting Next.js standalone server..."
exec node /app/server.js
