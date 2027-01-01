import type { Db } from '../db/index.js';
import type { DiskUsage } from '../lib/disk.js';

export interface HistoryPoint {
  at: string;
  diskTotal?: number;
  diskUsed?: number;
  mediaBytes?: number;
  torrentBytes?: number;
  orphanBytes?: number;
}

export interface HistorySources {
  disk: () => Promise<DiskUsage>;
  /** undefined while there is no orphan report. */
  orphanBytes: () => number | undefined;
}

export interface Forecast {
  /** Average change of the used space, in bytes per day (negative: space is being freed). */
  perDay: number;
  /** Days until the disk is full at this pace; absent when it is not filling up. */
  daysLeft?: number;
}

const DAY_MS = 86_400_000;
/** Hourly points are kept this long, then one per day. */
const HOURLY_DAYS = 31;
const KEEP_DAYS = 3 * 366;
const FORECAST_DAYS = 30;
const FORECAST_MIN_SPAN_DAYS = 3;

const optional = (v: unknown) => (v === null || v === undefined ? undefined : Number(v));

/** Hourly samples of the storage, for the curves and the "full in N days" forecast. */
export class HistoryStore {
  private running: Promise<void> | undefined;

  constructor(
    private readonly db: Db,
    private readonly sources: HistorySources,
  ) {}

  /** Records the current hour; called again within the hour, it refreshes the same row. */
  sample(now = new Date()): Promise<void> {
    this.running ??= this.doSample(now).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  idle(): Promise<unknown> {
    return this.running?.catch(() => undefined) ?? Promise.resolve();
  }

  private async doSample(now: Date): Promise<void> {
    // An unreadable disk (volume not mounted) leaves a hole in the curve, never a zero.
    const disk = await this.sources.disk().catch(() => undefined);
    const bytes = this.indexBytes();
    const at = `${now.toISOString().slice(0, 13)}:00:00.000Z`;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO metrics_history
           (at, disk_total, disk_used, media_bytes, torrent_bytes, orphan_bytes)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        at,
        disk?.total ?? null,
        disk?.used ?? null,
        bytes?.media ?? null,
        bytes?.torrents ?? null,
        this.sources.orphanBytes() ?? null,
      );
    this.thin(now);
  }

  /** Real space by area: a file hardlinked in both counts once, as media. */
  private indexBytes(): { media: number; torrents: number } | undefined {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS n,
                COALESCE(SUM(CASE WHEN media = 1 THEN size END), 0) AS media,
                COALESCE(SUM(CASE WHEN media = 0 AND torrents = 1 THEN size END), 0) AS torrents
         FROM (SELECT MAX(size) AS size, MAX(area = 'media') AS media,
                      MAX(area = 'torrents') AS torrents
               FROM files GROUP BY dev, ino)`,
      )
      .get();
    if (!r || Number(r.n) === 0) return undefined;
    return { media: Number(r.media), torrents: Number(r.torrents) };
  }

  private thin(now: Date): void {
    const before = (days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();
    this.db
      .prepare(
        `DELETE FROM metrics_history WHERE at < ? AND at NOT IN
           (SELECT MAX(at) FROM metrics_history GROUP BY substr(at, 1, 10))`,
      )
      .run(before(HOURLY_DAYS));
    this.db.prepare('DELETE FROM metrics_history WHERE at < ?').run(before(KEEP_DAYS));
  }

  /** Oldest first. */
  since(days: number, now = new Date()): HistoryPoint[] {
    return this.db
      .prepare('SELECT * FROM metrics_history WHERE at >= ? ORDER BY at')
      .all(new Date(now.getTime() - days * DAY_MS).toISOString())
      .map((r) => ({
        at: String(r.at),
        diskTotal: optional(r.disk_total),
        diskUsed: optional(r.disk_used),
        mediaBytes: optional(r.media_bytes),
        torrentBytes: optional(r.torrent_bytes),
        orphanBytes: optional(r.orphan_bytes),
      }));
  }

  forecast(now = new Date()): Forecast | undefined {
    return forecast(this.since(FORECAST_DAYS, now));
  }
}

/** Least-squares trend of the used space; undefined without enough days to mean anything. */
export function forecast(points: HistoryPoint[]): Forecast | undefined {
  const known = points.flatMap((p) =>
    p.diskUsed === undefined || p.diskTotal === undefined
      ? []
      : [{ x: Date.parse(p.at) / DAY_MS, used: p.diskUsed, total: p.diskTotal }],
  );
  const first = known[0];
  const last = known.at(-1);
  if (!first || !last || last.x - first.x < FORECAST_MIN_SPAN_DAYS) return undefined;
  const meanX = known.reduce((s, p) => s + p.x, 0) / known.length;
  const meanY = known.reduce((s, p) => s + p.used, 0) / known.length;
  let num = 0;
  let den = 0;
  for (const p of known) {
    num += (p.x - meanX) * (p.used - meanY);
    den += (p.x - meanX) ** 2;
  }
  const perDay = num / den;
  if (perDay <= 0) return { perDay };
  return { perDay, daysLeft: Math.max(0, Math.floor((last.total - last.used) / perDay)) };
}
