import { describe, expect, it } from 'vitest';
import { migrate, openDb } from '../src/db/index.js';

describe('openDb', () => {
  it('applies migrations once', () => {
    const db = openDb(':memory:');
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((r) => r.name);
    expect(tables).toEqual(
      expect.arrayContaining(['schema_migrations', 'service_status', 'settings']),
    );
    expect(migrate(db)).toEqual([]);
    db.close();
  });
});
