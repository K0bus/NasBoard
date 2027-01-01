import type { Db } from '../db/index.js';
import type { Notification, NotifierSettings } from './notifier.js';
import { type AlertRules, evaluateRules, type Observations } from './rules.js';

export interface Alert {
  id: number;
  key: string;
  level: 'warning' | 'error';
  title: string;
  message: string;
  since: string;
  dueAt: string;
  notifiedAt?: string;
  resolvedAt?: string;
}

interface Logger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

export interface AlertDeps {
  rules: () => AlertRules;
  observe: (rules: AlertRules) => Promise<Observations>;
  notifier: () => NotifierSettings;
  send: (to: NotifierSettings, n: Notification) => Promise<void>;
  log: Logger;
}

const KEEP_DAYS = 90;
const MAX_LINES = 10;
/** After a failed delivery, wait before trying again. */
const RETRY_MS = 5 * 60_000;

const rowToAlert = (r: Record<string, unknown>): Alert => ({
  id: Number(r.id),
  key: String(r.key),
  level: r.level === 'error' ? 'error' : 'warning',
  title: String(r.title),
  message: String(r.message),
  since: String(r.since),
  dueAt: String(r.due_at),
  notifiedAt: r.notified_at ? String(r.notified_at) : undefined,
  resolvedAt: r.resolved_at ? String(r.resolved_at) : undefined,
});

function lines(alerts: Alert[], withMessage: boolean): string {
  const shown = alerts
    .slice(0, MAX_LINES)
    .map((a) => `• ${a.title}${withMessage ? ` — ${a.message}` : ''}`);
  if (alerts.length > MAX_LINES) shown.push(`… et ${alerts.length - MAX_LINES} de plus`);
  return shown.join('\n');
}

/** One message for everything that changed: a NAS reboot must not send twenty of them. */
export function digest(opened: Alert[], resolved: Alert[]): Notification {
  const [first] = opened;
  if (first && opened.length === 1 && resolved.length === 0) {
    return { title: first.title, message: first.message, level: first.level };
  }
  const [fixed] = resolved;
  if (fixed && resolved.length === 1 && opened.length === 0) {
    return { title: 'Résolu', message: fixed.title, level: 'ok' };
  }
  const parts: string[] = [];
  if (opened.length > 0) parts.push(lines(opened, true));
  if (resolved.length > 0) parts.push(`Résolu :\n${lines(resolved, false)}`);
  return {
    title:
      opened.length > 0
        ? `NasBoard : ${opened.length} alerte${opened.length > 1 ? 's' : ''}`
        : `NasBoard : ${resolved.length} problèmes résolus`,
    message: parts.join('\n\n'),
    level: opened.some((a) => a.level === 'error') ? 'error' : opened.length > 0 ? 'warning' : 'ok',
  };
}

/**
 * Compares the current problems with the open alerts, then sends what is new and what is solved.
 * It only ever tells: no alert triggers an action on a service or a file.
 */
export class AlertService {
  private running: Promise<void> | undefined;
  private retryAfter = 0;
  /** Why the last delivery failed, until one succeeds. */
  lastError: string | undefined;

  constructor(
    private readonly db: Db,
    private readonly deps: AlertDeps,
  ) {}

  /** Problems that outlasted their delay, newest first. */
  active(now = Date.now()): Alert[] {
    return this.db
      .prepare('SELECT * FROM alerts WHERE resolved_at IS NULL AND due_at <= ? ORDER BY id DESC')
      .all(new Date(now).toISOString())
      .map(rowToAlert);
  }

  resolved(limit = 20): Alert[] {
    return this.db
      .prepare(
        'SELECT * FROM alerts WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC LIMIT ?',
      )
      .all(limit)
      .map(rowToAlert);
  }

