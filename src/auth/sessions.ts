import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db/index.js';
import type { User, UserStore } from './users.js';

export interface SessionOptions {
  /** Absolute lifetime. */
  ttlDays: number;
  /** Ends a session unused for this long. */
  idleDays: number;
}

const DAY = 86_400_000;
const sha256 = (token: string) => createHash('sha256').update(token).digest('hex');

export class SessionStore {
  constructor(
    private readonly db: Db,
    private readonly users: UserStore,
    private readonly opts: SessionOptions,
  ) {}

  /** Returns the token to put in the cookie; only its hash is stored. */
  create(userId: number, meta: { ip?: string; userAgent?: string }): string {
    const token = randomBytes(32).toString('base64url');
    const now = new Date();
    this.db
      .prepare(
        'INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        sha256(token),
        userId,
        now.toISOString(),
        now.toISOString(),
        new Date(now.getTime() + this.opts.ttlDays * DAY).toISOString(),
        meta.ip ?? null,
        meta.userAgent?.slice(0, 200) ?? null,
      );
    return token;
  }

  /** The user behind a valid token, or undefined (expired, idle, disabled user...). */
  resolve(token: string | undefined): User | undefined {
    if (!token || token.length > 100) return undefined;
    const hash = sha256(token);
    const row = this.db
      .prepare('SELECT user_id, last_seen_at, expires_at FROM sessions WHERE token_hash = ?')
      .get(hash) as { user_id: number; last_seen_at: string; expires_at: string } | undefined;
    if (!row) return undefined;
    const now = Date.now();
    const idle = now - Date.parse(row.last_seen_at) > this.opts.idleDays * DAY;
    if (idle || now > Date.parse(row.expires_at)) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
      return undefined;
    }
    const user = this.users.get(row.user_id);
    if (!user || user.disabled) return undefined;
    // Sliding idle timeout; written at most once a minute.
    if (now - Date.parse(row.last_seen_at) > 60_000) {
      this.db
        .prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?')
        .run(new Date(now).toISOString(), hash);
    }
    return user;
  }

  destroy(token: string | undefined): void {
    if (token) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  }

  /** Ends every session of a user, optionally keeping the current one. */
  destroyForUser(userId: number, keepToken?: string): void {
    this.db
      .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?')
      .run(userId, keepToken ? sha256(keepToken) : '');
  }

  purgeExpired(): void {
    const now = Date.now();
    this.db
      .prepare('DELETE FROM sessions WHERE expires_at < ? OR last_seen_at < ?')
      .run(new Date(now).toISOString(), new Date(now - this.opts.idleDays * DAY).toISOString());
  }
}
