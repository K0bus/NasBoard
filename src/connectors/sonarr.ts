import { ArrClient, type ArrOptions } from './arr-base.js';
import { mapLimit } from './http.js';
import type { AddedMedia, ReferencedFile, UpcomingRelease } from './types.js';

interface SonarrSeries {
  id: number;
  title: string;
  year?: number;
  monitored?: boolean;
  statistics?: {
    episodeFileCount?: number;
    episodeCount?: number;
    totalEpisodeCount?: number;
    sizeOnDisk?: number;
  };
}

interface SonarrEpisodeFile {
  id: number;
  seriesId: number;
  path?: string;
  size?: number;
}

interface SonarrImport {
  date: string;
  seriesId: number;
  series?: { title?: string };
  episode?: { seasonNumber?: number; episodeNumber?: number };
}

interface SonarrCalendarEpisode {
  seriesId: number;
  seasonNumber: number;
  episodeNumber: number;
  title?: string;
  airDateUtc?: string;
  hasFile?: boolean;
  series?: { title?: string };
}

const EPISODE_FILE_CONCURRENCY = 4;

export class SonarrClient extends ArrClient {
  readonly id = 'sonarr' as const;
  readonly name = 'Sonarr';

  constructor(opts: ArrOptions) {
    super('sonarr', opts);
  }

  series(): Promise<SonarrSeries[]> {
    return this.http.json<SonarrSeries[]>('/api/v3/series');
  }

  /** Sonarr only lists episode files per series: one call per series that has files. */
  async listReferencedFiles(): Promise<ReferencedFile[]> {
    const series = (await this.series()).filter((s) => (s.statistics?.episodeFileCount ?? 1) > 0);
    const perSeries = await mapLimit(series, EPISODE_FILE_CONCURRENCY, async (s) => {
      const files = await this.http.json<SonarrEpisodeFile[]>('/api/v3/episodefile', {
        query: { seriesId: s.id },
      });
      return files
        .filter((f) => f.path)
        .map((f) => ({
          path: this.mapPath(f.path as string),
          size: f.size ?? 0,
          itemId: s.id,
          itemTitle: s.title,
        }));
    });
    return perSeries.flat();
  }

  async upcoming(from: Date, to: Date): Promise<UpcomingRelease[]> {
    const episodes = await this.calendar<SonarrCalendarEpisode>(from, to, { includeSeries: true });
    return episodes
      .filter((e) => e.airDateUtc)
      .map((e) => ({
        kind: 'episode' as const,
        itemId: e.seriesId,
        title: e.series?.title ?? 'Série inconnue',
        label: e.title,
        season: e.seasonNumber,
        episode: e.episodeNumber,
        at: e.airDateUtc,
        hasFile: e.hasFile === true,
      }));
  }

  async recentlyAdded(since: Date): Promise<AddedMedia[]> {
    const records = await this.imports<SonarrImport>(since, {
      includeSeries: true,
      includeEpisode: true,
    });
    return records.map((r) => ({
      kind: 'episode',
      itemId: r.seriesId,
      title: r.series?.title ?? 'Série inconnue',
      season: r.episode?.seasonNumber,
      episode: r.episode?.episodeNumber,
      at: r.date,
    }));
  }

  protected async libraryMetrics(): Promise<Record<string, number>> {
    const series = await this.series();
    let files = 0;
    let missing = 0;
    let sizeOnDisk = 0;
    for (const s of series) {
      const st = s.statistics ?? {};
      files += st.episodeFileCount ?? 0;
      if (s.monitored) missing += Math.max(0, (st.episodeCount ?? 0) - (st.episodeFileCount ?? 0));
      sizeOnDisk += st.sizeOnDisk ?? 0;
    }
    return { series: series.length, files, missing, sizeOnDisk };
  }

  protected itemIdOf(r: { seriesId?: number }): number | undefined {
    return r.seriesId;
  }
}
