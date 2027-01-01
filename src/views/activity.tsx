import type { ActivityModel, ActivitySnapshot, StuckItem } from '../activity/model.js';
import type { User } from '../auth/users.js';
import type { Torrent, TorrentState } from '../connectors/types.js';
import { formatBytes, formatDuration, formatRelative, formatSpeed } from '../lib/format.js';
import { Layout } from './layout.js';

export interface ActivityProps {
  snapshot: ActivitySnapshot;
  model: ActivityModel;
  /** Requests waiting for an approval in Seerr. */
  pendingRequests: number;
  /** Who is watching, and on what, is for admins only. */
  canAdmin: boolean;
}

const MAX_DOWNLOADS = 50;

const STATE_LABEL: Record<TorrentState, string> = {
  downloading: 'En téléchargement',
  seeding: 'En partage',
  paused: 'En pause',
  stalled: 'En attente de pairs',
  checking: 'Vérification',
  queued: 'En file',
  error: 'En erreur',
  other: 'Autre',
};

const percent = (ratio: number) => Math.floor(ratio * 100);

function Progress({ value, label }: { value: number; label: string }) {
  return (
    <progress class="progress" max="100" value={String(percent(value))} aria-label={label}>
      {percent(value)} %
    </progress>
  );
}

function SourceError({ name, error }: { name: string; error?: string }) {
  return error ? (
    <p class="notice warn" safe>
      {name} ne répond pas : {error}
    </p>
  ) : (
    ''
  );
}

function StuckCard({ item }: { item: StuckItem }) {
  return (
    <li class="stuck-item">
      <span class={`tag ${item.level === 'error' ? 'bad' : 'warn'}`}>
        {item.level === 'error' ? 'Erreur' : 'Attention'}
      </span>
      <div>
        <strong safe>{item.title}</strong>
        <small class="muted" safe>
          {item.source} · {item.reason}
          {item.since ? ` · ${formatRelative(item.since)}` : ''}
        </small>
      </div>
    </li>
  );
}

function DownloadRow({ t }: { t: Torrent }) {
  const active = t.state === 'downloading' && (t.downloadSpeed ?? 0) > 0;
  return (
    <tr>
      <td>
        <span safe>{t.name}</span>
        {t.category ? (
          <span class="tag" safe>
            {t.category}
          </span>
        ) : (
          ''
        )}
      </td>
      <td class="nowrap">
        <Progress value={t.progress} label={`Avancement de ${t.name}`} />
        <small class="muted" safe>
          {percent(t.progress)} % de {formatBytes(t.size)}
        </small>
      </td>
      <td class="nowrap" safe>
        {active ? formatSpeed(t.downloadSpeed ?? 0) : STATE_LABEL[t.state]}
      </td>
      <td class="nowrap" safe>
        {active && t.etaSeconds !== undefined ? formatDuration(t.etaSeconds) : '—'}
      </td>
    </tr>
  );
}

export function ActivityContent({ snapshot, model, pendingRequests, canAdmin }: ActivityProps) {
  const { torrents, queues, streams } = snapshot;
  if (!torrents && queues.length === 0 && !streams) {
    return (
      <p class="empty">
        Rien à suivre : activez qBittorrent, Radarr, Sonarr ou Jellyfin dans Administration ›
        Connecteurs.
      </p>
    );
  }
  const incomplete = torrents?.error || queues.some((q) => q.result.error);
  return (
    <>
      <SourceError name="qBittorrent" error={torrents?.error} />
      {queues.map((q) => (
        <SourceError name={q.name} error={q.result.error} />
      ))}
      <SourceError name="Jellyfin" error={streams?.error} />

      <dl class="metrics activity-totals">
        <div>
          <dt>Téléchargements</dt>
          <dd>{torrents?.data ? model.downloads.length : '—'}</dd>
        </div>
        <div>
          <dt>Réception</dt>
          <dd safe>{torrents?.data ? formatSpeed(model.downloadSpeed) : '—'}</dd>
        </div>
        <div>
          <dt>Envoi</dt>
          <dd safe>{torrents?.data ? formatSpeed(model.uploadSpeed) : '—'}</dd>
        </div>
        <div>
          <dt>Lectures</dt>
          <dd>{streams?.data ? streams.data.length : '—'}</dd>
        </div>
      </dl>

      <h2 class="section">Ça coince</h2>
      {model.stuck.length > 0 ? (
        <ul class="card stuck-list">
          {model.stuck.map((item) => (
            <StuckCard item={item} />
          ))}
        </ul>
      ) : (
        <p class="muted">
          {incomplete ? 'Rien de visible, mais un service ne répond pas.' : 'Rien ne coince.'}
        </p>
      )}
      {pendingRequests > 0 ? (
        <p class="muted">
          Seerr : {pendingRequests} demande{pendingRequests > 1 ? 's' : ''} en attente
          d'approbation.
        </p>
      ) : (
        ''
      )}

      {torrents?.data ? (
        <>
          <h2 class="section">Téléchargements</h2>
          {model.downloads.length > 0 ? (
            <div class="table-wrap">
              <table class="downloads">
                <thead>
                  <tr>
                    <th>Torrent</th>
                    <th>Avancement</th>
                    <th>Vitesse</th>
                    <th>Reste</th>
                  </tr>
                </thead>
                <tbody>
                  {model.downloads.slice(0, MAX_DOWNLOADS).map((t) => (
                    <DownloadRow t={t} />
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p class="muted">Aucun téléchargement en cours.</p>
          )}
          {model.downloads.length > MAX_DOWNLOADS ? (
            <p class="muted">… et {model.downloads.length - MAX_DOWNLOADS} de plus.</p>
          ) : (
            ''
          )}
        </>
      ) : (
        ''
      )}

      {streams?.data ? (
        <>
          <h2 class="section">Lectures Jellyfin</h2>
          {streams.data.length > 0 ? (
            <div class="grid">
              {streams.data.map((s) => (
                <article class="card stream">
                  <strong class="stream-title" safe>
                    {s.title}
                  </strong>
                  {canAdmin && (s.user || s.device) ? (
                    <small class="muted" safe>
                      {[s.user, s.device].filter(Boolean).join(' · ')}
                    </small>
                  ) : (
                    ''
                  )}
                  {s.progress !== undefined ? (
                    <Progress value={s.progress} label={`Lecture de ${s.title}`} />
                  ) : (
                    ''
                  )}
                  <span>
                    <span class="tag">{s.paused ? 'En pause' : 'En lecture'}</span>
                    {s.transcoding ? <span class="tag warn">Transcodage</span> : ''}
                  </span>
                </article>
              ))}
            </div>
          ) : (
            <p class="muted">Personne ne regarde.</p>
          )}
        </>
      ) : (
        ''
      )}
    </>
  );
}

export function ActivityPage({ user, ...props }: ActivityProps & { user?: User }) {
  return (
    <Layout title="Activité — NasBoard" user={user}>
      <h1>Activité</h1>
      <div hx-get="/fragments/activity" hx-trigger="every 10s" hx-swap="innerHTML">
        <ActivityContent {...props} />
      </div>
    </Layout>
  );
}
