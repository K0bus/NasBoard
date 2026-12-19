import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { buildHome, monogram } from '../src/apps/home.js';
import { type App, AppError, AppStore, parseAppInput, parseImport } from '../src/apps/store.js';
import { loadConfig } from '../src/config.js';
import type { KumaMonitor, UptimeKumaClient } from '../src/connectors/uptime-kuma.js';
import { openDb } from '../src/db/index.js';
import { KumaCache } from '../src/services/kuma-cache.js';
import type { Registry } from '../src/services/registry.js';

const monitor = (
  id: number,
  name: string,
  state: KumaMonitor['state'],
  group = 'Média',
): KumaMonitor => ({
  id,
  name,
  group,
  state,
  uptime24h: 0.9987,
  pingMs: 42,
  lastCheck: '2026-12-19 12:00:00',
  message: state === 'down' ? 'connect ECONNREFUSED' : undefined,
  history: [
    { state: 'up', time: '2026-12-19 11:59:00' },
    { state, time: '2026-12-19 12:00:00' },
  ],
});

const app = (id: number, name: string, extra: Partial<App> = {}): App => ({
  id,
  name,
  category: 'Média',
  position: id,
  adminOnly: false,
  ...extra,
});

describe('buildHome', () => {
  it('matches monitors by name (case-insensitive) or explicit monitor, groups by category', () => {
    const model = buildHome(
      [
        app(1, 'jellyfin'),
        app(2, 'Films', { monitor: 'Radarr' }),
        app(3, 'Coffre', { category: 'Outils' }),
        app(4, 'Traefik', { category: 'Outils', adminOnly: true }),
      ],
      [
        monitor(6, 'Jellyfin', 'up'),
        monitor(3, 'Radarr', 'down'),
        monitor(9, 'Prowlarr', 'up', 'Internal'),
      ],
      false,
    );
    expect(model.groups.map((g) => [g.category, g.tiles.map((t) => t.app.name)])).toEqual([
      ['Média', ['jellyfin', 'Films']],
      ['Outils', ['Coffre']], // Traefik is admin-only
    ]);
    expect(model.groups[0]?.tiles.map((t) => t.monitor?.id)).toEqual([6, 3]);
    expect(model.unlinked.map((m) => m.name)).toEqual(['Prowlarr']);
    expect(model.summary).toEqual({ total: 3, up: 2, down: 1, other: 0 });
  });

  it('makes monograms', () => {
    expect(monogram('Uptime Kuma')).toBe('UK');
    expect(monogram('jellyfin')).toBe('JE');
  });
});

describe('app input', () => {
  it('accepts only http(s) links', () => {
    expect(parseAppInput({ name: 'A', url: 'https://a.example/x', category: '' }).url).toBe(
      'https://a.example/x',
    );
    expect(parseAppInput({ name: 'A', url: '  ', category: '' }).url).toBeUndefined();
    expect(() => parseAppInput({ name: 'A', url: 'javascript:alert(1)', category: '' })).toThrow(
      AppError,
    );
    expect(() => parseAppInput({ name: '', category: '' })).toThrow('Nom requis');
  });

  it('imports NasBoard exports and Kboard application settings', () => {
    const kboard = parseImport(
      JSON.stringify({
        applications: [
          {
            id: 'x',
            name: 'Jellyfin',
            url: 'https://jellyfin.example',
            color: 'from-blue-500',
            icon: 'Film',
            uptimeMonitorName: 'Jellyfin',
          },
        ],
      }),
    );
    expect(kboard[0]).toMatchObject({ name: 'Jellyfin', monitor: 'Jellyfin', icon: undefined });
    expect(parseImport('[{"name":"Seerr","icon":"🎬","category":"Média"}]')[0]).toMatchObject({
      icon: '🎬',
      category: 'Média',
    });
    expect(() => parseImport('{')).toThrow('JSON invalide');
    expect(() => parseImport('[{"name":"X","url":"ftp://x"}]')).toThrow('Élément 1');
  });
});

