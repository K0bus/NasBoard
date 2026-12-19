import { basename, dirname, extname, relative } from 'node:path';
import type { Torrent, TorrentFile } from '../connectors/types.js';
import type { FileEntry } from '../index/file-index.js';

/**
 * Orphan rules (docs/SPEC.md §6), evaluated on inodes rather than paths so that hardlinks and
 * cross-seed copies are recognised wherever they live:
 *
 * - referenced file: listed by Radarr/Sonarr, or sharing its inode with such a file; non-video
 *   files (subtitles, nfo, artwork) inside the folder of a referenced item count as attached;
 * - media orphan: media-area file neither referenced nor attached, with no inode in common with a
 *   torrent-area file (a media file still linked to torrent data is "protected", rule 3);
 * - torrent orphan: complete torrent none of whose files is referenced (by path or inode).
 *   Incomplete torrents and *arr queue items are "pending". A torrent outside the *arr
 *   categories is still an orphan (spec: the user decides), flagged `managed: false`.
 * - duplicate: large files with the same size and extension but distinct inodes, i.e. a copy
 *   where a hardlink was expected (import by copy, cross-seed without linking). Report only.
 */

/** Smaller files (subtitles, nfo, samples) collide on size too often to mean anything. */
export const DUPLICATE_MIN_BYTES = 50 * 1024 * 1024;

export const VIDEO_EXTENSIONS = new Set([
  '.mkv',
  '.mp4',
  '.m4v',
  '.avi',
  '.mov',
  '.wmv',
  '.ts',
  '.m2ts',
  '.mpg',
  '.mpeg',
  '.webm',
  '.iso',
]);

export interface IndexReader {
  get(path: string): FileEntry | undefined;
  byInode(dev: string, ino: string): FileEntry[];
  listArea(area: 'media' | 'torrents'): FileEntry[];
  rootsOf(area: 'media' | 'torrents'): string[];
}

export interface ReferencedInput {
  path: string;
  service: 'radarr' | 'sonarr';
  itemTitle: string;
}

export interface TorrentInput {
  torrent: Torrent;
  files: TorrentFile[];
}

export interface OrphanInput {
  index: IndexReader;
  referenced: ReferencedInput[];
  torrents: TorrentInput[];
  /** Lower-case hashes of downloads still in a Radarr/Sonarr queue. */
  pendingDownloadIds: Set<string>;
  /** Categories used by the *arr download clients; undefined = treat every torrent as managed. */
  managedCategories?: string[];
}

export interface MediaOrphan {
  path: string;
  size: number;
  nlink: number;
  /** nlink > 1 but no other link is a torrent file (links outside DATA_ROOT or in media). */
  hasOtherLinks: boolean;
}

export interface ProtectedMedia {
  path: string;
  size: number;
  torrents: string[]; // hashes still holding its data
}

/** "kept" and "seeding" are set by the keep list and seed rules (policy.ts), never by compute. */
export type TorrentStatus = 'linked' | 'pending' | 'orphan' | 'kept' | 'seeding';

export interface TorrentVerdict {
  hash: string;
  name: string;
  category: string;
  tags: string[];
  tracker: string;
  state: string;
  size: number;
  ratio: number;
  seedingTimeSeconds: number;
  addedOn: string;
  contentPath: string;
  status: TorrentStatus;
  /** Its category is one the *arr download into (or a "<category>.<suffix>" cross-seed one). */
  managed: boolean;
  files: number;
  /** Files reported by the client but absent from the index (data missing or not scanned yet). */
  unknownFiles: number;
  /** Bytes freed by deleting this torrent with its data, other torrents left as they are. */
  freeableBytes: number;
  /** Other torrents sharing data with this one (cross-seed): deleting them all frees more. */
  sharedWith: string[];
  /** Some of its data is also linked from media files that are not referenced. */
  linkedToUnreferencedMedia: boolean;
  /** Why an orphan is kept (status "kept"). */
  kept?: { by: 'list' | 'tag'; note?: string };
  /** The seed rule it does not meet yet (status "seeding"). */
  seed?: { rule: string; ratio?: number; days?: number };
}

export interface StrayGroup {
  /** Top-level entry under a torrent root, e.g. /data/torrents/game/Some Game. */
  path: string;
  files: number;
  size: number;
  /** The stray files themselves, for the deletion preview. */
  paths: string[];
}

export interface DuplicateGroup {
  size: number;
  /** One path per distinct inode (other hardlinks of the same inode are not listed). */
  files: { path: string; area: 'media' | 'torrents' }[];
  /** Space a hardlink would give back: size × (copies − 1). */
  wastedBytes: number;
  /** Every copy has the same file name: almost certainly the same content. */
  sameName: boolean;
}

