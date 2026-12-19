import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../app.js';
import { requireAdmin } from '../../auth/plugin.js';
import { type DiskUsage, diskUsage } from '../../lib/disk.js';

export function registerIndexApi(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/index', async () => ({
    ...ctx.fileIndex.stats(),
    disk: await diskUsage(ctx.config.dataRoot).catch((): DiskUsage | null => null),
    queue: ctx.scanQueue.status(),
    recentScans: ctx.fileIndex.recentScans(10),
  }));

  // Read-only operation (stat only), but it costs disk I/O: admin only.
  app.post('/api/index/scan', { preHandler: requireAdmin }, async (_req, reply) => {
    void ctx.scanQueue.requestFull('manual');
    return reply.code(202).send({ status: 'queued' });
  });
}
