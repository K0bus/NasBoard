import type { User } from '../auth/users.js';
import { formatBytes, formatDuration, formatRelative } from '../lib/format.js';
import type { OrphanReport, TorrentVerdict } from '../orphans/compute.js';
import type { OrphanRun } from '../orphans/service.js';
import { Layout } from './layout.js';

export interface OrphansViewProps {
  report?: OrphanReport;
  lastRun?: OrphanRun;
  status: { running: boolean; pending: boolean };
  canAdmin?: boolean;
}

const n = (x: number) => x.toLocaleString('fr-FR');

function RunLine({ report, lastRun, status }: OrphansViewProps) {
  if (status.running || status.pending) return <p class="muted">Calcul en cours…</p>;
  const failed = lastRun?.error ? lastRun : undefined;
  return (
    <>
      {report ? (
        <p class="muted" safe>
          Calculé {formatRelative(report.computedAt)} à partir de{' '}
          {n(report.sources.referencedFiles)} fichiers Radarr/Sonarr et {n(report.sources.torrents)}{' '}
          torrents.
        </p>
      ) : (
        <p class="muted">Aucun calcul réussi pour l'instant.</p>
      )}
      {failed ? (
        <p class="error" safe>
          Dernier calcul échoué ({formatRelative(failed.startedAt)}) : {failed.error}
        </p>
      ) : (
        ''
      )}
    </>
  );
}

export function OrphansSummary(props: OrphansViewProps & { detailsLink?: boolean }) {
  const s = props.report?.summary;
  return (
    <article class="card index-card">
      <header>
        <h2>Orphelins</h2>
        {props.canAdmin ? (
          <button
            type="button"
            class="button"
            hx-post="/api/orphans/compute"
            hx-swap="none"
            disabled={props.status.running}
          >
            Recalculer
          </button>
        ) : (
          ''
        )}
      </header>
      {s ? (
        <dl class="metrics">
          <div>
            <dt>Torrents orphelins</dt>
            <dd safe>
              {n(s.torrentOrphans)} ({formatBytes(s.torrentFreeableBytes)} libérables)
            </dd>
          </div>
          <div>
            <dt>Fichiers médias orphelins</dt>
            <dd safe>
              {n(s.mediaOrphans)} ({formatBytes(s.mediaOrphanBytes)})
            </dd>
          </div>
          <div>
            <dt>Fichiers sans torrent</dt>
            <dd safe>
              {n(s.strayFiles)} ({formatBytes(s.strayBytes)})
            </dd>
          </div>
          <div>
            <dt>Médias protégés</dt>
            <dd safe>{n(s.protectedMedia)}</dd>
          </div>
        </dl>
      ) : (
        ''
      )}
      <RunLine {...props} />
      {props.detailsLink && s ? (
        <p>
          <a href="/orphans">Voir le détail</a>
        </p>
      ) : (
        ''
      )}
    </article>
  );
}

