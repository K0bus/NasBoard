/** Small fetch wrapper shared by connectors: base URL, default headers, timeout, typed errors. */

export class ConnectorError extends Error {
  constructor(
    readonly service: string,
    message: string,
    readonly status?: number,
  ) {
    super(`${service}: ${message}`);
    this.name = 'ConnectorError';
  }
}

export type Query = Record<string, string | number | boolean | undefined>;

export interface HttpClientOptions {
  service: string;
  baseUrl: string;
  timeoutMs: number;
  headers?: Record<string, string>;
}

export class HttpClient {
  constructor(private readonly opts: HttpClientOptions) {}

  get service(): string {
    return this.opts.service;
  }

  url(path: string, query?: Query): string {
    const url = new URL(this.opts.baseUrl + path);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  async request(path: string, init: RequestInit & { query?: Query } = {}): Promise<Response> {
    const { query, headers, ...rest } = init;
    let res: Response;
    try {
      res = await fetch(this.url(path, query), {
        ...rest,
        headers: { Accept: 'application/json', ...this.opts.headers, ...headers },
        signal: AbortSignal.timeout(this.opts.timeoutMs),
        redirect: 'manual',
      });
    } catch (err) {
      const e = err as Error;
      // fetch hides the network error (ECONNREFUSED, ENOTFOUND...) in `cause`.
      const code = (e.cause as { code?: string } | undefined)?.code;
      let reason = code ? `${e.message} (${code})` : e.message;
      if (e.name === 'TimeoutError') reason = `timeout after ${this.opts.timeoutMs} ms`;
      throw new ConnectorError(this.opts.service, `${path}: ${reason}`);
    }
    return res;
  }

  async json<T>(path: string, init: RequestInit & { query?: Query } = {}): Promise<T> {
    const res = await this.request(path, init);
    if (!res.ok) {
      // Drain the body so the socket can be reused; never echo it (may contain secrets).
      await res.body?.cancel();
      throw new ConnectorError(this.opts.service, `${path}: HTTP ${res.status}`, res.status);
    }
    try {
      return (await res.json()) as T;
    } catch {
      throw new ConnectorError(this.opts.service, `${path}: invalid JSON response`);
    }
  }

  async text(path: string, init: RequestInit & { query?: Query } = {}): Promise<string> {
    const res = await this.request(path, init);
    if (!res.ok) {
      await res.body?.cancel();
      throw new ConnectorError(this.opts.service, `${path}: HTTP ${res.status}`, res.status);
    }
    return res.text();
  }
}

/** Runs `fn` over `items` with at most `limit` calls in flight. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
