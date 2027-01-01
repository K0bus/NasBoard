import type { StuckItem } from '../activity/model.js';
import { type DockerContainer, isFailing } from '../connectors/arcane.js';
import type { ServiceStatus } from '../connectors/types.js';
import { classify } from '../containers/model.js';
import type { DiskUsage } from '../lib/disk.js';
import { formatBytes } from '../lib/format.js';
import type { SectionValues } from '../settings/schema.js';

export type AlertRules = SectionValues['alerts'];

/** A problem that exists right now. */
export interface Condition {
  /** "<rule>:<what>", stable while the problem lasts. */
  key: string;
  level: 'warning' | 'error';
  title: string;
  message: string;
  /** Only reported once it has lasted this long. */
  delayMs: number;
}

/**
 * What the rules look at. `undefined` means "could not be read": open alerts of that rule are then
 * left alone, neither confirmed nor resolved.
 */
export interface Observations {
  services?: { configured: string[]; statuses: ServiceStatus[] };
  disk?: DiskUsage;
  scanError?: string | null;
  orphanError?: string | null;
  /** Creation date of the latest backup, or null when there is none; absent when disabled. */
  backup?: { latest: string | null };
  containers?: DockerContainer[];
  /** Per source ("torrent", "queue:radarr"…): absent sources could not be read. */
  stuck?: { items: StuckItem[]; unreadable: string[] };
  orphanBytes?: number;
}

export interface Evaluation {
  conditions: Condition[];
  /** Key prefixes that could not be checked. */
  unknown: string[];
  /** Key prefixes no longer watched (rule off, connector removed): closed without a message. */
  ignored: string[];
}

const MINUTE = 60_000;
const DAY = 86_400_000;
const GIB = 1024 ** 3;
/** An hourly job must fail twice in a row before it is worth a message. */
const ORPHAN_DELAY = 90 * MINUTE;

export function evaluateRules(
  rules: AlertRules,
  seen: Observations,
  isOpen: (key: string) => boolean,
  now = Date.now(),
): Evaluation {
  const conditions: Condition[] = [];
  const unknown: string[] = [];
  const ignored: string[] = [];

  if (!rules.services) ignored.push('service:');
  else if (!seen.services) unknown.push('service:');
  else {
    const { configured, statuses } = seen.services;
    for (const s of statuses) {
      if (s.online) continue;
      conditions.push({
        key: `service:${s.service}`,
        level: 'error',
        title: `${s.name} est injoignable`,
        message: s.error ?? 'Aucune réponse.',
        delayMs: rules.serviceMinutes * MINUTE,
      });
    }
    const checked = new Set<string>(statuses.map((s) => s.service));
    for (const id of configured) if (!checked.has(id)) unknown.push(`service:${id}`);
  }

  if (rules.diskPercent === 0) ignored.push('disk');
  else if (!seen.disk || seen.disk.total === 0) unknown.push('disk');
  else {
    const percent = (seen.disk.used / seen.disk.total) * 100;
    // One point of margin once open, so a disk hovering at the limit does not flap.
    if (percent >= rules.diskPercent - (isOpen('disk') ? 1 : 0)) {
      conditions.push({
        key: 'disk',
        level: percent >= 95 ? 'error' : 'warning',
        title: `Disque plein à ${Math.floor(percent)} %`,
        message: `Il reste ${formatBytes(seen.disk.free)} sur ${formatBytes(seen.disk.total)}.`,
        delayMs: 0,
      });
    }
  }

  if (!rules.jobs) ignored.push('job:');
  else {
    const job = (key: string, error: string | null | undefined, title: string, delayMs: number) => {
      if (error === undefined) unknown.push(key);
      else if (error !== null)
        conditions.push({ key, level: 'error', title, message: error, delayMs });
    };
    job('job:scan', seen.scanError, 'Le scan des fichiers échoue', 0);
    job('job:orphans', seen.orphanError, 'Le calcul des orphelins échoue', ORPHAN_DELAY);
    if (seen.backup) {
      const { latest } = seen.backup;
      if (latest === null || now - Date.parse(latest) > 2 * DAY) {
        conditions.push({
          key: 'job:backup',
          level: 'warning',
          title: 'La base n’est plus sauvegardée',
          message: latest
            ? `Dernière copie le ${latest.slice(0, 10)}.`
            : 'Aucune copie dans le dossier des sauvegardes.',
          delayMs: 60 * MINUTE,
        });
      }
    } else ignored.push('job:backup');
  }

  if (!rules.containers) ignored.push('container:');
  else if (!seen.containers) unknown.push('container:');
  else {
    for (const c of seen.containers.filter(isFailing)) {
      conditions.push({
        key: `container:${c.project ?? ''}/${c.name}`,
        level: 'error',
        title: `Conteneur ${c.name} en erreur`,
        message: `${classify(c).label}${c.project ? ` (stack ${c.project})` : ''}`,
        delayMs: 10 * MINUTE,
      });
    }
  }

  if (!rules.stuck) ignored.push('stuck:');
  else if (!seen.stuck) unknown.push('stuck:');
  else {
    unknown.push(...seen.stuck.unreadable.map((s) => `stuck:${s}`));
    for (const item of seen.stuck.items) {
      conditions.push({
        key: `stuck:${item.key}`,
        level: item.level,
        title: `${item.source} : ${item.title}`,
        message: item.reason,
        // Imports often sort themselves out at the *arr's next pass.
        delayMs: 30 * MINUTE,
      });
    }
  }

  if (rules.orphanGb === 0) ignored.push('orphans');
  else if (seen.orphanBytes === undefined) unknown.push('orphans');
  else if (seen.orphanBytes >= rules.orphanGb * GIB) {
    conditions.push({
      key: 'orphans',
      level: 'warning',
      title: `${formatBytes(seen.orphanBytes)} d’orphelins à trier`,
      message: `Le seuil est fixé à ${rules.orphanGb} Go (page Orphelins).`,
      delayMs: 0,
    });
  }

  return { conditions, unknown, ignored };
}
