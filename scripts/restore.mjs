import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const confirmStopped = args.includes('--confirm-stopped');
const snapshotPath = args.find((a) => !a.startsWith('--'));

if (!snapshotPath || !confirmStopped) {
  console.error(
    'Usage: node scripts/restore.mjs <snapshot.db> --confirm-stopped\n' +
      'Safety requirement: stop the fridge-ai container/process first, then pass --confirm-stopped.'
  );
  process.exit(1);
}

const dbPath = process.env.DATABASE_PATH || '/data/fridge.db';
const dataDir = path.dirname(dbPath);
const retainedDir = path.join(dataDir, 'retained');
const resolvedSnap = path.resolve(snapshotPath);
const snapRetainedDir = resolvedSnap.replace(/\.db$/, '.retained');

if (!fs.existsSync(resolvedSnap)) {
  console.error(`[restore] Snapshot file not found: ${resolvedSnap}`);
  process.exit(1);
}

async function run() {
  const { default: Database } = await import('better-sqlite3');

  // 1. Validate snapshot integrity & required tables first (read-only)
  const snap = new Database(resolvedSnap, { readonly: true });
  const check = snap.pragma('integrity_check', { simple: true });
  if (check !== 'ok') {
    snap.close();
    throw new Error(`Snapshot integrity_check failed: ${check}`);
  }
  const tables = snap
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map((r) => r.name);
  for (const required of ['settings', 'batches', 'items', 'inventory_events']) {
    if (!tables.includes(required)) {
      snap.close();
      throw new Error(`Snapshot missing required table: ${required}`);
    }
  }
  snap.close();
  console.log('[restore] snapshot integrity verified');

  // 2. Safety backup of current database + retained directory if present
  if (fs.existsSync(dbPath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safetyDir = path.join(dataDir, 'backups', 'pre-restore');
    fs.mkdirSync(safetyDir, { recursive: true });
    const safetyDb = path.join(safetyDir, `pre-restore-${stamp}.db`);
    const cur = new Database(dbPath);
    await cur.backup(safetyDb);
    cur.close();
    if (fs.existsSync(retainedDir)) {
      const safetyRetained = path.join(safetyDir, `pre-restore-${stamp}.retained`);
      fs.cpSync(retainedDir, safetyRetained, { recursive: true });
    }
    console.log(`[restore] safety backup saved to ${safetyDb}`);
  }

  // 3. Replace database atomically and remove stale WAL/SHM files
  const tmpTarget = `${dbPath}.restoring`;
  fs.copyFileSync(resolvedSnap, tmpTarget);
  fs.rmSync(`${dbPath}-wal`, { force: true });
  fs.rmSync(`${dbPath}-shm`, { force: true });
  fs.renameSync(tmpTarget, dbPath);

  // 4. Synchronously restore retained images directory if snapshot includes one
  let restoredImages = 0;
  if (fs.existsSync(snapRetainedDir)) {
    fs.mkdirSync(retainedDir, { recursive: true });
    for (const f of fs.readdirSync(snapRetainedDir)) {
      const src = path.join(snapRetainedDir, f);
      if (fs.statSync(src).isFile()) {
        fs.copyFileSync(src, path.join(retainedDir, f));
        restoredImages += 1;
      }
    }
  }

  // 5. Final read-only verification
  const restored = new Database(dbPath, { readonly: true });
  const itemCount = restored.prepare('SELECT COUNT(*) as c FROM items').get().c;
  const eventCount = restored.prepare('SELECT COUNT(*) as c FROM inventory_events').get().c;
  restored.close();
  console.log(
    `[restore] SUCCESS: items=${itemCount}, inventory_events=${eventCount}, retained_images=${restoredImages}`
  );
}

run().catch((err) => {
  console.error('[restore] failed:', err);
  process.exit(1);
});
