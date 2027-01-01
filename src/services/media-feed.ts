import type { AddedMedia, MediaManager, UpcomingRelease } from '../connectors/types.js';
import { addDays, localDay } from '../upcoming/model.js';
import type { Registry } from './registry.js';

export const UPCOMING_DAYS = 30;
export const RECENT_DAYS = 14;

export interface FeedSnapshot<T> {
  fetchedAt: string;
  items: T[];
  /** Services that did not answer; the others are still shown. */
  errors: { name: string; error: string }[];
}

/** Something read from Radarr and Sonarr, at most once per `ttlMs` (a minute after a failure). */
export class MediaFeed<T> {
  private snapshot: FeedSnapshot<T> | undefined;
  private inflight: Promise<FeedSnapshot<T>> | undefined;

  constructor(
    private readonly registry: Registry,
    private readonly load: (m: MediaManager, now: number) => Promise<T[]>,
    private readonly ttlMs = 10 * 60_000,
  ) {}

  get configured(): boolean {
    return this.registry.mediaManagers.length > 0;
  }

  clear(): void {
    this.snapshot = undefined;
    this.inflight = undefined;
  }

  /** What is already known, without waiting; refreshes in the background when it is old. */
  peek(now = Date.now()): FeedSnapshot<T> | undefined {
    void this.get(now);
    return this.snapshot;
  }

  async get(now = Date.now()): Promise<FeedSnapshot<T>> {
    const s = this.snapshot;
    const ttl = s && s.errors.length > 0 ? Math.min(this.ttlMs, 60_000) : this.ttlMs;
    if (s && now - Date.parse(s.fetchedAt) < ttl) return s;
    if (this.inflight) return this.inflight;
    const request = this.fetch(now).then((snapshot) => {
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

  private async fetch(now: number): Promise<FeedSnapshot<T>> {
    const out: FeedSnapshot<T> = { fetchedAt: new Date(now).toISOString(), items: [], errors: [] };
    await Promise.all(
      this.registry.mediaManagers.map(async (m) => {
        try {
          for (const item of await this.load(m, now)) out.items.push(item);
        } catch (err) {
          out.errors.push({
            name: m.name,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }),
    );
    return out;
  }
}

export function upcomingFeed(registry: Registry): MediaFeed<UpcomingRelease> {
  return new MediaFeed(registry, (m, now) => {
    const today = localDay(now);
    // A day of margin on both sides: the *arr filter in UTC, days are then cut in local time.
    const from = new Date(`${addDays(today, -1)}T00:00:00Z`);
    const to = new Date(`${addDays(today, UPCOMING_DAYS + 1)}T00:00:00Z`);
    return m.upcoming(from, to);
  });
}

export function recentFeed(registry: Registry): MediaFeed<AddedMedia> {
  return new MediaFeed(
    registry,
    (m, now) => m.recentlyAdded(new Date(now - RECENT_DAYS * 86_400_000)),
    5 * 60_000,
  );
}
