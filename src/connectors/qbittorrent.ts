import { joinRemote } from '../lib/paths.js';
import { ConnectorError, HttpClient } from './http.js';
import type { ServiceStatus, Torrent, TorrentClient, TorrentFile, TorrentState } from './types.js';

export interface QbittorrentOptions {
  url: string;
  username?: string;
  password?: string;
  timeoutMs: number;
  mapPath: (remote: string) => string;
}

/** qBittorrent WebUI API v2 shapes (subset). */
interface QbTorrent {
  hash: string;
  name: string;
  state: string;
  save_path: string;
  content_path: string;
  size: number;
  total_size?: number;
  progress: number;
  ratio: number;
  seeding_time?: number;
  added_on: number;
  category: string;
  tags: string;
  tracker: string;
  dlspeed?: number;
  upspeed?: number;
  /** Seconds; 8640000 stands for "unknown". */
  eta?: number;
  /** Unix time; 0 or -1 when the torrent never exchanged data. */
  last_activity?: number;
}

const ETA_UNKNOWN = 8_640_000;

interface QbFile {
  name: string;
  size: number;
  progress: number;
}

interface QbTransferInfo {
  dl_info_speed: number;
  up_info_speed: number;
  connection_status: string;
}

const STATE_MAP: Record<string, TorrentState> = {
  downloading: 'downloading',
  forcedDL: 'downloading',
  metaDL: 'downloading',
  forcedMetaDL: 'downloading',
  allocating: 'downloading',
  uploading: 'seeding',
  forcedUP: 'seeding',
  stalledUP: 'seeding',
  stalledDL: 'stalled',
  pausedDL: 'paused',
  pausedUP: 'paused',
  stoppedDL: 'paused',
  stoppedUP: 'paused',
  queuedDL: 'queued',
  queuedUP: 'queued',
  checkingDL: 'checking',
  checkingUP: 'checking',
  checkingResumeData: 'checking',
  moving: 'checking',
  error: 'error',
  missingFiles: 'error',
};

export function mapTorrentState(raw: string): TorrentState {
  return STATE_MAP[raw] ?? 'other';
}

export class QbittorrentClient implements TorrentClient {
  readonly id = 'qbittorrent' as const;
  readonly name = 'qBittorrent';
  private readonly http: HttpClient;
  private cookie: string | undefined;
  private loginInFlight: Promise<void> | undefined;

  constructor(private readonly opts: QbittorrentOptions) {
    // qBittorrent rejects API calls whose Referer/Origin does not match its host (CSRF check).
    this.http = new HttpClient({
      service: 'qbittorrent',
      baseUrl: opts.url,
      timeoutMs: opts.timeoutMs,
      headers: { Referer: `${opts.url}/`, Origin: opts.url },
    });
  }

