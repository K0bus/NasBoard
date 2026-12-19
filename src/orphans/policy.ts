import type { OrphanReport, TorrentVerdict } from './compute.js';
import type { KeepEntry } from './keeps.js';

/**
 * Minimum seeding a tracker asks for. `match` is a tracker host ("theoldschool.cc"), one of its
 * labels ("c411" matches c411.org and tk.c411.tw) or "*" for every other tracker. The rule is met
 * when either requirement is reached (ratio OR seeding days), the usual hit-and-run rule.
 */
export interface SeedRule {
  match: string;
  ratio?: number;
  days?: number;
}

export interface Policies {
  keeps: KeepEntry[];
  /** qBittorrent tag that keeps a torrent; undefined disables it. */
  keepTag?: string;
  seedRules: SeedRule[];
}

/** "c411:ratio=1,days=3; theoldschool.cc:days=7; *:days=2" -> rules. Throws on bad syntax. */
export function parseSeedRules(raw: string | undefined): SeedRule[] {
  if (!raw?.trim()) return [];
  return raw
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const i = part.indexOf(':');
      const match = part.slice(0, i).trim().toLowerCase();
      if (i <= 0 || !match) throw new Error(`"${part}" : forme attendue tracker:ratio=1,days=3`);
      const rule: SeedRule = { match };
      for (const pair of part.slice(i + 1).split(',')) {
        const [name, value, ...rest] = pair.split('=').map((x) => x.trim());
        const num = Number(value);
        if (rest.length > 0 || !value || !Number.isFinite(num) || num < 0) {
          throw new Error(`"${part}" : valeur invalide "${pair.trim()}"`);
        }
        if (name === 'ratio') rule.ratio = num;
        else if (name === 'days') rule.days = num;
        else throw new Error(`"${part}" : "${name}" inconnu (ratio ou days)`);
      }
      if (rule.ratio === undefined && rule.days === undefined) {
        throw new Error(`"${part}" : indiquer ratio=… et/ou days=…`);
      }
      return rule;
    });
}

export function trackerHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}

/** First specific rule matching the tracker, else the "*" rule. */
export function ruleFor(tracker: string, rules: SeedRule[]): SeedRule | undefined {
  const host = trackerHost(tracker);
  const labels = host.split('.');
  const specific = rules.find(
    (r) =>
      r.match !== '*' &&
      host !== '' &&
      (host === r.match || host.endsWith(`.${r.match}`) || labels.includes(r.match)),
  );
  return specific ?? rules.find((r) => r.match === '*');
}

export function seedRuleMet(
  t: Pick<TorrentVerdict, 'ratio' | 'seedingTimeSeconds'>,
  rule: SeedRule,
) {
  return (
    (rule.ratio !== undefined && t.ratio >= rule.ratio) ||
    (rule.days !== undefined && t.seedingTimeSeconds >= rule.days * 86_400)
  );
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * Applies the keep list, the keep tag and the seed rules to a stored report: kept orphans and
 * torrents still owed to their tracker are no longer orphans, so they can be neither counted
 * nor deleted. Pure: returns a new report.
 */
export function applyPolicies(report: OrphanReport, policies: Policies): OrphanReport {
  const kept = new Map(policies.keeps.map((k) => [`${k.kind}:${k.key}`, k]));
  const tag = policies.keepTag?.toLowerCase();

  const torrents = report.torrents.map((t): TorrentVerdict => {
    if (t.status !== 'orphan') return t;
    const listed = kept.get(`torrent:${t.hash}`);
    if (listed) return { ...t, status: 'kept', kept: { by: 'list', note: listed.note } };
    if (tag && t.tags.some((x) => x.toLowerCase() === tag)) {
      return { ...t, status: 'kept', kept: { by: 'tag' } };
    }
    const rule = ruleFor(t.tracker, policies.seedRules);
    if (rule && !seedRuleMet(t, rule)) {
      return {
        ...t,
        status: 'seeding',
        seed: { rule: rule.match, ratio: rule.ratio, days: rule.days },
      };
    }
    return t;
  });

  const keptFiles: NonNullable<OrphanReport['keptFiles']> = [];
  const mediaOrphans = report.mediaOrphans.filter((m) => {
    const k = kept.get(`media:${m.path}`);
    if (k) keptFiles.push({ kind: 'media', path: m.path, size: m.size, note: k.note });
    return !k;
  });
  const strayFiles = report.strayFiles.filter((g) => {
    const k = kept.get(`stray:${g.path}`);
    if (k) keptFiles.push({ kind: 'stray', path: g.path, size: g.size, note: k.note });
    return !k;
  });

  const orphans = torrents.filter((t) => t.status === 'orphan');
  return {
    ...report,
    torrents,
    mediaOrphans,
    strayFiles,
    keptFiles,
    summary: {
      ...report.summary,
      mediaOrphans: mediaOrphans.length,
      mediaOrphanBytes: sum(mediaOrphans.map((m) => m.size)),
      torrentOrphans: orphans.length,
      torrentOrphanBytes: sum(orphans.map((t) => t.size)),
      torrentFreeableBytes: sum(orphans.map((t) => t.freeableBytes)),
      unmanagedOrphans: orphans.filter((t) => !t.managed).length,
      strayFiles: sum(strayFiles.map((g) => g.files)),
      strayBytes: sum(strayFiles.map((g) => g.size)),
      kept: torrents.filter((t) => t.status === 'kept').length + keptFiles.length,
      seeding: torrents.filter((t) => t.status === 'seeding').length,
    },
  };
}
