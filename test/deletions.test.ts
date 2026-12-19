import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type {
  MediaManager,
  ReferencedFile,
  Torrent,
  TorrentClient,
  TorrentFile,
} from '../src/connectors/types.js';
import { openDb } from '../src/db/index.js';
import { freedBytes } from '../src/deletions/plan.js';
import { FileRemover } from '../src/deletions/trash.js';
import { TRASH_DIR_NAME } from '../src/index/file-index.js';
import type { Registry } from '../src/services/registry.js';

let root: string;
let app: FastifyInstance;
let admin: string;
let viewer: string;
let referenced: string[];
let torrents: { torrent: Torrent; files: TorrentFile[] }[];
let deleteCalls: { hashes: string[]; deleteFiles: boolean }[];

const p = (rel: string) => join(root, rel);
const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );
const H = (c: string) => c.repeat(40);

async function file(rel: string, content: string): Promise<void> {
  await mkdir(dirname(p(rel)), { recursive: true });
  await writeFile(p(rel), content);
}
async function hardlink(from: string, to: string): Promise<void> {
  await mkdir(dirname(p(to)), { recursive: true });
  await link(p(from), p(to));
}

function torrent(hash: string, name: string, rels: string[], category = 'movies') {
  return {
    torrent: {
      hash,
      name,
      state: 'seeding',
      rawState: 'stalledUP',
      savePath: p('torrents'),
      contentPath: p(rels[0] as string),
      size: 10,
      progress: 1,
      ratio: 2,
      seedingTimeSeconds: 1000,
      addedOn: '2026-01-01T00:00:00.000Z',
      category,
      tags: [],
      tracker: '',
    } satisfies Torrent,
    files: rels.map((r) => ({ path: p(r), size: 1, progress: 1 })),
  };
}

function manager(id: 'radarr' | 'sonarr'): MediaManager {
  return {
    id,
    name: id,
    status: async () => ({}),
    listReferencedFiles: async (): Promise<ReferencedFile[]> =>
      referenced
        .filter((r) => (id === 'radarr' ? r.includes('/movies/') : r.includes('/tv/')))
        .map((r, i) => ({ path: p(r), size: 1, itemId: i, itemTitle: r })),
    queue: async () => [],
    history: async () => [],
    downloadCategories: async () => [id === 'radarr' ? 'movies' : 'tv'],
  } as unknown as MediaManager;
}

/** Behaves like qBittorrent: deleting "with data" unlinks the torrent's own files. */
const client = {
  id: 'qbittorrent',
  name: 'qBittorrent',
  status: async () => ({}),
  listTorrents: async () => torrents.map((t) => t.torrent),
  listFiles: async (hash: string) => torrents.find((t) => t.torrent.hash === hash)?.files ?? [],
  deleteTorrents: async (hashes: string[], deleteFiles: boolean) => {
    deleteCalls.push({ hashes, deleteFiles });
    for (const h of hashes) {
      const t = torrents.find((x) => x.torrent.hash === h);
      if (deleteFiles) for (const f of t?.files ?? []) await rm(f.path, { force: true });
    }
    torrents = torrents.filter((t) => !hashes.includes(t.torrent.hash));
  },
} as unknown as TorrentClient;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'nasboard-del-'));
  deleteCalls = [];
  // Apex: linked. Blade 720p: left behind by an upgrade. Dune: orphan + cross-seed copy.
  // Echo: media orphan. A game folder no torrent owns.
  await file('torrents/movies/Apex/Apex.mkv', 'apex-data');
  await hardlink('torrents/movies/Apex/Apex.mkv', 'media/movies/Apex (2026)/Apex.mkv');
  await file('torrents/movies/Blade.720p/Blade.720p.mkv', 'blade-720');
  await file('torrents/movies/Dune/Dune.mkv', 'dune-data');
  await hardlink('torrents/movies/Dune/Dune.mkv', 'lnk/C411/Dune.mkv--dd');
  await file('media/movies/Echo (1999)/Echo.mkv', 'echo');
  await file('media/tv/Show/Season 1/Show.S01E01.mkv', 'ep');
  await file('torrents/game/Some Game/setup.bin', 'game-installer');
  await file('torrents/game/Some Game/sub/data.bin', 'more');
  await file('torrents/game/keep.txt', 'keep'); // keeps torrents/game itself non-empty
  referenced = ['media/movies/Apex (2026)/Apex.mkv', 'media/tv/Show/Season 1/Show.S01E01.mkv'];
  torrents = [
    torrent(H('a'), 'Apex', ['torrents/movies/Apex/Apex.mkv']),
    torrent(H('b'), 'Blade 720p', ['torrents/movies/Blade.720p/Blade.720p.mkv']),
    torrent(H('d'), 'Dune', ['torrents/movies/Dune/Dune.mkv']),
    torrent(H('e'), 'Dune cross-seed', ['lnk/C411/Dune.mkv--dd'], 'movies.cross'),
    torrent(H('f'), 'keep', ['torrents/game/keep.txt'], 'game'),
  ];
  const registry = {
    mediaManagers: [manager('radarr'), manager('sonarr')],
    torrentClient: client,
    all: [],
    mapPath: (x: string) => x,
  } as Registry;
  app = await buildApp({
    config: loadConfig({ LOG_LEVEL: 'fatal', DATA_ROOT: root }),
    db: openDb(':memory:'),
    registry,
    startPolling: false,
    deletionSettleMs: 50,
  });
  const { users, sessions } = app.nasboard;
  admin = `nasboard_session=${sessions.create((await users.create('admin', 'correct-horse-battery', 'admin')).id, {})}`;
  viewer = `nasboard_session=${sessions.create((await users.create('lecteur', 'another-long-secret', 'viewer')).id, {})}`;
  await app.nasboard.fileIndex.scanAll('test');
  await app.nasboard.orphans.request('test');
});

