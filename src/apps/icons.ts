import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { asset } from '../lib/assets.js';

const ICONS_DIR = join(import.meta.dirname, '..', '..', 'public', 'icons');

/**
 * Service icons bundled in public/icons (from dashboardicons.com, Apache-2.0): served by NasBoard
 * itself, since the content security policy forbids images from other sites.
 */
export const BUNDLED_ICONS: ReadonlySet<string> = new Set(
  (() => {
    try {
      return readdirSync(ICONS_DIR)
        .filter((f) => f.endsWith('.svg'))
        .map((f) => f.slice(0, -4));
    } catch {
      return [];
    }
  })(),
);

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const BY_SQUASHED = new Map([...BUNDLED_ICONS].map((slug) => [squash(slug), slug]));

/** Bundled icon for a name: "Uptime Kuma" → uptime-kuma, "qui (qBittorrent)" → qui. */
export function iconForName(name: string): string | undefined {
  const whole = BY_SQUASHED.get(squash(name));
  if (whole) return whole;
  const first = name.trim().split(/[\s(]/)[0] ?? '';
  return BY_SQUASHED.get(squash(first));
}

/**
 * What a tile shows: the bundled icon named in the icon field, else the one matching the app
 * name, else the text of the icon field (emoji), else nothing (monogram).
 */
export function resolveIcon(app: { name: string; icon?: string }): { src?: string; text?: string } {
  if (app.icon && BUNDLED_ICONS.has(app.icon)) return { src: iconUrl(app.icon) };
  const byName = iconForName(app.name);
  if (byName) return { src: iconUrl(byName) };
  return app.icon ? { text: app.icon } : {};
}

/** Icon of each connector. */
export const CONNECTOR_ICON: Record<string, string> = {
  radarr: 'radarr',
  sonarr: 'sonarr',
  qbittorrent: 'qbittorrent',
  jellyfin: 'jellyfin',
  seerr: 'seerr',
  kuma: 'uptime-kuma',
  arcane: 'docker',
};

export function connectorIconUrl(id: string): string | undefined {
  const slug = CONNECTOR_ICON[id];
  return slug && BUNDLED_ICONS.has(slug) ? iconUrl(slug) : undefined;
}

export function iconUrl(slug: string): string {
  return asset(`icons/${slug}.svg`);
}

/** Last path segment of an image reference, without tag or digest: "lscr.io/x/sonarr:4" → sonarr. */
function imageBase(image: string): string {
  return (image.split('@')[0]?.split('/').at(-1) ?? '').split(':')[0] ?? '';
}

/** Bundled icon of a container: its compose service, its image ("immich-server" → immich), its name. */
export function containerIcon(c: {
  service?: string;
  image: string;
  name: string;
}): string | undefined {
  const base = imageBase(c.image);
  for (const candidate of [c.service, base, base.split(/[-_]/)[0], c.name]) {
    const slug = candidate ? iconForName(candidate) : undefined;
    if (slug) return slug;
  }
  return undefined;
}
