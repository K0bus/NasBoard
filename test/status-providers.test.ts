import { afterEach, describe, expect, it, vi } from 'vitest';
import { JellyfinClient } from '../src/connectors/jellyfin.js';
import { SeerrClient } from '../src/connectors/seerr.js';
import { UptimeKumaClient } from '../src/connectors/uptime-kuma.js';
import { fixture, json, mockFetch } from './helpers.js';

afterEach(() => vi.unstubAllGlobals());

describe('JellyfinClient', () => {
  it('reports counters, libraries and active streams', async () => {
    const { calls } = mockFetch({
      'GET /System/Info': () => json(fixture('jellyfin/system-info.json')),
      'GET /Items/Counts': () => json(fixture('jellyfin/items-counts.json')),
      'GET /Library/VirtualFolders': () => json(fixture('jellyfin/virtual-folders.json')),
      'GET /Sessions': () => json([{ NowPlayingItem: {} }, {}]),
    });
    const status = await new JellyfinClient(
      { url: 'http://jellyfin:8096', apiKey: 'k' },
      1000,
    ).status();
    expect(status).toMatchObject({
      version: '10.11.4',
      health: 'ok',
      messages: ['Mise à jour disponible'],
      metrics: { libraries: 2, movies: 1100, series: 95, episodes: 3200, streams: 1 },
    });
    expect(calls[0]?.headers.get('Authorization')).toBe('MediaBrowser Token="k"');
  });
});

describe('SeerrClient', () => {
  it('reports request counters', async () => {
    mockFetch({
      'GET /api/v1/status': () => json(fixture('seerr/status.json')),
      'GET /api/v1/request/count': () => json(fixture('seerr/request-count.json')),
    });
    const status = await new SeerrClient({ url: 'http://seerr:5055', apiKey: 'k' }, 1000).status();
    expect(status).toMatchObject({
      version: '3.5.2',
      messages: ['2 demande(s) en attente'],
      metrics: { requests: 120, pending: 2 },
    });
  });
});

describe('UptimeKumaClient', () => {
  const routes = {
    'GET /api/status-page/public': () => json(fixture('kuma/status-page.json')),
    'GET /api/status-page/heartbeat/public': () => json(fixture('kuma/heartbeat.json')),
  };

  it('uses the latest heartbeat and 24 h uptime of each monitor', async () => {
    mockFetch(routes);
    const { title, monitors } = await new UptimeKumaClient(
      'http://kuma:3001',
      'public',
      1000,
    ).monitors();
    expect(title).toBe('Status des services');
    expect(monitors).toEqual([
      expect.objectContaining({
        id: 1,
        name: 'Jellyfin',
        group: 'Médias',
        state: 'up',
        uptime24h: 0.998,
        pingMs: 18,
      }),
      expect.objectContaining({
        id: 2,
        name: 'Radarr',
        state: 'down',
        uptime24h: 0.5,
        message: 'timeout',
      }),
      expect.objectContaining({ id: 3, name: 'Seafile', group: 'Cloud', state: 'unknown' }),
    ]);
  });

  it('is in error when a monitor is down', async () => {
    mockFetch(routes);
    const status = await new UptimeKumaClient('http://kuma:3001', 'public', 1000).status();
    expect(status).toMatchObject({
      health: 'error',
      messages: ['Radarr hors ligne'],
      metrics: { monitors: 3, up: 1, down: 1 },
    });
  });

  it('explains redirects to an authentication proxy', async () => {
    mockFetch({
      'GET /api/status-page/public': () =>
        new Response(null, { status: 302, headers: { location: 'https://auth.example.com/flow' } }),
    });
    const kuma = new UptimeKumaClient('https://status.example.com', 'public', 1000);
    await expect(kuma.monitors()).rejects.toThrow(/HTTP 302 redirect to auth\.example\.com/);
  });
});