afterEach(async () => {
  await app.close();
  await chmod(root, 0o755).catch(() => {});
  await rm(root, { recursive: true, force: true });
});

const as = (cookie: string, opts: InjectOptions) =>
  app.inject({
    ...opts,
    headers: { host: 'nasboard.test', origin: 'http://nasboard.test', cookie, ...opts.headers },
  });
const form = (data: [string, string][]) => ({
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  payload: new URLSearchParams(data).toString(),
});

async function prepare(items: string[], cookie = admin) {
  const res = await as(cookie, {
    method: 'POST',
    url: '/deletions/preview',
    ...form(items.map((i) => ['item', i])),
  });
  return { res, planId: res.headers.location?.split('/').pop() as string };
}

async function execute(planId: string, extra: [string, string][] = []) {
  return as(admin, {
    method: 'POST',
    url: `/deletions/plan/${planId}/execute`,
    ...form([['confirm', 'SUPPRIMER'], ...extra]),
  });
}

describe('deletion preview', () => {
  it('counts freed space over hardlinks across the whole selection', () => {
    const idx = app.nasboard.fileIndex;
    expect(freedBytes(idx, [p('torrents/movies/Dune/Dune.mkv')])).toBe(0); // cross-seed twin
    expect(freedBytes(idx, [p('torrents/movies/Dune/Dune.mkv'), p('lnk/C411/Dune.mkv--dd')])).toBe(
      'dune-data'.length,
    );
    expect(freedBytes(idx, [p('torrents/movies/Apex/Apex.mkv')])).toBe(0); // media keeps it
  });

  it('shows items, warnings and both torrent modes before anything happens', async () => {
    const { res, planId } = await prepare([
      `torrent:${H('b')}`,
      `torrent:${H('d')}`,
      `media:${p('media/movies/Echo (1999)/Echo.mkv')}`,
      `stray:${p('torrents/game/Some Game')}`,
    ]);
    expect(res.statusCode).toBe(303);
    const page = (await as(admin, { url: `/deletions/plan/${planId}` })).body;
    expect(page).toContain('Blade 720p');
    expect(page).toContain('Dune cross-seed (cross-seed)'); // twin not selected
    expect(page).toContain('tapez SUPPRIMER');
    expect(page).toContain('corbeille');
    // with data: Blade + Echo + game files; Dune frees nothing while its twin stays
    const withData = 'blade-720'.length + 'echo'.length + 'game-installer'.length + 'more'.length;
    expect(page).toContain(`${withData} o`);
    expect(deleteCalls).toHaveLength(0);
    expect(await exists(p('media/movies/Echo (1999)/Echo.mkv'))).toBe(true);
  });

  it('drops a forged selection of linked torrents or referenced files', async () => {
    const { res } = await prepare([
      `torrent:${H('a')}`, // linked to Apex
      `media:${p('media/movies/Apex (2026)/Apex.mkv')}`, // referenced
      `media:/etc/passwd`,
      `stray:${p('media')}`,
    ]);
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('Aucun des éléments choisis n&#39;est encore orphelin');
  });

  it('is admin only', async () => {
    const { res } = await prepare([`torrent:${H('b')}`], viewer);
    expect(res.statusCode).toBe(403);
    const { planId } = await prepare([`torrent:${H('b')}`]);
    expect((await as(viewer, { url: `/deletions/plan/${planId}` })).statusCode).toBe(403);
    expect((await as(viewer, { url: '/deletions' })).statusCode).toBe(403);
  });
});

