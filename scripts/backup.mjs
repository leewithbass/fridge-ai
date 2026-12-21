import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const isPreMigrate = process.argv.includes('--pre-migrate');
const mode = isPreMigrate ? 'pre-migrate' : 'daily';

const dbPath = process.env.DATABASE_PATH || '/data/fridge.db';
const dataDir = path.dirname(dbPath);
const retainedDir = path.join(dataDir, 'retained');
const backupsRoot = path.join(dataDir, 'backups');
const targetDir = path.join(backupsRoot, mode);
const lastDailyMarker = path.join(backupsRoot, '.last_daily_backup');
const keepCount = isPreMigrate ? 10 : 14;

function copyRetainedIfExists(snapRetainedDir) {
  if (!fs.existsSync(retainedDir)) return 0;
  const files = fs
    .readdirSync(retainedDir)
    .filter((f) => fs.statSync(path.join(retainedDir, f)).isFile());
  if (files.length === 0) return 0;
  fs.mkdirSync(snapRetainedDir, { recursive: true });
  for (const f of files) {
    fs.copyFileSync(path.join(retainedDir, f), path.join(snapRetainedDir, f));
  }
  return files.length;
}

async function run() {
  fs.mkdirSync(targetDir, { recursive: true });
  if (!fs.existsSync(dbPath)) {
    console.log(`[backup:${mode}] database not found at ${dbPath}, skipping`);
    return;
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  if (!isPreMigrate) {
    const pruned = db
      .prepare("DELETE FROM mutation_requests WHERE created_at < datetime('now', '-30 days')")
      .run();
    console.log(`[maintenance] pruned ${pruned.changes} old mutation_requests`);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = isPreMigrate
    ? `fridge-pre-migrate-${stamp}`
    : `fridge-${new Date().toISOString().slice(0, 10)}`;
  const tmpDb = path.join(targetDir, `${name}.db.tmp`);
  const finalDb = path.join(targetDir, `${name}.db`);
  const snapRetainedDir = path.join(targetDir, `${name}.retained`);

  // 1. Online consistent snapshot via SQLite Backup API
  await db.backup(tmpDb);
  db.close();

  // 2. Verify snapshot integrity before atomic rename
  const verify = new Database(tmpDb, { readonly: true });
  const check = verify.pragma('integrity_check', { simple: true });
  verify.close();
  if (check !== 'ok') {
    fs.rmSync(tmpDb, { force: true });
    throw new Error(`Backup integrity_check failed: ${check}`);
  }
  fs.renameSync(tmpDb, finalDb);

  // 3. Synchronously back up retained images directory if any exist
  const copiedImages = copyRetainedIfExists(snapRetainedDir);
  console.log(`[backup:${mode}] ok db=${finalDb} retained_images=${copiedImages}`);

  // 4. Persist last successful daily backup timestamp for restart-safe scheduling
  if (!isPreMigrate) {
    fs.writeFileSync(lastDailyMarker, new Date().toISOString(), 'utf8');
  }

  // 5. Retain latest N snapshots (and corresponding retained dirs)
  const dbFiles = fs
    .readdirSync(targetDir)
    .filter((f) => f.endsWith('.db'))
    .sort()
    .reverse();

  for (const old of dbFiles.slice(keepCount)) {
    fs.rmSync(path.join(targetDir, old), { force: true });
    fs.rmSync(path.join(targetDir, old.replace(/\.db$/, '.retained')), {
      recursive: true,
      force: true,
    });
    console.log(`[backup:${mode}] removed expired snapshot ${old}`);
  }
}

run().catch((err) => {
  console.error(`[backup:${mode}] failed:`, err);
  process.exit(1);
});
