import type { Children } from '@kitajs/html';
import type { AuditEntry } from '../auth/audit.js';
import type { User } from '../auth/users.js';
import type { ServiceStatus } from '../connectors/types.js';
import { formatRelative } from '../lib/format.js';
import { type ConnectorId, formatMappings, type SectionValues } from '../settings/schema.js';
import type { SeedRuleRow } from '../settings/store.js';
import { AdminLayout } from './admin-layout.js';
import { ACTION_LABEL } from './auth.js';

interface Base {
  user: User;
  error?: string;
  ok?: string;
}

const num = (v: number) => String(v);

function Hint({ children }: { children: Children }) {
  return <small class="hint">{children}</small>;
}

// --- Général ----------------------------------------------------------------------------------

export interface GeneralProps extends Base {
  values: Pick<SectionValues, 'general' | 'scan' | 'session' | 'retention'>;
  webhookTokenSet: boolean;
  metricsTokenSet: boolean;
  dataRoot: string;
  backupDir: string;
}

export function GeneralPage(p: GeneralProps) {
  const { general, scan, session, retention } = p.values;
  return (
    <AdminLayout user={p.user} tab="general" title="Général" error={p.error} ok={p.ok}>
      <p class="muted">
        Les changements s'appliquent immédiatement, sans redémarrage. Dossier des données :{' '}
        <code safe>{p.dataRoot}</code> (variable <code>DATA_ROOT</code>).
      </p>
      <div class="columns stack">
        <form class="card form" method="post" action="/admin/settings/scan">
          <h2>Index des fichiers</h2>
          <label>
            Scan complet toutes les… (minutes)
            <input
              name="intervalMinutes"
              type="number"
              min="0"
              max="10080"
              value={num(scan.intervalMinutes)}
              required
            />
            <Hint>0 : seulement au démarrage et sur webhook.</Hint>
          </label>
          <label>
            Dossiers de la médiathèque
            <input name="mediaDirs" value={scan.mediaDirs.join(', ')} required />
            <Hint>Sous DATA_ROOT, séparés par des virgules.</Hint>
          </label>
          <label>
            Dossiers des torrents
            <input name="torrentDirs" value={scan.torrentDirs.join(', ')} required />
            <Hint>
              Y compris les dossiers de liens cross-seed. Un changement relance un scan complet.
            </Hint>
          </label>
          <button type="submit" class="button primary">
            Enregistrer
          </button>
        </form>

        <form class="card form" method="post" action="/admin/settings/general">
          <h2>Services</h2>
          <div class="field-row">
            <label>
              Torrents : rafraîchir toutes les… (s)
              <input
                name="torrentPollSeconds"
                type="number"
                min="5"
                max="3600"
                value={num(general.torrentPollSeconds)}
                required
              />
            </label>
            <label>
              Autres services (s)
              <input
                name="statusPollSeconds"
                type="number"
                min="30"
                max="86400"
                value={num(general.statusPollSeconds)}
                required
              />
            </label>
          </div>
          <label>
            Délai maximal d'une requête (ms)
            <input
              name="httpTimeoutMs"
              type="number"
              min="1000"
              max="120000"
              value={num(general.httpTimeoutMs)}
              required
            />
          </label>
          <label>
            Correspondances de chemins
            <input
              name="pathMappings"
              value={formatMappings(general.pathMappings)}
              placeholder="/downloads=/data/torrents"
            />
            <Hint>
              Paires distant=local séparées par des virgules. Inutile si tous les conteneurs montent
              /data.
            </Hint>
          </label>
          <button type="submit" class="button primary">
            Enregistrer
          </button>
        </form>

        <form class="card form" method="post" action="/admin/settings/session">
          <h2>Sessions</h2>
          <div class="field-row">
            <label>
              Durée maximale (jours)
              <input
                name="ttlDays"
                type="number"
                step="any"
                min="0.1"
                max="365"
                value={num(session.ttlDays)}
                required
              />
            </label>
            <label>
              Fermée après inactivité (jours)
              <input
                name="idleDays"
                type="number"
                step="any"
                min="0.1"
                max="365"
                value={num(session.idleDays)}
                required
              />
            </label>
          </div>
          <Hint>S'applique aux sessions existantes dès leur prochaine requête.</Hint>
          <button type="submit" class="button primary">
            Enregistrer
          </button>
        </form>

        <form class="card form" method="post" action="/admin/settings/retention">
          <h2>Conservation</h2>
          <label>
            Corbeille (jours)
            <input
              name="trashDays"
              type="number"
              step="any"
              min="0"
              max="365"
              value={num(retention.trashDays)}
              required
            />
            <Hint>
              Les fichiers supprimés attendent dans DATA_ROOT/.nasboard-trash. 0 : suppression
              immédiate.
            </Hint>
          </label>
          <label>
            Sauvegardes de la base (jours)
            <input
              name="backupKeepDays"
              type="number"
              min="0"
              max="3650"
              value={num(retention.backupKeepDays)}
              required
            />
            <Hint>
              Une copie par jour dans <code safe>{p.backupDir}</code>. 0 : désactivées.
            </Hint>
          </label>
          <button type="submit" class="button primary">
            Enregistrer
          </button>
        </form>

        <form class="card form" method="post" action="/admin/webhook" data-token-form>
          <h2>Webhooks Radarr / Sonarr</h2>
          <p>
            Jeton :{' '}
            {p.webhookTokenSet ? (
              <span class="tag">défini</span>
            ) : (
              <span class="tag warn">non défini, webhooks désactivés</span>
            )}
          </p>
          <label>
            Nouveau jeton
            <input
              name="token"
              type="password"
              autocomplete="new-password"
              minlength="16"
              maxlength="200"
              pattern="[A-Za-z0-9_.~\-]+"
            />
            <Hint>16 caractères minimum. Le jeton enregistré n'est jamais réaffiché.</Hint>
          </label>
          <p class="webhook-url" hidden>
            Dans Radarr et Sonarr (Connect › Webhook, POST) :<br />
            <code data-token-prefix="http://nasboard:3000/webhooks/radarr?token="></code>
          </p>
          <div class="actions">
            <button type="button" class="button" data-generate-token hidden>
              Générer
            </button>
            <button type="submit" class="button primary">
              Enregistrer
            </button>
            {p.webhookTokenSet ? (
              <button type="submit" class="button danger" name="clear" value="1" formnovalidate>
                Désactiver les webhooks
              </button>
            ) : (
              ''
            )}
          </div>
        </form>

        <form class="card form" method="post" action="/admin/metrics" data-token-form>
          <h2>Métriques Prometheus</h2>
          <p>
            Jeton :{' '}
            {p.metricsTokenSet ? (
              <span class="tag">défini</span>
            ) : (
              <span class="tag warn">non défini, métriques désactivées</span>
            )}
          </p>
          <label>
            Nouveau jeton
            <input
              name="token"
              type="password"
              autocomplete="new-password"
              minlength="16"
              maxlength="200"
              pattern="[A-Za-z0-9_.~\-]+"
            />
            <Hint>16 caractères minimum. Le jeton enregistré n'est jamais réaffiché.</Hint>
          </label>
          <p class="webhook-url" hidden>
            Prometheus lit <code>/metrics</code> avec l'en-tête :<br />
            <code data-token-prefix="Authorization: Bearer "></code>
          </p>
          <div class="actions">
            <button type="button" class="button" data-generate-token hidden>
              Générer
            </button>
            <button type="submit" class="button primary">
              Enregistrer
            </button>
            {p.metricsTokenSet ? (
              <button type="submit" class="button danger" name="clear" value="1" formnovalidate>
                Désactiver les métriques
              </button>
            ) : (
              ''
            )}
          </div>
        </form>
      </div>
    </AdminLayout>
  );
}

