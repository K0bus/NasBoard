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
    return this.page({ limit });
  }

  /** Newest first, optionally one action only. */
  page(opts: { action?: string; limit: number; offset?: number }): AuditEntry[] {
    const where = opts.action ? 'WHERE action = ?' : '';
    const params: (string | number)[] = opts.action ? [opts.action] : [];
    return (
      this.db
        .prepare(
          `SELECT id, at, username, action, detail, ip FROM audit_log ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
        )
        .all(...params, opts.limit, opts.offset ?? 0) as {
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

  actions(): string[] {
    return this.db
      .prepare('SELECT DISTINCT action FROM audit_log ORDER BY action')
      .all()
      .map((r) => String(r.action));
  }
}
