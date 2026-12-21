import { and, asc, desc, eq, gt, inArray, like, lt, or, sql } from 'drizzle-orm';
import { getDb, getSqlite, nowUtcSql } from '@/db';
import { batches, batchImages, batchItems, inventoryEvents, items, mutationRequests } from '@/db/schema';
import { AppError, sha256Hex } from '@/lib/http';
import { fromQuantityMilli, toQuantityMilli, type Location } from '@/lib/validators';
import { upsertAlias } from './aliases';
import { makeId } from './batches';
import { getSettingsRow } from './settings';

export function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ t: createdAt, id }), 'utf8').toString('base64url');
}

export function encodeNameCursor(name: string, id: string): string {
  return Buffer.from(JSON.stringify({ n: name, id }), 'utf8').toString('base64url');
}

export function decodeCursor(
  cursor?: string | null
): { t?: string; n?: string; id: string } | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      t?: unknown;
      n?: unknown;
      id?: unknown;
    };
    if (typeof parsed.id !== 'string' || !parsed.id) return null;
    if (typeof parsed.t === 'string' && parsed.t) {
      return { t: parsed.t, id: parsed.id };
    }
    if (typeof parsed.n === 'string' && parsed.n.length > 0) {
      return { n: parsed.n, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

function formatItem(row: typeof items.$inferSelect) {
  return {
    id: row.id,
    batch_item_id: row.batchItemId,
    name: row.name,
    raw_name: row.rawName,
    quantity: fromQuantityMilli(row.quantityMilli),
    quantity_milli: row.quantityMilli,
    unit: row.unit,
    package_spec: row.packageSpec,
    location: row.location as Location,
    purchased_at: row.purchasedAt,
    status: row.status,
    version: row.version,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function checkIdempotency(idempotencyKey: string | null, endpoint: string, reqHash: string) {
  if (!idempotencyKey) return null;
  const db = getDb();
  const existing = db
    .select()
    .from(mutationRequests)
    .where(eq(mutationRequests.idempotencyKey, idempotencyKey))
    .get();

  if (!existing) return null;
  if (existing.requestHash !== reqHash || existing.endpoint !== endpoint) {
    throw new AppError(409, 'IDEMPOTENCY_CONFLICT', '相同的 Idempotency-Key 不能用于不同请求');
  }
  return JSON.parse(existing.responseJson);
}

function saveIdempotency(
  idempotencyKey: string | null,
  endpoint: string,
  reqHash: string,
  responseObj: unknown
) {
  if (!idempotencyKey) return;
  const db = getDb();
  db.insert(mutationRequests)
    .values({
      idempotencyKey,
      endpoint,
      requestHash: reqHash,
      responseJson: JSON.stringify(responseObj),
      createdAt: nowUtcSql(),
    })
    .run();
}

export function createManualItem(
  input: {
    name: string;
    raw_name?: string | null;
    quantity?: number;
    unit?: string;
    package_spec?: string | null;
    location?: Location;
    purchased_at?: string | null;
  },
  idempotencyKey: string | null
) {
  const endpoint = 'POST /api/items';
  const reqHash = sha256Hex(JSON.stringify(input));
  const cached = checkIdempotency(idempotencyKey, endpoint, reqHash);
  if (cached) return cached;

  const sqlite = getSqlite();
  const db = getDb();
  const now = nowUtcSql();
  const batchId = makeId('b');
  const batchItemId = makeId('bi');
  const itemId = makeId('i');
  const eventId = makeId('ev');
  const qtyMilli = toQuantityMilli(input.quantity ?? 1);
  const unit = input.unit?.trim() || '份';

  const tx = sqlite.transaction(() => {
    db.insert(batches)
      .values({
        id: batchId,
        sourceType: 'manual',
        merchant: null,
        purchasedAt: input.purchased_at ?? null,
        warningsJson: '[]',
        status: 'committed',
        version: 1,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    db.insert(batchItems)
      .values({
        id: batchItemId,
        batchId,
        rawName: input.raw_name ?? input.name,
        name: input.name,
        quantityMilli: qtyMilli,
        unit,
        packageSpec: input.package_spec ?? null,
        location: input.location ?? 'pantry',
        selected: 1,
        rememberAlias: 0,
      })
      .run();

    db.insert(items)
      .values({
        id: itemId,
        batchItemId,
        name: input.name,
        rawName: input.raw_name ?? input.name,
        quantityMilli: qtyMilli,
        unit,
        packageSpec: input.package_spec ?? null,
        location: input.location ?? 'pantry',
        purchasedAt: input.purchased_at ?? null,
        status: 'active',
        version: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const created = db.select().from(items).where(eq(items.id, itemId)).get()!;
    db.insert(inventoryEvents)
      .values({
        id: eventId,
        itemId,
        action: 'add',
        beforeJson: null,
        afterJson: JSON.stringify(formatItem(created)),
        deltaMilli: qtyMilli,
        itemVersionBefore: null,
        itemVersionAfter: 0,
        createdAt: now,
      })
      .run();

    const resObj = { item: formatItem(created), batch_id: batchId, operation_id: eventId };
    saveIdempotency(idempotencyKey, endpoint, reqHash, resObj);
    return resObj;
  });

  return tx();
}

export function commitBatchItems(
  input: {
    batch_id: string;
    version: number;
    selected_ids: string[];
    allow_duplicate: boolean;
  },
  idempotencyKey: string | null
) {
  const endpoint = 'POST /api/items/batch';
  const reqHash = sha256Hex(JSON.stringify(input));
  const cached = checkIdempotency(idempotencyKey, endpoint, reqHash);
  if (cached) return cached;

  const sqlite = getSqlite();
  const db = getDb();
  const settingsRow = getSettingsRow();
  const now = nowUtcSql();

  const tx = sqlite.transaction(() => {
    const batch = db.select().from(batches).where(eq(batches.id, input.batch_id)).get();
    if (!batch) throw new AppError(404, 'BATCH_NOT_FOUND', '批次不存在');
    if (batch.status !== 'pending') {
      throw new AppError(409, 'BATCH_ALREADY_PROCESSED', '该批次已提交或已放弃');
    }
    if (batch.version !== input.version) {
      throw new AppError(409, 'VERSION_CONFLICT', '批次版本已更新，请刷新后重试');
    }

    // Duplicate-import check against committed batches
    if (!input.allow_duplicate) {
      const dupIds = new Set<string>();
      if (batch.sourceFingerprint) {
        const fpMatches = db
          .select({ id: batches.id })
          .from(batches)
          .where(
            and(
              eq(batches.sourceFingerprint, batch.sourceFingerprint),
              eq(batches.status, 'committed')
            )
          )
          .all();
        for (const m of fpMatches) {
          if (m.id !== batch.id) dupIds.add(m.id);
        }
      }
      const imgs = db
        .select({ sha256: batchImages.sha256 })
        .from(batchImages)
        .where(eq(batchImages.batchId, batch.id))
        .all()
        .map((i) => i.sha256);
      if (imgs.length > 0) {
        const imgMatches = db
          .select({ batchId: batchImages.batchId })
          .from(batchImages)
          .innerJoin(batches, eq(batchImages.batchId, batches.id))
          .where(and(inArray(batchImages.sha256, imgs), eq(batches.status, 'committed')))
          .all();
        for (const m of imgMatches) {
          if (m.batchId !== batch.id) dupIds.add(m.batchId);
        }
      }
      if (dupIds.size > 0) {
        throw new AppError(
          409,
          'DUPLICATE_BATCH',
          '检测到该批次与历史已入库记录高度重合（疑似重复小票/订单截图），请确认是否仍要继续入库'
        );
      }
    }

    const selectedRows = db
      .select()
      .from(batchItems)
      .where(
        and(eq(batchItems.batchId, input.batch_id), inArray(batchItems.id, input.selected_ids))
      )
      .all();

    if (selectedRows.length !== new Set(input.selected_ids).size) {
      throw new AppError(422, 'INVALID_SELECTION', '所选条目不存在或不属于该批次');
    }

    const insertedIds: string[] = [];

    for (const draft of selectedRows) {
      if (!draft.name?.trim()) {
        throw new AppError(422, 'INVALID_DRAFT_ITEM', '选中条目存在缺失名称的数据');
      }

      const quantityMilli =
        draft.quantityMilli && draft.quantityMilli > 0
          ? draft.quantityMilli
          : toQuantityMilli(1);
      const unit = draft.unit?.trim() || '份';
      const location = (draft.location as Location | null) ?? 'pantry';
      const itemId = makeId('i');
      const eventId = makeId('ev');
      db.insert(items)
        .values({
          id: itemId,
          batchItemId: draft.id,
          name: draft.name.trim(),
          rawName: draft.rawName,
          quantityMilli,
          unit,
          packageSpec: draft.packageSpec,
          location,
          purchasedAt: batch.purchasedAt,
          status: 'active',
          version: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const created = db.select().from(items).where(eq(items.id, itemId)).get()!;
      db.insert(inventoryEvents)
        .values({
          id: eventId,
          itemId,
          action: 'add',
          beforeJson: null,
          afterJson: JSON.stringify(formatItem(created)),
          deltaMilli: quantityMilli,
          itemVersionBefore: null,
          itemVersionAfter: 0,
          createdAt: now,
        })
        .run();

      if (settingsRow.keepNameAliases === 1 && draft.rememberAlias === 1 && draft.rawName) {
        upsertAlias(draft.rawName, draft.name.trim(), location);
      }

      insertedIds.push(itemId);
    }

    const upd = db
      .update(batches)
      .set({
        status: 'committed',
        version: input.version + 1,
        updatedAt: now,
      })
      .where(and(eq(batches.id, input.batch_id), eq(batches.version, input.version)))
      .run();

    if (upd.changes === 0) {
      throw new AppError(409, 'VERSION_CONFLICT', '批次提交冲突，请刷新后重试');
    }

    const resObj = { inserted: insertedIds.length, item_ids: insertedIds };
    saveIdempotency(idempotencyKey, endpoint, reqHash, resObj);
    return resObj;
  });

  return tx();
}

export function listItems(params: {
  q?: string;
  location?: string;
  status?: string;
  sort?: string;
  cursor?: string | null;
  limit?: number;
}) {
  const db = getDb();
  const status = params.status || 'active';
  const limit = Math.min(Math.max(params.limit || 50, 1), 200);
  const decoded = decodeCursor(params.cursor);
  const isNameSort = params.sort === 'name';

  const conditions = [eq(items.status, status)];
  if (
    params.location &&
    params.location !== 'all' &&
    ['fridge', 'freezer', 'pantry'].includes(params.location)
  ) {
    conditions.push(eq(items.location, params.location));
  }
  if (params.q && params.q.trim()) {
    const p = `%${params.q.trim()}%`;
    conditions.push(
      or(
        like(items.name, p),
        like(items.rawName, p),
        like(items.packageSpec, p),
        sql`EXISTS (
          SELECT 1 FROM name_aliases a
          WHERE (a.canonical_name = ${items.name} OR a.raw_pattern LIKE ${p})
            AND (a.canonical_name LIKE ${p} OR lower(coalesce(${items.rawName}, '')) LIKE '%' || a.raw_pattern || '%')
        )`
      )!
    );
  }
  if (decoded) {
    if (isNameSort && decoded.n !== undefined) {
      conditions.push(
        or(
          gt(items.name, decoded.n),
          and(eq(items.name, decoded.n), gt(items.id, decoded.id))
        )!
      );
    } else if (!isNameSort && decoded.t !== undefined) {
      conditions.push(
        or(
          lt(items.createdAt, decoded.t),
          and(eq(items.createdAt, decoded.t), lt(items.id, decoded.id))
        )!
      );
    }
  }

  const orderBy = isNameSort
    ? [asc(items.name), asc(items.id)]
    : [desc(items.createdAt), desc(items.id)];

  const rawRows = db
    .select()
    .from(items)
    .where(and(...conditions))
    .orderBy(...orderBy)
    .limit(limit + 1)
    .all();

  const hasMore = rawRows.length > limit;
  const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? isNameSort
        ? encodeNameCursor(lastRow.name, lastRow.id)
        : encodeCursor(lastRow.createdAt, lastRow.id)
      : null;

  const countRows = db
    .select({
      location: items.location,
      count: sql<number>`count(*)`,
    })
    .from(items)
    .where(eq(items.status, 'active'))
    .groupBy(items.location)
    .all();

  const counts = { all: 0, fridge: 0, freezer: 0, pantry: 0 };
  for (const r of countRows) {
    if (r.location === 'fridge' || r.location === 'freezer' || r.location === 'pantry') {
      counts[r.location] = Number(r.count);
      counts.all += Number(r.count);
    }
  }

  return {
    items: pageRows.map(formatItem),
    next_cursor: nextCursor,
    counts,
  };
}

export function editItem(
  itemId: string,
  input: {
    version: number;
    name?: string;
    quantity?: number;
    unit?: string;
    package_spec?: string | null;
    location?: Location;
  },
  idempotencyKey: string | null
) {
  const endpoint = `PATCH /api/items/${itemId}`;
  const reqHash = sha256Hex(JSON.stringify(input));
  const cached = checkIdempotency(idempotencyKey, endpoint, reqHash);
  if (cached) return cached;

  const sqlite = getSqlite();
  const db = getDb();
  const now = nowUtcSql();

  const tx = sqlite.transaction(() => {
    const current = db.select().from(items).where(eq(items.id, itemId)).get();
    if (!current) throw new AppError(404, 'ITEM_NOT_FOUND', '食材不存在');
    if (current.status !== 'active') {
      throw new AppError(409, 'ITEM_NOT_ACTIVE', '仅在库食材可编辑');
    }
    if (current.version !== input.version) {
      throw new AppError(409, 'VERSION_CONFLICT', '食材状态已变更，请刷新后重试');
    }

    const nextQtyMilli =
      input.quantity !== undefined ? toQuantityMilli(input.quantity) : current.quantityMilli;
    const beforeObj = formatItem(current);

    const upd = db
      .update(items)
      .set({
        name: input.name ?? current.name,
        quantityMilli: nextQtyMilli,
        unit: input.unit ?? current.unit,
        packageSpec: input.package_spec !== undefined ? input.package_spec : current.packageSpec,
        location: input.location ?? current.location,
        version: current.version + 1,
        updatedAt: now,
      })
      .where(and(eq(items.id, itemId), eq(items.version, input.version)))
      .run();

    if (upd.changes === 0) {
      throw new AppError(409, 'VERSION_CONFLICT', '更新冲突，请刷新后重试');
    }

    const updated = db.select().from(items).where(eq(items.id, itemId)).get()!;
    const eventId = makeId('ev');
    db.insert(inventoryEvents)
      .values({
        id: eventId,
        itemId,
        action: 'edit',
        beforeJson: JSON.stringify(beforeObj),
        afterJson: JSON.stringify(formatItem(updated)),
        deltaMilli: nextQtyMilli - current.quantityMilli,
        itemVersionBefore: current.version,
        itemVersionAfter: updated.version,
        createdAt: now,
      })
      .run();

    const resObj = { item: formatItem(updated), operation_id: eventId };
    saveIdempotency(idempotencyKey, endpoint, reqHash, resObj);
    return resObj;
  });

  return tx();
}

export function consumeOrRestoreItem(
  itemId: string,
  input: {
    action: 'consume_all' | 'deduct' | 'discard' | 'restore';
    quantity?: number;
    version: number;
    operation_id?: string;
  },
  idempotencyKey: string | null
) {
  const endpoint = `POST /api/items/${itemId}/consume`;
  const reqHash = sha256Hex(JSON.stringify(input));
  const cached = checkIdempotency(idempotencyKey, endpoint, reqHash);
  if (cached) return cached;

  const sqlite = getSqlite();
  const db = getDb();
  const now = nowUtcSql();

  const tx = sqlite.transaction(() => {
    const current = db.select().from(items).where(eq(items.id, itemId)).get();
    if (!current) throw new AppError(404, 'ITEM_NOT_FOUND', '食材不存在');
    if (current.version !== input.version) {
      throw new AppError(409, 'VERSION_CONFLICT', '食材状态已变更，请刷新后重试');
    }

    const beforeObj = formatItem(current);
    let nextQtyMilli = current.quantityMilli;
    let nextStatus = current.status;
    let nextName = current.name;
    let nextUnit = current.unit;
    let nextSpec = current.packageSpec;
    let nextLoc = current.location;
    let revertsEventId: string | null = null;

    if (input.action === 'restore') {
      if (!input.operation_id) {
        throw new AppError(400, 'OPERATION_ID_REQUIRED', '恢复操作必须提供 operation_id');
      }

      const targetEvent = db
        .select()
        .from(inventoryEvents)
        .where(
          and(eq(inventoryEvents.id, input.operation_id), eq(inventoryEvents.itemId, itemId))
        )
        .get();

      if (!targetEvent) {
        throw new AppError(404, 'EVENT_NOT_FOUND', '目标历史事件不存在');
      }

      if (targetEvent.action === 'add' || targetEvent.action === 'restore') {
        throw new AppError(409, 'EVENT_NOT_RESTORABLE', '入库或恢复事件不支持直接撤销，请使用编辑或消耗调整');
      }

      if (targetEvent.itemVersionAfter !== current.version) {
        throw new AppError(409, 'EVENT_SUPERSEDED', '该记录已被后续操作覆盖，无法直接撤销');
      }

      const alreadyReverted = db
        .select({ id: inventoryEvents.id })
        .from(inventoryEvents)
        .where(eq(inventoryEvents.revertsEventId, targetEvent.id))
        .get();
      if (alreadyReverted) {
        throw new AppError(409, 'EVENT_ALREADY_REVERTED', '该记录已被撤销');
      }

      if (!targetEvent.beforeJson) {
        throw new AppError(409, 'EVENT_NO_SNAPSHOT', '缺少恢复快照');
      }

      const snap = JSON.parse(targetEvent.beforeJson) as {
        name: string;
        quantity_milli: number;
        unit: string;
        package_spec: string | null;
        location: string;
        status: string;
      };

      nextName = snap.name;
      nextQtyMilli = snap.quantity_milli;
      nextUnit = snap.unit;
      nextSpec = snap.package_spec;
      nextLoc = snap.location;
      nextStatus = snap.status;
      revertsEventId = targetEvent.id;
    } else {
      if (current.status !== 'active') {
        throw new AppError(409, 'ITEM_NOT_ACTIVE', '仅在库食材可消耗或丢弃');
      }
      if (input.action === 'consume_all') {
        nextQtyMilli = 0;
        nextStatus = 'consumed';
      } else if (input.action === 'discard') {
        nextQtyMilli = 0;
        nextStatus = 'discarded';
      } else if (input.action === 'deduct') {
        if (input.quantity === undefined) {
          throw new AppError(400, 'QUANTITY_REQUIRED', '部分消耗必须指定扣减数量');
        }
        const deductMilli = toQuantityMilli(input.quantity);
        if (deductMilli > current.quantityMilli) {
          throw new AppError(422, 'EXCEEDS_STOCK', '扣减数量不能超过当前库存');
        }
        nextQtyMilli = current.quantityMilli - deductMilli;
        nextStatus = nextQtyMilli === 0 ? 'consumed' : 'active';
      }
    }

    const upd = db
      .update(items)
      .set({
        name: nextName,
        quantityMilli: nextQtyMilli,
        unit: nextUnit,
        packageSpec: nextSpec,
        location: nextLoc,
        status: nextStatus,
        version: current.version + 1,
        updatedAt: now,
      })
      .where(and(eq(items.id, itemId), eq(items.version, input.version)))
      .run();

    if (upd.changes === 0) {
      throw new AppError(409, 'VERSION_CONFLICT', '操作冲突，请刷新后重试');
    }

    const updated = db.select().from(items).where(eq(items.id, itemId)).get()!;
    const eventId = makeId('ev');

    db.insert(inventoryEvents)
      .values({
        id: eventId,
        itemId,
        action: input.action,
        beforeJson: JSON.stringify(beforeObj),
        afterJson: JSON.stringify(formatItem(updated)),
        deltaMilli: nextQtyMilli - current.quantityMilli,
        itemVersionBefore: current.version,
        itemVersionAfter: updated.version,
        revertsEventId,
        createdAt: now,
      })
      .run();

    const resObj = { item: formatItem(updated), operation_id: eventId };
    saveIdempotency(idempotencyKey, endpoint, reqHash, resObj);
    return resObj;
  });

  return tx();
}

export function listHistoryEvents(params: {
  item_id?: string;
  action?: string;
  cursor?: string | null;
  limit?: number;
}) {
  const db = getDb();
  const limit = Math.min(Math.max(params.limit || 50, 1), 200);
  const decoded = decodeCursor(params.cursor);
  const conditions = [];
  if (params.item_id) conditions.push(eq(inventoryEvents.itemId, params.item_id));
  if (params.action) conditions.push(eq(inventoryEvents.action, params.action));
  if (decoded && decoded.t !== undefined) {
    conditions.push(
      or(
        lt(inventoryEvents.createdAt, decoded.t),
        and(eq(inventoryEvents.createdAt, decoded.t), lt(inventoryEvents.id, decoded.id))
      )!
    );
  }

  const query = db
    .select({
      event: inventoryEvents,
      itemVersion: items.version,
      itemName: items.name,
    })
    .from(inventoryEvents)
    .innerJoin(items, eq(inventoryEvents.itemId, items.id));

  const rawRows = (conditions.length > 0 ? query.where(and(...conditions)) : query)
    .orderBy(desc(inventoryEvents.createdAt), desc(inventoryEvents.id))
    .limit(limit + 1)
    .all();

  const hasMore = rawRows.length > limit;
  const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow ? encodeCursor(lastRow.event.createdAt, lastRow.event.id) : null;

  const revertedSet = new Set(
    db
      .select({ rid: inventoryEvents.revertsEventId })
      .from(inventoryEvents)
      .all()
      .map((r) => r.rid)
      .filter(Boolean)
  );

  return {
    events: pageRows.map(({ event, itemVersion, itemName }) => ({
      id: event.id,
      item_id: event.itemId,
      item_name: itemName,
      action: event.action,
      delta: fromQuantityMilli(event.deltaMilli),
      before: event.beforeJson ? JSON.parse(event.beforeJson) : null,
      after: JSON.parse(event.afterJson),
      item_version_after: event.itemVersionAfter,
      current_item_version: itemVersion,
      can_restore:
        event.action !== 'add' &&
        event.action !== 'restore' &&
        event.itemVersionAfter === itemVersion &&
        !revertedSet.has(event.id),
      created_at: event.createdAt,
    })),
    next_cursor: nextCursor,
  };
}
