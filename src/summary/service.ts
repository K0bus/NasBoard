import type { Notification, NotifierSettings } from '../alerts/notifier.js';
import type { Db } from '../db/index.js';
import { buildSummary, lastSlot, type SummaryInput } from './model.js';

const NAME = 'weekly-summary';
const RETRY_MS = 15 * 60_000;

export interface SummaryDeps {
  enabled: () => boolean;
  notifier: () => NotifierSettings;
  collect: () => Promise<SummaryInput>;
  send: (to: NotifierSettings, n: Notification) => Promise<void>;
  log: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void };
}

/** One message on Monday morning, through the channel of the alerts. */
export class SummaryService {
  private running: Promise<void> | undefined;
  private retryAfter = 0;

  constructor(
    private readonly db: Db,
    private readonly deps: SummaryDeps,
  ) {}

  idle(): Promise<unknown> {
    return this.running?.catch(() => undefined) ?? Promise.resolve();
  }

  /** Sends one now, whatever the schedule; throws an error safe to show. */
  async sendNow(): Promise<void> {
    await this.deps.send(this.deps.notifier(), buildSummary(await this.deps.collect()));
  }

  runIfDue(now = Date.now()): Promise<void> {
    this.running ??= this.run(now).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async run(now: number): Promise<void> {
    if (!this.deps.enabled() || this.deps.notifier().kind === 'none') {
      // Forgotten, so that turning it on again waits for the next Monday.
      this.db.prepare('DELETE FROM scheduled_messages WHERE name = ?').run(NAME);
      return;
    }
    const row = this.db.prepare('SELECT last_at FROM scheduled_messages WHERE name = ?').get(NAME);
    if (!row) return this.mark(now);
    if (Date.parse(String(row.last_at)) >= lastSlot(now) || now < this.retryAfter) return;
    try {
      await this.sendNow();
    } catch (err) {
      this.retryAfter = now + RETRY_MS;
      this.deps.log.warn({ err: (err as Error).message }, 'weekly summary failed, will retry');
      return;
    }
    this.mark(now);
    this.deps.log.info({}, 'weekly summary sent');
  }

  private mark(now: number): void {
    this.db
      .prepare('INSERT OR REPLACE INTO scheduled_messages (name, last_at) VALUES (?, ?)')
      .run(NAME, new Date(now).toISOString());
  }
}
