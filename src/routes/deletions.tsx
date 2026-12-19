import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import { requireAdmin } from '../auth/plugin.js';
import type { User } from '../auth/users.js';
import { parseSelection, type TorrentMode } from '../deletions/plan.js';
import { DeletionError } from '../deletions/service.js';
import { CONFIRM_WORD, JournalPage, PreviewPage, ResultPage } from '../views/deletions.js';

const html = (reply: FastifyReply, code: number, body: Promise<string> | string) =>
  reply.code(code).type('text/html; charset=utf-8').send(body);

/** Deletions: admin only, always preview -> typed confirmation -> execution. */
export function registerDeletionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const guarded = { preHandler: requireAdmin };

  async function journal(
    req: FastifyRequest,
    reply: FastifyReply,
    code: number,
    notice: { error?: string; ok?: string } = {},
  ) {
    return html(
      reply,
      code,
      <JournalPage
        user={req.user as User}
        journal={ctx.deletions.journal(20)}
        trash={await ctx.remover.batches()}
        trashDays={ctx.remover.trashDays}
        {...notice}
      />,
    );
  }

  app.post<{ Body: { item?: string | string[] } }>(
    '/deletions/preview',
    guarded,
    async (req, reply) => {
      try {
        const { plan } = await ctx.deletions.createPlan(
          req.user as User,
          parseSelection(req.body?.item),
        );
        return reply.redirect(`/deletions/plan/${plan.id}`, 303);
      } catch (err) {
        if (err instanceof DeletionError) return journal(req, reply, 400, { error: err.message });
        throw err;
      }
    },
  );

  app.get<{ Params: { id: string } }>('/deletions/plan/:id', guarded, async (req, reply) => {
    const user = req.user as User;
    const plan = ctx.deletions.getPlan(req.params.id);
    if (!plan || plan.userId !== user.id) return reply.code(404).send({ error: 'not found' });
    if (plan.executedAt) {
      return html(
        reply,
        200,
        <ResultPage user={user} plan={plan} results={ctx.deletions.resultsOf(plan.id)} />,
      );
    }
    return html(
      reply,
      200,
      <PreviewPage
        user={user}
        plan={plan}
        preview={ctx.deletions.previewOf(plan)}
        canDeleteFiles={await ctx.remover.writable()}
        trashDays={ctx.remover.trashDays}
      />,
    );
  });

  app.post<{ Params: { id: string }; Body: { mode?: string; confirm?: string } }>(
    '/deletions/plan/:id/execute',
    guarded,
    async (req, reply) => {
      const user = req.user as User;
      const plan = ctx.deletions.getPlan(req.params.id);
      if (!plan || plan.userId !== user.id) return reply.code(404).send({ error: 'not found' });
      if (req.body?.confirm?.trim() !== CONFIRM_WORD) {
        return html(
          reply,
          400,
          <PreviewPage
            user={user}
            plan={plan}
            preview={ctx.deletions.previewOf(plan)}
            canDeleteFiles={await ctx.remover.writable()}
            trashDays={ctx.remover.trashDays}
            error={`Tapez ${CONFIRM_WORD} pour confirmer.`}
          />,
        );
      }
      // The spec's default: torrent and its data.
      const mode: TorrentMode = req.body?.mode === 'torrent-only' ? 'torrent-only' : 'with-data';
      try {
        await ctx.deletions.execute(plan.id, user, mode, req.ip);
      } catch (err) {
        if (err instanceof DeletionError) return journal(req, reply, 400, { error: err.message });
        throw err;
      }
      return reply.redirect(`/deletions/plan/${plan.id}`, 303);
    },
  );

  app.get('/deletions', guarded, async (req, reply) => journal(req, reply, 200));

  app.post<{ Params: { name: string; action: string }; Body: { confirm?: string } }>(
    '/deletions/trash/:name/:action',
    guarded,
    async (req, reply) => {
      const { name, action } = req.params;
      const user = req.user as User;
      try {
        if (action === 'restore') {
          const { restored, kept } = await ctx.remover.restore(name);
          ctx.audit.record('trash.restore', {
            username: user.username,
            detail: `${name} : ${restored.length} restauré(s), ${kept.length} conservé(s)`,
            ip: req.ip,
          });
          await ctx.scanQueue.scanNow(restored, 'restore');
          void ctx.orphans.request('restore');
          return journal(req, reply, 200, {
            ok: `${restored.length} fichier(s) restauré(s)${kept.length > 0 ? `, ${kept.length} laissé(s) dans la corbeille (emplacement occupé)` : ''}.`,
          });
        }
        if (action === 'purge') {
          if (req.body?.confirm !== 'yes') throw new Error('Cochez « confirmer ».');
          await ctx.remover.purge(name);
          ctx.audit.record('trash.purge', { username: user.username, detail: name, ip: req.ip });
          return journal(req, reply, 200, { ok: `Lot ${name} supprimé définitivement.` });
        }
        return reply.code(404).send({ error: 'not found' });
      } catch (err) {
        return journal(req, reply, 400, { error: (err as Error).message });
      }
    },
  );
}
