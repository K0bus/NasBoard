import type { PathMapping } from '../config.js';

/**
 * Translates a path reported by a remote service (Radarr, qBittorrent...) into the path seen
 * by NasBoard, using the longest matching prefix. Paths are returned unchanged when no mapping
 * matches, which is the normal case when every container mounts the same /data volume.
 */
export function createPathMapper(mappings: PathMapping[]): (remote: string) => string {
  const sorted = [...mappings].sort((a, b) => b.from.length - a.from.length);
  return (remote) => {
    for (const { from, to } of sorted) {
      const prefix = from.endsWith('/') ? from : `${from}/`;
      if (remote === from) return to;
      if (remote.startsWith(prefix)) {
        return (to.endsWith('/') ? to : `${to}/`) + remote.slice(prefix.length);
      }
    }
    return remote;
  };
}

/** Joins a torrent save path with a file name relative to it, using "/" separators. */
export function joinRemote(base: string, relative: string): string {
  return `${base.replace(/\/+$/, '')}/${relative.replace(/^\/+/, '')}`;
}
