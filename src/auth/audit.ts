import type { Db } from '../db/index.js';

export interface AuditEntry {
  id: number;
  at: string;
  username?: string;
  action: string;
  detail?: string;
  ip?: string;
}

export class AuditLog {
  constructor(private readonly db: Db) {}

  record(action: string, e: { username?: string; detail?: string; ip?: string } = {}): void {
    this.db
      .prepare('INSERT INTO audit_log (at, username, action, detail, ip) VALUES (?, ?, ?, ?, ?)')
      .run(new Date().toISOString(), e.username ?? null, action, e.detail ?? null, e.ip ?? null);
  }

  recent(limit = 50): AuditEntry[] {
    return (
      this.db
        .prepare(
          'SELECT id, at, username, action, detail, ip FROM audit_log ORDER BY id DESC LIMIT ?',
        )
        .all(limit) as {
        id: number;
        at: string;
        username: string | null;
        action: string;
        detail: string | null;
        ip: string | null;
      }[]
    ).map((r) => ({
      id: r.id,
      at: r.at,
      username: r.username ?? undefined,
      action: r.action,
      detail: r.detail ?? undefined,
      ip: r.ip ?? undefined,
    }));
  }
}
