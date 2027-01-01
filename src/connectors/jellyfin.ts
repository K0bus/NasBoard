import type { ApiKeyService } from '../config.js';
import { HttpClient } from './http.js';
import type { ServiceStatus, StatusSource } from './types.js';

interface JellyfinSystemInfo {
  ServerName: string;
  Version: string;
  HasPendingRestart?: boolean;
  HasUpdateAvailable?: boolean;
}

interface JellyfinItemCounts {
  MovieCount: number;
  SeriesCount: number;
  EpisodeCount: number;
  MusicAlbumCount?: number;
  SongCount?: number;
  BookCount?: number;
}

interface JellyfinVirtualFolder {
  Name: string;
  CollectionType?: string;
  Locations: string[];
}

interface JellyfinSession {
  UserName?: string;
  Client?: string;
  DeviceName?: string;
  NowPlayingItem?: {
    Name?: string;
    SeriesName?: string;
    ParentIndexNumber?: number;
    IndexNumber?: number;
    ProductionYear?: number;
    RunTimeTicks?: number;
  };
  PlayState?: { PositionTicks?: number; IsPaused?: boolean; PlayMethod?: string };
}

/** Something being played right now. */
export interface PlaybackStream {
  title: string;
  /** Who and where: shown to admins only. */
  user?: string;
  device?: string;
  paused: boolean;
  /** Transcoding costs CPU/GPU; direct play and direct stream do not. */
  transcoding: boolean;
  /** 0 to 1, when the duration is known. */
  progress?: number;
}

const pad = (n: number) => String(n).padStart(2, '0');

function streamTitle(item: NonNullable<JellyfinSession['NowPlayingItem']>): string {
  const name = item.Name ?? 'Sans titre';
  if (!item.SeriesName) return item.ProductionYear ? `${name} (${item.ProductionYear})` : name;
  const episode =
    item.ParentIndexNumber !== undefined && item.IndexNumber !== undefined
      ? ` S${pad(item.ParentIndexNumber)}E${pad(item.IndexNumber)}`
      : '';
  return `${item.SeriesName}${episode} — ${name}`;
}

export interface JellyfinLibrary {
  name: string;
  type: string;
  locations: string[];
}

/** Server status and library counters only: Jellyfin is not used to compute orphans. */
export class JellyfinClient implements StatusSource {
  readonly id = 'jellyfin' as const;
  readonly name = 'Jellyfin';
  private readonly http: HttpClient;

  constructor(service: ApiKeyService, timeoutMs: number) {
    this.http = new HttpClient({
      service: 'jellyfin',
      baseUrl: service.url,
      timeoutMs,
      headers: { Authorization: `MediaBrowser Token="${service.apiKey}"` },
    });
  }

  async libraries(): Promise<JellyfinLibrary[]> {
    const folders = await this.http.json<JellyfinVirtualFolder[]>('/Library/VirtualFolders');
    return folders.map((f) => ({
      name: f.Name,
      type: f.CollectionType ?? 'mixed',
      locations: f.Locations,
    }));
  }

  private sessions(): Promise<JellyfinSession[]> {
    return this.http.json<JellyfinSession[]>('/Sessions', { query: { activeWithinSeconds: 960 } });
  }

  async streams(): Promise<PlaybackStream[]> {
    const out: PlaybackStream[] = [];
    for (const s of await this.sessions()) {
      const item = s.NowPlayingItem;
      if (!item) continue;
      const total = item.RunTimeTicks ?? 0;
      out.push({
        title: streamTitle(item),
        user: s.UserName,
        device: [s.Client, s.DeviceName].filter(Boolean).join(' · ') || undefined,
        paused: s.PlayState?.IsPaused === true,
        transcoding: s.PlayState?.PlayMethod === 'Transcode',
        progress:
          total > 0
            ? Math.min(1, Math.max(0, (s.PlayState?.PositionTicks ?? 0) / total))
            : undefined,
      });
    }
    return out;
  }

  async status(): Promise<ServiceStatus> {
    const [info, counts, libraries, sessions] = await Promise.all([
      this.http.json<JellyfinSystemInfo>('/System/Info'),
      this.http.json<JellyfinItemCounts>('/Items/Counts'),
      this.libraries(),
      this.sessions(),
    ]);
    const messages: string[] = [];
    if (info.HasPendingRestart) messages.push('Redémarrage en attente');
    if (info.HasUpdateAvailable) messages.push('Mise à jour disponible');
    return {
      service: this.id,
      name: this.name,
      online: true,
      version: info.Version,
      health: info.HasPendingRestart ? 'warning' : 'ok',
      messages,
      metrics: {
        libraries: libraries.length,
        movies: counts.MovieCount,
        series: counts.SeriesCount,
        episodes: counts.EpisodeCount,
        streams: sessions.filter((s) => s.NowPlayingItem).length,
      },
      checkedAt: new Date().toISOString(),
    };
  }
}