describe('AppStore', () => {
  it('creates, reorders, imports without duplicates and exports', () => {
    const store = new AppStore(openDb(':memory:'));
    const a = store.create(parseAppInput({ name: 'A', category: '' }));
    const b = store.create(parseAppInput({ name: 'B', category: '' }));
    store.move(b.id, -1);
    expect(store.list().map((x) => x.name)).toEqual(['B', 'A']);
    store.move(b.id, -1); // already first: no-op
    expect(store.list().map((x) => x.name)).toEqual(['B', 'A']);
    expect(store.importMany(parseImport('[{"name":"a"},{"name":"C"}]'))).toEqual({
      added: 1,
      skipped: 1,
    });
    store.delete(a.id);
    expect(store.exportAll().map((x) => x.name)).toEqual(['B', 'C']);
  });
});

describe('KumaCache', () => {
  it('asks Kuma once per TTL, shares concurrent reads and keeps data on failure', async () => {
    let calls = 0;
    let fail = false;
    const client = {
      monitors: async () => {
        calls++;
        if (fail) throw new Error('kuma: HTTP 502');
        return { title: 'Status', monitors: [monitor(1, 'A', 'up')] };
      },
    } as unknown as UptimeKumaClient;
    const cache = new KumaCache(() => client, 1000);
    const [x, y] = await Promise.all([cache.get(), cache.get()]);
    expect(calls).toBe(1);
    expect(x).toBe(y);
    await cache.get();
    expect(calls).toBe(1);
    fail = true;
    const stale = await cache.get(Date.now() + 5000);
    expect(calls).toBe(2);
    expect(stale.error).toContain('502');
    expect(stale.monitors).toHaveLength(1);
  });
});

// --- pages -------------------------------------------------------------------------------------

let server: FastifyInstance;
let adminCookie: string;
let viewerCookie: string;
const ORIGIN = { host: 'nasboard.test', origin: 'http://nasboard.test' };

beforeEach(async () => {
  const kuma = {
    id: 'kuma',
    name: 'Uptime Kuma',
    status: async () => ({}),
    monitors: async () => ({
      title: 'Status',
      monitors: [
        monitor(6, 'Jellyfin', 'up'),
        monitor(3, 'Radarr', 'down'),
        monitor(9, '<i>Prowlarr', 'up', '🛠️ Internal'),
      ],
    }),
  } as unknown as UptimeKumaClient;
  const registry = { mediaManagers: [], all: [], kuma, mapPath: (p: string) => p } as Registry;
  server = await buildApp({
    config: loadConfig({ LOG_LEVEL: 'fatal' }),
    db: openDb(':memory:'),
    registry,
    startPolling: false,
  });
  const { users, sessions } = server.nasboard;
  adminCookie = `nasboard_session=${sessions.create((await users.create('admin', 'correct-horse-battery', 'admin')).id, {})}`;
  viewerCookie = `nasboard_session=${sessions.create((await users.create('lecteur', 'another-long-secret', 'viewer')).id, {})}`;
});
afterEach(async () => {
  await server.close();
});

const as = (cookie: string, opts: InjectOptions) =>
  server.inject({ ...opts, headers: { ...ORIGIN, cookie, ...opts.headers } });
const form = (data: Record<string, string>) => ({
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  payload: new URLSearchParams(data).toString(),
});

