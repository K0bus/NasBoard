import { buildActivity } from '../activity/model.js';
import type { AppContext } from '../app.js';
import { diskUsage } from '../lib/disk.js';
import type { AlertRules, Observations } from './rules.js';

/** Background checks may reuse what the pages fetched a little earlier. */
const ACTIVITY_MAX_AGE = 60_000;
const CONTAINERS_MAX_AGE = 5 * 60_000;

type Sources = Omit<AppContext, 'alerts' | 'summary'>;

/** Space every orphan would give back, or undefined without a report. */
export function orphanBytes(ctx: Pick<Sources, 'orphans'>): number | undefined {
  const s = ctx.orphans.latest().report?.summary;
  return s ? s.torrentFreeableBytes + s.mediaOrphanBytes + s.strayBytes : undefined;
}

async function backupState(ctx: Sources): Promise<Observations['backup']> {
  if (!ctx.backups.enabled) return undefined;
  const files = await ctx.backups.list().catch(() => []);
  return { latest: files[0]?.createdAt ?? null };
}

/** Reads only what the enabled rules need. */
export async function observe(ctx: Sources, rules: AlertRules): Promise<Observations> {
  const { registry } = ctx;
  const seen: Observations = {
    services: {
      configured: registry.all.map((s) => s.id),
      statuses: ctx.poller.snapshot(),
    },
  };
  if (rules.diskPercent > 0) {
    seen.disk = await diskUsage(ctx.config.dataRoot).catch(() => undefined);
  }
  if (rules.jobs) {
    seen.scanError = ctx.fileIndex.stats().lastFullScan?.error ?? null;
    if (registry.mediaManagers.length === 0) seen.orphanError = null;
    else if (!ctx.orphans.status().running) {
      seen.orphanError = ctx.orphans.recentRuns(1)[0]?.error ?? null;
    }
    seen.backup = await backupState(ctx);
  }
  if (rules.containers) {
    if (!registry.arcane) seen.containers = [];
    else {
      const docker = await ctx.containersCache.get(Date.now(), CONTAINERS_MAX_AGE);
      if (!docker.error) seen.containers = docker.containers;
    }
  }
  if (rules.stuck) {
    const activity = await ctx.activityCache.get(Date.now(), ACTIVITY_MAX_AGE);
    seen.stuck = {
      items: buildActivity(activity, rules.stuckHours).stuck,
      unreadable: [
        ...(activity.torrents?.error ? ['torrent:'] : []),
        ...activity.queues.filter((q) => q.result.error).map((q) => `queue:${q.id}:`),
      ],
    };
  }
  if (rules.orphanGb > 0) seen.orphanBytes = orphanBytes(ctx);
  return seen;
}