  private async login(): Promise<void> {
    if (!this.opts.username || !this.opts.password) {
      throw new ConnectorError(
        'qbittorrent',
        'authentication required but no credentials set',
        403,
      );
    }
    const res = await this.http.request('/api/v2/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/plain' },
      body: new URLSearchParams({ username: this.opts.username, password: this.opts.password }),
    });
    // qBittorrent <= 5.1 answers 200 "Ok." / 200 "Fails."; 5.2+ answers 204 (no body) / 401.
    const body = (await res.text()).trim();
    if (!res.ok || body === 'Fails.') {
      throw new ConnectorError('qbittorrent', `login failed (HTTP ${res.status})`, res.status);
    }
    // The cookie is SID before 5.2 and QBT_SID_<port> since: keep the first name=value pair as-is.
    const setCookie = res.headers.getSetCookie()[0];
    const pair = setCookie?.split(';')[0];
    if (!pair) throw new ConnectorError('qbittorrent', 'login succeeded without a session cookie');
    this.cookie = pair;
  }

  private ensureLogin(): Promise<void> {
    this.loginInFlight ??= this.login().finally(() => {
      this.loginInFlight = undefined;
    });
    return this.loginInFlight;
  }

  /** Calls the API, logging in first if needed and once more if the session expired (403). */
  private async call<T>(
    path: string,
    query: Record<string, string> = {},
    asText = false,
  ): Promise<T> {
    const doCall = () => {
      const init = { query, headers: this.cookie ? { Cookie: this.cookie } : {} };
      return asText ? (this.http.text(path, init) as Promise<T>) : this.http.json<T>(path, init);
    };
    try {
      return await doCall();
    } catch (err) {
      if (!(err instanceof ConnectorError) || err.status !== 403) throw err;
      this.cookie = undefined;
      await this.ensureLogin();
      return doCall();
    }
  }

  /** POSTs a form, with the same login/relogin handling as reads. */
  private async post(path: string, form: Record<string, string>): Promise<void> {
    const doPost = () =>
      this.http.text(path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/plain',
          ...(this.cookie ? { Cookie: this.cookie } : {}),
        },
        body: new URLSearchParams(form),
      });
    try {
      await doPost();
    } catch (err) {
      if (!(err instanceof ConnectorError) || err.status !== 403) throw err;
      this.cookie = undefined;
      await this.ensureLogin();
      await doPost();
    }
  }

  /**
   * The only write NasBoard makes to qBittorrent, always on an explicit admin request: removes
   * torrents, with their data (deleted by qBittorrent itself) or without.
   */
  async deleteTorrents(hashes: string[], deleteFiles: boolean): Promise<void> {
    if (hashes.length === 0) return;
    if (hashes.some((h) => !/^[0-9a-fA-F]{40}$|^[0-9a-fA-F]{64}$/.test(h))) {
      // Never send "all" or anything that is not a plain info hash.
      throw new ConnectorError('qbittorrent', 'refusing to delete: invalid torrent hash');
    }
    await this.post('/api/v2/torrents/delete', {
      hashes: hashes.join('|'),
      deleteFiles: deleteFiles ? 'true' : 'false',
    });
  }

  async version(): Promise<string> {
    // qBittorrent answers "v5.2.1": drop the prefix so every service reports bare versions.
    return (await this.call<string>('/api/v2/app/version', {}, true)).trim().replace(/^v/, '');
  }

  async listTorrents(): Promise<Torrent[]> {
    const raw = await this.call<QbTorrent[]>('/api/v2/torrents/info');
    return raw.map((t) => ({
      hash: t.hash,
      name: t.name,
      state: mapTorrentState(t.state),
      rawState: t.state,
      savePath: this.opts.mapPath(t.save_path),
      contentPath: this.opts.mapPath(t.content_path),
      size: t.total_size ?? t.size,
      progress: t.progress,
      ratio: t.ratio,
      seedingTimeSeconds: t.seeding_time ?? 0,
      addedOn: new Date(t.added_on * 1000).toISOString(),
      category: t.category,
      tags: t.tags
        ? t.tags
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [],
      tracker: t.tracker,
      downloadSpeed: t.dlspeed ?? 0,
      uploadSpeed: t.upspeed ?? 0,
      etaSeconds: t.eta !== undefined && t.eta >= 0 && t.eta < ETA_UNKNOWN ? t.eta : undefined,
      lastActivity:
        t.last_activity !== undefined && t.last_activity > 0
          ? new Date(t.last_activity * 1000).toISOString()
          : undefined,
    }));
  }

  /** File paths are relative to the torrent save path; they are returned absolute and mapped. */
  async listFiles(hash: string): Promise<TorrentFile[]> {
    const [files, torrent] = await Promise.all([
      this.call<QbFile[]>('/api/v2/torrents/files', { hash }),
      this.call<QbTorrent[]>('/api/v2/torrents/info', { hashes: hash }),
    ]);
    const savePath = torrent[0]?.save_path;
    if (!savePath) throw new ConnectorError('qbittorrent', `unknown torrent ${hash}`, 404);
    return files.map((f) => ({
      path: this.opts.mapPath(joinRemote(savePath, f.name)),
      size: f.size,
      progress: f.progress,
    }));
  }

  async status(): Promise<ServiceStatus> {
    const [version, transfer, torrents] = await Promise.all([
      this.version(),
      this.call<QbTransferInfo>('/api/v2/transfer/info'),
      this.listTorrents(),
    ]);
    const byState: Record<TorrentState, number> = {
      downloading: 0,
      seeding: 0,
      paused: 0,
      stalled: 0,
      checking: 0,
      queued: 0,
      error: 0,
      other: 0,
    };
    let size = 0;
    for (const t of torrents) {
      byState[t.state]++;
      size += t.size;
    }
    const messages: string[] = [];
    if (byState.error > 0) messages.push(`${byState.error} torrent(s) en erreur`);
    if (transfer.connection_status !== 'connected') {
      messages.push(`Connexion : ${transfer.connection_status}`);
    }
    return {
      service: this.id,
      name: this.name,
      online: true,
      version,
      health: byState.error > 0 ? 'error' : messages.length > 0 ? 'warning' : 'ok',
      messages,
      metrics: {
        torrents: torrents.length,
        downloading: byState.downloading,
        seeding: byState.seeding,
        stalled: byState.stalled,
        paused: byState.paused,
        errors: byState.error,
        size,
        downloadSpeed: transfer.dl_info_speed,
        uploadSpeed: transfer.up_info_speed,
      },
      checkedAt: new Date().toISOString(),
    };
  }
}
