import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { OrphansPage, OrphansSummary } from '../views/orphans.js';

export function registerOrphanRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/orphans', async (req, reply) => {
    const html = await (
      <OrphansPage
        {...ctx.orphans.latest()}
        status={ctx.orphans.status()}
        canAdmin={req.user?.role === 'admin'}
        canDeleteFiles={req.user?.role === 'admin' ? await ctx.remover.writable() : false}
        trashDays={ctx.config.trashDays}
        user={req.user}
      />
    );
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.get<{ Querystring: { details?: string } }>(
    '/fragments/orphans-summary',
    async (req, reply) => {
      const html = await (
        <OrphansSummary
          {...ctx.orphans.latest()}
          status={ctx.orphans.status()}
          detailsLink={req.query.details === '1'}
          canAdmin={req.user?.role === 'admin'}
        />
      );
      return reply.type('text/html; charset=utf-8').send(html);
    },
  );
}
