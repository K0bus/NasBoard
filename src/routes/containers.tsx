import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppContext } from '../app.js';
import { requireAdmin } from '../auth/plugin.js';
import type { User } from '../auth/users.js';
import { buildContainersModel } from '../containers/model.js';
import { ContainersContent, ContainersPage, type ContainersProps } from '../views/containers.js';

const html = (reply: FastifyReply, body: Promise<string> | string) =>
  reply.type('text/html; charset=utf-8').send(body);

/** Docker containers grouped by Compose project, read from Arcane. Admins only. */
export function registerContainerRoutes(app: FastifyInstance, ctx: AppContext): void {
  const guarded = { preHandler: requireAdmin };

  async function props(): Promise<ContainersProps> {
    const snapshot = await ctx.containersCache.get();
    const { projects, containers } = snapshot;
    return {
      configured: ctx.containersCache.configured,
      model: projects && containers ? buildContainersModel({ projects, containers }) : undefined,
      error: snapshot.error,
      fetchedAt: snapshot.fetchedAt,
    };
  }

  app.get('/containers', guarded, async (req, reply) =>
    html(reply, <ContainersPage {...(await props())} user={req.user as User} />),
  );
  app.get('/fragments/containers', guarded, async (_req, reply) =>
    html(reply, <ContainersContent {...(await props())} />),
  );
}
