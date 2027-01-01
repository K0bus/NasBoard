import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildDigest, type DigestInput } from '../src/apps/digest.js';
import { RadarrClient } from '../src/connectors/radarr.js';
import { SonarrClient } from '../src/connectors/sonarr.js';
import type { ServiceId, ServiceStatus, UpcomingRelease } from '../src/connectors/types.js';
import type { Registry } from '../src/services/registry.js';
import { UpcomingCache } from '../src/services/upcoming-cache.js';
import { addDays, groupByDay, localDay } from '../src/upcoming/model.js';
import { json, mockFetch } from './helpers.js';

afterEach(() => vi.unstubAllGlobals());

const options = {
  service: { url: 'http://arr', apiKey: 'k' },
  timeoutMs: 1000,
  mapPath: (p: string) => p,
};
const from = new Date('2027-01-01T00:00:00Z');
const to = new Date('2027-02-01T00:00:00Z');
/** Noon, local time: the same calendar day wherever the tests run. */
const noon = (day: string) => new Date(`${day}T12:00:00`).toISOString();
const episode = (n: number, day: string, over: Partial<UpcomingRelease> = {}): UpcomingRelease => ({
  kind: 'episode',
  itemId: 1,
  title: 'Show',
  label: `Ep ${n}`,
  season: 2,
  episode: n,
  at: noon(day),
  hasFile: false,
  ...over,
});

describe('calendars', () => {
  it('gives one release per date of a movie inside the range', async () => {
    const { calls } = mockFetch({
      'GET /api/v3/calendar': () =>
        json([
          {
            id: 7,
            title: 'Film',
            inCinemas: '2026-10-01T00:00:00Z',
            digitalRelease: '2027-01-05T00:00:00Z',
            physicalRelease: '2027-01-20T00:00:00Z',
          },
        ]),
    });
    const list = await new RadarrClient(options).upcoming(from, to);
    expect(list.map((r) => [r.label, r.day])).toEqual([
      ['Sortie numérique', '2027-01-05'],
      ['Sortie physique', '2027-01-20'],
    ]);
    expect(calls[0]?.url.searchParams.get('unmonitored')).toBe('false');
  });

  it('reads episodes with their series', async () => {
    const { calls } = mockFetch({
      'GET /api/v3/calendar': () =>
        json([
          {
            seriesId: 3,
            seasonNumber: 1,
            episodeNumber: 2,
            title: 'Deux',
            airDateUtc: '2027-01-05T20:00:00Z',
            series: { title: 'Show' },
          },
          { seriesId: 3, seasonNumber: 1, episodeNumber: 3 }, // no date yet
        ]),
    });
    const list = await new SonarrClient(options).upcoming(from, to);
    expect(list).toEqual([
      expect.objectContaining({ title: 'Show', label: 'Deux', season: 1, episode: 2 }),
    ]);
    expect(calls[0]?.url.searchParams.get('includeSeries')).toBe('true');
  });
});

describe('groupByDay', () => {
  it('sorts by day, merges a season dropped at once and cuts the range', () => {
    const days = groupByDay(
      [
        episode(3, '2027-01-04'),
        episode(1, '2027-01-04', { hasFile: true }),
        episode(2, '2027-01-04'),
        episode(9, '2027-01-02', { itemId: 2, title: 'Autre', hasFile: true }),
        episode(1, '2026-12-31'),
        episode(1, '2027-01-08'),
        {
          kind: 'movie',
          itemId: 1,
          title: 'Film',
          label: 'Au cinéma',
          day: '2027-01-04',
          hasFile: false,
        },
      ],
      '2027-01-01',
      '2027-01-08',
    );
    expect(days.map((d) => d.day)).toEqual(['2027-01-02', '2027-01-04']);
    expect(days[0]?.entries[0]).toMatchObject({
      detail: 'S02E09 — Ep 9',
      time: '12:00',
      ready: true,
    });
    expect(days[1]?.entries.map((e) => [e.title, e.detail, e.ready])).toEqual([
      ['Film', 'Au cinéma', false],
      ['Show', 'S02E01 à E03 (3 épisodes)', false],
    ]);
  });

  it('adds days across a daylight saving change', () => {
    expect(addDays('2027-03-27', 2)).toBe('2027-03-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('UpcomingCache', () => {
  it('keeps the service that answers, and retries the other sooner', async () => {
    const sonarr = vi.fn(async () => [episode(1, localDay(Date.now()))]);
    const radarr = vi.fn(async () => {
      throw new Error('radarr: HTTP 500');
    });
    const registry = {
      mediaManagers: [
        { name: 'Radarr', upcoming: radarr },
        { name: 'Sonarr', upcoming: sonarr },
      ],
    } as unknown as Registry;
    const cache = new UpcomingCache(registry);
    expect(cache.peek()).toBeUndefined();
    const s = await cache.get();
    expect(s.releases).toHaveLength(1);
    expect(s.errors).toEqual([{ name: 'Radarr', error: 'radarr: HTTP 500' }]);
    await cache.get(Date.now() + 30_000);
    expect(sonarr).toHaveBeenCalledTimes(1);
    await cache.get(Date.now() + 90_000);
    expect(sonarr).toHaveBeenCalledTimes(2);
  });
});

describe('buildDigest', () => {
  const status = (service: ServiceId, metrics: ServiceStatus['metrics'], online = true) =>
    ({ service, metrics, online }) as ServiceStatus;
  const input: DigestInput = {
    isAdmin: true,
    statuses: [
      status('qbittorrent', { downloading: 2 }),
      status('jellyfin', { streams: 1 }, false),
      status('seerr', { pending: 3 }),
      status('arcane', { updates: 4 }),
    ],
    disk: { total: 100, used: 92, free: 8 },
    diskLimit: 90,
    orphanBytes: 0,
    alerts: [{ level: 'error' }],
  };

  it('puts alerts first and leaves out what is unknown or empty', () => {
    expect(buildDigest(input).map((i) => [i.label, i.level])).toEqual([
      ['Alertes', 'error'],
      ['Disque', 'warning'],
      ['Téléchargements', 'ok'],
      ['Demandes à valider', 'warning'],
      ['Mises à jour', 'ok'],
    ]);
  });

  it('hides administration figures from viewers', () => {
    const labels = buildDigest({ ...input, isAdmin: false }).map((i) => i.label);
    expect(labels).toEqual(['Disque', 'Téléchargements']);
  });
});
