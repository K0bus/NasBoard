import type { User } from '../auth/users.js';
import { formatBytes, formatDuration, formatRelative } from '../lib/format.js';
import type { DuplicateGroup, OrphanReport, TorrentVerdict } from '../orphans/compute.js';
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
          {s.seeding ? (
            <div>
              <dt>En seed obligatoire</dt>
              <dd safe>{n(s.seeding)}</dd>
            </div>
          ) : (
            ''
          )}
          {s.kept ? (
            <div>
              <dt>Gardés</dt>
              <dd safe>{n(s.kept)}</dd>
            </div>
          ) : (
            ''
          )}
          {s.duplicates ? (
            <div>
              <dt>Hardlinks manquants</dt>
              <dd safe>
                {n(s.duplicates)} ({formatBytes(s.duplicateBytes ?? 0)})
              </dd>
            </div>
          ) : (
            ''
          )}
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

type TorrentMode = 'orphan' | 'pending' | 'seeding' | 'kept';

function SeedProgress({ t }: { t: TorrentVerdict }) {
  if (!t.seed) return <>—</>;
  const parts: string[] = [];
  if (t.seed.ratio !== undefined) parts.push(`ratio ${t.ratio.toFixed(2)} / ${t.seed.ratio}`);
  if (t.seed.days !== undefined) {
    parts.push(`${formatDuration(t.seedingTimeSeconds)} / ${t.seed.days} j`);
  }
  return (
    <span class="nowrap" title={`Règle « ${t.seed.rule} » : l'un des deux suffit`} safe>
      {parts.join(' · ')}
    </span>
  );
}

function UnkeepButton({ value, label }: { value: string; label: string }) {
  return (
    <button
      type="submit"
      class="link"
      formaction="/orphans/unkeep"
      formnovalidate
      name="unkeep"
      value={value}
      aria-label={`Ne plus garder ${label}`}
    >
      Ne plus garder
    </button>
  );
}

