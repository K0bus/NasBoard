import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { containerIcon } from '../src/apps/icons.js';
import { loadConfig } from '../src/config.js';
import {
  ArcaneClient,
  type DockerSnapshot,
  parseStatus,
  shortDuration,
  traefikUrl,
} from '../src/connectors/arcane.js';
import { buildContainersModel } from '../src/containers/model.js';
import { openDb } from '../src/db/index.js';
import { ContainersCache } from '../src/services/containers-cache.js';
import type { Registry } from '../src/services/registry.js';
import { fixture, json, mockFetch } from './helpers.js';

afterEach(() => vi.unstubAllGlobals());

const routes = {
  'GET /api/agents/0/projects': () => json(fixture('arcane/projects.json')),
  'GET /api/agents/0/containers': (call: { url: URL }) =>
    json(
      fixture(
        call.url.searchParams.get('start') === '0'
          ? 'arcane/containers.json'
          : 'arcane/containers-page2.json',
      ),
    ),
};

const client = () => new ArcaneClient({ url: 'http://arcane:3552', apiKey: 'arc-key' }, 1000);

describe('Docker status parsing', () => {
  it('shortens Docker durations', () => {
    expect(shortDuration('2 days')).toBe('2 j');
    expect(shortDuration('About an hour')).toBe('≈ 1 h');
    expect(shortDuration('3 weeks')).toBe('3 sem.');
    expect(shortDuration('Less than a second')).toBe('< 1 s');
    expect(shortDuration('a fortnight')).toBeUndefined();
  });

  it('reads health, exit code and age from the status line', () => {
    expect(parseStatus('Up 2 days (healthy)')).toEqual({ health: 'healthy', since: '2 j' });
    expect(parseStatus('Up 5 minutes (health: starting)')).toEqual({
      health: 'starting',
      since: '5 min',
    });
    expect(parseStatus('Exited (137) 3 months ago')).toEqual({ exitCode: 137, since: '3 mois' });
    expect(parseStatus('Restarting (1) 5 seconds ago')).toEqual({ exitCode: 1, since: '5 s' });
    expect(parseStatus('Created')).toEqual({});
  });

  it('takes the public address from the simplest Traefik router, never a bad host', () => {
    expect(
      traefikUrl({
        'traefik.http.routers.a.rule': 'Host(`app.example.com`) && PathPrefix(`/api`)',
        'traefik.http.routers.b.rule': 'Host(`app.example.com`)',
        'traefik.http.routers.b.entrypoints': 'websecure',
      }),
    ).toBe('https://app.example.com');
    expect(
      traefikUrl({
        'traefik.http.routers.x.rule': 'Host(`arr.example.com`) && PathPrefix(`/radarr`)',
      }),
    ).toBe('https://arr.example.com/radarr');
    expect(traefikUrl({ 'traefik.http.routers.x.rule': 'Host(`"><script>`)' })).toBeUndefined();
    expect(traefikUrl({ 'traefik.http.routers.x.rule': 'PathPrefix(`/x`)' })).toBeUndefined();
  });

  it('finds an icon from the service, the image or its first word', () => {
    expect(containerIcon({ service: 'sonarr', image: 'x', name: 'x' })).toBe('sonarr');
    expect(
      containerIcon({ service: 'server', image: 'ghcr.io/immich-app/immich-server:v2', name: 'x' }),
    ).toBe('immich');
    expect(
      containerIcon({ service: 'db', image: 'postgres:16', name: 'media-db' }),
    ).toBeUndefined();
  });
});

describe('ArcaneClient', () => {
  it('reads every page of projects and containers, keeping only safe fields', async () => {
    const { calls } = mockFetch(routes);
    const snap = await client().snapshot();
    expect(calls[0]?.headers.get('X-API-Key')).toBe('arc-key');
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    expect(calls.filter((c) => c.url.pathname.endsWith('/containers'))).toHaveLength(2);

    expect(snap.projects.map((p) => p.name)).toEqual(['media', 'photos', 'empty']);
    expect(snap.projects[0]).toEqual({
      name: 'media',
      status: 'partially running',
      gitOps: true,
      updates: { sonarr: { version: '4.0.20' }, radarr: undefined, db: {} },
    });
    expect(snap.containers).toHaveLength(7);
    expect(snap.containers[0]).toEqual({
      id: 'aaaaaaaaaaaa',
      name: 'sonarr',
      project: 'media',
      service: 'sonarr',
      image: 'lscr.io/linuxserver/sonarr:latest',
      state: 'running',
      since: '2 j',
      url: 'https://arr.example.com/sonarr',
      update: { version: '4.0.20' },
    });
    const adguard = snap.containers.find((c) => c.name === 'AdGuard-Home');
    expect(adguard).toMatchObject({ project: undefined, update: { version: 'v0.107.2' } });
    expect(snap.containers.find((c) => c.name === 'media-db-init')?.image).toBe('postgres:16');
    expect(snap.containers.find((c) => c.name === 'old_app')?.image).toBe('sha256:15f5a4aad4c3…');

    // Labels, mounts, host config and the project's .env never leave the connector.
    const text = JSON.stringify(snap);
    for (const secret of ['label-secret', 'secret-mount', 'hunter2', 'NetworkMode', 'basicauth']) {
      expect(text).not.toContain(secret);
    }
  });

  it('reports failing containers in its status', async () => {
    mockFetch(routes);
    const status = await client().status();
    expect(status).toMatchObject({
      service: 'arcane',
      online: true,
      health: 'error',
      metrics: { stacks: 3, containers: 7, running: 3, errors: 3, updates: 3 },
    });
    expect(status.messages).toEqual([
      'radarr : redémarre',
      'immich_server : malade',
      'old_app : arrêté',
    ]);
  });
});