function TorrentTable({
  torrents,
  withFreeable,
  selectable = false,
}: {
  torrents: TorrentVerdict[];
  withFreeable: boolean;
  selectable?: boolean;
}) {
  return (
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            {selectable ? <th class="select" /> : ''}
            <th>Torrent</th>
            <th>Catégorie</th>
            <th>Tracker</th>
            <th class="num">Taille</th>
            {withFreeable ? <th class="num">Libérable</th> : ''}
            <th class="num">Ratio</th>
            <th class="num">En seed</th>
            <th>Ajouté</th>
          </tr>
        </thead>
        <tbody>
          {torrents.map((t) => (
            <tr>
              {selectable ? (
                <td class="select">
                  <input
                    type="checkbox"
                    name="item"
                    value={`torrent:${t.hash}`}
                    aria-label={`Sélectionner ${t.name}`}
                  />
                </td>
              ) : (
                ''
              )}
              <td>
                <span safe>{t.name}</span>
                {t.sharedWith.length > 0 ? (
                  <span class="tag" title="Données partagées avec d'autres torrents (cross-seed)">
                    cross-seed ×{t.sharedWith.length}
                  </span>
                ) : (
                  ''
                )}
                {t.linkedToUnreferencedMedia ? (
                  <span
                    class="tag"
                    title="Ses fichiers sont aussi dans data/media, sans référence *arr"
                  >
                    lien média
                  </span>
                ) : (
                  ''
                )}
                {t.unknownFiles > 0 ? (
                  <span class="tag warn" title="Fichiers absents de l'index">
                    {n(t.unknownFiles)} hors index
                  </span>
                ) : (
                  ''
                )}
              </td>
              <td>
                <span safe>{t.category || '—'}</span>
                {t.managed ? '' : <span class="tag warn">hors *arr</span>}
              </td>
              <td safe>{t.tracker ? hostOf(t.tracker) : '—'}</td>
              <td class="num" safe>
                {formatBytes(t.size)}
              </td>
              {withFreeable ? (
                <td class="num" safe>
                  {formatBytes(t.freeableBytes)}
                </td>
              ) : (
                ''
              )}
              <td class="num" safe>
                {t.ratio.toFixed(2)}
              </td>
              <td class="num" safe>
                {formatDuration(t.seedingTimeSeconds)}
              </td>
              <td safe>{t.addedOn.slice(0, 10)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function PathTable({
  rows,
  select,
}: {
  rows: { path: string; size: number; extra?: string }[];
  /** Checkbox value prefix ("media" / "stray"); "disabled" shows greyed boxes. */
  select?: { kind: 'media' | 'stray'; disabled: boolean };
}) {
  return (
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            {select ? <th class="select" /> : ''}
            <th>Chemin</th>
            <th class="num">Taille</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr>
              {select ? (
                <td class="select">
                  <input
                    type="checkbox"
                    name="item"
                    value={`${select.kind}:${r.path}`}
                    disabled={select.disabled}
                    aria-label={`Sélectionner ${r.path}`}
                  />
                </td>
              ) : (
                ''
              )}
              <td>
                <code safe>{r.path}</code>
              </td>
              <td class="num" safe>
                {formatBytes(r.size)}
              </td>
              <td class="muted nowrap" safe>
                {r.extra ?? ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function OrphansPage(
  props: OrphansViewProps & { user?: User; canDeleteFiles?: boolean; trashDays?: number },
) {
  const r = props.report;
  const admin = props.canAdmin === true;
  const fileSelect = (kind: 'media' | 'stray') =>
    admin ? { kind, disabled: props.canDeleteFiles !== true } : undefined;
  const orphanTorrents = r?.torrents.filter((t) => t.status === 'orphan') ?? [];
  const pendingTorrents = r?.torrents.filter((t) => t.status === 'pending') ?? [];
  return (
    <Layout title="Orphelins — NasBoard" user={props.user}>
      <h1>Orphelins</h1>
      <section hx-get="/fragments/orphans-summary" hx-trigger="every 15s" hx-swap="innerHTML">
        <OrphansSummary {...props} />
      </section>
      {r ? (
        <form method="post" action="/deletions/preview">
          {admin && props.canDeleteFiles !== true ? (
            <p class="notice">
              /data est monté en lecture seule : seuls les torrents peuvent être supprimés (par
              qBittorrent). Pour les fichiers, montez /data en lecture-écriture.
            </p>
          ) : (
            ''
          )}
          <h2 class="section">Torrents orphelins ({n(orphanTorrents.length)})</h2>
          <p class="muted">
            Aucun de leurs fichiers n'est référencé par Radarr ou Sonarr (ni par chemin, ni par
            hardlink). « Libérable » : espace rendu en supprimant le torrent et ses données, sans
            toucher aux autres torrents ; un cross-seed ne libère rien tant que ses jumeaux restent.
          </p>
          {orphanTorrents.length > 0 ? (
            <TorrentTable torrents={orphanTorrents} withFreeable={true} selectable={admin} />
          ) : (
            <p>Aucun.</p>
          )}

          <h2 class="section">Fichiers médias orphelins ({n(r.mediaOrphans.length)})</h2>
          <p class="muted">
            Dans les dossiers médias, non référencés par Radarr ou Sonarr, et sans hardlink vers un
            fichier de torrent.
          </p>
          {r.mediaOrphans.length > 0 ? (
            <PathTable
              select={fileSelect('media')}
              rows={r.mediaOrphans.map((m) => ({
                path: m.path,
                size: m.size,
                extra: m.hasOtherLinks ? `${m.nlink} liens hors /data` : undefined,
              }))}
            />
          ) : (
            <p>Aucun.</p>
          )}

          <h2 class="section">Fichiers de torrents sans torrent ({n(r.summary.strayFiles)})</h2>
          <p class="muted">
            Dans les dossiers de torrents, mais ni dans qBittorrent ni référencés par les *arr
            (restes d'un torrent supprimé sans ses données, téléchargements manuels…).
          </p>
          {r.strayFiles.length > 0 ? (
            <PathTable
              select={fileSelect('stray')}
              rows={r.strayFiles.map((g) => ({
                path: g.path,
                size: g.size,
                extra: `${n(g.files)} fichier(s)`,
              }))}
            />
          ) : (
            <p>Aucun.</p>
          )}

          <details>
            <summary>Médias non référencés mais protégés ({n(r.protectedMedia.length)})</summary>
            <p class="muted">
              Absents des *arr, mais leurs données sont encore celles d'un torrent : jamais classés
              orphelins (règle de protection). Ils le deviendront si le torrent disparaît.
            </p>
            <PathTable
              rows={r.protectedMedia.map((p) => ({
                path: p.path,
                size: p.size,
                extra:
                  p.torrents.length > 0 ? `${p.torrents.length} torrent(s)` : 'fichier de torrent',
              }))}
            />
          </details>

          <details>
            <summary>Torrents en attente ({n(pendingTorrents.length)})</summary>
            <p class="muted">En cours de téléchargement ou encore dans la file d'un *arr.</p>
            <TorrentTable torrents={pendingTorrents} withFreeable={false} />
          </details>

          <p class="muted" safe>
            Sources : {n(r.sources.referencedFiles)} fichiers référencés
            {r.sources.referencedMissing > 0
              ? ` (dont ${n(r.sources.referencedMissing)} absents de l'index)`
              : ''}
            , {n(r.sources.torrents)} torrents, catégories *arr :{' '}
            {r.sources.managedCategories?.join(', ') ?? 'inconnues'}.
          </p>
          {admin ? (
            <div class="action-bar">
              <span class="muted">
                Cochez des éléments puis préparez la suppression : un aperçu sera affiché avant
                toute action.
              </span>
              <button type="submit" class="button danger">
                Préparer la suppression…
              </button>
            </div>
          ) : (
            ''
          )}
        </form>
      ) : (
        ''
      )}
    </Layout>
  );
}
