import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { orphanBytes } from '../alerts/observe.js';
import type { AppContext } from '../app.js';
import { buildDigest } from '../apps/digest.js';
import { buildHome } from '../apps/home.js';
import { AppError, type AppInput, parseAppInput, parseImport } from '../apps/store.js';
import { requireAdmin } from '../auth/plugin.js';
import type { User } from '../auth/users.js';
import { diskUsage } from '../lib/disk.js';
import { groupRecent } from '../recent/model.js';
import { addDays, groupByDay, localDay } from '../upcoming/model.js';
import { AppsAdminPage } from '../views/apps-admin.js';
import { HomeContent, HomePage, type HomeProps } from '../views/home.js';

type Form = Record<string, string | undefined>;

/** The home page only announces the next few days; /upcoming has the rest. */
const HOME_DAYS = 7;
const HOME_MAX_DAYS = 3;
const HOME_MAX_RECENT = 6;

const html = (reply: FastifyReply, code: number, body: Promise<string> | string) =>
  reply.code(code).type('text/html; charset=utf-8').send(body);

function formToInput(body: Form | undefined): AppInput {
  return parseAppInput({
    name: body?.name ?? '',
    url: body?.url,
    description: body?.description,
    icon: body?.icon,
    category: body?.category ?? '',
    monitor: body?.monitor,
    adminOnly: body?.adminOnly === '1',
  });
}

/** Strips the leading emoji Kuma groups often carry ("🎞️ Média" -> "Média"). */
const cleanGroup = (g: string) => g.replace(/^[^\p{L}\p{N}]+/u, '').trim();

