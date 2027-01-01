import type { PlaybackStream } from '../connectors/jellyfin.js';
import type { QueueItem, Torrent } from '../connectors/types.js';

/** One source of the activity page: its data, or why it could not be read. */
export type Source<T> = { data: T; error?: undefined } | { data?: undefined; error: string };

export interface ActivitySnapshot {
  fetchedAt: string;
  /** Absent when the connector is not configured. */
  torrents?: Source<Torrent[]>;
  queues: { id: 'radarr' | 'sonarr'; name: string; result: Source<QueueItem[]> }[];
  streams?: Source<PlaybackStream[]>;
}

/** Something that will not finish without help. */
export interface StuckItem {
  /** Stable across refreshes: alerts use it to tell a new problem from a known one. */
  key: string;
  source: string;
  level: 'warning' | 'error';
  title: string;
  reason: string;
  since?: string;
}

export interface ActivityModel {
  downloads: Torrent[];
  downloadSpeed: number;
  uploadSpeed: number;
  stuck: StuckItem[];
}

const HOUR_MS = 3_600_000;

function stuckTorrent(t: Torrent, now: number, stuckHours: number): StuckItem | undefined {
  const base = { key: `torrent:${t.hash.toLowerCase()}`, source: 'qBittorrent', title: t.name };
  if (t.state === 'error') {
    return {
      ...base,
      level: 'error',
      reason: t.rawState === 'missingFiles' ? 'Fichiers manquants' : 'Torrent en erreur',
    };
  }
  const metadata = /metaDL$/i.test(t.rawState);
  if (t.progress >= 1 || (t.state !== 'stalled' && !metadata)) return undefined;
  const since = t.lastActivity ?? t.addedOn;
  if (now - Date.parse(since) < stuckHours * HOUR_MS) return undefined;
  return {
    ...base,
    level: 'warning',
    reason: metadata
      ? 'Métadonnées introuvables (aucun pair)'
      : `Aucune donnée reçue, bloqué à ${Math.floor(t.progress * 100)} %`,
    since,
  };
}

/** Downloads in progress and everything that is stuck, from the raw service data. */
export function buildActivity(
  snapshot: ActivitySnapshot,
  stuckHours: number,
  now = Date.now(),
): ActivityModel {
  const torrents = snapshot.torrents?.data ?? [];
  const downloads = torrents
    .filter((t) => t.progress < 1)
    .sort((a, b) => (b.downloadSpeed ?? 0) - (a.downloadSpeed ?? 0) || b.progress - a.progress);

  const stuck = new Map<string, StuckItem>();
  for (const t of torrents) {
    const item = stuckTorrent(t, now, stuckHours);
    if (item) stuck.set(item.key, item);
  }
  // The *arr also warn about slow torrents: those are judged above, by their own delay.
  const running = new Set(downloads.map((t) => t.hash.toLowerCase()));
  for (const { id, name, result } of snapshot.queues) {
    for (const q of result.data ?? []) {
      if (q.level !== 'warning' && q.level !== 'error') continue;
      const download = q.downloadId?.toLowerCase();
      if (download && (running.has(download) || stuck.has(`torrent:${download}`))) continue;
      // A season pack is one queue entry per episode: keep a single line.
      const key = `queue:${id}:${download ?? q.id}`;
      if (stuck.has(key)) continue;
      stuck.set(key, {
        key,
        source: name,
        level: q.level,
        title: q.title,
        reason: q.messages?.slice(0, 2).join(' ; ') || `En attente (${q.status})`,
      });
    }
  }

  const sum = (pick: (t: Torrent) => number | undefined) =>
    torrents.reduce((total, t) => total + (pick(t) ?? 0), 0);
  return {
    downloads,
    downloadSpeed: sum((t) => t.downloadSpeed),
    uploadSpeed: sum((t) => t.uploadSpeed),
    stuck: [...stuck.values()].sort(
      (a, b) => Number(b.level === 'error') - Number(a.level === 'error'),
    ),
  };
}
