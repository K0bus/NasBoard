-- When a periodic message was last handled. No row: it has just been turned on.
CREATE TABLE scheduled_messages (
  name    TEXT PRIMARY KEY,
  last_at TEXT NOT NULL
);
