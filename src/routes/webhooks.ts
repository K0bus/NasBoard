import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import { type ArrWebhookPayload, planArrWebhook } from '../index/arr-webhook.js';

function tokenOf(req: FastifyRequest): string | undefined {
  const header = req.headers['x-nasboard-token'];
  if (typeof header === 'string') return header;
  const query = (req.query as Record<string, unknown>).token;
  return typeof query === 'string' ? query : undefined;
}

function sameSecret(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Radarr / Sonarr "Connect > Webhook" (method POST): each file event triggers a targeted
 * rescan of the item folder, and of the torrent content when the payload has a downloadId.
 * URL: http://nasboard:3000/webhooks/radarr?token=<token set in /admin> (same for sonarr).
 */
export function registerWebhookRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post<{ Params: { service: string }; Body: ArrWebhookPayload }>(
    '/webhooks/:service',
    { bodyLimit: 1024 * 1024 },
    async (req, reply) => {
      const { service } = req.params;
      if (service !== 'radarr' && service !== 'sonarr') return reply.code(404).send();
      const expected = ctx.settings.get().webhookToken;
      if (!expected)
        return reply.code(503).send({ error: 'webhooks disabled (no token set in /admin)' });
      const given = tokenOf(req);
      if (!given || !sameSecret(given, expected))
        return reply.code(401).send({ error: 'bad token' });

      const plan = planArrWebhook(req.body ?? {}, ctx.registry.mapPath);
      if (!plan) return reply.code(200).send({ status: 'ignored', eventType: req.body?.eventType });

      req.log.info(
        { service, eventType: plan.eventType, title: plan.title, paths: plan.paths.length },
        'webhook received',
      );
      void scheduleRescan(ctx, plan.paths, plan.downloadId, `${service}:${plan.eventType}`, req);
      return reply.code(202).send({ status: 'queued', paths: plan.paths.length });
    },
  );
}

async function scheduleRescan(
  ctx: AppContext,
  paths: string[],
  downloadId: string | undefined,
  reason: string,
  req: FastifyRequest,
): Promise<void> {
  const all = [...paths];
  const torrents = ctx.registry.torrentClient;
  if (downloadId && torrents) {
    try {
      const hash = downloadId.toLowerCase();
      const t = (await torrents.listTorrents()).find((x) => x.hash.toLowerCase() === hash);
      if (t) all.push(t.contentPath);
    } catch (err) {
      req.log.warn({ err: (err as Error).message }, 'torrent lookup for webhook failed');
    }
  }
  if (all.length > 0) await ctx.scanQueue.requestPaths(all, reason);
}
