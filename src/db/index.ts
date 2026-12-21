import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';
import { getDatabasePath, getDataDir } from '@/lib/env';

type DbHandle = {
  sqlite: Database.Database;
  db: BetterSQLite3Database<typeof schema>;
};

const globalForDb = globalThis as unknown as { __fridgeAiDb?: DbHandle };

function ensureDirs(dbPath: string) {
  const dir = getDataDir(dbPath);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'retained'), { recursive: true });
}

function initDatabase(): DbHandle {
  const dbPath = getDatabasePath();
  ensureDirs(dbPath);

  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}

export function getDbHandle(): DbHandle {
  if (!globalForDb.__fridgeAiDb) {
    globalForDb.__fridgeAiDb = initDatabase();
  }
  return globalForDb.__fridgeAiDb;
}

export function getDb() {
  return getDbHandle().db;
}

export function getSqlite() {
  return getDbHandle().sqlite;
}

export function nowUtcSql(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}
