import { link, mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  MediaManager,
  ReferencedFile,
  Torrent,
  TorrentClient,
  TorrentFile,
} from '../src/connectors/types.js';
import { type Db, openDb } from '../src/db/index.js';
import { FileIndex } from '../src/index/file-index.js';
import { computeOrphans, type OrphanReport, type TorrentInput } from '../src/orphans/compute.js';
import { OrphanService } from '../src/orphans/service.js';
import type { Registry } from '../src/services/registry.js';

let root: string;
let db: Db;
let index: FileIndex;

const p = (rel: string) => join(root, rel);

async function file(rel: string, content: string): Promise<void> {
  await mkdir(dirname(p(rel)), { recursive: true });
  await writeFile(p(rel), content);
}
async function hardlink(from: string, to: string): Promise<void> {
  await mkdir(dirname(p(to)), { recursive: true });
  await link(p(from), p(to));
}

function torrent(hash: string, name: string, rels: string[], extra: Partial<Torrent> = {}) {
  const t: Torrent = {
    hash,
    name,
    state: 'seeding',
    rawState: 'stalledUP',
    savePath: p('torrents'),
    contentPath: p(rels[0] ?? ''),
    size: 0,
    progress: 1,
    ratio: 1.5,
    seedingTimeSeconds: 86_400 * 30,
    addedOn: '2026-01-01T00:00:00.000Z',
    category: 'movies',
    tags: [],
    tracker: 'https://tracker.example/announce',
    ...extra,
  };
  const files: TorrentFile[] = rels.map((r) => ({ path: p(r), size: 0, progress: t.progress }));
  return { torrent: t, files } satisfies TorrentInput;
}

const ref = (rel: string, service: 'radarr' | 'sonarr' = 'radarr') => ({
  path: p(rel),
  service,
  itemTitle: rel,
});

/**
 * A realistic tree, with real hardlinks:
 * - Apex: imported by hardlink, torrent + cross-seed copy in lnk, both linked;
 * - Blade: upgraded; the old 720p torrent stays alone, the 1080p one is linked;
 * - Dune: orphan torrent cross-seeded twice (deleting one frees nothing);
 * - Echo: media file left without torrent nor *arr reference (media orphan);
 * - Fargo: media file not in Radarr but still the data of a seeding torrent (protected);
 * - a subtitle next to a referenced episode, an old video next to a referenced movie;
 * - a game folder in torrents that no torrent owns (stray).
 */
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'nasboard-orphans-'));
  db = openDb(':memory:');
  index = new FileIndex(db, {
    dataRoot: root,
    mediaDirs: ['media'],
    torrentDirs: ['torrents', 'lnk'],
  });

  await file('torrents/movies/Apex/Apex.mkv', 'apex-data');
  await hardlink('torrents/movies/Apex/Apex.mkv', 'media/movies/Apex (2026)/Apex.mkv');
  await hardlink('torrents/movies/Apex/Apex.mkv', 'lnk/C411/Apex.mkv--aa');
  await file('media/movies/Apex (2026)/Apex.old.mkv', 'previous-version');

  await file('torrents/movies/Blade.720p/Blade.720p.mkv', 'blade-720');
  await file('torrents/movies/Blade.1080p/Blade.1080p.mkv', 'blade-1080');
  await hardlink('torrents/movies/Blade.1080p/Blade.1080p.mkv', 'media/movies/Blade/Blade.mkv');

  await file('torrents/movies/Dune/Dune.mkv', 'dune-data');
  await hardlink('torrents/movies/Dune/Dune.mkv', 'lnk/C411/Dune.mkv--dd');

  await file('media/movies/Echo (1999)/Echo.mkv', 'echo');

  await file('torrents/movies/Fargo/Fargo.mkv', 'fargo-data');
  await hardlink('torrents/movies/Fargo/Fargo.mkv', 'media/movies/Fargo/Fargo.mkv');

  await file('torrents/tv/Show.S01E01.mkv', 'episode');
  await hardlink('torrents/tv/Show.S01E01.mkv', 'media/tv/Show/Season 1/Show.S01E01.mkv');
  await file('media/tv/Show/Season 1/Show.S01E01.fr.srt', 'subs');

  await file('torrents/game/Some Game/setup.bin', 'game-installer');
  await file('torrents/game/Some Game/data.bin', 'more');

  await index.scanAll('test');
});

