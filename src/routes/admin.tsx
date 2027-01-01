import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type NotifierSettings, sendNotification } from '../alerts/notifier.js';
import type { AppContext } from '../app.js';
import { connectorIconUrl } from '../apps/icons.js';
import { requireAdmin } from '../auth/plugin.js';
import type { User } from '../auth/users.js';
import { offlineStatus } from '../connectors/types.js';
import { createRegistry } from '../services/registry.js';
import {
  CONNECTOR_IDS,
  CONNECTOR_KIND,
  CONNECTOR_LABEL,
  type ConnectorId,
  type ConnectorSettings,
  SECTION_NAMES,
  type SectionName,
  SettingsError,
} from '../settings/schema.js';
import type { ConnectorInput, NotifierInput } from '../settings/store.js';
import {
  ConnectorStatus,
  ConnectorsPage,
  type ConnectorView,
  GeneralPage,
  JournalPage,
  OrphanRulesPage,
} from '../views/admin.js';
import { AlertsPage } from '../views/alerts-admin.js';

type Form = Record<string, string | undefined>;

const JOURNAL_PAGE_SIZE = 50;

const html = (reply: FastifyReply, code: number, body: Promise<string> | string) =>
  reply.code(code).type('text/html; charset=utf-8').send(body);

const OK: Record<string, string> = {
  saved: 'Réglages enregistrés et appliqués.',
  unchanged: 'Aucun changement.',
  token: 'Jeton webhook enregistré.',
  'token-cleared': 'Webhooks désactivés.',
  'metrics-token': 'Jeton des métriques enregistré.',
  'metrics-cleared': 'Métriques désactivées.',
  'rule-added': 'Règle ajoutée.',
  'rule-saved': 'Règle enregistrée.',
  'rule-deleted': 'Règle supprimée.',
};

/** Which admin page shows each settings section. */
const SECTION_PAGE: Record<SectionName, string> = {
  general: '/admin/general',
  scan: '/admin/general',
  session: '/admin/general',
  retention: '/admin/general',
  orphans: '/admin/orphans',
  alerts: '/admin/alerts',
};

/** An unticked box is absent from the form: without this it would get its default back. */
const ALERT_BOXES = ['services', 'jobs', 'containers', 'stuck', 'weekly'];

function sectionInput(section: SectionName, body: Form | undefined): Record<string, unknown> {
  if (section !== 'alerts') return body ?? {};
  return { ...body, ...Object.fromEntries(ALERT_BOXES.map((k) => [k, body?.[k] === '1'])) };
}

const notifierInput = (body: Form | undefined): NotifierInput => ({
  kind: body?.kind,
  url: body?.url,
  secret: body?.secret,
  clearSecret: body?.clearSecret === '1',
});

function connectorInput(body: Form | undefined): ConnectorInput {
  return {
    enabled: body?.enabled === '1',
    url: body?.url ?? '',
    username: body?.username,
    statusPage: body?.statusPage,
    secret: body?.secret,
    clearSecret: body?.clearSecret === '1',
  };
}

