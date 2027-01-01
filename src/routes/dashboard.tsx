import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { diskUsage } from '../lib/disk.js';
import { DashboardPage } from '../views/dashboard.js';
import { DiskPanel, type DiskPanelProps } from '../views/disk-panel.js';
import { IndexPanel } from '../views/index-panel.js';
import { StatusGrid } from '../views/status-cards.js';

/** Disk usage of DATA_ROOT, plus the database backups for admins. Errors become messages. */
export async function diskPanelProps(ctx: AppContext, canAdmin: boolean): Promise<DiskPanelProps> {
  const props: DiskPanelProps = {};
  try {
    props.disk = await diskUsage(ctx.config.dataRoot);
  } catch (err) {
    props.diskError = (err as NodeJS.ErrnoException).code ?? 'erreur';
  }
  if (canAdmin) {
    const { enabled } = ctx.backups;
    const keepDays = ctx.backups.keepDays;
    try {
      props.backups = { enabled, keepDays, files: enabled ? await ctx.backups.list() : [] };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? 'erreur';
      props.backups = { enabled, keepDays, files: [], error: `dossier illisible (${code})` };
    }
  }
  return props;
}

export function registerDashboardRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/services', async (req, reply) => {
    const canAdmin = req.user?.role === 'admin';
    const html = await (
      <DashboardPage
        statuses={ctx.poller.snapshot()}
        pending={ctx.poller.pending()}
        index={{ stats: ctx.fileIndex.stats(), queue: ctx.scanQueue.status(), canAdmin }}
        disk={await diskPanelProps(ctx, canAdmin)}
        orphans={{ ...ctx.orphans.latest(), status: ctx.orphans.status(), canAdmin }}
        alertCount={canAdmin ? ctx.alerts.active().length : 0}
        unwatchedLink={canAdmin && ctx.registry.jellyfin !== undefined}
        user={req.user}
      />
    );
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.get('/fragments/status', async (_req, reply) => {
    const html = await (
      <StatusGrid statuses={ctx.poller.snapshot()} pending={ctx.poller.pending()} />
    );
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.get('/fragments/index', async (req, reply) => {
    const html = await (
      <IndexPanel
        stats={ctx.fileIndex.stats()}
        queue={ctx.scanQueue.status()}
        canAdmin={req.user?.role === 'admin'}
      />
    );
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.get('/fragments/disk', async (req, reply) => {
    const html = await (<DiskPanel {...(await diskPanelProps(ctx, req.user?.role === 'admin'))} />);
    return reply.type('text/html; charset=utf-8').send(html);
  });
}
