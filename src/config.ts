import { dirname, join } from 'node:path';
import { z } from 'zod';
import { parseSeedRules, type SeedRule } from './orphans/policy.js';

/** Empty strings in env files mean "not set". */
const optionalString = z
  .string()
  .trim()
  .transform((v) => (v === '' ? undefined : v))
  .optional();

const optionalUrl = optionalString.pipe(
  z
    .url({ protocol: /^https?$/ })
    .transform((v) => v.replace(/\/+$/, ''))
    .optional(),
);

const seconds = (def: number) => z.coerce.number().int().positive().default(def);

const envSchema = z.object({
  HOST: z.string().default('0.0.0.0'),
  /**
   * Who may set X-Forwarded-For/-Proto/-Host: "false", "true", or a comma list of
   * addresses/CIDRs/names (loopback, linklocal, uniquelocal = private networks).
   */
  TRUST_PROXY: z.string().trim().default('loopback,linklocal,uniquelocal'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DB_PATH: z.string().default('./var/nasboard.db'),
  /** Root of the shared data volume (torrents + media), as seen by this container. */
  DATA_ROOT: z.string().default('/data'),
  /** "remotePrefix=localPrefix" pairs separated by commas, applied to paths returned by APIs. */
  PATH_MAPPINGS: optionalString,
  HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  TORRENT_POLL_SECONDS: seconds(30),
  STATUS_POLL_SECONDS: seconds(300),
  /** Full incremental scan of DATA_ROOT every N minutes (0 disables the schedule). */
  SCAN_INTERVAL_MINUTES: z.coerce.number().int().min(0).default(60),
  /** Directories under DATA_ROOT holding the library, comma-separated. */
  MEDIA_DIRS: z.string().default('media'),
  /** Directories under DATA_ROOT holding torrent data (including cross-seed links). */
  TORRENT_DIRS: z.string().default('torrents,lnk'),
  /** Shared secret expected by the *arr webhooks (?token=...). Webhooks are disabled when unset. */
  WEBHOOK_TOKEN: optionalString.pipe(z.string().min(16).optional()),
  // Sessions: absolute lifetime and idle timeout, in days.
  SESSION_TTL_DAYS: z.coerce.number().positive().default(30),
  SESSION_IDLE_DAYS: z.coerce.number().positive().default(7),
  // Files deleted by NasBoard wait this many days in DATA_ROOT/.nasboard-trash (0 = unlink at once).
  TRASH_DAYS: z.coerce.number().min(0).default(7),
  /** qBittorrent tag that keeps an orphan torrent out of the deletion lists ("" disables it). */
  KEEP_TAG: z.string().trim().default('keep'),
  /** Minimum seeding per tracker before an orphan torrent is offered for deletion. */
  SEED_RULES: optionalString,
  /** Daily database backups kept for N days (0 disables them). */
  BACKUP_KEEP_DAYS: z.coerce.number().int().min(0).default(14),
  /** Where backups go; defaults to "backups" next to DB_PATH. */
  BACKUP_DIR: optionalString,

  RADARR_URL: optionalUrl,
  RADARR_API_KEY: optionalString,
  SONARR_URL: optionalUrl,
  SONARR_API_KEY: optionalString,
  QBITTORRENT_URL: optionalUrl,
  QBITTORRENT_USERNAME: optionalString,
  QBITTORRENT_PASSWORD: optionalString,
  JELLYFIN_URL: optionalUrl,
  JELLYFIN_API_KEY: optionalString,
  SEERR_URL: optionalUrl,
  SEERR_API_KEY: optionalString,
  KUMA_URL: optionalUrl,
  KUMA_STATUS_PAGE: z.string().trim().min(1).default('public'),
});

export interface PathMapping {
  from: string;
  to: string;
}

export interface ApiKeyService {
  url: string;
  apiKey: string;
}

export interface Config {
  host: string;
  port: number;
  trustProxy: boolean | string[];
  logLevel: string;
  dbPath: string;
  dataRoot: string;
  pathMappings: PathMapping[];
  httpTimeoutMs: number;
  torrentPollSeconds: number;
  statusPollSeconds: number;
  scan: { intervalMinutes: number; mediaDirs: string[]; torrentDirs: string[] };
  webhookToken?: string;
  session: { ttlDays: number; idleDays: number };
  trashDays: number;
  backup: { dir: string; keepDays: number };
  orphans: { keepTag?: string; seedRules: SeedRule[] };
  radarr?: ApiKeyService;
  sonarr?: ApiKeyService;
  qbittorrent?: { url: string; username?: string; password?: string };
  jellyfin?: ApiKeyService;
  seerr?: ApiKeyService;
  kuma?: { url: string; statusPage: string };
}

export class ConfigError extends Error {}

function parseMappings(raw: string | undefined): PathMapping[] {
  if (!raw) return [];
  return raw.split(',').map((pair) => {
    const [from, to, ...rest] = pair.split('=').map((s) => s.trim());
    if (!from || !to || rest.length > 0) {
      throw new ConfigError(`PATH_MAPPINGS: invalid pair "${pair}" (expected remote=local)`);
    }
    return { from, to };
  });
}

function parseTrustProxy(raw: string): boolean | string[] {
  if (raw === 'true') return true;
  if (raw === 'false' || raw === '') return false;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseDirList(name: string, raw: string): string[] {
  const dirs = raw
    .split(',')
    .map((d) => d.trim().replace(/^\/+|\/+$/g, ''))
    .filter(Boolean);
  for (const d of dirs) {
    if (d.split('/').includes('..'))
      throw new ConfigError(`${name}: "${d}" must stay under DATA_ROOT`);
  }
  return dirs;
}

function apiKeyService(
  name: string,
  url: string | undefined,
  apiKey: string | undefined,
): ApiKeyService | undefined {
  if (!url) return undefined;
  if (!apiKey) throw new ConfigError(`${name}_URL is set but ${name}_API_KEY is missing`);
  return { url, apiKey };
}

function seedRules(raw: string | undefined): SeedRule[] {
  try {
    return parseSeedRules(raw);
  } catch (err) {
    throw new ConfigError(`SEED_RULES: ${(err as Error).message}`);
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new ConfigError(`Invalid configuration: ${details}`);
  }
  const e = parsed.data;
  const qbit = e.QBITTORRENT_URL;
  if (qbit && Boolean(e.QBITTORRENT_USERNAME) !== Boolean(e.QBITTORRENT_PASSWORD)) {
    throw new ConfigError('QBITTORRENT_USERNAME and QBITTORRENT_PASSWORD must be set together');
  }

  return {
    host: e.HOST,
    port: e.PORT,
    trustProxy: parseTrustProxy(e.TRUST_PROXY),
    logLevel: e.LOG_LEVEL,
    dbPath: e.DB_PATH,
    dataRoot: e.DATA_ROOT,
    pathMappings: parseMappings(e.PATH_MAPPINGS),
    httpTimeoutMs: e.HTTP_TIMEOUT_MS,
    torrentPollSeconds: e.TORRENT_POLL_SECONDS,
    statusPollSeconds: e.STATUS_POLL_SECONDS,
    scan: {
      intervalMinutes: e.SCAN_INTERVAL_MINUTES,
      mediaDirs: parseDirList('MEDIA_DIRS', e.MEDIA_DIRS),
      torrentDirs: parseDirList('TORRENT_DIRS', e.TORRENT_DIRS),
    },
    webhookToken: e.WEBHOOK_TOKEN,
    session: { ttlDays: e.SESSION_TTL_DAYS, idleDays: e.SESSION_IDLE_DAYS },
    trashDays: e.TRASH_DAYS,
    orphans: { keepTag: e.KEEP_TAG || undefined, seedRules: seedRules(e.SEED_RULES) },
    backup: {
      dir: e.BACKUP_DIR ?? join(dirname(e.DB_PATH), 'backups'),
      keepDays: e.DB_PATH === ':memory:' ? 0 : e.BACKUP_KEEP_DAYS,
    },
    radarr: apiKeyService('RADARR', e.RADARR_URL, e.RADARR_API_KEY),
    sonarr: apiKeyService('SONARR', e.SONARR_URL, e.SONARR_API_KEY),
    qbittorrent: qbit
      ? { url: qbit, username: e.QBITTORRENT_USERNAME, password: e.QBITTORRENT_PASSWORD }
      : undefined,
    jellyfin: apiKeyService('JELLYFIN', e.JELLYFIN_URL, e.JELLYFIN_API_KEY),
    seerr: apiKeyService('SEERR', e.SEERR_URL, e.SEERR_API_KEY),
    kuma: e.KUMA_URL ? { url: e.KUMA_URL, statusPage: e.KUMA_STATUS_PAGE } : undefined,
  };
}