describe('deletion execution', () => {
  it('needs the typed confirmation, then deletes, trashes, prunes and logs', async () => {
    const { planId } = await prepare([
      `torrent:${H('b')}`,
      `media:${p('media/movies/Echo (1999)/Echo.mkv')}`,
      `stray:${p('torrents/game/Some Game')}`,
    ]);
    const refused = await as(admin, {
      method: 'POST',
      url: `/deletions/plan/${planId}/execute`,
      ...form([['confirm', 'oui']]),
    });
    expect(refused.statusCode).toBe(400);
    expect(deleteCalls).toHaveLength(0);

    const done = await execute(planId);
    expect(done.headers.location).toBe(`/deletions/plan/${planId}`);
    expect(deleteCalls).toEqual([{ hashes: [H('b')], deleteFiles: true }]); // default: with data
    expect(await exists(p('torrents/movies/Blade.720p/Blade.720p.mkv'))).toBe(false);

    // Files went to the trash, with their path kept; emptied item folders are pruned.
    const plan = app.nasboard.deletions.getPlan(planId);
    const batch = plan?.trashBatch as string;
    expect(batch).toMatch(/^\d{8}-\d{6}-[0-9a-f]{8}$/);
    const trashed = join(root, TRASH_DIR_NAME, batch);
    expect(await exists(join(trashed, 'media/movies/Echo (1999)/Echo.mkv'))).toBe(true);
    expect(await exists(join(trashed, 'torrents/game/Some Game/sub/data.bin'))).toBe(true);
    expect(await exists(p('media/movies/Echo (1999)'))).toBe(false);
    expect(await exists(p('torrents/game/Some Game'))).toBe(false);
    expect(await exists(p('torrents/game'))).toBe(true);
    expect(await exists(p('media/movies'))).toBe(true);

    const result = (await as(admin, { url: `/deletions/plan/${planId}` })).body;
    expect(result).toContain('3 élément(s) supprimé(s) sur 3');
    const journal = (await as(admin, { url: '/deletions' })).body;
    expect(journal).toContain('Blade 720p');
    expect(journal).toContain('Restaurer');
    expect(app.nasboard.audit.recent().map((a) => a.action)).toContain('delete');

    // The trash is never indexed.
    await app.nasboard.deletions.idle();
    await app.nasboard.fileIndex.scanAll('test');
    const files = app.nasboard.db.prepare('SELECT path FROM files').all() as { path: string }[];
    expect(files.some((f) => f.path.includes(TRASH_DIR_NAME))).toBe(false);
  });

  it('runs a plan once, for its author, before it expires', async () => {
    const { planId } = await prepare([`torrent:${H('b')}`]);
    await execute(planId);
    const again = await execute(planId);
    expect(again.statusCode).toBe(400);
    expect(again.body).toContain('déjà été exécuté');
    expect(deleteCalls).toHaveLength(1);

    const { planId: old } = await prepare([`torrent:${H('d')}`]);
    app.nasboard.db
      .prepare("UPDATE deletion_plans SET expires_at = '2000-01-01' WHERE id = ?")
      .run(old);
    expect((await execute(old)).body).toContain('expiré');
    expect(deleteCalls).toHaveLength(1);
  });

  it('reports data the torrent client could not delete (permissions)', async () => {
    const { planId } = await prepare([`torrent:${H('b')}`]);
    const original = client.deleteTorrents;
    // Like qBittorrent without write access: the torrent goes, its files stay, no error.
    client.deleteTorrents = async (hashes, deleteFiles) => {
      deleteCalls.push({ hashes, deleteFiles });
      torrents = torrents.filter((t) => !hashes.includes(t.torrent.hash));
    };
    try {
      await execute(planId);
    } finally {
      client.deleteTorrents = original;
    }
    const [result] = app.nasboard.deletions.resultsOf(planId);
    expect(result).toMatchObject({ kind: 'torrent', status: 'failed' });
    expect(result?.message).toContain("n'a pas effacé 1/1 fichier(s)");
  });

  it('keeps the torrent files in torrent-only mode', async () => {
    const { planId } = await prepare([`torrent:${H('b')}`]);
    await execute(planId, [['mode', 'torrent-only']]);
    expect(deleteCalls).toEqual([{ hashes: [H('b')], deleteFiles: false }]);
    expect(await exists(p('torrents/movies/Blade.720p/Blade.720p.mkv'))).toBe(true);
  });

  it('re-checks just before acting: an item that is no longer orphan is skipped', async () => {
    const { planId } = await prepare([
      `torrent:${H('b')}`,
      `media:${p('media/movies/Echo (1999)/Echo.mkv')}`,
    ]);
    // Meanwhile Radarr imports Blade 720p again and references Echo.
    await hardlink('torrents/movies/Blade.720p/Blade.720p.mkv', 'media/movies/Blade/Blade.mkv');
    referenced.push('media/movies/Blade/Blade.mkv', 'media/movies/Echo (1999)/Echo.mkv');
    await execute(planId);
    expect(deleteCalls).toHaveLength(0);
    expect(await exists(p('media/movies/Echo (1999)/Echo.mkv'))).toBe(true);
    const results = app.nasboard.deletions.resultsOf(planId);
    expect(results.map((r) => r.status)).toEqual(['skipped', 'skipped']);
  });

  it('skips everything when the fresh check fails (a service is down)', async () => {
    const { planId } = await prepare([`torrent:${H('b')}`]);
    const radarr = app.nasboard.registry.mediaManagers[0] as MediaManager;
    radarr.listReferencedFiles = async () => {
      throw new Error('radarr: HTTP 503');
    };
    await execute(planId);
    expect(deleteCalls).toHaveLength(0);
    expect(app.nasboard.deletions.resultsOf(planId)[0]?.message).toContain('HTTP 503');
  });

  it('still removes torrents when /data is read-only, but not files', async () => {
    const { planId } = await prepare([
      `torrent:${H('b')}`,
      `media:${p('media/movies/Echo (1999)/Echo.mkv')}`,
    ]);
    const remover = app.nasboard.remover;
    remover.writable = async () => false;
    await execute(planId);
    const results = app.nasboard.deletions.resultsOf(planId);
    expect(results.find((r) => r.kind === 'torrent')?.status).toBe('done');
    expect(results.find((r) => r.kind === 'media')).toMatchObject({
      status: 'failed',
      message: '/data est monté en lecture seule',
    });
    expect(await exists(p('media/movies/Echo (1999)/Echo.mkv'))).toBe(true);
  });

  it('restores a batch to its original place, and purges', async () => {
    const { planId } = await prepare([`media:${p('media/movies/Echo (1999)/Echo.mkv')}`]);
    await execute(planId);
    const batch = app.nasboard.deletions.getPlan(planId)?.trashBatch as string;
    const restored = await as(admin, { method: 'POST', url: `/deletions/trash/${batch}/restore` });
    expect(restored.body).toContain('1 fichier(s) restauré(s)');
    expect(await exists(p('media/movies/Echo (1999)/Echo.mkv'))).toBe(true);
    expect(await exists(join(root, TRASH_DIR_NAME, batch))).toBe(false);

    const { planId: again } = await prepare([`media:${p('media/movies/Echo (1999)/Echo.mkv')}`]);
    await execute(again);
    const b2 = app.nasboard.deletions.getPlan(again)?.trashBatch as string;
    const noConfirm = await as(admin, {
      method: 'POST',
      url: `/deletions/trash/${b2}/purge`,
      ...form([]),
    });
    expect(noConfirm.statusCode).toBe(400);
    await as(admin, {
      method: 'POST',
      url: `/deletions/trash/${b2}/purge`,
      ...form([['confirm', 'yes']]),
    });
    expect(await exists(join(root, TRASH_DIR_NAME, b2))).toBe(false);
    const bad = await as(admin, {
      method: 'POST',
      url: '/deletions/trash/..%2F..%2Fetc/purge',
      ...form([['confirm', 'yes']]),
    });
    expect(bad.body).toContain('lot inconnu');
  });
});

