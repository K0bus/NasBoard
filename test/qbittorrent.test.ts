import { afterEach, describe, expect, it, vi } from 'vitest';
import { mapTorrentState, QbittorrentClient } from '../src/connectors/qbittorrent.js';
import { createPathMapper } from '../src/lib/paths.js';
import { fixture, json, mockFetch, type RecordedCall } from './helpers.js';

afterEach(() => vi.unstubAllGlobals());

const base = { url: 'http://gluetun:8080', timeoutMs: 1000, mapPath: createPathMapper([]) };

function authed(handler: (c: RecordedCall) => Response) {
  return (c: RecordedCall) =>
    c.headers.get('Cookie') === 'SID=abc' ? handler(c) : new Response('Forbidden', { status: 403 });
}

const loginOk = () =>
  new Response('Ok.', { status: 200, headers: { 'set-cookie': 'SID=abc; HttpOnly; path=/' } });

describe('QbittorrentClient', () => {
  it('logs in on 403, then retries with the session cookie and CSRF headers', async () => {
    const { calls } = mockFetch({
      'POST /api/v2/auth/login': loginOk,
      'GET /api/v2/torrents/info': authed(() => json(fixture('qbittorrent/torrents-info.json'))),
    });
    const qb = new QbittorrentClient({ ...base, username: 'admin', password: 'pw' });
    const torrents = await qb.listTorrents();
    expect(torrents).toHaveLength(3);
    expect(torrents[0]).toMatchObject({
      hash: 'aaa111',
      state: 'seeding',
      rawState: 'stalledUP',
      seedingTimeSeconds: 86400,
      contentPath: '/data/torrents/movies/Apex.2026.PROPER.MULTi.VF2.1080p.WEB.x264-SUPPLY',
    });
    expect(torrents[1]?.tags).toEqual(['cross-seed', 'foo']);
    const login = calls.find((c) => c.url.pathname === '/api/v2/auth/login');
    expect(login?.body).toBe('username=admin&password=pw');
    expect(login?.headers.get('Referer')).toBe('http://gluetun:8080/');
    expect(calls.map((c) => c.url.pathname)).toEqual([
      '/api/v2/torrents/info',
      '/api/v2/auth/login',
      '/api/v2/torrents/info',
    ]);
  });

  it('accepts the qBittorrent 5.2 login response (204, QBT_SID_<port> cookie)', async () => {
    const { calls } = mockFetch({
      'POST /api/v2/auth/login': () =>
        new Response(null, {
          status: 204,
          headers: { 'set-cookie': 'QBT_SID_8080=xyz; HttpOnly; SameSite=Strict; path=/' },
        }),
      'GET /api/v2/torrents/info': (c) =>
        c.headers.get('Cookie') === 'QBT_SID_8080=xyz'
          ? json(fixture('qbittorrent/torrents-info.json'))
          : new Response('Forbidden', { status: 403 }),
    });
    const qb = new QbittorrentClient({ ...base, username: 'admin', password: 'pw' });
    expect(await qb.listTorrents()).toHaveLength(3);
    expect(calls).toHaveLength(3);
  });

  it('fails clearly on bad credentials with qBittorrent 5.2 (401)', async () => {
    mockFetch({
      'POST /api/v2/auth/login': () => new Response('Unauthorized', { status: 401 }),
      'GET /api/v2/torrents/info': () => new Response('Forbidden', { status: 403 }),
    });
    const qb = new QbittorrentClient({ ...base, username: 'admin', password: 'bad' });
    await expect(qb.listTorrents()).rejects.toThrow('login failed (HTTP 401)');
  });

  it('works without login when the client IP is whitelisted', async () => {
    const { calls } = mockFetch({
      'GET /api/v2/torrents/info': () => json(fixture('qbittorrent/torrents-info.json')),
    });
    await new QbittorrentClient(base).listTorrents();
    expect(calls).toHaveLength(1);
  });

  it('fails clearly on bad credentials', async () => {
    mockFetch({
      'POST /api/v2/auth/login': () => new Response('Fails.', { status: 200 }),
      'GET /api/v2/torrents/info': () => new Response('Forbidden', { status: 403 }),
    });
    const qb = new QbittorrentClient({ ...base, username: 'admin', password: 'bad' });
    await expect(qb.listTorrents()).rejects.toThrow(/login failed/);
  });

  it('returns absolute file paths', async () => {
    mockFetch({
      'GET /api/v2/torrents/files': () => json(fixture('qbittorrent/torrent-files.json')),
      'GET /api/v2/torrents/info': () => json(fixture('qbittorrent/torrents-info.json')),
    });
    const files = await new QbittorrentClient(base).listFiles('aaa111');
    expect(files[0]?.path).toBe(
      '/data/torrents/movies/Apex.2026.PROPER.MULTi.VF2.1080p.WEB.x264-SUPPLY/Apex.2026.PROPER.MULTi.VF2.1080p.WEB.x264-SUPPLY.mkv',
    );
  });

  it('summarizes torrents by state in its status', async () => {
    mockFetch({
      'GET /api/v2/app/version': () => new Response('v5.2.1'),
      'GET /api/v2/transfer/info': () =>
        json({ dl_info_speed: 1024, up_info_speed: 2048, connection_status: 'connected' }),
      'GET /api/v2/torrents/info': () => json(fixture('qbittorrent/torrents-info.json')),
    });
    const status = await new QbittorrentClient(base).status();
    expect(status).toMatchObject({
      version: '5.2.1',
      health: 'error',
      metrics: { torrents: 3, seeding: 1, downloading: 1, errors: 1, uploadSpeed: 2048 },
    });
  });

  it('maps qBittorrent 4.x and 5.x states', () => {
    expect(mapTorrentState('pausedUP')).toBe('paused');
    expect(mapTorrentState('stoppedUP')).toBe('paused');
    expect(mapTorrentState('forcedMetaDL')).toBe('downloading');
    expect(mapTorrentState('somethingNew')).toBe('other');
  });
});