function TorrentTable({
  torrents,
  mode,
  selectable = false,
  canAdmin = false,
}: {
  torrents: TorrentVerdict[];
  mode: TorrentMode;
  selectable?: boolean;
  canAdmin?: boolean;
}) {
  const withFreeable = mode !== 'pending';
  return (
    <div class="table-wrap">
      <table data-table="torrents">
        <thead>
          <tr>
            {selectable ? <th class="select" /> : ''}
            <th data-sort="text">Torrent</th>
            <th data-sort="text">Catégorie</th>
            <th data-sort="text">Tracker</th>
            <th class="num" data-sort="num">
              Taille
            </th>
            {withFreeable ? (
              <th class="num" data-sort="num">
                Libérable
              </th>
            ) : (
              ''
            )}
            <th class="num" data-sort="num">
              Ratio
            </th>
            <th class="num" data-sort="num">
              En seed
            </th>
            {mode === 'seeding' ? <th>Reste à faire</th> : ''}
            {mode === 'kept' ? <th>Gardé</th> : ''}
            <th data-sort="text">Ajouté</th>
          </tr>
        </thead>
        <tbody>
          {torrents.map((t) => (
            <tr data-category={t.category || '—'} data-tracker={hostOf(t.tracker) || '—'}>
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
              <td class="num" data-value={String(t.size)} safe>
                {formatBytes(t.size)}
              </td>
              {withFreeable ? (
                <td class="num" data-value={String(t.freeableBytes)} safe>
                  {formatBytes(t.freeableBytes)}
                </td>
              ) : (
                ''
              )}
              <td class="num" data-value={String(t.ratio)} safe>
                {t.ratio.toFixed(2)}
              </td>
              <td class="num" data-value={String(t.seedingTimeSeconds)} safe>
                {formatDuration(t.seedingTimeSeconds)}
              </td>
              {mode === 'seeding' ? (
                <td>
                  <SeedProgress t={t} />
                </td>
              ) : (
                ''
              )}
              {mode === 'kept' ? (
                <td class="kept-cell">
                  {t.kept?.by === 'tag' ? (
                    <span class="tag">tag qBittorrent</span>
                  ) : (
                    <>
                      {t.kept?.note ? <span safe>{t.kept.note}</span> : ''}
                      {canAdmin ? <UnkeepButton value={`torrent:${t.hash}`} label={t.name} /> : ''}
                    </>
                  )}
                </td>
              ) : (
                ''
              )}
              <td safe>{t.addedOn.slice(0, 10)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function hostOf(url: string): string {
  if (!url) return '';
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
  rows: { path: string; size: number; extra?: string; unkeep?: string }[];
  /** Checkbox value prefix ("media" / "stray"); "disabled" shows greyed boxes. */
  select?: { kind: 'media' | 'stray'; disabled: boolean };
}) {
  return (
    <div class="table-wrap">
      <table data-table="paths">
        <thead>
          <tr>
            {select ? <th class="select" /> : ''}
            <th data-sort="text">Chemin</th>
            <th class="num" data-sort="num">
              Taille
            </th>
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
              <td class="num" data-value={String(r.size)} safe>
                {formatBytes(r.size)}
              </td>
              <td class="muted">
                <span safe>{r.extra ?? ''}</span>
                {r.unkeep ? <UnkeepButton value={r.unkeep} label={r.path} /> : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DuplicateTable({ groups }: { groups: DuplicateGroup[] }) {
  return (
    <div class="table-wrap">
      <table data-table="duplicates">
        <thead>
          <tr>
            <th>Copies (même taille, inodes différents)</th>
            <th class="num" data-sort="num">
              Taille
            </th>
            <th class="num" data-sort="num">
              Récupérable
            </th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <tr>
              <td>
                {g.files.map((f) => (
                  <div>
                    <span class="tag">{f.area === 'media' ? 'média' : 'torrent'}</span>
                    <code safe>{f.path}</code>
                  </div>
                ))}
                {g.sameName ? '' : <span class="tag warn">noms différents : à vérifier</span>}
              </td>
              <td class="num" data-value={String(g.size)} safe>
                {formatBytes(g.size)}
              </td>
              <td class="num" data-value={String(g.wastedBytes)} safe>
                {formatBytes(g.wastedBytes)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Section title with a CSV export link. */
function SectionHead({ title, list, count }: { title: string; list: string; count: number }) {
  return (
    <div class="section-head">
      <h2 class="section" safe>
        {title} ({n(count)})
      </h2>
      {count > 0 ? (
        <a class="button small" href={`/orphans/export.csv?list=${list}`} download="">
          Exporter CSV
        </a>
      ) : (
        ''
      )}
    </div>
  );
}

export function OrphansPage(
  props: OrphansViewProps & {
    user?: User;
    canDeleteFiles?: boolean;
    trashDays?: number;
    notice?: string;
    keepTag?: string;
    seedRules?: string[];
  },
) {
  const r = props.report;
  const admin = props.canAdmin === true;
  const fileSelect = (kind: 'media' | 'stray') =>
    admin ? { kind, disabled: props.canDeleteFiles !== true } : undefined;
  const byStatus = (status: TorrentVerdict['status']) =>
    r?.torrents.filter((t) => t.status === status) ?? [];
  const orphanTorrents = byStatus('orphan');
  const pendingTorrents = byStatus('pending');
  const seedingTorrents = byStatus('seeding');
  const keptTorrents = byStatus('kept');
  const keptFiles = r?.keptFiles ?? [];
  const duplicates = r?.duplicates ?? [];
  return (
    <Layout title="Orphelins — NasBoard" user={props.user}>
      <h1>Orphelins</h1>
      {props.notice ? (
        <p class="notice ok" role="status" safe>
          {props.notice}
        </p>
      ) : (
        ''
      )}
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
          <SectionHead title="Torrents orphelins" list="torrents" count={orphanTorrents.length} />
          <p class="muted">
            Aucun de leurs fichiers n'est référencé par Radarr ou Sonarr (ni par chemin, ni par
            hardlink). « Libérable » : espace rendu en supprimant le torrent et ses données, sans
            toucher aux autres torrents ; un cross-seed ne libère rien tant que ses jumeaux restent.
          </p>
          {orphanTorrents.length > 0 ? (
            <TorrentTable torrents={orphanTorrents} mode="orphan" selectable={admin} />
          ) : (
            <p>Aucun.</p>
          )}

          <SectionHead
            title="Fichiers médias orphelins"
            list="media"
            count={r.mediaOrphans.length}
          />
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

          <SectionHead
            title="Fichiers de torrents sans torrent"
            list="stray"
            count={r.strayFiles.length}
          />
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

          <SectionHead title="Hardlinks manquants" list="duplicates" count={duplicates.length} />
          <p class="muted">
            Gros fichiers de même taille et même extension mais sur des inodes différents : une
            copie là où un hardlink était attendu (import par copie, cross-seed non lié). Ils
            occupent l'espace deux fois. NasBoard ne les modifie pas : vérifiez le réglage des
            hardlinks de vos *arr et de votre outil de cross-seed.
          </p>
          {duplicates.length > 0 ? <DuplicateTable groups={duplicates} /> : <p>Aucun.</p>}

          <details open={seedingTorrents.length > 0}>
            <summary>Torrents orphelins en seed obligatoire ({n(seedingTorrents.length)})</summary>
            <p class="muted">
              Orphelins, mais pas encore au ratio ou à la durée de seed demandés par leur tracker ;
              proposés à la suppression dès que l'un des deux est atteint.{' '}
              <span safe>
                {props.seedRules && props.seedRules.length > 0
                  ? `Règles : ${props.seedRules.join(' ; ')}.`
                  : 'Aucune règle configurée.'}
              </span>{' '}
              {admin ? <a href="/admin/orphans">Modifier les règles</a> : ''}
            </p>
            {seedingTorrents.length > 0 ? (
              <TorrentTable torrents={seedingTorrents} mode="seeding" />
            ) : (
              ''
            )}
          </details>

          <details>
            <summary>Gardés ({n(keptTorrents.length + keptFiles.length)})</summary>
            <p class="muted" safe>
              Orphelins mis de côté : jamais proposés à la suppression.{' '}
              {props.keepTag
                ? `Un torrent portant le tag « ${props.keepTag} » dans qBittorrent est aussi gardé.`
                : ''}
            </p>
            {keptTorrents.length > 0 ? (
              <TorrentTable torrents={keptTorrents} mode="kept" canAdmin={admin} />
            ) : (
              ''
            )}
            {keptFiles.length > 0 ? (
              <PathTable
                rows={keptFiles.map((k) => ({
                  path: k.path,
                  size: k.size,
                  extra: k.note ?? (k.kind === 'media' ? 'média' : 'sans torrent'),
                  unkeep: admin ? `${k.kind}:${k.path}` : undefined,
                }))}
              />
            ) : (
              ''
            )}
          </details>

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
            <TorrentTable torrents={pendingTorrents} mode="pending" />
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
                Cochez des éléments : « Garder » les retire des listes, « Préparer la suppression »
                affiche un aperçu avant toute action.
              </span>
              <div class="actions">
                <input
                  type="text"
                  name="note"
                  maxlength="200"
                  placeholder="Note (facultative)"
                  aria-label="Note pour les éléments gardés"
                  class="keep-note"
                />
                <button type="submit" class="button" formaction="/orphans/keep">
                  Garder
                </button>
                <button type="submit" class="button danger">
                  Préparer la suppression…
                </button>
              </div>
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
