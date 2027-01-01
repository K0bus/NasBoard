import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ActivitySnapshot, buildActivity } from '../src/activity/model.js';
import { JellyfinClient } from '../src/connectors/jellyfin.js';
import { QbittorrentClient } from '../src/connectors/qbittorrent.js';
import { SonarrClient } from '../src/connectors/sonarr.js';
import type { QueueItem, StatusSource, Torrent } from '../src/connectors/types.js';
import { openDb } from '../src/db/index.js';
import { ActivityCache } from '../src/services/activity-cache.js';
import type { Registry } from '../src/services/registry.js';
import { StatusPoller } from '../src/services/status-poller.js';
import { fixture, json, mockFetch } from './helpers.js';

afterEach(() => vi.unstubAllGlobals());

const NOW = Date.parse('2027-01-01T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const identity = (p: string) => p;

const torrent = (over: Partial<Torrent>): Torrent => ({
  hash: 'h',
  name: 'T',
  state: 'downloading',
  rawState: 'downloading',
  savePath: '/data',
  contentPath: '/data/T',
  size: 100,
  progress: 0.5,
  ratio: 0,
  seedingTimeSeconds: 0,
  addedOn: hoursAgo(100),
  category: '',
  tags: [],
  tracker: '',
  ...over,
});
const queued = (over: Partial<QueueItem>): QueueItem => ({
  id: 1,
  title: 'Q',
  status: 'importPending',
  size: 1,
  sizeLeft: 0,
  ...over,
});
const snap = (torrents: Torrent[], sonarr: QueueItem[] = []): ActivitySnapshot => ({
  fetchedAt: new Date(NOW).toISOString(),
  torrents: { data: torrents },
  queues: [{ id: 'sonarr', name: 'Sonarr', result: { data: sonarr } }],
});

describe('buildActivity', () => {
  it('lists unfinished torrents by speed and sums every speed', () => {
    const m = buildActivity(
      snap([
        torrent({ hash: 'a', name: 'slow', downloadSpeed: 10 }),
        torrent({ hash: 'b', name: 'fast', downloadSpeed: 90 }),
        torrent({ hash: 'c', name: 'seed', state: 'seeding', progress: 1, uploadSpeed: 7 }),
      ]),
      24,
      NOW,
    );
    expect(m.downloads.map((t) => t.name)).toEqual(['fast', 'slow']);
    expect([m.downloadSpeed, m.uploadSpeed]).toEqual([100, 7]);
    expect(m.stuck).toEqual([]);
  });

  it('reports errors at once, and stalled torrents only after the delay', () => {
    const stalled = { state: 'stalled', rawState: 'stalledDL' } as const;
    const m = buildActivity(
      snap([
        torrent({ hash: 'a', ...stalled, lastActivity: hoursAgo(30) }),
        torrent({ hash: 'b', ...stalled, lastActivity: hoursAgo(2) }),
        torrent({ hash: 'c', ...stalled }), // never received anything: counted from its addition
        torrent({ hash: 'd', rawState: 'metaDL', addedOn: hoursAgo(50) }),
        torrent({ hash: 'e', state: 'error', rawState: 'missingFiles', progress: 1 }),
        torrent({ hash: 'f', state: 'paused', rawState: 'stoppedDL' }),
      ]),
      24,
      NOW,
    );
    expect(m.stuck.map((s) => s.key)).toEqual(['torrent:e', 'torrent:a', 'torrent:c', 'torrent:d']);
    expect(m.stuck[0]).toMatchObject({ level: 'error', reason: 'Fichiers manquants' });
  });

  it('shows blocked imports once per download, not the warnings of a running torrent', () => {
    const blocked: Partial<QueueItem> = { level: 'warning', messages: ['Not an upgrade'] };
    const m = buildActivity(
      snap(
        [torrent({ hash: 'abc', state: 'downloading' })],
        [
          queued({ id: 1, downloadId: 'PACK', ...blocked }),
          queued({ id: 2, downloadId: 'PACK', ...blocked }),
          queued({ id: 3, downloadId: 'ABC', ...blocked }),
          queued({ id: 4, downloadId: 'FINE', level: 'ok' }),
        ],
      ),
      24,
      NOW,
    );
    expect(m.stuck).toEqual([
      expect.objectContaining({ key: 'queue:sonarr:pack', reason: 'Not an upgrade' }),
    ]);
  });
});

describe('live data of the connectors', () => {
  it('reads speed, ETA and last activity from qBittorrent', async () => {
    const [base] = fixture<object[]>('qbittorrent/torrents-info.json');
    mockFetch({
      'GET /api/v2/torrents/info': () =>
        json([
          { ...base, dlspeed: 5, upspeed: 6, eta: 60, last_activity: 1_800_000_000 },
          { ...base, eta: 8_640_000, last_activity: 0 },
        ]),
    });
    const list = await new QbittorrentClient({
      url: 'http://q',
      timeoutMs: 1000,
      mapPath: identity,
    }).listTorrents();
    expect(list[0]).toMatchObject({
      downloadSpeed: 5,
      uploadSpeed: 6,
      etaSeconds: 60,
      lastActivity: new Date(1_800_000_000_000).toISOString(),
    });
    expect(list[1]?.etaSeconds).toBeUndefined();
    expect(list[1]?.lastActivity).toBeUndefined();
  });

  it('asks Sonarr for the items of unknown series and keeps the reasons', async () => {
    const { calls } = mockFetch({
      'GET /api/v3/queue': () =>
        json({
          page: 1,
          pageSize: 500,
          totalRecords: 1,
          records: [
            {
              id: 1,
              title: 'X',
              trackedDownloadStatus: 'warning',
              statusMessages: [{ title: 'a', messages: ['No files'] }, { messages: ['No files'] }],
            },
          ],
        }),
    });
    const sonarr = new SonarrClient({
      service: { url: 'http://s', apiKey: 'k' },
      timeoutMs: 1000,
      mapPath: identity,
    });
    expect((await sonarr.queue())[0]).toMatchObject({ level: 'warning', messages: ['No files'] });
    expect(calls[0]?.url.searchParams.get('includeUnknownSeriesItems')).toBe('true');
  });

  it('describes Jellyfin streams', async () => {
    mockFetch({
      'GET /Sessions': () =>
        json([
          {
            UserName: 'alice',
            Client: 'Android TV',
            NowPlayingItem: {
              Name: 'Pilote',
              SeriesName: 'Série',
              ParentIndexNumber: 1,
              IndexNumber: 2,
              RunTimeTicks: 100,
            },
            PlayState: { PositionTicks: 25, PlayMethod: 'Transcode' },
          },
          { UserName: 'idle' },
        ]),
    });
    const streams = await new JellyfinClient({ url: 'http://j', apiKey: 'k' }, 1000).streams();
    expect(streams).toEqual([
      {
        title: 'Série S01E02 — Pilote',
        user: 'alice',
        device: 'Android TV',
        paused: false,
        transcoding: true,
        progress: 0.25,
      },
    ]);
  });
});

describe('ActivityCache', () => {
  it('shares requests, isolates failures and forgets everything when cleared', async () => {
    const listTorrents = vi.fn(async () => [torrent({})]);
    const registry = {
      torrentClient: { listTorrents },
      mediaManagers: [
        {
          id: 'radarr',
          name: 'Radarr',
          queue: async () => {
            throw new Error('radarr: HTTP 500');
          },
        },
      ],
    } as unknown as Registry;
    const cache = new ActivityCache(registry, 1000);
    const [a] = await Promise.all([cache.get(), cache.get()]);
    expect(listTorrents).toHaveBeenCalledTimes(1);
    expect(a.torrents?.data).toHaveLength(1);
    expect(a.queues[0]?.result.error).toBe('radarr: HTTP 500');
    expect(a.streams).toBeUndefined();
    await cache.get(Date.now() + 5000);
    expect(listTorrents).toHaveBeenCalledTimes(2);
    cache.clear();
    await cache.get();
    expect(listTorrents).toHaveBeenCalledTimes(3);
  });
});

describe('StatusPoller', () => {
  it('ignores the late answer of a replaced connector', async () => {
    const answer = (version: string) => ({
      service: 'radarr' as const,
      name: 'Radarr',
      online: true,
      version,
      health: 'ok' as const,
      messages: [],
      metrics: {},
      checkedAt: new Date().toISOString(),
    });
    let release = () => {};
    const slow: StatusSource = {
      id: 'radarr',
      name: 'Radarr',
      status: () =>
        new Promise((resolve) => {
          release = () => resolve(answer('old'));
        }),
    };
    const fresh: StatusSource = { id: 'radarr', name: 'Radarr', status: async () => answer('new') };
    const log = { warn: vi.fn() } as never;
    const poller = new StatusPoller(openDb(':memory:'), [{ source: slow, intervalMs: 1e6 }], log);
    const late = poller.refresh(slow);
    poller.reschedule([{ source: fresh, intervalMs: 1e6 }]);
    await poller.refresh(fresh);
    release();
    await late;
    expect(poller.snapshot().map((s) => s.version)).toEqual(['new']);
  });
});
