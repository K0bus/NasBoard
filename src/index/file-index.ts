import { lstat, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { mapLimit } from '../connectors/http.js';
import type { Db } from '../db/index.js';

export type Area = 'media' | 'torrents' | 'other';

/** What the index stores for one regular file. dev/ino/mtime are strings: shfs inodes exceed 2^53. */
export interface FileEntry {
  path: string;
  area: Area;
  dev: string;
  ino: string;
  nlink: number;
  size: number;
  mtimeNs: string;
}

export interface ScanResult {
  id: number;
  kind: 'full' | 'targeted';
  reason: string;
  scope: string[];
  startedAt: string;
  durationMs: number;
  seen: number;
  added: number;
  changed: number;
  removed: number;
  errors: number;
  error?: string;
}

export interface IndexStats {
  files: number;
  size: number;
  byArea: Record<Area, { files: number; size: number }>;
  /** Files of the area whose data is shared with another path (nlink > 1). */
  hardlinked: Record<Area, number>;
  lastFullScan?: ScanResult;
  lastScan?: ScanResult;
}

/** Folder of DATA_ROOT where deleted files wait before being purged (never indexed). */
export const TRASH_DIR_NAME = '.nasboard-trash';

export interface FileIndexOptions {
  dataRoot: string;
  mediaDirs: string[];
  torrentDirs: string[];
  /** Parallel lstat calls per directory. */
  statConcurrency?: number;
}

interface Logger {
  warn(obj: object, msg: string): void;
}

const noopLogger: Logger = { warn: () => {} };

/** Rows whose path is `p` or lies under `p/` (range query, uses the primary key index). */
const UNDER = `(path = ? OR (path > ? AND path < ?))`;
function underParams(p: string): [string, string, string] {
  // '/' is 0x2F and '0' is 0x30: every "p/..." path sorts between "p/" and "p0".
  return [p, `${p}/`, `${p}0`];
}

function isUnder(path: string, scope: string): boolean {
  return path === scope || path.startsWith(`${scope}/`);
}

function inodeKey(e: { dev: string; ino: string }): string {
  return `${e.dev}:${e.ino}`;
}

function sameFile(a: FileEntry, b: FileEntry): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.nlink === b.nlink &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.area === b.area
  );
}

/**
 * Index of every regular file under DATA_ROOT, kept in SQLite and refreshed incrementally:
 * a scan walks the requested paths, compares size, mtime, inode and link count with the stored
 * rows, and only writes the differences. No inotify: it is unreliable on shfs/network mounts.
 */
export class FileIndex {
  readonly dataRoot: string;
  private mediaRoots: string[];
  private torrentRoots: string[];
  private readonly concurrency: number;

  constructor(
    private readonly db: Db,
    opts: FileIndexOptions,
    private readonly log: Logger = noopLogger,
  ) {
    this.dataRoot = resolve(opts.dataRoot);
    this.mediaRoots = opts.mediaDirs.map((d) => join(this.dataRoot, d));
    this.torrentRoots = opts.torrentDirs.map((d) => join(this.dataRoot, d));
    this.concurrency = opts.statConcurrency ?? 16;
  }

  /** Changes the media/torrent directories; true when they differ (a full scan reclassifies). */
  setDirs(mediaDirs: string[], torrentDirs: string[]): boolean {
    const media = mediaDirs.map((d) => join(this.dataRoot, d));
    const torrents = torrentDirs.map((d) => join(this.dataRoot, d));
    const same =
      JSON.stringify(media) === JSON.stringify(this.mediaRoots) &&
      JSON.stringify(torrents) === JSON.stringify(this.torrentRoots);
    this.mediaRoots = media;
    this.torrentRoots = torrents;
    return !same;
  }

  areaOf(path: string): Area {
    if (this.mediaRoots.some((r) => isUnder(path, r))) return 'media';
    if (this.torrentRoots.some((r) => isUnder(path, r))) return 'torrents';
    return 'other';
  }

  /** Normalizes requested paths: absolute, inside DATA_ROOT, without nested duplicates. */
  normalizeScope(paths: string[]): string[] {
    const inside = paths
      .map((p) => resolve(this.dataRoot, p).replace(/\/+$/, '') || '/')
      .filter((p) => {
        const ok = isUnder(p, this.dataRoot);
        if (!ok) this.log.warn({ path: p }, 'scan path outside DATA_ROOT ignored');
        return ok;
      })
      .sort();
    const out: string[] = [];
    for (const p of inside) {
      if (!out.some((kept) => isUnder(p, kept))) out.push(p);
    }
    return out;
  }