export interface OrphanReport {
  computedAt: string;
  sources: {
    referencedFiles: number;
    referencedMissing: number;
    torrents: number;
    managedCategories?: string[];
  };
  mediaOrphans: MediaOrphan[];
  protectedMedia: ProtectedMedia[];
  torrents: TorrentVerdict[];
  /** Torrent-area files that belong to no torrent and are not referenced. */
  strayFiles: StrayGroup[];
  /** Media and stray orphans set aside by the keep list (filled by policy.ts). */
  keptFiles?: { kind: 'media' | 'stray'; path: string; size: number; note?: string }[];
  /** Missing hardlinks; absent from reports computed before 1.4. */
  duplicates?: DuplicateGroup[];
  summary: {
    mediaOrphans: number;
    mediaOrphanBytes: number;
    protectedMedia: number;
    torrentOrphans: number;
    torrentOrphanBytes: number;
    torrentFreeableBytes: number;
    /** Orphan torrents outside the *arr categories. */
    unmanagedOrphans: number;
    pendingTorrents: number;
    strayFiles: number;
    strayBytes: number;
    duplicates?: number;
    duplicateBytes?: number;
    /** Orphans set aside by the keep list or the keep tag (filled by policy.ts). */
    kept?: number;
    /** Orphan torrents still under their seed rule (filled by policy.ts). */
    seeding?: number;
  };
}

const key = (e: { dev: string; ino: string }) => `${e.dev}:${e.ino}`;

function isManaged(category: string, managed: string[] | undefined): boolean {
  if (!managed) return true;
  // Cross-seed tools file their copies under "<category>.<suffix>" (e.g. tv.cross).
  return managed.some((m) => category === m || category.startsWith(`${m}.`));
}

/** Groups large media/torrent files by size and extension, one entry per distinct inode. */
export function findDuplicates(index: IndexReader): DuplicateGroup[] {
  const buckets = new Map<string, Map<string, FileEntry>>();
  for (const area of ['media', 'torrents'] as const) {
    for (const e of index.listArea(area)) {
      if (e.size < DUPLICATE_MIN_BYTES) continue;
      const bucket = `${e.size}${extname(e.path).toLowerCase()}`;
      const inodes = buckets.get(bucket) ?? new Map<string, FileEntry>();
      // Media first: the library path is the one to show for a given inode.
      if (!inodes.has(key(e))) inodes.set(key(e), e);
      buckets.set(bucket, inodes);
    }
  }
  const groups: DuplicateGroup[] = [];
  for (const inodes of buckets.values()) {
    if (inodes.size < 2) continue;
    const files = [...inodes.values()].map((e) => ({
      path: e.path,
      area: e.area === 'media' ? ('media' as const) : ('torrents' as const),
    }));
    const size = [...inodes.values()][0]?.size ?? 0;
    const names = new Set(files.map((f) => basename(f.path)));
    groups.push({
      size,
      files,
      wastedBytes: size * (files.length - 1),
      sameName: names.size === 1,
    });
  }
  return groups.sort((a, b) => b.wastedBytes - a.wastedBytes);
}

function strayGroupOf(path: string, roots: string[]): string {
  for (const root of roots) {
    const rel = relative(root, path);
    if (rel && !rel.startsWith('..')) {
      // root/<category>/<name>: one group per release folder (or loose file) of a category.
      const parts = rel.split('/');
      return `${root}/${parts.slice(0, Math.min(2, parts.length)).join('/')}`;
    }
  }
  return dirname(path);
}

