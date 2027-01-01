import { z } from 'zod';
import type { NotifierSettings } from '../alerts/notifier.js';
import type { SeedRule } from '../orphans/policy.js';

export interface PathMapping {
  from: string;
  to: string;
}

export interface ApiKeyService {
  url: string;
  apiKey: string;
}

export const CONNECTOR_IDS = [
  'radarr',
  'sonarr',
  'qbittorrent',
  'jellyfin',
  'seerr',
  'kuma',
  'arcane',
] as const;
export type ConnectorId = (typeof CONNECTOR_IDS)[number];

/** What each connector needs besides its URL. */
export const CONNECTOR_KIND: Record<ConnectorId, 'apiKey' | 'login' | 'statusPage'> = {
  radarr: 'apiKey',
  sonarr: 'apiKey',
  qbittorrent: 'login',
  jellyfin: 'apiKey',
  seerr: 'apiKey',
  kuma: 'statusPage',
  arcane: 'apiKey',
};

export const CONNECTOR_LABEL: Record<ConnectorId, string> = {
  radarr: 'Radarr',
  sonarr: 'Sonarr',
  qbittorrent: 'qBittorrent',
  jellyfin: 'Jellyfin',
  seerr: 'Seerr',
  kuma: 'Uptime Kuma',
  arcane: 'Arcane',
};

export interface ConnectorSettings {
  enabled: boolean;
  url?: string;
  /** qBittorrent login. */
  username?: string;
  /** Uptime Kuma status page slug. */
  statusPage?: string;
  /** API key or qBittorrent password, decrypted. Never sent to the browser. */
  secret?: string;
  /** The stored secret could not be decrypted (master key changed): it must be entered again. */
  secretUnreadable?: boolean;
}

export class SettingsError extends Error {}

/** Empty strings in forms and env files mean "not set". */
const blank = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const trimmed = (v: unknown) => (typeof v === 'string' ? v.trim() : v);

export const urlField = z.preprocess(
  (v) => blank(trimmed(v)),
  z
    .url({ protocol: /^https?$/, error: 'adresse invalide : http:// ou https:// attendu' })
    .max(500)
    .transform((v) => v.replace(/\/+$/, ''))
    .optional(),
);

const int = (min: number, max: number, def: number, label: string) =>
  z.preprocess(
    blank,
    z.coerce
      .number({ error: `${label} : nombre attendu` })
      .int(`${label} : nombre entier attendu`)
      .min(min, `${label} : ${min} minimum`)
      .max(max, `${label} : ${max} maximum`)
      .default(def),
  );

const decimal = (min: number, max: number, def: number, label: string) =>
  z.preprocess(
    blank,
    z.coerce
      .number({ error: `${label} : nombre attendu` })
      .min(min, `${label} : ${min} minimum`)
      .max(max, `${label} : ${max} maximum`)
      .default(def),
  );

