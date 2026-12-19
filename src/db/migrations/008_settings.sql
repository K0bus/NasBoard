-- Functional settings edited from /admin (they used to be environment variables).
-- `value` is JSON, or "v1:<iv>:<tag>:<ciphertext>" (AES-256-GCM) when `secret` = 1.
-- Replaces the placeholder table of 001, never used (always empty).
DROP TABLE IF EXISTS settings;
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  secret INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

-- Minimum seeding per tracker before an orphan torrent may be deleted (was SEED_RULES).
CREATE TABLE seed_rules (
  id INTEGER PRIMARY KEY,
  match TEXT NOT NULL UNIQUE COLLATE NOCASE,
  ratio REAL,
  days REAL,
  position INTEGER NOT NULL,
  CHECK (ratio IS NOT NULL OR days IS NOT NULL)
);
