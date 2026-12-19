import { randomBytes } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import type { AuditLog } from '../auth/audit.js';
import type { User } from '../auth/users.js';
import { mapLimit } from '../connectors/http.js';
import type { TorrentClient } from '../connectors/types.js';
import type { Db } from '../db/index.js';
import type { FileIndex } from '../index/file-index.js';
import type { ScanQueue } from '../index/scan-queue.js';
import type { OrphanService } from '../orphans/service.js';
import {
  buildItems,
  type ItemKind,
  type PlanItem,
  type PlanPreview,
  preview,
  type TorrentMode,
} from './plan.js';
import type { FileRemover } from './trash.js';

interface Logger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

const PLAN_TTL_MS = 15 * 60_000;

export class DeletionError extends Error {}

export interface StoredPlan {
  id: string;
  userId: number;
  createdAt: string;
  expiresAt: string;
  items: PlanItem[];
  executedAt?: string;
  torrentMode?: TorrentMode;
  trashBatch?: string;
}

export interface ItemResult {
  kind: ItemKind;
  target: string;
  bytes: number;
  status: 'done' | 'skipped' | 'failed';
  mode?: string;
  message?: string;
}

export interface JournalRun {
  planId: string;
  at: string;
  username: string;
  results: ItemResult[];
}

/**
 * Manual deletions, admin only, never automatic: a previewed plan is executed at most once,
 * after a fresh rescan and orphan computation prove each item is still an orphan.
 */