describe('QbittorrentClient.deleteTorrents', () => {
  const h1 = 'a'.repeat(40);
  const h2 = 'B'.repeat(40);

  it('posts the hashes and the data choice, logging in when needed', async () => {
    const { calls } = mockFetch({
      'POST /api/v2/auth/login': loginOk,
      'POST /api/v2/torrents/delete': authed(() => new Response('', { status: 200 })),
    });
    const qb = new QbittorrentClient({ ...base, username: 'admin', password: 'pw' });
    await qb.deleteTorrents([h1, h2], true);
    const del = calls.filter((c) => c.url.pathname === '/api/v2/torrents/delete').at(-1);
    expect(del?.body).toBe(`hashes=${h1}%7C${h2}&deleteFiles=true`);
    expect(del?.headers.get('Origin')).toBe('http://gluetun:8080');
    await qb.deleteTorrents([h1], false);
    expect(calls.at(-1)?.body).toBe(`hashes=${h1}&deleteFiles=false`);
  });

  it('never sends "all" or a malformed hash, and does nothing for an empty list', async () => {
    const { calls } = mockFetch({});
    const qb = new QbittorrentClient({ ...base, username: 'admin', password: 'pw' });
    await expect(qb.deleteTorrents(['all'], true)).rejects.toThrow('invalid torrent hash');
    await expect(qb.deleteTorrents([`${h1}|all`], true)).rejects.toThrow('invalid');
    await qb.deleteTorrents([], true);
    expect(calls).toHaveLength(0);
  });

  it('reports a failed deletion', async () => {
    mockFetch({
      'POST /api/v2/auth/login': loginOk,
      'POST /api/v2/torrents/delete': authed(() => new Response('', { status: 500 })),
    });
    const qb = new QbittorrentClient({ ...base, username: 'admin', password: 'pw' });
    await expect(qb.deleteTorrents([h1], true)).rejects.toThrow('HTTP 500');
  });
});
