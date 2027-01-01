import type { FastifyInstance, FastifyReply } from 'fastify';
import { buildActivity } from '../activity/model.js';
import type { AppContext } from '../app.js';
import { ActivityContent, ActivityPage, type ActivityProps } from '../views/activity.js';

const html = (reply: FastifyReply, body: Promise<string> | string) =>
  reply.type('text/html; charset=utf-8').send(body);

/** Downloads, playback and stuck items, live. Read only, for every account. */
export function registerActivityRoutes(app: FastifyInstance, ctx: AppContext): void {
  async function props(canAdmin: boolean): Promise<ActivityProps> {
    const snapshot = await ctx.activityCache.get();
    const seerr = ctx.poller.snapshot().find((s) => s.service === 'seerr');
    return {
      snapshot,
      model: buildActivity(snapshot, ctx.settings.get().alerts.stuckHours),
      pendingRequests: Number(seerr?.metrics.pending ?? 0),
      canAdmin,
    };
  }

  app.get('/activity', async (req, reply) =>
    html(reply, <ActivityPage {...(await props(req.user?.role === 'admin'))} user={req.user} />),
  );
  app.get('/fragments/activity', async (req, reply) =>
    html(reply, <ActivityContent {...(await props(req.user?.role === 'admin'))} />),
  );
}
