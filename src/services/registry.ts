import { ArcaneClient } from '../connectors/arcane.js';
import { JellyfinClient } from '../connectors/jellyfin.js';
import { QbittorrentClient } from '../connectors/qbittorrent.js';
import { RadarrClient } from '../connectors/radarr.js';
import { SeerrClient } from '../connectors/seerr.js';
import { SonarrClient } from '../connectors/sonarr.js';
import type { MediaManager, StatusSource, TorrentClient } from '../connectors/types.js';
import { UptimeKumaClient } from '../connectors/uptime-kuma.js';
import { createPathMapper } from '../lib/paths.js';
import { endpoints, type Settings } from '../settings/schema.js';

/** Connectors built from the configuration. A service without a URL is simply absent. */
export interface Registry {
  mediaManagers: MediaManager[];
  torrentClient?: TorrentClient;
  jellyfin?: JellyfinClient;
  seerr?: SeerrClient;
  kuma?: UptimeKumaClient;
  arcane?: ArcaneClient;
  /** Every connector, in dashboard order. */
  all: StatusSource[];
  /** Translates paths reported by services into local paths (path mappings setting). */
  mapPath: (remote: string) => string;
}

export function createRegistry(settings: Pick<Settings, 'general' | 'connectors'>): Registry {
  const timeoutMs = settings.general.httpTimeoutMs;
  const mapPath = createPathMapper(settings.general.pathMappings);
  const config = endpoints(settings);

  const mediaManagers: MediaManager[] = [];
  if (config.radarr)
    mediaManagers.push(new RadarrClient({ service: config.radarr, timeoutMs, mapPath }));
  if (config.sonarr)
    mediaManagers.push(new SonarrClient({ service: config.sonarr, timeoutMs, mapPath }));
  const torrentClient = config.qbittorrent
    ? new QbittorrentClient({ ...config.qbittorrent, timeoutMs, mapPath })
    : undefined;
  const jellyfin = config.jellyfin ? new JellyfinClient(config.jellyfin, timeoutMs) : undefined;
  const seerr = config.seerr ? new SeerrClient(config.seerr, timeoutMs) : undefined;
  const kuma = config.kuma
    ? new UptimeKumaClient(config.kuma.url, config.kuma.statusPage, timeoutMs)
    : undefined;

  const arcane = config.arcane ? new ArcaneClient(config.arcane, timeoutMs) : undefined;

  const all = [...mediaManagers, torrentClient, jellyfin, seerr, kuma, arcane].filter(
    (s): s is NonNullable<typeof s> => s !== undefined,
  );
  return { mediaManagers, torrentClient, jellyfin, seerr, kuma, arcane, all, mapPath };
}
