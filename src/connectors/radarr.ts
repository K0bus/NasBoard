import { ArrClient, type ArrOptions } from './arr-base.js';
import type { AddedMedia, ReferencedFile, UpcomingRelease } from './types.js';

interface RadarrMovie {
  id: number;
  title: string;
  year?: number;
  hasFile?: boolean;
  monitored?: boolean;
  sizeOnDisk?: number;
  movieFile?: { id: number; path?: string; relativePath?: string; size?: number };
  path?: string;
  inCinemas?: string;
  digitalRelease?: string;
  physicalRelease?: string;
}

const RELEASES = [
  ['inCinemas', 'Au cinéma'],
  ['digitalRelease', 'Sortie numérique'],
  ['physicalRelease', 'Sortie physique'],
] as const;

export class RadarrClient extends ArrClient {
  readonly id = 'radarr' as const;
  readonly name = 'Radarr';

  constructor(opts: ArrOptions) {
    super('radarr', opts);
  }

  movies(): Promise<RadarrMovie[]> {
    return this.http.json<RadarrMovie[]>('/api/v3/movie');
  }

  /** One call: each movie embeds its current file (Radarr keeps at most one file per movie). */
  async listReferencedFiles(): Promise<ReferencedFile[]> {
    const movies = await this.movies();
    const files: ReferencedFile[] = [];
    for (const m of movies) {
      const f = m.movieFile;
      if (!f) continue;
      const remote =
        f.path ?? (m.path && f.relativePath ? `${m.path}/${f.relativePath}` : undefined);
      if (!remote) continue;
      files.push({
        path: this.mapPath(remote),
        size: f.size ?? 0,
        itemId: m.id,
        itemTitle: m.year ? `${m.title} (${m.year})` : m.title,
      });
    }
    return files;
  }

  /** One entry per release date in the range: a movie has up to three. */
  async upcoming(from: Date, to: Date): Promise<UpcomingRelease[]> {
    const out: UpcomingRelease[] = [];
    for (const m of await this.calendar<RadarrMovie>(from, to)) {
      for (const [field, label] of RELEASES) {
        const date = m[field];
        if (!date || Date.parse(date) < from.getTime() || Date.parse(date) >= to.getTime())
          continue;
        out.push({
          kind: 'movie',
          itemId: m.id,
          title: m.title,
          label,
          day: date.slice(0, 10),
          hasFile: m.hasFile === true,
        });
      }
    }
    return out;
  }

  async recentlyAdded(since: Date): Promise<AddedMedia[]> {
    type Import = { date: string; movieId: number; movie?: { title?: string } };
    const records = await this.imports<Import>(since, { includeMovie: true });
    return records.map((r) => ({
      kind: 'movie',
      itemId: r.movieId,
      title: r.movie?.title ?? 'Film inconnu',
      at: r.date,
    }));
  }

  protected async libraryMetrics(): Promise<Record<string, number>> {
    const movies = await this.movies();
    let withFile = 0;
    let monitoredMissing = 0;
    let sizeOnDisk = 0;
    for (const m of movies) {
      if (m.hasFile) withFile++;
      else if (m.monitored) monitoredMissing++;
      sizeOnDisk += m.sizeOnDisk ?? 0;
    }
    return { movies: movies.length, files: withFile, missing: monitoredMissing, sizeOnDisk };
  }

  protected itemIdOf(r: { movieId?: number }): number | undefined {
    return r.movieId;
  }
}
