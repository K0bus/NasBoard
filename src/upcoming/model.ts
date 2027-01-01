import type { UpcomingRelease } from '../connectors/types.js';

export interface UpcomingEntry {
  kind: 'movie' | 'episode';
  title: string;
  /** "Sortie numérique", "S02E03 — Titre", "S02E01 à E08". */
  detail: string;
  /** Local time of an episode, "21:00". */
  time?: string;
  /** Every file of the entry is already there. */
  ready: boolean;
}

export interface UpcomingDay {
  /** YYYY-MM-DD */
  day: string;
  entries: UpcomingEntry[];
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Calendar day in the server's time zone. */
export function localDay(at: Date | number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The day `days` after `day`; noon keeps clear of daylight saving changes. */
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + days);
  return localDay(d);
}

const code = (r: UpcomingRelease) => `S${pad(r.season ?? 0)}E${pad(r.episode ?? 0)}`;

function entryOf(group: UpcomingRelease[]): UpcomingEntry {
  const sorted = [...group].sort((a, b) => (a.episode ?? 0) - (b.episode ?? 0));
  const first = sorted[0] as UpcomingRelease;
  const last = sorted.at(-1) as UpcomingRelease;
  const ready = sorted.every((r) => r.hasFile);
  if (first.kind === 'movie')
    return { kind: 'movie', title: first.title, detail: first.label ?? '', ready };
  const time = first.at ? new Date(first.at) : undefined;
  return {
    kind: 'episode',
    title: first.title,
    detail:
      sorted.length > 1
        ? `${code(first)} à E${pad(last.episode ?? 0)} (${sorted.length} épisodes)`
        : `${code(first)}${first.label ? ` — ${first.label}` : ''}`,
    time: time ? `${pad(time.getHours())}:${pad(time.getMinutes())}` : undefined,
    ready,
  };
}

/** Releases from `from` (included) to `to` (excluded), by day; a season dropped at once is one line. */
export function groupByDay(releases: UpcomingRelease[], from: string, to: string): UpcomingDay[] {
  const days = new Map<string, Map<string, UpcomingRelease[]>>();
  for (const r of releases) {
    const day = r.at ? localDay(Date.parse(r.at)) : r.day;
    if (!day || day < from || day >= to) continue;
    const key = r.kind === 'movie' ? `m:${r.itemId}:${r.label}` : `s:${r.itemId}:${r.season}`;
    const groups = days.get(day) ?? new Map<string, UpcomingRelease[]>();
    groups.set(key, [...(groups.get(key) ?? []), r]);
    days.set(day, groups);
  }
  return [...days]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, groups]) => ({
      day,
      entries: [...groups.values()]
        .map(entryOf)
        .sort(
          (a, b) =>
            (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title, 'fr'),
        ),
    }));
}
