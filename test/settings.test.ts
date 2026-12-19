import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { loadMasterKey, open, SecretError, seal } from '../src/settings/crypto.js';
import { importLegacyEnv, readLegacyEnv } from '../src/settings/import-env.js';
import { SettingsError } from '../src/settings/schema.js';
import { SettingsStore } from '../src/settings/store.js';
import { json, mockFetch } from './helpers.js';

const quiet = { info: () => {}, warn: () => {} };
const newStore = (key = randomBytes(32)) => new SettingsStore(openDb(':memory:'), key);

let cleanup: (() => Promise<unknown> | unknown) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});

describe('secret sealing', () => {
  it('round-trips and refuses another key or an altered value', () => {
    const key = randomBytes(32);
    const sealed = seal(key, 'my-api-key');
    expect(sealed).not.toContain('my-api-key');
    expect(open(key, sealed)).toBe('my-api-key');
    expect(() => open(randomBytes(32), sealed)).toThrow(SecretError);
    expect(() => open(key, `${sealed.slice(0, -2)}AA`)).toThrow(SecretError);
    expect(() => open(key, 'garbage')).toThrow(SecretError);
  });

  it('creates the key file once, readable by the owner only', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nasboard-key-'));
    cleanup = () => rm(dir, { recursive: true, force: true });
    const dbPath = join(dir, 'nasboard.db');
    const first = loadMasterKey({}, dbPath);
    expect(first.source).toBe('generated');
    expect((await stat(join(dir, 'secret.key'))).mode & 0o777).toBe(0o600);
    const again = loadMasterKey({}, dbPath);
    expect(again.source).toBe('file');
    expect(again.key.equals(first.key)).toBe(true);
    expect(loadMasterKey({ NASBOARD_SECRET_KEY: 'x'.repeat(40) }, dbPath).source).toBe('env');
    expect(() => loadMasterKey({ NASBOARD_SECRET_KEY: 'short' }, dbPath)).toThrow(SecretError);
  });
});

