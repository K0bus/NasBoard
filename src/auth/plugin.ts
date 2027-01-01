import cookie from '@fastify/cookie';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuditLog } from './audit.js';
import type { SessionStore } from './sessions.js';
import type { User, UserStore } from './users.js';

export const SESSION_COOKIE = 'nasboard_session';

/** Reachable without a session. Webhooks and metrics carry their own token. */
const PUBLIC_PREFIXES = ['/static/', '/webhooks/'];
const PUBLIC_PATHS = new Set(['/healthz', '/login', '/metrics']);

declare module 'fastify' {
  interface FastifyRequest {
    user?: User;
  }
}

export interface AuthDeps {
  users: UserStore;
  sessions: SessionStore;
  audit: AuditLog;
}

const pathOf = (url: string) => url.split('?')[0] ?? url;
const isPublic = (path: string) =>
  PUBLIC_PATHS.has(path) || PUBLIC_PREFIXES.some((p) => path.startsWith(p));

/**
 * Cross-site request forgery: a state-changing request must come from a page of this site.
 * Browsers send Origin on every POST; the session cookie is also SameSite=Lax.
 */
function sameOrigin(req: FastifyRequest): boolean {
  const source = req.headers.origin ?? req.headers.referer;
  if (!source) return false;
  try {
    return new URL(source).host === req.host;
  } catch {
    return false;
  }
}

export function setSessionCookie(
  reply: FastifyReply,
  req: FastifyRequest,
  token: string,
  ttlDays: number,
) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: req.protocol === 'https',
    maxAge: Math.round(ttlDays * 86_400),
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

export async function registerAuth(app: FastifyInstance, deps: AuthDeps): Promise<void> {
  await app.register(cookie);
  app.decorateRequest('user', undefined);

  app.addHook('onRequest', async (req, reply) => {
    const path = pathOf(req.url);
    const mutating = req.method !== 'GET' && req.method !== 'HEAD';
    if (mutating && !path.startsWith('/webhooks/') && !sameOrigin(req)) {
      return reply.code(403).send({ error: 'cross-origin request refused' });
    }
    req.user = deps.sessions.resolve(req.cookies[SESSION_COOKIE]);
    if (req.user || isPublic(path)) return;

    if (req.headers['hx-request']) {
      // htmx follows HX-Redirect with a full page load.
      return reply.code(401).header('HX-Redirect', '/login').send();
    }
    if (path.startsWith('/api/') || mutating) {
      return reply.code(401).send({ error: 'authentication required' });
    }
    const next = path === '/' ? '' : `?next=${encodeURIComponent(req.url)}`;
    return reply.redirect(`/login${next}`);
  });

  // Defence in depth for every response.
  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'",
    );
  });
}

/** preHandler for admin-only routes. */
export async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (req.user?.role !== 'admin') {
    return reply.code(403).send({ error: 'admin role required' });
  }
}

/** Only same-site paths, never "//host" or "/\\host". */
export function safeNext(next: unknown): string {
  return typeof next === 'string' && /^\/(?![/\\])/.test(next) ? next : '/';
}
