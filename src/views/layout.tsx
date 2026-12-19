import type { Children } from '@kitajs/html';

export function Layout({ title, children }: { title: string; children: Children }) {
  return (
    <>
      {'<!doctype html>'}
      <html lang="fr">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title safe>{title}</title>
          <link rel="stylesheet" href="/static/app.css" />
          <script src="/static/vendor/htmx.min.js" defer></script>
        </head>
        <body>
          <header class="topbar">
            <a class="brand" href="/">
              NasBoard
            </a>
            <nav>
              <a href="/">Tableau de bord</a>
              <a href="/orphans">Orphelins</a>
            </nav>
          </header>
          <main>{children}</main>
        </body>
      </html>
    </>
  );
}
