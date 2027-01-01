export type ServiceId =
  'radarr' | 'sonarr' | 'qbittorrent' | 'jellyfin' | 'seerr' | 'kuma' | 'arcane';

export type HealthLevel = 'ok' | 'warning' | 'error' | 'unknown';

export interface HealthItem {
  level: HealthLevel;
  source: string;
  message: string;
}

/** Snapshot of a service, safe to send to the browser (never contains URLs or secrets). */
export interface ServiceStatus {
  service: ServiceId;
  name: string;
  online: boolean;
  version?: string;
  health: HealthLevel;
  messages: string[];
  metrics: Record<string, number | string>;
  checkedAt: string;
  error?: string;
}

export interface StatusSource {
  readonly id: ServiceId;
  readonly name: string;
  status(): Promise<ServiceStatus>;
}

/** A media file the *arr considers part of its library. Paths are already mapped locally. */
export interface ReferencedFile {
  path: string;
  size: number;
  itemId: number;
  itemTitle: string;
}

export interface QueueItem {
  id: number;
  title: string;
  status: string;
  size: number;
  sizeLeft: number;
  downloadId?: string;
  outputPath?: string;
  /** What the *arr thinks of the download: a warning or an error usually needs someone. */
  level?: 'ok' | 'warning' | 'error';
  messages?: string[];
}

export interface HistoryItem {
  id: number;
  date: string;
  eventType: string;
  sourceTitle: string;
  downloadId?: string;
  itemId?: number;
}

/** A monitored movie or episode about to come out. */
export interface UpcomingRelease {
  kind: 'movie' | 'episode';
  itemId: number;
  /** Movie or series. */
  title: string;
  /** Kind of release of a movie, title of an episode. */
  label?: string;
  season?: number;
  episode?: number;
  /** Episodes: exact time. */
  at?: string;
  /** Movies: calendar day only (YYYY-MM-DD). */
  day?: string;
  hasFile: boolean;
}

/** A file imported into the library: a new one, or a better version of an old one. */
export interface AddedMedia {
  kind: 'movie' | 'episode';
  itemId: number;
  /** Movie or series. */
  title: string;
  season?: number;
  episode?: number;
  at: string;
}

export interface MediaManager extends StatusSource {
  readonly id: 'radarr' | 'sonarr';
  health(): Promise<HealthItem[]>;
  listReferencedFiles(): Promise<ReferencedFile[]>;
  queue(): Promise<QueueItem[]>;
  history(since: Date): Promise<HistoryItem[]>;
  /** Monitored releases between two dates (the edges may include a little more). */
  upcoming(from: Date, to: Date): Promise<UpcomingRelease[]>;
  recentlyAdded(since: Date): Promise<AddedMedia[]>;
  /** Torrent client categories this *arr sends its downloads to (enabled download clients). */
  downloadCategories(): Promise<string[]>;
}

export type TorrentState =
  'downloading' | 'seeding' | 'paused' | 'stalled' | 'checking' | 'queued' | 'error' | 'other';

export interface Torrent {
  hash: string;
  name: string;
  state: TorrentState;
  rawState: string;
  savePath: string;
  contentPath: string;
  size: number;
  progress: number;
  ratio: number;
  seedingTimeSeconds: number;
  addedOn: string;
  category: string;
  tags: string[];
  tracker: string;
  /** Bytes per second. */
  downloadSpeed?: number;
  uploadSpeed?: number;
  /** Absent when the client cannot tell. */
  etaSeconds?: number;
  /** Last time data was exchanged; absent when it never was. */
  lastActivity?: string;
}

export interface TorrentFile {
  path: string;
  size: number;
  progress: number;
}

export interface TorrentClient extends StatusSource {
  listTorrents(): Promise<Torrent[]>;
  listFiles(hash: string): Promise<TorrentFile[]>;
  /** Write operation: only called by the deletion service, on an admin's confirmed plan. */
  deleteTorrents(hashes: string[], deleteFiles: boolean): Promise<void>;
}

export function worstHealth(levels: HealthLevel[]): HealthLevel {
  if (levels.includes('error')) return 'error';
  if (levels.includes('warning')) return 'warning';
  return 'ok';
}

export function offlineStatus(source: StatusSource, err: unknown): ServiceStatus {
  return {
    service: source.id,
    name: source.name,
    online: false,
    health: 'error',
    messages: [],
    metrics: {},
    checkedAt: new Date().toISOString(),
    error: err instanceof Error ? err.message : String(err),
  };
}
