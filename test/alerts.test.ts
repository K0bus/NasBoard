import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type Notification,
  type NotifierSettings,
  sendNotification,
} from '../src/alerts/notifier.js';
import type { AlertRules, Observations } from '../src/alerts/rules.js';
import { AlertService } from '../src/alerts/service.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { offlineStatus, type StatusSource } from '../src/connectors/types.js';
import { openDb } from '../src/db/index.js';
import { renderGauges } from '../src/metrics/prometheus.js';
import { defaultSection } from '../src/settings/schema.js';
import { json, mockFetch } from './helpers.js';

let cleanup: (() => Promise<unknown>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});

const MIN = 60_000;
const T0 = Date.parse('2027-01-01T12:00:00Z');
const WEBHOOK = 'https://discord.com/api/webhooks/123/very-secret-token';
const down = offlineStatus({ id: 'radarr', name: 'Radarr' } as StatusSource, new Error('ECONN'));
const up = { ...down, online: true, error: undefined };
const healthy = { scanError: null, orphanError: null, containers: [] };

function setup(over: Partial<AlertRules> = {}) {
  const state = {
    rules: { ...defaultSection('alerts'), ...over } as AlertRules,
    seen: {} as Observations,
    notifier: { kind: 'ntfy', url: 'https://ntfy.sh/x' } as NotifierSettings,
    fail: false,
  };
  const sent: Notification[] = [];
  const service = new AlertService(openDb(':memory:'), {
    rules: () => state.rules,
    observe: async () => state.seen,
    notifier: () => state.notifier,
    send: async (_to, n) => {
      if (state.fail) throw new Error('ntfy : HTTP 500');
      sent.push(n);
    },
    log: { info: () => {}, warn: () => {} },
  });
  const services = (...statuses: (typeof down)[]): Observations => ({
    ...healthy,
    services: { configured: ['radarr'], statuses },
  });
  return { state, sent, service, services };
}

