import { desc, eq, like, or } from 'drizzle-orm';
import { getDb, nowUtcSql } from '@/db';
import { nameAliases } from '@/db/schema';
import { AppError } from '@/lib/http';
import { makeAliasKey } from '@/lib/normalize';
import type { Location } from '@/lib/validators';

export function listAliases(q?: string, limit = 100) {
  const db = getDb();
  const baseQuery = db
    .select({
      id: nameAliases.id,
      raw_pattern: nameAliases.rawPattern,
      canonical_name: nameAliases.canonicalName,
      default_location: nameAliases.defaultLocation,
      hit_count: nameAliases.hitCount,
      updated_at: nameAliases.updatedAt,
    })
    .from(nameAliases);

  if (q && q.trim()) {
    const pattern = `%${q.trim()}%`;
    return baseQuery
      .where(or(like(nameAliases.rawPattern, pattern), like(nameAliases.canonicalName, pattern)))
      .orderBy(desc(nameAliases.hitCount), desc(nameAliases.updatedAt))
      .limit(limit)
      .all();
  }

  return baseQuery
    .orderBy(desc(nameAliases.hitCount), desc(nameAliases.updatedAt))
    .limit(limit)
    .all();
}

export function deleteAlias(id: number): boolean {
  const db = getDb();
  const res = db.delete(nameAliases).where(eq(nameAliases.id, id)).run();
  if (res.changes === 0) {
    throw new AppError(404, 'ALIAS_NOT_FOUND', '别名记录不存在');
  }
  return true;
}

export function upsertAlias(
  rawName: string,
  canonicalName: string,
  defaultLocation: Location
) {
  const pattern = makeAliasKey(rawName);
  if (!pattern || !canonicalName.trim()) return;
  const db = getDb();
  const existing = db
    .select()
    .from(nameAliases)
    .where(eq(nameAliases.rawPattern, pattern))
    .get();

  if (existing) {
    db.update(nameAliases)
      .set({
        canonicalName: canonicalName.trim(),
        defaultLocation,
        hitCount: existing.hitCount + 1,
        updatedAt: nowUtcSql(),
      })
      .where(eq(nameAliases.id, existing.id))
      .run();
  } else {
    db.insert(nameAliases)
      .values({
        rawPattern: pattern,
        canonicalName: canonicalName.trim(),
        defaultLocation,
        hitCount: 1,
        updatedAt: nowUtcSql(),
      })
      .run();
  }
}
