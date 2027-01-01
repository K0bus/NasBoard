import type { DigestItem } from '../apps/digest.js';
import type { HomeModel, Tile } from '../apps/home.js';
import { hueClass, monogram } from '../apps/home.js';
import { resolveIcon } from '../apps/icons.js';
import type { User } from '../auth/users.js';
import type { KumaMonitor, MonitorState } from '../connectors/uptime-kuma.js';
import { formatRelative } from '../lib/format.js';
import type { RecentEntry } from '../recent/model.js';
import type { UpcomingDay } from '../upcoming/model.js';
import { Layout } from './layout.js';
import { RecentList } from './recent.js';
import { UpcomingDays } from './upcoming.js';

const STATE_LABEL: Record<MonitorState, string> = {
  up: 'En ligne',
  down: 'Hors ligne',
  pending: 'En attente',
  maintenance: 'Maintenance',
  unknown: 'Inconnu',
};

export interface HomeProps {
  model: HomeModel;
  kuma: { configured: boolean; error?: string; fetchedAt?: string };
  isAdmin: boolean;
  appCount: number;
  digest: DigestItem[];
  today: string;
  /** The next days with a release. */
  upcoming: UpcomingDay[];
  recent: RecentEntry[];
}

function percent(ratio: number | undefined): string {
  if (ratio === undefined) return '—';
  const p = ratio * 100;
  return `${p >= 99.95 || p === 0 ? p.toFixed(0) : p.toFixed(p >= 99 ? 2 : 1)} %`;
}

function Beats({ monitor }: { monitor: KumaMonitor }) {
  return (
    <div class="beats" aria-hidden="true">
      {monitor.history.map((b) => (
        <span class={`beat ${b.state}`} title={`${b.time} — ${STATE_LABEL[b.state]}`} />
      ))}
    </div>
  );
}

function MonitorLine({ monitor }: { monitor?: KumaMonitor }) {
  if (!monitor) return <p class="tile-status muted">Pas de suivi Kuma</p>;
  return (
    <>
      <p class="tile-status">
        <span class={`dot ${monitor.state}`} />
        <span safe>{STATE_LABEL[monitor.state]}</span>
        <span class="muted" safe>
          {' '}
          · {percent(monitor.uptime24h)} sur 24 h
          {monitor.pingMs !== undefined ? ` · ${Math.round(monitor.pingMs)} ms` : ''}
        </span>
      </p>
      {monitor.state === 'down' && monitor.message ? (
        <p class="tile-message error" safe>
          {monitor.message}
        </p>
      ) : (
        ''
      )}
      <Beats monitor={monitor} />
    </>
  );
}

/** Bundled service icon, else emoji/text, else a coloured monogram. */
export function AppIcon({ name, icon }: { name: string; icon?: string }) {
  const r = resolveIcon({ name, icon });
  if (r.src) {
    return (
      <span class="app-icon has-img" aria-hidden="true">
        <img src={r.src} alt="" width="30" height="30" loading="lazy" />
      </span>
    );
  }
  return (
    <span class={`app-icon ${r.text ? '' : hueClass(name)}`} aria-hidden="true" safe>
      {r.text ?? monogram(name)}
    </span>
  );
}

function TileCard({ tile }: { tile: Tile }) {
  const { app, monitor } = tile;
  const icon = <AppIcon name={app.name} icon={app.icon} />;
  const head = (
    <span class="tile-head">
      {icon}
      <span class="tile-title">
        <strong safe>{app.name}</strong>
        <span class="muted tile-sub" safe>
          {app.description ?? (app.url ? new URL(app.url).host : '')}
        </span>
      </span>
    </span>
  );
  return (
    <article class={`tile state-${monitor?.state ?? 'none'}`}>
      {app.url ? (
        <a class="tile-link" href={app.url} target="_blank" rel="noopener noreferrer">
          {head}
        </a>
      ) : (
        head
      )}
      <MonitorLine monitor={monitor} />
    </article>
  );
}

