import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../app.js';

export function registerIndexApi(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/index', async () => ({
    ...ctx.fileIndex.stats(),
    queue: ctx.scanQueue.status(),
    recentScans: ctx.fileIndex.recentScans(10),
  }));

  // Read-only operation (stat only), but it costs disk I/O: will be admin-only once auth lands.
  app.post('/api/index/scan', async (_req, reply) => {
    void ctx.scanQueue.requestFull('manual');
    return reply.code(202).send({ status: 'queued' });
  });
}
