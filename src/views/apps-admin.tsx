import { BUNDLED_ICONS } from '../apps/icons.js';
import type { App } from '../apps/store.js';
import type { User } from '../auth/users.js';
import type { KumaMonitor } from '../connectors/uptime-kuma.js';
import { AdminLayout } from './admin-layout.js';

function AppFields({ app, monitors }: { app?: App; monitors: KumaMonitor[] }) {
  return (
    <>
      <label>
        Nom
        <input name="name" required maxlength="60" value={app?.name ?? ''} />
      </label>
      <label>
        Adresse (facultative)
        <input
          name="url"
          type="url"
          placeholder="https://…"
          maxlength="500"
          value={app?.url ?? ''}
        />
      </label>
      <label>
        Description (facultative, sinon le nom d'hôte)
        <input name="description" maxlength="120" value={app?.description ?? ''} />
      </label>
      <div class="field-row">
        <label>
          Icône (emoji, lettres ou icône de service)
          <input name="icon" maxlength="40" list="service-icons" value={app?.icon ?? ''} />
        </label>
        <label>
          Catégorie
          <input name="category" maxlength="40" list="categories" value={app?.category ?? ''} />
        </label>
      </div>
      <label>
        Moniteur Uptime Kuma
        <select name="monitor">
          <option value="">Même nom que l'app</option>
          {monitors.map((m) => (
            <option value={m.name} selected={app?.monitor === m.name} safe>
              {m.name}
            </option>
          ))}
          {app?.monitor && !monitors.some((m) => m.name === app.monitor) ? (
            <option value={app.monitor} selected safe>
              {app.monitor} (introuvable)
            </option>
          ) : (
            ''
          )}
        </select>
      </label>
      <label class="check">
        <input type="checkbox" name="adminOnly" value="1" checked={app?.adminOnly ?? false} />{' '}
        Réservée aux administrateurs
      </label>
    </>
  );
}

export function AppsAdminPage(props: {
  user: User;
  apps: App[];
  monitors: KumaMonitor[];
  unlinked: KumaMonitor[];
  error?: string;
  ok?: string;
}) {
  const categories = [...new Set(props.apps.map((a) => a.category).filter(Boolean))];
  return (
    <AdminLayout
      user={props.user}
      tab="apps"
      title="Applications"
      error={props.error}
      ok={props.ok}
      actions={
        <a class="button" href="/">
          Voir l'accueil
        </a>
      }
    >
      <datalist id="service-icons">
        {[...BUNDLED_ICONS].sort().map((slug) => (
          <option value={slug} />
        ))}
      </datalist>
      <p class="muted">
        Une icône de service s'affiche d'office quand le nom de l'app la désigne (« Uptime Kuma », «
        qui (qBittorrent) »…) ; le champ Icône permet d'en choisir une autre.
      </p>
      <datalist id="categories">
        {categories.map((c) => (
          <option value={c} />
        ))}
      </datalist>

      {props.apps.length > 0 ? (
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Ordre</th>
                <th>App</th>
                <th>Catégorie</th>
                <th>Kuma</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {props.apps.map((a, i) => {
                const monitorName = a.monitor ?? a.name;
                const linked = props.monitors.some(
                  (m) => m.name.trim().toLowerCase() === monitorName.trim().toLowerCase(),
                );
                return (
                  <tr>
                    <td class="nowrap">
                      <form method="post" action={`/admin/apps/${a.id}/move`} class="inline">
                        <button
                          type="submit"
                          name="dir"
                          value="up"
                          class="button"
                          disabled={i === 0}
                          aria-label="Monter"
                        >
                          ↑
                        </button>
                        <button
                          type="submit"
                          name="dir"
                          value="down"
                          class="button"
                          disabled={i === props.apps.length - 1}
                          aria-label="Descendre"
                        >
                          ↓
                        </button>
                      </form>
                    </td>
                    <td>
                      <strong safe>{a.name}</strong>
                      {a.adminOnly ? <span class="tag">admin</span> : ''}
                      <br />
                      <span class="muted" safe>
                        {a.url ?? 'sans lien'}
                      </span>
                    </td>
                    <td safe>{a.category || '—'}</td>
                    <td>
                      {linked ? (
                        <span safe>{monitorName}</span>
                      ) : (
                        <span class="tag warn">aucun</span>
                      )}
                    </td>
                    <td>
                      <div class="actions">
                        <details>
                          <summary>Modifier</summary>
                          <form method="post" action={`/admin/apps/${a.id}`} class="form">
                            <AppFields app={a} monitors={props.monitors} />
                            <button type="submit" class="button primary">
                              Enregistrer
                            </button>
                          </form>
                        </details>
                        <form method="post" action={`/admin/apps/${a.id}/delete`} class="inline">
                          <label class="confirm">
                            <input type="checkbox" name="confirm" value="yes" required /> confirmer
                          </label>
                          <button type="submit" class="button danger">
                            Supprimer
                          </button>
                        </form>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p class="muted">Aucune app pour l'instant.</p>
      )}

      <div class="columns stack">
        <form class="card form" method="post" action="/admin/apps">
          <h2>Nouvelle app</h2>
          <AppFields monitors={props.monitors} />
          <button type="submit" class="button primary">
            Ajouter
          </button>
        </form>

        <div class="form">
          {props.unlinked.length > 0 ? (
            <form class="card form" method="post" action="/admin/apps/import-kuma">
              <h2>Depuis Uptime Kuma</h2>
              <p class="muted" safe>
                {props.unlinked.length} moniteur(s) sans app :{' '}
                {props.unlinked.map((m) => m.name).join(', ')}. Une app par moniteur, avec son
                groupe comme catégorie ; il restera à saisir les adresses.
              </p>
              <button type="submit" class="button">
                Créer ces apps
              </button>
            </form>
          ) : (
            ''
          )}
          <form class="card form" method="post" action="/admin/apps/import">
            <h2>Importer</h2>
            <p class="muted">
              Liste JSON au format de l'export ci-dessous, ou le réglage <code>applications</code>{' '}
              de Kboard. Les noms déjà présents sont ignorés.
            </p>
            <textarea
              name="json"
              rows="6"
              required
              placeholder='[{"name": "Jellyfin", "url": "https://…", "category": "Média"}]'
            />
            <button type="submit" class="button">
              Importer
            </button>
            <a href="/admin/apps/export.json">Exporter la liste actuelle (JSON)</a>
          </form>
        </div>
      </div>
    </AdminLayout>
  );
}
