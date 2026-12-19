import { dirname, join } from 'node:path';
import { z } from 'zod';

export type { ApiKeyService, PathMapping } from './settings/schema.js';

/**
 * Startup configuration: what the container and its mounts decide. Everything else (connectors,
 * intervals, orphan rules...) is edited in /admin and stored in the database since 2.0.
 */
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
  /** Where backups go; defaults to "backups" next to DB_PATH. */
  BACKUP_DIR: z
    .string()
    .trim()
    .transform((v) => (v === '' ? undefined : v))
    .optional(),
});

export interface Config {
  host: string;
  port: number;
  trustProxy: boolean | string[];
  logLevel: string;
  dbPath: string;
  dataRoot: string;
  backupDir: string;
}

export class ConfigError extends Error {}

function parseTrustProxy(raw: string): boolean | string[] {
  if (raw === 'true') return true;
  if (raw === 'false' || raw === '') return false;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new ConfigError(`Invalid configuration: ${details}`);
  }
  const e = parsed.data;
  return {
    host: e.HOST,
    port: e.PORT,
    trustProxy: parseTrustProxy(e.TRUST_PROXY),
    logLevel: e.LOG_LEVEL,
    dbPath: e.DB_PATH,
    dataRoot: e.DATA_ROOT,
    backupDir: e.BACKUP_DIR ?? join(dirname(e.DB_PATH), 'backups'),
  };
}
