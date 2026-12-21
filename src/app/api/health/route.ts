import { NextResponse } from 'next/server';
import { getSqlite } from '@/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const sqlite = getSqlite();
    const journalMode = sqlite.pragma('journal_mode', { simple: true });
    const row = sqlite
      .prepare('SELECT COUNT(*) as cnt FROM schema_migrations')
      .get() as { cnt: number };

    return NextResponse.json(
      { ok: true, db: String(journalMode), schema_version: row?.cnt ?? 0 },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch {
    return NextResponse.json(
      { ok: false, db: 'unavailable' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