describe('settings store', () => {
  it('starts from the defaults and validates sections', () => {
    const store = newStore();
    const s = store.get();
    expect(s.general.torrentPollSeconds).toBe(30);
    expect(s.scan.torrentDirs).toEqual(['torrents', 'lnk']);
    expect(s.orphans.keepTag).toBe('keep');
    expect(s.connectors.radarr).toEqual({
      enabled: false,
      secret: undefined,
      secretUnreadable: undefined,
    });

    expect(
      store.updateSection(
        'general',
        { torrentPollSeconds: '10', pathMappings: '/dl=/data/torrents' },
        'a',
      ),
    ).toEqual(['torrentPollSeconds', 'pathMappings']);
    expect(store.get().general.pathMappings).toEqual([{ from: '/dl', to: '/data/torrents' }]);
    expect(
      store.updateSection(
        'general',
        { torrentPollSeconds: '10', pathMappings: '/dl=/data/torrents' },
        'a',
      ),
    ).toEqual([]);
    expect(() => store.updateSection('general', { pathMappings: '/oops' }, 'a')).toThrow(
      /distant=local/,
    );
    expect(() => store.updateSection('scan', { mediaDirs: '../etc' }, 'a')).toThrow(
      /sous DATA_ROOT/,
    );
    expect(() => store.updateSection('general', { torrentPollSeconds: '1' }, 'a')).toThrow(
      SettingsError,
    );
  });

  it('encrypts connector secrets, keeps them when the field is left empty, and validates', () => {
    const db = openDb(':memory:');
    const key = randomBytes(32);
    const store = new SettingsStore(db, key);
    expect(() =>
      store.updateConnector('radarr', { enabled: true, url: 'http://radarr:7878' }, 'a'),
    ).toThrow(/Clé API/);
    expect(() =>
      store.updateConnector('kuma', { enabled: true, url: 'file:///etc/passwd' }, 'a'),
    ).toThrow(SettingsError);
    expect(
      store.updateConnector(
        'radarr',
        { enabled: true, url: 'http://radarr:7878/', secret: 'k-123' },
        'a',
      ),
    ).toEqual(['enabled', 'url', 'secret']);
    const raw = db
      .prepare("SELECT value FROM settings WHERE key = 'connector.radarr.secret'")
      .get();
    expect(String(raw?.value)).not.toContain('k-123');
    expect(store.get().connectors.radarr).toMatchObject({
      url: 'http://radarr:7878',
      secret: 'k-123',
    });
    // Long API tokens are accepted, absurd ones are not.
    const long = 'a'.repeat(1200);
    expect(
      store.updateConnector(
        'arcane',
        { enabled: true, url: 'http://arcane:3552', secret: long },
        'a',
      ),
    ).toEqual(['enabled', 'url', 'secret']);
    expect(store.get().connectors.arcane.secret).toBe(long);
    expect(() =>
      store.updateConnector(
        'arcane',
        { enabled: true, url: 'http://arcane:3552', secret: 'a'.repeat(5000) },
        'a',
      ),
    ).toThrow(/trop long/);
    // Empty secret = unchanged.
    expect(
      store.updateConnector(
        'radarr',
        { enabled: true, url: 'http://radarr:7878', secret: '' },
        'a',
      ),
    ).toEqual([]);
    expect(() =>
      store.updateConnector(
        'qbittorrent',
        { enabled: true, url: 'http://q:8080', username: 'admin' },
        'a',
      ),
    ).toThrow(/ensemble/);
    // Another master key: the secret is reported unreadable, nothing crashes.
    const other = new SettingsStore(db, randomBytes(32));
    expect(other.get().connectors.radarr).toMatchObject({
      secret: undefined,
      secretUnreadable: true,
    });
  });

  it('keeps seed rules ordered and unique', () => {
    const store = newStore();
    const a = store.addSeedRule({ match: 'C411', ratio: '1', days: '3' });
    store.addSeedRule({ match: '*', days: '2' });
    expect(() => store.addSeedRule({ match: 'c411', days: '1' })).toThrow(/existe déjà/);
    expect(() => store.addSeedRule({ match: 'x' })).toThrow(/ratio/);
    expect(() => store.addSeedRule({ match: 'bad host!', days: '1' })).toThrow(SettingsError);
    store.moveSeedRule(a.id, 1);
    expect(store.get().seedRules).toEqual([
      { match: '*', days: 2, ratio: undefined },
      { match: 'c411', ratio: 1, days: 3 },
    ]);
    store.updateSeedRule(a.id, { match: 'c411', ratio: '', days: '5' });
    store.deleteSeedRule(store.seedRules()[0]?.id ?? 0);
    expect(store.get().seedRules).toEqual([{ match: 'c411', ratio: undefined, days: 5 }]);
  });
});

describe('import from the environment', () => {
  const env = {
    RADARR_URL: 'http://radarr:7878',
    RADARR_API_KEY: 'radarr-key',
    QBITTORRENT_URL: 'http://gluetun:8080',
    QBITTORRENT_USERNAME: 'admin',
    QBITTORRENT_PASSWORD: 'pw',
    KUMA_URL: 'http://kuma:3001',
    SCAN_INTERVAL_MINUTES: '30',
    KEEP_TAG: '',
    SEED_RULES: 'c411:ratio=1,days=3; *:days=2',
    WEBHOOK_TOKEN: 'a'.repeat(24),
    PORT: '3000',
  };

  it('copies the legacy variables once, then only reports them', () => {
    const store = newStore();
    const log = { info: vi.fn(), warn: vi.fn() };
    expect(importLegacyEnv(store, env, log).imported).toBe(true);
    const s = store.get();
    expect(s.connectors.radarr).toMatchObject({
      enabled: true,
      url: 'http://radarr:7878',
      secret: 'radarr-key',
    });
    expect(s.connectors.qbittorrent).toMatchObject({ username: 'admin', secret: 'pw' });
    expect(s.connectors.kuma).toMatchObject({ enabled: true, statusPage: 'public' });
    expect(s.connectors.sonarr.enabled).toBe(false);
    expect(s.scan.intervalMinutes).toBe(30);
    expect(s.orphans.keepTag).toBe('');
    expect(s.webhookToken).toBe('a'.repeat(24));
    expect(s.seedRules).toHaveLength(2);

    // Second start: nothing re-imported (an admin change survives), names reported without values.
    store.updateSection('scan', { intervalMinutes: '90' }, 'admin');
    const again = importLegacyEnv(store, env, log);
    expect(again.imported).toBe(false);
    expect(store.get().scan.intervalMinutes).toBe(90);
    expect(again.ignored).toContain('RADARR_API_KEY');
    expect(again.ignored).not.toContain('PORT');
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('radarr-key');
  });

  it('imports nothing when a value is invalid', () => {
    const store = newStore();
    expect(() => importLegacyEnv(store, { SEERR_URL: 'http://seerr:5055' }, quiet)).toThrow(
      /Clé API/,
    );
    expect(store.isImported()).toBe(false);
    expect(() => readLegacyEnv({ SEED_RULES: 'c411' })).toThrow(SettingsError);
  });
});

