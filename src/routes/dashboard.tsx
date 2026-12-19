import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { DashboardPage } from '../views/dashboard.js';
import { IndexPanel } from '../views/index-panel.js';
import { StatusGrid } from '../views/status-cards.js';

export function registerDashboardRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/services', async (req, reply) => {
    const canAdmin = req.user?.role === 'admin';
    const html = await (
      <DashboardPage
        statuses={ctx.poller.snapshot()}
        pending={ctx.poller.pending()}
        index={{ stats: ctx.fileIndex.stats(), queue: ctx.scanQueue.status(), canAdmin }}
        orphans={{ ...ctx.orphans.latest(), status: ctx.orphans.status(), canAdmin }}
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
}
