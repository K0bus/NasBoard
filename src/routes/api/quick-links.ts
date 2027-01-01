import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../app.js';
import { resolveIcon } from '../../apps/icons.js';

interface QuickLink {
  label: string;
  detail: string;
  url: string;
  icon?: string;
  /** Opens in a new tab, like the tiles. */
  external?: boolean;
}

const PAGES: [label: string, url: string, adminOnly?: boolean][] = [
  ['Accueil', '/'],
  ['Services', '/services'],
  ['Historique du stockage', '/services/history'],
  ['Peu regardés', '/services/unwatched', true],
  ['Activité', '/activity'],
  ['À venir', '/upcoming'],
  ['Ajouts récents', '/recent'],
  ['Orphelins', '/orphans'],
  ['Conteneurs', '/containers', true],
  ['Suppressions', '/deletions', true],
  ['Réglages généraux', '/admin/general', true],
  ['Connecteurs', '/admin/connectors', true],
  ['Règles des orphelins', '/admin/orphans', true],
  ['Alertes', '/admin/alerts', true],
  ['Utilisateurs', '/admin/users', true],
  ['Gérer les apps', '/admin/apps', true],
  ['Journal', '/admin/journal', true],
  ['Mon compte', '/account'],
];

/** Destinations of the quick search: the apps, then the pages this account may open. */
export function registerQuickLinksApi(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/quick-links', async (req): Promise<QuickLink[]> => {
    const isAdmin = req.user?.role === 'admin';
    const apps = ctx.apps.list().flatMap((a): QuickLink[] =>
      a.url && (isAdmin || !a.adminOnly)
        ? [
            {
              label: a.name,
              detail: a.description ?? a.category,
              url: a.url,
              icon: resolveIcon(a).src,
              external: true,
            },
          ]
        : [],
    );
    const pages = PAGES.filter(([, , adminOnly]) => isAdmin || !adminOnly).map(([label, url]) => ({
      label,
      detail: 'NasBoard',
      url,
    }));
    return [...apps, ...pages];
  });
}
