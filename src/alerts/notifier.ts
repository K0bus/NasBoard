/** Where alerts are sent. The secret never appears in an error message or a log. */
export type NotifierKind = 'none' | 'ntfy' | 'gotify' | 'discord';

export interface NotifierSettings {
  kind: NotifierKind;
  /** ntfy: topic URL; Gotify: server URL; Discord: unused (its webhook URL is the secret). */
  url?: string;
  /** ntfy access token (optional), Gotify application token, or Discord webhook URL. */
  secret?: string;
  /** The stored secret could not be decrypted (master key changed): it must be entered again. */
  secretUnreadable?: boolean;
}

export interface Notification {
  title: string;
  message: string;
  level: 'ok' | 'warning' | 'error';
}

export class NotifierError extends Error {}

const DISCORD_COLOR = { ok: 0x16a34a, warning: 0xf59e0b, error: 0xef4444 };
const NTFY_TAG = { ok: 'white_check_mark', warning: 'warning', error: 'rotating_light' };
/** Discord refuses longer embed descriptions (4096); ntfy turns longer messages into files. */
const MAX_MESSAGE = 3500;

interface Outgoing {
  url: string;
  headers?: Record<string, string>;
  body: unknown;
}

function outgoing(to: NotifierSettings, n: Notification): Outgoing {
  const message =
    n.message.length > MAX_MESSAGE ? `${n.message.slice(0, MAX_MESSAGE)}…` : n.message;
  switch (to.kind) {
    case 'ntfy': {
      // Published as JSON on the server root: headers cannot carry accents.
      const url = new URL(to.url ?? '');
      const segments = url.pathname.split('/').filter(Boolean);
      const topic = segments.pop();
      if (!topic) throw new NotifierError('adresse ntfy sans sujet');
      return {
        url: `${url.origin}/${segments.join('/')}`,
        headers: to.secret ? { Authorization: `Bearer ${to.secret}` } : undefined,
        body: {
          topic: decodeURIComponent(topic),
          title: n.title,
          message,
          priority: n.level === 'error' ? 4 : 3,
          tags: [NTFY_TAG[n.level]],
        },
      };
    }
    case 'gotify':
      return {
        url: `${to.url}/message`,
        headers: { 'X-Gotify-Key': to.secret ?? '' },
        body: { title: n.title, message, priority: n.level === 'error' ? 8 : 5 },
      };
    case 'discord':
      return {
        url: to.secret ?? '',
        body: {
          embeds: [
            { title: n.title.slice(0, 256), description: message, color: DISCORD_COLOR[n.level] },
          ],
          // A torrent named "@everyone" must not ping anybody.
          allowed_mentions: { parse: [] },
        },
      };
    case 'none':
      throw new NotifierError('aucun canal configuré');
  }
}

/** Sends one notification; throws a NotifierError safe to show and log. */
export async function sendNotification(
  to: NotifierSettings,
  n: Notification,
  timeoutMs: number,
): Promise<void> {
  const { url, headers, body } = outgoing(to, n);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    });
  } catch (err) {
    const e = err as Error;
    // Never e.message: it can quote the URL, which is the secret for Discord.
    const code = (e.cause as { code?: string } | undefined)?.code;
    const reason = e.name === 'TimeoutError' ? 'délai dépassé' : (code ?? 'connexion impossible');
    throw new NotifierError(`${to.kind} : ${reason}`);
  }
  await res.body?.cancel();
  if (!res.ok) throw new NotifierError(`${to.kind} : HTTP ${res.status}`);
}
