import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PUBLIC_DIR = join(import.meta.dirname, '..', '..', 'public');
const cache = new Map<string, string>();

/**
 * URL of a static file with a content hash, so a new deployment is never hidden behind the
 * browser cache (static files are cached for an hour).
 */
export function asset(path: string): string {
  let url = cache.get(path);
  if (!url) {
    let version = 'dev';
    try {
      version = createHash('sha256')
        .update(readFileSync(join(PUBLIC_DIR, path)))
        .digest('hex')
        .slice(0, 10);
    } catch {
      // Missing file: keep an unversioned URL rather than failing the page.
    }
    url = `/static/${path}?v=${version}`;
    cache.set(path, url);
  }
  return url;
}
