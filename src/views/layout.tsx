import type { Children } from '@kitajs/html';
import type { User } from '../auth/users.js';
import { asset } from '../lib/assets.js';

/** Stroke icon paths (24×24 viewBox) for the navigation. */
const ICONS = {
  home: 'M3 11 12 3l9 8M5 9.5V21h5v-6h4v6h5V9.5',
  services: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  orphans: 'M4 7h16M6 7v13h12V7M9 3h6M10 11v5M14 11v5',
  deletions: 'M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 8v4l3 2',
  light:
    'M12 3v2M12 19v2M5.6 5.6 7 7M17 17l1.4 1.4M3 12h2M19 12h2M5.6 18.4 7 17M17 7l1.4-1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
  dark: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5',
  auto: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 3v18M12 7h4M12 11h6M12 15h5',
  admin:
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1',
  containers: 'M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8',
  logout: 'M9 4H5v16h4M15 8l4 4-4 4M19 12H9',
  users:
    'M16 20v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M21 20v-1a4 4 0 0 0-3-3.9M15.5 4.1a3.5 3.5 0 0 1 0 6.8',
} as const;

function Icon({ name, class: cls }: { name: keyof typeof ICONS; class?: string }) {
  return (
    <svg
      aria-hidden="true"
      class={cls}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

/** Cycles auto → light → dark; shown only once app.js has wired it. */
function ThemeToggle() {
  return (
    <button type="button" class="link theme-toggle" hidden aria-label="Thème : automatique">
      <Icon name="auto" class="i-auto" />
      <Icon name="light" class="i-light" />
      <Icon name="dark" class="i-dark" />
    </button>
  );
}

function NavLink({
  href,
  icon,
  label,
  short,
}: {
  href: string;
  icon: keyof typeof ICONS;
  label: string;
  /** Label of the phone tab bar, when `label` is too long for it. */
  short?: string;
}) {
  return (
    <a href={href} class="nav-link" title={short ? label : undefined}>
      <Icon name={icon} />
      {short ? (
        <>
          <span class="label-long">{label}</span>
          <span class="label-short">{short}</span>
        </>
      ) : (
        <span>{label}</span>
      )}
    </a>
  );
}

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
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <meta name="theme-color" content="#f4f1ff" />
          <script src={asset('theme.js')}></script>
          <title safe>{title}</title>
          <meta name="htmx-config" content='{"includeIndicatorStyles":false}' />
          <link rel="icon" href={asset('icon.svg')} type="image/svg+xml" />
          <link rel="apple-touch-icon" href={asset('icon-192.png')} />
          <link rel="manifest" href={asset('manifest.webmanifest')} crossorigin="use-credentials" />
          <link rel="stylesheet" href={asset('app.css')} />
          <script src={asset('vendor/htmx.min.js')} defer></script>
          <script src={asset('app.js')} defer></script>
        </head>
        <body class={user ? 'has-nav' : ''}>
          <div class="backdrop" aria-hidden="true">
            <span class="blob b1" />
            <span class="blob b2" />
            <span class="blob b3" />
            <span class="blob b4" />
          </div>
          <header class="topbar">
            <a class="brand" href="/">
              <span class="brand-mark" aria-hidden="true">
                N
              </span>
              NasBoard
            </a>
            {user ? (
              <>
                <nav class="mainnav" aria-label="Navigation principale">
                  <NavLink href="/" icon="home" label="Accueil" />
                  <NavLink href="/services" icon="services" label="Services" />
                  <NavLink href="/activity" icon="activity" label="Activité" />
                  <NavLink href="/orphans" icon="orphans" label="Orphelins" />
                  {user.role === 'admin' ? (
                    <>
                      <NavLink
                        href="/containers"
                        icon="containers"
                        label="Conteneurs"
                        short="Docker"
                      />
                      <NavLink
                        href="/deletions"
                        icon="deletions"
                        label="Suppressions"
                        short="Suppr."
                      />
                      <NavLink href="/admin" icon="admin" label="Administration" short="Admin" />
                    </>
                  ) : (
                    ''
                  )}
                </nav>
                <form class="session" method="post" action="/logout">
                  <ThemeToggle />
                  <a class="account-link" href="/account" title="Mon compte">
                    <span class="avatar" aria-hidden="true" safe>
                      {user.username.slice(0, 1).toUpperCase()}
                    </span>
                    <span class="account-name" safe>
                      {user.username}
                    </span>
                  </a>
                  <button type="submit" class="link logout" aria-label="Déconnexion">
                    <Icon name="logout" />
                    <span>Déconnexion</span>
                  </button>
                </form>
              </>
            ) : (
              <ThemeToggle />
            )}
          </header>
          <main>{children}</main>
        </body>
      </html>
    </>
  );
}
