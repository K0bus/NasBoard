import { constants } from 'node:fs';
import {
  access,
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
} from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { TRASH_DIR_NAME } from '../index/file-index.js';

const BATCH_RE = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-[0-9a-f]{8}$/;

/** Batch names start with their UTC creation time: 20261219-130512-<plan>. */
function batchDate(name: string): Date | undefined {
  const m = BATCH_RE.exec(name);
  return m ? new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`) : undefined;
}

const isUnder = (p: string, root: string) => p === root || p.startsWith(`${root}${sep}`);

export interface TrashBatch {
  name: string;
  createdAt: string;
  files: number;
  size: number;
  /** When the purge will delete it for good. */
  purgeAt: string;
}

/** What must still be true of a file at the moment it is removed. */
export interface Expected {
  dev: string;
  ino: string;
  size: number;
  mtimeNs: string;
}

/**
 * File removal for NasBoard's own deletions (media orphans, stray torrent files). Files are moved
 * to DATA_ROOT/.nasboard-trash/<batch>/<path relative to DATA_ROOT> (a rename on the same
 * filesystem: instant, hardlinks kept) and purged after `trashDays`; 0 unlinks at once.
 */
export class FileRemover {
  readonly trashRoot: string;

  constructor(
    readonly dataRoot: string,
    /** Removal is allowed only under these roots (media and torrent areas). */
    private allowedRoots: string[],
    public trashDays: number,
  ) {
    this.trashRoot = join(dataRoot, TRASH_DIR_NAME);
  }

  setAllowedRoots(roots: string[]): void {
    this.allowedRoots = [...roots];
  }

  /** False when DATA_ROOT is mounted read-only (the default until deletions are wanted). */
  async writable(): Promise<boolean> {
    try {
      await access(this.dataRoot, constants.W_OK);
      // access() does not see read-only bind mounts everywhere: probe for real.
      const probe = join(this.dataRoot, `${TRASH_DIR_NAME}-probe-${process.pid}`);
      await mkdir(probe);
      await rmdir(probe);
      return true;
    } catch {
      return false;
    }
  }

  newBatchName(planId: string, now = new Date()): string {
    const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    return `${stamp}-${planId.slice(0, 8)}`;
  }

  /**
   * Removes one file after checking, right before acting, that it is still the regular file the
   * plan was made for (same inode, size and mtime) and that no symlink leads out of the roots.
   */
  async remove(path: string, expected: Expected, batch: string): Promise<'trash' | 'unlink'> {
    const root = this.allowedRoots.find((r) => isUnder(path, r) && path !== r);
    if (!root) throw new Error('chemin hors des dossiers médias et torrents');
    if (path.split(sep).includes('..')) throw new Error('chemin invalide');
    // The real parent must be the parent we think it is: no symlinked directory on the way.
    if ((await realpath(dirname(path))) !== dirname(path)) {
      throw new Error('un dossier parent est un lien symbolique');
    }
    const st = await lstat(path, { bigint: true });
    if (!st.isFile()) throw new Error("ce n'est plus un fichier ordinaire");
    if (
      st.dev.toString() !== expected.dev ||
      st.ino.toString() !== expected.ino ||
      Number(st.size) !== expected.size ||
      st.mtimeNs.toString() !== expected.mtimeNs
    ) {
      throw new Error('le fichier a changé depuis le dernier scan');
    }
    if (this.trashDays === 0) {
      await unlink(path);
      await this.pruneEmptyDirs(dirname(path), root);
      return 'unlink';
    }
    const target = join(this.trashRoot, batch, relative(this.dataRoot, path));
    await mkdir(dirname(target), { recursive: true });
    await rename(path, target); // EXDEV (other filesystem) fails here: never copied
    await this.pruneEmptyDirs(dirname(path), root);
    return 'trash';
  }

  /** Removes now-empty folders up to the item level (root/<library>/<item>), never above. */
  private async pruneEmptyDirs(dir: string, root: string): Promise<void> {
    let d = dir;
    while (isUnder(d, root) && relative(root, d).split(sep).length >= 2) {
      try {
        await rmdir(d); // fails if not empty: stop there
      } catch {
        return;
      }
      d = dirname(d);
    }
  }

  async batches(): Promise<TrashBatch[]> {
    let names: string[];
    try {
      names = await readdir(this.trashRoot);
    } catch {
      return [];
    }
    const out: TrashBatch[] = [];
    for (const name of names.sort().reverse()) {
      const created = batchDate(name);
      if (!created) continue;
      const { files, size } = await this.measure(join(this.trashRoot, name));
      out.push({
        name,
        createdAt: created.toISOString(),
        files,
        size,
        purgeAt: new Date(created.getTime() + this.trashDays * 86_400_000).toISOString(),
      });
    }
    return out;
  }

  private async measure(dir: string): Promise<{ files: number; size: number }> {
    let files = 0;
    let size = 0;
    const stack = [dir];
    while (stack.length > 0) {
      const d = stack.pop() as string;
      for (const name of await readdir(d).catch(() => [] as string[])) {
        const p = join(d, name);
        const st = await lstat(p).catch(() => undefined);
        if (st?.isDirectory()) stack.push(p);
        else if (st?.isFile()) {
          files++;
          size += st.size;
        }
      }
    }
    return { files, size };
  }

  private batchDir(name: string): string {
    if (!BATCH_RE.test(name)) throw new Error('lot inconnu');
    return join(this.trashRoot, name);
  }

  /** Deletes a batch for good. */
  async purge(name: string): Promise<void> {
    await rm(this.batchDir(name), { recursive: true, force: true });
  }

  /** Purges every batch older than `trashDays`. */
  async purgeExpired(now = Date.now()): Promise<string[]> {
    const purged: string[] = [];
    for (const b of await this.batches()) {
      if (Date.parse(b.purgeAt) <= now) {
        await this.purge(b.name);
        purged.push(b.name);
      }
    }
    return purged;
  }

  /**
   * Puts a batch back where it came from. A file whose original place is taken stays in the
   * trash. Returns the restored paths.
   */
  async restore(name: string): Promise<{ restored: string[]; kept: string[] }> {
    const dir = this.batchDir(name);
    const restored: string[] = [];
    const kept: string[] = [];
    const stack = [dir];
    while (stack.length > 0) {
      const d = stack.pop() as string;
      for (const entry of await readdir(d)) {
        const p = join(d, entry);
        const st = await lstat(p);
        if (st.isDirectory()) {
          stack.push(p);
          continue;
        }
        const original = join(this.dataRoot, relative(dir, p));
        const free = await lstat(original).then(
          () => false,
          () => true,
        );
        if (!free || !this.allowedRoots.some((r) => isUnder(original, r))) {
          kept.push(original);
          continue;
        }
        await mkdir(dirname(original), { recursive: true });
        await rename(p, original);
        restored.push(original);
      }
    }
    if (kept.length === 0) await rm(dir, { recursive: true, force: true });
    return { restored, kept };
  }
}
