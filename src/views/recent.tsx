import type { User } from '../auth/users.js';
import { formatRelative } from '../lib/format.js';
import type { RecentEntry } from '../recent/model.js';
import { Layout } from './layout.js';

export function RecentList({ entries }: { entries: RecentEntry[] }) {
  return (
    <ul class="card recent">
      {entries.map((e) => (
        <li class="upcoming-item">
          <span class="tag">{e.kind === 'movie' ? 'Film' : 'Série'}</span>
          <div>
            <strong safe>{e.title}</strong>
            <small class="muted" safe>
              {[e.detail, formatRelative(e.at)].filter(Boolean).join(' · ')}
            </small>
          </div>
        </li>
      ))}
    </ul>
  );
}

export interface RecentProps {
  configured: boolean;
  days: number;
  entries: RecentEntry[];
  errors: { name: string; error: string }[];
}

export function RecentPage({ user, ...p }: RecentProps & { user?: User }) {
  return (
    <Layout title="Ajouts récents — NasBoard" user={user}>
      <div class="page-head">
        <h1>Ajouts récents</h1>
        <a class="button" href="/">
          ← Accueil
        </a>
      </div>
      <p class="muted">
        Importés par Radarr et Sonarr ces {p.days} derniers jours, remplacements par une meilleure
        version compris.
      </p>
      {p.errors.map((e) => (
        <p class="notice warn" safe>
          {e.name} ne répond pas : {e.error}
        </p>
      ))}
      {!p.configured ? (
        <p class="empty">Cette page demande Radarr ou Sonarr (Administration › Connecteurs).</p>
      ) : p.entries.length > 0 ? (
        <RecentList entries={p.entries} />
      ) : (
        <p class="empty">{p.errors.length > 0 ? 'Rien de visible.' : 'Aucun ajout.'}</p>
      )}
    </Layout>
  );
}
