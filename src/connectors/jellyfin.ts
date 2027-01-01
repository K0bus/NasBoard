import type { ApiKeyService } from '../config.js';
import { ConnectorError, HttpClient, mapLimit, type Query } from './http.js';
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

interface JellyfinItem {
  Id: string;
  Name?: string;
  Type: string;
  SeriesId?: string;
  SeriesName?: string;
  ProductionYear?: number;
  DateCreated?: string;
  LocationType?: string;
  MediaSources?: { Size?: number }[];
  UserData?: { LastPlayedDate?: string };
}

export interface LibraryItem {
  id: string;
  title: string;
  /** Episodes only. */
  series?: { id: string; name: string };
  size: number;
  addedAt: string;
}

/** The library, and what at least one user started or finished. */
export interface WatchData {
  items: LibraryItem[];
  played: Map<string, { lastPlayedAt?: string }>;
}

const PAGE_SIZE = 1000;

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

  /** Movies and episodes, page by page: a large library does not fit in one timeout. */
  private async allItems(query: Query): Promise<JellyfinItem[]> {
    const out: JellyfinItem[] = [];
    for (;;) {
      const { Items } = await this.http.json<{ Items: JellyfinItem[] }>('/Items', {
        query: {
          recursive: true,
          includeItemTypes: 'Movie,Episode',
          enableImages: false,
          enableTotalRecordCount: false,
          sortBy: 'DateCreated,SortName',
          startIndex: out.length,
          limit: PAGE_SIZE,
          ...query,
        },
      });
      out.push(...Items);
      if (Items.length < PAGE_SIZE) return out;
    }
  }

  /** Fails as a whole: with one user missing, watched titles would look unwatched. */
  async watchData(): Promise<WatchData> {
    const users = await this.http.json<{ Id: string }[]>('/Users');
    if (users.length === 0) throw new ConnectorError('jellyfin', 'no user returned');
    const items = new Map<string, LibraryItem>();
    for (const i of await this.allItems({ fields: 'DateCreated,MediaSources' })) {
      if (i.LocationType === 'Virtual' || !i.DateCreated) continue; // missing episodes
      const name = i.Name ?? 'Sans titre';
      items.set(i.Id, {
        id: i.Id,
        title: i.ProductionYear ? `${name} (${i.ProductionYear})` : name,
        series:
          i.Type === 'Episode'
            ? { id: i.SeriesId ?? i.SeriesName ?? i.Id, name: i.SeriesName ?? name }
            : undefined,
        size: (i.MediaSources ?? []).reduce((sum, m) => sum + (m.Size ?? 0), 0),
        addedAt: i.DateCreated,
      });
    }
    const played: WatchData['played'] = new Map();
    const queries = users.flatMap((u) =>
      ['IsPlayed', 'IsResumable'].map((filters) => ({ userId: u.Id, filters })),
    );
    for (const list of await mapLimit(queries, 3, (q) => this.allItems(q))) {
      for (const { Id, UserData } of list) {
        const date = UserData?.LastPlayedDate;
        const known = played.get(Id)?.lastPlayedAt;
        const latest = !known || (date && Date.parse(date) > Date.parse(known)) ? date : known;
        played.set(Id, { lastPlayedAt: latest });
      }
    }
    return { items: [...items.values()], played };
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
