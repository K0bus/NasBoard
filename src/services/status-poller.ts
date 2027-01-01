import type { FastifyBaseLogger } from 'fastify';
import { offlineStatus, type ServiceStatus, type StatusSource } from '../connectors/types.js';
import type { Db } from '../db/index.js';

interface Scheduled {
  source: StatusSource;
  intervalMs: number;
}

/**
 * Polls each connector on its own interval and keeps the latest status in memory and in SQLite,
 * so the dashboard never waits on a slow service and survives restarts with the last known state.
 */
export class StatusPoller {
  private readonly cache = new Map<string, ServiceStatus>();
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly inFlight = new Map<string, StatusSource>();
  private started = false;

  constructor(
    private readonly db: Db,
    private scheduled: Scheduled[],
    private readonly log: FastifyBaseLogger,
  ) {
    const rows = db.prepare('SELECT payload FROM service_status').all();
    for (const row of rows) {
      const status = JSON.parse(String(row.payload)) as ServiceStatus;
      if (scheduled.some((s) => s.source.id === status.service))
        this.cache.set(status.service, status);
    }
  }

  start(): void {
    this.started = true;
    for (const s of this.scheduled) {
      void this.refresh(s.source);
      const timer = setInterval(() => void this.refresh(s.source), s.intervalMs);
      timer.unref();
      this.timers.push(timer);
    }
  }

  stop(): void {
    this.started = false;
    for (const t of this.timers) clearInterval(t);
    this.timers.length = 0;
  }

  /** New connectors or intervals (settings changed): statuses of removed services are dropped. */
  reschedule(scheduled: Scheduled[]): void {
    const running = this.started;
    this.stop();
    this.inFlight.clear(); // a check still running on an old connector must not block the new one
    this.scheduled = scheduled;
    const ids = new Set<string>(scheduled.map((s) => s.source.id));
    for (const id of this.cache.keys()) if (!ids.has(id)) this.cache.delete(id);
    // A connector whose address or key changed must not keep showing its previous state.
    for (const s of scheduled) this.cache.delete(s.source.id);
    if (running) this.start();
  }

  async refresh(source: StatusSource): Promise<ServiceStatus> {
    if (this.inFlight.has(source.id))
      return this.cache.get(source.id) ?? offlineStatus(source, 'pending');
    this.inFlight.set(source.id, source);
    let status: ServiceStatus;
    try {
      status = await source.status();
    } catch (err) {
      status = offlineStatus(source, err);
      this.log.warn({ service: source.id, err: status.error }, 'status check failed');
    } finally {
      if (this.inFlight.get(source.id) === source) this.inFlight.delete(source.id);
    }
    // The connector was replaced meanwhile: its answer no longer describes the current one.
    if (this.scheduled.some((s) => s.source.id === source.id && s.source !== source)) return status;
    this.cache.set(source.id, status);
    this.db
      .prepare(
        `INSERT INTO service_status (service, payload, checked_at) VALUES (?, ?, ?)
         ON CONFLICT(service) DO UPDATE SET payload = excluded.payload, checked_at = excluded.checked_at`,
      )
      .run(status.service, JSON.stringify(status), status.checkedAt);
    return status;
  }

  /** Latest statuses, in the configured order; services never checked yet are omitted. */
  snapshot(): ServiceStatus[] {
    return this.scheduled
      .map((s) => this.cache.get(s.source.id))
      .filter((s): s is ServiceStatus => s !== undefined);
  }

  pending(): StatusSource[] {
    return this.scheduled.map((s) => s.source).filter((s) => !this.cache.has(s.id));
  }
}
