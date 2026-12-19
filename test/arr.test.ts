import { afterEach, describe, expect, it, vi } from 'vitest';
import { RadarrClient } from '../src/connectors/radarr.js';
import { SonarrClient } from '../src/connectors/sonarr.js';
import { createPathMapper } from '../src/lib/paths.js';
import { fixture, json, mockFetch } from './helpers.js';

const service = { url: 'http://radarr:7878', apiKey: 'secret-key' };
const identity = createPathMapper([]);

afterEach(() => vi.unstubAllGlobals());

describe('RadarrClient', () => {
  const routes = {
    'GET /api/v3/system/status': () => json(fixture('radarr/system-status.json')),
    'GET /api/v3/health': () => json(fixture('radarr/health.json')),
    'GET /api/v3/movie': () => json(fixture('radarr/movie.json')),
    'GET /api/v3/queue': () => json(fixture('radarr/queue.json')),
  };

  it('lists referenced files from embedded movie files, falling back to relativePath', async () => {
    const { calls } = mockFetch(routes);
    const radarr = new RadarrClient({ service, timeoutMs: 1000, mapPath: identity });
    const files = await radarr.listReferencedFiles();
    expect(files).toEqual([
      {
        path: '/data/media/movies/Apex (2026)/Apex.2026.PROPER.MULTi.VF2.1080p.WEB.x264-SUPPLY.mkv',
        size: 4200000000,
        itemId: 1,
        itemTitle: 'Apex (2026)',
      },
      {
        path: '/data/media/movies/Fear City - A Family-Style Comedy (1994)/La Cité de la Peur (1994).mkv',
        size: 2000000000,
        itemId: 2,
        itemTitle: 'La Cité de la Peur (1994)',
      },
    ]);
    expect(calls[0]?.headers.get('X-Api-Key')).toBe('secret-key');
  });

  it('applies path mappings', async () => {
    mockFetch(routes);
    const radarr = new RadarrClient({
      service,
      timeoutMs: 1000,
      mapPath: createPathMapper([{ from: '/data/media', to: '/mnt/media' }]),
    });
    const [first] = await radarr.listReferencedFiles();
    expect(first?.path.startsWith('/mnt/media/movies/')).toBe(true);
  });

  it('builds a status with health problems, library counters and queue size', async () => {
    mockFetch(routes);
    const status = await new RadarrClient({ service, timeoutMs: 1000, mapPath: identity }).status();
    expect(status).toMatchObject({
      service: 'radarr',
      online: true,
      version: '7.0.3.10918',
      health: 'warning',
      messages: ['Indexers unavailable due to failures: Foo'],
      metrics: { movies: 4, files: 2, missing: 1, sizeOnDisk: 6200000000, queue: 1 },
    });
  });

  it('pages through the queue', async () => {
    const page = (n: number) =>
      json({
        page: n,
        pageSize: 1,
        totalRecords: 2,
        records: [{ id: n, title: `t${n}`, status: 'queued', size: 1, sizeleft: 1 }],
      });
    mockFetch({ 'GET /api/v3/queue': (c) => page(Number(c.url.searchParams.get('page'))) });
    const queue = await new RadarrClient({ service, timeoutMs: 1000, mapPath: identity }).queue();
    expect(queue.map((q) => q.id)).toEqual([1, 2]);
  });

  it('reports HTTP errors without leaking the body', async () => {
    mockFetch({ 'GET /api/v3/movie': () => new Response('apikey=secret-key', { status: 401 }) });
    const radarr = new RadarrClient({ service, timeoutMs: 1000, mapPath: identity });
    await expect(radarr.listReferencedFiles()).rejects.toThrow('radarr: /api/v3/movie: HTTP 401');
    await expect(radarr.listReferencedFiles()).rejects.not.toThrow(/secret/);
  });
});

describe('SonarrClient', () => {
  it('fetches episode files only for series that have some', async () => {
    const { calls } = mockFetch({
      'GET /api/v3/series': () => json(fixture('sonarr/series.json')),
      'GET /api/v3/episodefile': (c) =>
        c.url.searchParams.get('seriesId') === '10'
          ? json(fixture('sonarr/episodefile-10.json'))
          : new Response('', { status: 500 }),
    });
    const sonarr = new SonarrClient({ service, timeoutMs: 1000, mapPath: identity });
    const files = await sonarr.listReferencedFiles();
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ itemId: 10, itemTitle: 'The Boys', size: 1500000000 });
    expect(calls.filter((c) => c.url.pathname === '/api/v3/episodefile')).toHaveLength(1);
  });
});

describe('HttpClient errors', () => {
  it('surfaces the network error code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
      }),
    );
    const radarr = new RadarrClient({ service, timeoutMs: 1000, mapPath: identity });
    await expect(radarr.systemStatus()).rejects.toThrow('fetch failed (ECONNREFUSED)');
  });
});
