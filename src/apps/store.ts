import { z } from 'zod';
import type { Db } from '../db/index.js';
import { BUNDLED_ICONS } from './icons.js';

export interface App {
  id: number;
  name: string;
  url?: string;
  description?: string;
  icon?: string;
  category: string;
  position: number;
  /** Kuma monitor name; undefined = the app name. */
  monitor?: string;
  adminOnly: boolean;
}

export class AppError extends Error {}

const blankToUndefined = (v: unknown) =>
  typeof v === 'string' && v.trim() === '' ? undefined : typeof v === 'string' ? v.trim() : v;

/** What a form or an import may set. Only http(s) URLs: no javascript: links on the home page. */
export const appInput = z.object({
  name: z.string().trim().min(1, 'Nom requis.').max(60, 'Nom trop long (60 max).'),
  url: z.preprocess(
    blankToUndefined,
    z
      .url({ protocol: /^https?$/, error: 'Adresse invalide : http:// ou https:// attendu.' })
      .max(500)
      .optional(),
  ),
  description: z.preprocess(blankToUndefined, z.string().max(120).optional()),
  icon: z.preprocess(
    blankToUndefined,
    z
      .string()
      .max(40)
      .refine(
        (v) => v.length <= 8 || BUNDLED_ICONS.has(v),
        'Icône : un emoji, 1 à 3 caractères ou le nom d’une icône de la liste.',
      )
      .optional(),
  ),
  category: z.preprocess((v) => (typeof v === 'string' ? v.trim() : ''), z.string().max(40)),
  monitor: z.preprocess(blankToUndefined, z.string().max(100).optional()),
  adminOnly: z.boolean().default(false),
});
export type AppInput = z.infer<typeof appInput>;

interface AppRow {
  id: number;
  name: string;
  url: string | null;
  description: string | null;
  icon: string | null;
  category: string;
  position: number;
  monitor: string | null;
  admin_only: number;
}

const toApp = (r: AppRow): App => ({
  id: r.id,
  name: r.name,
  url: r.url ?? undefined,
  description: r.description ?? undefined,
  icon: r.icon ?? undefined,
  category: r.category,
  position: r.position,
  monitor: r.monitor ?? undefined,
  adminOnly: r.admin_only === 1,
});

export function parseAppInput(raw: unknown): AppInput {
  const r = appInput.safeParse(raw);
  if (!r.success) throw new AppError(r.error.issues.map((i) => i.message).join(' '));
  return r.data;
}

/**
 * Accepts NasBoard's own export, or Kboard's `applications` setting
 * ({ name, url, icon, uptimeMonitorName }): Kboard icon names are dropped (Lucide names).
 */
export function parseImport(json: string): AppInput[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new AppError('JSON invalide.');
  }
  const list = Array.isArray(data)
    ? data
    : data &&
        typeof data === 'object' &&
        Array.isArray((data as { applications?: unknown }).applications)
      ? (data as { applications: unknown[] }).applications
      : undefined;
  if (!list) throw new AppError('Une liste d’apps est attendue.');
  if (list.length > 200) throw new AppError('200 apps au plus par import.');
  return list.map((item, i) => {
    const o = (item ?? {}) as Record<string, unknown>;
    const kboard = 'uptimeMonitorName' in o || ('color' in o && 'icon' in o);
    try {
      return parseAppInput({
        name: o.name,
        url: o.url,
        description: o.description,
        icon: kboard ? undefined : o.icon,
        category: o.category ?? '',
        monitor: o.monitor ?? o.uptimeMonitorName,
        adminOnly: o.adminOnly === true,
      });
    } catch (err) {
      throw new AppError(`Élément ${i + 1} : ${(err as Error).message}`);
    }
  });
}

export class AppStore {
  constructor(private readonly db: Db) {}

  list(): App[] {
    return (
      this.db.prepare('SELECT * FROM apps ORDER BY position, id').all() as unknown as AppRow[]
    ).map(toApp);
  }

  get(id: number): App | undefined {
    const row = this.db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as AppRow | undefined;
    return row ? toApp(row) : undefined;
  }

  create(input: AppInput): App {
    const now = new Date().toISOString();
    const { next } = this.db
      .prepare('SELECT coalesce(max(position), 0) + 1 AS next FROM apps')
      .get() as {
      next: number;
    };
    const { id } = this.db
      .prepare(
        `INSERT INTO apps (name, url, description, icon, category, position, monitor, admin_only, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      )
      .get(
        input.name,
        input.url ?? null,
        input.description ?? null,
        input.icon ?? null,
        input.category,
        next,
        input.monitor ?? null,
        input.adminOnly ? 1 : 0,
        now,
        now,
      ) as { id: number };
    return this.get(id) as App;
  }

  update(id: number, input: AppInput): void {
    const res = this.db
      .prepare(
        `UPDATE apps SET name = ?, url = ?, description = ?, icon = ?, category = ?, monitor = ?,
         admin_only = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        input.name,
        input.url ?? null,
        input.description ?? null,
        input.icon ?? null,
        input.category,
        input.monitor ?? null,
        input.adminOnly ? 1 : 0,
        new Date().toISOString(),
        id,
      );
    if (res.changes === 0) throw new AppError('App introuvable.');
  }

  delete(id: number): void {
    this.db.prepare('DELETE FROM apps WHERE id = ?').run(id);
  }

  /** Swaps with the previous (-1) or next (+1) app of the whole list. */
  move(id: number, direction: -1 | 1): void {
    const apps = this.list();
    const i = apps.findIndex((a) => a.id === id);
    const j = i + direction;
    const a = apps[i];
    const b = apps[j];
    if (!a || !b) return;
    this.db.exec('BEGIN');
    try {
      const set = this.db.prepare('UPDATE apps SET position = ? WHERE id = ?');
      set.run(b.position, a.id);
      set.run(a.position === b.position ? a.position + direction : a.position, b.id);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** Adds every app of the list; skips names already present. Returns how many were added. */
  importMany(inputs: AppInput[]): { added: number; skipped: number } {
    const existing = new Set(this.list().map((a) => a.name.toLowerCase()));
    let added = 0;
    this.db.exec('BEGIN');
    try {
      for (const input of inputs) {
        if (existing.has(input.name.toLowerCase())) continue;
        this.create(input);
        existing.add(input.name.toLowerCase());
        added++;
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return { added, skipped: inputs.length - added };
  }

  exportAll(): AppInput[] {
    return this.list().map(({ name, url, description, icon, category, monitor, adminOnly }) => ({
      name,
      url,
      description,
      icon,
      category,
      monitor,
      adminOnly,
    }));
  }
}