afterEach(async () => {
  db.close();
  await rm(root, { recursive: true, force: true });
});

const referenced = () => [
  ref('media/movies/Apex (2026)/Apex.mkv'),
  ref('media/movies/Blade/Blade.mkv'),
  ref('media/tv/Show/Season 1/Show.S01E01.mkv', 'sonarr'),
];

function baseTorrents(): TorrentInput[] {
  return [
    torrent('aa', 'Apex', ['torrents/movies/Apex/Apex.mkv']),
    torrent('aa2', 'Apex cross-seed', ['lnk/C411/Apex.mkv--aa'], { category: 'movies.cross' }),
    torrent('b7', 'Blade 720p', ['torrents/movies/Blade.720p/Blade.720p.mkv'], { size: 9 }),
    torrent('b10', 'Blade 1080p', ['torrents/movies/Blade.1080p/Blade.1080p.mkv']),
    torrent('dd', 'Dune', ['torrents/movies/Dune/Dune.mkv'], { size: 9 }),
    torrent('dd2', 'Dune cross-seed', ['lnk/C411/Dune.mkv--dd'], { category: 'movies.cross' }),
    torrent('ff', 'Fargo', ['torrents/movies/Fargo/Fargo.mkv']),
    torrent('s1', 'Show S01E01', ['torrents/tv/Show.S01E01.mkv'], { category: 'tv' }),
  ];
}

function compute(torrents = baseTorrents(), pending: string[] = []): OrphanReport {
  return computeOrphans({
    index,
    referenced: referenced(),
    torrents,
    pendingDownloadIds: new Set(pending),
    managedCategories: ['movies', 'tv'],
  });
}

const statusOf = (r: OrphanReport, hash: string) => r.torrents.find((t) => t.hash === hash);

