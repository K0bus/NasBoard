import { describe, expect, it } from 'vitest';
import { createPathMapper, joinRemote } from '../src/lib/paths.js';

describe('createPathMapper', () => {
  const map = createPathMapper([
    { from: '/downloads', to: '/data/torrents' },
    { from: '/downloads/tv', to: '/data/torrents/series' },
  ]);

  it('uses the longest matching prefix', () => {
    expect(map('/downloads/tv/a.mkv')).toBe('/data/torrents/series/a.mkv');
    expect(map('/downloads/movies/b.mkv')).toBe('/data/torrents/movies/b.mkv');
    expect(map('/downloads')).toBe('/data/torrents');
  });

  it('does not match partial directory names', () => {
    expect(map('/downloads2/x')).toBe('/downloads2/x');
  });

  it('is the identity without mappings', () => {
    expect(createPathMapper([])('/data/media/x')).toBe('/data/media/x');
  });
});

describe('joinRemote', () => {
  it('joins without doubling slashes', () => {
    expect(joinRemote('/data/torrents/', '/a/b.mkv')).toBe('/data/torrents/a/b.mkv');
  });
});