export function registerHomeRoutes(app: FastifyInstance, ctx: AppContext): void {
  async function homeProps(req: FastifyRequest): Promise<HomeProps> {
    const isAdmin = req.user?.role === 'admin';
    const snapshot = await ctx.kumaCache.get();
    const apps = ctx.apps.list();
    const today = localDay(Date.now());
    // Never waits for Radarr or Sonarr: the section appears at the next refresh.
    const releases = ctx.upcoming.peek()?.items ?? [];
    return {
      digest: buildDigest({
        isAdmin,
        statuses: ctx.poller.snapshot(),
        disk: await diskUsage(ctx.config.dataRoot).catch(() => undefined),
        diskLimit: ctx.settings.get().alerts.diskPercent || 90,
        orphanBytes: orphanBytes(ctx),
        alerts: isAdmin ? ctx.alerts.active() : [],
      }),
      today,
      recent: groupRecent(ctx.recent.peek()?.items ?? []).slice(0, HOME_MAX_RECENT),
      upcoming: groupByDay(releases, today, addDays(today, HOME_DAYS)).slice(0, HOME_MAX_DAYS),
      model: buildHome(apps, snapshot.monitors, isAdmin),
      kuma: {
        configured: ctx.kumaCache.configured,
        error: snapshot.error,
        fetchedAt: snapshot.fetchedAt,
      },
      isAdmin,
      appCount: apps.filter((a) => isAdmin || !a.adminOnly).length,
    };
  }

  app.get('/', async (req, reply) =>
    html(reply, 200, <HomePage {...(await homeProps(req))} user={req.user} />),
  );
  app.get('/fragments/home', async (req, reply) =>
    html(reply, 200, <HomeContent {...(await homeProps(req))} />),
  );

  // --- catalogue management (admin) ----------------------------------------------------------

  const OK: Record<string, string> = {
    created: 'App ajoutée.',
    updated: 'App modifiée.',
    deleted: 'App supprimée.',
  };

  async function adminPage(
    req: FastifyRequest,
    reply: FastifyReply,
    code: number,
    notice: { error?: string; ok?: string },
  ) {
    const { monitors } = await ctx.kumaCache.get();
    const apps = ctx.apps.list();
    const { unlinked } = buildHome(apps, monitors, true);
    return html(
      reply,
      code,
      <AppsAdminPage
        user={req.user as User}
        apps={apps}
        monitors={monitors}
        unlinked={unlinked}
        {...notice}
      />,
    );
  }

  const guarded = { preHandler: requireAdmin };
  const audit = (req: FastifyRequest, action: string, detail: string) =>
    ctx.audit.record(action, { username: req.user?.username, detail, ip: req.ip });

  /** Runs a change; an AppError re-renders the page with the message. */
  async function change(req: FastifyRequest, reply: FastifyReply, fn: () => string | undefined) {
    try {
      const ok = fn();
      return reply.redirect(`/admin/apps${ok ? `?ok=${encodeURIComponent(ok)}` : ''}`, 303);
    } catch (err) {
      if (err instanceof AppError) return adminPage(req, reply, 400, { error: err.message });
      throw err;
    }
  }

  app.get('/apps', guarded, async (_req, reply) => reply.redirect('/admin/apps', 301));

  app.get<{ Querystring: { ok?: string; added?: string; skipped?: string } }>(
    '/admin/apps',
    guarded,
    async (req, reply) => {
      const q = req.query;
      const ok =
        q.ok === 'imported'
          ? `${Number(q.added) || 0} app(s) ajoutée(s), ${Number(q.skipped) || 0} déjà présente(s).`
          : OK[q.ok ?? ''];
      return adminPage(req, reply, 200, { ok });
    },
  );

  app.get('/admin/apps/export.json', guarded, async (_req, reply) =>
    reply
      .header('Content-Disposition', 'attachment; filename="nasboard-apps.json"')
      .send(ctx.apps.exportAll()),
  );

  app.post<{ Body: Form }>('/admin/apps', guarded, async (req, reply) =>
    change(req, reply, () => {
      const created = ctx.apps.create(formToInput(req.body));
      audit(req, 'app.create', created.name);
      return 'created';
    }),
  );

  app.post<{ Body: Form }>('/admin/apps/import', guarded, async (req, reply) => {
    try {
      const inputs = parseImport(req.body?.json ?? '');
      const { added, skipped } = ctx.apps.importMany(inputs);
      audit(req, 'app.import', `${added} ajoutée(s)`);
      return reply.redirect(`/admin/apps?ok=imported&added=${added}&skipped=${skipped}`, 303);
    } catch (err) {
      if (err instanceof AppError) return adminPage(req, reply, 400, { error: err.message });
      throw err;
    }
  });

  app.post('/admin/apps/import-kuma', guarded, async (req, reply) => {
    const { monitors } = await ctx.kumaCache.get();
    const { unlinked } = buildHome(ctx.apps.list(), monitors, true);
    const { added, skipped } = ctx.apps.importMany(
      unlinked.map((m) => parseAppInput({ name: m.name, category: cleanGroup(m.group) })),
    );
    audit(req, 'app.import', `${added} depuis Kuma`);
    return reply.redirect(`/admin/apps?ok=imported&added=${added}&skipped=${skipped}`, 303);
  });

  app.post<{ Params: { id: string }; Body: Form }>('/admin/apps/:id', guarded, async (req, reply) =>
    change(req, reply, () => {
      const id = Number(req.params.id);
      ctx.apps.update(id, formToInput(req.body));
      audit(req, 'app.update', ctx.apps.get(id)?.name ?? String(id));
      return 'updated';
    }),
  );

  app.post<{ Params: { id: string }; Body: Form }>(
    '/admin/apps/:id/move',
    guarded,
    async (req, reply) =>
      change(req, reply, () => {
        ctx.apps.move(Number(req.params.id), req.body?.dir === 'up' ? -1 : 1);
        return undefined;
      }),
  );

  app.post<{ Params: { id: string }; Body: Form }>(
    '/admin/apps/:id/delete',
    guarded,
    async (req, reply) =>
      change(req, reply, () => {
        if (req.body?.confirm !== 'yes') throw new AppError('Cochez « confirmer ».');
        const target = ctx.apps.get(Number(req.params.id));
        if (!target) throw new AppError('App introuvable.');
        ctx.apps.delete(target.id);
        audit(req, 'app.delete', target.name);
        return 'deleted';
      }),
  );
}