/** "remote=local" pairs separated by commas. */
export function parseMappings(raw: string | undefined): PathMapping[] {
  if (!raw?.trim()) return [];
  return raw
    .split(/[,\n]/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((pair) => {
      const [from, to, ...rest] = pair.split('=').map((s) => s.trim());
      if (!from || !to || rest.length > 0) {
        throw new SettingsError(`correspondance « ${pair} » invalide (forme distant=local)`);
      }
      return { from, to };
    });
}

export function formatMappings(m: PathMapping[]): string {
  return m.map((x) => `${x.from}=${x.to}`).join(', ');
}

/** Comma-separated directories under DATA_ROOT. */
export function parseDirList(label: string, raw: string): string[] {
  const dirs = raw
    .split(',')
    .map((d) => d.trim().replace(/^\/+|\/+$/g, ''))
    .filter(Boolean);
  for (const d of dirs) {
    if (d.split('/').includes('..'))
      throw new SettingsError(`${label} : « ${d} » doit rester sous DATA_ROOT`);
  }
  return dirs;
}

/** Turns a thrown SettingsError into a zod issue, so every problem is reported the same way. */
function parsed<T>(fn: (s: string) => T) {
  return (v: string, ctx: z.RefinementCtx): T => {
    try {
      return fn(v);
    } catch (err) {
      ctx.addIssue({ code: 'custom', message: (err as Error).message });
      return z.NEVER;
    }
  };
}

/** Stored values are arrays; form and env values are text, parsed with the same rules. */
const fromText = <T>(fn: (s: string) => T) =>
  z.unknown().transform((v, ctx) => (typeof v === 'string' ? parsed(fn)(v, ctx) : v));

const mappingsField = fromText(parseMappings).pipe(
  z.array(z.object({ from: z.string().min(1), to: z.string().min(1) })),
);

const dirsField = (label: string, def: string[]) =>
  z
    .preprocess(
      (v) => (v === undefined ? def : v),
      fromText((s) => parseDirList(label, s)).pipe(z.array(z.string())),
    )
    .refine((d) => d.length > 0, `${label} : au moins un dossier`);

export const sectionSchemas = {
  general: z.object({
    httpTimeoutMs: int(1000, 120_000, 10_000, 'Délai HTTP'),
    torrentPollSeconds: int(5, 3600, 30, 'Rafraîchissement des torrents'),
    statusPollSeconds: int(30, 86_400, 300, 'Rafraîchissement des services'),
    pathMappings: z.preprocess((v) => v ?? [], mappingsField),
  }),
  scan: z.object({
    intervalMinutes: int(0, 10_080, 60, 'Intervalle de scan'),
    mediaDirs: dirsField('Dossiers médias', ['media']),
    torrentDirs: dirsField('Dossiers torrents', ['torrents', 'lnk']),
  }),
  session: z.object({
    ttlDays: decimal(0.1, 365, 30, 'Durée de session'),
    idleDays: decimal(0.1, 365, 7, 'Inactivité'),
  }),
  retention: z.object({
    trashDays: decimal(0, 365, 7, 'Corbeille'),
    backupKeepDays: int(0, 3650, 14, 'Sauvegardes'),
  }),
  orphans: z.object({
    /** "" disables the tag. */
    keepTag: z.preprocess(
      trimmed,
      z.string().max(64, 'Tag : 64 caractères maximum').default('keep'),
    ),
  }),
  /** What raises an alert. Nothing is sent until a channel is chosen (notifier). */
  alerts: z.object({
    services: z.boolean().default(true),
    serviceMinutes: int(0, 1440, 10, 'Délai avant alerte'),
    /** 0 disables the rule. */
    diskPercent: int(0, 99, 90, 'Disque'),
    jobs: z.boolean().default(true),
    containers: z.boolean().default(true),
    stuck: z.boolean().default(true),
    stuckHours: int(1, 720, 24, 'Torrent bloqué'),
    /** 0 disables the rule. */
    orphanGb: int(0, 1_000_000, 0, 'Orphelins'),
    /** Summary sent on Monday morning. */
    weekly: z.boolean().default(false),
  }),
};

export type SectionName = keyof typeof sectionSchemas;
export const SECTION_NAMES = Object.keys(sectionSchemas) as SectionName[];
export type SectionValues = { [K in SectionName]: z.infer<(typeof sectionSchemas)[K]> };

export const connectorSchema = z.object({
  enabled: z.boolean().default(false),
  url: urlField,
  username: z.preprocess((v) => blank(trimmed(v)), z.string().max(200).optional()),
  statusPage: z.preprocess(
    (v) => blank(trimmed(v)),
    z
      .string()
      .max(100)
      .regex(/^[\w-]+$/, 'page de statut : lettres, chiffres, - et _')
      .optional(),
  ),
});

export const notifierSchema = z.object({
  kind: z.enum(['none', 'ntfy', 'gotify', 'discord'], 'Canal inconnu.').default('none'),
  url: urlField,
});

export const DISCORD_WEBHOOK =
  /^https:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;

export const seedRuleSchema = z
  .object({
    match: z.preprocess(
      (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
      z
        .string()
        .min(1, 'Tracker requis.')
        .max(200)
        .regex(/^(\*|[a-z0-9.-]+)$/, 'Tracker : un nom d’hôte, un libellé (c411) ou *'),
    ),
    ratio: z.preprocess(blank, z.coerce.number().min(0).max(1000).optional()),
    days: z.preprocess(blank, z.coerce.number().min(0).max(3650).optional()),
  })
  .refine(
    (r) => r.ratio !== undefined || r.days !== undefined,
    'Indiquez un ratio et/ou un nombre de jours.',
  );

export function defaultSection<K extends SectionName>(name: K): SectionValues[K] {
  return sectionSchemas[name].parse({}) as SectionValues[K];
}

export function issuesText(error: z.ZodError): string {
  return error.issues.map((i) => i.message).join(' ; ');
}

/** Everything the services read at runtime, edited from /admin. */
export interface Settings extends SectionValues {
  webhookToken?: string;
  metricsToken?: string;
  connectors: Record<ConnectorId, ConnectorSettings>;
  seedRules: SeedRule[];
  notifier: NotifierSettings;
}

/** Connectors usable by the registry: enabled, with a URL and what they need. */
export interface ServiceEndpoints {
  radarr?: ApiKeyService;
  sonarr?: ApiKeyService;
  qbittorrent?: { url: string; username?: string; password?: string };
  jellyfin?: ApiKeyService;
  seerr?: ApiKeyService;
  kuma?: { url: string; statusPage: string };
  arcane?: ApiKeyService;
}

export function endpointOf(
  id: ConnectorId,
  c: ConnectorSettings,
): ServiceEndpoints[ConnectorId] | undefined {
  if (!c.enabled || !c.url) return undefined;
  switch (CONNECTOR_KIND[id]) {
    case 'apiKey':
      return c.secret ? { url: c.url, apiKey: c.secret } : undefined;
    case 'login':
      return { url: c.url, username: c.username, password: c.username ? c.secret : undefined };
    case 'statusPage':
      return { url: c.url, statusPage: c.statusPage ?? 'public' };
  }
}

export function endpoints(settings: Pick<Settings, 'connectors'>): ServiceEndpoints {
  const out: Record<string, unknown> = {};
  for (const id of CONNECTOR_IDS) {
    const e = endpointOf(id, settings.connectors[id]);
    if (e) out[id] = e;
  }
  return out as ServiceEndpoints;
}
