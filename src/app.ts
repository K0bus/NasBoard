import { join } from 'node:path';
import formbody from '@fastify/formbody';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { AppStore } from './apps/store.js';
import { AuditLog } from './auth/audit.js';
import { registerAuth } from './auth/plugin.js';
import { SessionStore } from './auth/sessions.js';
import { UserStore } from './auth/users.js';
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import { FileIndex } from './index/file-index.js';
import { ScanQueue } from './index/scan-queue.js';
import { OrphanService } from './orphans/service.js';
import { registerRoutes } from './routes/index.js';
import { KumaCache } from './services/kuma-cache.js';
import { createRegistry, type Registry } from './services/registry.js';
import { StatusPoller } from './services/status-poller.js';

export interface AppDeps {
  config: Config;
  db: Db;
  /** Overrides the connectors built from config (tests). */
  registry?: Registry;
  /** Start background polling and scheduled scans (disabled in tests). */
  startPolling?: boolean;
}

export interface AppContext {
  config: Config;
  db: Db;
  registry: Registry;
  poller: StatusPoller;
  fileIndex: FileIndex;
  scanQueue: ScanQueue;
  orphans: OrphanService;
  users: UserStore;
  sessions: SessionStore;
  audit: AuditLog;
  apps: AppStore;
  kumaCache: KumaCache;
}

declare module 'fastify' {
  interface FastifyInstance {
    nasboard: AppContext;
  }
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db } = deps;
  const app = Fastify({
    logger: {
      level: config.logLevel,
      // Never log credentials that could appear in headers.
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-api-key"]',
        'req.headers["x-nasboard-token"]',
      ],
      serializers: {
        // Webhook URLs carry ?token=...: keep it out of the logs.
        req: (req) => ({
          method: req.method,
          url: req.url.replace(/([?&]token=)[^&]*/g, '$1***'),
          remoteAddress: req.ip,
        }),
      },
    },
    trustProxy: true,
  });

  const registry = deps.registry ?? createRegistry(config);
  const poller = new StatusPoller(
    db,
    registry.all.map((source) => ({
      source,
      intervalMs:
        (source.id === 'qbittorrent' ? config.torrentPollSeconds : config.statusPollSeconds) * 1000,
    })),
    app.log,
  );
  const fileIndex = new FileIndex(
    db,
    {
      dataRoot: config.dataRoot,
      mediaDirs: config.scan.mediaDirs,
      torrentDirs: config.scan.torrentDirs,
    },
    app.log,
  );
  const scanQueue = new ScanQueue(
    fileIndex,
    { intervalMinutes: config.scan.intervalMinutes },
    app.log,
  );
  const orphans = new OrphanService(db, registry, fileIndex, app.log);
  // The report follows the index: recompute after every successful scan (requests are merged).
  scanQueue.onScanFinished((r) => void orphans.request(`scan:${r.kind}`));
  const users = new UserStore(db);
  const sessions = new SessionStore(db, users, config.session);
  const audit = new AuditLog(db);
  const ctx: AppContext = {
    config,
    db,
    registry,
    poller,
    fileIndex,
    scanQueue,
    orphans,
    users,
    sessions,
    audit,
    apps: new AppStore(db),
    kumaCache: new KumaCache(registry.kuma),
  };
  app.decorate('nasboard', ctx);

  await app.register(formbody);
  await registerAuth(app, { users, sessions, audit, ttlDays: config.session.ttlDays });
  await app.register(fastifyStatic, {
    root: join(import.meta.dirname, '..', 'public'),
    prefix: '/static/',
    maxAge: '1h',
  });
  registerRoutes(app, ctx);

  sessions.purgeExpired();
  const purge = setInterval(() => sessions.purgeExpired(), 3_600_000);
  purge.unref();

  if (deps.startPolling !== false) {
    app.addHook('onReady', async () => {
      poller.start();
      scanQueue.start();
      // Without a startup scan, compute once from the existing index.
      void scanQueue.idle().then(() => {
        if (!scanQueue.status().running) void orphans.request('startup');
      });
    });
  }
  app.addHook('onClose', async () => {
    clearInterval(purge);
    poller.stop();
    scanQueue.stop();
    await scanQueue.idle(); // never close the database under a running scan
    await orphans.idle();
    db.close();
  });
  return app;
}
