import { join } from 'node:path';
import formbody from '@fastify/formbody';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { type Notification, type NotifierSettings, sendNotification } from './alerts/notifier.js';
import { observe, orphanBytes } from './alerts/observe.js';
import { AlertService } from './alerts/service.js';
import { AppStore } from './apps/store.js';
import { AuditLog } from './auth/audit.js';
import { registerAuth } from './auth/plugin.js';
import { SessionStore } from './auth/sessions.js';
import { UserStore } from './auth/users.js';
import type { Config } from './config.js';
import type { AddedMedia, UpcomingRelease } from './connectors/types.js';
import { DbBackup } from './db/backup.js';
import type { Db } from './db/index.js';
import { DeletionService } from './deletions/service.js';
import { FileRemover } from './deletions/trash.js';
import { HistoryStore } from './history/store.js';
import { FileIndex } from './index/file-index.js';
import { ScanQueue } from './index/scan-queue.js';
import { diskUsage } from './lib/disk.js';
import { KeepStore } from './orphans/keeps.js';
import { OrphanService } from './orphans/service.js';
import { registerRoutes } from './routes/index.js';
import { ActivityCache } from './services/activity-cache.js';
import { ContainersCache } from './services/containers-cache.js';
import { KumaCache } from './services/kuma-cache.js';
import { LibraryCache } from './services/library-cache.js';
import { type MediaFeed, recentFeed, upcomingFeed } from './services/media-feed.js';
import { createRegistry, type Registry } from './services/registry.js';
import { StatusPoller } from './services/status-poller.js';
import { loadMasterKey } from './settings/crypto.js';
import { importLegacyEnv } from './settings/import-env.js';
import { SettingsStore } from './settings/store.js';
import { collectSummary } from './summary/collect.js';
import { SummaryService } from './summary/service.js';

export interface AppDeps {
  config: Config;
  db: Db;
  /**
   * Environment for the master key (NASBOARD_SECRET_KEY) and the one-time import of the
   * settings that used to be variables. Defaults to an empty environment (tests).
   */
  env?: NodeJS.ProcessEnv;
  /** Overrides the connectors built from config (tests). */
  registry?: Registry;
  /** Start background polling and scheduled scans (disabled in tests). */
  startPolling?: boolean;
  /** Tests: how long deletions wait for the torrent client to remove data. */
  deletionSettleMs?: number;
}

