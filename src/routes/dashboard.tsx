import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { DashboardPage } from '../views/dashboard.js';
import { StatusGrid } from '../views/status-cards.js';

export function registerDashboardRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/', async (_req, reply) => {
    const html = await (
      <DashboardPage statuses={ctx.poller.snapshot()} pending={ctx.poller.pending()} />
    );
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.get('/fragments/status', async (_req, reply) => {
    const html = await (
      <StatusGrid statuses={ctx.poller.snapshot()} pending={ctx.poller.pending()} />
    );
    return reply.type('text/html; charset=utf-8').send(html);
  });
}
