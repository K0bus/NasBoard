import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';

/** Liveness probe for Docker: the process answers and the database is readable. */
export function registerHealthRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/healthz', { logLevel: 'warn' }, async (_req, reply) => {
    try {
      ctx.db.prepare('SELECT 1').get();
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'error' });
    }
  });
}
