import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';

export function fixture<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8')) as T;
}

export interface RecordedCall {
  method: string;
  url: URL;
  headers: Headers;
  body?: string;
}

type Handler = (call: RecordedCall) => Response | Promise<Response>;

export function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { 'content-type': 'application/json', ...init.headers },
  });
}

/**
 * Replaces global fetch with a router keyed by "METHOD /path" (query string ignored).
 * Unknown routes answer 404 so a missing stub fails loudly.
 */
export function mockFetch(routes: Record<string, Handler>) {
  const calls: RecordedCall[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input : input.url,
    );
    const call: RecordedCall = {
      method: (init?.method ?? 'GET').toUpperCase(),
      url,
      headers: new Headers(init?.headers),
      body: init?.body ? String(init.body) : undefined,
    };
    calls.push(call);
    const handler = routes[`${call.method} ${url.pathname}`];
    return handler ? handler(call) : new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fn);
  return { calls, fn };
}
