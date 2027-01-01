import type { NotifierKind } from '../alerts/notifier.js';
import type { AlertRules } from '../alerts/rules.js';
import type { Alert } from '../alerts/service.js';
import type { User } from '../auth/users.js';
import { formatRelative } from '../lib/format.js';
import { AdminLayout } from './admin-layout.js';

export interface AlertsPageProps {
  user: User;
  error?: string;
  ok?: string;
  rules: AlertRules;
  /** Never the secret itself. */
  notifier: { kind: NotifierKind; url?: string; hasSecret: boolean; secretUnreadable: boolean };
  deliveryError?: string;
  active: Alert[];
  resolved: Alert[];
}

const KINDS: { kind: NotifierKind; label: string }[] = [
  { kind: 'none', label: 'Aucun (rien n’est envoyé)' },
  { kind: 'ntfy', label: 'ntfy' },
  { kind: 'gotify', label: 'Gotify' },
  { kind: 'discord', label: 'Discord' },
];

function Check({ name, checked, label }: { name: string; checked: boolean; label: string }) {
  return (
    <label class="check">
      <input type="checkbox" name={name} value="1" checked={checked} /> <span safe>{label}</span>
    </label>
  );
}

function AlertTable({ alerts, closed }: { alerts: Alert[]; closed?: boolean }) {
  return (
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Problème</th>
            <th>Depuis</th>
            <th>{closed ? 'Résolu' : 'Envoyée'}</th>
          </tr>
        </thead>
        <tbody>
          {alerts.map((a) => (
            <tr>
              <td>
                <span class={`tag ${a.level === 'error' ? 'bad' : 'warn'}`}>
                  {a.level === 'error' ? 'Erreur' : 'Attention'}
                </span>{' '}
                <strong safe>{a.title}</strong>
                <br />
                <small class="muted" safe>
                  {a.message}
                </small>
              </td>
              <td class="nowrap" safe>
                {formatRelative(a.since)}
              </td>
              <td class="nowrap" safe>
                {closed
                  ? formatRelative(a.resolvedAt ?? '')
                  : a.notifiedAt
                    ? formatRelative(a.notifiedAt)
                    : 'non'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AlertsPage(p: AlertsPageProps) {
  const { rules, notifier } = p;
  return (
    <AdminLayout user={p.user} tab="alerts" title="Alertes" error={p.error} ok={p.ok}>
      <p class="muted">
        NasBoard vérifie ces règles chaque minute et prévient une fois au début du problème, une
        fois à la fin. Une alerte ne déclenche jamais d'action.
      </p>
      {p.deliveryError ? (
        <p class="notice error" role="alert" safe>
          Le dernier envoi a échoué ({p.deliveryError}). Nouvel essai toutes les cinq minutes.
        </p>
      ) : (
        ''
      )}

      <h2 class="section">En cours</h2>
      {p.active.length > 0 ? <AlertTable alerts={p.active} /> : <p class="muted">Aucune alerte.</p>}

      <div class="columns stack">
        <form class="card form" method="post" action="/admin/notifier" id="notifier">
          <h2>Canal d'envoi</h2>
          <label>
            Service
            <select name="kind">
              {KINDS.map((k) => (
                <option value={k.kind} selected={k.kind === notifier.kind} safe>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Adresse (ntfy, Gotify)
            <input
              name="url"
              type="url"
              value={notifier.url ?? ''}
              placeholder="https://ntfy.sh/mon-sujet"
            />
            <small class="hint">
              ntfy : l'adresse du sujet. Sur ntfy.sh, qui connaît le sujet lit les messages :
              choisissez un nom difficile à deviner. Gotify : l'adresse du serveur.
            </small>
          </label>
          <label>
            Secret
            <input
              name="secret"
              type="password"
              autocomplete="new-password"
              placeholder={notifier.hasSecret ? '•••••••• enregistré — vide = inchangé' : ''}
            />
            <small class="hint">
              ntfy : jeton d'accès, facultatif. Gotify : jeton d'application. Discord : adresse
              complète du webhook.
              {notifier.secretUnreadable
                ? ' Le secret enregistré est illisible (clé maître changée) : saisissez-le à nouveau.'
                : ''}
            </small>
          </label>
          {notifier.hasSecret ? (
            <label class="check">
              <input type="checkbox" name="clearSecret" value="1" /> Effacer le secret enregistré
            </label>
          ) : (
            ''
          )}
          <p class="hint">
            Les messages contiennent des noms de torrents, de conteneurs et de services.
          </p>
          <p class="connector-status" id="notifier-status" aria-live="polite" />
          <div class="actions">
            <button
              type="button"
              class="button"
              hx-post="/admin/notifier/test"
              hx-include="#notifier"
              hx-target="#notifier-status"
            >
              Envoyer un test
            </button>
            <button type="submit" class="button primary">
              Enregistrer
            </button>
          </div>
        </form>

        <form class="card form" method="post" action="/admin/settings/alerts">
          <h2>Règles</h2>
          <Check name="services" checked={rules.services} label="Un service est injoignable" />
          <label>
            … depuis plus de (minutes)
            <input
              name="serviceMinutes"
              type="number"
              min="0"
              max="1440"
              value={String(rules.serviceMinutes)}
              required
            />
          </label>
          <Check name="containers" checked={rules.containers} label="Un conteneur est en erreur" />
          <Check
            name="jobs"
            checked={rules.jobs}
            label="Un scan, le calcul des orphelins ou la sauvegarde échoue"
          />
          <Check name="stuck" checked={rules.stuck} label="Un téléchargement ou un import coince" />
          <label>
            Torrent bloqué après (heures sans données)
            <input
              name="stuckHours"
              type="number"
              min="1"
              max="720"
              value={String(rules.stuckHours)}
              required
            />
            <small class="hint">Sert aussi à la page Activité.</small>
          </label>
          <div class="field-row">
            <label>
              Disque plein à (%)
              <input
                name="diskPercent"
                type="number"
                min="0"
                max="99"
                value={String(rules.diskPercent)}
                required
              />
              <small class="hint">0 : désactivé.</small>
            </label>
            <label>
              Orphelins au-delà de (Go)
              <input
                name="orphanGb"
                type="number"
                min="0"
                max="1000000"
                value={String(rules.orphanGb)}
                required
              />
              <small class="hint">0 : désactivé.</small>
            </label>
          </div>
          <Check name="weekly" checked={rules.weekly} label="Résumé chaque lundi à 9 h" />
          <p class="hint">
            Disque, ajouts, sorties à venir, orphelins, mises à jour et alertes de la semaine.
          </p>
          <p class="connector-status" id="summary-status" aria-live="polite" />
          <div class="actions">
            {notifier.kind !== 'none' ? (
              <button
                type="button"
                class="button"
                hx-post="/admin/summary/send"
                hx-params="none"
                hx-target="#summary-status"
              >
                Envoyer le résumé maintenant
              </button>
            ) : (
              ''
            )}
            <button type="submit" class="button primary">
              Enregistrer
            </button>
          </div>
        </form>
      </div>

      {p.resolved.length > 0 ? (
        <>
          <h2 class="section">Résolues récemment</h2>
          <AlertTable alerts={p.resolved} closed={true} />
        </>
      ) : (
        ''
      )}
    </AdminLayout>
  );
}
