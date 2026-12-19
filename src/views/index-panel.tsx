import type { IndexStats, ScanResult } from '../index/file-index.js';
import { formatBytes, formatRelative } from '../lib/format.js';

export interface IndexPanelProps {
  stats: IndexStats;
  queue: { running?: { kind: string; since: string }; pending: number; pendingFull: boolean };
  canAdmin?: boolean;
}

const AREA_LABEL = { media: 'Médias', torrents: 'Torrents', other: 'Autres' } as const;

function ScanLine({ label, scan }: { label: string; scan?: ScanResult }) {
  if (!scan) {
    return (
      <p class="muted">
        {label} : <span>jamais</span>
      </p>
    );
  }
  const changes = `+${scan.added} ~${scan.changed} −${scan.removed}`;
  return (
    <p class={scan.error ? 'error' : 'muted'} safe>
      {label} : {formatRelative(scan.startedAt)} ({scan.reason}), {scan.seen} fichiers vus en{' '}
      {(scan.durationMs / 1000).toFixed(1)} s, {changes}
      {scan.errors > 0 ? `, ${scan.errors} erreur(s)` : ''}
      {scan.error ? ` — ${scan.error}` : ''}
    </p>
  );
}

export function IndexPanel({ stats, queue, canAdmin }: IndexPanelProps) {
  const busy = queue.running
    ? `Scan ${queue.running.kind === 'full' ? 'complet' : 'ciblé'} en cours…`
    : queue.pendingFull || queue.pending > 0
      ? 'Scan en attente…'
      : '';
  return (
    <article class="card index-card">
      <header>
        <h2>Index des fichiers</h2>
        {canAdmin ? (
          <button
            type="button"
            class="button"
            hx-post="/api/index/scan"
            hx-swap="none"
            disabled={Boolean(queue.running)}
          >
            Scanner maintenant
          </button>
        ) : (
          ''
        )}
      </header>
      <dl class="metrics">
        <div>
          <dt>Fichiers</dt>
          <dd safe>{stats.files.toLocaleString('fr-FR')}</dd>
        </div>
        <div>
          <dt>Taille</dt>
          <dd safe>{formatBytes(stats.size)}</dd>
        </div>
        {(['media', 'torrents', 'other'] as const)
          .filter((a) => a !== 'other' || stats.byArea.other.files > 0)
          .map((area) => (
            <div>
              <dt safe>{AREA_LABEL[area]}</dt>
              <dd safe>
                {stats.byArea[area].files.toLocaleString('fr-FR')} (
                {stats.hardlinked[area].toLocaleString('fr-FR')} liés)
              </dd>
            </div>
          ))}
      </dl>
      <ScanLine label="Dernier scan complet" scan={stats.lastFullScan} />
      {stats.lastScan && stats.lastScan.id !== stats.lastFullScan?.id ? (
        <ScanLine label="Dernier scan ciblé" scan={stats.lastScan} />
      ) : (
        ''
      )}
      {busy ? (
        <p class="muted" safe>
          {busy}
        </p>
      ) : (
        ''
      )}
    </article>
  );
}