describe('buildContainersModel', () => {
  it('groups by project, puts problems first and does not count init jobs as stopped', async () => {
    mockFetch(routes);
    const model = buildContainersModel(await client().snapshot());
    expect(model.stacks.map((s) => [s.name, s.kind, s.errors])).toEqual([
      ['legacy', 'orphan', 1],
      ['media', 'arcane', 1],
      ['photos', 'arcane', 1],
      ['empty', 'arcane', 0],
      ['Hors compose', 'standalone', 0],
    ]);
    const media = model.stacks.find((s) => s.name === 'media');
    expect(media).toMatchObject({ running: 2, expected: 3, finished: 1, updates: 2, gitOps: true });
    expect(media?.rows.map((r) => [r.container.service, r.level, r.label])).toEqual([
      ['db', 'ok', 'En marche · sain'],
      ['db-init', 'neutral', 'Terminé (0)'],
      ['radarr', 'error', 'Redémarre en boucle'],
      ['sonarr', 'ok', 'En marche'],
    ]);
    expect(model.stacks.find((s) => s.name === 'empty')).toMatchObject({ rows: [], expected: 0 });
    expect(model.totals).toEqual({ containers: 7, running: 3, errors: 3, stacksWithUpdates: 2 });
  });
});

describe('ContainersCache', () => {
  it('asks Arcane once per TTL and keeps the last data on failure', async () => {
    let fail = false;
    const snapshot = vi.fn(async (): Promise<DockerSnapshot> => {
      if (fail) throw new Error('arcane: HTTP 502');
      return { projects: [], containers: [] };
    });
    const fake = { snapshot } as unknown as ArcaneClient;
    const cache = new ContainersCache(() => fake, 1000);
    const now = Date.now();
    await Promise.all([cache.get(now), cache.get(now)]);
    expect(snapshot).toHaveBeenCalledTimes(1);
    fail = true;
    const later = await cache.get(now + 5000);
    expect(later).toMatchObject({ projects: [], containers: [], error: 'arcane: HTTP 502' });
  });
});

// --- page ------------------------------------------------------------------------------------

describe('containers page', () => {
  let server: FastifyInstance;
  let adminCookie: string;
  let viewerCookie: string;
  const ORIGIN = { host: 'nasboard.test', origin: 'http://nasboard.test' };

  const start = async (arcane?: ArcaneClient) => {
    const registry = { mediaManagers: [], all: [], arcane, mapPath: (p: string) => p } as Registry;
    server = await buildApp({
      config: loadConfig({ LOG_LEVEL: 'fatal' }),
      db: openDb(':memory:'),
      registry,
      startPolling: false,
    });
    const { users, sessions } = server.nasboard;
    adminCookie = `nasboard_session=${sessions.create((await users.create('admin', 'correct-horse-battery', 'admin')).id, {})}`;
    viewerCookie = `nasboard_session=${sessions.create((await users.create('lecteur', 'another-long-secret', 'viewer')).id, {})}`;
  };
  const as = (cookie: string, opts: InjectOptions) =>
    server.inject({ ...opts, headers: { ...ORIGIN, cookie, ...opts.headers } });

  beforeEach(() => {
    mockFetch(routes);
  });
  afterEach(async () => {
    await server.close();
  });

  it('shows the stacks to admins only, without labels or secrets', async () => {
    await start(client());
    const page = await as(adminCookie, { url: '/containers' });
    expect(page.statusCode).toBe(200);
    const body = page.body;
    expect(body).toContain('3 conteneurs en erreur');
    expect(body).toContain('Redémarre en boucle');
    expect(body).toContain('Terminé (0)');
    expect(body).toContain('Hors Arcane');
    expect(body).toContain('href="https://arr.example.com/sonarr"');
    expect(body).toContain('rel="noopener noreferrer"');
    expect(body).toContain('4.0.20');
    expect(body).toContain('data-stack-tools');
    for (const secret of ['label-secret', 'secret-mount', 'hunter2', 'arc-key', 'http://arcane']) {
      expect(body).not.toContain(secret);
    }
    expect(body).not.toContain('<b>immich'); // a hostile router rule gives no link

    const fragment = await as(adminCookie, { url: '/fragments/containers' });
    expect(fragment.body).toContain('stack-card');
    expect(fragment.body).not.toContain('<html');

    expect((await as(viewerCookie, { url: '/containers' })).statusCode).toBe(403);
    expect((await as(viewerCookie, { url: '/fragments/containers' })).statusCode).toBe(403);
    expect((await as(viewerCookie, { url: '/' })).body).not.toContain('href="/containers"');
    expect((await as(adminCookie, { url: '/' })).body).toContain('href="/containers"');
  });

  it('points to the connector settings when Arcane is not configured', async () => {
    await start(undefined);
    const body = (await as(adminCookie, { url: '/containers' })).body;
    expect(body).toContain('Le connecteur Arcane n');
    expect(body).toContain('/admin/connectors#connector-arcane');
    expect(body).not.toContain('data-stack-tools');
  });
});
