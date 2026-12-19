import { describe, expect, it } from 'vitest';
import type { FileEntry } from '../src/index/file-index.js';
import { csvField, toCsv } from '../src/lib/csv.js';
import {
  DUPLICATE_MIN_BYTES,
  findDuplicates,
  type IndexReader,
  type OrphanReport,
  type TorrentVerdict,
} from '../src/orphans/compute.js';
import { applyPolicies, parseSeedRules, ruleFor, seedRuleMet } from '../src/orphans/policy.js';
import { readLegacyEnv } from '../src/settings/import-env.js';
import { SettingsError } from '../src/settings/schema.js';

const DAY = 86_400;

function verdict(hash: string, extra: Partial<TorrentVerdict> = {}): TorrentVerdict {
  return {
    hash,
    name: `T ${hash}`,
    category: 'movies',
    tags: [],
    tracker: 'https://tk.c411.tw/announce/xyz',
    state: 'stalledUP',
    size: 100,
    ratio: 0.2,
    seedingTimeSeconds: DAY,
    addedOn: '2026-12-01T00:00:00Z',
    contentPath: `/data/torrents/${hash}`,
    status: 'orphan',
    managed: true,
    files: 1,
    unknownFiles: 0,
    freeableBytes: 100,
    sharedWith: [],
    linkedToUnreferencedMedia: false,
    ...extra,
  };
}

function report(torrents: TorrentVerdict[]): OrphanReport {
  return {
    computedAt: '2026-12-19T00:00:00Z',
    sources: { referencedFiles: 1, referencedMissing: 0, torrents: torrents.length },
    mediaOrphans: [{ path: '/data/media/a.mkv', size: 7, nlink: 1, hasOtherLinks: false }],
    protectedMedia: [],
    torrents,
    strayFiles: [{ path: '/data/torrents/game/X', files: 2, size: 9, paths: [] }],
    summary: {
      mediaOrphans: 1,
      mediaOrphanBytes: 7,
      protectedMedia: 0,
      torrentOrphans: torrents.length,
      torrentOrphanBytes: 0,
      torrentFreeableBytes: 0,
      unmanagedOrphans: 0,
      pendingTorrents: 0,
      strayFiles: 2,
      strayBytes: 9,
    },
  };
}

describe('seed rules', () => {
  it('parses rules and rejects bad syntax', () => {
    expect(parseSeedRules(' c411:ratio=1,days=3 ; theoldschool.cc:days=7;*:days=2 ')).toEqual([
      { match: 'c411', ratio: 1, days: 3 },
      { match: 'theoldschool.cc', days: 7 },
      { match: '*', days: 2 },
    ]);
    expect(parseSeedRules('')).toEqual([]);
    for (const bad of ['c411', 'c411:', 'c411:ratio', 'c411:speed=3', ':days=1', 'x:days=-1']) {
      expect(() => parseSeedRules(bad), bad).toThrow();
    }
    expect(() => readLegacyEnv({ SEED_RULES: 'c411:ratio' })).toThrow(SettingsError);
    expect(readLegacyEnv({ SEED_RULES: 'c411:days=3' }).seedRules).toEqual([
      { match: 'c411', days: 3 },
    ]);
  });

  it('matches a host, a parent domain or a label, before the "*" rule', () => {
    const rules = parseSeedRules('*:days=2; c411:days=3; theoldschool.cc:ratio=1');
    expect(ruleFor('https://c411.org/announce', rules)?.match).toBe('c411');
    expect(ruleFor('https://tk.c411.tw/a', rules)?.match).toBe('c411');
    expect(ruleFor('https://theoldschool.cc/a', rules)?.match).toBe('theoldschool.cc');
    expect(ruleFor('https://tracker.torr9.net/a', rules)?.match).toBe('*');
    expect(ruleFor('https://notc411.org/a', rules)?.match).toBe('*');
    expect(ruleFor('', parseSeedRules('c411:days=1'))).toBeUndefined();
  });

  it('is met by either the ratio or the seeding time', () => {
    const rule = { match: 'x', ratio: 1, days: 3 };
    expect(seedRuleMet({ ratio: 0.5, seedingTimeSeconds: DAY }, rule)).toBe(false);
    expect(seedRuleMet({ ratio: 1, seedingTimeSeconds: DAY }, rule)).toBe(true);
    expect(seedRuleMet({ ratio: 0, seedingTimeSeconds: 3 * DAY }, rule)).toBe(true);
    expect(seedRuleMet({ ratio: 9, seedingTimeSeconds: 0 }, { match: 'x', days: 1 })).toBe(false);
  });
});

