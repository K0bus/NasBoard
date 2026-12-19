import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ALGO = 'aes-256-gcm';
const PREFIX = 'v1';

export class SecretError extends Error {}

export interface MasterKey {
  key: Buffer;
  /** Where it came from, for the startup log (never the key itself). */
  source: 'env' | 'file' | 'generated' | 'ephemeral';
}

/** 64 hex characters = the raw key; anything else (32+ characters) is hashed into one. */
function keyFromText(text: string): Buffer {
  const t = text.trim();
  if (/^[0-9a-f]{64}$/i.test(t)) return Buffer.from(t, 'hex');
  if (t.length < 32) throw new SecretError('NASBOARD_SECRET_KEY : 32 caractères minimum');
  return createHash('sha256').update(t).digest();
}

/**
 * Key that encrypts the secrets stored in the database (API keys, passwords, webhook token):
 * NASBOARD_SECRET_KEY, else `secret.key` next to the database, created on first start (0600).
 * Kept outside the database, so a copy of the database or of a backup does not reveal them.
 */
export function loadMasterKey(env: NodeJS.ProcessEnv, dbPath: string): MasterKey {
  const fromEnv = env.NASBOARD_SECRET_KEY?.trim();
  if (fromEnv) return { key: keyFromText(fromEnv), source: 'env' };
  if (dbPath === ':memory:') return { key: randomBytes(32), source: 'ephemeral' };
  const file = join(dirname(dbPath), 'secret.key');
  if (existsSync(file)) return { key: keyFromText(readFileSync(file, 'utf8')), source: 'file' };
  mkdirSync(dirname(file), { recursive: true });
  const key = randomBytes(32);
  writeFileSync(file, `${key.toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
  chmodSync(file, 0o600);
  return { key, source: 'generated' };
}

export function seal(key: Buffer, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [PREFIX, iv, cipher.getAuthTag(), ct]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64')))
    .join(':');
}

/** Throws SecretError when the value was sealed with another key or was altered. */
export function open(key: Buffer, sealed: string): string {
  const [prefix, iv, tag, ct, ...rest] = sealed.split(':');
  if (prefix !== PREFIX || !iv || !tag || ct === undefined || rest.length > 0) {
    throw new SecretError('format de secret inconnu');
  }
  try {
    const decipher = createDecipheriv(ALGO, key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString(
      'utf8',
    );
  } catch {
    throw new SecretError('secret illisible (clé maître différente ?)');
  }
}
