import type { NotifierKind, NotifierSettings } from '../alerts/notifier.js';
import type { Db } from '../db/index.js';
import type { SeedRule } from '../orphans/policy.js';
import { open, SecretError, seal } from './crypto.js';
import {
  CONNECTOR_IDS,
  CONNECTOR_KIND,
  type ConnectorId,
  type ConnectorSettings,
  connectorSchema,
  DISCORD_WEBHOOK,
  defaultSection,
  issuesText,
  notifierSchema,
  SECTION_NAMES,
  type SectionName,
  type SectionValues,
  type Settings,
  SettingsError,
  sectionSchemas,
  seedRuleSchema,
} from './schema.js';

export interface SeedRuleRow extends SeedRule {
  id: number;
  position: number;
}

export type ChangeKind =
  SectionName | 'connectors' | 'webhook' | 'metrics' | 'seedRules' | 'notifier';

export interface ConnectorInput {
  enabled?: boolean;
  url?: string;
  username?: string;
  statusPage?: string;
  /** New secret; empty or undefined keeps the stored one. */
  secret?: string;
  clearSecret?: boolean;
}

export interface NotifierInput {
  kind?: string;
  url?: string;
  /** New secret; empty or undefined keeps the stored one (same kind of channel only). */
  secret?: string;
  clearSecret?: boolean;
}

const NOTIFIER_KEY = 'notifier';
const NOTIFIER_SECRET_KEY = 'notifier.secret';
const IMPORTED_KEY = 'meta.imported';
const secretKey = (id: ConnectorId) => `connector.${id}.secret`;
const TOKEN_KEY = { webhook: 'webhook.token', metrics: 'metrics.token' } as const;

interface Logger {
  warn(obj: object, msg: string): void;
}

/**
 * Functional settings, stored in SQLite and edited from /admin. Secrets are sealed with the master
 * key and only ever leave this class decrypted towards the connectors, never towards a page.
 */
export class SettingsStore {
  private cache: Settings | undefined;
  private depth = 0;
  private readonly listeners: ((kind: ChangeKind) => void)[] = [];

  constructor(
    private readonly db: Db,
    private readonly key: Buffer,
    private readonly log?: Logger,
  ) {}

  /** Runs `fn` atomically; nestable (savepoints). */
  transaction<T>(fn: () => T): T {
    const name = `s${++this.depth}`;
    this.db.exec(`SAVEPOINT ${name}`);
    try {
      const out = fn();
      this.db.exec(`RELEASE ${name}`);
      return out;
    } catch (err) {
      this.db.exec(`ROLLBACK TO ${name}`);
      this.db.exec(`RELEASE ${name}`);
      throw err;
    } finally {
      this.depth--;
    }
  }

  onChange(fn: (kind: ChangeKind) => void): void {
    this.listeners.push(fn);
  }

  private emit(kind: ChangeKind): void {
    this.cache = undefined;
    for (const fn of this.listeners) fn(kind);
  }

  get(): Settings {
    this.cache ??= this.load();
    return this.cache;
  }

  // --- raw access ---------------------------------------------------------------------------

  private readRaw(key: string): { value: string; secret: boolean } | undefined {
    const row = this.db.prepare('SELECT value, secret FROM settings WHERE key = ?').get(key);
    return row ? { value: String(row.value), secret: row.secret === 1 } : undefined;
  }

