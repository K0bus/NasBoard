import { HttpClient } from './http.js';
import type { HealthLevel, ServiceStatus, StatusSource } from './types.js';

/**
 * Arcane (Docker manager, https://getarcane.app) REST API, read only: the Compose projects and
 * the containers of the local environment. Arcane answers with full container details (labels,
 * mounts, host config, sometimes the project's .env): only the fields below are kept, so nothing
 * else can reach the database, the logs or the browser.
 */

/** Arcane's local Docker environment. */
const ENVIRONMENT = '0';
const PAGE_SIZE = 200;
/** Arcane already paginates by 200: more pages than this means something is wrong. */
const MAX_PAGES = 20;

interface ArcanePage<T> {
  data: T[] | null;
  pagination?: { hasNextPage?: boolean };
}

interface ArcaneImageUpdate {
  hasUpdate?: boolean;
  currentVersion?: string;
  latestVersion?: string;
}

interface ArcaneProject {
  id: string;
  name?: string;
  status?: string;
  gitOpsManagedBy?: string;
  updateInfo?: {
    serviceUpdates?: Record<string, { updateInfo?: ArcaneImageUpdate } | undefined>;
  };
}

interface ArcaneContainer {
  id: string;
  names?: string[] | null;
  image?: string;
  state?: string;
  status?: string;
  labels?: Record<string, string> | null;
  updateInfo?: ArcaneImageUpdate;
}

export type ContainerState =
  'running' | 'restarting' | 'exited' | 'paused' | 'created' | 'dead' | 'other';

export interface DockerProject {
  name: string;
  /** Arcane's own summary: running, stopped, partially running… */
  status: string;
  gitOps: boolean;
  /** Service name → update available (true) or checked and up to date (false). */
  updates: Record<string, ImageUpdate | undefined>;
}

export interface ImageUpdate {
  /** Newer tag or version when Arcane knows it; undefined = same tag, new digest. */
  version?: string;
}

/** A container, reduced to what NasBoard shows. Safe to render. */
export interface DockerContainer {
  /** Short id (12 characters). */
  id: string;
  name: string;
  /** Compose project and service, from the standard compose labels. */
  project?: string;
  service?: string;
  image: string;
  state: ContainerState;
  health?: 'healthy' | 'unhealthy' | 'starting';
  exitCode?: number;
  /** "2 j", "3 h"… since the last start (running) or the exit (exited). */
  since?: string;
  /** Public address from the Traefik router rule, when there is one. */
  url?: string;
  update?: ImageUpdate;
}

export interface DockerSnapshot {
  projects: DockerProject[];
  containers: DockerContainer[];
}

const STATES: ContainerState[] = ['running', 'restarting', 'exited', 'paused', 'created', 'dead'];

const UNITS: [RegExp, string][] = [
  [/^seconds?$/, 's'],
  [/^minutes?$/, 'min'],
  [/^hours?$/, 'h'],
  [/^days?$/, 'j'],
  [/^weeks?$/, 'sem.'],
  [/^months?$/, 'mois'],
  [/^years?$/, 'an(s)'],
];

/** Docker's human durations ("2 days", "About an hour", "Less than a second") in short French. */
export function shortDuration(text: string): string | undefined {
  const t = text.trim().toLowerCase();
  if (t.startsWith('less than')) return '< 1 s';
  const m = /^(about )?(an?|\d+) (\w+)$/.exec(t);
  if (!m) return undefined;
  const n = m[2] === 'a' || m[2] === 'an' ? 1 : Number(m[2]);
  const unit = UNITS.find(([re]) => re.test(m[3] ?? ''))?.[1];
  return unit ? `${m[1] ? '≈ ' : ''}${n} ${unit}` : undefined;
}

/** Reads Docker's status line: "Up 2 days (healthy)", "Exited (1) 3 hours ago"… */
export function parseStatus(
  status: string,
): Pick<DockerContainer, 'health' | 'exitCode' | 'since'> {
  const out: Pick<DockerContainer, 'health' | 'exitCode' | 'since'> = {};
  const health = /\((healthy|unhealthy|health: starting)\)/.exec(status)?.[1];
  if (health)
    out.health =
      health === 'health: starting' ? 'starting' : health === 'healthy' ? 'healthy' : 'unhealthy';
  const up = /^Up (.+?)(?: \(.*\))?$/.exec(status);
  const ended = /^(?:Exited|Restarting) \((-?\d+)\) (.+) ago$/.exec(status);
  if (up?.[1]) out.since = shortDuration(up[1]);
  if (ended) {
    out.exitCode = Number(ended[1]);
    out.since = shortDuration(ended[2] ?? '');
  }
  return out;
}

/**
 * Public URL from Traefik labels: the simplest router rule with a Host(), plus its PathPrefix().
 * Routers on the HTTPS entry point are the norm behind Traefik: https is assumed.
 */
