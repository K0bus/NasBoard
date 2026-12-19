-- Last known status of each connected service (cache survives restarts).
CREATE TABLE service_status (
  service    TEXT PRIMARY KEY,
  payload    TEXT NOT NULL,          -- JSON ServiceStatus
  checked_at TEXT NOT NULL           -- ISO-8601
);

-- Free-form key/value settings edited from the UI later (admin only).
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
