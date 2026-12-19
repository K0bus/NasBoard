import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../app.js';
import { requireAdmin } from '../../auth/plugin.js';

export function registerOrphansApi(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/orphans', async () => {
    const { report, lastRun } = ctx.orphans.latest();
    return { status: ctx.orphans.status(), lastRun, report };
  });

  app.get('/api/orphans/runs', async () => ctx.orphans.recentRuns(20));

  // Read-only (lists files and torrents), but queries every service: admin only.
  app.post('/api/orphans/compute', { preHandler: requireAdmin }, async (_req, reply) => {
    void ctx.orphans.request('manual');
    return reply.code(202).send({ status: 'queued' });
  });
}
