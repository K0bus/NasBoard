import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { Torrent, TorrentClient } from '../src/connectors/types.js';
import { openDb } from '../src/db/index.js';
import { planArrWebhook } from '../src/index/arr-webhook.js';
import { createPathMapper } from '../src/lib/paths.js';

const identity = createPathMapper([]);
const TOKEN = 'a-very-long-webhook-token';

describe('planArrWebhook', () => {
  it('rescans the movie folder and the torrent on a Radarr import', () => {
    const plan = planArrWebhook(
      {
        eventType: 'Download',
        isUpgrade: true,
        movie: { title: 'Apex', folderPath: '/data/media/movies/Apex (2026)' },
        movieFile: { path: '/data/media/movies/Apex (2026)/Apex.2160p.mkv' },
        deletedFiles: [{ path: '/data/media/movies/Apex (2026)/Apex.1080p.mkv' }],
        downloadId: 'ABCDEF0123',
      },
      identity,
    );
    expect(plan).toEqual({
      eventType: 'Download',
      title: 'Apex',
      paths: [
        '/data/media/movies/Apex (2026)',
        '/data/media/movies/Apex (2026)/Apex.2160p.mkv',
        '/data/media/movies/Apex (2026)/Apex.1080p.mkv',
      ],
      downloadId: 'ABCDEF0123',
    });
  });

  it('handles Sonarr season packs, renames and series deletion', () => {
    const pack = planArrWebhook(
      {
        eventType: 'Download',
        series: { title: 'The Boys', path: '/data/media/tv/The Boys' },
        episodeFiles: [{ path: '/data/media/tv/The Boys/S05/E01.mkv' }],
      },
      identity,
    );
    expect(pack?.paths).toEqual(['/data/media/tv/The Boys', '/data/media/tv/The Boys/S05/E01.mkv']);

    const rename = planArrWebhook(
      {
        eventType: 'Rename',
        series: { path: '/tv/Show' },
        renamedEpisodeFiles: [{ previousPath: '/tv/Show/a.mkv', path: '/tv/Show/b.mkv' }],
      },
      createPathMapper([{ from: '/tv', to: '/data/media/tv' }]),
    );
    expect(rename?.paths).toEqual([
      '/data/media/tv/Show',
      '/data/media/tv/Show/b.mkv',
      '/data/media/tv/Show/a.mkv',
    ]);

    expect(
      planArrWebhook(
        { eventType: 'SeriesDelete', series: { path: '/data/media/tv/X' }, deletedFiles: true },
        identity,
      )?.paths,
    ).toEqual(['/data/media/tv/X']);
  });

  it('ignores events that do not touch files', () => {
    expect(planArrWebhook({ eventType: 'Test' }, identity)).toBeUndefined();
    expect(planArrWebhook({ eventType: 'Grab' }, identity)).toBeUndefined();
    expect(planArrWebhook({}, identity)).toBeUndefined();
  });
});

describe('POST /webhooks/:service', () => {
  let root: string | undefined;
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
    close = undefined;
  });

  async function makeApp(env: Record<string, string>, torrentClient?: TorrentClient) {
    root = await mkdtemp(join(tmpdir(), 'nasboard-hook-'));
    const app = await buildApp({
      config: loadConfig({ LOG_LEVEL: 'warn', DATA_ROOT: root }),
      env,
      db: openDb(':memory:'),
      registry: { mediaManagers: [], all: [], torrentClient, mapPath: identity },
      startPolling: false,
    });
    close = () => app.close();
    return app;
  }

  it('is disabled without WEBHOOK_TOKEN', async () => {
    const app = await makeApp({});
    const res = await app.inject({
      method: 'POST',
      url: '/webhooks/radarr',
      payload: { eventType: 'Test' },
    });
    expect(res.statusCode).toBe(503);
  });

  it('rejects a missing or wrong token and unknown services', async () => {
    const app = await makeApp({ WEBHOOK_TOKEN: TOKEN });
    const post = (url: string) =>
      app.inject({ method: 'POST', url, payload: { eventType: 'Test' } });
    expect((await post('/webhooks/radarr')).statusCode).toBe(401);
    expect((await post('/webhooks/radarr?token=nope')).statusCode).toBe(401);
    expect((await post(`/webhooks/lidarr?token=${TOKEN}`)).statusCode).toBe(404);
    expect((await post(`/webhooks/radarr?token=${TOKEN}`)).json()).toEqual({
      status: 'ignored',
      eventType: 'Test',
    });
  });

  it('accepts the token in a header', async () => {
    const app = await makeApp({ WEBHOOK_TOKEN: TOKEN });
    const res = await app.inject({
      method: 'POST',
      url: '/webhooks/sonarr',
      headers: { 'x-nasboard-token': TOKEN },
      payload: { eventType: 'Test' },
    });
    expect(res.statusCode).toBe(200);
  });

  it('queues a rescan of the item folder and of the torrent content', async () => {
    const torrent = { hash: 'abcdef0123', contentPath: '' } as Torrent;
    const client = { listTorrents: vi.fn(async () => [torrent]) } as unknown as TorrentClient;
    const app = await makeApp({ WEBHOOK_TOKEN: TOKEN }, client);
    const dataRoot = root as string;
    await mkdir(join(dataRoot, 'media/movies/Apex'), { recursive: true });
    await writeFile(join(dataRoot, 'media/movies/Apex/Apex.mkv'), 'x');
    torrent.contentPath = join(dataRoot, 'torrents/movies/Apex');
    await mkdir(torrent.contentPath, { recursive: true });
    await writeFile(join(torrent.contentPath, 'Apex.mkv'), 'x');

    const requestPaths = vi
      .spyOn(app.nasboard.scanQueue, 'requestPaths')
      .mockResolvedValue(undefined);
    const res = await app.inject({
      method: 'POST',
      url: `/webhooks/radarr?token=${TOKEN}`,
      payload: {
        eventType: 'Download',
        movie: { title: 'Apex', folderPath: join(dataRoot, 'media/movies/Apex') },
        downloadId: 'ABCDEF0123',
      },
    });
    expect(res.statusCode).toBe(202);
    await vi.waitFor(() => expect(requestPaths).toHaveBeenCalled());
    expect(requestPaths).toHaveBeenCalledWith(
      [join(dataRoot, 'media/movies/Apex'), torrent.contentPath],
      'radarr:Download',
    );
  });
});
