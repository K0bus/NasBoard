import { join } from 'node:path';
import formbody from '@fastify/formbody';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import { registerRoutes } from './routes/index.js';
import { createRegistry, type Registry } from './services/registry.js';
import { StatusPoller } from './services/status-poller.js';

export interface AppDeps {
  config: Config;
  db: Db;
  /** Overrides the connectors built from config (tests). */
  registry?: Registry;
  /** Start background polling (disabled in tests). */
  startPolling?: boolean;
}

export interface AppContext {
  config: Config;
  db: Db;
  registry: Registry;
  poller: StatusPoller;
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
      redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]'],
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
  const ctx: AppContext = { config, db, registry, poller };
  app.decorate('nasboard', ctx);

  await app.register(formbody);
  await app.register(fastifyStatic, {
    root: join(import.meta.dirname, '..', 'public'),
    prefix: '/static/',
    maxAge: '1h',
  });
  registerRoutes(app, ctx);

  if (deps.startPolling !== false) {
    app.addHook('onReady', async () => poller.start());
  }
  app.addHook('onClose', async () => {
    poller.stop();
    db.close();
  });
  return app;
}
