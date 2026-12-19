import { chmod, link, mkdir, mkdtemp, rm, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Db, openDb } from '../src/db/index.js';
import { FileIndex } from '../src/index/file-index.js';

let root: string;
let db: Db;
let index: FileIndex;

const p = (rel: string) => join(root, rel);

async function file(rel: string, content = 'x'): Promise<void> {
  await mkdir(join(p(rel), '..'), { recursive: true });
  await writeFile(p(rel), content);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'nasboard-index-'));
  db = openDb(':memory:');
  index = new FileIndex(db, {
    dataRoot: root,
    mediaDirs: ['media'],
    torrentDirs: ['torrents', 'lnk'],
  });

  // A movie imported by hardlink, an orphan media file, a torrent only on the torrent side,
  // and a cross-seed link of the movie torrent.
  await file('torrents/movies/Apex/Apex.mkv', 'apex');
  await mkdir(p('media/movies/Apex (2026)'), { recursive: true });
  await link(p('torrents/movies/Apex/Apex.mkv'), p('media/movies/Apex (2026)/Apex.mkv'));
  await mkdir(p('lnk'), { recursive: true });
  await link(p('torrents/movies/Apex/Apex.mkv'), p('lnk/Apex.mkv--abcd'));
  await file('media/movies/Old (1990)/Old.mkv', 'old');
  await file('torrents/tv/Show.S01E01.mkv', 'ep');
});

afterEach(async () => {
  db.close();
  await chmod(root, 0o755).catch(() => {});
  await rm(root, { recursive: true, force: true });
});

describe('FileIndex', () => {
  it('indexes every regular file with its area, inode and link count', async () => {
    const r = await index.scanAll('test');
    expect(r).toMatchObject({ kind: 'full', seen: 5, added: 5, changed: 0, removed: 0, errors: 0 });

    const movie = index.get(p('media/movies/Apex (2026)/Apex.mkv'));
    expect(movie).toMatchObject({ area: 'media', nlink: 3, size: 4 });
    expect(index.get(p('lnk/Apex.mkv--abcd'))?.area).toBe('torrents');
    expect(index.get(p('media/movies/Old (1990)/Old.mkv'))?.nlink).toBe(1);
    expect(index.linksOf(p('torrents/movies/Apex/Apex.mkv')).map((e) => e.path)).toEqual([
      p('lnk/Apex.mkv--abcd'),
      p('media/movies/Apex (2026)/Apex.mkv'),
      p('torrents/movies/Apex/Apex.mkv'),
    ]);

    const stats = index.stats();
    expect(stats.files).toBe(5);
    expect(stats.byArea.media.files).toBe(2);
    expect(stats.byArea.torrents.files).toBe(3);
    expect(stats.hardlinked).toEqual({ media: 1, torrents: 2, other: 0 });
    expect(stats.lastFullScan?.id).toBe(r.id);
  });

  it('stores inodes as exact strings', async () => {
    await index.scanAll('test');
    const ino = index.get(p('media/movies/Old (1990)/Old.mkv'))?.ino;
    expect(ino).toMatch(/^\d+$/);
  });

  it('writes nothing when nothing changed', async () => {
    await index.scanAll('first');
    const r = await index.scanAll('second');
    expect(r).toMatchObject({ seen: 5, added: 0, changed: 0, removed: 0 });
  });

  it('detects modified, removed and new files', async () => {
    await index.scanAll('first');
    await writeFile(p('torrents/tv/Show.S01E01.mkv'), 'longer content');
    await unlink(p('media/movies/Old (1990)/Old.mkv'));
    await file('media/tv/Show/S01E01.mkv');
    const r = await index.scanAll('second');
    expect(r).toMatchObject({ added: 1, changed: 1, removed: 1 });
    expect(index.get(p('media/movies/Old (1990)/Old.mkv'))).toBeUndefined();
  });

  it('detects an mtime-only change', async () => {
    await index.scanAll('first');
    const old = new Date('2020-01-01T00:00:00Z');
    await utimes(p('torrents/tv/Show.S01E01.mkv'), old, old);
    expect((await index.scanAll('second')).changed).toBe(1);
  });

  it('a targeted rescan updates hardlink siblings outside its scope', async () => {
    await index.scanAll('first');
    // The *arr deletes the movie: only the media folder is rescanned (webhook).
    await rm(p('media/movies/Apex (2026)'), { recursive: true });
    const r = await index.scan([p('media/movies/Apex (2026)')], 'webhook');
    expect(r).toMatchObject({ kind: 'targeted', removed: 1, changed: 2 });
    expect(index.get(p('torrents/movies/Apex/Apex.mkv'))?.nlink).toBe(2);
    expect(index.get(p('lnk/Apex.mkv--abcd'))?.nlink).toBe(2);
    // Files outside the scope and unrelated by inode are untouched.
    expect(index.get(p('media/movies/Old (1990)/Old.mkv'))).toBeDefined();
  });

  it('a targeted rescan picks up a new hardlink and raises the sibling count', async () => {
    await index.scanAll('first');
    await mkdir(p('media/tv/Show/Season 1'), { recursive: true });
    await link(p('torrents/tv/Show.S01E01.mkv'), p('media/tv/Show/Season 1/S01E01.mkv'));
    const r = await index.scan([p('media/tv/Show')], 'webhook');
    expect(r).toMatchObject({ added: 1, changed: 1 });
    expect(index.get(p('torrents/tv/Show.S01E01.mkv'))?.nlink).toBe(2);
  });

  it('accepts files, missing paths, relative paths and nested duplicates as scope', async () => {
    await index.scanAll('first');
    expect(index.normalizeScope(['media/movies', p('media'), '/etc', `${p('media')}/`])).toEqual([
      p('media'),
    ]);
    const single = await index.scan([p('torrents/tv/Show.S01E01.mkv')], 'file');
    expect(single).toMatchObject({ seen: 1, added: 0, removed: 0 });
    const gone = await index.scan([p('does/not/exist')], 'missing');
    expect(gone).toMatchObject({ seen: 0, removed: 0 });
    expect(gone.error).toBeUndefined();
  });

  it('does not follow symlinks', async () => {
    const { symlink } = await import('node:fs/promises');
    await symlink(p('media'), p('torrents/loop'));
    const r = await index.scanAll('test');
    expect(r.seen).toBe(5);
  });

  it('keeps rows of a directory it cannot read', async () => {
    if (process.getuid?.() === 0) return; // root ignores permissions
    await index.scanAll('first');
    await chmod(p('media/movies'), 0o000);
    try {
      const r = await index.scanAll('second');
      expect(r.errors).toBeGreaterThan(0);
      expect(r.removed).toBe(0);
      expect(index.get(p('media/movies/Old (1990)/Old.mkv'))).toBeDefined();
    } finally {
      await chmod(p('media/movies'), 0o755);
    }
  });

  it('refuses a full scan of an empty DATA_ROOT once files were indexed', async () => {
    await index.scanAll('first');
    await rm(root, { recursive: true });
    await mkdir(root);
    const r = await index.scanAll('unmounted');
    expect(r.error).toMatch(/empty/);
    expect(index.stats().files).toBe(5);
  });

  it('records every scan', async () => {
    await index.scanAll('a');
    await index.scan([p('media')], 'b');
    expect(index.recentScans().map((s) => [s.kind, s.reason])).toEqual([
      ['targeted', 'b'],
      ['full', 'a'],
    ]);
  });
});