describe('AlertService', () => {
  it('waits for the delay, tells once, then tells when it is over', async () => {
    const { state, sent, service, services } = setup();
    state.seen = services(down);
    await service.evaluate(T0);
    expect(service.active(T0)).toHaveLength(0);
    await service.evaluate(T0 + 11 * MIN);
    await service.evaluate(T0 + 12 * MIN);
    expect(sent).toEqual([{ title: 'Radarr est injoignable', message: 'ECONN', level: 'error' }]);
    state.seen = services(up as typeof down);
    await service.evaluate(T0 + 13 * MIN);
    expect(sent[1]).toEqual({ title: 'Résolu', message: 'Radarr est injoignable', level: 'ok' });
    expect(service.active(T0 + 13 * MIN)).toHaveLength(0);
    expect(service.resolved()).toHaveLength(1);
  });

  it('never mentions a problem shorter than its delay', async () => {
    const { state, sent, service, services } = setup();
    state.seen = services(down);
    await service.evaluate(T0);
    state.seen = services(up as typeof down);
    await service.evaluate(T0 + 5 * MIN);
    await service.evaluate(T0 + 20 * MIN);
    expect(sent).toEqual([]);
    expect(service.resolved()).toEqual([]);
  });

  it('keeps an alert open when its source cannot be read', async () => {
    const { state, sent, service, services } = setup({ serviceMinutes: 0 });
    state.seen = services(down);
    await service.evaluate(T0);
    state.seen = services(); // not checked yet
    await service.evaluate(T0 + MIN);
    expect(service.active(T0 + MIN)).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it('closes silently when the rule is turned off or the connector removed', async () => {
    const { state, sent, service, services } = setup({ serviceMinutes: 0 });
    state.seen = services(down);
    await service.evaluate(T0);
    state.seen = { ...healthy, services: { configured: [], statuses: [] } };
    await service.evaluate(T0 + MIN);
    expect(service.active(T0 + MIN)).toHaveLength(0);
    state.seen = services(down);
    await service.evaluate(T0 + 2 * MIN);
    state.rules = { ...state.rules, services: false };
    await service.evaluate(T0 + 3 * MIN);
    expect(service.active(T0 + 3 * MIN)).toHaveLength(0);
    expect(sent.map((n) => n.level)).toEqual(['error', 'error']);
  });

  it('retries a failed delivery later and groups what piled up', async () => {
    const { state, sent, service, services } = setup({ serviceMinutes: 0 });
    state.fail = true;
    state.seen = services(down);
    await service.evaluate(T0);
    expect(service.lastError).toBe('ntfy : HTTP 500');
    state.fail = false;
    state.seen = { ...services(down), disk: { total: 100, used: 92, free: 8 } };
    await service.evaluate(T0 + MIN);
    expect(sent).toHaveLength(0);
    await service.evaluate(T0 + 6 * MIN);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.title).toBe('NasBoard : 2 alertes');
    expect(service.lastError).toBeUndefined();
  });

  it('does not flap when the disk hovers around the threshold', async () => {
    const { state, sent, service } = setup({ diskPercent: 90 });
    for (const [i, used] of [90.2, 89.6, 90.1, 88.5].entries()) {
      state.seen = { ...healthy, disk: { total: 100, used, free: 100 - used } };
      await service.evaluate(T0 + i * MIN);
    }
    expect(sent.map((n) => n.level)).toEqual(['warning', 'ok']);
  });

  it('records alerts without sending while no channel is set', async () => {
    const { state, sent, service, services } = setup({ serviceMinutes: 0 });
    state.notifier = { kind: 'none' };
    state.seen = services(down);
    await service.evaluate(T0);
    expect(service.active(T0)).toHaveLength(1);
    expect(sent).toEqual([]);
  });
});

describe('sendNotification', () => {
  const n: Notification = { title: 'Été', message: '@everyone', level: 'error' };

  it('speaks to ntfy, Gotify and Discord', async () => {
    const { calls } = mockFetch({
      'POST /': () => json({}),
      'POST /g/message': () => json({}),
      'POST /api/webhooks/123/very-secret-token': () => new Response(null, { status: 204 }),
    });
    await sendNotification({ kind: 'ntfy', url: 'https://ntfy.sh/nas', secret: 'tk' }, n, 1000);
    await sendNotification({ kind: 'gotify', url: 'http://got/g', secret: 'app' }, n, 1000);
    await sendNotification({ kind: 'discord', secret: WEBHOOK }, n, 1000);
    expect(JSON.parse(calls[0]?.body ?? '')).toMatchObject({ topic: 'nas', title: 'Été' });
    expect(calls[0]?.headers.get('Authorization')).toBe('Bearer tk');
    expect(calls[1]?.headers.get('X-Gotify-Key')).toBe('app');
    expect(JSON.parse(calls[2]?.body ?? '').allowed_mentions).toEqual({ parse: [] });
  });

  it('never puts the webhook address in an error', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError(`Failed to parse URL from ${WEBHOOK}`);
    });
    const failure = sendNotification({ kind: 'discord', secret: WEBHOOK }, n, 1000);
    await expect(failure).rejects.toThrow('discord : connexion impossible');
    await expect(failure).rejects.not.toThrow(/secret/);
  });
});

