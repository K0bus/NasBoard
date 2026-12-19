import type { FileEntry } from '../index/file-index.js';
import type { OrphanReport } from '../orphans/compute.js';

export type ItemKind = 'torrent' | 'media' | 'stray';
export type TorrentMode = 'with-data' | 'torrent-only';

/** One selected element, as previewed. Paths are the files the item would remove. */
export interface PlanItem {
  kind: ItemKind;
  /** Torrent hash, media file path or stray group path. */
  key: string;
  label: string;
  size: number;
  paths: string[];
  warnings: string[];
}

export interface PlanPreview {
  items: PlanItem[];
  /** Selection entries that are not (or no longer) orphans in the latest report. */
  rejected: string[];
  /** Bytes freed per torrent mode, counting hardlinks across the whole selection. */
  freedBytes: Record<TorrentMode, number>;
  /** Files NasBoard itself must remove (media and stray items). */
  fileItems: number;
}

export interface IndexLookup {
  get(path: string): FileEntry | undefined;
  byInode(dev: string, ino: string): FileEntry[];
}

/** Selection keys as sent by the orphans page form: "torrent:<hash>", "media:<path>"... */
export function parseSelection(raw: unknown): { kind: ItemKind; key: string }[] {
  const values = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  const out: { kind: ItemKind; key: string }[] = [];
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const i = v.indexOf(':');
    const kind = v.slice(0, i);
    const key = v.slice(i + 1);
    if ((kind === 'torrent' || kind === 'media' || kind === 'stray') && key)
      out.push({ kind, key });
  }
  return out;
}

const shown = (s: { kind: ItemKind; key: string }) => `${s.kind}:${s.key}`;

/**
 * Builds the items from the report: only what the report still calls an orphan is kept, so a
 * forged or stale selection cannot reach a linked torrent or a referenced file.
 */
export function buildItems(
  report: OrphanReport,
  selection: { kind: ItemKind; key: string }[],
  filesOf: (hash: string) => string[],
): { items: PlanItem[]; rejected: string[] } {
  const items: PlanItem[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();
  const selectedHashes = new Set(selection.filter((s) => s.kind === 'torrent').map((s) => s.key));
  for (const s of selection) {
    if (seen.has(shown(s))) continue;
    seen.add(shown(s));
    if (s.kind === 'torrent') {
      const t = report.torrents.find((x) => x.hash === s.key && x.status === 'orphan');
      if (!t) {
        rejected.push(shown(s));
        continue;
      }
      const warnings: string[] = [];
      const twins = t.sharedWith.filter((h) => !selectedHashes.has(h));
      if (twins.length > 0) {
        const names = twins.map((h) => report.torrents.find((x) => x.hash === h)?.name ?? h);
        warnings.push(
          `Données partagées avec ${names.join(', ')} (cross-seed) : rien n'est libéré tant qu'ils restent.`,
        );
      }
      if (t.linkedToUnreferencedMedia) {
        warnings.push(
          'Ses fichiers sont aussi dans data/media : ces copies restent, seul le torrent disparaît.',
        );
      }
      if (t.unknownFiles > 0) {
        warnings.push(`${t.unknownFiles} fichier(s) absent(s) de l'index (déjà supprimés ?).`);
      }
      items.push({
        kind: 'torrent',
        key: t.hash,
        label: t.name,
        size: t.size,
        paths: filesOf(t.hash),
        warnings,
      });
    } else if (s.kind === 'media') {
      const m = report.mediaOrphans.find((x) => x.path === s.key);
      if (!m) {
        rejected.push(shown(s));
        continue;
      }
      items.push({
        kind: 'media',
        key: m.path,
        label: m.path,
        size: m.size,
        paths: [m.path],
        warnings: m.hasOtherLinks
          ? [`${m.nlink} liens dont certains hors de /data : l'espace n'est pas libéré.`]
          : [],
      });
    } else {
      const g = report.strayFiles.find((x) => x.path === s.key);
      if (!g) {
        rejected.push(shown(s));
        continue;
      }
      items.push({
        kind: 'stray',
        key: g.path,
        label: g.path,
        size: g.size,
        paths: [...g.paths],
        warnings: [],
      });
    }
  }
  return { items, rejected };
}

/**
 * Space returned by removing `paths`: an inode is freed only when every one of its links is
 * removed (indexed links all in the set, and no link outside DATA_ROOT).
 */
export function freedBytes(index: IndexLookup, paths: Iterable<string>): number {
  const removed = new Set(paths);
  const done = new Set<string>();
  let total = 0;
  for (const path of removed) {
    const e = index.get(path);
    if (!e) continue;
    const k = `${e.dev}:${e.ino}`;
    if (done.has(k)) continue;
    done.add(k);
    const links = index.byInode(e.dev, e.ino);
    if (e.nlink <= links.length && links.every((l) => removed.has(l.path))) total += e.size;
  }
  return total;
}

export function preview(
  index: IndexLookup,
  report: OrphanReport,
  selection: { kind: ItemKind; key: string }[],
  filesOf: (hash: string) => string[],
): PlanPreview {
  const { items, rejected } = buildItems(report, selection, filesOf);
  const filePaths = items.filter((i) => i.kind !== 'torrent').flatMap((i) => i.paths);
  const torrentPaths = items.filter((i) => i.kind === 'torrent').flatMap((i) => i.paths);
  return {
    items,
    rejected,
    freedBytes: {
      'with-data': freedBytes(index, [...filePaths, ...torrentPaths]),
      'torrent-only': freedBytes(index, filePaths),
    },
    fileItems: items.filter((i) => i.kind !== 'torrent').length,
  };
}
