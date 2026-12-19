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
  NowPlayingItem?: unknown;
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

  async status(): Promise<ServiceStatus> {
    const [info, counts, libraries, sessions] = await Promise.all([
      this.http.json<JellyfinSystemInfo>('/System/Info'),
      this.http.json<JellyfinItemCounts>('/Items/Counts'),
      this.libraries(),
      this.http.json<JellyfinSession[]>('/Sessions', { query: { activeWithinSeconds: 960 } }),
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