export function traefikUrl(labels: Record<string, string>): string | undefined {
  const rules = Object.entries(labels)
    .filter(([k]) => /^traefik\.http\.routers\.[^.]+\.rule$/.test(k))
    .map(([, v]) => v)
    .filter((v) => /Host\(`[^`]+`\)/.test(v))
    .sort((a, b) => a.length - b.length);
  const rule = rules[0];
  if (!rule) return undefined;
  const host = /Host\(`([^`]+)`\)/.exec(rule)?.[1];
  const prefix = /PathPrefix\(`(\/[^`]*)`\)/.exec(rule)?.[1] ?? '';
  if (!host || !/^[\w.-]+$/.test(host)) return undefined;
  try {
    return new URL(`https://${host}${prefix}`).toString().replace(/\/$/, '');
  } catch {
    return undefined;
  }
}

function imageUpdate(info: ArcaneImageUpdate | undefined): ImageUpdate | undefined {
  if (!info?.hasUpdate) return undefined;
  const latest = info.latestVersion?.trim();
  return latest && latest !== info.currentVersion ? { version: latest } : {};
}

/** Drops the digest of "image:tag@sha256:…" and shortens bare digests. */
function displayImage(image: string): string {
  if (image.startsWith('sha256:')) return `${image.slice(0, 19)}…`;
  return image.replace(/@sha256:[0-9a-f]+$/, '');
}

export function toProject(p: ArcaneProject): DockerProject {
  const updates: DockerProject['updates'] = {};
  for (const [service, u] of Object.entries(p.updateInfo?.serviceUpdates ?? {})) {
    updates[service] = imageUpdate(u?.updateInfo);
  }
  return {
    name: p.name ?? p.id,
    status: p.status ?? 'unknown',
    gitOps: Boolean(p.gitOpsManagedBy),
    updates,
  };
}

export function toContainer(
  c: ArcaneContainer,
  projects: Map<string, DockerProject>,
): DockerContainer {
  const labels = c.labels ?? {};
  const project = labels['com.docker.compose.project'] || undefined;
  const service = labels['com.docker.compose.service'] || undefined;
  const state = STATES.find((s) => s === c.state) ?? 'other';
  const fromProject = project && service ? projects.get(project)?.updates[service] : undefined;
  return {
    id: c.id.slice(0, 12),
    name: (c.names?.[0] ?? c.id.slice(0, 12)).replace(/^\//, ''),
    project,
    service,
    image: displayImage(c.image ?? ''),
    state,
    ...parseStatus(c.status ?? ''),
    url: traefikUrl(labels),
    update: fromProject ?? imageUpdate(c.updateInfo),
  };
}

/** Needs a look: unhealthy, restarting, dead, or exited with a non-zero code. */
export function isFailing(c: DockerContainer): boolean {
  if (c.health === 'unhealthy') return true;
  if (['running', 'paused', 'created', 'other'].includes(c.state)) return false;
  return !(c.state === 'exited' && c.exitCode === 0);
}

export class ArcaneClient implements StatusSource {
  readonly id = 'arcane' as const;
  readonly name = 'Arcane';
  private readonly http: HttpClient;

  constructor(opts: { url: string; apiKey: string }, timeoutMs: number) {
    this.http = new HttpClient({
      service: 'arcane',
      baseUrl: opts.url,
      timeoutMs,
      headers: { 'X-API-Key': opts.apiKey },
    });
  }

  private async all<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await this.http.json<ArcanePage<T>>(path, {
        query: { start: page * PAGE_SIZE, limit: PAGE_SIZE },
      });
      out.push(...(res.data ?? []));
      if (!res.pagination?.hasNextPage) break;
    }
    return out;
  }

  async snapshot(): Promise<DockerSnapshot> {
    const base = `/api/agents/${ENVIRONMENT}`;
    const [rawProjects, rawContainers] = await Promise.all([
      this.all<ArcaneProject>(`${base}/projects`),
      this.all<ArcaneContainer>(`${base}/containers`),
    ]);
    const projects = rawProjects.map(toProject);
    const byName = new Map(projects.map((p) => [p.name, p]));
    return { projects, containers: rawContainers.map((c) => toContainer(c, byName)) };
  }

  async status(): Promise<ServiceStatus> {
    const { projects, containers } = await this.snapshot();
    const failing = containers.filter(isFailing);
    const health: HealthLevel = failing.length > 0 ? 'error' : 'ok';
    return {
      service: this.id,
      name: this.name,
      online: true,
      health,
      messages: failing.map(
        (c) =>
          `${c.name} : ${c.state === 'restarting' ? 'redémarre' : c.health === 'unhealthy' ? 'malade' : 'arrêté'}`,
      ),
      metrics: {
        stacks: projects.length,
        containers: containers.length,
        running: containers.filter((c) => c.state === 'running' && !isFailing(c)).length,
        errors: failing.length,
        updates: containers.filter((c) => c.update).length,
      },
      checkedAt: new Date().toISOString(),
    };
  }
}
