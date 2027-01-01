import type { LibraryItem, WatchData } from '../connectors/jellyfin.js';

/** A movie, or a whole series: what one would delete in Radarr or Sonarr. */
export interface LibraryTitle {
  kind: 'movie' | 'series';
  title: string;
  size: number;
  /** Movies: 1. */
  files: number;
  watchedFiles: number;
  /** Most recent addition: a series still receiving episodes is not idle. */
  addedAt: string;
  /** Absent when never played, or played at an unknown date. */
  lastPlayedAt?: string;
}

const DAY_MS = 86_400_000;
const later = (a: string | undefined, b: string | undefined) =>
  a === undefined || (b !== undefined && Date.parse(b) > Date.parse(a)) ? b : a;

/** One entry per movie and per series, merging what every user watched. */
export function groupTitles({ items, played }: WatchData): LibraryTitle[] {
  const titles = new Map<string, LibraryTitle>();
  const add = (key: string, kind: LibraryTitle['kind'], title: string, item: LibraryItem) => {
    const play = played.get(item.id);
    const t = titles.get(key);
    if (!t) {
      titles.set(key, {
        kind,
        title,
        size: item.size,
        files: 1,
        watchedFiles: play ? 1 : 0,
        addedAt: item.addedAt,
        lastPlayedAt: play?.lastPlayedAt,
      });
      return;
    }
    t.size += item.size;
    t.files++;
    if (play) t.watchedFiles++;
    t.addedAt = later(t.addedAt, item.addedAt) ?? t.addedAt;
    t.lastPlayedAt = later(t.lastPlayedAt, play?.lastPlayedAt);
  };
  for (const item of items) {
    if (item.series) add(`series:${item.series.id}`, 'series', item.series.name, item);
    else add(`movie:${item.id}`, 'movie', item.title, item);
  }
  return [...titles.values()];
}

/** Titles neither added nor played for `days`, largest first. */
export function idleTitles(titles: LibraryTitle[], days: number, now = Date.now()): LibraryTitle[] {
  const limit = now - days * DAY_MS;
  return titles
    .filter((t) => Date.parse(later(t.addedAt, t.lastPlayedAt) ?? t.addedAt) < limit)
    .sort((a, b) => b.size - a.size);
}
