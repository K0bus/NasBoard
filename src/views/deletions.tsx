import type { User } from '../auth/users.js';
import type { PlanPreview } from '../deletions/plan.js';
import type { ItemResult, JournalRun, StoredPlan } from '../deletions/service.js';
import type { TrashBatch } from '../deletions/trash.js';
import { formatBytes, formatRelative } from '../lib/format.js';
import { Layout } from './layout.js';

const KIND_LABEL = { torrent: 'Torrent', media: 'Fichier média', stray: 'Fichiers sans torrent' };
const STATUS_LABEL = { done: 'supprimé', skipped: 'ignoré', failed: 'échec' };
export const CONFIRM_WORD = 'SUPPRIMER';

function Notice({ error }: { error?: string }) {
  return error ? (
    <p class="notice error" role="alert" safe>
      {error}
    </p>
  ) : (
    ''
  );
}

export function PreviewPage(props: {
  user: User;
  plan: StoredPlan;
  preview: PlanPreview;
  canDeleteFiles: boolean;
  trashDays: number;
  error?: string;
}) {
  const { plan, preview } = props;
  const torrents = preview.items.filter((i) => i.kind === 'torrent');
  const files = preview.items.filter((i) => i.kind !== 'torrent');
  const blocked = files.length > 0 && !props.canDeleteFiles;
  return (
    <Layout title="Aperçu de la suppression — NasBoard" user={props.user}>
      <h1>Aperçu de la suppression</h1>
      <Notice error={props.error} />
      <p class="muted" safe>
        Aperçu valable jusqu'à {plan.expiresAt.slice(11, 16)} UTC. Rien n'a encore été supprimé.
      </p>
      {preview.rejected.length > 0 ? (
        <p class="notice warn" safe>
          {preview.rejected.length} élément(s) ne sont plus orphelins et ont été retirés de la
          sélection.
        </p>
      ) : (
        ''
      )}
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Type</th>
              <th>Élément</th>
              <th class="num">Taille</th>
              <th class="num">Fichiers</th>
            </tr>
          </thead>
          <tbody>
            {preview.items.map((i) => (
              <tr>
                <td safe>{KIND_LABEL[i.kind]}</td>
                <td>
                  {i.kind === 'torrent' ? <span safe>{i.label}</span> : <code safe>{i.label}</code>}
                  {i.warnings.map((w) => (
                    <p class="tile-message warn-text" safe>
                      ⚠ {w}
                    </p>
                  ))}
                </td>
                <td class="num" safe>
                  {formatBytes(i.size)}
                </td>
                <td class="num" safe>
                  {String(i.paths.length)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <form method="post" action={`/deletions/plan/${plan.id}/execute`} class="card form stack">
        {torrents.length > 0 ? (
          <fieldset class="form">
            <legend>Torrents ({torrents.length})</legend>
            <label class="check">
              <input type="radio" name="mode" value="with-data" checked /> Retirer le torrent et ses
              données — libère <strong safe>{formatBytes(preview.freedBytes['with-data'])}</strong>
            </label>
            <label class="check">
              <input type="radio" name="mode" value="torrent-only" /> Retirer seulement le torrent
              (les fichiers restent) — libère{' '}
              <strong safe>{formatBytes(preview.freedBytes['torrent-only'])}</strong>
            </label>
            <p class="muted">
              Les données des torrents sont supprimées par qBittorrent, définitivement (pas de
              corbeille).
            </p>
          </fieldset>
        ) : (
          <p>
            Espace libéré estimé :{' '}
            <strong safe>{formatBytes(preview.freedBytes['with-data'])}</strong>
          </p>
        )}
        {files.length > 0 ? (
          <p class={blocked ? 'notice error' : 'muted'} safe>
            {blocked
              ? `${files.length} élément(s) de fichiers ne peuvent pas être supprimés : /data est en lecture seule.`
              : props.trashDays > 0
                ? `Les fichiers (${files.length} élément(s)) partent dans la corbeille .nasboard-trash, restaurables pendant ${props.trashDays} jour(s) : l'espace n'est rendu qu'à la purge.`
                : `Les fichiers (${files.length} élément(s)) sont supprimés immédiatement (corbeille à 0 jour dans l’administration).`}
          </p>
        ) : (
          ''
        )}
        <p class="muted">
          Juste avant d'agir, NasBoard rescanne ces fichiers et recalcule les orphelins : un élément
          qui ne l'est plus est ignoré.
        </p>
        <label>
          Pour confirmer, tapez {CONFIRM_WORD}
          <input name="confirm" required autocomplete="off" pattern={CONFIRM_WORD} />
        </label>
        <div class="inline">
          <button type="submit" class="button danger">
            Supprimer définitivement
          </button>
          <a class="button" href="/orphans">
            Annuler
          </a>
        </div>
      </form>
    </Layout>
  );
}

export function ResultsTable({ results }: { results: ItemResult[] }) {
  return (
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Résultat</th>
            <th>Type</th>
            <th>Élément</th>
            <th class="num">Taille</th>
            <th>Détail</th>
          </tr>
        </thead>
        <tbody>
          {results.map((r) => (
            <tr>
              <td>
                <span class={`tag ${r.status === 'done' ? '' : 'warn'}`} safe>
                  {STATUS_LABEL[r.status]}
                </span>
              </td>
              <td safe>{KIND_LABEL[r.kind]}</td>
              <td>
                <code safe>{r.target}</code>
              </td>
              <td class="num" safe>
                {formatBytes(r.bytes)}
              </td>
              <td class="muted detail" safe>
                {[
                  r.mode === 'with-data'
                    ? 'avec données'
                    : r.mode === 'torrent-only'
                      ? 'torrent seul'
                      : r.mode === 'trash'
                        ? 'corbeille'
                        : r.mode === 'unlink'
                          ? 'supprimé'
                          : '',
                  r.message ?? '',
                ]
                  .filter(Boolean)
                  .join(' — ')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ResultPage(props: { user: User; plan: StoredPlan; results: ItemResult[] }) {
  const done = props.results.filter((r) => r.status === 'done').length;
  return (
    <Layout title="Suppression effectuée — NasBoard" user={props.user}>
      <h1>Résultat de la suppression</h1>
      <p safe>
        {done} élément(s) supprimé(s) sur {props.results.length}
        {props.plan.trashBatch
          ? ` ; fichiers dans la corbeille (lot ${props.plan.trashBatch})`
          : ''}
        . Les orphelins sont recalculés dans quelques secondes.
      </p>
      <ResultsTable results={props.results} />
      <p class="stack">
        <a class="button" href="/orphans">
          Retour aux orphelins
        </a>{' '}
        <a class="button" href="/deletions">
          Journal et corbeille
        </a>
      </p>
    </Layout>
  );
}

export function JournalPage(props: {
  user: User;
  journal: JournalRun[];
  trash: TrashBatch[];
  trashDays: number;
  error?: string;
  ok?: string;
}) {
  return (
    <Layout title="Suppressions — NasBoard" user={props.user}>
      <h1>Suppressions</h1>
      <Notice error={props.error} />
      {props.ok ? (
        <p class="notice ok" safe>
          {props.ok}
        </p>
      ) : (
        ''
      )}
      <h2 class="section">Corbeille</h2>
      <p class="muted" safe>
        {props.trashDays > 0
          ? `Fichiers supprimés par NasBoard, purgés après ${props.trashDays} jour(s). Restaurer remet chaque fichier à sa place, s'il est libre.`
          : 'Corbeille désactivée (0 jour dans l’administration) : les fichiers sont supprimés immédiatement.'}
      </p>
      {props.trash.length > 0 ? (
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Lot</th>
                <th class="num">Fichiers</th>
                <th class="num">Taille</th>
                <th>Purge</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {props.trash.map((b) => (
                <tr>
                  <td>
                    <code safe>{b.name}</code>
                  </td>
                  <td class="num" safe>
                    {String(b.files)}
                  </td>
                  <td class="num" safe>
                    {formatBytes(b.size)}
                  </td>
                  <td safe>{b.purgeAt.slice(0, 16).replace('T', ' ')} UTC</td>
                  <td>
                    <div class="actions">
                      <form
                        method="post"
                        action={`/deletions/trash/${b.name}/restore`}
                        class="inline"
                      >
                        <button type="submit" class="button">
                          Restaurer
                        </button>
                      </form>
                      <form
                        method="post"
                        action={`/deletions/trash/${b.name}/purge`}
                        class="inline"
                      >
                        <label class="confirm">
                          <input type="checkbox" name="confirm" value="yes" required /> confirmer
                        </label>
                        <button type="submit" class="button danger">
                          Vider maintenant
                        </button>
                      </form>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>Corbeille vide.</p>
      )}

      <h2 class="section">Journal</h2>
      {props.journal.length === 0 ? <p>Aucune suppression pour l'instant.</p> : ''}
      {props.journal.map((run) => (
        <section class="stack">
          <p safe>
            {run.at.slice(0, 16).replace('T', ' ')} UTC ({formatRelative(run.at)}) par{' '}
            {run.username}
          </p>
          <ResultsTable results={run.results} />
        </section>
      ))}
    </Layout>
  );
}
