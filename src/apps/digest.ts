import type { ServiceStatus } from '../connectors/types.js';
import type { DiskUsage } from '../lib/disk.js';
import { formatBytes } from '../lib/format.js';

export interface DigestItem {
  label: string;
  value: string;
  href: string;
  level: 'ok' | 'warning' | 'error';
}

export interface DigestInput {
  isAdmin: boolean;
  statuses: ServiceStatus[];
  disk?: DiskUsage;
  /** Percentage from which the disk needs attention. */
  diskLimit: number;
  orphanBytes?: number;
  alerts: { level: 'warning' | 'error' }[];
}

/** The state of the NAS in a few figures, all already known: nothing is fetched for it. */
export function buildDigest(input: DigestInput): DigestItem[] {
  const { isAdmin, statuses, disk, orphanBytes, alerts } = input;
  const items: DigestItem[] = [];
  const add = (label: string, value: string | number, href: string, level: DigestItem['level']) =>
    items.push({ label, value: String(value), href, level });
  const metric = (service: string, key: string): number | undefined => {
    const s = statuses.find((x) => x.service === service && x.online);
    const value = s?.metrics[key];
    return typeof value === 'number' ? value : undefined;
  };

  if (isAdmin && alerts.length > 0) {
    const error = alerts.some((a) => a.level === 'error');
    add('Alertes', alerts.length, '/admin/alerts', error ? 'error' : 'warning');
  }
  if (disk && disk.total > 0) {
    const used = Math.floor((disk.used / disk.total) * 100);
    const level = used >= 95 ? 'error' : used >= input.diskLimit ? 'warning' : 'ok';
    add('Disque', `${used} % · ${formatBytes(disk.free)} libres`, '/services/history', level);
  }
  const downloading = metric('qbittorrent', 'downloading');
  if (downloading !== undefined) add('Téléchargements', downloading, '/activity', 'ok');
  const streams = metric('jellyfin', 'streams');
  if (streams !== undefined) add('Lectures', streams, '/activity', 'ok');
  const pending = metric('seerr', 'pending');
  if (isAdmin && pending) add('Demandes à valider', pending, '/activity', 'warning');
  const updates = metric('arcane', 'updates');
  if (isAdmin && updates) add('Mises à jour', updates, '/containers', 'ok');
  if (orphanBytes) add('Orphelins', formatBytes(orphanBytes), '/orphans', 'ok');
  return items;
}