describe('administration', () => {
  const ORIGIN = { host: 'nasboard.test', origin: 'http://nasboard.test' };
  let app: FastifyInstance;
  let admin: string;
  let viewer: string;

  async function start(env: Record<string, string> = {}) {
    app = await buildApp({
      config: loadConfig({ LOG_LEVEL: 'fatal', DB_PATH: ':memory:' }),
      env,
      db: openDb(':memory:'),
      startPolling: false,
    });
    cleanup = () => app.close();
    const { users, sessions } = app.nasboard;
    admin = `nasboard_session=${sessions.create((await users.create('admin', 'correct-horse-battery', 'admin')).id, {})}`;
    viewer = `nasboard_session=${sessions.create((await users.create('lecteur', 'another-long-secret', 'viewer')).id, {})}`;
  }
  const as = (cookie: string, opts: InjectOptions) =>
    app.inject({ ...opts, headers: { ...ORIGIN, cookie, ...opts.headers } });
  const form = (data: Record<string, string>) => ({
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams(data).toString(),
  });

  it('is for admins only, and old URLs redirect', async () => {
    await start();
    for (const url of [
      '/admin/general',
      '/admin/connectors',
      '/admin/orphans',
      '/admin/journal',
      '/admin/users',
      '/admin/apps',
    ]) {
      expect((await as(viewer, { url })).statusCode, url).toBe(403);
      expect((await as(admin, { url })).statusCode, url).toBe(200);
    }
    expect(
      (await as(viewer, { method: 'POST', url: '/admin/settings/scan', ...form({}) })).statusCode,
    ).toBe(403);
    expect((await as(admin, { url: '/admin' })).headers.location).toBe('/admin/general');
    expect((await as(admin, { url: '/users' })).headers.location).toBe('/admin/users');
    expect((await as(admin, { url: '/apps' })).headers.location).toBe('/admin/apps');
    expect((await as(admin, { url: '/' })).body).toContain('href="/admin"');
    expect((await as(viewer, { url: '/' })).body).not.toContain('href="/admin"');
  });

  it('never sends a secret back to the browser', async () => {
    await start({
      RADARR_URL: 'http://radarr:7878',
      RADARR_API_KEY: 'super-secret-radarr-key',
      WEBHOOK_TOKEN: 'webhook-token-0123456789',
    });
    for (const url of ['/admin/general', '/admin/connectors', '/admin/journal']) {
      const body = (await as(admin, { url })).body;
      expect(body).not.toContain('super-secret-radarr-key');
      expect(body).not.toContain('webhook-token-0123456789');
    }
    const page = (await as(admin, { url: '/admin/connectors' })).body;
    expect(page).toContain('http://radarr:7878');
    expect(page).toContain('enregistré');
  });

  it('applies connector changes at once and tests a connector without saving it', async () => {
    await start();
    const ctx = app.nasboard;
    expect(ctx.registry.all).toHaveLength(0);
    mockFetch({
      'GET /api/v3/system/status': () => json({ version: '5.2.0' }),
      'GET /api/v3/health': () => json([]),
      'GET /api/v3/movie': () => json([]),
      'GET /api/v3/queue': () => json({ records: [], totalRecords: 0 }),
      'GET /api/v3/diskspace': () => json([]),
    });

    const tested = await as(admin, {
      method: 'POST',
      url: '/admin/connectors/radarr/test',
      ...form({ url: 'http://radarr:7878', secret: 'typed-key-123' }),
    });
    expect(tested.statusCode).toBe(200);
    expect(tested.body).toContain('En ligne');
    expect(tested.body).not.toContain('typed-key-123');
    expect(tested.body).not.toContain('radarr:7878');
    expect(ctx.registry.all).toHaveLength(0);

    const missing = await as(admin, {
      method: 'POST',
      url: '/admin/connectors/radarr/test',
      ...form({ url: 'http://radarr:7878' }),
    });
    expect(missing.body).toContain('Clé API requise');

    const saved = await as(admin, {
      method: 'POST',
      url: '/admin/connectors/radarr',
      ...form({ enabled: '1', url: 'http://radarr:7878', secret: 'typed-key-123' }),
    });
    expect(saved.headers.location).toBe('/admin/connectors?ok=saved');
    expect(ctx.registry.mediaManagers.map((m) => m.id)).toEqual(['radarr']);
    expect(ctx.registry.all.map((s) => s.id)).toEqual(['radarr']);

    const journal = (await as(admin, { url: '/admin/journal' })).body;
    expect(journal).toContain('connecteur modifié');
    expect(journal).not.toContain('typed-key-123');

    await as(admin, {
      method: 'POST',
      url: '/admin/connectors/radarr',
      ...form({ url: 'http://radarr:7878' }),
    });
    expect(ctx.registry.all).toHaveLength(0);
  });

  it('applies the other settings at once', async () => {
    await start();
    const ctx = app.nasboard;
    const bad = await as(admin, {
      method: 'POST',
      url: '/admin/settings/general',
      ...form({ pathMappings: '/oops' }),
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('distant=local');

    await as(admin, {
      method: 'POST',
      url: '/admin/settings/retention',
      ...form({ trashDays: '0', backupKeepDays: '3' }),
    });
    expect(ctx.remover.trashDays).toBe(0);

    await as(admin, {
      method: 'POST',
      url: '/admin/settings/scan',
      ...form({ intervalMinutes: '15', mediaDirs: 'films, series', torrentDirs: 'torrents' }),
    });
    expect(ctx.fileIndex.rootsOf('media')).toEqual([
      join(ctx.fileIndex.dataRoot, 'films'),
      join(ctx.fileIndex.dataRoot, 'series'),
    ]);

    const webhook = await app.inject({ method: 'POST', url: '/webhooks/radarr', payload: {} });
    expect(webhook.statusCode).toBe(503);
    await as(admin, { method: 'POST', url: '/admin/webhook', ...form({ token: 'b'.repeat(32) }) });
    const accepted = await app.inject({
      method: 'POST',
      url: `/webhooks/radarr?token=${'b'.repeat(32)}`,
      payload: { eventType: 'Test' },
    });
    expect(accepted.statusCode).toBe(200);

    await as(admin, {
      method: 'POST',
      url: '/admin/settings/orphans',
      ...form({ keepTag: 'garder' }),
    });
    await as(admin, {
      method: 'POST',
      url: '/admin/seed-rules',
      ...form({ match: 'c411', days: '3' }),
    });
    expect(ctx.settings.get().orphans.keepTag).toBe('garder');
    expect(ctx.settings.get().seedRules).toEqual([{ match: 'c411', days: 3, ratio: undefined }]);
    const rules = (await as(admin, { url: '/admin/orphans' })).body;
    expect(rules).toContain('value="c411"');
    expect(rules).toContain('value="garder"');
  });
});
