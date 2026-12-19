import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../app.js';

export function registerStatusApi(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/status', async () => ({
    services: ctx.poller.snapshot(),
    pending: ctx.poller.pending().map((s) => s.id),
  }));
}
