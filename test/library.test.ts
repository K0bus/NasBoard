import { afterEach, describe, expect, it, vi } from 'vitest';
import { JellyfinClient } from '../src/connectors/jellyfin.js';
import { groupTitles, idleTitles } from '../src/library/unwatched.js';
import { LibraryCache } from '../src/services/library-cache.js';
import type { Registry } from '../src/services/registry.js';
import { json, mockFetch } from './helpers.js';

afterEach(() => vi.unstubAllGlobals());

const NOW = Date.parse('2027-01-01T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
const movie = (Id: string, added: number, Size = 10) => ({
  Id,
  Name: Id,
  Type: 'Movie',
  DateCreated: daysAgo(added),
  MediaSources: [{ Size }],
});
const episode = (Id: string, added: number) => ({
  ...movie(Id, added),
  Type: 'Episode',
  SeriesId: 's1',
  SeriesName: 'Show',
});
const client = () => new JellyfinClient({ url: 'http://j', apiKey: 'k' }, 1000);

/** `played`: user → filter → items. */
function jellyfin(items: object[], played: Record<string, Record<string, object[]>>) {
  return mockFetch({
    'GET /Users': () => json(Object.keys(played).map((Id) => ({ Id }))),
    'GET /Items': ({ url }) => {
      const q = url.searchParams;
      const user = q.get('userId');
      const all = user ? (played[user]?.[q.get('filters') ?? ''] ?? []) : items;
      const start = Number(q.get('startIndex'));
      return json({ Items: all.slice(start, start + Number(q.get('limit'))) });
    },
  });
}

describe('unwatched titles', () => {
  it('merges every user, and the episodes of a series', async () => {
    jellyfin(
      [
        movie('never', 400, 50),
        movie('bob-only', 400),
        movie('started', 400),
        movie('recent', 5),
        episode('e1', 400),
        episode('e2', 300),
        { ...movie('missing', 400), LocationType: 'Virtual' },
      ],
      {
        alice: {
          IsPlayed: [{ Id: 'e1', UserData: { LastPlayedDate: daysAgo(390) } }],
          IsResumable: [{ Id: 'started', UserData: { LastPlayedDate: daysAgo(3) } }],
        },
        bob: {
          IsPlayed: [
            { Id: 'bob-only', UserData: { LastPlayedDate: daysAgo(10) } },
            { Id: 'e1', UserData: { LastPlayedDate: daysAgo(200) } },
          ],
        },
      },
    );
    const titles = groupTitles(await client().watchData());
    expect(titles.map((t) => t.title)).not.toContain('missing');
    expect(titles.find((t) => t.kind === 'series')).toEqual({
      kind: 'series',
      title: 'Show',
      size: 20,
      files: 2,
      watchedFiles: 1,
      addedAt: daysAgo(300),
      lastPlayedAt: daysAgo(200),
    });
    expect(idleTitles(titles, 180, NOW).map((t) => t.title)).toEqual(['never', 'Show']);
    expect(idleTitles(titles, 365, NOW).map((t) => t.title)).toEqual(['never']);
  });

  it('keeps a title marked as watched without a date', async () => {
    jellyfin([movie('a', 400)], { alice: { IsPlayed: [{ Id: 'a', UserData: {} }] } });
    const [t] = groupTitles(await client().watchData());
    expect(t).toMatchObject({ watchedFiles: 1, lastPlayedAt: undefined });
  });

  it('reads every page', async () => {
    const items = Array.from({ length: 2300 }, (_, i) => movie(`m${i}`, 400));
    jellyfin(items, { alice: {} });
    expect((await client().watchData()).items).toHaveLength(2300);
  });

  it('fails rather than reporting titles as unwatched when a user cannot be read', async () => {
    mockFetch({
      'GET /Users': () => json([{ Id: 'alice' }, { Id: 'bob' }]),
      'GET /Items': ({ url }) =>
        url.searchParams.get('userId') === 'bob'
          ? new Response(null, { status: 500 })
          : json({ Items: [] }),
    });
    const cache = new LibraryCache({ jellyfin: client() } as unknown as Registry);
    await expect(cache.get()).rejects.toThrow('HTTP 500');
    jellyfin([movie('a', 1)], { alice: {} });
    expect((await cache.get())?.titles).toHaveLength(1); // a failure is not cached
  });

  it('is empty without Jellyfin', async () => {
    expect(await new LibraryCache({} as Registry).get()).toBeUndefined();
  });
});
