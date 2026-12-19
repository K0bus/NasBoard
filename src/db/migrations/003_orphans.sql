-- Orphan computations: the summary is kept for every run (history), the full report only for
-- the latest successful one (older reports are cleared to keep the database small).
CREATE TABLE orphan_reports (
  id INTEGER PRIMARY KEY,
  reason TEXT NOT NULL,
  started_at TEXT NOT NULL,
  duration_ms INTEGER,
  summary TEXT,      -- JSON OrphanReport['summary']
  report TEXT,       -- JSON OrphanReport, latest successful run only
  error TEXT
);