describe('pages', () => {
  const ORIGIN = { host: 'nasboard.test', origin: 'http://nasboard.test' };
  let app: FastifyInstance;
  const cookies = { admin: '', viewer: '' };

  async function start() {
    app = await buildApp({
      config: loadConfig({ LOG_LEVEL: 'fatal', DB_PATH: ':memory:' }),
      db: openDb(':memory:'),
      startPolling: false,
    });
    cleanup = () => app.close();
    const { users, sessions } = app.nasboard;
    for (const role of ['admin', 'viewer'] as const) {
      const user = await users.create(role, 'correct-horse-battery', role);
      cookies[role] = `nasboard_session=${sessions.create(user.id, {})}`;
    }
  }
  const as = (role: 'admin' | 'viewer', opts: InjectOptions) =>
    app.inject({ ...opts, headers: { ...ORIGIN, cookie: cookies[role], ...opts.headers } });
  const post = (url: string, data: Record<string, string>): InjectOptions => ({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams(data).toString(),
  });

  it('keeps the alert settings to admins; activity and history are for everyone', async () => {
    await start();
    expect((await as('viewer', { url: '/admin/alerts' })).statusCode).toBe(403);
    expect((await as('viewer', post('/admin/notifier', {}))).statusCode).toBe(403);
    expect((await as('viewer', post('/admin/notifier/test', {}))).statusCode).toBe(403);
    for (const url of ['/activity', '/fragments/activity', '/services/history']) {
      expect((await as('viewer', { url })).statusCode, url).toBe(200);
      expect((await app.inject({ url })).statusCode, url).toBe(302);
    }
    const csv = await as('viewer', { url: '/services/history.csv?days=7' });
    expect(csv.headers['content-type']).toContain('text/csv');
  });

  it('stores the channel encrypted and never shows its secret', async () => {
    await start();
    const { settings, db } = app.nasboard;
    const bad = await as('admin', post('/admin/notifier', { kind: 'discord', secret: 'http://x' }));
    expect(bad.statusCode).toBe(400);
    const ok = await as('admin', post('/admin/notifier', { kind: 'discord', secret: WEBHOOK }));
    expect(ok.headers.location).toBe('/admin/alerts?ok=saved');
    expect(settings.get().notifier).toMatchObject({ kind: 'discord', secret: WEBHOOK });
    const stored = JSON.stringify(db.prepare('SELECT value FROM settings').all());
    expect(stored).not.toContain('very-secret-token');
    for (const url of ['/admin/alerts', '/admin/journal']) {
      expect((await as('admin', { url })).body).not.toContain('very-secret-token');
    }
    // Another kind of channel must not inherit the Discord webhook as its token.
    await as('admin', post('/admin/notifier', { kind: 'ntfy', url: 'https://ntfy.sh/nas' }));
    expect(settings.get().notifier).toMatchObject({ kind: 'ntfy', secret: undefined });
  });

  it('serves metrics only with their own token, and the unwatched page only to admins', async () => {
    await start();
    const metrics = (authorization?: string) =>
      app.inject({ url: '/metrics', headers: authorization ? { authorization } : {} });
    expect((await metrics()).statusCode).toBe(503);
    const token = 'm'.repeat(32);
    expect((await as('viewer', post('/admin/metrics', { token }))).statusCode).toBe(403);
    await as('admin', post('/admin/metrics', { token }));
    app.nasboard.settings.setWebhookToken('w'.repeat(32), 'admin');
    expect((await metrics()).statusCode).toBe(401);
    expect((await metrics(`Bearer ${'w'.repeat(32)}`)).statusCode).toBe(401);
    const res = await metrics(`Bearer ${token}`);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.body).toContain('nasboard_alerts_active 0\n');
    expect((await as('admin', { url: '/admin/general' })).body).not.toContain(token);
    await as('admin', post('/admin/metrics', { clear: '1' }));
    expect((await metrics(`Bearer ${token}`)).statusCode).toBe(503);

    expect((await as('viewer', { url: '/services/unwatched' })).statusCode).toBe(403);
    expect((await as('admin', { url: '/services/unwatched' })).body).toContain('Jellyfin');
  });

  it('escapes metric labels and leaves out unknown values', () => {
    const text = renderGauges([
      {
        name: 'a',
        help: 'A.',
        samples: [{ labels: { x: 'q"\\\n' }, value: 1 }, { value: undefined }],
      },
      { name: 'b', help: 'B.', samples: [{ value: undefined }] },
    ]);
    expect(text).toBe('# HELP a A.\n# TYPE a gauge\na{x="q\\"\\\\\\n"} 1\n');
  });

  it('offers each account only the destinations it may open', async () => {
    await start();
    const { apps } = app.nasboard;
    const base = { category: 'Outils', url: 'http://x.test' };
    apps.create({ ...base, name: 'Visible', adminOnly: false });
    apps.create({ ...base, name: 'Secret', adminOnly: true });
    const labels = async (role: 'admin' | 'viewer') =>
      (await as(role, { url: '/api/quick-links' })).json().map((l: { label: string }) => l.label);
    expect(await labels('admin')).toEqual(expect.arrayContaining(['Visible', 'Secret', 'Alertes']));
    const viewer = await labels('viewer');
    expect(viewer).toContain('Visible');
    expect(viewer).not.toContain('Secret');
    expect(viewer).not.toContain('Alertes');
    for (const role of ['admin', 'viewer'] as const) {
      const links = (await as(role, { url: '/api/quick-links' })).json();
      for (const l of links.filter((x: { external?: boolean }) => !x.external)) {
        expect((await as(role, { url: l.url })).statusCode, l.url).toBe(200);
      }
    }
    expect((await app.inject({ url: '/api/quick-links' })).statusCode).toBe(401);
    expect((await as('viewer', post('/admin/summary/send', {}))).statusCode).toBe(403);
  });

  it('saves unticked rules as off', async () => {
    await start();
    const numbers = { serviceMinutes: '5', stuckHours: '12', diskPercent: '80', orphanGb: '50' };
    await as('admin', post('/admin/settings/alerts', { ...numbers, jobs: '1' }));
    expect(app.nasboard.settings.get().alerts).toEqual({
      services: false,
      jobs: true,
      containers: false,
      stuck: false,
      serviceMinutes: 5,
      stuckHours: 12,
      diskPercent: 80,
      orphanGb: 50,
      weekly: false,
    });
  });
});
