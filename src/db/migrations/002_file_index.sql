-- One row per regular file under DATA_ROOT. Inodes and device ids are stored as TEXT:
-- on Unraid shfs they exceed 2^53, and they are only compared, never computed on.
CREATE TABLE files (
  path      TEXT PRIMARY KEY,
  area      TEXT NOT NULL CHECK (area IN ('media', 'torrents', 'other')),
  dev       TEXT NOT NULL,
  ino       TEXT NOT NULL,
  nlink     INTEGER NOT NULL,
  size      INTEGER NOT NULL,
  mtime_ns  TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX files_inode ON files (dev, ino);
CREATE INDEX files_area ON files (area);

-- History of scans (full or targeted), for the dashboard and debugging.
CREATE TABLE scans (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL CHECK (kind IN ('full', 'targeted')),
  reason      TEXT NOT NULL,
  scope       TEXT NOT NULL,          -- JSON array of scanned paths
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER,
  seen        INTEGER NOT NULL DEFAULT 0,
  added       INTEGER NOT NULL DEFAULT 0,
  changed     INTEGER NOT NULL DEFAULT 0,
  removed     INTEGER NOT NULL DEFAULT 0,
  errors      INTEGER NOT NULL DEFAULT 0,
  error       TEXT
);
