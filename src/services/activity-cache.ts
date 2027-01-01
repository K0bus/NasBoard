import type { ActivitySnapshot, Source } from '../activity/model.js';
import type { Registry } from './registry.js';

async function read<T>(fn: () => Promise<T>): Promise<Source<T>> {
  try {
    return { data: await fn() };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Live data of the activity page. Services are asked at most once per `ttlMs` whatever the number
 * of open pages, and independently: one that is down does not hide the others.
 */
export class ActivityCache {
  private snapshot: ActivitySnapshot | undefined;
  private inflight: Promise<ActivitySnapshot> | undefined;

  constructor(
    /** The registry is updated in place when the connectors change; call `clear()` then. */
    private readonly registry: Registry,
    private readonly ttlMs = 8_000,
  ) {}

  clear(): void {
    this.snapshot = undefined;
    this.inflight = undefined;
  }

  async get(now = Date.now(), maxAgeMs = this.ttlMs): Promise<ActivitySnapshot> {
    if (this.snapshot && now - Date.parse(this.snapshot.fetchedAt) < maxAgeMs) return this.snapshot;
    if (this.inflight) return this.inflight;
    const request = this.fetch().then((snapshot) => {
      // Cleared meanwhile (connectors changed): do not store data from the old ones.
      if (this.inflight === request) {
        this.snapshot = snapshot;
        this.inflight = undefined;
      }
      return snapshot;
    });
    this.inflight = request;
    return request;
  }

  private async fetch(): Promise<ActivitySnapshot> {
    const { torrentClient, mediaManagers, jellyfin } = this.registry;
    const [torrents, queues, streams] = await Promise.all([
      torrentClient ? read(() => torrentClient.listTorrents()) : undefined,
      Promise.all(
        mediaManagers.map(async (m) => ({
          id: m.id,
          name: m.name,
          result: await read(() => m.queue()),
        })),
      ),
      jellyfin ? read(() => jellyfin.streams()) : undefined,
    ]);
    return { fetchedAt: new Date().toISOString(), torrents, queues, streams };
  }
}