  private writeRaw(key: string, value: string, secret: boolean, by: string): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value, secret, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, secret = excluded.secret,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(key, value, secret ? 1 : 0, by, new Date().toISOString());
  }

  private deleteRaw(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  private readSecret(key: string): { value?: string; unreadable?: boolean } {
    const raw = this.readRaw(key);
    if (!raw) return {};
    try {
      return { value: open(this.key, raw.value) };
    } catch (err) {
      if (!(err instanceof SecretError)) throw err;
      this.log?.warn({ key }, 'stored secret cannot be decrypted (master key changed?)');
      return { unreadable: true };
    }
  }

  private writeSecret(key: string, value: string | undefined, by: string): void {
    if (value === undefined) this.deleteRaw(key);
    else this.writeRaw(key, seal(this.key, value), true, by);
  }

  // --- load -----------------------------------------------------------------------------------

  private section<K extends SectionName>(name: K): SectionValues[K] {
    const raw = this.readRaw(name);
    if (!raw) return defaultSection(name);
    const parsed = sectionSchemas[name].safeParse(JSON.parse(raw.value));
    if (parsed.success) return parsed.data as SectionValues[K];
    this.log?.warn({ section: name, error: issuesText(parsed.error) }, 'invalid stored settings');
    return defaultSection(name);
  }

  private connector(id: ConnectorId): ConnectorSettings {
    const raw = this.readRaw(`connector.${id}`);
    const base = raw ? connectorSchema.safeParse(JSON.parse(raw.value)) : undefined;
    const c: ConnectorSettings = base?.success ? base.data : { enabled: false };
    const secret = this.readSecret(secretKey(id));
    return { ...c, secret: secret.value, secretUnreadable: secret.unreadable };
  }

  private load(): Settings {
    const sections = Object.fromEntries(
      SECTION_NAMES.map((n) => [n, this.section(n)]),
    ) as SectionValues;
    const connectors = Object.fromEntries(
      CONNECTOR_IDS.map((id) => [id, this.connector(id)]),
    ) as Record<ConnectorId, ConnectorSettings>;
    return {
      ...sections,
      webhookToken: this.readSecret(TOKEN_KEY.webhook).value,
      metricsToken: this.readSecret(TOKEN_KEY.metrics).value,
      connectors,
      seedRules: this.seedRules().map(({ match, ratio, days }) => ({ match, ratio, days })),
      notifier: this.notifier(),
    };
  }

  // --- import marker ------------------------------------------------------------------------

  isImported(): boolean {
    return this.readRaw(IMPORTED_KEY) !== undefined;
  }

  markImported(by: string): void {
    this.writeRaw(IMPORTED_KEY, JSON.stringify(new Date().toISOString()), false, by);
  }

  // --- sections -----------------------------------------------------------------------------

  /** Validates and stores a section; returns the names of the fields that changed. */
  updateSection<K extends SectionName>(
    name: K,
    input: Record<string, unknown>,
    by: string,
  ): string[] {
    const parsed = sectionSchemas[name].safeParse(input);
    if (!parsed.success) throw new SettingsError(issuesText(parsed.error));
    const before = this.section(name) as Record<string, unknown>;
    const after = parsed.data as Record<string, unknown>;
    const changed = Object.keys(after).filter(
      (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
    );
    if (changed.length === 0) return [];
    this.writeRaw(name, JSON.stringify(after), false, by);
    this.emit(name);
    return changed;
  }

  // --- connectors ---------------------------------------------------------------------------

  /** Settings a connector would have after `input`, validated; nothing is stored. */
  previewConnector(id: ConnectorId, input: ConnectorInput): ConnectorSettings {
    const parsed = connectorSchema.safeParse(input);
    if (!parsed.success) throw new SettingsError(issuesText(parsed.error));
    const current = this.connector(id);
    const typed = input.secret?.trim() ? input.secret.trim() : undefined;
    const secret = input.clearSecret ? undefined : (typed ?? current.secret);
    const next: ConnectorSettings = {
      ...parsed.data,
      secret,
      secretUnreadable: !input.clearSecret && !typed && current.secretUnreadable,
    };
    const kind = CONNECTOR_KIND[id];
    if (kind !== 'statusPage' && secret && secret.length > 500) {
      throw new SettingsError('Secret trop long (500 caractères maximum).');
    }
    if (next.enabled) {
      if (!next.url) throw new SettingsError('Adresse requise pour activer le connecteur.');
      if (kind === 'apiKey' && !secret) throw new SettingsError('Clé API requise.');
      if (kind === 'login' && Boolean(next.username) !== Boolean(secret)) {
        throw new SettingsError('Identifiant et mot de passe vont ensemble (ou aucun des deux).');
      }
    }
    if (kind !== 'login') next.username = undefined;
    if (kind !== 'statusPage') next.statusPage = undefined;
    else next.statusPage ??= 'public';
    return next;
  }

  updateConnector(id: ConnectorId, input: ConnectorInput, by: string): string[] {
    const before = this.connector(id);
    const next = this.previewConnector(id, input);
    const changed = (['enabled', 'url', 'username', 'statusPage'] as const).filter(
      (k) => before[k] !== next[k],
    ) as string[];
    const secretChanged =
      before.secret !== next.secret || (before.secretUnreadable && !next.secretUnreadable);
    if (secretChanged) changed.push('secret');
    if (changed.length === 0) return [];
    this.transaction(() => {
      const { enabled, url, username, statusPage } = next;
      this.writeRaw(
        `connector.${id}`,
        JSON.stringify({ enabled, url, username, statusPage }),
        false,
        by,
      );
      if (secretChanged) this.writeSecret(secretKey(id), next.secret, by);
    });
    this.emit('connectors');
    return changed;
  }

  // --- alert channel ------------------------------------------------------------------------

  private notifier(): NotifierSettings {
    const raw = this.readRaw(NOTIFIER_KEY);
    const base = raw ? notifierSchema.safeParse(JSON.parse(raw.value)) : undefined;
    const secret = this.readSecret(NOTIFIER_SECRET_KEY);
    return {
      ...(base?.success ? base.data : { kind: 'none' as NotifierKind }),
      secret: secret.value,
      secretUnreadable: secret.unreadable,
    };
  }

  /** The channel after `input`, validated; nothing is stored. */
  previewNotifier(input: NotifierInput): NotifierSettings {
    const parsed = notifierSchema.safeParse({ kind: input.kind, url: input.url });
    if (!parsed.success) throw new SettingsError(issuesText(parsed.error));
    const { kind } = parsed.data;
    let { url } = parsed.data;
    if (kind === 'none') return { kind };
    const current = this.notifier();
    const typed = input.secret?.trim() || undefined;
    // A Discord webhook must never end up sent to ntfy as a token: one secret per kind.
    const kept = current.kind === kind && !input.clearSecret ? current.secret : undefined;
    const secret = typed ?? kept;
    if (secret && secret.length > 500) {
      throw new SettingsError('Secret trop long (500 caractères maximum).');
    }
    if (kind === 'discord') {
      url = undefined;
      if (!secret) throw new SettingsError('Adresse du webhook Discord requise.');
      if (!DISCORD_WEBHOOK.test(secret)) {
        throw new SettingsError('Webhook Discord : https://discord.com/api/webhooks/… attendu.');
      }
    } else {
      if (!url) throw new SettingsError('Adresse requise.');
      if (kind === 'ntfy' && new URL(url).pathname === '/') {
        throw new SettingsError('ntfy : ajoutez le sujet à l’adresse (https://ntfy.sh/mon-sujet).');
      }
      if (kind === 'gotify' && !secret) throw new SettingsError('Jeton d’application requis.');
    }
    return { kind, url, secret };
  }

  updateNotifier(input: NotifierInput, by: string): string[] {
    const before = this.notifier();
    const next = this.previewNotifier(input);
    const changed = (['kind', 'url', 'secret'] as const).filter(
      (k) => before[k] !== next[k],
    ) as string[];
    if (changed.length === 0 && !before.secretUnreadable) return [];
    this.transaction(() => {
      this.writeRaw(NOTIFIER_KEY, JSON.stringify({ kind: next.kind, url: next.url }), false, by);
      this.writeSecret(NOTIFIER_SECRET_KEY, next.secret, by);
    });
    this.emit('notifier');
    return changed;
  }

  // --- access tokens ------------------------------------------------------------------------

  setWebhookToken(token: string | undefined, by: string): void {
    this.setToken('webhook', token, by);
  }

  setMetricsToken(token: string | undefined, by: string): void {
    this.setToken('metrics', token, by);
  }

  private setToken(kind: 'webhook' | 'metrics', token: string | undefined, by: string): void {
    const t = token?.trim() || undefined;
    if (t !== undefined && (t.length < 16 || t.length > 200 || !/^[\w.~-]+$/.test(t))) {
      throw new SettingsError('Jeton : 16 à 200 caractères parmi lettres, chiffres, - _ . ~');
    }
    this.writeSecret(TOKEN_KEY[kind], t, by);
    this.emit(kind);
  }

  // --- seed rules ---------------------------------------------------------------------------

  seedRules(): SeedRuleRow[] {
    return this.db
      .prepare('SELECT id, match, ratio, days, position FROM seed_rules ORDER BY position, id')
      .all()
      .map((r) => ({
        id: Number(r.id),
        match: String(r.match),
        ratio: r.ratio === null ? undefined : Number(r.ratio),
        days: r.days === null ? undefined : Number(r.days),
        position: Number(r.position),
      }));
  }

  private parseRule(input: Record<string, unknown>): SeedRule {
    const parsed = seedRuleSchema.safeParse(input);
    if (!parsed.success) throw new SettingsError(issuesText(parsed.error));
    return parsed.data;
  }

  private sameMatch(match: string, exceptId?: number): boolean {
    return this.seedRules().some((r) => r.match === match && r.id !== exceptId);
  }

  addSeedRule(input: Record<string, unknown>): SeedRuleRow {
    const rule = this.parseRule(input);
    if (this.sameMatch(rule.match))
      throw new SettingsError(`Une règle existe déjà pour « ${rule.match} ».`);
    // "*" is the fallback: kept last so the order reads like the evaluation.
    const rules = this.seedRules();
    const position = (rules.at(-1)?.position ?? 0) + 1;
    const r = this.db
      .prepare('INSERT INTO seed_rules (match, ratio, days, position) VALUES (?, ?, ?, ?)')
      .run(rule.match, rule.ratio ?? null, rule.days ?? null, position);
    this.emit('seedRules');
    return { ...rule, id: Number(r.lastInsertRowid), position };
  }

  updateSeedRule(id: number, input: Record<string, unknown>): SeedRuleRow {
    const existing = this.seedRules().find((r) => r.id === id);
    if (!existing) throw new SettingsError('Règle introuvable.');
    const rule = this.parseRule(input);
    if (this.sameMatch(rule.match, id))
      throw new SettingsError(`Une règle existe déjà pour « ${rule.match} ».`);
    this.db
      .prepare('UPDATE seed_rules SET match = ?, ratio = ?, days = ? WHERE id = ?')
      .run(rule.match, rule.ratio ?? null, rule.days ?? null, id);
    this.emit('seedRules');
    return { ...rule, id, position: existing.position };
  }

  deleteSeedRule(id: number): SeedRuleRow {
    const existing = this.seedRules().find((r) => r.id === id);
    if (!existing) throw new SettingsError('Règle introuvable.');
    this.db.prepare('DELETE FROM seed_rules WHERE id = ?').run(id);
    this.emit('seedRules');
    return existing;
  }

  moveSeedRule(id: number, delta: -1 | 1): void {
    const rules = this.seedRules();
    const i = rules.findIndex((r) => r.id === id);
    const j = i + delta;
    const a = rules[i];
    const b = rules[j];
    if (!a || !b) return;
    const swap = this.db.prepare('UPDATE seed_rules SET position = ? WHERE id = ?');
    this.transaction(() => {
      swap.run(b.position, a.id);
      swap.run(a.position, b.id);
    });
    this.emit('seedRules');
  }

  /** Initial import only: replaces every rule. */
  replaceSeedRules(rules: SeedRule[]): void {
    const insert = this.db.prepare(
      'INSERT INTO seed_rules (match, ratio, days, position) VALUES (?, ?, ?, ?)',
    );
    this.transaction(() => {
      this.db.exec('DELETE FROM seed_rules');
      const seen = new Set<string>();
      rules.forEach((r, i) => {
        if (seen.has(r.match)) return; // the first rule for a tracker wins, as in SEED_RULES
        seen.add(r.match);
        insert.run(r.match, r.ratio ?? null, r.days ?? null, i + 1);
      });
    });
    this.emit('seedRules');
  }
}
