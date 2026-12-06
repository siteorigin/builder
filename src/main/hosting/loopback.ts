/**
 * Where the browser comes back to the app after a sign-in at a host (#2632, RFC 8252 §7.3): a listener on this
 * computer's loopback address alone, for one sign-in. The host's sign-in page sends the browser to
 * `http://127.0.0.1:<port><path>?code=…&state=…`, and the listener hands the code to the app.
 *
 * - It binds 127.0.0.1 only, on the first port of the registered set that is free (a host matches its registered
 *   redirects exactly, port included), moving on when one is taken; when every one is taken it says so, and the app
 *   offers the host's other way of connecting.
 * - It answers only its callback path, with GET, at its own address. A callback whose `state` is not this sign-in's
 *   (missing, or another's) is refused and changes nothing, so a page that sends the browser there first can neither
 *   finish nor end the author's sign-in. The first callback with the right `state` ends it: with the code, or with the
 *   host's refusal. Anything after that is refused.
 * - It closes once it has its answer, when the app calls it off, when no answer came in time, or when the app quits
 *   (the caller's signal).
 * - Its pages are the app's own (src/shared/status-page.ts, with the app's mark drawn in the page) with nothing loaded
 *   from anywhere (a Content-Security-Policy that allows nothing but their inline style), and tell the author to go
 *   back to the app. The one for a received code says the browser's part is done, never that the author is signed in:
 *   the app has yet to trade the code, and says itself how that went.
 *
 * Reused by every host whose sign-in comes back to the app (Cloudflare, Netlify through the sign-in service).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { statusPage, type StatusPage } from '@shared/status-page';

/** How long a sign-in may take in the browser before the listener gives up on it. */
export const LOOPBACK_TIMEOUT_MS = 5 * 60_000;

/** How long the browser has to read the page it is answered with before its connection is cut off. */
const PAGE_GRACE_MS = 2000;

/** What `state` may be: one line of URL-safe characters, and never enormous. */
const PARAM_RE = /^[A-Za-z0-9._~+/=-]{1,2048}$/;
/** What a code may be: printable, with no spaces, and never enormous (a sign-in service's may hold any of those). */
const CODE_RE = /^[\x21-\x7e]{1,2048}$/;

/** Why a sign-in through the browser ended without a code. */
export type LoopbackEnd =
  /** Every registered port was taken by another program. */
  | 'ports-busy'
  /** The app called it off, or quit. */
  | 'cancelled'
  /** No answer came in time. */
  | 'timeout'
  /** The host sent the browser back with a refusal (the author declined, or the host refused the request). */
  | 'denied';

export class LoopbackError extends Error {
  constructor(
    readonly reason: LoopbackEnd,
    message: string,
    /** For `denied`: the host's OAuth error code, when it gave one that can be shown. */
    readonly hostError?: string
  ) {
    super(message);
    this.name = 'LoopbackError';
  }
}

export interface LoopbackOptions {
  /** The registered ports, in the order to try them. */
  ports: readonly number[];
  /** The callback path the host was registered with (`/oauth/cloudflare/callback`). */
  path: string;
  /**
   * This sign-in's `state`: only a callback that brings it back is answered. Left out when the state is known only
   * once the port is (a sign-in service that issues it for the redirect): every callback is refused until expectState.
   */
  state?: string;
  /** The host's name, for the pages the browser is shown. */
  hostLabel: string;
  timeoutMs?: number;
  /** Calls the sign-in off: the listener closes and `code` rejects with `cancelled`. */
  signal?: AbortSignal;
}

export interface Loopback {
  port: number;
  /** The exact redirect URI to give the host: `http://127.0.0.1:<port><path>`. */
  redirectUri: string;
  /** The code the host sent back, once; rejects with a LoopbackError. The listener is closed either way. */
  code: Promise<string>;
  /** Set this sign-in's `state`, when it was not given at the start: once only. */
  expectState(state: string): void;
  /** Close the listener now: `code` rejects with `cancelled` unless it already settled. */
  close(): void;
}

/** A page of the app's own: nothing loaded from anywhere, never cached, never sent as a referrer. */
function page(res: ServerResponse, status: number, content: Pick<StatusPage, 'title' | 'heading' | 'text' | 'next' | 'icon' | 'tone'>) {
  const html = statusPage({ ...content, brand: { mark: 'inline' } });
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    Connection: 'close'
  });
  res.end(html);
}

const plain = (res: ServerResponse, status: number, extra: Record<string, string> = {}) => {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close', ...extra });
  res.end(status === 404 ? 'Not found' : status === 405 ? 'Method not allowed' : 'Bad request');
};

/** Listen on 127.0.0.1:`port`: the server, or null when another program has the port. */
function listenOn(port: number, handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<Server | null> {
  return new Promise((resolve, reject) => {
    const server = createServer(handler);
    const failed = (e: NodeJS.ErrnoException) => {
      server.close();
      // Taken by another program, or one this account may not use: the next port is tried.
      if (e.code === 'EADDRINUSE' || e.code === 'EACCES') resolve(null);
      else reject(e);
    };
    server.once('error', failed);
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      server.off('error', failed);
      resolve(server);
    });
  });
}

/**
 * Start listening for one sign-in's callback. Throws LoopbackError `ports-busy` when every registered port is taken,
 * and `cancelled` when `signal` is already aborted or is aborted while the ports are tried.
 */
