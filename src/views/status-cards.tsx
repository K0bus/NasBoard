import { connectorIconUrl } from '../apps/icons.js';
import type { ServiceStatus, StatusSource } from '../connectors/types.js';
import { formatBytes, formatRelative, formatSpeed } from '../lib/format.js';

/** Label and formatter for each metric key reported by connectors. */
const METRICS: Record<string, { label: string; format?: (v: number) => string }> = {
  movies: { label: 'Films' },
  series: { label: 'Séries' },
  episodes: { label: 'Épisodes' },
  files: { label: 'Fichiers' },
  missing: { label: 'Manquants' },
  queue: { label: "File d'attente" },
  sizeOnDisk: { label: 'Sur disque', format: formatBytes },
  torrents: { label: 'Torrents' },
  downloading: { label: 'En téléchargement' },
  seeding: { label: 'En partage' },
  stalled: { label: 'Bloqués' },
  paused: { label: 'En pause' },
  errors: { label: 'En erreur' },
  size: { label: 'Taille totale', format: formatBytes },
  downloadSpeed: { label: '↓', format: formatSpeed },
  uploadSpeed: { label: '↑', format: formatSpeed },
  libraries: { label: 'Bibliothèques' },
  streams: { label: 'Lectures en cours' },
  requests: { label: 'Demandes' },
  pending: { label: 'En attente' },
  processing: { label: 'En cours' },
  available: { label: 'Disponibles' },
  declined: { label: 'Refusées' },
  stacks: { label: 'Stacks' },
  containers: { label: 'Conteneurs' },
  running: { label: 'En marche' },
  updates: { label: 'Mises à jour' },
  monitors: { label: 'Sondes' },
  up: { label: 'En ligne' },
  down: { label: 'Hors ligne' },
};

const HEALTH_LABEL = { ok: 'OK', warning: 'Attention', error: 'Erreur', unknown: 'Inconnu' };

function metricValue(key: string, value: number | string): string {
  const def = METRICS[key];
  if (typeof value === 'number')
    return def?.format ? def.format(value) : value.toLocaleString('fr-FR');
  return value;
}

function ServiceTitle({ id, name }: { id: string; name: string }) {
  const icon = connectorIconUrl(id);
  return (
    <h2 class="service-title">
      {icon ? <img class="service-icon" src={icon} alt="" width="28" height="28" /> : ''}
      <span safe>{name}</span>
    </h2>
  );
}

export function StatusCard({ status }: { status: ServiceStatus }) {
  const health = status.online ? status.health : 'error';
  return (
    <article class={`card health-${health}`} id={`card-${status.service}`}>
      <header>
        <ServiceTitle id={status.service} name={status.name} />
        <span class="badge">{status.online ? HEALTH_LABEL[health] : 'Hors ligne'}</span>
      </header>
      {status.version ? (
        <p class="muted" safe>
          v{status.version}
        </p>
      ) : (
        ''
      )}
      {status.error ? (
        <p class="error" safe>
          {status.error}
        </p>
      ) : (
        ''
      )}
      <dl class="metrics">
        {Object.entries(status.metrics).map(([key, value]) => (
          <div>
            <dt safe>{METRICS[key]?.label ?? key}</dt>
            <dd safe>{metricValue(key, value)}</dd>
          </div>
        ))}
      </dl>
      {status.messages.length > 0 ? (
        <ul class="messages">
          {status.messages.slice(0, 5).map((m) => (
            <li safe>{m}</li>
          ))}
        </ul>
      ) : (
        ''
      )}
      <footer class="muted" safe>
        {formatRelative(status.checkedAt)}
      </footer>
    </article>
  );
}

export function PendingCard({ source }: { source: StatusSource }) {
  return (
    <article class="card health-unknown" id={`card-${source.id}`}>
      <header>
        <ServiceTitle id={source.id} name={source.name} />
        <span class="badge">…</span>
      </header>
      <p class="muted">Première vérification en cours</p>
    </article>
  );
}

export function StatusGrid({
  statuses,
  pending,
}: {
  statuses: ServiceStatus[];
  pending: StatusSource[];
}) {
  if (statuses.length === 0 && pending.length === 0) {
    return (
      <p class="empty">
        Aucun service configuré. Renseignez les variables <code>*_URL</code> (voir{' '}
        <code>.env.example</code>).
      </p>
    );
  }
  return (
    <>
      {statuses.map((s) => (
        <StatusCard status={s} />
      ))}
      {pending.map((s) => (
        <PendingCard source={s} />
      ))}
    </>
  );
}
