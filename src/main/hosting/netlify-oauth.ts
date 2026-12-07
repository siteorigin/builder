/**
 * Signing in to Netlify through the browser (#2633), through SiteOrigin's sign-in Worker (signin/, #2630): Netlify's
 * token exchange needs a client secret, which a desktop app can't keep, so the Worker holds it. The app opens its
 * loopback listener (loopback.ts), starts an attempt at the Worker with the listener's port and a PKCE S256 challenge,
 * and opens the authorize URL the Worker answers with. Netlify sends the browser to the Worker, the Worker sends it on
 * to the listener with the code, and the app trades the code, with the verifier only this process holds, for the
 * token (src/shared/signin/protocol.ts). The token is kept through the credential store (credentials.ts) as a
 * `netlify-oauth` sign-in.
 *
 * Netlify's OAuth tokens have no scopes and do not expire: a sign-in reaches the author's whole account until they
 * remove the app from their authorized applications in Netlify, which is the only way to end it (Netlify has no
 * endpoint for an app to revoke its own token). So nothing is renewed or revoked here.
 *
 * The Worker's address is configuration (signInWorkerUrl): SITEORIGIN_SIGNIN_URL when it is set, such as
 * http://127.0.0.1:8788 for `npm run signin:dev`, else the production Worker, https://oauth.siteorigin.com (#2627).
 * Sign-in is switched on (NETLIFY_OAUTH.enabled, #3397), with a pasted personal access token as the other way to connect.
 *
 * Nothing the Worker or Netlify says of a failure is repeated, and no request or reply is logged.
 */
import { hostingTokenOk } from '@shared/hosting';
import {
  AUTHORIZATION_CODE_RE,
  loopbackCallbackPath,
  SIGNIN_EXCHANGE_PATH,
  SIGNIN_START_PATH,
  SIGNIN_STATE_RE,
  signInCallbackPath,
  type SignInExchangeRequest,
  type SignInStartRequest
} from '@shared/signin/protocol';
import { pkcePair } from './cloudflare-oauth';
import { HostingError, type HostingBrowserSignIn } from './provider';

/** Where the browser is sent to authorize the app: the Worker's answer must name this page, and no other. */
export const NETLIFY_AUTHORIZE_URL = 'https://app.netlify.com/authorize';
/** The environment variable that points the app at a sign-in Worker, such as a local one. */
export const SIGNIN_URL_ENV = 'SITEORIGIN_SIGNIN_URL';
/** Where `npm run signin:dev` runs the Worker (scripts/signin-dev.mjs). */
export const SIGNIN_DEV_URL = 'http://127.0.0.1:8788';
/** The production Worker's address (signin/wrangler.toml, #2627), used unless SITEORIGIN_SIGNIN_URL names another. */
export const SIGNIN_PRODUCTION_URL = 'https://oauth.siteorigin.com';
/** The longest one request to the Worker may take, its answer read. */
export const SIGNIN_REQUEST_MS = 30_000;
/** The most of the Worker's answer that is read: real ones are a few hundred bytes. */
const MAX_ANSWER_BYTES = 16 * 1024;

export interface NetlifyOAuthConfig {
  /** Whether the app offers to sign in to Netlify through the browser. */
  enabled: boolean;
  /** The sign-in Worker's origin (signInWorkerUrl): empty when there is none, when nothing is offered. */
  workerUrl: string;
  /**
   * The loopback ports the browser may come back to, in the order they are tried. The Worker takes any unprivileged
   * port, so none is registered anywhere: these are only a few the app tries, apart from Cloudflare's.
   */
  ports: readonly number[];
}

/**
 * A sign-in Worker's origin, as it is used: https, or http on this computer alone (`localhost` or 127.0.0.1, where the
 * Worker itself accepts plain HTTP), with no credentials, path, query or fragment. Null when `raw` is not one.
 */