const LEVEL_LABEL = { ok: '', warning: ' (à regarder)', error: ' (urgent)' };

function Digest({ items }: { items: DigestItem[] }) {
  return (
    <ul class="digest" aria-label="État du NAS">
      {items.map((i) => (
        <li>
          <a class={`digest-item ${i.level}`} href={i.href}>
            <span class="digest-label" safe>
              {i.label}
              {LEVEL_LABEL[i.level]}
            </span>
            <strong class="digest-value" safe>
              {i.value}
            </strong>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** The refreshed part of the home page. */
export function HomeContent(props: HomeProps) {
  const { model, kuma, isAdmin, appCount, digest, upcoming, recent, today } = props;
  const s = model.summary;
  return (
    <>
      {digest.length > 0 ? <Digest items={digest} /> : ''}
      <p class="home-summary">
        {kuma.configured && s.total > 0 ? (
          <span class={s.down > 0 ? 'error' : 'ok-text'} safe>
            {s.down > 0
              ? `${s.down} service(s) hors ligne sur ${s.total}`
              : `${s.up}/${s.total} services en ligne`}
          </span>
        ) : (
          ''
        )}
        {kuma.error ? (
          <span class="error" safe>
            {' '}
            Uptime Kuma injoignable ({kuma.error}) : statuts du{' '}
            {kuma.fetchedAt ? formatRelative(kuma.fetchedAt) : '—'}.
          </span>
        ) : (
          ''
        )}
      </p>
      {appCount === 0 ? (
        <p class="muted">
          Aucune app pour l'instant.{' '}
          {isAdmin ? (
            <a href="/admin/apps">Ajouter des apps</a>
          ) : (
            'Un administrateur peut en ajouter.'
          )}
        </p>
      ) : (
        ''
      )}
      {model.groups.map((g) => (
        <section class="app-group">
          {g.category ? (
            <h2 class="section" safe>
              {g.category}
            </h2>
          ) : (
            ''
          )}
          <div class="tiles">
            {g.tiles.map((t) => (
              <TileCard tile={t} />
            ))}
          </div>
        </section>
      ))}
      {model.unlinked.length > 0 ? (
        <section class="app-group">
          <h2 class="section">Autres services surveillés</h2>
          <div class="tiles">
            {model.unlinked.map((m) => (
              <article class={`tile state-${m.state}`}>
                <span class="tile-head">
                  <AppIcon name={m.name} />
                  <span class="tile-title">
                    <strong safe>{m.name}</strong>
                    <span class="muted tile-sub" safe>
                      {m.group}
                    </span>
                  </span>
                </span>
                <MonitorLine monitor={m} />
              </article>
            ))}
          </div>
        </section>
      ) : (
        ''
      )}
      {upcoming.length > 0 ? (
        <section class="app-group">
          <div class="section-head">
            <h2 class="section">À venir</h2>
            <a class="section-link" href="/upcoming">
              Les 30 prochains jours
            </a>
          </div>
          <UpcomingDays days={upcoming} today={today} />
        </section>
      ) : (
        ''
      )}
      {recent.length > 0 ? (
        <section class="app-group">
          <div class="section-head">
            <h2 class="section">Ajouts récents</h2>
            <a class="section-link" href="/recent">
              Tous les ajouts
            </a>
          </div>
          <RecentList entries={recent} />
        </section>
      ) : (
        ''
      )}
    </>
  );
}

export function HomePage(props: HomeProps & { user?: User }) {
  return (
    <Layout title="Accueil — NasBoard" user={props.user}>
      <div class="page-head">
        <h1>Applications</h1>
        <div class="actions">
          <button type="button" class="button" data-quick-search hidden title="Ctrl + K">
            Rechercher
          </button>
          {props.isAdmin ? (
            <a class="button" href="/admin/apps">
              Gérer les apps
            </a>
          ) : (
            ''
          )}
        </div>
      </div>
      <div hx-get="/fragments/home" hx-trigger="every 30s" hx-swap="innerHTML">
        <HomeContent {...props} />
      </div>
    </Layout>
  );
}
