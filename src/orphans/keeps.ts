import type { Db } from '../db/index.js';

export type KeepKind = 'torrent' | 'media' | 'stray';

export interface KeepEntry {
  kind: KeepKind;
  key: string;
  label: string;
  note?: string;
  createdBy?: string;
  createdAt: string;
}

export const NOTE_MAX = 200;

/** The "keep" list: orphans an admin decided to leave alone. */
export class KeepStore {
  constructor(private readonly db: Db) {}

  list(): KeepEntry[] {
    return (
      this.db
        .prepare(
          'SELECT kind, key, label, note, created_by, created_at FROM orphan_keeps ORDER BY created_at DESC, key',
        )
        .all() as {
        kind: KeepKind;
        key: string;
        label: string;
        note: string | null;
        created_by: string | null;
        created_at: string;
      }[]
    ).map((r) => ({
      kind: r.kind,
      key: r.key,
      label: r.label,
      note: r.note ?? undefined,
      createdBy: r.created_by ?? undefined,
      createdAt: r.created_at,
    }));
  }

  /** Adds (or updates the note of) entries; returns how many were new. */
  add(
    entries: { kind: KeepKind; key: string; label: string }[],
    by: { username?: string; note?: string },
  ): number {
    const note = by.note?.trim().slice(0, NOTE_MAX) || null;
    const now = new Date().toISOString();
    const insert = this.db.prepare(
      `INSERT INTO orphan_keeps (kind, key, label, note, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (kind, key) DO UPDATE SET note = coalesce(excluded.note, note)`,
    );
    const before = this.count();
    this.db.exec('BEGIN');
    try {
      for (const e of entries) insert.run(e.kind, e.key, e.label, note, by.username ?? null, now);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return this.count() - before;
  }

  remove(kind: KeepKind, key: string): boolean {
    return (
      this.db.prepare('DELETE FROM orphan_keeps WHERE kind = ? AND key = ?').run(kind, key)
        .changes > 0
    );
  }

  private count(): number {
    return (this.db.prepare('SELECT count(*) AS n FROM orphan_keeps').get() as { n: number }).n;
  }
}
