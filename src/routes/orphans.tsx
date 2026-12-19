import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import { requireAdmin } from '../auth/plugin.js';
import { parseSelection } from '../deletions/plan.js';
import { toCsv } from '../lib/csv.js';
import type { OrphanReport, TorrentVerdict } from '../orphans/compute.js';
import type { KeepKind } from '../orphans/keeps.js';
import { trackerHost } from '../orphans/policy.js';
import { OrphansPage, OrphansSummary } from '../views/orphans.js';

type Form = Record<string, string | string[] | undefined>;

const describeRule = (r: { match: string; ratio?: number; days?: number }) =>
  `${r.match} : ${[
    r.ratio !== undefined ? `ratio ${r.ratio}` : '',
    r.days !== undefined ? `${r.days} j` : '',
  ]
    .filter(Boolean)
    .join(' ou ')}`;

const TORRENT_HEADER = [
  'nom',
  'hash',
  'statut',
  'catégorie',
  'tracker',
  'taille_octets',
  'libérable_octets',
  'ratio',
  'seed_jours',
  'ajouté',
  'cross_seed',
  'chemin',
];
const torrentRow = (t: TorrentVerdict) => [
  t.name,
  t.hash,
  t.status,
  t.category,
  trackerHost(t.tracker),
  t.size,
  t.freeableBytes,
  t.ratio.toFixed(3),
  (t.seedingTimeSeconds / 86_400).toFixed(1),
  t.addedOn,
  t.sharedWith.length,
  t.contentPath,
];

/** One CSV per list of the page; undefined for an unknown list. */
function exportList(report: OrphanReport, list: string): string | undefined {
  const torrents = (status: TorrentVerdict['status']) =>
    toCsv(TORRENT_HEADER, report.torrents.filter((t) => t.status === status).map(torrentRow));
  switch (list) {
    case 'torrents':
      return torrents('orphan');
    case 'seeding':
      return torrents('seeding');
    case 'media':
      return toCsv(
        ['chemin', 'taille_octets', 'liens'],
        report.mediaOrphans.map((m) => [m.path, m.size, m.nlink]),
      );
    case 'stray':
      return toCsv(
        ['dossier', 'fichiers', 'taille_octets'],
        report.strayFiles.map((g) => [g.path, g.files, g.size]),
      );
    case 'duplicates':
      return toCsv(
        ['groupe', 'zone', 'chemin', 'taille_octets', 'récupérable_octets', 'même_nom'],
        (report.duplicates ?? []).flatMap((g, i) =>
          g.files.map((f) => [i + 1, f.area, f.path, g.size, g.wastedBytes, g.sameName]),
        ),
      );
    case 'kept':
      return toCsv(
        ['type', 'clé', 'libellé', 'taille_octets', 'note'],
        [
          ...report.torrents
            .filter((t) => t.status === 'kept')
            .map((t) => ['torrent', t.hash, t.name, t.size, t.kept?.note ?? `tag`]),
          ...(report.keptFiles ?? []).map((k) => [k.kind, k.path, k.path, k.size, k.note]),
        ],
      );
    default:
      return undefined;
  }
}

const NOTICES: Record<string, (n: number) => string> = {
  kept: (n) => `${n} élément(s) gardé(s) : ils ne sont plus proposés à la suppression.`,
  unkept: () => 'Élément remis dans les listes d’orphelins.',
  none: () => 'Aucun orphelin sélectionné.',
};

export function registerOrphanRoutes(app: FastifyInstance, ctx: AppContext): void {
  const page = async (req: FastifyRequest, reply: FastifyReply, notice?: string) => {
    const html = await (
      <OrphansPage
        {...ctx.orphans.latest()}
        status={ctx.orphans.status()}
        canAdmin={req.user?.role === 'admin'}
        canDeleteFiles={req.user?.role === 'admin' ? await ctx.remover.writable() : false}
        trashDays={ctx.remover.trashDays}
        keepTag={ctx.settings.get().orphans.keepTag || undefined}
        seedRules={ctx.settings.get().seedRules.map(describeRule)}
        notice={notice}
        user={req.user}
      />
    );
    return reply.type('text/html; charset=utf-8').send(html);
  };

  app.get<{ Querystring: { ok?: string; n?: string } }>('/orphans', async (req, reply) =>
    page(req, reply, NOTICES[req.query.ok ?? '']?.(Number(req.query.n) || 0)),
  );

  app.get<{ Querystring: { details?: string } }>(
    '/fragments/orphans-summary',
    async (req, reply) => {
      const html = await (
        <OrphansSummary
          {...ctx.orphans.latest()}
          status={ctx.orphans.status()}
          detailsLink={req.query.details === '1'}
          canAdmin={req.user?.role === 'admin'}
        />
      );
      return reply.type('text/html; charset=utf-8').send(html);
    },
  );

  app.get<{ Querystring: { list?: string } }>('/orphans/export.csv', async (req, reply) => {
    const { report } = ctx.orphans.latest();
    const list = req.query.list ?? '';
    const csv = report ? exportList(report, list) : undefined;
    if (csv === undefined) return reply.code(404).send({ error: 'unknown list' });
    const day = report?.computedAt.slice(0, 10) ?? '';
    return reply
      .type('text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="nasboard-${list}-${day}.csv"`)
      .send(csv);
  });

  // --- keep list (admin) -----------------------------------------------------------------------

  app.post<{ Body: Form }>('/orphans/keep', { preHandler: requireAdmin }, async (req, reply) => {
    const { report } = ctx.orphans.latest();
    const entries: { kind: KeepKind; key: string; label: string }[] = [];
    for (const s of parseSelection(req.body?.item)) {
      // Only what the page offers: current orphans (or torrents waiting on their seed rule).
      if (s.kind === 'torrent') {
        const t = report?.torrents.find(
          (x) => x.hash === s.key && (x.status === 'orphan' || x.status === 'seeding'),
        );
        if (t) entries.push({ kind: 'torrent', key: t.hash, label: t.name });
      } else if (s.kind === 'media') {
        if (report?.mediaOrphans.some((m) => m.path === s.key))
          entries.push({ kind: 'media', key: s.key, label: s.key });
      } else if (report?.strayFiles.some((g) => g.path === s.key)) {
        entries.push({ kind: 'stray', key: s.key, label: s.key });
      }
    }
    if (entries.length === 0) return reply.redirect('/orphans?ok=none', 303);
    const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
    ctx.keeps.add(entries, { username: req.user?.username, note });
    ctx.audit.record('orphan.keep', {
      username: req.user?.username,
      detail: entries
        .map((e) => e.label)
        .join(', ')
        .slice(0, 1000),
      ip: req.ip,
    });
    return reply.redirect(`/orphans?ok=kept&n=${entries.length}`, 303);
  });

  app.post<{ Body: Form }>('/orphans/unkeep', { preHandler: requireAdmin }, async (req, reply) => {
    const [target] = parseSelection(req.body?.unkeep);
    const entry = target
      ? ctx.keeps.list().find((k) => k.kind === target.kind && k.key === target.key)
      : undefined;
    if (!target || !entry || !ctx.keeps.remove(target.kind, target.key)) {
      return reply.code(404).send({ error: 'not kept' });
    }
    ctx.audit.record('orphan.unkeep', {
      username: req.user?.username,
      detail: entry.label,
      ip: req.ip,
    });
    return reply.redirect('/orphans?ok=unkept', 303);
  });
}
