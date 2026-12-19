-- Home page catalogue (step 7). Status comes from Uptime Kuma, matched by monitor name.
CREATE TABLE apps (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT,                     -- http(s) only; NULL = status tile without link
  description TEXT,
  icon TEXT,                    -- short text or emoji; NULL = monogram
  category TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL,
  monitor TEXT,                 -- Kuma monitor name; NULL = same name as the app
  admin_only INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
