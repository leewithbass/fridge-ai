import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { getDb, getSqlite, nowUtcSql } from '@/db';
import { batches, batchImages, batchItems, mutationRequests } from '@/db/schema';
import { AppError, sha256Hex } from '@/lib/http';
import { deleteRetainedImage } from '@/lib/image';
import { cleanRawName, lookupAlias } from '@/lib/normalize';
import {
  fromQuantityMilli,
  toQuantityMilli,
  type LlmRecognizeOutput,
  type Location,
} from '@/lib/validators';

export function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function findDuplicateCandidates(imageHashes: string[], fingerprint: string) {
  const db = getDb();
  const matchedBatchIds = new Set<string>();

  if (imageHashes.length > 0) {
    const imgHits = db
      .select({ batchId: batchImages.batchId })
      .from(batchImages)
      .where(inArray(batchImages.sha256, imageHashes))
      .all();
    for (const h of imgHits) matchedBatchIds.add(h.batchId);
  }

  if (fingerprint) {
    const fpHits = db
      .select({ id: batches.id })
      .from(batches)
      .where(eq(batches.sourceFingerprint, fingerprint))
      .all();
    for (const h of fpHits) matchedBatchIds.add(h.id);
  }

  if (matchedBatchIds.size === 0) return [];
  return db
    .select({
      batch_id: batches.id,
      merchant: batches.merchant,
      purchased_at: batches.purchasedAt,
      status: batches.status,
      created_at: batches.createdAt,
    })
    .from(batches)
    .where(inArray(batches.id, Array.from(matchedBatchIds)))
    .orderBy(desc(batches.createdAt))
    .limit(5)
    .all();
}

