import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NotifierSettings } from '../src/alerts/notifier.js';
import { RadarrClient } from '../src/connectors/radarr.js';
import { SonarrClient } from '../src/connectors/sonarr.js';
import type { AddedMedia } from '../src/connectors/types.js';
import { openDb } from '../src/db/index.js';
import { countRecent, groupRecent } from '../src/recent/model.js';
import { buildSummary, lastSlot, type SummaryInput } from '../src/summary/model.js';
import { SummaryService } from '../src/summary/service.js';
import { json, mockFetch } from './helpers.js';

afterEach(() => vi.unstubAllGlobals());

const options = {
  service: { url: 'http://arr', apiKey: 'k' },
  timeoutMs: 1000,
  mapPath: (p: string) => p,
};
const GB = 1024 ** 3;
const empty: SummaryInput = { history: [], alerts: { raised: 0, open: 0 } };

describe('recent additions', () => {
  it('reads imports only, with their titles', async () => {
    const date = '2027-01-01T10:00:00Z';
    const { calls } = mockFetch({
      'GET /api/v3/history/since': () =>
        json([
          { date, eventType: 'grabbed', movieId: 1, seriesId: 1 },
          {
            date,
            eventType: 'downloadFolderImported',
            movieId: 7,
            movie: { title: 'Film' },
            seriesId: 3,
            series: { title: 'Show' },
            episode: { seasonNumber: 1, episodeNumber: 2 },
          },
        ]),
    });
    expect(await new RadarrClient(options).recentlyAdded(new Date(0))).toEqual([
      { kind: 'movie', itemId: 7, title: 'Film', at: date },
    ]);
    expect(await new SonarrClient(options).recentlyAdded(new Date(0))).toEqual([
      { kind: 'episode', itemId: 3, title: 'Show', season: 1, episode: 2, at: date },
    ]);
    expect(calls[0]?.url.searchParams.get('includeMovie')).toBe('true');
    expect(calls[1]?.url.searchParams.get('includeSeries')).toBe('true');
  });

  it('gives one line per movie and season, counting an upgrade once', () => {
    const ep = (episode: number, at: string): AddedMedia => ({
      kind: 'episode',
      itemId: 1,
      title: 'Show',
      season: 2,
      episode,
      at,
    });
    const items: AddedMedia[] = [
      ep(1, '2027-01-01T10:00:00Z'),
      ep(2, '2027-01-03T10:00:00Z'),
      ep(2, '2027-01-02T10:00:00Z'),
      { kind: 'movie', itemId: 1, title: 'Film', at: '2027-01-02T12:00:00Z' },
      { ...ep(4, '2027-01-01T09:00:00Z'), season: 3 },
    ];
    expect(groupRecent(items).map((e) => [e.title, e.detail])).toEqual([
      ['Show', 'Saison 2 (2 épisodes)'],
      ['Film', undefined],
      ['Show', 'S03E04'],
    ]);
    expect(countRecent(items, 0)).toEqual({ movies: 1, episodes: 3 });
    expect(countRecent(items, Date.parse('2027-01-02T11:00:00Z'))).toEqual({
      movies: 1,
      episodes: 1,
    });
  });
});

describe('weekly summary', () => {
  it('tells the week in a few lines and leaves out what is unknown', () => {
    const point = (at: string, used: number) => ({ at, diskUsed: used * GB, diskTotal: 1000 * GB });
    const { message } = buildSummary({
      history: [point('a', 500), point('b', 550)],
      forecast: { perDay: GB, daysLeft: 45 },
      added: { movies: 1, episodes: 12 },
      orphanBytes: 3 * GB,
      updates: 2,
      alerts: { raised: 2, open: 1 },
    });
    expect(message.split('\n')).toEqual([
      '• Disque : 55 % (+50 Go), 450 Go libres',
      '• Plein dans environ 45 jours',
      '• Ajouts : 1 film, 12 épisodes',
      '• Orphelins : 3 Go à trier',
      '• Conteneurs : 2 mises à jour',
      '• Alertes : 2 cette semaine, 1 en cours',
    ]);
    expect(buildSummary(empty).message).toBe('• Aucune alerte');
  });

  // Local times: 4 January 2027 is a Monday.
  const at = (text: string) => new Date(text).getTime();

  it('finds the last Monday at nine', () => {
    expect(lastSlot(at('2027-01-04T08:59:00'))).toBe(at('2026-12-28T09:00:00'));
    expect(lastSlot(at('2027-01-04T09:00:00'))).toBe(at('2027-01-04T09:00:00'));
    expect(lastSlot(at('2027-01-10T23:00:00'))).toBe(at('2027-01-04T09:00:00'));
  });

  it('waits for Monday, sends once, retries a failure and forgets when turned off', async () => {
    const state = { enabled: true, fail: false, kind: 'ntfy' as NotifierSettings['kind'] };
    const send = vi.fn(async () => {
      if (state.fail) throw new Error('ntfy : HTTP 500');
    });
    const service = new SummaryService(openDb(':memory:'), {
      enabled: () => state.enabled,
      notifier: () => ({ kind: state.kind }),
      collect: async () => empty,
      send,
      log: { info: () => {}, warn: () => {} },
    });
    await service.runIfDue(at('2027-01-01T12:00:00')); // turned on a Friday
    await service.runIfDue(at('2027-01-04T08:00:00'));
    expect(send).toHaveBeenCalledTimes(0);
    state.fail = true;
    await service.runIfDue(at('2027-01-04T09:00:00'));
    await service.runIfDue(at('2027-01-04T09:01:00'));
    expect(send).toHaveBeenCalledTimes(1);
    state.fail = false;
    await service.runIfDue(at('2027-01-04T09:20:00'));
    await service.runIfDue(at('2027-01-05T09:00:00'));
    expect(send).toHaveBeenCalledTimes(2);
    state.enabled = false;
    await service.runIfDue(at('2027-01-06T09:00:00'));
    state.enabled = true;
    await service.runIfDue(at('2027-01-20T09:00:00'));
    expect(send).toHaveBeenCalledTimes(2);
    await service.runIfDue(at('2027-01-25T09:05:00'));
    expect(send).toHaveBeenCalledTimes(3);
  });
});
