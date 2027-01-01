import type { AddedMedia } from '../connectors/types.js';

export interface RecentEntry {
  kind: 'movie' | 'episode';
  title: string;
  /** Episodes: "S02E03", "Saison 2 (8 épisodes)". */
  detail?: string;
  /** Latest import. */
  at: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Imports since `since`, newest first: one line per movie, and per season of a series. */
export function groupRecent(items: AddedMedia[], since = 0): RecentEntry[] {
  const groups = new Map<string, { first: AddedMedia; at: string; episodes: Set<number> }>();
  for (const i of items) {
    if (Date.parse(i.at) < since) continue;
    const key = `${i.kind}:${i.itemId}:${i.season ?? ''}`;
    const g = groups.get(key) ?? { first: i, at: i.at, episodes: new Set<number>() };
    if (Date.parse(i.at) > Date.parse(g.at)) g.at = i.at;
    if (i.episode !== undefined) g.episodes.add(i.episode);
    groups.set(key, g);
  }
  return [...groups.values()]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .map(({ first, at, episodes }) => {
      const [only] = episodes;
      let detail: string | undefined;
      if (episodes.size > 1) detail = `Saison ${first.season} (${episodes.size} épisodes)`;
      else if (only !== undefined) detail = `S${pad(first.season ?? 0)}E${pad(only)}`;
      return { kind: first.kind, title: first.title, detail, at };
    });
}

/** Distinct movies and episodes imported since `since` (an upgrade counts once). */
export function countRecent(items: AddedMedia[], since: number) {
  const movies = new Set<number>();
  const episodes = new Set<string>();
  for (const i of items) {
    if (Date.parse(i.at) < since) continue;
    if (i.kind === 'movie') movies.add(i.itemId);
    else episodes.add(`${i.itemId}:${i.season}:${i.episode}`);
  }
  return { movies: movies.size, episodes: episodes.size };
}
