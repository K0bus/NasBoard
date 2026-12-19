import { HttpClient } from './http.js';
import type { HealthLevel, ServiceStatus, StatusSource } from './types.js';

/** Uptime Kuma 1.23 public status page API (no authentication). */
interface KumaStatusPage {
  config: { slug: string; title: string };
  publicGroupList: { id: number; name: string; monitorList: { id: number; name: string }[] }[];
}

interface KumaHeartbeat {
  status: number; // 0 down, 1 up, 2 pending, 3 maintenance
  time: string;
  msg?: string;
  ping?: number | null;
}

interface KumaHeartbeats {
  heartbeatList: Record<string, KumaHeartbeat[]>;
  uptimeList: Record<string, number>;
}

export type MonitorState = 'up' | 'down' | 'pending' | 'maintenance' | 'unknown';

export interface KumaMonitor {
  id: number;
  name: string;
  group: string;
  state: MonitorState;
  /** Ratio between 0 and 1 over the last 24 h, when Kuma reports it. */
  uptime24h?: number;
  lastCheck?: string;
  pingMs?: number;
  message?: string;
  /** Most recent heartbeats, oldest first (at most HISTORY_LENGTH). */
  history: { state: MonitorState; time: string }[];
}

export const HISTORY_LENGTH = 40;

const STATES: MonitorState[] = ['down', 'up', 'pending', 'maintenance'];

export class UptimeKumaClient implements StatusSource {
  readonly id = 'kuma' as const;
  readonly name = 'Uptime Kuma';
  private readonly http: HttpClient;

  constructor(
    url: string,
    private readonly slug: string,
    timeoutMs: number,
  ) {
    this.http = new HttpClient({ service: 'kuma', baseUrl: url, timeoutMs });
  }

  async monitors(): Promise<{ title: string; monitors: KumaMonitor[] }> {
    const slug = encodeURIComponent(this.slug);
    const [page, beats] = await Promise.all([
      this.http.json<KumaStatusPage>(`/api/status-page/${slug}`),
      this.http.json<KumaHeartbeats>(`/api/status-page/heartbeat/${slug}`),
    ]);
    const monitors: KumaMonitor[] = [];
    for (const group of page.publicGroupList) {
      for (const m of group.monitorList) {
        const list = beats.heartbeatList[String(m.id)] ?? [];
        const last = list.at(-1);
        monitors.push({
          id: m.id,
          name: m.name,
          group: group.name,
          state: last ? (STATES[last.status] ?? 'unknown') : 'unknown',
          uptime24h: beats.uptimeList[`${m.id}_24`],
          lastCheck: last?.time,
          pingMs: last?.ping ?? undefined,
          message: last?.msg || undefined,
          history: list.slice(-HISTORY_LENGTH).map((b) => ({
            state: STATES[b.status] ?? 'unknown',
            time: b.time,
          })),
        });
      }
    }
    return { title: page.config.title, monitors };
  }

  async status(): Promise<ServiceStatus> {
    const { monitors } = await this.monitors();
    const down = monitors.filter((m) => m.state === 'down');
    const pending = monitors.filter((m) => m.state === 'pending');
    const health: HealthLevel = down.length > 0 ? 'error' : pending.length > 0 ? 'warning' : 'ok';
    return {
      service: this.id,
      name: this.name,
      online: true,
      health,
      messages: [
        ...down.map((m) => `${m.name} hors ligne`),
        ...pending.map((m) => `${m.name} en attente`),
      ],
      metrics: {
        monitors: monitors.length,
        up: monitors.filter((m) => m.state === 'up').length,
        down: down.length,
      },
      checkedAt: new Date().toISOString(),
    };
  }
}
