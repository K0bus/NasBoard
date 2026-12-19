import { ArrClient, type ArrOptions } from './arr-base.js';
import type { ReferencedFile } from './types.js';

interface RadarrMovie {
  id: number;
  title: string;
  year?: number;
  hasFile?: boolean;
  monitored?: boolean;
  sizeOnDisk?: number;
  movieFile?: { id: number; path?: string; relativePath?: string; size?: number };
  path?: string;
}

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
