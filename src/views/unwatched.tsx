import type { User } from '../auth/users.js';
import { formatBytes, formatRelative } from '../lib/format.js';
import type { LibraryTitle } from '../library/unwatched.js';
import { Layout } from './layout.js';

export const IDLE_RANGES = [
  { days: 90, label: '3 mois' },
  { days: 180, label: '6 mois' },
  { days: 365, label: '1 an' },
  { days: 730, label: '2 ans' },
] as const;

export interface UnwatchedProps {
  days: number;
  configured: boolean;
  error?: string;
  fetchedAt?: string;
  /** Titles in the whole library. */
  total?: number;
  titles?: LibraryTitle[];
}

const n = (x: number) => x.toLocaleString('fr-FR');

function state(t: LibraryTitle): string {
  if (t.watchedFiles === 0) return 'Jamais vu';
  return t.watchedFiles < t.files ? 'Vu en partie' : 'Vu';
}

function Titles({ titles }: { titles: LibraryTitle[] }) {
  return (
    <div class="table-wrap">
      <table data-table="library">
        <thead>
          <tr>
            <th data-sort="text">Titre</th>
            <th data-sort="text">Type</th>
            <th class="num" data-sort="num">
              Taille
            </th>
            <th data-sort="text">Vu</th>
            <th class="num" data-sort="num">
              Dernière lecture
            </th>
            <th class="num" data-sort="num">
              Dernier ajout
            </th>
          </tr>
        </thead>
        <tbody>
          {titles.map((t) => (
            <tr data-kind={t.kind === 'movie' ? 'Films' : 'Séries'} data-watched={state(t)}>
              <td class="title-cell" safe>
                {t.title}
              </td>
              <td>{t.kind === 'movie' ? 'Film' : 'Série'}</td>
              <td class="num nowrap" data-value={String(t.size)} safe>
                {formatBytes(t.size)}
              </td>
              <td class="nowrap" safe>
                {t.kind === 'series' && t.watchedFiles > 0
                  ? `${state(t)} (${t.watchedFiles}/${t.files})`
                  : state(t)}
              </td>
              <td
                class="num nowrap"
                data-value={String(Date.parse(t.lastPlayedAt ?? '') || 0)}
                safe
              >
                {t.lastPlayedAt
                  ? formatRelative(t.lastPlayedAt)
                  : t.watchedFiles > 0
                    ? 'date inconnue'
                    : '—'}
              </td>
              <td class="num nowrap" data-value={String(Date.parse(t.addedAt))} safe>
                {formatRelative(t.addedAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Content(p: UnwatchedProps) {
  if (!p.configured)
    return (
      <p class="empty">Cette page demande le connecteur Jellyfin (Administration › Connecteurs).</p>
    );
  if (!p.titles)
    return (
      <p class="notice error" role="alert" safe>
        Médiathèque illisible : {p.error ?? 'erreur inconnue'}
      </p>
    );
  const never = p.titles.filter((t) => t.watchedFiles === 0).length;
  const size = p.titles.reduce((sum, t) => sum + t.size, 0);
  return (
    <>
      <p safe>
        {n(p.titles.length)} titres sur {n(p.total ?? 0)}, {formatBytes(size)}, dont {n(never)}{' '}
        jamais vus.
      </p>
      {p.titles.length > 0 ? (
        <>
          <Titles titles={p.titles} />
          <p>
            <a href={`/services/unwatched.csv?days=${p.days}`}>Exporter en CSV</a>
          </p>
        </>
      ) : (
        ''
      )}
      <p class="muted" safe>
        D'après Jellyfin, tous comptes confondus ({formatRelative(p.fetchedAt ?? '')}) : les
        lectures faites ailleurs n'y sont pas. Un fichier encore partagé par un torrent ne libère sa
        place qu'une fois le torrent supprimé. Pour supprimer un titre, passez par Radarr ou Sonarr.
      </p>
    </>
  );
}

export function UnwatchedPage({ user, ...p }: UnwatchedProps & { user: User }) {
  return (
    <Layout title="Peu regardés — NasBoard" user={user}>
      <div class="page-head">
        <h1>Peu regardés</h1>
        <a class="button" href="/services">
          ← Services
        </a>
      </div>
      <p class="muted">Films et séries que personne n'a lus ni complétés depuis au moins :</p>
      <nav class="admin-tabs" aria-label="Période">
        {IDLE_RANGES.map((r) => (
          <a
            class="admin-tab"
            href={`/services/unwatched?days=${r.days}`}
            aria-current={r.days === p.days ? 'page' : undefined}
          >
            {r.label}
          </a>
        ))}
      </nav>
      <Content {...p} />
    </Layout>
  );
}
