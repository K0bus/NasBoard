import type { Notification } from '../alerts/notifier.js';
import type { Forecast, HistoryPoint } from '../history/store.js';
import { formatBytes, formatDays } from '../lib/format.js';

/** Everything is optional: a line is left out when its source could not be read. */
export interface SummaryInput {
  /** Samples of the week, oldest first. */
  history: HistoryPoint[];
  forecast?: Forecast;
  added?: { movies: number; episodes: number };
  /** Releases expected within seven days. */
  upcoming?: number;
  orphanBytes?: number;
  updates?: number;
  /** Alerts raised during the week, and those still open. */
  alerts: { raised: number; open: number };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;

export function buildSummary(s: SummaryInput): Notification {
  const lines: string[] = [];
  const disk = s.history.filter((p) => p.diskUsed !== undefined && p.diskTotal);
  const first = disk[0];
  const last = disk.at(-1);
  if (last?.diskUsed !== undefined && last.diskTotal) {
    const percent = Math.floor((last.diskUsed / last.diskTotal) * 100);
    const change = last.diskUsed - (first?.diskUsed ?? last.diskUsed);
    const trend =
      change === 0 ? '' : ` (${change > 0 ? '+' : '−'}${formatBytes(Math.abs(change))})`;
    lines.push(
      `Disque : ${percent} %${trend}, ${formatBytes(last.diskTotal - last.diskUsed)} libres`,
    );
  }
  const left = s.forecast?.daysLeft;
  if (left !== undefined && left < 365) lines.push(`Plein dans environ ${formatDays(left)}`);
  if (s.added) {
    const { movies, episodes } = s.added;
    lines.push(
      movies + episodes === 0
        ? 'Aucun ajout'
        : `Ajouts : ${plural(movies, 'film')}, ${plural(episodes, 'épisode')}`,
    );
  }
  if (s.upcoming) lines.push(`À venir sous 7 jours : ${plural(s.upcoming, 'sortie')}`);
  if (s.orphanBytes) lines.push(`Orphelins : ${formatBytes(s.orphanBytes)} à trier`);
  if (s.updates) lines.push(`Conteneurs : ${plural(s.updates, 'mise à jour', 'mises à jour')}`);
  const { raised, open } = s.alerts;
  lines.push(
    raised === 0 && open === 0
      ? 'Aucune alerte'
      : `Alertes : ${raised} cette semaine, ${open} en cours`,
  );
  return {
    title: 'NasBoard : résumé de la semaine',
    message: lines.map((l) => `• ${l}`).join('\n'),
    level: 'ok',
  };
}

const SEND_HOUR = 9;

/** Last Monday at 9:00 (server's time zone) that is not in the future. */
export function lastSlot(now: number): number {
  const d = new Date(now);
  d.setHours(SEND_HOUR, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  if (d.getTime() > now) d.setDate(d.getDate() - 7);
  return d.getTime();
}