export class DeletionService {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly db: Db,
    private readonly deps: {
      index: FileIndex;
      scanQueue: ScanQueue;
      orphans: OrphanService;
      /** Read at use: the connector can change from /admin. */
      torrentClient: () => TorrentClient | undefined;
      remover: FileRemover;
      audit: AuditLog;
      log: Logger;
      /** How long to wait for the torrent client to remove the data (it does so in background). */
      dataSettleMs?: number;
    },
  ) {}

  /** Live torrent file lists (the report only keeps verdicts). */
  private async torrentFiles(hashes: string[]): Promise<Map<string, string[]>> {
    const client = this.deps.torrentClient();
    const map = new Map<string, string[]>();
    if (!client || hashes.length === 0) return map;
    await mapLimit(hashes, 6, async (h) => {
      map.set(
        h,
        (await client.listFiles(h)).map((f) => f.path),
      );
    });
    return map;
  }

  async createPlan(
    user: User,
    selection: { kind: ItemKind; key: string }[],
  ): Promise<{ plan: StoredPlan; preview: PlanPreview }> {
    const { report } = this.deps.orphans.latest();
    if (!report) throw new DeletionError("Aucun rapport d'orphelins : lancez d'abord un calcul.");
    if (selection.length === 0) throw new DeletionError('Rien de sélectionné.');
    if (selection.length > 500) throw new DeletionError('500 éléments au plus par suppression.');
    const orphanHashes = selection
      .filter((s) => s.kind === 'torrent')
      .map((s) => s.key)
      .filter((h) => report.torrents.some((t) => t.hash === h && t.status === 'orphan'));
    const files = await this.torrentFiles(orphanHashes);
    const p = preview(this.deps.index, report, selection, (h) => files.get(h) ?? []);
    if (p.items.length === 0) {
      throw new DeletionError("Aucun des éléments choisis n'est encore orphelin.");
    }
    const now = new Date();
    const plan: StoredPlan = {
      id: randomBytes(16).toString('hex'),
      userId: user.id,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + PLAN_TTL_MS).toISOString(),
      items: p.items,
    };
    this.db
      .prepare(
        'INSERT INTO deletion_plans (id, user_id, created_at, expires_at, items) VALUES (?, ?, ?, ?, ?)',
      )
      .run(plan.id, plan.userId, plan.createdAt, plan.expiresAt, JSON.stringify(plan.items));
    return { plan, preview: p };
  }

  getPlan(id: string): StoredPlan | undefined {
    if (!/^[0-9a-f]{32}$/.test(id)) return undefined;
    const r = this.db.prepare('SELECT * FROM deletion_plans WHERE id = ?').get(id) as
      | {
          id: string;
          user_id: number;
          created_at: string;
          expires_at: string;
          items: string;
          executed_at: string | null;
          torrent_mode: TorrentMode | null;
          trash_batch: string | null;
        }
      | undefined;
    if (!r) return undefined;
    return {
      id: r.id,
      userId: r.user_id,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      items: JSON.parse(r.items),
      executedAt: r.executed_at ?? undefined,
      torrentMode: r.torrent_mode ?? undefined,
      trashBatch: r.trash_batch ?? undefined,
    };
  }

  /** Recomputes the preview of a stored plan (for the confirmation page). */
  previewOf(plan: StoredPlan): PlanPreview {
    const { report } = this.deps.orphans.latest();
    const files = new Map(
      plan.items.filter((i) => i.kind === 'torrent').map((i) => [i.key, i.paths]),
    );
    if (!report) throw new DeletionError("Aucun rapport d'orphelins.");
    return preview(this.deps.index, report, plan.items, (h) => files.get(h) ?? []);
  }

  /** One execution at a time, whoever asks. */
  execute(id: string, user: User, mode: TorrentMode, ip?: string): Promise<ItemResult[]> {
    const run = () => this.run(id, user, mode, ip);
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }

  async idle(): Promise<void> {
    await this.chain;
  }

  private async run(id: string, user: User, mode: TorrentMode, ip?: string): Promise<ItemResult[]> {
    const plan = this.getPlan(id);
    if (!plan || plan.userId !== user.id) throw new DeletionError('Plan de suppression inconnu.');
    if (plan.executedAt) throw new DeletionError('Ce plan a déjà été exécuté.');
    if (Date.now() > Date.parse(plan.expiresAt)) {
      throw new DeletionError("L'aperçu a expiré : préparez à nouveau la suppression.");
    }
    const batch = this.deps.remover.newBatchName(plan.id);
    // Claim the plan first: a double submit cannot run it twice.
    const claimed = this.db
      .prepare(
        'UPDATE deletion_plans SET executed_at = ?, torrent_mode = ? WHERE id = ? AND executed_at IS NULL',
      )
      .run(new Date().toISOString(), mode, plan.id);
    if (claimed.changes !== 1) throw new DeletionError('Ce plan a déjà été exécuté.');

    const allPaths = plan.items.flatMap((i) => i.paths);
    const results: ItemResult[] = [];
    const record = (item: PlanItem, r: Omit<ItemResult, 'kind' | 'target' | 'bytes'>) =>
      results.push({ kind: item.kind, target: item.label, bytes: item.size, ...r });

    // 1. Fresh facts: rescan what is about to go, then recompute the orphans.
    await this.deps.scanQueue.scanNow(allPaths, 'pre-delete');
    const check = await this.deps.orphans.request('pre-delete');
    const { report } = this.deps.orphans.latest();
    if (!check || check.error || !report) {
      for (const item of plan.items) {
        record(item, {
          status: 'skipped',
          message: `vérification impossible : ${check?.error ?? 'pas de rapport'}`,
        });
      }
      return this.finish(plan, user, results, undefined, ip, allPaths);
    }
    const planned = new Map(plan.items.map((i) => [`${i.kind}:${i.key}`, i]));
    const fresh = buildItems(report, plan.items, (h) => planned.get(`torrent:${h}`)?.paths ?? []);
    const stillOrphan = new Set(fresh.items.map((i) => `${i.kind}:${i.key}`));
    const freshStray = new Map(report.strayFiles.map((g) => [g.path, new Set(g.paths)]));

    // 2. Torrents, in one call to the client.
    const torrents = plan.items.filter((i) => i.kind === 'torrent');
    const deletable = torrents.filter((i) => stillOrphan.has(`torrent:${i.key}`));
    for (const item of torrents) {
      if (!deletable.includes(item))
        record(item, { status: 'skipped', message: "n'est plus orphelin" });
    }
    if (deletable.length > 0) {
      const client = this.deps.torrentClient();
      try {
        if (!client) throw new Error('aucun client torrent configuré');
        await client.deleteTorrents(
          deletable.map((i) => i.key),
          mode === 'with-data',
        );
        // The client answers before removing the data, and fails silently when it may not
        // (permissions): check that the files are really gone instead of trusting it.
        const left =
          mode === 'with-data'
            ? await this.remainingFiles(deletable.flatMap((i) => i.paths))
            : new Set<string>();
        for (const item of deletable) {
          const kept = item.paths.filter((p) => left.has(p));
          if (kept.length === 0) {
            record(item, { status: 'done', mode });
          } else {
            record(item, {
              status: 'failed',
              mode,
              message: `torrent retiré, mais le client n'a pas effacé ${kept.length}/${item.paths.length} fichier(s) (droits du client torrent sur le dossier ?) : ils apparaîtront en fichiers sans torrent`,
            });
          }
        }
      } catch (err) {
        for (const item of deletable) {
          record(item, { status: 'failed', mode, message: (err as Error).message });
        }
      }
    }

    // 3. Files NasBoard removes itself (trash, or unlink when the trash keeps 0 days).
    const fileItems = plan.items.filter((i) => i.kind !== 'torrent');
    const writable = fileItems.length > 0 && (await this.deps.remover.writable());
    let usedTrash = false;
    for (const item of fileItems) {
      if (!stillOrphan.has(`${item.kind}:${item.key}`)) {
        record(item, { status: 'skipped', message: "n'est plus orphelin" });
        continue;
      }
      if (item.kind === 'stray') {
        const now = freshStray.get(item.key);
        if (!now || item.paths.some((p) => !now.has(p))) {
          record(item, { status: 'skipped', message: 'contenu modifié depuis l’aperçu' });
          continue;
        }
      }
      if (!writable) {
        record(item, { status: 'failed', message: '/data est monté en lecture seule' });
        continue;
      }
      let removed = 0;
      let how: string | undefined;
      const errors: string[] = [];
      for (const path of item.paths) {
        const e = this.deps.index.get(path);
        if (!e) {
          errors.push(`${path} : absent de l'index`);
          continue;
        }
        try {
          how = await this.deps.remover.remove(path, e, batch);
          if (how === 'trash') usedTrash = true;
          removed++;
        } catch (err) {
          errors.push(`${path} : ${(err as Error).message}`);
        }
      }
      record(item, {
        status: removed === item.paths.length ? 'done' : 'failed',
        mode: how,
        message:
          errors.length > 0
            ? `${removed}/${item.paths.length} fichier(s) supprimé(s) ; ${errors.slice(0, 3).join(' ; ')}`
            : undefined,
      });
    }
    return this.finish(plan, user, results, usedTrash ? batch : undefined, ip, allPaths);
  }

  /** Paths still present once the client had time to delete them. */
  private async remainingFiles(paths: string[]): Promise<Set<string>> {
    const deadline = Date.now() + (this.deps.dataSettleMs ?? 15_000);
    let left = paths;
    for (;;) {
      const exists = await Promise.all(
        left.map((p) =>
          lstat(p).then(
            () => true,
            () => false,
          ),
        ),
      );
      left = left.filter((_, i) => exists[i]);
      if (left.length === 0 || Date.now() >= deadline) return new Set(left);
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  private async finish(
    plan: StoredPlan,
    user: User,
    results: ItemResult[],
    batch: string | undefined,
    ip: string | undefined,
    paths: string[],
  ): Promise<ItemResult[]> {
    const at = new Date().toISOString();
    const insert = this.db.prepare(
      'INSERT INTO deletions (plan_id, at, username, kind, target, mode, bytes, status, message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const r of results) {
      insert.run(
        plan.id,
        at,
        user.username,
        r.kind,
        r.target,
        r.mode ?? null,
        r.bytes,
        r.status,
        r.message ?? null,
      );
    }
    if (batch) {
      this.db.prepare('UPDATE deletion_plans SET trash_batch = ? WHERE id = ?').run(batch, plan.id);
    }
    const count = (s: ItemResult['status']) => results.filter((r) => r.status === s).length;
    const summary = `${count('done')} supprimé(s), ${count('skipped')} ignoré(s), ${count('failed')} en échec`;
    this.deps.audit.record('delete', { username: user.username, detail: summary, ip });
    this.deps.log.info(
      {
        plan: plan.id,
        user: user.username,
        ...{ done: count('done'), skipped: count('skipped'), failed: count('failed') },
      },
      'deletion executed',
    );
    // 4. Bring the index and the report up to date (not awaited by the caller's page).
    void this.deps.scanQueue
      .scanNow(paths, 'post-delete')
      .then(() => this.deps.orphans.request('post-delete'));
    return results;
  }

  journal(limit = 20): JournalRun[] {
    const plans = this.db
      .prepare(
        'SELECT DISTINCT plan_id, max(at) AS at, username FROM deletions GROUP BY plan_id ORDER BY at DESC LIMIT ?',
      )
      .all(limit) as { plan_id: string; at: string; username: string }[];
    const rows = this.db.prepare('SELECT * FROM deletions WHERE plan_id = ? ORDER BY id');
    return plans.map((p) => ({
      planId: p.plan_id,
      at: p.at,
      username: p.username,
      results: (
        rows.all(p.plan_id) as {
          kind: ItemKind;
          target: string;
          bytes: number;
          status: ItemResult['status'];
          mode: string | null;
          message: string | null;
        }[]
      ).map((r) => ({
        kind: r.kind,
        target: r.target,
        bytes: r.bytes,
        status: r.status,
        mode: r.mode ?? undefined,
        message: r.message ?? undefined,
      })),
    }));
  }

  resultsOf(planId: string): ItemResult[] {
    return this.journal(200).find((r) => r.planId === planId)?.results ?? [];
  }
}
