import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { groupRecent } from '../recent/model.js';
import { RECENT_DAYS, UPCOMING_DAYS } from '../services/media-feed.js';
import { addDays, groupByDay, localDay } from '../upcoming/model.js';
import { RecentPage } from '../views/recent.js';
import { UpcomingPage } from '../views/upcoming.js';

/** Next releases and last imports, for every account. Read only. */
export function registerUpcomingRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/upcoming', async (req, reply) => {
    const today = localDay(Date.now());
    const { items, errors } = await ctx.upcoming.get();
    const html = await (
      <UpcomingPage
        configured={ctx.upcoming.configured}
        today={today}
        days={groupByDay(items, today, addDays(today, UPCOMING_DAYS))}
        errors={errors}
        user={req.user}
      />
    );
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.get('/recent', async (req, reply) => {
    const { items, errors } = await ctx.recent.get();
    const html = await (
      <RecentPage
        configured={ctx.recent.configured}
        days={RECENT_DAYS}
        entries={groupRecent(items)}
        errors={errors}
        user={req.user}
      />
    );
    return reply.type('text/html; charset=utf-8').send(html);
  });
}
