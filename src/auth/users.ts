import type { Db } from '../db/index.js';
import { checkPasswordPolicy, hashPassword } from './password.js';

export type Role = 'admin' | 'viewer';

export interface User {
  id: number;
  username: string;
  role: Role;
  disabled: boolean;
  createdAt: string;
  lastLoginAt?: string;
}

interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  role: Role;
  disabled: number;
  created_at: string;
  last_login_at: string | null;
}

/** A user-facing refusal (French message), as opposed to an unexpected failure. */
export class AccountError extends Error {}

export const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,31}$/;

const toUser = (r: UserRow): User => ({
  id: r.id,
  username: r.username,
  role: r.role,
  disabled: r.disabled === 1,
  createdAt: r.created_at,
  lastLoginAt: r.last_login_at ?? undefined,
});

const COLUMNS = 'id, username, password_hash, role, disabled, created_at, last_login_at';

export class UserStore {
  constructor(private readonly db: Db) {}

  count(): number {
    return (this.db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n;
  }

  list(): User[] {
    return (
      this.db
        .prepare(`SELECT ${COLUMNS} FROM users ORDER BY username`)
        .all() as unknown as UserRow[]
    ).map(toUser);
  }

  get(id: number): User | undefined {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM users WHERE id = ?`).get(id) as
      | UserRow
      | undefined;
    return row ? toUser(row) : undefined;
  }

  /** User and password hash, for login only. */
  credentials(username: string): { user: User; hash: string } | undefined {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM users WHERE username = ?`).get(username) as
      | UserRow
      | undefined;
    return row ? { user: toUser(row), hash: row.password_hash } : undefined;
  }

  async create(username: string, password: string, role: Role): Promise<User> {
    const name = username.trim();
    if (!USERNAME_RE.test(name)) {
      throw new AccountError(
        "Nom d'utilisateur : 2 à 32 caractères, lettres, chiffres, point, tiret ou souligné.",
      );
    }
    const policy = checkPasswordPolicy(password, name);
    if (policy) throw new AccountError(policy);
    if (this.credentials(name)) throw new AccountError('Ce nom est déjà pris.');
    const now = new Date().toISOString();
    const hash = await hashPassword(password);
    const { id } = this.db
      .prepare(
        'INSERT INTO users (username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
      )
      .get(name, hash, role, now, now) as { id: number };
    return this.get(id) as User;
  }

  async setPassword(id: number, password: string): Promise<void> {
    const user = this.mustGet(id);
    const policy = checkPasswordPolicy(password, user.username);
    if (policy) throw new AccountError(policy);
    const hash = await hashPassword(password);
    this.db
      .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
      .run(hash, new Date().toISOString(), id);
  }

  setRole(id: number, role: Role): void {
    const user = this.mustGet(id);
    if (user.role === 'admin' && role !== 'admin') this.keepAnAdmin(id);
    this.db
      .prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?')
      .run(role, new Date().toISOString(), id);
  }

  setDisabled(id: number, disabled: boolean): void {
    const user = this.mustGet(id);
    if (disabled && user.role === 'admin') this.keepAnAdmin(id);
    this.db
      .prepare('UPDATE users SET disabled = ?, updated_at = ? WHERE id = ?')
      .run(disabled ? 1 : 0, new Date().toISOString(), id);
  }

  delete(id: number): void {
    const user = this.mustGet(id);
    if (user.role === 'admin') this.keepAnAdmin(id);
    this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }

  touchLogin(id: number): void {
    this.db
      .prepare('UPDATE users SET last_login_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id);
  }

  private mustGet(id: number): User {
    const user = this.get(id);
    if (!user) throw new AccountError('Utilisateur introuvable.');
    return user;
  }

  /** Refuses a change that would leave no enabled admin. */
  private keepAnAdmin(exceptId: number): void {
    const { n } = this.db
      .prepare("SELECT count(*) AS n FROM users WHERE role = 'admin' AND disabled = 0 AND id != ?")
      .get(exceptId) as { n: number };
    if (n === 0) throw new AccountError('Il doit rester au moins un administrateur actif.');
  }
}