export interface AppContext {
  config: Config;
  db: Db;
  settings: SettingsStore;
  registry: Registry;
  poller: StatusPoller;
  fileIndex: FileIndex;
  scanQueue: ScanQueue;
  orphans: OrphanService;
  keeps: KeepStore;
  users: UserStore;
  sessions: SessionStore;
  audit: AuditLog;
  apps: AppStore;
  kumaCache: KumaCache;
  containersCache: ContainersCache;
  activityCache: ActivityCache;
  libraryCache: LibraryCache;
  upcoming: MediaFeed<UpcomingRelease>;
  recent: MediaFeed<AddedMedia>;
  remover: FileRemover;
  deletions: DeletionService;
  backups: DbBackup;
  history: HistoryStore;
  alerts: AlertService;
  summary: SummaryService;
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
    trustProxy: config.trustProxy,
  });

  const env = deps.env ?? {};
  const masterKey = loadMasterKey(env, config.dbPath);
  if (masterKey.source === 'generated') app.log.info('secret key generated next to the database');
  const settings = new SettingsStore(db, masterKey.key, app.log);
  importLegacyEnv(settings, env, app.log);
  const initial = settings.get();

  // Tests may inject fixed connectors; otherwise the registry follows the connector settings.
  const fixedRegistry = deps.registry !== undefined;
  const registry = deps.registry ?? createRegistry(initial);
  const schedule = () => {
    const g = settings.get().general;
    return registry.all.map((source) => ({
      source,
      intervalMs:
        (source === registry.torrentClient ? g.torrentPollSeconds : g.statusPollSeconds) * 1000,
    }));
  };
  const poller = new StatusPoller(db, schedule(), app.log);
  const fileIndex = new FileIndex(
    db,
    {
      dataRoot: config.dataRoot,
      mediaDirs: initial.scan.mediaDirs,
      torrentDirs: initial.scan.torrentDirs,
    },
    app.log,
  );
  const scanQueue = new ScanQueue(
    fileIndex,
    { intervalMinutes: initial.scan.intervalMinutes },
    app.log,
  );
  const keeps = new KeepStore(db);
  const orphans = new OrphanService(db, registry, fileIndex, app.log, () => {
    const s = settings.get();
    return {
      keeps: keeps.list(),
      keepTag: s.orphans.keepTag || undefined,
      seedRules: s.seedRules,
    };
  });
  // The report follows the index: recompute after every successful scan (requests are merged).
  scanQueue.onScanFinished((r) => void orphans.request(`scan:${r.kind}`));
  const users = new UserStore(db);
  // Mutated in place when the settings change: the store reads it on every request.
  const sessionOptions = { ...initial.session };
  const sessions = new SessionStore(db, users, sessionOptions);
  const audit = new AuditLog(db);
  const remover = new FileRemover(
    fileIndex.dataRoot,
    [...fileIndex.rootsOf('media'), ...fileIndex.rootsOf('torrents')],
    initial.retention.trashDays,
  );
  const deletions = new DeletionService(db, {
    index: fileIndex,
    scanQueue,
    orphans,
    torrentClient: () => registry.torrentClient,
    remover,
    audit,
    log: app.log,
    dataSettleMs: deps.deletionSettleMs,
  });
  const backupOptions = {
    dir: config.backupDir,
    keepDays: config.dbPath === ':memory:' ? 0 : initial.retention.backupKeepDays,
  };
  const sources: Omit<AppContext, 'alerts' | 'summary'> = {
    config,
    db,
    settings,
    registry,
    poller,
    fileIndex,
    scanQueue,
    orphans,
    keeps,
    users,
    sessions,
    audit,
    apps: new AppStore(db),
    kumaCache: new KumaCache(() => registry.kuma),
    containersCache: new ContainersCache(() => registry.arcane),
    activityCache: new ActivityCache(registry),
    libraryCache: new LibraryCache(registry),
    upcoming: upcomingFeed(registry),
    recent: recentFeed(registry),
    remover,
    deletions,
    backups: new DbBackup(db, backupOptions, app.log),
    history: new HistoryStore(db, {
      disk: () => diskUsage(config.dataRoot),
      orphanBytes: () => orphanBytes({ orphans }),
    }),
  };
  const notify = (to: NotifierSettings, n: Notification) =>
    sendNotification(to, n, settings.get().general.httpTimeoutMs);
  const alerts = new AlertService(db, {
    rules: () => settings.get().alerts,
    notifier: () => settings.get().notifier,
    observe: (rules) => observe(sources, rules),
    send: notify,
    log: app.log,
  });
  const summary = new SummaryService(db, {
    enabled: () => settings.get().alerts.weekly,
    notifier: () => settings.get().notifier,
    collect: () => collectSummary({ ...sources, alerts }),
    send: notify,
    log: app.log,
  });
  const ctx: AppContext = { ...sources, alerts, summary };
  app.decorate('nasboard', ctx);

  await app.register(formbody);
  await registerAuth(app, { users, sessions, audit });
  await app.register(fastifyStatic, {
    root: join(import.meta.dirname, '..', 'public'),
    prefix: '/static/',
    maxAge: '1h',
  });
  registerRoutes(app, ctx);

  sessions.purgeExpired();
  const purge = setInterval(() => sessions.purgeExpired(), 3_600_000);
  purge.unref();

  const purgeTrash = async () => {
    if (remover.trashDays === 0 || !(await remover.writable())) return;
    try {
      const purged = await remover.purgeExpired();
      if (purged.length > 0) {
        app.log.info({ batches: purged }, 'trash purged');
        audit.record('trash.purge', { username: 'system', detail: purged.join(', ') });
      }
    } catch (err) {
      app.log.error({ err: (err as Error).message }, 'trash purge failed');
    }
  };
  let trashTimer: NodeJS.Timeout | undefined;

  const backupIfDue = async () => {
    try {
      await ctx.backups.runIfDue();
    } catch (err) {
      app.log.error({ err: (err as Error).message }, 'database backup failed');
    }
  };
  let backupTimer: NodeJS.Timeout | undefined;

  const sampleHistory = async () => {
    try {
      await ctx.history.sample();
    } catch (err) {
      app.log.error({ err: (err as Error).message }, 'history sample failed');
    }
  };
  let historyTimer: NodeJS.Timeout | undefined;

  const evaluateAlerts = async () => {
    try {
      await alerts.evaluate();
    } catch (err) {
      app.log.error({ err: (err as Error).message }, 'alert evaluation failed');
    }
    try {
      await summary.runIfDue();
    } catch (err) {
      app.log.error({ err: (err as Error).message }, 'weekly summary failed');
    }
  };
  let alertTimer: NodeJS.Timeout | undefined;

  if (deps.startPolling !== false) {
    app.addHook('onReady', async () => {
      void purgeTrash();
      trashTimer = setInterval(() => void purgeTrash(), 6 * 3_600_000);
      trashTimer.unref();
      // Checked hourly (also when disabled: it may be enabled later from /admin).
      void backupIfDue();
      backupTimer = setInterval(() => void backupIfDue(), 3_600_000);
      backupTimer.unref();
      // Refreshes the row of the current hour; the first one waits for the startup scan.
      historyTimer = setInterval(() => void sampleHistory(), 10 * 60_000);
      historyTimer.unref();
      // First run after a minute: the services have been checked once by then.
      alertTimer = setInterval(() => void evaluateAlerts(), 60_000);
      alertTimer.unref();
      poller.start();
      scanQueue.start();
      // Without a startup scan, compute once from the existing index.
      void scanQueue.idle().then(() => {
        if (!scanQueue.status().running) void orphans.request('startup');
        void orphans.idle().then(sampleHistory);
      });
    });
  }
  app.addHook('onClose', async () => {
    clearInterval(purge);
    clearInterval(trashTimer);
    clearInterval(backupTimer);
    clearInterval(historyTimer);
    clearInterval(alertTimer);
    await deletions.idle(); // never stop in the middle of a deletion
    poller.stop();
    scanQueue.stop();
    await scanQueue.idle(); // never close the database under a running scan
    await orphans.idle();
    await alerts.idle();
    await summary.idle();
    await ctx.history.idle();
    await ctx.backups.idle(); // a backup reads the database until it is done
    db.close();
  });
  settings.onChange((kind) => {
    const s = settings.get();
    switch (kind) {
      case 'connectors':
      case 'general':
        if (!fixedRegistry) {
          Object.assign(registry, createRegistry(s));
          app.log.info('connectors rebuilt from the settings');
        }
        ctx.activityCache.clear();
        ctx.libraryCache.clear();
        ctx.upcoming.clear();
        ctx.recent.clear();
        poller.reschedule(schedule());
        void orphans.request('settings');
        break;
      case 'scan': {
        const moved = fileIndex.setDirs(s.scan.mediaDirs, s.scan.torrentDirs);
        remover.setAllowedRoots([...fileIndex.rootsOf('media'), ...fileIndex.rootsOf('torrents')]);
        scanQueue.setIntervalMinutes(s.scan.intervalMinutes);
        // The areas changed: reclassify every file (a full scan rewrites the area column).
        if (moved) void scanQueue.requestFull('settings');
        break;
      }
      case 'session':
        Object.assign(sessionOptions, s.session);
        break;
      case 'retention':
        remover.trashDays = s.retention.trashDays;
        if (config.dbPath !== ':memory:') backupOptions.keepDays = s.retention.backupKeepDays;
        break;
      case 'notifier':
        alerts.resetDelivery();
        break;
      // orphans, alerts, seedRules, webhook and metrics are read on every access.
    }
  });
  return app;
}
