-- One row per hour (UTC), thinned to one per day after a month: storage curves and forecast.
-- A NULL column means the value was not available at that time.
CREATE TABLE metrics_history (
  at            TEXT PRIMARY KEY,  -- start of the hour, ISO 8601
  disk_total    INTEGER,
  disk_used     INTEGER,
  media_bytes   INTEGER,           -- distinct inodes with a path in the media folders
  torrent_bytes INTEGER,           -- distinct inodes only found in the torrent folders
  orphan_bytes  INTEGER            -- what deleting every orphan would free
);

-- Problems seen by the alert rules. A row is open while resolved_at is NULL.
CREATE TABLE alerts (
  id                  INTEGER PRIMARY KEY,
  key                 TEXT NOT NULL,
  level               TEXT NOT NULL CHECK (level IN ('warning', 'error')),
  title               TEXT NOT NULL,
  message             TEXT NOT NULL,
  since               TEXT NOT NULL,
  due_at              TEXT NOT NULL,  -- a problem shorter than its rule's delay is never reported
  notified_at         TEXT,
  resolved_at         TEXT,
  resolve_notified_at TEXT
);
CREATE UNIQUE INDEX alerts_open ON alerts (key) WHERE resolved_at IS NULL;
