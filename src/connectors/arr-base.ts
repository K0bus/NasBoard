import type { ApiKeyService } from '../config.js';
import { HttpClient, type Query } from './http.js';
import type {
  AddedMedia,
  HealthItem,
  HealthLevel,
  HistoryItem,
  MediaManager,
  QueueItem,
  ReferencedFile,
  ServiceStatus,
  UpcomingRelease,
} from './types.js';
import { worstHealth } from './types.js';

/** Shapes of the Radarr/Sonarr API v3 responses we rely on (subset). */
export interface ArrSystemStatus {
  appName: string;
  version: string;
}

interface ArrHealth {
  source: string;
  type: 'ok' | 'notice' | 'warning' | 'error';
  message: string;
}

interface ArrPage<T> {
  page: number;
  pageSize: number;
  totalRecords: number;
  records: T[];
}

interface ArrQueueRecord {
  id: number;
  title?: string;
  status?: string;
  trackedDownloadState?: string;
  trackedDownloadStatus?: string;
  errorMessage?: string;
  statusMessages?: { title?: string; messages?: string[] }[];
  size?: number;
  sizeleft?: number;
  downloadId?: string;
  outputPath?: string;
}

interface ArrHistoryRecord {
  id: number;
  date: string;
  eventType: string;
  sourceTitle?: string;
  downloadId?: string;
  movieId?: number;
  seriesId?: number;
}

interface ArrDownloadClient {
  name: string;
  enable?: boolean;
  fields?: { name: string; value?: unknown }[];
}

export interface ArrOptions {
  service: ApiKeyService;
  timeoutMs: number;
  mapPath: (remote: string) => string;
}

const HEALTH_LEVEL: Record<ArrHealth['type'], HealthLevel> = {
  ok: 'ok',
  notice: 'ok',
  warning: 'warning',
  error: 'error',
};

const QUEUE_PAGE_SIZE = 500;

function queueLevel(r: ArrQueueRecord): 'ok' | 'warning' | 'error' {
  const status = r.trackedDownloadStatus?.toLowerCase();
  return status === 'warning' || status === 'error' ? status : 'ok';
}

/** Reasons given by the *arr, without repeats (a season pack gives one per episode). */
function queueMessages(r: ArrQueueRecord): string[] {
  const all = [
    r.errorMessage ?? '',
    ...(r.statusMessages ?? []).flatMap((m) => (m.messages?.length ? m.messages : [m.title ?? ''])),
  ];
  return [...new Set(all.map((m) => m.trim()).filter(Boolean))];
}

export abstract class ArrClient implements MediaManager {
  abstract readonly id: 'radarr' | 'sonarr';
  abstract readonly name: string;
  protected readonly http: HttpClient;
  protected readonly mapPath: (remote: string) => string;

  constructor(serviceName: string, opts: ArrOptions) {
    this.http = new HttpClient({
      service: serviceName,
      baseUrl: opts.service.url,
      timeoutMs: opts.timeoutMs,
      headers: { 'X-Api-Key': opts.service.apiKey },
    });
    this.mapPath = opts.mapPath;
  }

  abstract listReferencedFiles(): Promise<ReferencedFile[]>;

  abstract recentlyAdded(since: Date): Promise<AddedMedia[]>;

  /** Imports only; `query` asks for the details each *arr leaves out by default. */
  protected async imports<T extends { date: string }>(since: Date, query: Query): Promise<T[]> {
    const records = await this.http.json<(T & { eventType: string })[]>('/api/v3/history/since', {
      query: { date: since.toISOString(), ...query },
    });
    return records.filter((r) => r.eventType === 'downloadFolderImported');
  }

  abstract upcoming(from: Date, to: Date): Promise<UpcomingRelease[]>;

  protected calendar<T>(from: Date, to: Date, query: Query = {}): Promise<T[]> {
    return this.http.json<T[]>('/api/v3/calendar', {
      query: { start: from.toISOString(), end: to.toISOString(), unmonitored: false, ...query },
    });
  }

  /** Library counters shown on the dashboard card (cheap endpoints only). */
  protected abstract libraryMetrics(): Promise<Record<string, number>>;

  protected abstract itemIdOf(record: ArrHistoryRecord): number | undefined;

  systemStatus(): Promise<ArrSystemStatus> {
    return this.http.json<ArrSystemStatus>('/api/v3/system/status');
  }

  async health(): Promise<HealthItem[]> {
    const items = await this.http.json<ArrHealth[]>('/api/v3/health');
    return items.map((h) => ({
      level: HEALTH_LEVEL[h.type] ?? 'unknown',
      source: h.source,
      message: h.message,
    }));
  }

  async queue(): Promise<QueueItem[]> {
    const out: QueueItem[] = [];
    for (let page = 1; ; page++) {
      const res = await this.http.json<ArrPage<ArrQueueRecord>>('/api/v3/queue', {
        query: {
          page,
          pageSize: QUEUE_PAGE_SIZE,
          // Each *arr only knows its own flag and ignores the other.
          includeUnknownMovieItems: true,
          includeUnknownSeriesItems: true,
        },
      });
      for (const r of res.records) {
        out.push({
          id: r.id,
          title: r.title ?? '',
          status: r.trackedDownloadState ?? r.status ?? 'unknown',
          size: r.size ?? 0,
          sizeLeft: r.sizeleft ?? 0,
          downloadId: r.downloadId,
          outputPath: r.outputPath ? this.mapPath(r.outputPath) : undefined,
          level: queueLevel(r),
          messages: queueMessages(r),
        });
      }
      if (res.records.length === 0 || page * res.pageSize >= res.totalRecords) return out;
    }
  }

  async downloadCategories(): Promise<string[]> {
    const clients = await this.http.json<ArrDownloadClient[]>('/api/v3/downloadclient');
    const out = new Set<string>();
    for (const c of clients) {
      if (c.enable === false) continue;
      for (const f of c.fields ?? []) {
        // movieCategory / tvCategory (+ *ImportedCategory when the client moves imports).
        if (/Category$/.test(f.name) && typeof f.value === 'string' && f.value.trim()) {
          out.add(f.value.trim());
        }
      }
    }
    return [...out];
  }

  async queueCount(): Promise<number> {
    const res = await this.http.json<ArrPage<unknown>>('/api/v3/queue', {
      query: { page: 1, pageSize: 1 },
    });
    return res.totalRecords;
  }

  async history(since: Date): Promise<HistoryItem[]> {
    const records = await this.http.json<ArrHistoryRecord[]>('/api/v3/history/since', {
      query: { date: since.toISOString() },
    });
    return records.map((r) => ({
      id: r.id,
      date: r.date,
      eventType: r.eventType,
      sourceTitle: r.sourceTitle ?? '',
      downloadId: r.downloadId,
      itemId: this.itemIdOf(r),
    }));
  }

  async status(): Promise<ServiceStatus> {
    const [system, health, queue, library] = await Promise.all([
      this.systemStatus(),
      this.health(),
      this.queueCount(),
      this.libraryMetrics(),
    ]);
    const problems = health.filter((h) => h.level !== 'ok');
    return {
      service: this.id,
      name: this.name,
      online: true,
      version: system.version,
      health: worstHealth(problems.map((h) => h.level)),
      messages: problems.map((h) => h.message),
      metrics: { ...library, queue },
      checkedAt: new Date().toISOString(),
    };
  }
}
