import type { ArcaneClient, DockerSnapshot } from '../connectors/arcane.js';

export interface ContainersSnapshot extends Partial<DockerSnapshot> {
  fetchedAt?: string;
  /** Set when the last refresh failed; the previous data, if any, is still served. */
  error?: string;
}

/**
 * The containers page refreshes every 30 s: Arcane is asked at most once per `ttlMs`, concurrent
 * readers share the request, and a failure keeps serving the last data (same as KumaCache).
 */
export class ContainersCache {
  private snapshot: ContainersSnapshot = {};
  private inflight: Promise<ContainersSnapshot> | undefined;
  private lastClient: ArcaneClient | undefined;

  constructor(
    /** Read on every access: the connector can change from /admin. */
    private readonly clientOf: () => ArcaneClient | undefined,
    private readonly ttlMs = 20_000,
  ) {}

  get configured(): boolean {
    return this.clientOf() !== undefined;
  }

  /** `maxAgeMs`: background readers (alerts) accept older data than the page. */
  async get(now = Date.now(), maxAgeMs = this.ttlMs): Promise<ContainersSnapshot> {
    const client = this.clientOf();
    if (client !== this.lastClient) {
      this.lastClient = client;
      this.snapshot = {};
      this.inflight = undefined;
    }
    if (!client) return this.snapshot;
    const fresh = this.snapshot.fetchedAt && now - Date.parse(this.snapshot.fetchedAt) < maxAgeMs;
    if (fresh) return this.snapshot;
    this.inflight ??= this.refresh(client).finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async refresh(client: ArcaneClient): Promise<ContainersSnapshot> {
    try {
      this.snapshot = { ...(await client.snapshot()), fetchedAt: new Date().toISOString() };
    } catch (err) {
      this.snapshot = {
        ...this.snapshot,
        fetchedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
    return this.snapshot;
  }
}