// --- Connecteurs ------------------------------------------------------------------------------

export interface ConnectorView {
  id: ConnectorId;
  label: string;
  kind: 'apiKey' | 'login' | 'statusPage';
  enabled: boolean;
  url?: string;
  username?: string;
  statusPage?: string;
  hasSecret: boolean;
  secretUnreadable: boolean;
  status?: ServiceStatus;
  icon?: string;
}

export function ConnectorStatus({ status }: { status?: ServiceStatus }) {
  if (!status) return <span class="muted">Pas encore vérifié.</span>;
  return (
    <span class={status.online ? 'ok-text' : 'error'}>
      <span class={`dot ${status.online ? 'up' : 'down'}`} aria-hidden="true" />{' '}
      {status.online ? (
        <span safe>{`En ligne${status.version ? ` — version ${status.version}` : ''}`}</span>
      ) : (
        <span safe>{`Injoignable : ${status.error ?? 'erreur inconnue'}`}</span>
      )}
      {status.checkedAt ? (
        <small class="muted" safe>
          {` (${formatRelative(status.checkedAt)})`}
        </small>
      ) : (
        ''
      )}
    </span>
  );
}

function ConnectorCard({ c }: { c: ConnectorView }) {
  const secretLabel = c.kind === 'apiKey' ? 'Clé API' : 'Mot de passe';
  return (
    <form
      class="card form connector"
      method="post"
      action={`/admin/connectors/${c.id}`}
      id={`connector-${c.id}`}
    >
      <header class="connector-head">
        {c.icon ? <img class="connector-icon" src={c.icon} alt="" width="32" height="32" /> : ''}
        <h2 safe>{c.label}</h2>
        <label class="check switch">
          <input type="checkbox" name="enabled" value="1" checked={c.enabled} /> Activé
        </label>
      </header>
      <label>
        Adresse
        <input name="url" type="url" value={c.url ?? ''} placeholder="http://service:port" />
      </label>
      {c.kind === 'login' ? (
        <label>
          Identifiant
          <input name="username" autocomplete="off" value={c.username ?? ''} />
          <Hint>Vide si l'adresse de NasBoard est autorisée sans connexion.</Hint>
        </label>
      ) : (
        ''
      )}
      {c.kind === 'statusPage' ? (
        <label>
          Page de statut
          <input name="statusPage" value={c.statusPage ?? 'public'} />
        </label>
      ) : (
        <label>
          {secretLabel}
          <input
            name="secret"
            type="password"
            autocomplete="new-password"
            placeholder={c.hasSecret ? '•••••••• enregistré — vide = inchangé' : ''}
          />
          {c.secretUnreadable ? (
            <Hint>
              Le secret enregistré est illisible (clé maître changée) : saisissez-le à nouveau.
            </Hint>
          ) : (
            ''
          )}
          {c.id === 'arcane' ? (
            <Hint>
              Clé créée dans Arcane (Paramètres › Clés API). NasBoard ne fait que lire : limitez-la
              à la lecture des projets et des conteneurs. Environnement local uniquement.
            </Hint>
          ) : (
            ''
          )}
        </label>
      )}
      {c.kind !== 'statusPage' && c.hasSecret ? (
        <label class="check">
          <input type="checkbox" name="clearSecret" value="1" /> Effacer le secret enregistré
        </label>
      ) : (
        ''
      )}
      <p class="connector-status" id={`status-${c.id}`} aria-live="polite">
        <ConnectorStatus status={c.status} />
      </p>
      <div class="actions">
        <button
          type="button"
          class="button"
          hx-post={`/admin/connectors/${c.id}/test`}
          hx-include={`#connector-${c.id}`}
          hx-target={`#status-${c.id}`}
        >
          Tester
        </button>
        <button type="submit" class="button primary">
          Enregistrer
        </button>
      </div>
    </form>
  );
}

