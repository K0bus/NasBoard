import { hueClass, monogram } from '../apps/home.js';
import { containerIcon, iconForName, iconUrl } from '../apps/icons.js';
import type { User } from '../auth/users.js';
import type { ContainersModel, ServiceRow, Stack } from '../containers/model.js';
import { formatRelative } from '../lib/format.js';
import { Layout } from './layout.js';

export interface ContainersProps {
  configured: boolean;
  model?: ContainersModel;
  error?: string;
  fetchedAt?: string;
}

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

function Chevron() {
  return (
    <svg
      class="chev"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2.2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function SmallIcon({ slug, name }: { slug?: string; name: string }) {
  return slug ? (
    <span class="svc-icon" aria-hidden="true">
      <img src={iconUrl(slug)} alt="" width="18" height="18" loading="lazy" />
    </span>
  ) : (
    <span class={`svc-icon ${hueClass(name)}`} aria-hidden="true" safe>
      {monogram(name).slice(0, 1)}
    </span>
  );
}

function stackIcon(s: Stack): string | undefined {
  if (s.kind === 'standalone') return 'docker';
  return iconForName(s.name) ?? s.rows.map((r) => containerIcon(r.container)).find(Boolean);
}

function stackLevel(s: Stack): 'ok' | 'error' | 'neutral' {
  if (s.errors > 0) return 'error';
  return s.kind === 'arcane' && s.expected > 0 ? 'ok' : 'neutral';
}

function Row({ row }: { row: ServiceRow }) {
  const c = row.container;
  const title = c.service ?? c.name;
  return (
    <tr>
      <td>
        <div class="svc">
          <SmallIcon slug={containerIcon(c)} name={title} />
          <div>
            <strong safe>{title}</strong>
            {c.name !== title ? <small safe>{c.name}</small> : ''}
          </div>
        </div>
      </td>
      <td class="col-image">
        <code safe>{c.image}</code>
      </td>
      <td>
        <span class={`ct-state ${row.level}`}>
          <span class={`dot ${row.level === 'ok' ? 'up' : row.level === 'error' ? 'down' : ''}`} />
          <span safe>{row.label}</span>
        </span>
      </td>
      <td class="col-since num" safe>
        {c.since ?? '—'}
      </td>
      <td>
        {c.update ? (
          <span class="tag warn ct-update" safe>
            {c.update.version ?? 'nouvelle image'}
          </span>
        ) : (
          <span class="muted">—</span>
        )}
      </td>
      <td class="col-access">
        {c.url ? (
          <a href={c.url} target="_blank" rel="noopener noreferrer" safe>
            {c.url.replace(/^https:\/\//, '')}
          </a>
        ) : (
          <span class="muted">—</span>
        )}
      </td>
    </tr>
  );
}

function StackCard({ stack: s }: { stack: Stack }) {
  const level = stackLevel(s);
  const slug = stackIcon(s);
  return (
    <details
      class={`card stack-card state-${level}`}
      open={s.errors > 0}
      data-key={s.key}
      data-default-open={s.errors > 0 ? '1' : '0'}
      data-problem={s.errors > 0 || s.kind === 'orphan' ? '1' : '0'}
      data-updates={s.updates > 0 ? '1' : '0'}
    >
      <summary>
        <Chevron />
        {slug ? (
          <span class="app-icon has-img" aria-hidden="true">
            <img src={iconUrl(slug)} alt="" width="24" height="24" loading="lazy" />
          </span>
        ) : (
          <span class={`app-icon ${hueClass(s.name)}`} aria-hidden="true" safe>
            {monogram(s.name)}
          </span>
        )}
        <span class="stack-name" safe>
          {s.name}
        </span>
        <span class={`count ${level}`} title="Conteneurs en marche / attendus">
          {s.expected > 0 ? `${s.running}/${s.expected}` : 'arrêtée'}
        </span>
        <span class="stack-meta">
          {s.gitOps ? <span class="tag">GitOps</span> : ''}
          {s.kind === 'orphan' ? (
            <span class="tag warn" title="Label compose présent, projet inconnu d'Arcane">
              Hors Arcane
            </span>
          ) : (
            ''
          )}
          {s.updates > 0 ? (
            <span class="tag warn">{plural(s.updates, 'mise à jour', 'mises à jour')}</span>
          ) : (
            ''
          )}
        </span>
      </summary>
      {s.rows.length > 0 ? (
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Service</th>
                <th class="col-image">Image</th>
                <th>État</th>
                <th class="col-since num">Depuis</th>
                <th>Mise à jour</th>
                <th class="col-access">Accès</th>
              </tr>
            </thead>
            <tbody>
              {s.rows.map((row) => (
                <Row row={row} />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p class="muted stack-note">Aucun conteneur : la stack n'est pas déployée.</p>
      )}
      {s.kind === 'orphan' ? (
        <p class="muted stack-note">
          Ces conteneurs portent un label compose mais aucun projet Arcane ne lui correspond : reste
          d'une ancienne stack ?
        </p>
      ) : s.kind === 'standalone' ? (
        <p class="muted stack-note">
          Conteneurs sans label compose (templates Unraid, docker run…).
        </p>
      ) : (
        ''
      )}
      {s.finished > 0 ? (
        <p class="muted stack-note">
          « Terminé (0) » : tâche ponctuelle (init) terminée normalement, pas une panne.
        </p>
      ) : (
        ''
      )}
    </details>
  );
}

/** The part refreshed every 30 s. */
export function ContainersContent({ configured, model, error, fetchedAt }: ContainersProps) {
  if (!configured) {
    return (
      <p class="muted">
        Le connecteur Arcane n'est pas configuré.{' '}
        <a href="/admin/connectors#connector-arcane">Le configurer</a>
      </p>
    );
  }
  const t = model?.totals;
  return (
    <>
      {error ? (
        <p class="notice error" role="alert" safe>
          {`Arcane injoignable (${error}) : données du ${fetchedAt && model ? formatRelative(fetchedAt) : '—'}.`}
        </p>
      ) : (
        ''
      )}
      {t ? (
        <p class="ct-summary">
          <span class={`big ${t.errors > 0 ? 'error' : 'ok-text'}`}>
            {t.errors > 0
              ? `${plural(t.errors, 'conteneur', 'conteneurs')} en erreur`
              : 'Tout tourne'}
          </span>
          <span class="muted">
            {`${t.running} en marche · ${plural(t.containers, 'conteneur', 'conteneurs')} · ${plural(model.stacks.filter((s) => s.kind === 'arcane').length, 'stack', 'stacks')}`}
          </span>
          {t.stacksWithUpdates > 0 ? (
            <span class="muted">
              {`${plural(t.stacksWithUpdates, 'stack', 'stacks')} avec des mises à jour`}
            </span>
          ) : (
            ''
          )}
          {fetchedAt ? (
            <span class="muted" safe>
              {`Arcane, ${formatRelative(fetchedAt)}`}
            </span>
          ) : (
            ''
          )}
        </p>
      ) : (
        ''
      )}
      <div class="stacks">
        {(model?.stacks ?? []).map((s) => (
          <StackCard stack={s} />
        ))}
      </div>
    </>
  );
}

export function ContainersPage({ user, ...props }: ContainersProps & { user: User }) {
  return (
    <Layout title="Conteneurs — NasBoard" user={user}>
      <div class="page-head">
        <h1>Conteneurs</h1>
      </div>
      {props.configured ? (
        <div class="table-tools" data-stack-tools hidden>
          <input
            type="search"
            placeholder="Filtrer : stack, service, image…"
            aria-label="Filtrer"
          />
          <select aria-label="Afficher">
            <option value="">Toutes les stacks</option>
            <option value="problem">À regarder</option>
            <option value="updates">Mises à jour disponibles</option>
          </select>
          <button type="button" class="button small" data-open="1">
            Tout déplier
          </button>
          <button type="button" class="button small" data-open="0">
            Tout replier
          </button>
          <span class="muted" aria-live="polite" />
        </div>
      ) : (
        ''
      )}
      <section
        id="containers"
        hx-get="/fragments/containers"
        hx-trigger="every 30s"
        hx-swap="innerHTML"
      >
        <ContainersContent {...props} />
      </section>
      <p class="muted ct-footer">
        Lecture seule, depuis Arcane : redémarrer, mettre à jour ou redéployer se fait dans Arcane.
      </p>
    </Layout>
  );
}
