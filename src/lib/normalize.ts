import { eq } from 'drizzle-orm';
import { getDb } from '@/db';
import { nameAliases } from '@/db/schema';
import type { Location } from './validators';

const MARKETING_WORDS = [
  /【[^】]*】/g,
  /\[[^\]]*\]/g,
  /(盒马日日鲜|盒马鲜生|小象超市|美团买菜|叮咚买菜|精选|严选|新鲜直达|限时特惠|冷链直发)/g,
  /\s*(约?\d+(\.\d+)?\s*(g|kg|ml|l|克|千克|毫升|升)(\/[份袋盒瓶包只个枚])?)\s*$/i,
  /\s+/g,
];

export function cleanRawName(raw: string): string {
  let s = raw.trim();
  for (const re of MARKETING_WORDS) {
    s = s.replace(re, ' ');
  }
  return s.replace(/\s+/g, ' ').trim();
}

export function makeAliasKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, '');
}

export interface AliasSuggestion {
  canonicalName: string;
  defaultLocation: Location | null;
}

export function lookupAlias(rawName: string | null | undefined): AliasSuggestion | null {
  if (!rawName) return null;
  const db = getDb();
  const key = makeAliasKey(rawName);
  const cleanedKey = makeAliasKey(cleanRawName(rawName));

  const row =
    db.select().from(nameAliases).where(eq(nameAliases.rawPattern, key)).get() ||
    (cleanedKey && cleanedKey !== key
      ? db.select().from(nameAliases).where(eq(nameAliases.rawPattern, cleanedKey)).get()
      : undefined);

  if (!row) return null;
  return {
    canonicalName: row.canonicalName,
    defaultLocation: (row.defaultLocation as Location | null) ?? null,
  };
}
