import type { Children } from '@kitajs/html';
import type { User } from '../auth/users.js';
import { asset } from '../lib/assets.js';

export function Layout({
  title,
  user,
  children,
}: {
  title: string;
  user?: User;
  children: Children;
}) {
  return (
    <>
      {'<!doctype html>'}
      <html lang="fr">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title safe>{title}</title>
          <meta name="htmx-config" content='{"includeIndicatorStyles":false}' />
          <link rel="stylesheet" href={asset('app.css')} />
          <script src={asset('vendor/htmx.min.js')} defer></script>
        </head>
        <body>
          <header class="topbar">
            <a class="brand" href="/">
              NasBoard
            </a>
            {user ? (
              <>
                <nav>
                  <a href="/">Accueil</a>
                  <a href="/services">Services</a>
                  <a href="/orphans">Orphelins</a>
                  {user.role === 'admin' ? (
                    <>
                      <a href="/deletions">Suppressions</a>
                      <a href="/users">Utilisateurs</a>
                    </>
                  ) : (
                    ''
                  )}
                </nav>
                <form class="session" method="post" action="/logout">
                  <a class="account-link" href="/account" safe>
                    {user.username}
                  </a>
                  <button type="submit" class="link">
                    Déconnexion
                  </button>
                </form>
              </>
            ) : (
              ''
            )}
          </header>
          <main>{children}</main>
        </body>
      </html>
    </>
  );
}
