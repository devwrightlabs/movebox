-- MoveBox Cloudflare D1 / SQLite Schema
-- Photo binaries live strictly in Cloudflare R2 (PHOTOS_BUCKET) or local disk in Express.
-- D1/SQLite stores ONLY photo_key + photo_sha256 metadata (ZERO raw binary or data-URL blobs).

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  pi_uid TEXT NOT NULL UNIQUE,
  pi_username TEXT NOT NULL,
  move_date TEXT,
  move_title TEXT NOT NULL DEFAULT 'My Move',
  pass_tier TEXT NOT NULL DEFAULT 'free',
  pass_unlocked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS boxes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  box_code TEXT NOT NULL,
  room TEXT NOT NULL,
  items_json TEXT NOT NULL DEFAULT '[]',
  priorities_json TEXT NOT NULL DEFAULT '[]',
  is_heavy INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'packed',
  notes TEXT NOT NULL DEFAULT '',
  storage_unit TEXT NOT NULL DEFAULT '',
  photo_key TEXT,
  photo_sha256 TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_boxes_user_id ON boxes(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_boxes_user_code ON boxes(user_id, box_code);

CREATE TABLE IF NOT EXISTS share_links (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'mover',
  allow_checkoff INTEGER NOT NULL DEFAULT 1,
  label TEXT NOT NULL DEFAULT '',
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_share_links_user ON share_links(user_id);
CREATE INDEX IF NOT EXISTS idx_share_links_token ON share_links(token);

CREATE TABLE IF NOT EXISTS condition_proofs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  box_code TEXT NOT NULL DEFAULT '',
  item_name TEXT NOT NULL,
  declared_value_pi REAL NOT NULL DEFAULT 0,
  pre_notes TEXT NOT NULL DEFAULT '',
  pre_photo_key TEXT,
  pre_photo_sha256 TEXT NOT NULL,
  pre_captured_at TEXT NOT NULL,
  damaged INTEGER NOT NULL DEFAULT 0,
  post_notes TEXT NOT NULL DEFAULT '',
  post_photo_key TEXT,
  post_photo_sha256 TEXT,
  post_captured_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_condition_proofs_user ON condition_proofs(user_id);

CREATE TABLE IF NOT EXISTS checklist_items (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  milestone TEXT NOT NULL,
  days_before INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  completed INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_checklist_user ON checklist_items(user_id);

CREATE TABLE IF NOT EXISTS declutter_items (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  room TEXT NOT NULL DEFAULT 'Living Room',
  estimated_pi REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'to_sell',
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_declutter_user ON declutter_items(user_id);

CREATE TABLE IF NOT EXISTS pass_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  tier TEXT NOT NULL,
  usd_amount REAL NOT NULL,
  pi_amount REAL NOT NULL,
  pi_usd_rate REAL NOT NULL,
  payment_id TEXT UNIQUE,
  txid TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_pass_orders_user ON pass_orders(user_id);
