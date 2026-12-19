-- Manual deletions (step 8). A plan is what the admin previewed; it is executed at most once.
CREATE TABLE deletion_plans (
  id TEXT PRIMARY KEY,                 -- random, unguessable
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  items TEXT NOT NULL,                 -- JSON PlanItem[]
  executed_at TEXT,
  torrent_mode TEXT,                   -- with-data | torrent-only
  trash_batch TEXT                     -- folder name under .nasboard-trash, when files were moved
);

-- One row per item and attempt: the deletion journal.
CREATE TABLE deletions (
  id INTEGER PRIMARY KEY,
  plan_id TEXT NOT NULL,
  at TEXT NOT NULL,
  username TEXT NOT NULL,
  kind TEXT NOT NULL,                  -- torrent | media | stray
  target TEXT NOT NULL,                -- torrent name or path
  mode TEXT,                           -- with-data | torrent-only | trash | unlink
  bytes INTEGER NOT NULL DEFAULT 0,    -- size of the item
  status TEXT NOT NULL CHECK (status IN ('done', 'skipped', 'failed')),
  message TEXT
);
CREATE INDEX deletions_plan ON deletions(plan_id);
