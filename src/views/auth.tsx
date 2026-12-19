import type { AuditEntry } from '../auth/audit.js';
import { PASSWORD_MIN } from '../auth/password.js';
import type { User } from '../auth/users.js';
import { formatRelative } from '../lib/format.js';
import { Layout } from './layout.js';

function Notice({ error, ok }: { error?: string; ok?: string }) {
  return (
    <>
      {error ? (
        <p class="notice error" role="alert" safe>
          {error}
        </p>
      ) : (
        ''
      )}
      {ok ? (
        <p class="notice ok" role="status" safe>
          {ok}
        </p>
      ) : (
        ''
      )}
    </>
  );
}

export function LoginPage(props: {
  next: string;
  error?: string;
  noAccount: boolean;
  username?: string;
}) {
  return (
    <Layout title="Connexion — NasBoard">
      <form class="card form narrow" method="post" action="/login">
        <h1>Connexion</h1>
        <Notice error={props.error} />
        {props.noAccount ? (
          <p class="muted">
            Aucun compte n'existe encore. Créez l'administrateur sur le serveur :
            <br />
            <code>docker exec -it nasboard node dist/cli.js user:create &lt;nom&gt;</code>
          </p>
        ) : (
          ''
        )}
        <input type="hidden" name="next" value={props.next} />
        <label>
          Nom d'utilisateur
          <input
            name="username"
            autocomplete="username"
            required
            autofocus
            value={props.username ?? ''}
          />
        </label>
        <label>
          Mot de passe
          <input type="password" name="password" autocomplete="current-password" required />
        </label>
        <button type="submit" class="button primary">
          Se connecter
        </button>
      </form>
    </Layout>
  );
}

function NewPassword({ label = 'Nouveau mot de passe' }: { label?: string }) {
  return (
    <>
      <label>
        {label}
        <input
          type="password"
          name="password"
          autocomplete="new-password"
          minlength={String(PASSWORD_MIN)}
          required
        />
      </label>
      <label>
        Confirmation
        <input
          type="password"
          name="confirm"
          autocomplete="new-password"
          minlength={String(PASSWORD_MIN)}
          required
        />
      </label>
    </>
  );
}

export function AccountPage(props: { user: User; error?: string; ok?: string }) {
  return (
    <Layout title="Mon compte — NasBoard" user={props.user}>
      <h1>Mon compte</h1>
      <p class="muted" safe>
        {props.user.username} — {props.user.role === 'admin' ? 'administrateur' : 'lecteur'}
      </p>
      <form class="card form narrow" method="post" action="/account/password">
        <h2>Changer de mot de passe</h2>
        <Notice error={props.error} ok={props.ok} />
        <label>
          Mot de passe actuel
          <input type="password" name="current" autocomplete="current-password" required />
        </label>
        <NewPassword />
        <p class="muted">Au moins {PASSWORD_MIN} caractères. Vos autres sessions seront fermées.</p>
        <button type="submit" class="button primary">
          Enregistrer
        </button>
      </form>
    </Layout>
  );
}

const ROLE_LABEL = { admin: 'Administrateur', viewer: 'Lecteur' } as const;

const ACTION_LABEL: Record<string, string> = {
  login: 'connexion',
  'login.failed': 'échec de connexion',
  logout: 'déconnexion',
  'password.change': 'mot de passe changé',
  'user.create': 'compte créé',
  'user.role': 'rôle modifié',
  'user.password': 'mot de passe réinitialisé',
  'user.disable': 'compte désactivé',
  'user.enable': 'compte réactivé',
  'user.delete': 'compte supprimé',
  delete: 'suppression',
  'trash.restore': 'corbeille restaurée',
  'trash.purge': 'corbeille vidée',
  'app.create': 'app ajoutée',
  'app.update': 'app modifiée',
  'app.delete': 'app supprimée',
  'app.import': 'apps importées',
};

export function UsersPage(props: {
  user: User;
  users: User[];
  audit: AuditEntry[];
  error?: string;
  ok?: string;
}) {
  return (
    <Layout title="Utilisateurs — NasBoard" user={props.user}>
      <h1>Utilisateurs</h1>
      <Notice error={props.error} ok={props.ok} />
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Nom</th>
              <th>Rôle</th>
              <th>Dernière connexion</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {props.users.map((u) => {
              const self = u.id === props.user.id;
              return (
                <tr class={u.disabled ? 'disabled' : ''}>
                  <td>
                    <span safe>{u.username}</span>
                    {self ? <span class="tag">vous</span> : ''}
                    {u.disabled ? <span class="tag warn">désactivé</span> : ''}
                  </td>
                  <td>
                    {self ? (
                      ROLE_LABEL[u.role]
                    ) : (
                      <form method="post" action={`/users/${u.id}/role`} class="inline">
                        <select name="role" aria-label="Rôle">
                          <option value="viewer" selected={u.role === 'viewer'}>
                            Lecteur
                          </option>
                          <option value="admin" selected={u.role === 'admin'}>
                            Administrateur
                          </option>
                        </select>
                        <button type="submit" class="button">
                          Appliquer
                        </button>
                      </form>
                    )}
                  </td>
                  <td safe>{u.lastLoginAt ? formatRelative(u.lastLoginAt) : 'jamais'}</td>
                  <td>
                    {self ? (
                      <a href="/account">Mon mot de passe</a>
                    ) : (
                      <div class="actions">
                        <details>
                          <summary>Réinitialiser le mot de passe</summary>
                          <form method="post" action={`/users/${u.id}/password`} class="form">
                            <NewPassword />
                            <button type="submit" class="button">
                              Réinitialiser
                            </button>
                          </form>
                        </details>
                        <form
                          method="post"
                          action={`/users/${u.id}/${u.disabled ? 'enable' : 'disable'}`}
                          class="inline"
                        >
                          <button type="submit" class="button">
                            {u.disabled ? 'Réactiver' : 'Désactiver'}
                          </button>
                        </form>
                        <form method="post" action={`/users/${u.id}/delete`} class="inline">
                          <label class="confirm">
                            <input type="checkbox" name="confirm" value="yes" required /> confirmer
                          </label>
                          <button type="submit" class="button danger">
                            Supprimer
                          </button>
                        </form>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <form class="card form narrow stack" method="post" action="/users">
        <h2>Nouveau compte</h2>
        <label>
          Nom d'utilisateur
          <input
            name="username"
            autocomplete="off"
            required
            pattern="[a-zA-Z0-9][a-zA-Z0-9._\-]{1,31}"
          />
        </label>
        <label>
          Rôle
          <select name="role">
            <option value="viewer">Lecteur</option>
            <option value="admin">Administrateur</option>
          </select>
        </label>
        <NewPassword label="Mot de passe" />
        <button type="submit" class="button primary">
          Créer
        </button>
      </form>

      <h2 class="section">Journal</h2>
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
            {props.audit.map((e) => (
              <tr>
                <td safe>{e.at.replace('T', ' ').slice(0, 19)}</td>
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
    </Layout>
  );
}
