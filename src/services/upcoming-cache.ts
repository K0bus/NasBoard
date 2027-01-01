import type { UpcomingRelease } from '../connectors/types.js';
import { addDays, localDay } from '../upcoming/model.js';
import type { Registry } from './registry.js';

export const UPCOMING_DAYS = 30;

export interface UpcomingSnapshot {
  fetchedAt: string;
  releases: UpcomingRelease[];
  /** Services that did not answer; the others are still shown. */
  errors: { name: string; error: string }[];
}

/** Calendars of Radarr and Sonarr, asked at most every ten minutes (one after a failure). */
export class UpcomingCache {
  private snapshot: UpcomingSnapshot | undefined;
  private inflight: Promise<UpcomingSnapshot> | undefined;

  constructor(
    private readonly registry: Registry,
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
  peek(now = Date.now()): UpcomingSnapshot | undefined {
    void this.get(now);
    return this.snapshot;
  }

  async get(now = Date.now()): Promise<UpcomingSnapshot> {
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

  private async fetch(now: number): Promise<UpcomingSnapshot> {
    const today = localDay(now);
    // A day of margin on both sides: the *arr filter in UTC, days are then cut in local time.
    const from = new Date(`${addDays(today, -1)}T00:00:00Z`);
    const to = new Date(`${addDays(today, UPCOMING_DAYS + 1)}T00:00:00Z`);
    const out: UpcomingSnapshot = {
      fetchedAt: new Date(now).toISOString(),
      releases: [],
      errors: [],
    };
    await Promise.all(
      this.registry.mediaManagers.map(async (m) => {
        try {
          out.releases.push(...(await m.upcoming(from, to)));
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
