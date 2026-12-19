import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { hashPassword, verifyPassword } from '../src/auth/password.js';
import { LoginThrottle } from '../src/auth/throttle.js';
import { AccountError, UserStore } from '../src/auth/users.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';

const ORIGIN = { host: 'nasboard.test', origin: 'http://nasboard.test' };
const ADMIN_PW = 'correct-horse-battery';
const VIEWER_PW = 'another-long-secret';

let app: FastifyInstance;

beforeEach(async () => {
  app = await buildApp({
    config: loadConfig({ LOG_LEVEL: 'fatal' }),
    db: openDb(':memory:'),
    startPolling: false,
  });
  await app.nasboard.users.create('admin', ADMIN_PW, 'admin');
  await app.nasboard.users.create('lecteur', VIEWER_PW, 'viewer');
});
afterEach(async () => {
  await app.close();
});

const form = (data: Record<string, string>) => ({
  headers: { ...ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
  payload: new URLSearchParams(data).toString(),
});

async function login(username: string, password: string, next = '/') {
  return app.inject({
    method: 'POST',
    url: '/login',
    ...form({ username, password, next }),
    remoteAddress: '10.0.0.1',
  });
}

function cookieOf(res: Awaited<ReturnType<typeof login>>): string {
  const c = res.cookies.find((c) => c.name === 'nasboard_session');
  if (!c) throw new Error('no session cookie');
  return `nasboard_session=${c.value}`;
}

const as = (cookie: string, opts: InjectOptions) =>
  app.inject({ ...opts, headers: { ...ORIGIN, cookie, ...opts.headers } });

describe('passwords', () => {
  it('hashes with argon2id and verifies', async () => {
    const hash = await hashPassword('a-long-password');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword('a-long-password', hash)).toBe(true);
    expect(await verifyPassword('a-long-passwore', hash)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });

  it('enforces the policy and keeps at least one active admin', async () => {
    const users = new UserStore(openDb(':memory:'));
    await expect(users.create('bob', 'short', 'viewer')).rejects.toThrow(AccountError);
    await expect(users.create('bob', 'bob-is-my-password', 'viewer')).rejects.toThrow(
      "nom d'utilisateur",
    );
    await expect(users.create('../etc', 'long-enough-pass', 'viewer')).rejects.toThrow(
      AccountError,
    );
    const admin = await users.create('Root', 'long-enough-pass', 'admin');
    await expect(users.create('root', 'long-enough-pass', 'viewer')).rejects.toThrow('déjà pris');
    expect(() => users.setRole(admin.id, 'viewer')).toThrow('au moins un administrateur');
    expect(() => users.setDisabled(admin.id, true)).toThrow(AccountError);
    expect(() => users.delete(admin.id)).toThrow(AccountError);
  });
});

describe('access control', () => {
  it('sends anonymous visitors to the login page, keeping public routes open', async () => {
    const page = await app.inject({ url: '/orphans?x=1' });
    expect(page.statusCode).toBe(302);
    expect(page.headers.location).toBe('/login?next=%2Forphans%3Fx%3D1');
    expect((await app.inject('/api/index')).statusCode).toBe(401);
    const fragment = await app.inject({
      url: '/fragments/status',
      headers: { 'hx-request': 'true' },
    });
    expect(fragment.statusCode).toBe(401);
    expect(fragment.headers['hx-redirect']).toBe('/login');

    expect((await app.inject('/healthz')).statusCode).toBe(200);
    expect((await app.inject('/login')).statusCode).toBe(200);
    expect((await app.inject('/static/app.css')).statusCode).toBe(200);
  });

  it('logs in, redirects to a local next page only, and sets a hardened cookie', async () => {
    const res = await login('ADMIN', ADMIN_PW, '/orphans');
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/orphans');
    const cookie = res.cookies.find((c) => c.name === 'nasboard_session');
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });

    expect((await login('admin', ADMIN_PW, '//evil.example')).headers.location).toBe('/');
    expect((await login('admin', ADMIN_PW, 'https://evil.example')).headers.location).toBe('/');

    const home = await as(cookieOf(res), { url: '/' });
    expect(home.statusCode).toBe(200);
    expect(home.body).toContain('Administration');
    expect(home.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('stores only a hash of the session token', async () => {
    const res = await login('admin', ADMIN_PW);
    const token = cookieOf(res).split('=')[1] as string;
    const rows = app.nasboard.db.prepare('SELECT token_hash FROM sessions').all() as {
      token_hash: string;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash).not.toContain(token);
  });

  it('rejects bad credentials with one generic message and logs the attempt', async () => {
    const wrong = await login('admin', 'not-the-password');
    const unknown = await login('nobody', 'not-the-password');
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.body).toContain('Identifiants invalides');
    expect(unknown.body).toContain('Identifiants invalides');
    expect(wrong.cookies).toHaveLength(0);
    const audit = app.nasboard.audit.recent();
    expect(audit.filter((a) => a.action === 'login.failed')).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toContain('not-the-password');
  });

  it('keeps viewers away from admin actions and hides their buttons', async () => {
    const viewer = cookieOf(await login('lecteur', VIEWER_PW));
    const home = await as(viewer, { url: '/services' });
    expect(home.statusCode).toBe(200);
    expect(home.body).not.toContain('Scanner maintenant');
    expect(home.body).not.toContain('href="/admin"');
    expect((await as(viewer, { method: 'POST', url: '/api/index/scan' })).statusCode).toBe(403);
    expect((await as(viewer, { method: 'POST', url: '/api/orphans/compute' })).statusCode).toBe(
      403,
    );
    expect((await as(viewer, { url: '/admin/users' })).statusCode).toBe(403);
    expect(
      (await as(viewer, { method: 'POST', url: '/admin/users', ...form({ username: 'x' }) }))
        .statusCode,
    ).toBe(403);
  });

  it('refuses state-changing requests from another origin (CSRF)', async () => {
    const admin = cookieOf(await login('admin', ADMIN_PW));
    const forged = await app.inject({
      method: 'POST',
      url: '/api/index/scan',
      headers: { host: 'nasboard.test', origin: 'https://evil.example', cookie: admin },
    });
    expect(forged.statusCode).toBe(403);
    const noOrigin = await app.inject({
      method: 'POST',
      url: '/api/index/scan',
      headers: { host: 'nasboard.test', cookie: admin },
    });
    expect(noOrigin.statusCode).toBe(403);
    expect((await as(admin, { method: 'POST', url: '/api/index/scan' })).statusCode).toBe(202);
    await app.nasboard.scanQueue.idle();
  });

  it('logs out and invalidates the session server-side', async () => {
    const admin = cookieOf(await login('admin', ADMIN_PW));
    const out = await as(admin, { method: 'POST', url: '/logout' });
    expect(out.headers.location).toBe('/login');
    expect((await as(admin, { url: '/' })).statusCode).toBe(302);
  });
});

describe('throttling', () => {
  it('delays guesses after five failures, per IP and per username', () => {
    const t = new LoginThrottle(5, 2000);
    const keys = ['ip:1', 'user:admin'];
    for (let i = 0; i < 5; i++) t.fail(keys, 1000);
    expect(t.retryAfter(keys, 1000)).toBe(2000);
    expect(t.retryAfter(['ip:2', 'user:admin'], 1000)).toBe(2000); // same user, other IP
    t.fail(keys, 1000);
    expect(t.retryAfter(keys, 1000)).toBe(4000);
    expect(t.retryAfter(keys, 10_000)).toBe(0);
    t.succeed(keys);
    expect(t.retryAfter(keys, 1000)).toBe(0);
  });

  it('answers 429 once the budget is spent', async () => {
    for (let i = 0; i < 5; i++) await login('admin', 'wrong-password-x');
    const blocked = await login('admin', ADMIN_PW);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
  });
});

describe('accounts', () => {
  it('lets an admin create, demote, reset and delete accounts, with a journal', async () => {
    const admin = cookieOf(await login('admin', ADMIN_PW));
    const created = await as(admin, {
      method: 'POST',
      url: '/admin/users',
      ...form({
        username: 'invite',
        role: 'viewer',
        password: 'guest-pass-phrase',
        confirm: 'guest-pass-phrase',
      }),
    });
    expect(created.headers.location).toBe('/admin/users?ok=created');
    const invite = app.nasboard.users.credentials('invite')?.user;
    expect(invite?.role).toBe('viewer');
    const inviteSession = cookieOf(await login('invite', 'guest-pass-phrase'));

    const reset = await as(admin, {
      method: 'POST',
      url: `/admin/users/${invite?.id}/password`,
      ...form({ password: 'brand-new-password', confirm: 'brand-new-password' }),
    });
    expect(reset.statusCode).toBe(303);
    expect((await as(inviteSession, { url: '/' })).statusCode).toBe(302); // sessions closed

    const self = app.nasboard.users.credentials('admin')?.user;
    const selfDelete = await as(admin, {
      method: 'POST',
      url: `/admin/users/${self?.id}/delete`,
      ...form({ confirm: 'yes' }),
    });
    expect(selfDelete.statusCode).toBe(400);

    const noConfirm = await as(admin, {
      method: 'POST',
      url: `/admin/users/${invite?.id}/delete`,
      ...form({}),
    });
    expect(noConfirm.body).toContain('confirmer');
    await as(admin, {
      method: 'POST',
      url: `/admin/users/${invite?.id}/delete`,
      ...form({ confirm: 'yes' }),
    });
    expect(app.nasboard.users.credentials('invite')).toBeUndefined();

    const page = await as(admin, { url: '/admin/journal' });
    expect(page.body).toContain('compte créé');
    expect(page.body).toContain('compte supprimé');
  });

  it('escapes user names everywhere', async () => {
    const admin = cookieOf(await login('admin', ADMIN_PW));
    const res = await as(admin, {
      method: 'POST',
      url: '/admin/users',
      ...form({
        username: '<b>x',
        role: 'viewer',
        password: 'long-enough-pass',
        confirm: 'long-enough-pass',
      }),
    });
    expect(res.statusCode).toBe(400); // refused by the name rule...
    // ...and escaped when echoed back in the form: no way out of the attribute.
    const failed = await login('"><script>alert(1)</script>', 'whatever-password');
    expect(failed.body).not.toContain('"><script>');
    expect(failed.body).toContain('&#34;><script>');
    const page = await as(admin, { url: '/admin/users' });
    expect(page.body).not.toContain('<script>alert(1)</script>');
  });

  it('changes its own password after checking the current one', async () => {
    const viewer = cookieOf(await login('lecteur', VIEWER_PW));
    const other = cookieOf(await login('lecteur', VIEWER_PW));
    const bad = await as(viewer, {
      method: 'POST',
      url: '/account/password',
      ...form({
        current: 'nope-nope-nope',
        password: 'next-password-1',
        confirm: 'next-password-1',
      }),
    });
    expect(bad.body).toContain('Mot de passe actuel incorrect');
    const ok = await as(viewer, {
      method: 'POST',
      url: '/account/password',
      ...form({ current: VIEWER_PW, password: 'next-password-1', confirm: 'next-password-1' }),
    });
    expect(ok.headers.location).toBe('/account?ok=1');
    expect((await as(viewer, { url: '/' })).statusCode).toBe(200); // this session survives
    expect((await as(other, { url: '/' })).statusCode).toBe(302); // the other one is closed
    expect((await login('lecteur', 'next-password-1')).statusCode).toBe(303);
  });

  it('refuses a disabled account and ends its sessions', async () => {
    const admin = cookieOf(await login('admin', ADMIN_PW));
    const viewer = cookieOf(await login('lecteur', VIEWER_PW));
    const id = app.nasboard.users.credentials('lecteur')?.user.id;
    await as(admin, { method: 'POST', url: `/admin/users/${id}/disable`, ...form({}) });
    expect((await as(viewer, { url: '/' })).statusCode).toBe(302);
    expect((await login('lecteur', VIEWER_PW)).statusCode).toBe(401);
  });
});