export function createRecognizedBatch(params: {
  llmOutput: LlmRecognizeOutput;
  images: Array<{ position: number; sha256: string; mimeType: string; retainedPath: string | null }>;
  keepNameAliases: boolean;
  idempotency?: {
    key: string;
    endpoint: string;
    requestHash: string;
  };
}) {
  const sqlite = getSqlite();
  const db = getDb();
  const batchId = makeId('b');
  const now = nowUtcSql();

  const sortedHashes = params.images.map((i) => i.sha256);
  const itemsSig = params.llmOutput.items
    .map((it) => `${it.raw_name || it.name || ''}:${it.quantity ?? ''}`)
    .sort()
    .join('|');
  const fingerprint = sha256Hex(
    `${params.llmOutput.source_type}|${sortedHashes.join(',')}|${params.llmOutput.merchant || ''}|${params.llmOutput.purchased_at || ''}|${itemsSig}`
  );

  const duplicateCandidates = findDuplicateCandidates(sortedHashes, fingerprint);

  const tx = sqlite.transaction(() => {
    db.insert(batches)
      .values({
        id: batchId,
        sourceType: params.llmOutput.source_type,
        merchant: params.llmOutput.merchant,
        purchasedAt: params.llmOutput.purchased_at,
        sourceFingerprint: fingerprint,
        warningsJson: JSON.stringify(params.llmOutput.warnings || []),
        status: 'pending',
        version: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    for (const img of params.images) {
      db.insert(batchImages)
        .values({
          id: makeId('img'),
          batchId,
          position: img.position,
          sha256: img.sha256,
          mimeType: img.mimeType,
          retainedPath: img.retainedPath,
        })
        .run();
    }

    for (const rawItem of params.llmOutput.items) {
      const alias = params.keepNameAliases
        ? lookupAlias(rawItem.raw_name || rawItem.name)
        : null;

      const cleanedName =
        alias?.canonicalName ||
        (rawItem.name ? rawItem.name.trim() : rawItem.raw_name ? cleanRawName(rawItem.raw_name) : null);

      const qtyMilli =
        typeof rawItem.quantity === 'number' && rawItem.quantity > 0
          ? toQuantityMilli(rawItem.quantity)
          : null;

      db.insert(batchItems)
        .values({
          id: makeId('bi'),
          batchId,
          rawName: rawItem.raw_name ?? null,
          name: cleanedName,
          quantityMilli: qtyMilli,
          unit: rawItem.unit ?? null,
          packageSpec: rawItem.package_spec ?? null,
          confidence: rawItem.confidence ?? null,
          warningsJson: JSON.stringify(rawItem.warnings || []),
          selected: 1,
          rememberAlias: 0,
        })
        .run();
    }

    // Write idempotency record inside the SAME SQLite transaction for atomic consistency
    if (params.idempotency) {
      db.insert(mutationRequests)
        .values({
          idempotencyKey: params.idempotency.key,
          endpoint: params.idempotency.endpoint,
          requestHash: params.idempotency.requestHash,
          responseJson: JSON.stringify({ batch_id: batchId }),
          createdAt: now,
        })
        .onConflictDoNothing()
        .run();
    }
  });

  tx();

  return {
    ...getBatchDetail(batchId),
    duplicate_candidates: duplicateCandidates,
  };
}

export function listBatches(status?: string) {
  const db = getDb();
  const q = db
    .select({
      id: batches.id,
      source_type: batches.sourceType,
      merchant: batches.merchant,
      purchased_at: batches.purchasedAt,
      status: batches.status,
      version: batches.version,
      created_at: batches.createdAt,
      updated_at: batches.updatedAt,
    })
    .from(batches);

  if (status && ['pending', 'committed', 'discarded'].includes(status)) {
    return q.where(eq(batches.status, status)).orderBy(desc(batches.createdAt)).limit(50).all();
  }
  return q.orderBy(desc(batches.createdAt)).limit(50).all();
}

export function getBatchDetail(batchId: string) {
  const db = getDb();
  const batch = db.select().from(batches).where(eq(batches.id, batchId)).get();
  if (!batch) {
    throw new AppError(404, 'BATCH_NOT_FOUND', '批次不存在');
  }

  const imgs = db
    .select({
      id: batchImages.id,
      position: batchImages.position,
      mime_type: batchImages.mimeType,
      retained_path: batchImages.retainedPath,
    })
    .from(batchImages)
    .where(eq(batchImages.batchId, batchId))
    .orderBy(asc(batchImages.position))
    .all()
    .map((img) => ({
      id: img.id,
      position: img.position,
      mime_type: img.mime_type,
      has_retained_image: Boolean(img.retained_path),
    }));

  const rows = db
    .select()
    .from(batchItems)
    .where(eq(batchItems.batchId, batchId))
    .all()
    .map((r) => ({
      id: r.id,
      raw_name: r.rawName,
      name: r.name,
      quantity: r.quantityMilli !== null ? fromQuantityMilli(r.quantityMilli) : null,
      unit: r.unit,
      package_spec: r.packageSpec,
      location: r.location as Location | null,
      confidence: r.confidence,
      warnings: JSON.parse(r.warningsJson || '[]') as string[],
      selected: r.selected === 1,
      remember_alias: r.rememberAlias === 1,
    }));

  return {
    batch_id: batch.id,
    source_type: batch.sourceType,
    merchant: batch.merchant,
    purchased_at: batch.purchasedAt,
    warnings: JSON.parse(batch.warningsJson || '[]') as string[],
    status: batch.status,
    version: batch.version,
    created_at: batch.createdAt,
    updated_at: batch.updatedAt,
    images: imgs,
    items: rows,
  };
}

export function patchBatchDraft(
  batchId: string,
  version: number,
  nextItems: Array<{
    id?: string;
    raw_name?: string | null;
    name?: string | null;
    quantity?: number | null;
    unit?: string | null;
    package_spec?: string | null;
    location?: Location | null;
    selected: boolean;
    remember_alias: boolean;
  }>
) {
  const sqlite = getSqlite();
  const db = getDb();

  const tx = sqlite.transaction(() => {
    const batch = db.select().from(batches).where(eq(batches.id, batchId)).get();
    if (!batch) throw new AppError(404, 'BATCH_NOT_FOUND', '批次不存在');
    if (batch.status !== 'pending') {
      throw new AppError(409, 'BATCH_NOT_PENDING', '仅待确认批次可编辑');
    }
    if (batch.version !== version) {
      throw new AppError(409, 'VERSION_CONFLICT', '草稿已被更新，请刷新后重试');
    }

    const existingRows = db.select().from(batchItems).where(eq(batchItems.batchId, batchId)).all();
    const existingIds = new Set(existingRows.map((r) => r.id));
    const keptIds = new Set<string>();

    for (const item of nextItems) {
      const hasQty = Object.prototype.hasOwnProperty.call(item, 'quantity');
      const hasUnit = Object.prototype.hasOwnProperty.call(item, 'unit');
      const qtyMilli =
        typeof item.quantity === 'number' && item.quantity > 0
          ? toQuantityMilli(item.quantity)
          : null;

      if (item.id && existingIds.has(item.id)) {
        keptIds.add(item.id);
        db.update(batchItems)
          .set({
            rawName: item.raw_name ?? null,
            name: item.name ?? null,
            ...(hasQty ? { quantityMilli: qtyMilli } : {}),
            ...(hasUnit ? { unit: item.unit ?? null } : {}),
            packageSpec: item.package_spec ?? null,
            location: item.location,
            selected: item.selected ? 1 : 0,
            rememberAlias: item.remember_alias ? 1 : 0,
          })
          .where(and(eq(batchItems.id, item.id), eq(batchItems.batchId, batchId)))
          .run();
      } else {
        const newId = makeId('bi');
        keptIds.add(newId);
        db.insert(batchItems)
          .values({
            id: newId,
            batchId,
            rawName: item.raw_name ?? null,
            name: item.name ?? null,
            quantityMilli: qtyMilli,
            unit: item.unit ?? null,
            packageSpec: item.package_spec ?? null,
            location: item.location ?? null,
            selected: item.selected ? 1 : 0,
            rememberAlias: item.remember_alias ? 1 : 0,
          })
          .run();
      }
    }

    for (const oldId of existingIds) {
      if (!keptIds.has(oldId)) {
        db.delete(batchItems).where(eq(batchItems.id, oldId)).run();
      }
    }

    const upd = db
      .update(batches)
      .set({ version: version + 1, updatedAt: nowUtcSql() })
      .where(and(eq(batches.id, batchId), eq(batches.version, version)))
      .run();

    if (upd.changes === 0) {
      throw new AppError(409, 'VERSION_CONFLICT', '草稿更新冲突，请刷新后重试');
    }
  });

  tx();
  return getBatchDetail(batchId);
}

export function discardBatch(batchId: string) {
  const db = getDb();
  const batch = db.select().from(batches).where(eq(batches.id, batchId)).get();
  if (!batch) throw new AppError(404, 'BATCH_NOT_FOUND', '批次不存在');
  if (batch.status === 'committed') {
    throw new AppError(409, 'BATCH_ALREADY_COMMITTED', '已入库批次不可放弃');
  }

  const imgs = db
    .select({ retainedPath: batchImages.retainedPath })
    .from(batchImages)
    .where(eq(batchImages.batchId, batchId))
    .all();

  for (const img of imgs) {
    deleteRetainedImage(img.retainedPath);
  }

  db.update(batchImages)
    .set({ retainedPath: null })
    .where(eq(batchImages.batchId, batchId))
    .run();

  db.update(batches)
    .set({
      status: 'discarded',
      version: batch.version + 1,
      updatedAt: nowUtcSql(),
    })
    .where(eq(batches.id, batchId))
    .run();

  return { batch_id: batchId, status: 'discarded' };
}