export function signInWorkerOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim().replace(/\/+$/, '');
  // Checked as written, before the URL parser mends anything: one scheme, an authority with no credentials or escapes.
  if (!/^https?:\/\/[^/?#@%\\\s]+$/i.test(text)) return null;
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (u.protocol === 'https:') return u.origin;
  return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1') ? u.origin : null;
}

/**
 * The sign-in Worker the app uses: SITEORIGIN_SIGNIN_URL when it is set, else the production Worker. An address set
 * but unusable is no Worker at all, never a fall back to another: '' then, and sign-in is not offered.
 */
export function signInWorkerUrl(env: Record<string, string | undefined> = process.env): string {
  const given = env[SIGNIN_URL_ENV];
  if (given !== undefined && given.trim() !== '') return signInWorkerOrigin(given) ?? '';
  return signInWorkerOrigin(SIGNIN_PRODUCTION_URL) ?? '';
}

/** The app's Netlify sign-in: switched on (#3397). The ports are a few of the app's own, apart from Cloudflare's. */
export const NETLIFY_OAUTH: NetlifyOAuthConfig = {
  enabled: true,
  workerUrl: signInWorkerUrl(),
  ports: [45895, 45896, 45897, 45898, 45899]
};

/** Whether `config` can sign anyone in: switched on, a Worker, and a port to come back to. */
export const netlifyOAuthReady = (config: NetlifyOAuthConfig) =>
  config.enabled && signInWorkerOrigin(config.workerUrl) !== null && config.ports.length > 0;

export interface NetlifyOAuthOptions {
  fetch?: typeof fetch;
  requestMs?: number;
}

/** `res`'s body as text, read no further than `max` bytes: null when it is longer, and the rest is never read. */
async function readBounded(res: Response, max: number): Promise<string | null> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  // As Response.text() reads it: a byte-order mark is no part of the JSON.
  return Buffer.concat(chunks)
    .toString('utf8')
    .replace(/^\uFEFF/, '');
}

/** The Worker's answer could not be had, or read. */
class WorkerUnreachable extends Error {}
/** The Worker refused the request: its status, and the error code it gave (nothing else it said is kept). */
class WorkerRefused extends Error {
  constructor(
    readonly status: number,
    readonly error: string | null
  ) {
    super(`The sign-in service refused the request (HTTP ${status}).`);
  }
}

const UNREACHABLE = 'The Netlify sign-in service could not be reached. Check your internet connection, then try again.';
const UNREADABLE = 'The Netlify sign-in service’s answer could not be read. Try again, or connect with a personal access token.';

/** What a refused or failed request to the Worker tells the author, at `step`. */
function refusal(e: unknown, step: 'start' | 'exchange'): HostingError {
  if (!(e instanceof WorkerRefused)) return new HostingError('failed', UNREACHABLE);
  if (e.status === 429 || e.error === 'rate_limited')
    return new HostingError('failed', 'Too many Netlify sign-ins were started from this network just now. Wait a minute, then try again.');
  if (e.error === 'provider_unavailable')
    return new HostingError(
      'unavailable',
      'Signing in to Netlify through the browser isn’t available just now. Connect with a personal access token instead.'
    );
  if (step === 'exchange') {
    // The attempt is gone, or the code is not the one the Worker pinned for it: a new sign-in starts afresh.
    if (e.error === 'invalid_state' || e.error === 'invalid_grant')
      return new HostingError(
        'auth-rejected',
        'This Netlify sign-in is no longer valid: it took too long, or was already used. Sign in to Netlify again.'
      );
    // Netlify refused the Worker's exchange: the code was used up, so only a new sign-in can follow.
    if (e.error === 'exchange_failed') return new HostingError('failed', 'Netlify could not finish the sign-in. Sign in to Netlify again.');
  }
  if (e.status >= 500)
    return new HostingError('failed', 'The Netlify sign-in service could not sign you in just now. Try again in a few minutes.');
  return new HostingError('failed', 'The Netlify sign-in service refused the sign-in. Try again, or connect with a personal access token.');
}

/**
 * The Netlify sign-in through `config`'s Worker, or nothing while it is switched off or has no Worker. Its `begin`
 * and `finish` throw HostingError, or what the caller's signal aborted with.
 */
