import { describe, expect, it, vi } from 'vitest';
import type { FileIndex, ScanResult } from '../src/index/file-index.js';
import { ScanQueue } from '../src/index/scan-queue.js';

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function fakeIndex() {
  const result = (kind: 'full' | 'targeted', scope: string[], reason: string): ScanResult => ({
    id: 1,
    kind,
    reason,
    scope,
    startedAt: new Date().toISOString(),
    durationMs: 1,
    seen: 0,
    added: 0,
    changed: 0,
    removed: 0,
    errors: 0,
  });
  return {
    scan: vi.fn(async (paths: string[], reason: string) => result('targeted', paths, reason)),
    scanAll: vi.fn(async (reason: string) => result('full', ['/data'], reason)),
    stats: vi.fn(() => ({})),
  };
}

describe('ScanQueue', () => {
  it('merges targeted requests arriving within the debounce window', async () => {
    const index = fakeIndex();
    const q = new ScanQueue(
      index as unknown as FileIndex,
      { intervalMinutes: 0, debounceMs: 20 },
      log,
    );
    const a = q.requestPaths(['/data/media/a'], 'sonarr:Download');
    const b = q.requestPaths(['/data/media/b', '/data/media/a'], 'sonarr:Download');
    await Promise.all([a, b]);
    expect(index.scan).toHaveBeenCalledTimes(1);
    expect(index.scan).toHaveBeenCalledWith(['/data/media/a', '/data/media/b'], 'sonarr:Download');
  });

  it('lets a full scan absorb pending targeted requests', async () => {
    const index = fakeIndex();
    const q = new ScanQueue(
      index as unknown as FileIndex,
      { intervalMinutes: 0, debounceMs: 50 },
      log,
    );
    const targeted = q.requestPaths(['/data/media/a'], 'webhook');
    await q.requestFull('manual');
    expect((await targeted)?.kind).toBe('full');
    expect(index.scanAll).toHaveBeenCalledWith('manual');
    await new Promise((r) => setTimeout(r, 80));
    expect(index.scan).not.toHaveBeenCalled();
  });

  it('runs a startup scan only when the last full scan is too old', async () => {
    const index = fakeIndex();
    index.stats.mockReturnValue({ lastFullScan: { startedAt: new Date().toISOString() } });
    const q = new ScanQueue(index as unknown as FileIndex, { intervalMinutes: 60 }, log);
    q.start();
    q.stop();
    await q.idle();
    expect(index.scanAll).not.toHaveBeenCalled();

    index.stats.mockReturnValue({
      lastFullScan: { startedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() },
    });
    const q2 = new ScanQueue(index as unknown as FileIndex, { intervalMinutes: 60 }, log);
    q2.start();
    q2.stop();
    await q2.idle();
    expect(index.scanAll).toHaveBeenCalledWith('startup');
  });
});
