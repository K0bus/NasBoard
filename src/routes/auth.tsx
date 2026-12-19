import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import { hashPassword, PASSWORD_MAX, verifyPassword } from '../auth/password.js';
import {
  clearSessionCookie,
  requireAdmin,
  SESSION_COOKIE,
  safeNext,
  setSessionCookie,
} from '../auth/plugin.js';
import { LoginThrottle } from '../auth/throttle.js';
import { AccountError, type Role, type User } from '../auth/users.js';
import { AccountPage, LoginPage, UsersPage } from '../views/auth.js';

type Form = Record<string, string | undefined>;

const html = (reply: FastifyReply, code: number, body: Promise<string> | string) =>
  reply.code(code).type('text/html; charset=utf-8').send(body);

const str = (v: unknown, max = PASSWORD_MAX) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Login, logout, own password, and (admin) account management. */
export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  const throttle = new LoginThrottle();
  // Verifying against a throwaway hash keeps the response time of unknown usernames identical.
  const dummyHash = hashPassword(`unknown-${Date.now()}`);

  app.get<{ Querystring: { next?: string } }>('/login', async (req, reply) => {
    if (req.user) return reply.redirect(safeNext(req.query.next));
    return html(
      reply,
      200,
      <LoginPage next={safeNext(req.query.next)} noAccount={ctx.users.count() === 0} />,
    );
  });

  app.post<{ Body: Form }>('/login', async (req, reply) => {
    const username = str(req.body?.username, 64).trim();
    const password = str(req.body?.password);
    const next = safeNext(req.body?.next);
    const keys = [`ip:${req.ip}`, `user:${username.toLowerCase()}`];
    const page = (code: number, error: string) =>
      html(
        reply,
        code,
        <LoginPage next={next} error={error} username={username} noAccount={false} />,
      );

    const wait = throttle.retryAfter(keys);
    if (wait > 0) {
      reply.header('Retry-After', String(Math.ceil(wait / 1000)));
      return page(429, `Trop de tentatives. Réessayez dans ${Math.ceil(wait / 1000)} s.`);
    }
    const found = ctx.users.credentials(username);
    const valid = await verifyPassword(password, found?.hash ?? (await dummyHash));
    if (!found || !valid || found.user.disabled) {
      throttle.fail(keys);
      ctx.audit.record('login.failed', { username: username || undefined, ip: req.ip });
      req.log.warn({ username, ip: req.ip }, 'login failed');
      return page(401, 'Identifiants invalides.');
    }
    throttle.succeed(keys);
    const token = ctx.sessions.create(found.user.id, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
    setSessionCookie(reply, req, token, ctx.settings.get().session.ttlDays);
    ctx.users.touchLogin(found.user.id);
    ctx.audit.record('login', { username: found.user.username, ip: req.ip });
    return reply.redirect(next, 303);
  });

  app.post('/logout', async (req, reply) => {
    ctx.sessions.destroy(req.cookies[SESSION_COOKIE]);
    if (req.user) ctx.audit.record('logout', { username: req.user.username, ip: req.ip });
    clearSessionCookie(reply);
    return reply.redirect('/login', 303);
  });

  // --- own account -----------------------------------------------------------------------------

  app.get<{ Querystring: { ok?: string } }>('/account', async (req, reply) => {
    const user = req.user as User;
    return html(
      reply,
      200,
      <AccountPage user={user} ok={req.query.ok ? 'Mot de passe modifié.' : undefined} />,
    );
  });

  app.post<{ Body: Form }>('/account/password', async (req, reply) => {
    const user = req.user as User;
    const fail = (error: string) => html(reply, 400, <AccountPage user={user} error={error} />);
    const current = str(req.body?.current);
    const password = str(req.body?.password);
    const creds = ctx.users.credentials(user.username);
    if (!creds || !(await verifyPassword(current, creds.hash))) {
      return fail('Mot de passe actuel incorrect.');
    }
    if (password !== str(req.body?.confirm)) return fail('La confirmation ne correspond pas.');
    try {
      await ctx.users.setPassword(user.id, password);
    } catch (err) {
      if (err instanceof AccountError) return fail(err.message);
      throw err;
    }
    ctx.sessions.destroyForUser(user.id, req.cookies[SESSION_COOKIE]);
    ctx.audit.record('password.change', { username: user.username, ip: req.ip });
    return reply.redirect('/account?ok=1', 303);
  });

  // --- account management (admin) ------------------------------------------------------------

  const OK_MESSAGES: Record<string, string> = {
    created: 'Compte créé.',
    role: 'Rôle modifié.',
    password: 'Mot de passe réinitialisé ; ses sessions ont été fermées.',
    disable: 'Compte désactivé ; ses sessions ont été fermées.',
    enable: 'Compte réactivé.',
    delete: 'Compte supprimé.',
  };

  const usersPage = (
    req: FastifyRequest,
    reply: FastifyReply,
    code: number,
    extra: { error?: string; ok?: string },
  ) => html(reply, code, <UsersPage user={req.user as User} users={ctx.users.list()} {...extra} />);

  app.get('/users', { preHandler: requireAdmin }, async (_req, reply) =>
    reply.redirect('/admin/users', 301),
  );

  app.get<{ Querystring: { ok?: string } }>(
    '/admin/users',
    { preHandler: requireAdmin },
    async (req, reply) => usersPage(req, reply, 200, { ok: OK_MESSAGES[req.query.ok ?? ''] }),
  );

  app.post<{ Body: Form }>('/admin/users', { preHandler: requireAdmin }, async (req, reply) => {
    const admin = req.user as User;
    const role: Role = req.body?.role === 'admin' ? 'admin' : 'viewer';
    const password = str(req.body?.password);
    if (password !== str(req.body?.confirm)) {
      return usersPage(req, reply, 400, { error: 'La confirmation ne correspond pas.' });
    }
    try {
      const created = await ctx.users.create(str(req.body?.username, 64), password, role);
      ctx.audit.record('user.create', {
        username: admin.username,
        detail: `${created.username} (${role})`,
        ip: req.ip,
      });
    } catch (err) {
      if (err instanceof AccountError) return usersPage(req, reply, 400, { error: err.message });
      throw err;
    }
    return reply.redirect('/admin/users?ok=created', 303);
  });

  app.post<{ Params: { id: string; action: string }; Body: Form }>(
    '/admin/users/:id/:action',
    { preHandler: requireAdmin },
    async (req, reply) => {
      const admin = req.user as User;
      const target = ctx.users.get(Number(req.params.id));
      const { action } = req.params;
      if (!target || !['role', 'password', 'disable', 'enable', 'delete'].includes(action)) {
        return reply.code(404).send({ error: 'not found' });
      }
      if (target.id === admin.id) {
        // Avoids locking oneself out; one's own password goes through /account.
        return usersPage(req, reply, 400, {
          error: 'Utilisez « Mon compte » pour votre propre compte.',
        });
      }
      try {
        switch (action) {
          case 'role':
            ctx.users.setRole(target.id, req.body?.role === 'admin' ? 'admin' : 'viewer');
            break;
          case 'password': {
            const password = str(req.body?.password);
            if (password !== str(req.body?.confirm)) {
              throw new AccountError('La confirmation ne correspond pas.');
            }
            await ctx.users.setPassword(target.id, password);
            ctx.sessions.destroyForUser(target.id);
            break;
          }
          case 'disable':
            ctx.users.setDisabled(target.id, true);
            ctx.sessions.destroyForUser(target.id);
            break;
          case 'enable':
            ctx.users.setDisabled(target.id, false);
            break;
          case 'delete':
            if (req.body?.confirm !== 'yes') throw new AccountError('Cochez « confirmer ».');
            ctx.users.delete(target.id);
            break;
        }
      } catch (err) {
        if (err instanceof AccountError) return usersPage(req, reply, 400, { error: err.message });
        throw err;
      }
      const detail =
        action === 'role'
          ? `${target.username} → ${req.body?.role === 'admin' ? 'admin' : 'viewer'}`
          : target.username;
      ctx.audit.record(`user.${action}`, { username: admin.username, detail, ip: req.ip });
      return reply.redirect(`/admin/users?ok=${action}`, 303);
    },
  );
}
