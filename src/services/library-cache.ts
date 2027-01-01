import { groupTitles, type LibraryTitle } from '../library/unwatched.js';
import type { Registry } from './registry.js';

export interface LibrarySnapshot {
  fetchedAt: string;
  titles: LibraryTitle[];
}

/** Reading a whole library is slow: kept for a while, and never asked twice at once. */
export class LibraryCache {
  private snapshot: LibrarySnapshot | undefined;
  private inflight: Promise<LibrarySnapshot> | undefined;

  constructor(
    private readonly registry: Registry,
    private readonly ttlMs = 15 * 60_000,
  ) {}

  clear(): void {
    this.snapshot = undefined;
    this.inflight = undefined;
  }

  /** Undefined without Jellyfin; throws when it cannot be read (nothing is kept then). */
  async get(now = Date.now()): Promise<LibrarySnapshot | undefined> {
    const { jellyfin } = this.registry;
    if (!jellyfin) return undefined;
    if (this.snapshot && now - Date.parse(this.snapshot.fetchedAt) < this.ttlMs)
      return this.snapshot;
    if (this.inflight) return this.inflight;
    const request = jellyfin.watchData().then((data) => ({
      fetchedAt: new Date().toISOString(),
      titles: groupTitles(data),
    }));
    this.inflight = request;
    try {
      const snapshot = await request;
      // Cleared meanwhile (connector changed): do not store data from the old one.
      if (this.inflight === request) this.snapshot = snapshot;
      return snapshot;
    } finally {
      if (this.inflight === request) this.inflight = undefined;
    }
  }
}
