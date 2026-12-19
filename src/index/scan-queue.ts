import type { FileIndex, ScanResult } from './file-index.js';

interface Logger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface ScanQueueOptions {
  /** Minutes between scheduled full scans; 0 disables the schedule. */
  intervalMinutes: number;
  /** Targeted requests arriving within this window are merged into one scan. */
  debounceMs?: number;
}

/**
 * Serializes scans: one at a time, targeted requests merged (a season pack fires one webhook per
 * episode), and a pending full scan absorbs every pending targeted one.
 */
export class ScanQueue {
  private chain: Promise<unknown> = Promise.resolve();
  private pendingPaths = new Map<string, string>(); // path -> reason
  private pendingFull: string | undefined;
  private debounceTimer: NodeJS.Timeout | undefined;
  private interval: NodeJS.Timeout | undefined;
  private running: { kind: 'full' | 'targeted'; since: string } | undefined;
  private readonly debounceMs: number;
  private started = false;
  private readonly listeners: ((r: ScanResult) => void)[] = [];
  private batch:
    | { promise: Promise<ScanResult | undefined>; resolve: (r: ScanResult | undefined) => void }
    | undefined;

  constructor(
    private readonly index: FileIndex,
    private readonly opts: ScanQueueOptions,
    private readonly log: Logger,
  ) {
    this.debounceMs = opts.debounceMs ?? 5000;
  }

  /** Starts the schedule, with an immediate full scan when the last one is too old. */
  start(): void {
    this.started = true;
    const intervalMs = this.opts.intervalMinutes * 60_000;
    const last = this.index.stats().lastFullScan;
    const age = last ? Date.now() - Date.parse(last.startedAt) : Number.POSITIVE_INFINITY;
    if (intervalMs === 0 ? !last : age >= intervalMs || last?.error) {
      void this.requestFull('startup');
    }
    if (intervalMs > 0) {
      this.interval = setInterval(() => void this.requestFull('schedule'), intervalMs);
      this.interval.unref();
    }
  }

  /** New schedule (settings changed); takes effect at once when the queue is started. */
  setIntervalMinutes(minutes: number): void {
    if (minutes === this.opts.intervalMinutes) return;
    this.opts.intervalMinutes = minutes;
    if (this.interval === undefined && !this.started) return;
    clearInterval(this.interval);
    this.interval = undefined;
    if (minutes > 0) {
      this.interval = setInterval(() => void this.requestFull('schedule'), minutes * 60_000);
      this.interval.unref();
    }
  }

  stop(): void {
    this.started = false;
    clearInterval(this.interval);
    clearTimeout(this.debounceTimer);
    this.batch?.resolve(undefined);
    this.batch = undefined;
  }

  /** Called after every scan that ran to completion (not after a failed one). */
  onScanFinished(listener: (r: ScanResult) => void): void {
    this.listeners.push(listener);
  }

  /** Resolves once the scan in progress (if any) has finished. */
  async idle(): Promise<void> {
    await this.chain;
  }

  status(): { running?: { kind: string; since: string }; pending: number; pendingFull: boolean } {
    return {
      running: this.running,
      pending: this.pendingPaths.size,
      pendingFull: this.pendingFull !== undefined,
    };
  }

  requestFull(reason: string): Promise<ScanResult | undefined> {
    if (this.pendingFull !== undefined) return this.chain as Promise<undefined>;
    this.pendingFull = reason;
    return this.enqueue(async () => {
      const why = this.pendingFull ?? reason;
      this.pendingFull = undefined;
      this.pendingPaths.clear(); // covered by the full scan
      clearTimeout(this.debounceTimer);
      const absorbed = this.batch;
      this.batch = undefined;
      const result = await this.run('full', () => this.index.scanAll(why));
      absorbed?.resolve(result);
      return result;
    });
  }

  /** Rescans `paths` as soon as the queue is free, without the debounce window. */
  scanNow(paths: string[], reason: string): Promise<ScanResult | undefined> {
    if (paths.length === 0) return Promise.resolve(undefined);
    return this.enqueue(() => this.run('targeted', () => this.index.scan(paths, reason)));
  }

  /** Queues a rescan of `paths`; resolves once the (merged) scan has run. */
  requestPaths(paths: string[], reason: string): Promise<ScanResult | undefined> {
    for (const p of paths) this.pendingPaths.set(p, reason);
    // Every request of the same window shares one batch, and so one promise.
    if (!this.batch) {
      let resolveBatch!: (r: ScanResult | undefined) => void;
      const promise = new Promise<ScanResult | undefined>((r) => {
        resolveBatch = r;
      });
      this.batch = { promise, resolve: resolveBatch };
    }
    const batch = this.batch;
    clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.batch = undefined;
      void this.flushTargeted().then(batch.resolve, () => batch.resolve(undefined));
    }, this.debounceMs);
    this.debounceTimer.unref();
    return batch.promise;
  }

  private flushTargeted(): Promise<ScanResult | undefined> {
    return this.enqueue(async () => {
      if (this.pendingPaths.size === 0) return undefined;
      const entries = [...this.pendingPaths];
      this.pendingPaths.clear();
      const reason = [...new Set(entries.map(([, r]) => r))].join(', ');
      return this.run('targeted', () =>
        this.index.scan(
          entries.map(([p]) => p),
          reason,
        ),
      );
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.chain.then(task, task);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async run(kind: 'full' | 'targeted', fn: () => Promise<ScanResult>): Promise<ScanResult> {
    this.running = { kind, since: new Date().toISOString() };
    try {
      const r = await fn();
      const summary = {
        kind,
        reason: r.reason,
        scope: r.scope.length,
        seen: r.seen,
        added: r.added,
        changed: r.changed,
        removed: r.removed,
        errors: r.errors,
        ms: r.durationMs,
      };
      if (r.error) this.log.error({ ...summary, err: r.error }, 'scan failed');
      else if (r.errors > 0) this.log.warn(summary, 'scan finished with errors');
      else this.log.info(summary, 'scan finished');
      if (!r.error) {
        for (const l of this.listeners) {
          try {
            l(r);
          } catch (err) {
            this.log.error({ err }, 'scan listener failed');
          }
        }
      }
      return r;
    } finally {
      this.running = undefined;
    }
  }
}