  scanAll(reason: string): Promise<ScanResult> {
    return this.scan([this.dataRoot], reason, 'full');
  }

  /**
   * Rescans the given paths (files or directories). Rows of other paths that share an inode with
   * a file added, changed or removed here are re-checked too, so a hardlink count stays right on
   * both sides (e.g. deleting a movie lowers the nlink of the torrent file that still seeds it).
   */
  async scan(
    paths: string[],
    reason: string,
    kind: 'full' | 'targeted' = 'targeted',
  ): Promise<ScanResult> {
    const scope = this.normalizeScope(paths);
    const startedAt = new Date();
    const scanId = Number(
      this.db
        .prepare(
          'INSERT INTO scans (kind, reason, scope, started_at) VALUES (?, ?, ?, ?) RETURNING id',
        )
        .get(kind, reason, JSON.stringify(scope), startedAt.toISOString())?.id,
    );
    const result: ScanResult = {
      id: scanId,
      kind,
      reason,
      scope,
      startedAt: startedAt.toISOString(),
      durationMs: 0,
      seen: 0,
      added: 0,
      changed: 0,
      removed: 0,
      errors: 0,
    };

    try {
      if (kind === 'full') await this.assertDataRootReadable();
      const upserts: FileEntry[] = [];
      const deletes: string[] = [];
      const touchedInodes = new Set<string>();

      for (const root of scope) {
        const existing = this.loadUnder(root);
        const { found, failedDirs, errors } = await this.walk(root);
        result.errors += errors;
        result.seen += found.size;

        for (const entry of found.values()) {
          const old = existing.get(entry.path);
          if (!old) {
            result.added++;
            upserts.push(entry);
            touchedInodes.add(inodeKey(entry));
          } else if (!sameFile(old, entry)) {
            result.changed++;
            upserts.push(entry);
            touchedInodes.add(inodeKey(entry));
            touchedInodes.add(inodeKey(old));
          }
        }
        for (const old of existing.values()) {
          if (found.has(old.path)) continue;
          // A directory we could not read is not a deleted directory: keep its rows.
          if (failedDirs.some((d) => isUnder(old.path, d))) continue;
          result.removed++;
          deletes.push(old.path);
          touchedInodes.add(inodeKey(old));
        }
      }

      // Hardlink siblings outside the scanned paths: their link count changed with ours.
      const siblings = await this.recheckSiblings(touchedInodes, scope);
      result.changed += siblings.upserts.length;
      result.removed += siblings.deletes.length;
      result.errors += siblings.errors;
      upserts.push(...siblings.upserts);
      deletes.push(...siblings.deletes);

      this.write(upserts, deletes);
    } catch (err) {
      result.error = err instanceof Error ? err.message : String(err);
    }

    result.durationMs = Date.now() - startedAt.getTime();
    this.db
      .prepare(
        `UPDATE scans SET finished_at = ?, duration_ms = ?, seen = ?, added = ?, changed = ?,
         removed = ?, errors = ?, error = ? WHERE id = ?`,
      )
      .run(
        new Date().toISOString(),
        result.durationMs,
        result.seen,
        result.added,
        result.changed,
        result.removed,
        result.errors,
        result.error ?? null,
        scanId,
      );
    return result;
  }