export async function startLoopback(o: LoopbackOptions): Promise<Loopback> {
  const stateOk = (s: string) => {
    if (!PARAM_RE.test(s)) throw new Error('A sign-in state must be one line of URL-safe characters.');
    return s;
  };
  let expected: string | null = o.state === undefined ? null : stateOk(o.state);
  if (!o.path.startsWith('/')) throw new Error('A callback path starts with /.');
  const cancelled = () => new LoopbackError('cancelled', 'The sign-in was called off.');
  if (o.signal?.aborted) throw cancelled();

  let settle: { resolve: (code: string) => void; reject: (e: LoopbackError) => void } | null = null;
  const code = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  // Rejections are the caller's to read; one it never reads (closed before it asked) is not an unhandled rejection.
  code.catch(() => undefined);
  let done = false;
  let port = 0;

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    // Only the address it was started at: a page that reaches it under another name (DNS rebinding) is refused.
    if (req.headers.host !== `127.0.0.1:${port}`) return plain(res, 400);
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    } catch {
      return plain(res, 400);
    }
    if (url.pathname !== o.path) return plain(res, 404);
    if (req.method !== 'GET') return plain(res, 405, { Allow: 'GET' });
    const host = o.hostLabel;
    const again = `You can close this tab, then start signing in to ${host} again from SiteOrigin Builder.`;
    if (done)
      return page(res, 410, {
        title: `${host} sign-in ended`,
        heading: `This ${host} sign-in has already ended`,
        text: 'This link was already used, or the sign-in it belongs to has finished.',
        next: `Check your ${host} connection in SiteOrigin Builder. If it isn’t connected, start signing in again there.`,
        icon: 'clock'
      });
    const params = url.searchParams;
    const state = params.get('state');
    // Not this sign-in's: refused, and the sign-in goes on waiting for its own callback.
    if (expected === null || state === null || params.getAll('state').length !== 1 || state !== expected)
      return page(res, 400, {
        title: `${host} sign-in link doesn’t match`,
        heading: `This link doesn’t match your ${host} sign-in`,
        text: 'It isn’t the one SiteOrigin Builder is waiting for, so nothing was connected.',
        next: `If ${host}’s sign-in page is still open, finish there. Return to SiteOrigin Builder to start again if it isn’t.`,
        icon: 'unlink',
        tone: 'amber'
      });
    const error = params.get('error');
    const got = params.get('code');
    if (error !== null || got === null || params.getAll('code').length !== 1 || !CODE_RE.test(got)) {
      const hostError = error !== null && /^[a-z_]{1,64}$/.test(error) ? error : undefined;
      page(
        res,
        400,
        hostError === 'access_denied'
          ? {
              title: `${host} access declined`,
              heading: `Access to ${host} was declined`,
              text: `SiteOrigin Builder wasn’t given access to your ${host} account, so nothing was connected.`,
              next: again,
              icon: 'alert',
              tone: 'amber'
            }
          : {
              title: `${host} sign-in failed`,
              heading: `Sign-in to ${host} didn’t finish`,
              text: `${host} sent the browser back before the sign-in was complete, so nothing was connected.`,
              next: again,
              icon: 'alert',
              tone: 'red'
            }
      );
      finish(
        new LoopbackError(
          'denied',
          hostError === 'access_denied'
            ? `Access to ${o.hostLabel} was declined in the browser.`
            : `${o.hostLabel} did not sign the app in. Try again.`,
          hostError
        ),
        true
      );
      return;
    }
    // Received, not yet signed in: the app still trades the code and checks the account, and says how that went.
    page(res, 200, {
      title: `${host} sign-in received`,
      heading: `${host} sign-in received`,
      text: `SiteOrigin Builder is now connecting your ${host} account.`,
      next: 'You can close this tab and return to SiteOrigin Builder to see the result.',
      icon: 'signin',
      tone: 'green'
    });
    finish(got, true);
  };

  let server: Server | null = null;
  for (const p of o.ports) {
    if (!Number.isInteger(p) || p < 1024 || p > 65535) continue;
    // Called off while the ports are tried: no more are tried, and the sign-in ends called off, not busy.
    if (o.signal?.aborted) throw cancelled();
    server = await listenOn(p, handler);
    if (server) {
      port = p;
      break;
    }
  }
  if (!server && o.signal?.aborted) throw cancelled();
  if (!server) throw new LoopbackError('ports-busy', `Other programs are using every port the ${o.hostLabel} sign-in can come back to.`);
  const listening = server;
  // An abort that came while the ports were tried closes what was opened.
  if (o.signal?.aborted) {
    listening.close();
    throw cancelled();
  }

  const timer = setTimeout(
    () => finish(new LoopbackError('timeout', `The sign-in to ${o.hostLabel} took too long. Try again.`)),
    o.timeoutMs ?? LOOPBACK_TIMEOUT_MS
  );
  const onAbort = () => finish(cancelled());
  o.signal?.addEventListener('abort', onAbort, { once: true });

  /** End the sign-in with `outcome`, once; `answering` when a page is being sent to the browser with it. */
  function finish(outcome: string | LoopbackError, answering = false) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onAbort);
    // No new connection is taken, and idle ones (a browser's keep-alive, a request it never finished) are dropped. The
    // page being sent ends its own connection (Connection: close); should the browser never read it, it is cut off
    // shortly after, so nothing is left open either way.
    listening.close();
    listening.closeIdleConnections();
    if (answering) {
      const grace = setTimeout(() => listening.closeAllConnections(), PAGE_GRACE_MS);
      grace.unref();
      // Every connection ended by itself: nothing is left to cut off.
      listening.once('close', () => clearTimeout(grace));
    } else listening.closeAllConnections();
    if (typeof outcome === 'string') settle!.resolve(outcome);
    else settle!.reject(outcome);
  }

  return {
    port,
    redirectUri: `http://127.0.0.1:${port}${o.path}`,
    code,
    expectState(state) {
      if (expected !== null) throw new Error('This sign-in already has its state.');
      expected = stateOk(state);
    },
    close: () => finish(cancelled())
  };
}
