import { orphanBytes } from '../alerts/observe.js';
import type { AppContext } from '../app.js';
import { countRecent } from '../recent/model.js';
import { addDays, groupByDay, localDay } from '../upcoming/model.js';
import type { SummaryInput } from './model.js';

const WEEK_MS = 7 * 86_400_000;

export async function collectSummary(
  ctx: Omit<AppContext, 'summary'>,
  now = Date.now(),
): Promise<SummaryInput> {
  const [recent, upcoming] = await Promise.all([ctx.recent.get(now), ctx.upcoming.get(now)]);
  const complete = (feed: typeof recent | typeof upcoming, configured: boolean) =>
    configured && feed.errors.length === 0;
  const today = localDay(now);
  const updates = ctx.poller.snapshot().find((s) => s.service === 'arcane' && s.online)
    ?.metrics.updates;
  return {
    history: ctx.history.since(7, new Date(now)),
    forecast: ctx.history.forecast(new Date(now)),
    // A partial count would be wrong: no line rather than a false one.
    added: complete(recent, ctx.recent.configured)
      ? countRecent(recent.items, now - WEEK_MS)
      : undefined,
    upcoming: complete(upcoming, ctx.upcoming.configured)
      ? groupByDay(upcoming.items, today, addDays(today, 7)).reduce(
          (n, d) => n + d.entries.length,
          0,
        )
      : undefined,
    orphanBytes: orphanBytes(ctx),
    updates: typeof updates === 'number' ? updates : undefined,
    alerts: { raised: ctx.alerts.raisedSince(now - WEEK_MS), open: ctx.alerts.active(now).length },
  };
}