/** Admin-only pages: settings, connectors, orphan rules, journal (users and apps have theirs). */
export function registerAdminRoutes(app: FastifyInstance, ctx: AppContext): void {
  const guarded = { preHandler: requireAdmin };
  const user = (req: FastifyRequest) => req.user as User;
  const record = (req: FastifyRequest, action: string, detail: string) =>
    ctx.audit.record(action, { username: user(req).username, detail, ip: req.ip });
  const okOf = (req: FastifyRequest) => OK[(req.query as { ok?: string }).ok ?? ''];

  const generalPage = (req: FastifyRequest, reply: FastifyReply, code: number, error?: string) => {
    const s = ctx.settings.get();
    return html(
      reply,
      code,
      <GeneralPage
        user={user(req)}
        values={s}
        webhookTokenSet={s.webhookToken !== undefined}
        metricsTokenSet={s.metricsToken !== undefined}
        dataRoot={ctx.config.dataRoot}
        backupDir={ctx.config.backupDir}
        error={error}
        ok={error ? undefined : okOf(req)}
      />,
    );
  };

  const connectorViews = (): ConnectorView[] => {
    const s = ctx.settings.get();
    const statuses = new Map(ctx.poller.snapshot().map((st) => [st.service, st]));
    return CONNECTOR_IDS.map((id) => {
      const c = s.connectors[id];
      return {
        id,
        label: CONNECTOR_LABEL[id],
        kind: CONNECTOR_KIND[id],
        enabled: c.enabled,
        url: c.url,
        username: c.username,
        statusPage: c.statusPage,
        hasSecret: c.secret !== undefined,
        secretUnreadable: c.secretUnreadable === true,
        status: c.enabled ? statuses.get(id) : undefined,
        icon: connectorIconUrl(id),
      };
    });
  };
  const connectorsPage = (req: FastifyRequest, reply: FastifyReply, code: number, error?: string) =>
    html(
      reply,
      code,
      <ConnectorsPage
        user={user(req)}
        connectors={connectorViews()}
        error={error}
        ok={error ? undefined : okOf(req)}
      />,
    );

  const orphansPage = (req: FastifyRequest, reply: FastifyReply, code: number, error?: string) =>
    html(
      reply,
      code,
      <OrphanRulesPage
        user={user(req)}
        keepTag={ctx.settings.get().orphans.keepTag}
        rules={ctx.settings.seedRules()}
        error={error}
        ok={error ? undefined : okOf(req)}
      />,
    );

  const alertsPage = (req: FastifyRequest, reply: FastifyReply, code: number, error?: string) => {
    const { alerts, notifier } = ctx.settings.get();
    return html(
      reply,
      code,
      <AlertsPage
        user={user(req)}
        rules={alerts}
        notifier={{
          kind: notifier.kind,
          url: notifier.url,
          hasSecret: notifier.secret !== undefined,
          secretUnreadable: notifier.secretUnreadable === true,
        }}
        deliveryError={ctx.alerts.lastError}
        active={ctx.alerts.active()}
        resolved={ctx.alerts.resolved()}
        error={error}
        ok={error ? undefined : okOf(req)}
      />,
    );
  };

  const PAGES: Record<string, typeof generalPage> = {
    '/admin/orphans': orphansPage,
    '/admin/connectors': connectorsPage,
    '/admin/alerts': alertsPage,
  };
  const pageOf = (path: string) => PAGES[path] ?? generalPage;

  /** Runs a change; a SettingsError re-renders `page` with the message (400). */
  async function change(
    req: FastifyRequest,
    reply: FastifyReply,
    page: string,
    fn: () => string,
  ): Promise<FastifyReply> {
    try {
      const ok = fn();
      return reply.redirect(`${page}?ok=${ok}`, 303);
    } catch (err) {
      if (err instanceof SettingsError) return pageOf(page)(req, reply, 400, err.message);
      throw err;
    }
  }

  app.get('/admin', guarded, async (_req, reply) => reply.redirect('/admin/general', 302));
  app.get('/admin/general', guarded, async (req, reply) => generalPage(req, reply, 200));
  app.get('/admin/connectors', guarded, async (req, reply) => connectorsPage(req, reply, 200));
  app.get('/admin/orphans', guarded, async (req, reply) => orphansPage(req, reply, 200));
  app.get('/admin/alerts', guarded, async (req, reply) => alertsPage(req, reply, 200));

  app.post<{ Params: { section: string }; Body: Form }>(
    '/admin/settings/:section',
    guarded,
    async (req, reply) => {
      const section = req.params.section as SectionName;
      if (!SECTION_NAMES.includes(section)) return reply.code(404).send({ error: 'not found' });
      return change(req, reply, SECTION_PAGE[section], () => {
        const changed = ctx.settings.updateSection(
          section,
          sectionInput(section, req.body),
          user(req).username,
        );
        if (changed.length === 0) return 'unchanged';
        record(req, 'settings.update', `${section} : ${changed.join(', ')}`);
        return 'saved';
      });
    },
  );

  app.post<{ Body: Form }>('/admin/webhook', guarded, async (req, reply) =>
    change(req, reply, '/admin/general', () => {
      const clear = req.body?.clear === '1';
      const token = clear ? undefined : req.body?.token?.trim();
      if (!clear && !token) throw new SettingsError('Saisissez ou générez un jeton.');
      ctx.settings.setWebhookToken(token, user(req).username);
      record(req, 'webhook.update', clear ? 'désactivé' : 'nouveau jeton');
      return clear ? 'token-cleared' : 'token';
    }),
  );

  app.post<{ Body: Form }>('/admin/metrics', guarded, async (req, reply) =>
    change(req, reply, '/admin/general', () => {
      const clear = req.body?.clear === '1';
      const token = clear ? undefined : req.body?.token?.trim();
      if (!clear && !token) throw new SettingsError('Saisissez ou générez un jeton.');
      ctx.settings.setMetricsToken(token, user(req).username);
      record(req, 'metrics.update', clear ? 'désactivé' : 'nouveau jeton');
      return clear ? 'metrics-cleared' : 'metrics-token';
    }),
  );

  // --- alert channel ------------------------------------------------------------------------

  app.post<{ Body: Form }>('/admin/notifier', guarded, async (req, reply) =>
    change(req, reply, '/admin/alerts', () => {
      const changed = ctx.settings.updateNotifier(notifierInput(req.body), user(req).username);
      if (changed.length === 0) return 'unchanged';
      record(req, 'notifier.update', `${ctx.settings.get().notifier.kind} : ${changed.join(', ')}`);
      return 'saved';
    }),
  );

  /** Sends a message through the form's channel; nothing is stored, the secret is never echoed. */
  app.post<{ Body: Form }>('/admin/notifier/test', guarded, async (req, reply) => {
    const failed = (message: string) =>
      html(
        reply,
        200,
        (
          <span class="error" safe>
            {message}
          </span>
        ) as string,
      );
    let to: NotifierSettings;
    try {
      to = ctx.settings.previewNotifier(notifierInput(req.body));
    } catch (err) {
      if (!(err instanceof SettingsError)) throw err;
      return failed(err.message);
    }
    try {
      await sendNotification(
        to,
        { title: 'NasBoard', message: 'Les alertes arriveront ici.', level: 'ok' },
        ctx.settings.get().general.httpTimeoutMs,
      );
    } catch (err) {
      return failed(`Échec : ${(err as Error).message}`);
    }
    return html(reply, 200, (<span class="ok-text">Message envoyé.</span>) as string);
  });

  /** Sends the weekly summary at once, through the stored channel. */
  app.post('/admin/summary/send', guarded, async (_req, reply) => {
    try {
      await ctx.summary.sendNow();
    } catch (err) {
      const message = `Échec : ${(err as Error).message}`;
      return html(
        reply,
        200,
        (
          <span class="error" safe>
            {message}
          </span>
        ) as string,
      );
    }
    return html(reply, 200, (<span class="ok-text">Résumé envoyé.</span>) as string);
  });

  // --- connectors ---------------------------------------------------------------------------

  const connectorId = (raw: string): ConnectorId | undefined =>
    (CONNECTOR_IDS as readonly string[]).includes(raw) ? (raw as ConnectorId) : undefined;

  app.post<{ Params: { id: string }; Body: Form }>(
    '/admin/connectors/:id',
    guarded,
    async (req, reply) => {
      const id = connectorId(req.params.id);
      if (!id) return reply.code(404).send({ error: 'not found' });
      return change(req, reply, '/admin/connectors', () => {
        const changed = ctx.settings.updateConnector(
          id,
          connectorInput(req.body),
          user(req).username,
        );
        if (changed.length === 0) return 'unchanged';
        record(req, 'connector.update', `${CONNECTOR_LABEL[id]} : ${changed.join(', ')}`);
        return 'saved';
      });
    },
  );

  /** Checks the form's values with a throwaway client; nothing is stored, nothing is echoed. */
  app.post<{ Params: { id: string }; Body: Form }>(
    '/admin/connectors/:id/test',
    guarded,
    async (req, reply) => {
      const id = connectorId(req.params.id);
      if (!id) return reply.code(404).send({ error: 'not found' });
      const fragment = (body: JSX.Element) => html(reply, 200, body as string);
      let candidate: ConnectorSettings;
      try {
        candidate = ctx.settings.previewConnector(id, {
          ...connectorInput(req.body),
          enabled: true,
        });
      } catch (err) {
        if (!(err instanceof SettingsError)) throw err;
        return fragment(
          <span class="error" safe>
            {err.message}
          </span>,
        );
      }
      const s = ctx.settings.get();
      const connectors = Object.fromEntries(
        CONNECTOR_IDS.map((c) => [c, c === id ? candidate : { enabled: false }]),
      ) as Record<ConnectorId, ConnectorSettings>;
      const source = createRegistry({ general: s.general, connectors }).all[0];
      if (!source) return fragment(<span class="error">Configuration incomplète.</span>);
      let status: Awaited<ReturnType<typeof source.status>>;
      try {
        status = await source.status();
      } catch (err) {
        status = offlineStatus(source, err);
      }
      return fragment(<ConnectorStatus status={status} />);
    },
  );

  // --- seed rules ---------------------------------------------------------------------------

  const describe = (r: { match: string; ratio?: number; days?: number }) =>
    `${r.match} (${[
      r.ratio !== undefined ? `ratio ${r.ratio}` : '',
      r.days !== undefined ? `${r.days} j` : '',
    ]
      .filter(Boolean)
      .join(' ou ')})`;

  app.post<{ Body: Form }>('/admin/seed-rules', guarded, async (req, reply) =>
    change(req, reply, '/admin/orphans', () => {
      const rule = ctx.settings.addSeedRule(req.body ?? {});
      record(req, 'seedrule.create', describe(rule));
      return 'rule-added';
    }),
  );

  app.post<{ Params: { id: string; action?: string }; Body: Form }>(
    '/admin/seed-rules/:id',
    guarded,
    async (req, reply) =>
      change(req, reply, '/admin/orphans', () => {
        const rule = ctx.settings.updateSeedRule(Number(req.params.id), req.body ?? {});
        record(req, 'seedrule.update', describe(rule));
        return 'rule-saved';
      }),
  );

  app.post<{ Params: { id: string }; Body: Form }>(
    '/admin/seed-rules/:id/delete',
    guarded,
    async (req, reply) =>
      change(req, reply, '/admin/orphans', () => {
        const rule = ctx.settings.deleteSeedRule(Number(req.params.id));
        record(req, 'seedrule.delete', describe(rule));
        return 'rule-deleted';
      }),
  );

  app.post<{ Params: { id: string }; Body: Form }>(
    '/admin/seed-rules/:id/move',
    guarded,
    async (req, reply) => {
      ctx.settings.moveSeedRule(Number(req.params.id), req.body?.dir === 'up' ? -1 : 1);
      record(req, 'seedrule.move', req.params.id);
      return reply.redirect('/admin/orphans', 303);
    },
  );

  // --- journal ------------------------------------------------------------------------------

  app.get<{ Querystring: { action?: string; page?: string } }>(
    '/admin/journal',
    guarded,
    async (req, reply) => {
      const actions = ctx.audit.actions();
      const action = actions.includes(req.query.action ?? '') ? req.query.action : undefined;
      const page = Math.max(1, Math.min(10_000, Number.parseInt(req.query.page ?? '1', 10) || 1));
      const rows = ctx.audit.page({
        action,
        limit: JOURNAL_PAGE_SIZE + 1,
        offset: (page - 1) * JOURNAL_PAGE_SIZE,
      });
      return html(
        reply,
        200,
        <JournalPage
          user={user(req)}
          entries={rows.slice(0, JOURNAL_PAGE_SIZE)}
          actions={actions}
          action={action}
          page={page}
          hasMore={rows.length > JOURNAL_PAGE_SIZE}
        />,
      );
    },
  );
}