export function computeOrphans(input: OrphanInput): OrphanReport {
  const { index } = input;

  // Referenced paths and inodes.
  const refPaths = new Set(input.referenced.map((r) => r.path));
  const refInodes = new Set<string>();
  let referencedMissing = 0;
  for (const r of input.referenced) {
    const entry = index.get(r.path);
    if (entry) refInodes.add(key(entry));
    else referencedMissing++;
  }
  // Item folders (root/<library>/<item>[/Season x]) holding at least one referenced file.
  const itemDirs = new Set<string>();
  const mediaRoots = index.rootsOf('media');
  for (const p of refPaths) {
    const root = mediaRoots.find((r) => p.startsWith(`${r}/`));
    if (!root) continue;
    for (let d = dirname(p); relative(root, d).split('/').length >= 2; d = dirname(d)) {
      itemDirs.add(d);
    }
  }
  const isReferenced = (e: FileEntry) => refPaths.has(e.path) || refInodes.has(key(e));
  const isAttached = (e: FileEntry) => {
    const name = basename(e.path);
    const dir = dirname(e.path);
    // nfo, artwork, subtitles... anywhere in a folder of a referenced item.
    if (!VIDEO_EXTENSIONS.has(extname(name).toLowerCase())) return itemDirs.has(dir);
    // A video is never "attached": an unreferenced video next to a referenced one is typically
    // an old version left behind, exactly what we want to report.
    return false;
  };

  // Which torrents hold which inode, and which torrent owns which path.
  const torrentsByInode = new Map<string, Set<string>>();
  const torrentPaths = new Set<string>();
  for (const { torrent, files } of input.torrents) {
    for (const f of files) {
      torrentPaths.add(f.path);
      const entry = index.get(f.path);
      if (!entry) continue;
      const set = torrentsByInode.get(key(entry)) ?? new Set();
      set.add(torrent.hash);
      torrentsByInode.set(key(entry), set);
    }
  }
  const torrentAreaInodes = new Set(index.listArea('torrents').map(key));
  for (const k of torrentsByInode.keys()) torrentAreaInodes.add(k);

  // Media files.
  const mediaOrphans: MediaOrphan[] = [];
  const protectedMedia: ProtectedMedia[] = [];
  const unreferencedMediaInodes = new Set<string>();
  for (const e of index.listArea('media')) {
    if (isReferenced(e) || isAttached(e)) continue;
    unreferencedMediaInodes.add(key(e));
    if (torrentAreaInodes.has(key(e))) {
      protectedMedia.push({
        path: e.path,
        size: e.size,
        torrents: [...(torrentsByInode.get(key(e)) ?? [])].sort(),
      });
    } else {
      mediaOrphans.push({ path: e.path, size: e.size, nlink: e.nlink, hasOtherLinks: e.nlink > 1 });
    }
  }

  // Torrents.
  const torrents: TorrentVerdict[] = input.torrents.map(({ torrent: t, files }) => {
    const ownPaths = new Set(files.map((f) => f.path));
    let unknownFiles = 0;
    let linked = false;
    let freeableBytes = 0;
    let linkedToUnreferencedMedia = false;
    const sharedWith = new Set<string>();
    for (const f of files) {
      if (refPaths.has(f.path)) linked = true;
      const entry = index.get(f.path);
      if (!entry) {
        unknownFiles++;
        continue;
      }
      if (refInodes.has(key(entry))) linked = true;
      if (unreferencedMediaInodes.has(key(entry))) linkedToUnreferencedMedia = true;
      for (const h of torrentsByInode.get(key(entry)) ?? []) if (h !== t.hash) sharedWith.add(h);
      const links = index.byInode(entry.dev, entry.ino);
      const outside = links.filter((l) => !ownPaths.has(l.path));
      // Freed only if every link of this inode is one of our files and none lives elsewhere.
      if (outside.length === 0 && entry.nlink <= links.length) freeableBytes += entry.size;
    }
    const managed = isManaged(t.category, input.managedCategories);
    let status: TorrentStatus;
    if (linked) status = 'linked';
    else if (t.progress < 1 || input.pendingDownloadIds.has(t.hash.toLowerCase()))
      status = 'pending';
    else status = 'orphan';
    return {
      hash: t.hash,
      name: t.name,
      category: t.category,
      tags: t.tags,
      tracker: t.tracker,
      state: t.rawState,
      size: t.size,
      ratio: t.ratio,
      seedingTimeSeconds: t.seedingTimeSeconds,
      addedOn: t.addedOn,
      contentPath: t.contentPath,
      status,
      managed,
      files: files.length,
      unknownFiles,
      freeableBytes: status === 'linked' ? 0 : freeableBytes,
      sharedWith: [...sharedWith].sort(),
      linkedToUnreferencedMedia,
    };
  });

  // Torrent-area files that no torrent claims and nothing references.
  const strayByGroup = new Map<string, StrayGroup>();
  const roots = index.rootsOf('torrents');
  for (const e of index.listArea('torrents')) {
    if (torrentPaths.has(e.path) || isReferenced(e) || torrentsByInode.has(key(e))) continue;
    const group = strayGroupOf(e.path, roots);
    const g = strayByGroup.get(group) ?? { path: group, files: 0, size: 0, paths: [] };
    g.files++;
    g.size += e.size;
    g.paths.push(e.path);
    strayByGroup.set(group, g);
  }
  const strayFiles = [...strayByGroup.values()].sort((a, b) => b.size - a.size);
  const duplicates = findDuplicates(index);

  const orphanTorrents = torrents.filter((t) => t.status === 'orphan');
  mediaOrphans.sort((a, b) => b.size - a.size);
  torrents.sort((a, b) => b.freeableBytes - a.freeableBytes || b.size - a.size);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  return {
    computedAt: new Date().toISOString(),
    sources: {
      referencedFiles: input.referenced.length,
      referencedMissing,
      torrents: input.torrents.length,
      managedCategories: input.managedCategories,
    },
    mediaOrphans,
    protectedMedia,
    torrents,
    strayFiles,
    duplicates,
    summary: {
      mediaOrphans: mediaOrphans.length,
      mediaOrphanBytes: sum(mediaOrphans.map((m) => m.size)),
      protectedMedia: protectedMedia.length,
      torrentOrphans: orphanTorrents.length,
      torrentOrphanBytes: sum(orphanTorrents.map((t) => t.size)),
      torrentFreeableBytes: sum(orphanTorrents.map((t) => t.freeableBytes)),
      unmanagedOrphans: orphanTorrents.filter((t) => !t.managed).length,
      pendingTorrents: torrents.filter((t) => t.status === 'pending').length,
      strayFiles: sum(strayFiles.map((g) => g.files)),
      strayBytes: sum(strayFiles.map((g) => g.size)),
      duplicates: duplicates.length,
      duplicateBytes: sum(duplicates.map((d) => d.wastedBytes)),
    },
  };
}
