import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { toCsv } from '../lib/csv.js';
import { HistoryPage, RANGES } from '../views/history.js';

const DEFAULT_DAYS = 30;

const daysOf = (raw: string | undefined) =>
  RANGES.find((r) => String(r.days) === raw)?.days ?? DEFAULT_DAYS;

export function registerHistoryRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get<{ Querystring: { days?: string } }>('/services/history', async (req, reply) => {
    const days = daysOf(req.query.days);
    const html = await (
      <HistoryPage
        days={days}
        points={ctx.history.since(days)}
        forecast={ctx.history.forecast()}
        user={req.user}
      />
    );
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.get<{ Querystring: { days?: string } }>('/services/history.csv', async (req, reply) => {
    const days = daysOf(req.query.days);
    const csv = toCsv(
      ['date', 'disque_total', 'disque_utilise', 'medias', 'torrents_seuls', 'orphelins'],
      ctx.history
        .since(days)
        .map((p) => [p.at, p.diskTotal, p.diskUsed, p.mediaBytes, p.torrentBytes, p.orphanBytes]),
    );
    return reply
      .type('text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="nasboard-stockage-${days}j.csv"`)
      .send(csv);
  });
}
