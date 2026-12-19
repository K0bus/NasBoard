import type { KumaMonitor, MonitorState } from '../connectors/uptime-kuma.js';
import type { App } from './store.js';

export interface Tile {
  app: App;
  monitor?: KumaMonitor;
}

export interface HomeModel {
  groups: { category: string; tiles: Tile[] }[];
  /** Kuma monitors no app points to (still worth seeing). */
  unlinked: KumaMonitor[];
  summary: { total: number; up: number; down: number; other: number };
}

const norm = (s: string) => s.trim().toLowerCase();

/** Joins the catalogue with Kuma, hiding admin-only apps from viewers. */
export function buildHome(apps: App[], monitors: KumaMonitor[], isAdmin: boolean): HomeModel {
  const byName = new Map(monitors.map((m) => [norm(m.name), m]));
  const used = new Set<number>();
  const groups: HomeModel['groups'] = [];
  for (const app of apps) {
    const monitor = byName.get(norm(app.monitor ?? app.name));
    // A hidden app hides its monitor too: it must not resurface among the unlinked ones.
    if (monitor) used.add(monitor.id);
    if (app.adminOnly && !isAdmin) continue;
    let group = groups.find((g) => g.category === app.category);
    if (!group) {
      group = { category: app.category, tiles: [] };
      groups.push(group);
    }
    group.tiles.push({ app, monitor });
  }
  const unlinked = monitors.filter((m) => !used.has(m.id));
  // The headline counts every monitor shown on the page.
  const shown = [
    ...groups.flatMap((g) => g.tiles.flatMap((t) => (t.monitor ? [t.monitor] : []))),
    ...unlinked,
  ];
  const count = (s: MonitorState) => shown.filter((m) => m.state === s).length;
  return {
    groups,
    unlinked,
    summary: {
      total: shown.length,
      up: count('up'),
      down: count('down'),
      other: shown.length - count('up') - count('down'),
    },
  };
}

/** Stable colour class for monograms (no inline styles: CSP). */
export function hueClass(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return `hue-${h % 8}`;
}

export function monogram(name: string): string {
  const words = name.split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? `${words[0]?.[0]}${words[1]?.[0]}` : name.slice(0, 2);
  return letters.toUpperCase();
}