  /** A full scan of an unmounted or empty volume would wipe the index: refuse it instead. */
  private async assertDataRootReadable(): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(this.dataRoot);
    } catch (err) {
      throw new Error(`DATA_ROOT ${this.dataRoot} is not readable: ${(err as Error).message}`);
    }
    const hasIndexedRows = this.db.prepare('SELECT 1 FROM files LIMIT 1').get() !== undefined;
    if (entries.length === 0 && hasIndexedRows) {
      throw new Error(`DATA_ROOT ${this.dataRoot} is empty (volume not mounted?): scan aborted`);
    }
  }

  private loadUnder(root: string): Map<string, FileEntry> {
    const rows = this.db
      .prepare(`SELECT path, area, dev, ino, nlink, size, mtime_ns FROM files WHERE ${UNDER}`)
      .all(...underParams(root));
    return new Map(rows.map((r) => [String(r.path), rowToEntry(r)]));
  }

  private async statEntry(path: string): Promise<FileEntry | 'missing' | 'dir' | 'not-file'> {
    let st: Awaited<ReturnType<typeof lstat>>;
    try {
      st = await lstat(path, { bigint: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
      throw err;
    }
    if (st.isDirectory()) return 'dir';
    if (!st.isFile()) return 'not-file'; // symlinks, sockets...: not followed, not indexed
    return {
      path,
      area: this.areaOf(path),
      dev: st.dev.toString(),
      ino: st.ino.toString(),
      nlink: Number(st.nlink),
      size: Number(st.size),
      mtimeNs: st.mtimeNs.toString(),
    };
  }

  /** Walks `root` (file or directory) without following symlinks. */
  private async walk(
    root: string,
  ): Promise<{ found: Map<string, FileEntry>; failedDirs: string[]; errors: number }> {
    const found = new Map<string, FileEntry>();
    const failedDirs: string[] = [];
    let errors = 0;

    let rootStat: Awaited<ReturnType<typeof lstat>>;
    try {
      rootStat = await lstat(root, { bigint: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { found, failedDirs, errors };
      this.log.warn({ path: root, err: (err as Error).message }, 'cannot stat scan root');
      return { found, failedDirs: [root], errors: 1 };
    }
    if (rootStat.isFile()) {
      const entry = await this.statEntry(root);
      if (typeof entry === 'object') found.set(root, entry);
      return { found, failedDirs, errors };
    }
    if (!rootStat.isDirectory()) return { found, failedDirs, errors };

    const dirs = [root];
    while (dirs.length > 0) {
      const dir = dirs.pop() as string;
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
        errors++;
        failedDirs.push(dir);
        this.log.warn({ path: dir, err: (err as Error).message }, 'cannot read directory');
        continue;
      }
      // d_type is not reliable on every filesystem: lstat each entry to know what it is.
      await mapLimit(names, this.concurrency, async (name) => {
        // The deletion trash is not library or torrent data.
        if (dir === this.dataRoot && name === TRASH_DIR_NAME) return;
        const path = join(dir, name);
        try {
          const entry = await this.statEntry(path);
          if (typeof entry === 'object') found.set(path, entry);
          else if (entry === 'dir') dirs.push(path);
        } catch (err) {
          errors++;
          this.log.warn({ path, err: (err as Error).message }, 'cannot stat file');
          // Unknown state: treat like an unreadable directory so its row is not deleted.
          failedDirs.push(path);
        }
      });
    }
    return { found, failedDirs, errors };
  }

  private async recheckSiblings(
    inodes: Set<string>,
    scope: string[],
  ): Promise<{ upserts: FileEntry[]; deletes: string[]; errors: number }> {
    const upserts: FileEntry[] = [];
    const deletes: string[] = [];
    let errors = 0;
    if (inodes.size === 0) return { upserts, deletes, errors };

    const select = this.db.prepare(
      'SELECT path, area, dev, ino, nlink, size, mtime_ns FROM files WHERE dev = ? AND ino = ?',
    );
    const candidates = new Map<string, FileEntry>();
    for (const key of inodes) {
      const sep = key.indexOf(':');
      for (const row of select.all(key.slice(0, sep), key.slice(sep + 1))) {
        const entry = rowToEntry(row);
        if (!scope.some((s) => isUnder(entry.path, s))) candidates.set(entry.path, entry);
      }
    }
    await mapLimit([...candidates.values()], this.concurrency, async (old) => {
      try {
        const fresh = await this.statEntry(old.path);
        if (typeof fresh !== 'object') deletes.push(old.path);
        else if (!sameFile(old, fresh)) upserts.push(fresh);
      } catch {
        errors++;
      }
    });
    return { upserts, deletes, errors };
  }

  private write(upserts: FileEntry[], deletes: string[]): void {
    if (upserts.length === 0 && deletes.length === 0) return;
    const now = new Date().toISOString();
    const upsert = this.db.prepare(
      `INSERT INTO files (path, area, dev, ino, nlink, size, mtime_ns, first_seen, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET area = excluded.area, dev = excluded.dev, ino = excluded.ino,
         nlink = excluded.nlink, size = excluded.size, mtime_ns = excluded.mtime_ns,
         updated_at = excluded.updated_at`,
    );
    const del = this.db.prepare('DELETE FROM files WHERE path = ?');
    this.db.exec('BEGIN');
    try {
      for (const e of upserts) {
        upsert.run(e.path, e.area, e.dev, e.ino, e.nlink, e.size, e.mtimeNs, now, now);
      }
      for (const p of deletes) del.run(p);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  get(path: string): FileEntry | undefined {
    const row = this.db
      .prepare('SELECT path, area, dev, ino, nlink, size, mtime_ns FROM files WHERE path = ?')
      .get(path);
    return row ? rowToEntry(row) : undefined;
  }

  /** Every indexed path with this inode. */
  byInode(dev: string, ino: string): FileEntry[] {
    return this.db
      .prepare(
        'SELECT path, area, dev, ino, nlink, size, mtime_ns FROM files WHERE dev = ? AND ino = ? ORDER BY path',
      )
      .all(dev, ino)
      .map(rowToEntry);
  }

  listArea(area: Area): FileEntry[] {
    return this.db
      .prepare(
        'SELECT path, area, dev, ino, nlink, size, mtime_ns FROM files WHERE area = ? ORDER BY path',
      )
      .all(area)
      .map(rowToEntry);
  }

  /** Absolute roots of an area, as configured (scan settings). */
  rootsOf(area: 'media' | 'torrents'): string[] {
    return area === 'media' ? [...this.mediaRoots] : [...this.torrentRoots];
  }

  /** Every indexed path sharing the inode of `path` (itself included). */
  linksOf(path: string): FileEntry[] {
    const entry = this.get(path);
    if (!entry) return [];
    return this.db
      .prepare(
        'SELECT path, area, dev, ino, nlink, size, mtime_ns FROM files WHERE dev = ? AND ino = ? ORDER BY path',
      )
      .all(entry.dev, entry.ino)
      .map(rowToEntry);
  }

  stats(): IndexStats {
    const empty = () => ({ files: 0, size: 0 });
    const byArea: IndexStats['byArea'] = { media: empty(), torrents: empty(), other: empty() };
    const hardlinked: IndexStats['hardlinked'] = { media: 0, torrents: 0, other: 0 };
    let files = 0;
    let size = 0;
    const rows = this.db
      .prepare(
        `SELECT area, COUNT(*) AS n, COALESCE(SUM(size), 0) AS size,
                SUM(CASE WHEN nlink > 1 THEN 1 ELSE 0 END) AS linked
         FROM files GROUP BY area`,
      )
      .all();
    for (const r of rows) {
      const area = String(r.area) as Area;
      byArea[area] = { files: Number(r.n), size: Number(r.size) };
      hardlinked[area] = Number(r.linked);
      files += Number(r.n);
      size += Number(r.size);
    }
    const lastOf = (where: string) => {
      const row = this.db
        .prepare(
          `SELECT * FROM scans WHERE finished_at IS NOT NULL ${where} ORDER BY id DESC LIMIT 1`,
        )
        .get();
      return row ? rowToScan(row) : undefined;
    };
    return {
      files,
      size,
      byArea,
      hardlinked,
      lastFullScan: lastOf("AND kind = 'full'"),
      lastScan: lastOf(''),
    };
  }

  recentScans(limit = 20): ScanResult[] {
    return this.db
      .prepare('SELECT * FROM scans ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map(rowToScan);
  }
}

type Row = Record<string, unknown>;

function rowToEntry(r: Row): FileEntry {
  return {
    path: String(r.path),
    area: String(r.area) as Area,
    dev: String(r.dev),
    ino: String(r.ino),
    nlink: Number(r.nlink),
    size: Number(r.size),
    mtimeNs: String(r.mtime_ns),
  };
}

function rowToScan(r: Row): ScanResult {
  return {
    id: Number(r.id),
    kind: String(r.kind) as ScanResult['kind'],
    reason: String(r.reason),
    scope: JSON.parse(String(r.scope)) as string[],
    startedAt: String(r.started_at),
    durationMs: Number(r.duration_ms ?? 0),
    seen: Number(r.seen),
    added: Number(r.added),
    changed: Number(r.changed),
    removed: Number(r.removed),
    errors: Number(r.errors),
    error: r.error ? String(r.error) : undefined,
  };
}
