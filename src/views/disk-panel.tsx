import type { BackupFile } from '../db/backup.js';
import type { DiskUsage } from '../lib/disk.js';
import { formatBytes, formatRelative } from '../lib/format.js';

export interface DiskPanelProps {
  disk?: DiskUsage;
  diskError?: string;
  /** Shown to admins only. */
  backups?: { enabled: boolean; keepDays: number; files: BackupFile[]; error?: string };
}

const percent = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : 0);

function BackupLine({ backups }: { backups: NonNullable<DiskPanelProps['backups']> }) {
  if (!backups.enabled) {
    return <p class="muted">Sauvegardes de la base : désactivées (Administration › Général).</p>;
  }
  if (backups.error) {
    return (
      <p class="error" safe>
        Sauvegardes de la base : {backups.error}
      </p>
    );
  }
  const [latest] = backups.files;
  if (!latest) return <p class="muted">Sauvegardes de la base : aucune pour l'instant.</p>;
  return (
    <p class="muted" safe>
      Dernière sauvegarde de la base : {formatRelative(latest.createdAt)} (
      {formatBytes(latest.size)}), {backups.files.length} conservée(s) sur {backups.keepDays} j.
    </p>
  );
}

export function DiskPanel({ disk, diskError, backups }: DiskPanelProps) {
  const used = disk ? percent(disk.used, disk.total) : 0;
  return (
    <article class="card disk-card">
      <header>
        <h2>Espace disque</h2>
        <a class="button small" href="/services/history">
          Historique
        </a>
      </header>
      {disk ? (
        <>
          <meter
            class="usage"
            min="0"
            max={String(disk.total)}
            low={String(disk.total * 0.8)}
            high={String(disk.total * 0.9)}
            optimum="0"
            value={String(disk.used)}
            aria-label={`Espace utilisé : ${used} %`}
          >
            {used} %
          </meter>
          <dl class="metrics">
            <div>
              <dt>Utilisé</dt>
              <dd safe>
                {formatBytes(disk.used)} ({used} %)
              </dd>
            </div>
            <div>
              <dt>Libre</dt>
              <dd safe>{formatBytes(disk.free)}</dd>
            </div>
            <div>
              <dt>Total</dt>
              <dd safe>{formatBytes(disk.total)}</dd>
            </div>
          </dl>
        </>
      ) : (
        <p class="error" safe>
          Espace disque illisible : {diskError ?? 'erreur inconnue'}
        </p>
      )}
      {backups ? <BackupLine backups={backups} /> : ''}
    </article>
  );
}
