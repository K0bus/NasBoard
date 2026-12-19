import { mapLimit } from '../connectors/http.js';
import type { Db } from '../db/index.js';
import type { FileIndex } from '../index/file-index.js';
import type { Registry } from '../services/registry.js';
import {
  computeOrphans,
  type OrphanReport,
  type ReferencedInput,
  type TorrentInput,
} from './compute.js';
import { applyPolicies, type Policies } from './policy.js';

interface Logger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface OrphanRun {
  id: number;
  reason: string;
  startedAt: string;
  durationMs?: number;
  summary?: OrphanReport['summary'];
  error?: string;
}

/** Refuse a report when more than this share of the *arr files is not in the index. */
const MAX_MISSING_RATIO = 0.2;

/**
 * Gathers the *arr and torrent data, computes the orphans against the file index and stores the
 * report. Any failing source aborts the run: a partial view would label live files as orphans.
 */
export class OrphanService {
  private chain: Promise<unknown> = Promise.resolve();
  private pending = false;
  private waiting: Promise<OrphanRun> | undefined;
  private running = false;

  constructor(
    private readonly db: Db,
    private readonly registry: Registry,
    private readonly index: FileIndex,
    private readonly log: Logger,
    /** Keep list, keep tag and seed rules, read on every access (they change without a recompute). */
    private readonly policies: () => Policies = () => ({ keeps: [], seedRules: [] }),
  ) {}

  status(): { running: boolean; pending: boolean } {
    return { running: this.running, pending: this.pending };
  }

  /**
   * Queues a computation. Requests made while one is waiting are merged into it and get its
   * result: a caller always sees a run that started after its request.
   */
  request(reason: string): Promise<OrphanRun | undefined> {
    if (this.waiting) return this.waiting;
    this.pending = true;
    const task = async () => {
      this.pending = false;
      this.waiting = undefined;
      return this.run(reason);
    };
    const next = this.chain.then(task, task);
    this.waiting = next;
    this.chain = next.catch(() => undefined);
    return next;
  }

  async idle(): Promise<void> {
    await this.chain;
  }

  latest(): { report?: OrphanReport; lastRun?: OrphanRun } {
    const row = this.db
      .prepare(
        'SELECT report FROM orphan_reports WHERE report IS NOT NULL ORDER BY id DESC LIMIT 1',
      )
      .get() as { report: string } | undefined;
    return {
      report: row
        ? applyPolicies(JSON.parse(row.report) as OrphanReport, this.policies())
        : undefined,
      lastRun: this.recentRuns(1)[0],
    };
  }

  recentRuns(limit = 10): OrphanRun[] {
    return (
      this.db
        .prepare(
          'SELECT id, reason, started_at, duration_ms, summary, error FROM orphan_reports ORDER BY id DESC LIMIT ?',
        )
        .all(limit) as {
        id: number;
        reason: string;
        started_at: string;
        duration_ms: number | null;
        summary: string | null;
        error: string | null;
      }[]
    ).map((r) => ({
      id: r.id,
      reason: r.reason,
      startedAt: r.started_at,
      durationMs: r.duration_ms ?? undefined,
      summary: r.summary ? JSON.parse(r.summary) : undefined,
      error: r.error ?? undefined,
    }));
  }

  private async run(reason: string): Promise<OrphanRun> {
    this.running = true;
    const startedAt = new Date().toISOString();
    const t0 = performance.now();
    const { id } = this.db
      .prepare('INSERT INTO orphan_reports (reason, started_at) VALUES (?, ?) RETURNING id')
      .get(reason, startedAt) as { id: number };
    try {
      const report = await this.compute();
      const durationMs = Math.round(performance.now() - t0);
      this.db.exec('BEGIN');
      try {
        this.db.prepare('UPDATE orphan_reports SET report = NULL WHERE report IS NOT NULL').run();
        this.db
          .prepare(
            'UPDATE orphan_reports SET duration_ms = ?, summary = ?, report = ? WHERE id = ?',
          )
          .run(durationMs, JSON.stringify(report.summary), JSON.stringify(report), id);
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
      this.log.info({ reason, ms: durationMs, ...report.summary }, 'orphans computed');
      return { id, reason, startedAt, durationMs, summary: report.summary };
    } catch (err) {
      const durationMs = Math.round(performance.now() - t0);
      const error = err instanceof Error ? err.message : String(err);
      this.db
        .prepare('UPDATE orphan_reports SET duration_ms = ?, error = ? WHERE id = ?')
        .run(durationMs, error, id);
      this.log.error({ reason, err: error }, 'orphan computation failed');
      return { id, reason, startedAt, durationMs, error };
    } finally {
      this.running = false;
    }
  }

  private async compute(): Promise<OrphanReport> {
    const stats = this.index.stats();
    if (!stats.lastFullScan || stats.lastFullScan.error) {
      throw new Error("l'index des fichiers n'a pas encore de scan complet réussi");
    }
    const { mediaManagers, torrentClient } = this.registry;
    if (mediaManagers.length === 0) {
      throw new Error('ni Radarr ni Sonarr ne sont configurés');
    }

    const [perManager, torrents] = await Promise.all([
      Promise.all(
        mediaManagers.map(async (m) => {
          const [files, queue, categories] = await Promise.all([
            m.listReferencedFiles(),
            m.queue(),
            m.downloadCategories(),
          ]);
          return { id: m.id, files, queue, categories };
        }),
      ),
      torrentClient ? this.loadTorrents() : Promise.resolve([] as TorrentInput[]),
    ]);

    const referenced: ReferencedInput[] = perManager.flatMap((m) =>
      m.files.map((f) => ({ path: f.path, service: m.id, itemTitle: f.itemTitle })),
    );
    for (const m of perManager) {
      if (m.files.length === 0 && stats.byArea.media.files > 0) {
        // An empty library next to a populated media area is a misconfiguration, not a purge.
        throw new Error(`${m.id} ne référence aucun fichier : calcul annulé par prudence`);
      }
    }
    const pendingDownloadIds = new Set(
      perManager.flatMap((m) => m.queue.map((q) => q.downloadId?.toLowerCase() ?? '')),
    );
    pendingDownloadIds.delete('');
    const categories = [...new Set(perManager.flatMap((m) => m.categories))];

    const report = computeOrphans({
      index: this.index,
      referenced,
      torrents,
      pendingDownloadIds,
      managedCategories: categories.length > 0 ? categories : undefined,
    });
    if (!torrentClient) {
      // Without a torrent client every torrent file would look stray: say nothing about them.
      report.strayFiles = [];
      report.summary.strayFiles = 0;
      report.summary.strayBytes = 0;
    } else if (torrents.length === 0 && stats.byArea.torrents.files > 0) {
      // Same reasoning as an empty *arr library: a client that lists nothing is suspect.
      throw new Error(
        'le client torrent ne liste aucun torrent alors que les dossiers de torrents sont remplis : calcul annulé par prudence',
      );
    }
    const missing = report.sources.referencedMissing;
    if (referenced.length > 0 && missing / referenced.length > MAX_MISSING_RATIO) {
      throw new Error(
        `${missing} des ${referenced.length} fichiers des *arr sont absents de l'index (correspondances de chemins, Administration › Général ?)`,
      );
    }
    return report;
  }

  private async loadTorrents(): Promise<TorrentInput[]> {
    const client = this.registry.torrentClient;
    if (!client) return [];
    const list = await client.listTorrents();
    return mapLimit(list, 8, async (torrent) => ({
      torrent,
      files: await client.listFiles(torrent.hash),
    }));
  }
}