describe('home page', () => {
  it('lets an admin build the catalogue and shows Kuma status to everyone', async () => {
    const created = await as(adminCookie, {
      method: 'POST',
      url: '/admin/apps',
      ...form({ name: 'Jellyfin', url: 'https://jellyfin.example', category: 'Média', icon: '🎬' }),
    });
    expect(created.headers.location).toBe('/admin/apps?ok=created');
    await as(adminCookie, {
      method: 'POST',
      url: '/admin/apps',
      ...form({ name: 'Films', monitor: 'Radarr', category: 'Média', adminOnly: '1' }),
    });

    const adminHome = (await as(adminCookie, { url: '/' })).body;
    expect(adminHome).toContain('href="https://jellyfin.example"');
    expect(adminHome).toContain('rel="noopener noreferrer"');
    expect(adminHome).toContain('1 service(s) hors ligne sur 3');
    expect(adminHome).toContain('connect ECONNREFUSED');
    expect(adminHome).toContain('99.87 %');
    expect(adminHome).toContain('Autres services surveillés');
    expect(adminHome).toContain('&lt;i>Prowlarr'); // monitor names are escaped
    expect(adminHome).toContain('Gérer les apps');

    const viewerHome = (await as(viewerCookie, { url: '/fragments/home' })).body;
    expect(viewerHome).not.toContain('Films'); // admin-only app
    expect(viewerHome).not.toContain('Radarr'); // ...nor its monitor
    expect(viewerHome).toContain('2/2 services en ligne'); // the hidden Radarr outage is not counted
    expect((await as(viewerCookie, { url: '/admin/apps' })).statusCode).toBe(403);
    expect(
      (await as(viewerCookie, { method: 'POST', url: '/admin/apps', ...form({ name: 'X' }) }))
        .statusCode,
    ).toBe(403);
  });

  it('refuses javascript: links and re-renders the form with the error', async () => {
    const res = await as(adminCookie, {
      method: 'POST',
      url: '/admin/apps',
      ...form({ name: 'Evil', url: 'javascript:alert(1)' }),
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('http:// ou https://');
    expect(server.nasboard.apps.list()).toHaveLength(0);
  });

  it('creates apps from unlinked Kuma monitors, imports, exports, edits and deletes', async () => {
    const fromKuma = await as(adminCookie, { method: 'POST', url: '/admin/apps/import-kuma' });
    expect(fromKuma.headers.location).toBe('/admin/apps?ok=imported&added=3&skipped=0');
    const prowlarr = server.nasboard.apps.list().find((a) => a.name === '<i>Prowlarr');
    expect(prowlarr?.category).toBe('Internal'); // emoji stripped from the Kuma group

    const imported = await as(adminCookie, {
      method: 'POST',
      url: '/admin/apps/import',
      ...form({ json: '[{"name":"jellyfin"},{"name":"Immich","url":"https://photos.example"}]' }),
    });
    expect(imported.headers.location).toBe('/admin/apps?ok=imported&added=1&skipped=1');

    const id = prowlarr?.id as number;
    await as(adminCookie, {
      method: 'POST',
      url: `/admin/apps/${id}`,
      ...form({
        name: 'Prowlarr',
        url: 'https://arr.example/prowlarr',
        category: 'Outils',
        monitor: '<i>Prowlarr',
      }),
    });
    expect(server.nasboard.apps.get(id)).toMatchObject({
      name: 'Prowlarr',
      monitor: '<i>Prowlarr',
    });

    const exported = await as(adminCookie, { url: '/admin/apps/export.json' });
    expect(exported.json()).toHaveLength(4);

    await as(adminCookie, {
      method: 'POST',
      url: `/admin/apps/${id}/delete`,
      ...form({ confirm: 'yes' }),
    });
    expect(server.nasboard.apps.get(id)).toBeUndefined();
    const page = (await as(adminCookie, { url: '/admin/apps' })).body;
    expect(page).toContain('&lt;i>Prowlarr'); // unlinked again, escaped in the Kuma list
    expect(server.nasboard.audit.recent().map((a) => a.action)).toContain('app.delete');
  });
});

describe('service icons', () => {
  it('matches bundled icons by name, and accepts them in the icon field', async () => {
    const { iconForName, resolveIcon } = await import('../src/apps/icons.js');
    expect(iconForName('Uptime Kuma')).toBe('uptime-kuma');
    expect(iconForName('qui (qBittorrent)')).toBe('qui');
    expect(iconForName('Pi-hole')).toBe('pi-hole');
    expect(iconForName('Kboard')).toBeUndefined();
    expect(resolveIcon({ name: 'Jellyfin', icon: '🎬' }).src).toMatch(
      /^\/static\/icons\/jellyfin\.svg\?v=/,
    );
    expect(resolveIcon({ name: 'Kboard', icon: 'sonarr' }).src).toMatch(/sonarr\.svg/);
    expect(resolveIcon({ name: 'Kboard', icon: '📋' })).toEqual({ text: '📋' });
    expect(parseAppInput({ name: 'X', icon: 'nginx-proxy-manager' }).icon).toBe(
      'nginx-proxy-manager',
    );
    expect(() => parseAppInput({ name: 'X', icon: 'not-a-bundled-icon' })).toThrow(AppError);
  });
});
