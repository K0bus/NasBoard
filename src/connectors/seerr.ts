import type { ApiKeyService } from '../config.js';
import { HttpClient } from './http.js';
import type { ServiceStatus, StatusSource } from './types.js';

interface SeerrStatus {
  version: string;
  commitTag?: string;
  updateAvailable?: boolean;
  commitsBehind?: number;
}

interface SeerrRequestCount {
  total: number;
  movie: number;
  tv: number;
  pending: number;
  approved: number;
  declined: number;
  processing: number;
  available: number;
}

/** Seerr (merged Overseerr + Jellyseerr): status and request counters. */
export class SeerrClient implements StatusSource {
  readonly id = 'seerr' as const;
  readonly name = 'Seerr';
  private readonly http: HttpClient;

  constructor(service: ApiKeyService, timeoutMs: number) {
    this.http = new HttpClient({
      service: 'seerr',
      baseUrl: service.url,
      timeoutMs,
      headers: { 'X-Api-Key': service.apiKey },
    });
  }

  async status(): Promise<ServiceStatus> {
    const [status, counts] = await Promise.all([
      this.http.json<SeerrStatus>('/api/v1/status'),
      this.http.json<SeerrRequestCount>('/api/v1/request/count'),
    ]);
    const messages: string[] = [];
    if (counts.pending > 0) messages.push(`${counts.pending} demande(s) en attente`);
    if (status.updateAvailable) messages.push('Mise à jour disponible');
    return {
      service: this.id,
      name: this.name,
      online: true,
      version: status.version,
      health: 'ok',
      messages,
      metrics: {
        requests: counts.total,
        pending: counts.pending,
        processing: counts.processing,
        available: counts.available,
        declined: counts.declined,
      },
      checkedAt: new Date().toISOString(),
    };
  }
}
