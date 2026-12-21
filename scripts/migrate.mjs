import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const dbPath = process.env.DATABASE_PATH || '/data/fridge.db';
const drizzleDir = path.resolve(process.cwd(), 'drizzle');

fs.mkdirSync(path.dirname(dbPath), { recursive: true });
fs.mkdirSync(path.join(path.dirname(dbPath), 'backups'), { recursive: true });
fs.mkdirSync(path.join(path.dirname(dbPath), 'retained'), { recursive: true });

if (!fs.existsSync(drizzleDir)) {
  throw new Error(`Drizzle migration directory not found: ${drizzleDir}`);
}

const sqlFiles = fs
  .readdirSync(drizzleDir)
  .filter((f) => f.endsWith('.sql'))
  .sort();

if (sqlFiles.length === 0) {
  throw new Error(`No .sql migration files found in ${drizzleDir}`);
}

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tag TEXT NOT NULL UNIQUE,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const applied = new Set(
  db.prepare('SELECT tag FROM schema_migrations').all().map((r) => r.tag)
);

for (const file of sqlFiles) {
  const tag = file.replace(/\.sql$/, '');
  if (applied.has(tag)) continue;

  const sql = fs.readFileSync(path.join(drizzleDir, file), 'utf8');
  const apply = db.transaction(() => {
    db.exec(sql);
    db.prepare('INSERT INTO schema_migrations (tag) VALUES (?)').run(tag);
  });
  apply();
  console.log(`[migrate] applied ${tag}`);
}

db.close();
console.log('[migrate] done');