export function createNetlifyOAuth(config: NetlifyOAuthConfig, opts: NetlifyOAuthOptions = {}): { signIn?: HostingBrowserSignIn } {
  const worker = signInWorkerOrigin(config.workerUrl);
  if (!netlifyOAuthReady(config) || !worker) return {};
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const requestMs = opts.requestMs ?? SIGNIN_REQUEST_MS;

  /** POST `body` as JSON to the Worker's `path`, bounded in time: its JSON answer. Never sent as a browser would. */
  async function post(path: string, body: SignInStartRequest | SignInExchangeRequest, signal: AbortSignal): Promise<unknown> {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(requestMs)]);
    let res: Response;
    try {
      res = await doFetch(`${worker}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        credentials: 'omit',
        redirect: 'error',
        signal: bounded
      });
    } catch (e) {
      if (signal.aborted) throw e;
      throw new WorkerUnreachable(UNREACHABLE);
    }
    let text: string | null;
    try {
      text = await readBounded(res, MAX_ANSWER_BYTES);
    } catch (e) {
      if (signal.aborted) throw e;
      // Cut off while the answer was read: not an answer either way.
      throw new WorkerUnreachable(UNREACHABLE);
    }
    if (signal.aborted) throw signal.reason;
    let parsed: unknown = null;
    if (text !== null) {
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) {
      const error =
        parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string'
          ? (parsed as { error: string }).error
          : null;
      throw new WorkerRefused(res.status, error);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HostingError('failed', UNREADABLE);
    return parsed;
  }

  /**
   * Whether `href` is Netlify's authorize page for this attempt: Netlify's own page, carrying this attempt's state and
   * no PKCE (Netlify takes none, and refuses the code of a sign-in that carried it on: signin/src/providers.ts), with
   * the code to come back to the Worker's callback. Anything else (a Worker misconfigured, or not the
   * app's) is never opened.
   */
  function authorizeOk(href: unknown, state: string): href is string {
    if (typeof href !== 'string') return false;
    let u: URL;
    try {
      u = new URL(href);
    } catch {
      return false;
    }
    if (`${u.origin}${u.pathname}` !== NETLIFY_AUTHORIZE_URL || u.username || u.password || u.hash) return false;
    const q = u.searchParams;
    const one = (k: string) => (q.getAll(k).length === 1 ? q.get(k) : null);
    return (
      one('response_type') === 'code' &&
      one('state') === state &&
      !q.has('code_challenge') &&
      !q.has('code_challenge_method') &&
      one('redirect_uri') === `${worker}${signInCallbackPath('netlify')}` &&
      !!one('client_id')
    );
  }

  const signIn: HostingBrowserSignIn = {
    ports: config.ports,
    callbackPath: loopbackCallbackPath('netlify'),
    async begin(redirectUri, signal) {
      // The listener's own address: the Worker sends the browser back to 127.0.0.1 on that port, at the fixed path.
      const port = Number(new URL(redirectUri).port);
      const { verifier, challenge } = pkcePair();
      let answer: unknown;
      try {
        answer = await post(
          SIGNIN_START_PATH,
          { provider: 'netlify', port, codeChallenge: challenge, codeChallengeMethod: 'S256' },
          signal
        );
      } catch (e) {
        if (signal.aborted) throw e;
        throw e instanceof HostingError ? e : refusal(e, 'start');
      }
      const v = answer as { state?: unknown; authorizeUrl?: unknown };
      if (typeof v.state !== 'string' || !SIGNIN_STATE_RE.test(v.state) || !authorizeOk(v.authorizeUrl, v.state))
        throw new HostingError('failed', UNREADABLE);
      const state = v.state;
      return {
        url: v.authorizeUrl,
        state,
        async finish(code, signal) {
          if (!AUTHORIZATION_CODE_RE.test(code))
            throw new HostingError('failed', 'Netlify’s sign-in came back unreadable. Sign in to Netlify again.');
          let answer: unknown;
          try {
            answer = await post(SIGNIN_EXCHANGE_PATH, { provider: 'netlify', state, code, codeVerifier: verifier }, signal);
          } catch (e) {
            if (signal.aborted) throw e;
            throw e instanceof HostingError ? e : refusal(e, 'exchange');
          }
          const t = answer as { provider?: unknown; accessToken?: unknown; tokenType?: unknown };
          if (
            t.provider !== 'netlify' ||
            !hostingTokenOk(t.accessToken) ||
            typeof t.tokenType !== 'string' ||
            t.tokenType.toLowerCase() !== 'bearer'
          )
            throw new HostingError('failed', 'Netlify’s answer to the sign-in could not be read. Sign in to Netlify again.');
          return { kind: 'netlify-oauth', accessToken: t.accessToken };
        }
      };
    }
  };

  return { signIn };
}
