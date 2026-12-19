/**
 * Read-only smoke test against the real services configured in .env (legacy variables).
 * Settings are imported into a throwaway in-memory database, never into the real one.
 * Calls every connector once and prints a summary; never modifies anything, never prints secrets.
 */
import { randomBytes } from 'node:crypto';
import type { StatusSource } from '../src/connectors/types.js';
import { openDb } from '../src/db/index.js';
import { createRegistry } from '../src/services/registry.js';
import { importLegacyEnv } from '../src/settings/import-env.js';
import { SettingsStore } from '../src/settings/store.js';

const settings = new SettingsStore(openDb(':memory:'), randomBytes(32));
importLegacyEnv(settings, process.env, { info: () => {}, warn: () => {} });
const registry = createRegistry(settings.get());
let failures = 0;

async function step(label: string, fn: () => Promise<string>): Promise<void> {
  const started = performance.now();
  try {
    const out = await fn();
    console.log(`  ✓ ${label} (${Math.round(performance.now() - started)} ms): ${out}`);
  } catch (err) {
    failures++;
    console.log(`  ✗ ${label}: ${(err as Error).message}`);
  }
}

async function status(source: StatusSource): Promise<void> {
  await step('status', async () => {
    const s = await source.status();
    return `v${s.version ?? '?'} health=${s.health} ${JSON.stringify(s.metrics)}${
      s.messages.length ? ` messages=${JSON.stringify(s.messages.slice(0, 3))}` : ''
    }`;
  });
}

if (registry.all.length === 0) {
  console.log('No service configured: fill in .env (see .env.example).');
  process.exit(1);
}

for (const mm of registry.mediaManagers) {
  console.log(`${mm.name}`);
  await status(mm);
  await step('referenced files', async () => {
    const files = await mm.listReferencedFiles();
    const roots = new Set(files.map((f) => f.path.split('/').slice(0, 4).join('/')));
    return `${files.length} files under ${[...roots].join(', ')}; e.g. ${files[0]?.path ?? '-'}`;
  });
  await step('queue', async () => `${(await mm.queue()).length} items`);
  await step('history (24 h)', async () => {
    const items = await mm.history(new Date(Date.now() - 86_400_000));
    const types = [...new Set(items.map((i) => i.eventType))];
    return `${items.length} events (${types.join(', ')})`;
  });
}

if (registry.torrentClient) {
  const qb = registry.torrentClient;
  console.log(qb.name);
  await status(qb);
  await step('torrents + files of the first one', async () => {
    const torrents = await qb.listTorrents();
    const first = torrents[0];
    if (!first) return '0 torrents';
    const files = await qb.listFiles(first.hash);
    const categories = [...new Set(torrents.map((t) => t.category || '(none)'))];
    return `${torrents.length} torrents, categories ${categories.join(', ')}; first has ${files.length} file(s), e.g. ${files[0]?.path}`;
  });
}

for (const source of [registry.jellyfin, registry.seerr]) {
  if (!source) continue;
  console.log(source.name);
  await status(source);
}
if (registry.jellyfin) {
  const jf = registry.jellyfin;
  await step('libraries', async () =>
    (await jf.libraries()).map((l) => `${l.name} [${l.type}] ${l.locations.join(',')}`).join('; '),
  );
}

if (registry.kuma) {
  const kuma = registry.kuma;
  console.log(kuma.name);
  await status(kuma);
  await step('monitors', async () => {
    const { title, monitors } = await kuma.monitors();
    return `"${title}": ${monitors.map((m) => `${m.name}=${m.state}`).join(', ')}`;
  });
}

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