describe('computeOrphans', () => {
  it('links torrents to referenced files by inode, cross-seed copies included', () => {
    const r = compute();
    expect(statusOf(r, 'aa')?.status).toBe('linked');
    expect(statusOf(r, 'aa2')?.status).toBe('linked'); // lnk copy shares the media inode
    expect(statusOf(r, 'b10')?.status).toBe('linked');
    expect(statusOf(r, 's1')?.status).toBe('linked');
  });

  it('flags the torrent left behind by an upgrade, with the space it frees', () => {
    const blade = statusOf(compute(), 'b7');
    expect(blade).toMatchObject({ status: 'orphan', managed: true, sharedWith: [] });
    expect(blade?.freeableBytes).toBe('blade-720'.length);
  });

  it('reports cross-seeded orphans as freeing nothing on their own', () => {
    const r = compute();
    expect(statusOf(r, 'dd')).toMatchObject({
      status: 'orphan',
      freeableBytes: 0,
      sharedWith: ['dd2'],
    });
    expect(statusOf(r, 'dd2')).toMatchObject({
      status: 'orphan',
      freeableBytes: 0,
      sharedWith: ['dd'],
    });
  });

  it('never calls a media file orphan while a torrent still holds its data', () => {
    const r = compute();
    expect(r.protectedMedia).toEqual([
      { path: p('media/movies/Fargo/Fargo.mkv'), size: 'fargo-data'.length, torrents: ['ff'] },
    ]);
    expect(statusOf(r, 'ff')).toMatchObject({
      status: 'orphan',
      freeableBytes: 0, // the media link keeps the data
      linkedToUnreferencedMedia: true,
    });
  });

  it('lists media orphans: unreferenced, no torrent link; subtitles stay attached', () => {
    const r = compute();
    expect(r.mediaOrphans.map((m) => m.path).sort()).toEqual([
      p('media/movies/Apex (2026)/Apex.old.mkv'),
      p('media/movies/Echo (1999)/Echo.mkv'),
    ]);
    expect(r.mediaOrphans.every((m) => !m.hasOtherLinks)).toBe(true);
  });

  it('groups torrent-area files owned by no torrent', () => {
    const r = compute();
    expect(r.strayFiles).toEqual([
      {
        path: p('torrents/game/Some Game'),
        files: 2,
        size: 'game-installer'.length + 'more'.length,
        paths: [p('torrents/game/Some Game/data.bin'), p('torrents/game/Some Game/setup.bin')],
      },
    ]);
  });

  it('keeps downloading and queued torrents out of the orphans', () => {
    const torrents = [
      ...baseTorrents(),
      torrent('h1', 'Half done', ['torrents/movies/Half.mkv'], { progress: 0.5 }),
    ];
    const r = compute(torrents, ['b7']);
    expect(statusOf(r, 'h1')).toMatchObject({ status: 'pending', unknownFiles: 1 });
    expect(statusOf(r, 'b7')?.status).toBe('pending');
    expect(r.summary.pendingTorrents).toBe(2);
  });

  it('still reports torrents outside the *arr categories, flagged as unmanaged', () => {
    const torrents = [
      ...baseTorrents(),
      torrent('g1', 'Some Game', ['torrents/game/Some Game/setup.bin'], { category: 'game' }),
    ];
    const r = compute(torrents);
    expect(statusOf(r, 'g1')).toMatchObject({ status: 'orphan', managed: false });
    expect(r.summary.unmanagedOrphans).toBe(1);
    // Its file now belongs to a torrent: only data.bin is left as stray.
    expect(r.strayFiles[0]).toMatchObject({ files: 1 });
  });

  it('follows the index: once the old media link is gone the torrent frees its data', async () => {
    await unlink(p('media/movies/Fargo/Fargo.mkv'));
    await index.scanAll('test');
    const r = compute();
    expect(r.protectedMedia).toEqual([]);
    expect(statusOf(r, 'ff')).toMatchObject({
      status: 'orphan',
      freeableBytes: 'fargo-data'.length,
      linkedToUnreferencedMedia: false,
    });
  });

  it('sums the totals', () => {
    const s = compute().summary;
    expect(s).toMatchObject({
      mediaOrphans: 2,
      protectedMedia: 1,
      torrentOrphans: 4, // b7, dd, dd2, ff
      torrentFreeableBytes: 'blade-720'.length,
      strayFiles: 2,
      unmanagedOrphans: 0,
    });
  });
});

// --- OrphanService: sources and safeguards ---------------------------------------------------

function manager(id: 'radarr' | 'sonarr', files: () => Promise<ReferencedFile[]>): MediaManager {
  return {
    id,
    name: id,
    check: async () => ({ id, name: id, online: true, checkedAt: '', health: 'ok', metrics: [] }),
    health: async () => [],
    listReferencedFiles: files,
    queue: async () => [],
    history: async () => [],
    downloadCategories: async () => (id === 'radarr' ? ['movies'] : ['tv']),
  } as unknown as MediaManager;
}

function refFiles(rels: string[]): ReferencedFile[] {
  return rels.map((r, i) => ({ path: p(r), size: 1, itemId: i, itemTitle: r }));
}

function client(list = baseTorrents()): TorrentClient {
  return {
    id: 'qbittorrent',
    listTorrents: async () => list.map((t) => t.torrent),
    listFiles: async (hash: string) => list.find((t) => t.torrent.hash === hash)?.files ?? [],
  } as unknown as TorrentClient;
}

function service(mediaManagers: MediaManager[], torrentClient?: TorrentClient) {
  const registry = { mediaManagers, torrentClient, all: [], mapPath: (x: string) => x } as Registry;
  const silent = { info() {}, warn() {}, error() {} };
  return new OrphanService(db, registry, index, silent);
}

const radarrOk = () =>
  manager('radarr', async () =>
    refFiles(['media/movies/Apex (2026)/Apex.mkv', 'media/movies/Blade/Blade.mkv']),
  );
