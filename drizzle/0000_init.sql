-- v2.1 initial migration (no expiration / shelf-life fields)
CREATE TABLE IF NOT EXISTS schema_migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tag TEXT NOT NULL UNIQUE,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  custom_api_enabled INTEGER NOT NULL DEFAULT 0 CHECK (custom_api_enabled IN (0,1)),
  api_base_url TEXT NOT NULL DEFAULT '',
  api_key_enc TEXT NOT NULL DEFAULT '',
  api_key_last4 TEXT NOT NULL DEFAULT '',
  vision_model TEXT NOT NULL DEFAULT '',
  auto_delete_image INTEGER NOT NULL DEFAULT 1 CHECK (auto_delete_image IN (0,1)),
  keep_name_aliases INTEGER NOT NULL DEFAULT 1 CHECK (keep_name_aliases IN (0,1)),
  version INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS batches (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL CHECK (source_type IN
    ('food_photo','paper_receipt','app_screenshot','manual')),
  merchant TEXT,
  purchased_at TEXT,
  source_fingerprint TEXT,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending','committed','discarded')),
  version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_batches_status ON batches(status, created_at);
CREATE INDEX IF NOT EXISTS idx_batches_fingerprint ON batches(source_fingerprint);

CREATE TABLE IF NOT EXISTS batch_images (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
  retained_path TEXT,
  UNIQUE(batch_id, position)
);
CREATE INDEX IF NOT EXISTS idx_batch_images_hash ON batch_images(sha256);

CREATE TABLE IF NOT EXISTS batch_items (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  raw_name TEXT,
  name TEXT,
  quantity_milli INTEGER CHECK (quantity_milli > 0),
  unit TEXT,
  package_spec TEXT,
  location TEXT CHECK (location IN ('fridge','freezer','pantry')),
  confidence REAL CHECK (confidence BETWEEN 0 AND 1),
  warnings_json TEXT NOT NULL DEFAULT '[]',
  selected INTEGER NOT NULL DEFAULT 1 CHECK (selected IN (0,1)),
  remember_alias INTEGER NOT NULL DEFAULT 0 CHECK (remember_alias IN (0,1))
);
CREATE INDEX IF NOT EXISTS idx_batch_items_batch ON batch_items(batch_id);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  batch_item_id TEXT UNIQUE REFERENCES batch_items(id),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  raw_name TEXT,
  quantity_milli INTEGER NOT NULL CHECK (quantity_milli >= 0),
  unit TEXT NOT NULL CHECK (length(trim(unit)) > 0),
  package_spec TEXT,
  location TEXT NOT NULL CHECK (location IN ('fridge','freezer','pantry')),
  purchased_at TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','consumed','discarded')),
  version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((status='active' AND quantity_milli>0) OR
    (status IN ('consumed','discarded') AND quantity_milli=0))
);
CREATE INDEX IF NOT EXISTS idx_items_status_location ON items(status, location, created_at);
CREATE INDEX IF NOT EXISTS idx_items_name ON items(name);

CREATE TABLE IF NOT EXISTS name_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  raw_pattern TEXT NOT NULL UNIQUE,
  canonical_name TEXT NOT NULL,
  default_location TEXT CHECK (default_location IN ('fridge','freezer','pantry')),
  hit_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS inventory_events (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id),
  action TEXT NOT NULL CHECK (action IN
    ('add','edit','consume_all','deduct','discard','restore')),
  before_json TEXT,
  after_json TEXT NOT NULL,
  delta_milli INTEGER NOT NULL,
  item_version_before INTEGER,
  item_version_after INTEGER NOT NULL,
  reverts_event_id TEXT UNIQUE REFERENCES inventory_events(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_events_created ON inventory_events(created_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_events_item ON inventory_events(item_id, created_at);

CREATE TABLE IF NOT EXISTS mutation_requests (
  idempotency_key TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mutations_created ON mutation_requests(created_at);

-- AFTER UPDATE triggers (WHEN guard prevents recursive firing)
CREATE TRIGGER IF NOT EXISTS trg_settings_updated_at AFTER UPDATE ON settings
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE settings SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_batches_updated_at AFTER UPDATE ON batches
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE batches SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_items_updated_at AFTER UPDATE ON items
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE items SET updated_at = datetime('now') WHERE id = NEW.id;
END;