describe('applyPolicies', () => {
  it('turns owed torrents into "seeding", kept ones into "kept", and recounts', () => {
    const r = report([
      verdict('a'), // c411, 1 day, ratio 0.2: owes seeding
      verdict('b', { seedingTimeSeconds: 5 * DAY }), // rule met
      verdict('c', { tags: ['Keep'] }),
      verdict('d'),
      verdict('e', { status: 'linked' }),
    ]);
    const out = applyPolicies(r, {
      keepTag: 'keep',
      seedRules: parseSeedRules('c411:days=3'),
      keeps: [
        { kind: 'torrent', key: 'd', label: 'T d', note: 'à revoir', createdAt: '' },
        { kind: 'media', key: '/data/media/a.mkv', label: 'a', createdAt: '' },
        { kind: 'torrent', key: 'e', label: 'T e', createdAt: '' }, // not an orphan: untouched
      ],
    });
    const status = Object.fromEntries(out.torrents.map((t) => [t.hash, t.status]));
    expect(status).toEqual({ a: 'seeding', b: 'orphan', c: 'kept', d: 'kept', e: 'linked' });
    expect(out.torrents[0]?.seed).toEqual({ rule: 'c411', days: 3, ratio: undefined });
    expect(out.torrents[3]?.kept).toEqual({ by: 'list', note: 'à revoir' });
    expect(out.mediaOrphans).toEqual([]);
    expect(out.keptFiles).toEqual([
      { kind: 'media', path: '/data/media/a.mkv', size: 7, note: undefined },
    ]);
    expect(out.summary).toMatchObject({
      torrentOrphans: 1,
      torrentFreeableBytes: 100,
      mediaOrphans: 0,
      strayFiles: 2,
      kept: 3,
      seeding: 1,
    });
    expect(r.torrents[0]?.status).toBe('orphan'); // input untouched
  });
});

describe('findDuplicates', () => {
  const big = DUPLICATE_MIN_BYTES;
  const entry = (path: string, area: 'media' | 'torrents', ino: string, size = big): FileEntry => ({
    path,
    area,
    dev: '1',
    ino,
    nlink: 1,
    size,
    mtimeNs: '0',
  });
  const indexOf = (files: FileEntry[]): IndexReader => ({
    get: (p) => files.find((f) => f.path === p),
    byInode: (_d, i) => files.filter((f) => f.ino === i),
    listArea: (a) => files.filter((f) => f.area === a),
    rootsOf: () => [],
  });

  it('groups copies of the same size on distinct inodes, ignoring hardlinks and small files', () => {
    const groups = findDuplicates(
      indexOf([
        entry('/d/media/M/Film.mkv', 'media', '1'),
        entry('/d/torrents/movies/Film.mkv', 'torrents', '2'), // a copy, not a link
        entry('/d/torrents/lnk/Film.mkv', 'torrents', '2'), // hardlink of the copy
        entry('/d/media/S/E01.mkv', 'media', '3', big + 1),
        entry('/d/torrents/tv/E01.mkv', 'torrents', '3', big + 1), // proper hardlink
        entry('/d/media/S/E02.mkv', 'media', '4', big + 2),
        entry('/d/torrents/tv/other.mp4', 'torrents', '5', big + 2), // other extension
        entry('/d/media/x.srt', 'media', '6', 10),
        entry('/d/torrents/x.srt', 'torrents', '7', 10),
        entry('/d/media/Renamed.mkv', 'media', '8', big * 2),
        entry('/d/torrents/Original.mkv', 'torrents', '9', big * 2),
      ]),
    );
    expect(groups).toEqual([
      {
        size: big * 2,
        files: [
          { path: '/d/media/Renamed.mkv', area: 'media' },
          { path: '/d/torrents/Original.mkv', area: 'torrents' },
        ],
        wastedBytes: big * 2,
        sameName: false,
      },
      {
        size: big,
        files: [
          { path: '/d/media/M/Film.mkv', area: 'media' },
          { path: '/d/torrents/movies/Film.mkv', area: 'torrents' },
        ],
        wastedBytes: big,
        sameName: true,
      },
    ]);
  });
});

describe('csv', () => {
  it('quotes and neutralises formulas', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvField(-3)).toBe('-3');
    expect(toCsv(['a'], [[1]])).toBe('﻿a\r\n1\r\n');
  });
});
