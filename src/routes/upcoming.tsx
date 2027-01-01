import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { UPCOMING_DAYS } from '../services/upcoming-cache.js';
import { addDays, groupByDay, localDay } from '../upcoming/model.js';
import { UpcomingPage } from '../views/upcoming.js';

/** Next releases, for every account. Read only. */
export function registerUpcomingRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/upcoming', async (req, reply) => {
    const today = localDay(Date.now());
    const { releases, errors } = await ctx.upcomingCache.get();
    const html = await (
      <UpcomingPage
        configured={ctx.upcomingCache.configured}
        today={today}
        days={groupByDay(releases, today, addDays(today, UPCOMING_DAYS))}
        errors={errors}
        user={req.user}
      />
    );
    return reply.type('text/html; charset=utf-8').send(html);
  });
}
