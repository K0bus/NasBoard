import { parseSeedRules } from '../orphans/policy.js';
import { CONNECTOR_IDS, type ConnectorId, type SectionName, SettingsError } from './schema.js';
import type { ConnectorInput, SettingsStore } from './store.js';

/** Environment variables that used to configure NasBoard and now live in /admin. */
export const LEGACY_ENV_KEYS = [
  'PATH_MAPPINGS',
  'HTTP_TIMEOUT_MS',
  'TORRENT_POLL_SECONDS',
  'STATUS_POLL_SECONDS',
  'SCAN_INTERVAL_MINUTES',
  'MEDIA_DIRS',
  'TORRENT_DIRS',
  'WEBHOOK_TOKEN',
  'SESSION_TTL_DAYS',
  'SESSION_IDLE_DAYS',
  'TRASH_DAYS',
  'BACKUP_KEEP_DAYS',
  'KEEP_TAG',
  'SEED_RULES',
  'RADARR_URL',
  'RADARR_API_KEY',
  'SONARR_URL',
  'SONARR_API_KEY',
  'QBITTORRENT_URL',
  'QBITTORRENT_USERNAME',
  'QBITTORRENT_PASSWORD',
  'JELLYFIN_URL',
  'JELLYFIN_API_KEY',
  'SEERR_URL',
  'SEERR_API_KEY',
  'KUMA_URL',
  'KUMA_STATUS_PAGE',
] as const;

const SECRET_ENV: Partial<Record<ConnectorId, string>> = {
  radarr: 'RADARR_API_KEY',
  sonarr: 'SONARR_API_KEY',
  qbittorrent: 'QBITTORRENT_PASSWORD',
  jellyfin: 'JELLYFIN_API_KEY',
  seerr: 'SEERR_API_KEY',
};

const val = (env: NodeJS.ProcessEnv, key: string) => {
  const v = env[key]?.trim();
  return v === '' ? undefined : v;
};

/** Legacy variables that are set (non-empty) in `env`. */
export function presentLegacyKeys(env: NodeJS.ProcessEnv): string[] {
  return LEGACY_ENV_KEYS.filter(
    (k) => val(env, k) !== undefined || (k === 'KEEP_TAG' && env[k] !== undefined),
  );
}

export interface LegacyImport {
  sections: Partial<Record<SectionName, Record<string, unknown>>>;
  connectors: Partial<Record<ConnectorId, ConnectorInput>>;
  webhookToken?: string;
  seedRules: ReturnType<typeof parseSeedRules>;
}

/** Reads the legacy variables into store inputs (the store validates them). */
export function readLegacyEnv(env: NodeJS.ProcessEnv): LegacyImport {
  const pick = (map: Record<string, string>) => {
    const out: Record<string, unknown> = {};
    for (const [field, key] of Object.entries(map)) {
      const v = val(env, key);
      if (v !== undefined) out[field] = v;
    }
    return out;
  };
  const sections: LegacyImport['sections'] = {
    general: pick({
      httpTimeoutMs: 'HTTP_TIMEOUT_MS',
      torrentPollSeconds: 'TORRENT_POLL_SECONDS',
      statusPollSeconds: 'STATUS_POLL_SECONDS',
      pathMappings: 'PATH_MAPPINGS',
    }),
    scan: pick({
      intervalMinutes: 'SCAN_INTERVAL_MINUTES',
      mediaDirs: 'MEDIA_DIRS',
      torrentDirs: 'TORRENT_DIRS',
    }),
    session: pick({ ttlDays: 'SESSION_TTL_DAYS', idleDays: 'SESSION_IDLE_DAYS' }),
    retention: pick({ trashDays: 'TRASH_DAYS', backupKeepDays: 'BACKUP_KEEP_DAYS' }),
    // KEEP_TAG="" explicitly disabled the tag.
    orphans: env.KEEP_TAG !== undefined ? { keepTag: env.KEEP_TAG.trim() } : {},
  };

  const connectors: LegacyImport['connectors'] = {};
  for (const id of CONNECTOR_IDS) {
    if (id === 'arcane') continue; // added after 2.0: never configured by variables
    const prefix = id.toUpperCase();
    const url = val(env, `${prefix}_URL`);
    if (!url) continue;
    const secretEnv = SECRET_ENV[id];
    connectors[id] = {
      enabled: true,
      url,
      username: id === 'qbittorrent' ? val(env, 'QBITTORRENT_USERNAME') : undefined,
      statusPage: id === 'kuma' ? val(env, 'KUMA_STATUS_PAGE') : undefined,
      secret: secretEnv ? val(env, secretEnv) : undefined,
    };
  }

  let seedRules: LegacyImport['seedRules'];
  try {
    seedRules = parseSeedRules(val(env, 'SEED_RULES'));
  } catch (err) {
    throw new SettingsError(`SEED_RULES : ${(err as Error).message}`);
  }
  return { sections, connectors, webhookToken: val(env, 'WEBHOOK_TOKEN'), seedRules };
}

interface Logger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

/**
 * First start of 2.0: copies the legacy variables into the database, once. Afterwards the
 * database is the only source; variables still set are reported (names only) so they get removed.
 * Throws SettingsError (nothing imported) when a value is invalid.
 */
export function importLegacyEnv(
  store: SettingsStore,
  env: NodeJS.ProcessEnv,
  log: Logger,
): { imported: boolean; ignored: string[] } {
  const present = presentLegacyKeys(env);
  if (store.isImported()) {
    if (present.length > 0) {
      log.warn(
        { variables: present },
        'these environment variables are ignored since 2.0: settings live in /admin, remove them',
      );
    }
    return { imported: false, ignored: present };
  }
  const legacy = readLegacyEnv(env);
  const by = 'env';
  store.transaction(() => {
    for (const [name, input] of Object.entries(legacy.sections) as [
      SectionName,
      Record<string, unknown>,
    ][]) {
      if (Object.keys(input).length > 0) store.updateSection(name, input, by);
    }
    for (const [id, input] of Object.entries(legacy.connectors) as [
      ConnectorId,
      ConnectorInput,
    ][]) {
      store.updateConnector(id, input, by);
    }
    if (legacy.webhookToken) store.setWebhookToken(legacy.webhookToken, by);
    if (legacy.seedRules.length > 0) store.replaceSeedRules(legacy.seedRules);
    store.markImported(by);
  });
  log.info(
    { variables: present },
    present.length > 0
      ? 'settings imported from the environment; manage them in /admin and remove these variables'
      : 'settings initialised with defaults; manage them in /admin',
  );
  return { imported: true, ignored: [] };
}