  /** Problems that became alerts after `since`, solved or not. */
  raisedSince(since: number, now = Date.now()): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM alerts WHERE due_at >= ? AND due_at <= ?')
      .get(new Date(since).toISOString(), new Date(now).toISOString());
    return Number(row?.n ?? 0);
  }

  idle(): Promise<unknown> {
    return this.running?.catch(() => undefined) ?? Promise.resolve();
  }

  /** Called when the channel changes: what failed on the old one is tried at once on the new. */
  resetDelivery(): void {
    this.retryAfter = 0;
    this.lastError = undefined;
  }

  evaluate(now = Date.now()): Promise<void> {
    this.running ??= this.run(now).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async run(now: number): Promise<void> {
    const rules = this.deps.rules();
    const seen = await this.deps.observe(rules);
    this.store(rules, seen, now);
    await this.deliver(now);
  }

  private store(rules: AlertRules, seen: Observations, now: number): void {
    const at = new Date(now).toISOString();
    const open = new Map(
      this.db
        .prepare('SELECT * FROM alerts WHERE resolved_at IS NULL')
        .all()
        .map((r) => [String(r.key), rowToAlert(r)]),
    );
    const { conditions, unknown, ignored } = evaluateRules(rules, seen, (k) => open.has(k), now);

    const insert = this.db.prepare(
      'INSERT INTO alerts (key, level, title, message, since, due_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const update = this.db.prepare(
      'UPDATE alerts SET level = ?, title = ?, message = ?, due_at = ? WHERE id = ?',
    );
    const current = new Set<string>();
    for (const c of conditions) {
      if (current.has(c.key)) continue;
      current.add(c.key);
      const known = open.get(c.key);
      const due = (since: number) => new Date(since + c.delayMs).toISOString();
      if (known) update.run(c.level, c.title, c.message, due(Date.parse(known.since)), known.id);
      else insert.run(c.key, c.level, c.title, c.message, at, due(now));
    }

    const matches = (key: string, prefixes: string[]) => prefixes.some((p) => key.startsWith(p));
    const configured = seen.services?.configured;
    for (const alert of open.values()) {
      if (current.has(alert.key)) continue;
      const removed =
        alert.key.startsWith('service:') &&
        configured !== undefined &&
        !configured.includes(alert.key.slice('service:'.length));
      const quiet = removed || matches(alert.key, ignored);
      if (!quiet && matches(alert.key, unknown)) continue;
      if (alert.dueAt > at) {
        // Gone before its delay: it never was an alert.
        this.db.prepare('DELETE FROM alerts WHERE id = ?').run(alert.id);
      } else {
        this.db
          .prepare('UPDATE alerts SET resolved_at = ?, resolve_notified_at = ? WHERE id = ?')
          .run(at, quiet ? at : null, alert.id);
      }
    }
    this.db
      .prepare('DELETE FROM alerts WHERE resolved_at < ?')
      .run(new Date(now - KEEP_DAYS * 86_400_000).toISOString());
  }

  private async deliver(now: number): Promise<void> {
    const to = this.deps.notifier();
    if (to.kind === 'none' || now < this.retryAfter) return;
    const opened = this.active(now).filter((a) => !a.notifiedAt);
    // Only announce the end of what was announced.
    const resolved = this.db
      .prepare(
        `SELECT * FROM alerts WHERE resolved_at IS NOT NULL AND notified_at IS NOT NULL
           AND resolve_notified_at IS NULL ORDER BY id`,
      )
      .all()
      .map(rowToAlert);
    if (opened.length === 0 && resolved.length === 0) return;
    try {
      await this.deps.send(to, digest(opened, resolved));
    } catch (err) {
      this.lastError = (err as Error).message;
      this.retryAfter = now + RETRY_MS;
      this.deps.log.warn({ err: this.lastError }, 'alert delivery failed, will retry');
      return;
    }
    this.lastError = undefined;
    const at = new Date(now).toISOString();
    const mark = (column: 'notified_at' | 'resolve_notified_at', alerts: Alert[]) => {
      const stmt = this.db.prepare(`UPDATE alerts SET ${column} = ? WHERE id = ?`);
      for (const a of alerts) stmt.run(at, a.id);
    };
    mark('notified_at', opened);
    mark('resolve_notified_at', resolved);
    this.deps.log.info({ opened: opened.length, resolved: resolved.length }, 'alerts sent');
  }
}
