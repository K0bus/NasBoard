/**
 * Radarr / Sonarr "Connect > Webhook" payloads (subset) and the paths each event touches.
 * Events: Download (import or upgrade), Rename, MovieFileDelete / EpisodeFileDelete,
 * MovieDelete / SeriesDelete, Test, plus others we ignore (Grab, Health...).
 */

interface ArrFile {
  path?: string;
  previousPath?: string;
}

export interface ArrWebhookPayload {
  eventType?: string;
  movie?: { title?: string; folderPath?: string };
  series?: { title?: string; path?: string };
  movieFile?: ArrFile;
  episodeFile?: ArrFile;
  episodeFiles?: ArrFile[];
  deletedFiles?: ArrFile[] | boolean;
  renamedMovieFiles?: ArrFile[];
  renamedEpisodeFiles?: ArrFile[];
  downloadId?: string;
  isUpgrade?: boolean;
}

export interface WebhookPlan {
  eventType: string;
  title?: string;
  /** Paths to rescan (already mapped to local paths). */
  paths: string[];
  /** Torrent hash to look up in the torrent client, whose content must be rescanned too. */
  downloadId?: string;
}

const RESCAN_EVENTS = new Set([
  'Download',
  'Rename',
  'MovieFileDelete',
  'EpisodeFileDelete',
  'MovieDelete',
  'SeriesDelete',
  'MovieAdded',
  'SeriesAdd',
]);

/** Returns undefined for events that do not change files (Test, Grab, Health...). */
export function planArrWebhook(
  payload: ArrWebhookPayload,
  mapPath: (remote: string) => string,
): WebhookPlan | undefined {
  const eventType = payload.eventType ?? 'unknown';
  if (!RESCAN_EVENTS.has(eventType)) return undefined;

  const raw: (string | undefined)[] = [];
  // The item folder covers the new file, its replaced versions and renames in one targeted scan.
  raw.push(payload.movie?.folderPath, payload.series?.path);
  const files: ArrFile[] = [
    payload.movieFile ?? {},
    payload.episodeFile ?? {},
    ...(payload.episodeFiles ?? []),
    ...(Array.isArray(payload.deletedFiles) ? payload.deletedFiles : []),
    ...(payload.renamedMovieFiles ?? []),
    ...(payload.renamedEpisodeFiles ?? []),
  ];
  for (const f of files) raw.push(f.path, f.previousPath);

  const paths = [...new Set(raw.filter((p): p is string => Boolean(p)).map(mapPath))];
  return {
    eventType,
    title: payload.movie?.title ?? payload.series?.title,
    paths,
    downloadId: payload.downloadId || undefined,
  };
}