describe('FileRemover', () => {
  const expected = async (path: string) => {
    const st = await lstat(path, { bigint: true });
    return {
      dev: st.dev.toString(),
      ino: st.ino.toString(),
      size: Number(st.size),
      mtimeNs: st.mtimeNs.toString(),
    };
  };

  it('refuses a file changed since the scan, symlinked parents and paths outside the roots', async () => {
    const remover = new FileRemover(root, [p('media'), p('torrents')], 7);
    const echo = p('media/movies/Echo (1999)/Echo.mkv');
    const before = await expected(echo);
    await writeFile(echo, 'echo, rewritten');
    await expect(remover.remove(echo, before, '20261219-000000-aaaaaaaa')).rejects.toThrow(
      'a changé',
    );

    await mkdir(p('elsewhere'), { recursive: true });
    await writeFile(p('elsewhere/x.mkv'), 'x');
    await symlink(p('elsewhere'), p('media/movies/Link'));
    const viaLink = p('media/movies/Link/x.mkv');
    await expect(remover.remove(viaLink, await expected(viaLink), 'b')).rejects.toThrow(
      'lien symbolique',
    );
    await expect(
      remover.remove(p('elsewhere/x.mkv'), await expected(p('elsewhere/x.mkv')), 'b'),
    ).rejects.toThrow('hors des dossiers');
    await expect(remover.remove(p('media'), before, 'b')).rejects.toThrow('hors des dossiers');
    expect(await exists(p('elsewhere/x.mkv'))).toBe(true);
  });

  it('unlinks at once with a 0-day trash and purges expired batches', async () => {
    const now = new FileRemover(root, [p('media')], 0);
    const echo = p('media/movies/Echo (1999)/Echo.mkv');
    expect(await now.remove(echo, await expected(echo), 'x')).toBe('unlink');
    expect(await exists(echo)).toBe(false);

    const week = new FileRemover(root, [p('media'), p('torrents')], 7);
    const ep = p('torrents/game/keep.txt');
    await week.remove(ep, await expected(ep), '20200101-000000-bbbbbbbb');
    const recent = p('torrents/game/Some Game/setup.bin');
    await week.remove(recent, await expected(recent), week.newBatchName('cccccccc'));
    expect(await week.purgeExpired()).toEqual(['20200101-000000-bbbbbbbb']);
    expect((await readdir(week.trashRoot)).length).toBe(1);
  });

  it('detects a read-only DATA_ROOT', async () => {
    const remover = new FileRemover(root, [p('media')], 7);
    expect(await remover.writable()).toBe(true);
    await chmod(root, 0o555);
    expect(await remover.writable()).toBe(false);
  });
});

