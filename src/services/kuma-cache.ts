import type { KumaMonitor, UptimeKumaClient } from '../connectors/uptime-kuma.js';

export interface MonitorSnapshot {
  title?: string;
  monitors: KumaMonitor[];
  fetchedAt?: string;
  /** Set when the last refresh failed; `monitors` then holds the previous data, if any. */
  error?: string;
}

/**
 * The home page is read by every visitor every 30 s: Kuma is asked at most once per `ttlMs`,
 * concurrent readers share the same request, and a failure keeps serving the last data.
 */
export class KumaCache {
  private snapshot: MonitorSnapshot = { monitors: [] };
  private inflight: Promise<MonitorSnapshot> | undefined;

  private lastClient: UptimeKumaClient | undefined;

  constructor(
    /** Read on every access: the connector can change from /admin. */
    private readonly clientOf: () => UptimeKumaClient | undefined,
    private readonly ttlMs = 30_000,
  ) {}

  get configured(): boolean {
    return this.clientOf() !== undefined;
  }

  async get(now = Date.now()): Promise<MonitorSnapshot> {
    const client = this.clientOf();
    if (client !== this.lastClient) {
      // Another Kuma (or none): never serve the previous one's monitors.
      this.lastClient = client;
      this.snapshot = { monitors: [] };
      this.inflight = undefined;
    }
    if (!client) return this.snapshot;
    const fresh = this.snapshot.fetchedAt && now - Date.parse(this.snapshot.fetchedAt) < this.ttlMs;
    if (fresh) return this.snapshot;
    this.inflight ??= this.refresh(client).finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async refresh(client: UptimeKumaClient): Promise<MonitorSnapshot> {
    try {
      const { title, monitors } = await client.monitors();
      this.snapshot = { title, monitors, fetchedAt: new Date().toISOString() };
    } catch (err) {
      this.snapshot = {
        ...this.snapshot,
        // Retry on the next read after the TTL, not on every request.
        fetchedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
    return this.snapshot;
  }
}