export function ConnectorsPage(p: Base & { connectors: ConnectorView[] }) {
  return (
    <AdminLayout user={p.user} tab="connectors" title="Connecteurs" error={p.error} ok={p.ok}>
      <p class="muted">
        Les secrets sont chiffrés en base et ne sont jamais réaffichés. « Tester » vérifie les
        valeurs du formulaire sans les enregistrer.
      </p>
      <div class="columns stack">
        {p.connectors.map((c) => (
          <ConnectorCard c={c} />
        ))}
      </div>
    </AdminLayout>
  );
}

// --- Orphelins --------------------------------------------------------------------------------

export function OrphanRulesPage(p: Base & { keepTag: string; rules: SeedRuleRow[] }) {
  return (
    <AdminLayout user={p.user} tab="orphans" title="Orphelins" error={p.error} ok={p.ok}>
      <form class="card form narrow" method="post" action="/admin/settings/orphans">
        <h2>Tag « garder »</h2>
        <label>
          Tag qBittorrent
          <input name="keepTag" value={p.keepTag} maxlength="64" />
          <Hint>
            Un torrent orphelin portant ce tag n'est jamais proposé à la suppression. Vide :
            désactivé.
          </Hint>
        </label>
        <button type="submit" class="button primary">
          Enregistrer
        </button>
      </form>

      <h2 class="section">Seed obligatoire par tracker</h2>
      <p class="muted">
        Un torrent orphelin n'est proposé à la suppression qu'une fois la règle de son tracker
        atteinte (ratio <strong>ou</strong> durée de seed). Le motif est un nom d'hôte
        (theoldschool.cc), un libellé (c411 couvre c411.org et tk.c411.tw) ou * pour les autres
        trackers. La première règle qui correspond s'applique ; * sert en dernier recours.
      </p>
      {p.rules.length > 0 ? (
        <div class="table-wrap">
          <table class="rules">
            <thead>
              <tr>
                <th>Tracker</th>
                <th>Ratio</th>
                <th>Jours</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {p.rules.map((r, i) => {
                const form = `rule-${r.id}`;
                return (
                  <tr>
                    <td>
                      <form id={form} method="post" action={`/admin/seed-rules/${r.id}`} />
                      <input
                        form={form}
                        name="match"
                        value={r.match}
                        required
                        aria-label="Tracker"
                      />
                    </td>
                    <td>
                      <input
                        form={form}
                        name="ratio"
                        type="number"
                        step="any"
                        min="0"
                        value={r.ratio === undefined ? '' : String(r.ratio)}
                        aria-label="Ratio"
                      />
                    </td>
                    <td>
                      <input
                        form={form}
                        name="days"
                        type="number"
                        step="any"
                        min="0"
                        value={r.days === undefined ? '' : String(r.days)}
                        aria-label="Jours"
                      />
                    </td>
                    <td>
                      <div class="actions">
                        <button form={form} type="submit" class="button small">
                          Enregistrer
                        </button>
                        <button
                          form={form}
                          type="submit"
                          class="button small"
                          formaction={`/admin/seed-rules/${r.id}/move`}
                          name="dir"
                          value="up"
                          disabled={i === 0}
                          formnovalidate
                          aria-label="Monter"
                        >
                          ↑
                        </button>
                        <button
                          form={form}
                          type="submit"
                          class="button small"
                          formaction={`/admin/seed-rules/${r.id}/move`}
                          name="dir"
                          value="down"
                          disabled={i === p.rules.length - 1}
                          formnovalidate
                          aria-label="Descendre"
                        >
                          ↓
                        </button>
                        <button
                          form={form}
                          type="submit"
                          class="button small danger"
                          formaction={`/admin/seed-rules/${r.id}/delete`}
                          formnovalidate
                        >
                          Supprimer
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p class="empty">
          Aucune règle : un torrent orphelin est proposé à la suppression dès qu'il est orphelin.
        </p>
      )}
      <form class="card form narrow stack" method="post" action="/admin/seed-rules">
        <h2>Nouvelle règle</h2>
        <label>
          Tracker
          <input name="match" required placeholder="c411, theoldschool.cc ou *" />
        </label>
        <div class="field-row">
          <label>
            Ratio
            <input name="ratio" type="number" step="any" min="0" placeholder="1" />
          </label>
          <label>
            Jours de seed
            <input name="days" type="number" step="any" min="0" placeholder="3" />
          </label>
        </div>
        <button type="submit" class="button primary">
          Ajouter
        </button>
      </form>
    </AdminLayout>
  );
}

// --- Journal ----------------------------------------------------------------------------------

export function JournalPage(
  p: Base & {
    entries: AuditEntry[];
    actions: string[];
    action?: string;
    page: number;
    hasMore: boolean;
  },
) {
  const link = (page: number) =>
    `/admin/journal?page=${page}${p.action ? `&action=${encodeURIComponent(p.action)}` : ''}`;
  return (
    <AdminLayout user={p.user} tab="journal" title="Journal" error={p.error} ok={p.ok}>
      <form class="table-tools" method="get" action="/admin/journal">
        <label>
          Action{' '}
          <select name="action" data-autosubmit>
            <option value="">toutes</option>
            {p.actions.map((a) => (
              <option value={a} selected={a === p.action} safe>
                {ACTION_LABEL[a] ?? a}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" class="button small">
          Filtrer
        </button>
      </form>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Quand</th>
              <th>Qui</th>
              <th>Quoi</th>
              <th>Adresse</th>
            </tr>
          </thead>
          <tbody>
            {p.entries.map((e) => (
              <tr>
                <td class="nowrap" safe>
                  {e.at.replace('T', ' ').slice(0, 19)}
                </td>
                <td safe>{e.username ?? '—'}</td>
                <td safe>
                  {ACTION_LABEL[e.action] ?? e.action}
                  {e.detail ? ` — ${e.detail}` : ''}
                </td>
                <td safe>{e.ip ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {p.entries.length === 0 ? <p class="empty">Aucune entrée.</p> : ''}
      <div class="actions stack">
        {p.page > 1 ? (
          <a class="button" href={link(p.page - 1)}>
            ← Plus récentes
          </a>
        ) : (
          ''
        )}
        {p.hasMore ? (
          <a class="button" href={link(p.page + 1)}>
            Plus anciennes →
          </a>
        ) : (
          ''
        )}
      </div>
    </AdminLayout>
  );
}
