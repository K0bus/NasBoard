import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { backupName, DbBackup } from '../src/db/backup.js';
import { openDb } from '../src/db/index.js';
import { diskUsage } from '../src/lib/disk.js';
import { diskPanelProps } from '../src/routes/dashboard.js';

const DAY = 86_400_000;
const tmp = () => mkdtempSync(join(tmpdir(), 'nasboard-backup-'));

let cleanup: (() => Promise<void> | void) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

function fileDb() {
  const dir = tmp();
  const db = openDb(join(dir, 'nasboard.db'));
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('probe', 'kept', 'now')").run();
  cleanup = () => db.close();
  return { db, dir: join(dir, 'backups') };
}

describe('DbBackup', () => {
  it('names backups by UTC date', () => {
    expect(backupName(new Date('2026-12-19T07:05:09.123Z'))).toBe('nasboard-20261219-070509.db');
  });

  it('writes a consistent, readable copy of the live database', async () => {
    const { db, dir } = fileDb();
    const backups = new DbBackup(db, { dir, keepDays: 7 });
    const name = await backups.run(new Date('2026-12-19T10:00:00Z'));
    expect(readdirSync(dir)).toEqual([name]);
    const copy = new DatabaseSync(join(dir, name), { readOnly: true });
    expect(copy.prepare("SELECT value FROM settings WHERE key = 'probe'").get()?.value).toBe(
      'kept',
    );
    copy.close();
    expect(await backups.list()).toMatchObject([{ name, createdAt: '2026-12-19T10:00:00.000Z' }]);
  });

  it('runs only when the latest backup is a day old', async () => {
    const { db, dir } = fileDb();
    const backups = new DbBackup(db, { dir, keepDays: 7 });
    const t0 = new Date('2026-12-19T10:00:00Z');
    expect(await backups.runIfDue(t0)).toBeDefined();
    expect(await backups.runIfDue(new Date(t0.getTime() + DAY - 1000))).toBeUndefined();
    expect(await backups.runIfDue(new Date(t0.getTime() + DAY))).toBeDefined();
    expect(await backups.list()).toHaveLength(2);
  });

  it('removes expired copies, keeps the newest and ignores foreign files', async () => {
    const { db, dir } = fileDb();
    const backups = new DbBackup(db, { dir, keepDays: 3 });
    const now = new Date('2026-12-19T10:00:00Z');
    for (const days of [10, 4, 2]) await backups.run(new Date(now.getTime() - days * DAY));
    writeFileSync(join(dir, 'notes.txt'), 'not a backup');
    await backups.run(now);
    const names = (await backups.list()).map((b) => b.name);
    expect(names).toEqual([backupName(now), backupName(new Date(now.getTime() - 2 * DAY))]);
    expect(readdirSync(dir)).toContain('notes.txt');

    // A long gap still leaves the last copy in place.
    expect(await backups.prune(new Date(now.getTime() + 100 * DAY))).toHaveLength(1);
    expect((await backups.list()).map((b) => b.name)).toEqual([backupName(now)]);
  });

  it('is disabled with keepDays = 0', async () => {
    const { db, dir } = fileDb();
    const backups = new DbBackup(db, { dir, keepDays: 0 });
    expect(backups.enabled).toBe(false);
    expect(await backups.runIfDue()).toBeUndefined();
  });
});

describe('backup config', () => {
  it('defaults next to DB_PATH', () => {
    expect(loadConfig({ DB_PATH: '/config/nasboard.db' }).backupDir).toBe('/config/backups');
    expect(loadConfig({ BACKUP_DIR: '/backups' }).backupDir).toBe('/backups');
  });

  it('is off for in-memory databases', async () => {
    const app = await buildApp({
      config: loadConfig({ LOG_LEVEL: 'warn', DB_PATH: ':memory:' }),
      db: openDb(':memory:'),
      startPolling: false,
    });
    cleanup = () => app.close();
    expect(app.nasboard.backups.enabled).toBe(false);
  });
});

describe('disk panel', () => {
  it('reads the filesystem usage of a path', async () => {
    const d = await diskUsage(tmpdir());
    expect(d.total).toBeGreaterThan(0);
    expect(d.used).toBeLessThanOrEqual(d.total);
    expect(d.free).toBeLessThanOrEqual(d.total);
  });

  it('shows disk usage to everyone and backups to admins only', async () => {
    const root = tmp();
    const app = await buildApp({
      config: loadConfig({
        LOG_LEVEL: 'warn',
        DATA_ROOT: root,
        DB_PATH: join(root, 'db', 'nasboard.db'),
      }),
      db: openDb(join(root, 'db', 'nasboard.db')),
      startPolling: false,
    });
    cleanup = () => app.close();
    const ctx = app.nasboard;
    await ctx.backups.run();

    const admin = await diskPanelProps(ctx, true);
    expect(admin.disk?.total).toBeGreaterThan(0);
    expect(admin.backups).toMatchObject({ enabled: true, keepDays: 14 });
    expect(admin.backups?.files).toHaveLength(1);
    expect((await diskPanelProps(ctx, false)).backups).toBeUndefined();

    const user = await ctx.users.create('admin', 'correct-horse-battery', 'admin');
    const cookie = `nasboard_session=${ctx.sessions.create(user.id, {})}`;
    const html = (await app.inject({ url: '/fragments/disk', headers: { cookie } })).body;
    expect(html).toContain('Espace disque');
    expect(html).toContain('<meter');
    expect(html).toContain('Dernière sauvegarde de la base');
  });

  it('reports an unreadable DATA_ROOT instead of failing', async () => {
    const app = await buildApp({
      config: loadConfig({
        LOG_LEVEL: 'warn',
        DATA_ROOT: '/nonexistent/nasboard-data',
        DB_PATH: ':memory:',
      }),
      db: openDb(':memory:'),
      startPolling: false,
    });
    cleanup = () => app.close();
    const props = await diskPanelProps(app.nasboard, true);
    expect(props.diskError).toBe('ENOENT');
    expect(props.backups).toMatchObject({ enabled: false });
  });
});