const sonarrOk = () =>
  manager('sonarr', async () => refFiles(['media/tv/Show/Season 1/Show.S01E01.mkv']));

describe('OrphanService', () => {
  it('computes from the connectors and stores only the latest full report', async () => {
    const svc = service([radarrOk(), sonarrOk()], client());
    const first = await svc.request('test');
    expect(first?.error).toBeUndefined();
    expect(first?.summary?.torrentOrphans).toBe(4);
    await svc.request('again');

    const { report, lastRun } = svc.latest();
    expect(lastRun?.reason).toBe('again');
    expect(report?.sources).toMatchObject({ referencedFiles: 3, torrents: 8 });
    expect(report?.sources.managedCategories?.sort()).toEqual(['movies', 'tv']);
    const stored = db
      .prepare('SELECT count(*) AS runs, count(report) AS reports FROM orphan_reports')
      .get();
    expect(stored).toEqual({ runs: 2, reports: 1 });
  });

  it('keeps the previous report when a source fails', async () => {
    const svc = service([radarrOk(), sonarrOk()], client());
    await svc.request('ok');
    const broken = service(
      [
        radarrOk(),
        manager('sonarr', async () => {
          throw new Error('sonarr: /api/v3/episodefile: HTTP 500');
        }),
      ],
      client(),
    );
    const run = await broken.request('broken');
    expect(run?.error).toContain('HTTP 500');
    expect(broken.latest().report?.summary.torrentOrphans).toBe(4);
    expect(broken.latest().lastRun?.error).toContain('HTTP 500');
  });

  it('refuses an empty library next to a populated media area', async () => {
    const run = await service([radarrOk(), manager('sonarr', async () => [])], client()).request(
      'test',
    );
    expect(run?.error).toContain('sonarr ne référence aucun fichier');
  });

  it('refuses a torrent client that lists nothing next to populated torrent folders', async () => {
    const run = await service([radarrOk(), sonarrOk()], client([])).request('test');
    expect(run?.error).toContain('ne liste aucun torrent');
  });

  it('says nothing about torrent files when no torrent client is configured', async () => {
    const run = await service([radarrOk(), sonarrOk()]).request('test');
    expect(run?.error).toBeUndefined();
    const { report } = service([radarrOk(), sonarrOk()]).latest();
    expect(report?.strayFiles).toEqual([]);
    expect(report?.summary.strayFiles).toBe(0);
  });

  it('refuses when the *arr paths do not match the index (path mapping)', async () => {
    const wrong = manager('radarr', async () =>
      ['/movies/Apex/Apex.mkv', '/movies/Blade/Blade.mkv'].map((path, i) => ({
        path,
        size: 1,
        itemId: i,
        itemTitle: path,
      })),
    );
    const run = await service([wrong, sonarrOk()], client()).request('test');
    expect(run?.error).toContain('correspondances de chemins');
  });

  it('refuses before the first successful full scan', async () => {
    const fresh = openDb(':memory:');
    const emptyIndex = new FileIndex(fresh, {
      dataRoot: root,
      mediaDirs: ['media'],
      torrentDirs: ['torrents', 'lnk'],
    });
    const registry = {
      mediaManagers: [radarrOk()],
      all: [],
      mapPath: (x: string) => x,
    } as Registry;
    const silent = { info() {}, warn() {}, error() {} };
    const run = await new OrphanService(fresh, registry, emptyIndex, silent).request('test');
    expect(run?.error).toContain('scan complet');
    fresh.close();
  });

  it('merges requests made while a computation is waiting', async () => {
    let calls = 0;
    const counting = manager('radarr', async () => {
      calls++;
      return refFiles(['media/movies/Apex (2026)/Apex.mkv', 'media/movies/Blade/Blade.mkv']);
    });
    const svc = service([counting, sonarrOk()], client());
    await Promise.all([svc.request('a'), svc.request('b'), svc.request('c')]);
    expect(calls).toBe(1);
  });
});
