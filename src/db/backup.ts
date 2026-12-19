import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { backup } from 'node:sqlite';
import type { Db } from './index.js';

export interface BackupFile {
  name: string;
  size: number;
  createdAt: string;
}

export interface BackupOptions {
  dir: string;
  /** Backups older than this are removed after each new one; 0 disables backups. */
  keepDays: number;
}

interface Logger {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

const DAY_MS = 86_400_000;
const NAME_RE = /^nasboard-(\d{8})-(\d{6})\.db$/;

/** "nasboard-20261219-173045.db" (UTC), sortable by name. */
export function backupName(date: Date): string {
  const iso = date.toISOString();
  return `nasboard-${iso.slice(0, 10).replaceAll('-', '')}-${iso.slice(11, 19).replaceAll(':', '')}.db`;
}

function parseName(name: string): Date | undefined {
  const m = NAME_RE.exec(name);
  if (!m?.[1] || !m[2]) return undefined;
  const [d, t] = [m[1], m[2]];
  const date = new Date(
    `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}Z`,
  );
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** Daily online copies of the SQLite database (accounts, journal, catalogue), with rotation. */
export class DbBackup {
  private running: Promise<string> | undefined;

  constructor(
    private readonly db: Db,
    private readonly options: BackupOptions,
    private readonly log?: Logger,
  ) {}

  get keepDays(): number {
    return this.options.keepDays;
  }

  get enabled(): boolean {
    return this.options.keepDays > 0;
  }

  /** Existing backups, newest first. */
  async list(): Promise<BackupFile[]> {
    let names: string[];
    try {
      names = await readdir(this.options.dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const out: BackupFile[] = [];
    for (const name of names) {
      const date = parseName(name);
      if (!date) continue;
      const { size } = await stat(join(this.options.dir, name));
      out.push({ name, size, createdAt: date.toISOString() });
    }
    return out.sort((a, b) => b.name.localeCompare(a.name));
  }

  /** Copies the live database, then removes expired copies. Concurrent calls share one run. */
  run(now = new Date()): Promise<string> {
    this.running ??= this.doRun(now).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** Runs a backup when the latest one is a day old or missing. */
  async runIfDue(now = new Date()): Promise<string | undefined> {
    if (!this.enabled) return undefined;
    const [latest] = await this.list();
    if (latest && now.getTime() - Date.parse(latest.createdAt) < DAY_MS) return undefined;
    return this.run(now);
  }

  /** Removes copies older than keepDays, always keeping the newest one. */
  async prune(now = new Date()): Promise<string[]> {
    const [, ...older] = await this.list();
    const limit = now.getTime() - this.options.keepDays * DAY_MS;
    const removed: string[] = [];
    for (const b of older) {
      if (Date.parse(b.createdAt) >= limit) continue;
      await rm(join(this.options.dir, b.name), { force: true });
      removed.push(b.name);
    }
    return removed;
  }

  idle(): Promise<unknown> {
    return this.running?.catch(() => undefined) ?? Promise.resolve();
  }

  private async doRun(now: Date): Promise<string> {
    await mkdir(this.options.dir, { recursive: true });
    const name = backupName(now);
    const target = join(this.options.dir, name);
    // Written under a temporary name: a crash never leaves a truncated file that looks valid.
    const partial = `${target}.partial`;
    await rm(partial, { force: true });
    try {
      await backup(this.db, partial);
      await rename(partial, target);
    } catch (err) {
      await rm(partial, { force: true });
      throw err;
    }
    const removed = await this.prune(now);
    this.log?.info({ backup: name, removed }, 'database backed up');
    return name;
  }
}
