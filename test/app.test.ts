import type { InjectOptions } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { ServiceStatus, StatusSource } from '../src/connectors/types.js';
import { openDb } from '../src/db/index.js';
import type { Registry } from '../src/services/registry.js';

const fakeSource = (impl: () => Promise<ServiceStatus>): StatusSource => ({
  id: 'seerr',
  name: 'Seerr <script>',
  status: impl,
});

function registryWith(source: StatusSource): Registry {
  return { mediaManagers: [], all: [source], mapPath: (p) => p };
}

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

/** An app with a signed-in admin: every inject carries its session cookie and a same-site Origin. */
async function makeApp(registry?: Registry) {
  const app = await buildApp({
    config: loadConfig({ LOG_LEVEL: 'warn' }),
    db: openDb(':memory:'),
    registry,
    startPolling: false,
  });
  close = () => app.close();
  const admin = await app.nasboard.users.create('admin', 'correct-horse-battery', 'admin');
  const token = app.nasboard.sessions.create(admin.id, {});
  const raw = app.inject.bind(app);
  const inject = (opts: string | InjectOptions) => {
    const o = typeof opts === 'string' ? { url: opts } : opts;
    return raw({
      ...o,
      headers: {
        host: 'nasboard.test',
        origin: 'http://nasboard.test',
        cookie: `nasboard_session=${token}`,
        ...o.headers,
      },
    });
  };
  return Object.assign(app, { inject }) as typeof app;
}

describe('app', () => {
  it('answers the health check', async () => {
    const app = await makeApp();
    const res = await app.inject('/healthz');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('renders the dashboard with an empty state', async () => {
    const app = await makeApp();
    const res = await app.inject('/services');
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain('Aucun service configuré');
  });

  it('renders service cards and escapes untrusted text', async () => {
    const source = fakeSource(async () => ({
      service: 'seerr',
      name: 'Seerr <script>',
      online: true,
      version: '3.5.2',
      health: 'ok',
      messages: ['<img src=x onerror=alert(1)>'],
      metrics: { requests: 3 },
      checkedAt: new Date().toISOString(),
    }));
    const app = await makeApp(registryWith(source));
    const pending = await app.inject('/fragments/status');
    expect(pending.body).toContain('Première vérification');

    expect((await app.inject('/api/status')).json()).toEqual({ services: [], pending: ['seerr'] });

    await app.nasboard.poller.refresh(source);
    const html = (await app.inject('/fragments/status')).body;
    expect(html).toContain('Seerr &lt;script>');
    expect(html).toContain('&lt;img src=x onerror=alert(1)>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>');
    expect(html).toContain('v3.5.2');
  });

  it('marks a failing service offline instead of crashing', async () => {
    const source = fakeSource(async () => {
      throw new Error('seerr: /api/v1/status: HTTP 401');
    });
    const app = await makeApp(registryWith(source));
    const status = await app.nasboard.poller.refresh(source);
    expect(status).toMatchObject({
      online: false,
      health: 'error',
      error: 'seerr: /api/v1/status: HTTP 401',
    });
    const res = await app.inject('/fragments/status');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Hors ligne');
    // The last status is persisted for the next start.
    const row = app.nasboard.db.prepare('SELECT service FROM service_status').get();
    expect(row?.service).toBe('seerr');
  });
});

describe('index panel', () => {
  it('renders the file index and accepts a manual scan', async () => {
    const app = await makeApp();
    const page = await app.inject('/services');
    expect(page.body).toContain('Index des fichiers');
    expect(page.body).toContain('jamais');
    const scan = await app.inject({ method: 'POST', url: '/api/index/scan' });
    expect(scan.statusCode).toBe(202);
    await app.nasboard.scanQueue.idle();
    const api = (await app.inject('/api/index')).json();
    expect(api.recentScans[0]).toMatchObject({ kind: 'full', reason: 'manual' });
  });
});

describe('orphans page', () => {
  it('renders before the first computation and reports why it cannot run', async () => {
    const app = await makeApp();
    expect((await app.inject('/orphans')).body).toContain('Aucun calcul réussi');
    const run = await app.nasboard.orphans.request('test');
    expect(run?.error).toContain('scan complet');
    const page = (await app.inject('/orphans')).body;
    expect(page).toContain('Dernier calcul échoué');
    expect((await app.inject({ method: 'POST', url: '/api/orphans/compute' })).statusCode).toBe(
      202,
    );
    await app.nasboard.orphans.idle();
  });
});