describe('orphans page selection', () => {
  it('offers checkboxes to admins only, and greys files when /data is read-only', async () => {
    const page = (await as(admin, { url: '/orphans' })).body;
    expect(page).toContain(`value="torrent:${H('b')}"`);
    expect(page).not.toContain(`value="torrent:${H('a')}"`); // linked: not offered
    expect(page).toContain('Préparer la suppression');
    expect((await as(viewer, { url: '/orphans' })).body).not.toContain('name="item"');
    app.nasboard.remover.writable = async () => false;
    const ro = (await as(admin, { url: '/orphans' })).body;
    expect(ro).toContain('lecture seule');
    expect(ro).toMatch(/value="media:[^"]+" disabled/);
  });
});

describe('keep list', () => {
  const keep = (items: string[], cookie = admin, note?: string) =>
    as(cookie, {
      method: 'POST',
      url: '/orphans/keep',
      ...form([
        ...items.map((i): [string, string] => ['item', i]),
        ...(note ? [['note', note] as [string, string]] : []),
      ]),
    });

  it('takes kept orphans out of the lists and out of deletion plans', async () => {
    const echo = p('media/movies/Echo (1999)/Echo.mkv');
    const game = p('torrents/game/Some Game');
    const res = await keep(
      [`torrent:${H('b')}`, `media:${echo}`, `stray:${game}`, `torrent:${H('a')}`],
      admin,
      'archive <perso>',
    );
    expect(res.headers.location).toBe('/orphans?ok=kept&n=3'); // linked Apex ignored

    const { report } = app.nasboard.orphans.latest();
    expect(report?.torrents.find((t) => t.hash === H('b'))).toMatchObject({
      status: 'kept',
      kept: { by: 'list', note: 'archive <perso>' },
    });
    expect(report?.mediaOrphans.map((m) => m.path)).not.toContain(echo);
    expect(report?.strayFiles.map((g) => g.path)).not.toContain(game);
    expect(report?.summary).toMatchObject({ kept: 3, mediaOrphans: 0 });

    const page = (await as(admin, { url: '/orphans?ok=kept&n=3' })).body;
    expect(page).toContain('3 élément(s) gardé(s)');
    expect(page).not.toContain(`name="item" value="torrent:${H('b')}"`);
    expect(page).toContain(`name="unkeep" value="torrent:${H('b')}"`);
    expect(page).toContain('archive &lt;perso>');

    const { res: preview } = await prepare([`torrent:${H('b')}`, `media:${echo}`]);
    expect(preview.statusCode).toBe(400); // nothing left to delete
    expect(app.nasboard.audit.recent(5).map((e) => e.action)).toContain('orphan.keep');
  });

  it('re-checks the keep list just before acting', async () => {
    const { planId } = await prepare([`torrent:${H('b')}`]);
    await keep([`torrent:${H('b')}`]);
    await execute(planId);
    expect(deleteCalls).toHaveLength(0);
    expect(app.nasboard.deletions.resultsOf(planId).map((r) => r.status)).toEqual(['skipped']);
  });

  it('puts an item back with "Ne plus garder"', async () => {
    await keep([`torrent:${H('b')}`]);
    const res = await as(admin, {
      method: 'POST',
      url: '/orphans/unkeep',
      ...form([['unkeep', `torrent:${H('b')}`]]),
    });
    expect(res.headers.location).toBe('/orphans?ok=unkept');
    expect(
      app.nasboard.orphans.latest().report?.torrents.find((t) => t.hash === H('b'))?.status,
    ).toBe('orphan');
    const again = await as(admin, {
      method: 'POST',
      url: '/orphans/unkeep',
      ...form([['unkeep', `torrent:${H('b')}`]]),
    });
    expect(again.statusCode).toBe(404);
  });

  it('keeps torrents tagged "keep" in qBittorrent, case-insensitively', async () => {
    (torrents[1] as (typeof torrents)[number]).torrent.tags = ['KEEP'];
    await app.nasboard.orphans.request('test');
    const blade = app.nasboard.orphans.latest().report?.torrents.find((t) => t.hash === H('b'));
    expect(blade).toMatchObject({ status: 'kept', kept: { by: 'tag' } });
    const page = (await as(admin, { url: '/orphans' })).body;
    expect(page).toContain('tag qBittorrent');
    expect(page).not.toContain(`name="unkeep" value="torrent:${H('b')}"`);
  });

  it('is admin only', async () => {
    expect((await keep([`torrent:${H('b')}`], viewer)).statusCode).toBe(403);
    const res = await as(viewer, {
      method: 'POST',
      url: '/orphans/unkeep',
      ...form([['unkeep', `torrent:${H('b')}`]]),
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('orphan exports', () => {
  it('exports each list as CSV, to viewers too', async () => {
    const res = await as(viewer, { url: '/orphans/export.csv?list=torrents' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toMatch(/nasboard-torrents-\d{4}-\d{2}-\d{2}\.csv/);
    const lines = res.body.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toContain('nom,hash,statut');
    expect(res.body).toContain('Blade 720p');
    expect(res.body).not.toContain('Apex'); // linked
    expect((await as(viewer, { url: '/orphans/export.csv?list=media' })).body).toContain(
      'Echo.mkv',
    );
    expect((await as(viewer, { url: '/orphans/export.csv?list=nope' })).statusCode).toBe(404);
  });
});
