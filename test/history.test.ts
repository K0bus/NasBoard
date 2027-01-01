import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/index.js';
import { chartGeometry, downsample, niceDomain } from '../src/history/chart.js';
import { forecast, type HistoryPoint, HistoryStore } from '../src/history/store.js';

const DAY = 86_400_000;
const START = Date.parse('2026-12-01T00:00:00Z');
const GIB = 1024 ** 3;
const TIB = 1024 ** 4;

describe('HistoryStore', () => {
  it('keeps one row per hour, counts hardlinks once and never stores a fake zero', async () => {
    const db = openDb(':memory:');
    const file = db.prepare(
      `INSERT INTO files (path, area, dev, ino, nlink, size, mtime_ns, first_seen, updated_at)
       VALUES (?, ?, '1', ?, 1, ?, '0', '', '')`,
    );
    file.run('/d/media/a', 'media', '1', 100);
    file.run('/d/torrents/a', 'torrents', '1', 100);
    file.run('/d/torrents/b', 'torrents', '2', 30);
    let mounted = true;
    const store = new HistoryStore(db, {
      disk: async () => {
        if (!mounted) throw new Error('ENOENT');
        return { total: 1000, used: 400, free: 600 };
      },
      orphanBytes: () => undefined,
    });
    await store.sample(new Date(START + 60_000));
    await store.sample(new Date(START + 50 * 60_000));
    mounted = false;
    await store.sample(new Date(START + 65 * 60_000));
    expect(store.since(30, new Date(START + DAY))).toEqual([
      {
        at: '2026-12-01T00:00:00.000Z',
        diskTotal: 1000,
        diskUsed: 400,
        mediaBytes: 100,
        torrentBytes: 30,
        orphanBytes: undefined,
      },
      expect.objectContaining({ at: '2026-12-01T01:00:00.000Z', diskUsed: undefined }),
    ]);
  });

  it('thins old points to one per day', async () => {
    const db = openDb(':memory:');
    const add = db.prepare('INSERT INTO metrics_history (at, disk_used) VALUES (?, 1)');
    for (let h = 0; h < 48; h++) add.run(new Date(START + h * 3_600_000).toISOString());
    const store = new HistoryStore(db, {
      disk: async () => ({ total: 2, used: 1, free: 1 }),
      orphanBytes: () => 0,
    });
    const now = new Date(START + 60 * DAY);
    await store.sample(now);
    expect(store.since(90, now).map((p) => p.at)).toEqual([
      '2026-12-01T23:00:00.000Z',
      '2026-12-02T23:00:00.000Z',
      '2027-01-30T00:00:00.000Z',
    ]);
  });
});

describe('forecast', () => {
  const points = (days: number, used: (d: number) => number): HistoryPoint[] =>
    Array.from({ length: days + 1 }, (_, d) => ({
      at: new Date(START + d * DAY).toISOString(),
      diskTotal: 1000,
      diskUsed: used(d),
    }));

  it('extrapolates the trend, and says nothing without enough days', () => {
    expect(forecast(points(2, (d) => d))).toBeUndefined();
    const f = forecast(points(10, (d) => 400 + 10 * d));
    expect(f?.perDay).toBeCloseTo(10);
    expect(f?.daysLeft).toBe(50);
    expect(forecast(points(10, (d) => 400 - d))?.daysLeft).toBeUndefined();
    expect(forecast(points(10, () => 400))?.daysLeft).toBeUndefined();
  });
});

describe('chart geometry', () => {
  it('covers the data with round ticks', () => {
    for (const [min, max] of [
      [12.1 * TIB, 12.6 * TIB],
      [0, 0],
      [5 * GIB, 5 * GIB],
      [3, 900 * GIB],
    ] as const) {
      const { low, step } = niceDomain(min, max);
      expect(low).toBeLessThanOrEqual(min);
      expect(low + 2 * step).toBeGreaterThanOrEqual(max);
    }
  });

  it('uses ticks that are round once written in the unit of the values', () => {
    const { low, step } = niceDomain(1.94 * TIB, 2.06 * TIB);
    expect([low / TIB, step / TIB].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([1.9, 0.1]);
  });

  it('draws nothing under two samples and keeps the last one when thinning', () => {
    expect(chartGeometry([])).toBeUndefined();
    expect(chartGeometry([{ x: 1, y: 1 }])).toBeUndefined();
    const many = Array.from({ length: 1000 }, (_, x) => ({ x, y: x }));
    const few = downsample(many);
    expect(few.length).toBeLessThanOrEqual(200);
    expect(few.at(-1)).toEqual({ x: 999, y: 999 });
    expect(chartGeometry(many)?.path).toMatch(/^M0\.00 [\d.]+(L[\d.]+ [\d.]+)+$/);
  });
});
