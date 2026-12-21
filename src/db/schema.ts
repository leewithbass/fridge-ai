import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const settings = sqliteTable('settings', {
  id: integer('id').primaryKey(),
  customApiEnabled: integer('custom_api_enabled').notNull().default(0),
  apiBaseUrl: text('api_base_url').notNull().default(''),
  apiKeyEnc: text('api_key_enc').notNull().default(''),
  apiKeyLast4: text('api_key_last4').notNull().default(''),
  visionModel: text('vision_model').notNull().default(''),
  autoDeleteImage: integer('auto_delete_image').notNull().default(1),
  keepNameAliases: integer('keep_name_aliases').notNull().default(1),
  version: integer('version').notNull().default(0),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(datetime('now'))`),
});

export const batches = sqliteTable(
  'batches',
  {
    id: text('id').primaryKey(),
    sourceType: text('source_type').notNull(), // food_photo | paper_receipt | app_screenshot | manual
    merchant: text('merchant'),
    purchasedAt: text('purchased_at'),
    sourceFingerprint: text('source_fingerprint'),
    warningsJson: text('warnings_json').notNull().default('[]'),
    status: text('status').notNull().default('pending'), // pending | committed | discarded
    version: integer('version').notNull().default(0),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => ({
    statusIdx: index('idx_batches_status').on(table.status, table.createdAt),
    fpIdx: index('idx_batches_fingerprint').on(table.sourceFingerprint),
  })
);

export const batchImages = sqliteTable(
  'batch_images',
  {
    id: text('id').primaryKey(),
    batchId: text('batch_id')
      .notNull()
      .references(() => batches.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    sha256: text('sha256').notNull(),
    mimeType: text('mime_type').notNull().default('image/jpeg'),
    retainedPath: text('retained_path'),
  },
  (table) => ({
    uniqPos: uniqueIndex('uniq_batch_images_pos').on(table.batchId, table.position),
    hashIdx: index('idx_batch_images_hash').on(table.sha256),
  })
);

export const batchItems = sqliteTable(
  'batch_items',
  {
    id: text('id').primaryKey(),
    batchId: text('batch_id')
      .notNull()
      .references(() => batches.id, { onDelete: 'cascade' }),
    rawName: text('raw_name'),
    name: text('name'),
    quantityMilli: integer('quantity_milli'),
    unit: text('unit'),
    packageSpec: text('package_spec'),
    location: text('location'), // fridge | freezer | pantry
    confidence: real('confidence'),
    warningsJson: text('warnings_json').notNull().default('[]'),
    selected: integer('selected').notNull().default(1),
    rememberAlias: integer('remember_alias').notNull().default(0),
  },
  (table) => ({
    batchIdx: index('idx_batch_items_batch').on(table.batchId),
  })
);

export const items = sqliteTable(
  'items',
  {
    id: text('id').primaryKey(),
    batchItemId: text('batch_item_id')
      .unique()
      .references(() => batchItems.id),
    name: text('name').notNull(),
    rawName: text('raw_name'),
    quantityMilli: integer('quantity_milli').notNull(),
    unit: text('unit').notNull(),
    packageSpec: text('package_spec'),
    location: text('location').notNull(), // fridge | freezer | pantry
    purchasedAt: text('purchased_at'),
    status: text('status').notNull().default('active'), // active | consumed | discarded
    version: integer('version').notNull().default(0),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => ({
    statusLocIdx: index('idx_items_status_location').on(
      table.status,
      table.location,
      table.createdAt
    ),
    nameIdx: index('idx_items_name').on(table.name),
  })
);

export const nameAliases = sqliteTable('name_aliases', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  rawPattern: text('raw_pattern').notNull().unique(),
  canonicalName: text('canonical_name').notNull(),
  defaultLocation: text('default_location'),
  hitCount: integer('hit_count').notNull().default(0),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(datetime('now'))`),
});

export const inventoryEvents = sqliteTable(
  'inventory_events',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id),
    action: text('action').notNull(), // add | edit | consume_all | deduct | discard | restore
    beforeJson: text('before_json'),
    afterJson: text('after_json').notNull(),
    deltaMilli: integer('delta_milli').notNull(),
    itemVersionBefore: integer('item_version_before'),
    itemVersionAfter: integer('item_version_after').notNull(),
    revertsEventId: text('reverts_event_id').unique(),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => ({
    createdIdx: index('idx_events_created').on(table.createdAt, table.id),
    itemIdx: index('idx_events_item').on(table.itemId, table.createdAt),
  })
);

export const mutationRequests = sqliteTable(
  'mutation_requests',
  {
    idempotencyKey: text('idempotency_key').primaryKey(),
    endpoint: text('endpoint').notNull(),
    requestHash: text('request_hash').notNull(),
    responseJson: text('response_json').notNull(),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => ({
    createdIdx: index('idx_mutations_created').on(table.createdAt),
  })
);
