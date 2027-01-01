import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import { requireAdmin } from '../auth/plugin.js';
import type { User } from '../auth/users.js';
import { toCsv } from '../lib/csv.js';
import { idleTitles } from '../library/unwatched.js';
import { IDLE_RANGES, UnwatchedPage, type UnwatchedProps } from '../views/unwatched.js';

const DEFAULT_DAYS = 180;
type Query = { Querystring: { days?: string } };

const daysOf = (raw: string | undefined) =>
  IDLE_RANGES.find((r) => String(r.days) === raw)?.days ?? DEFAULT_DAYS;

/** Movies and series nobody watches, from Jellyfin. Admins only, read only. */
export function registerUnwatchedRoutes(app: FastifyInstance, ctx: AppContext): void {
  const guarded = { preHandler: requireAdmin };

  async function props(days: number, req: FastifyRequest): Promise<UnwatchedProps> {
    try {
      const library = await ctx.libraryCache.get();
      if (!library) return { days, configured: false };
      return {
        days,
        configured: true,
        fetchedAt: library.fetchedAt,
        total: library.titles.length,
        titles: idleTitles(library.titles, days),
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      req.log.warn({ err: error }, 'library read failed');
      return { days, configured: true, error };
    }
  }

  const page = async (req: FastifyRequest<Query>, reply: FastifyReply) => {
    const html = await (
      <UnwatchedPage {...(await props(daysOf(req.query.days), req))} user={req.user as User} />
    );
    return reply.type('text/html; charset=utf-8').send(html);
  };
  app.get<Query>('/services/unwatched', guarded, page);

  app.get<Query>('/services/unwatched.csv', guarded, async (req, reply) => {
    const days = daysOf(req.query.days);
    const { titles, error } = await props(days, req);
    if (!titles) return reply.code(503).send({ error: error ?? 'jellyfin not configured' });
    const csv = toCsv(
      ['type', 'titre', 'taille', 'fichiers', 'vus', 'dernier_ajout', 'derniere_lecture'],
      titles.map((t) => [
        t.kind === 'movie' ? 'film' : 'série',
        t.title,
        t.size,
        t.files,
        t.watchedFiles,
        t.addedAt,
        t.lastPlayedAt,
      ]),
    );
    return reply
      .type('text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="nasboard-peu-regardes-${days}j.csv"`)
      .send(csv);
  });
}
