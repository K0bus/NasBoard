import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { diskUsage } from '../lib/disk.js';
import { sameSecret } from '../lib/secret.js';
import { type Gauge, renderGauges } from '../metrics/prometheus.js';

/** Only what NasBoard already knows: a scrape never calls a service. No title, no user name. */
async function collect(ctx: AppContext): Promise<Gauge[]> {
  const statuses = ctx.poller.snapshot();
  const disk = await diskUsage(ctx.config.dataRoot).catch(() => undefined);
  const s = ctx.orphans.latest().report?.summary;
  const scan = ctx.fileIndex.stats().lastFullScan;
  return [
    {
      name: 'nasboard_service_up',
      help: 'Whether the service answered its last check.',
      samples: statuses.map((x) => ({ labels: { service: x.service }, value: x.online ? 1 : 0 })),
    },
    {
      name: 'nasboard_service_metric',
      help: 'Counters shown on the services page (sizes in bytes, speeds in bytes per second).',
      samples: statuses
        .filter((x) => x.online)
        .flatMap((x) =>
          Object.entries(x.metrics).map(([metric, value]) => ({
            labels: { service: x.service, metric },
            value: typeof value === 'number' ? value : undefined,
          })),
        ),
    },
    {
      name: 'nasboard_disk_bytes',
      help: 'Volume of DATA_ROOT.',
      samples: (['total', 'used', 'free'] as const).map((state) => ({
        labels: { state },
        value: disk?.[state],
      })),
    },
    {
      name: 'nasboard_orphans',
      help: 'Orphans of the last successful computation.',
      samples: [
        { labels: { kind: 'torrent' }, value: s?.torrentOrphans },
        { labels: { kind: 'media' }, value: s?.mediaOrphans },
        { labels: { kind: 'stray' }, value: s?.strayFiles },
      ],
    },
    {
      name: 'nasboard_orphans_bytes',
      help: 'Space deleting them would free.',
      samples: [
        { labels: { kind: 'torrent' }, value: s?.torrentFreeableBytes },
        { labels: { kind: 'media' }, value: s?.mediaOrphanBytes },
        { labels: { kind: 'stray' }, value: s?.strayBytes },
      ],
    },
    {
      name: 'nasboard_last_scan_success',
      help: 'Whether the last full scan succeeded.',
      samples: [{ value: scan ? (scan.error ? 0 : 1) : undefined }],
    },
    {
      name: 'nasboard_alerts_active',
      help: 'Open alerts.',
      samples: [{ value: ctx.alerts.active().length }],
    },
  ];
}

/** Prometheus endpoint, with its own token: `Authorization: Bearer <token>`. */
export function registerMetricsRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/metrics', { logLevel: 'warn' }, async (req, reply) => {
    const expected = ctx.settings.get().metricsToken;
    if (!expected) return reply.code(503).send({ error: 'metrics disabled (no token in /admin)' });
    const given = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!given || !sameSecret(given, expected))
      return reply.code(401).header('WWW-Authenticate', 'Bearer').send({ error: 'bad token' });
    return reply
      .type('text/plain; version=0.0.4; charset=utf-8')
      .send(renderGauges(await collect(ctx)));
  });
}
