/**
 * Signing in to Vercel through the browser (#3886), with Sign in with Vercel: the app is a public OAuth client of
 * Vercel's own (no secret, and no SiteOrigin server anywhere in the sign-in or its renewals), using the authorization
 * code with PKCE (S256), which Vercel requires. The browser opens Vercel's authorize page and comes back to the app's
 * loopback listener (loopback.ts) on one of the registered `http://127.0.0.1:<port>/oauth/vercel/callback` redirects;
 * the code it brings is traded, with the verifier only this process holds, for an access token (an hour) and a refresh
 * token (Vercel rotates it on every renewal, and refuses the old one once a short grace has passed), kept and renewed
 * through the credential store (credentials.ts), and revoked when the author signs out.
 *
 * Unlike Netlify's, Vercel's exchange takes no client secret, so it never goes through the sign-in Worker (signin/).
 * What a sign-in may do at Vercel (its projects, deployments, domains, environment variables) is set on the app in
 * Vercel's dashboard, not asked for in scopes: the sign-in asks only for `openid` and for `offline_access`, without which
 * Vercel gives no refresh token.
 *
 * The client ID and the registered ports are configuration (VERCEL_OAUTH). The client is registered (#5207), and its
 * sign-in, code exchange, renewal and revocation work against Vercel, but Vercel grants a Sign in with Vercel app only
 * identity scopes while its API permissions are in private beta: the token it gives cannot list a team, a project or a
 * deployment, so it cannot publish. Until it can, browser sign-in is offered only where SITEORIGIN_VERCEL_OAUTH=1 asks for
 * it (for testing it against Vercel), and the app connects to Vercel with a pasted access token. A kept sign-in is still
 * renewed and revoked with the client alone.
 *
 * Tokens go only in a request's form body; what Vercel says of a failure is never repeated, and no request or reply is
 * logged.
 */
import { randomBytes } from 'node:crypto';
import { hostingTokenOk } from '@shared/hosting';
import { pkcePair } from './cloudflare-oauth';
import { HostingRenewalRefused, type HostingAuth, type HostingRenewal } from './credentials';
import { HostingError, type HostingBrowserSignIn } from './provider';

export const VERCEL_OAUTH_AUTHORIZE_URL = 'https://vercel.com/oauth/authorize';
export const VERCEL_OAUTH_TOKEN_URL = 'https://api.vercel.com/login/oauth/token';
export const VERCEL_OAUTH_REVOKE_URL = 'https://api.vercel.com/login/oauth/token/revoke';
/** The path of every registered redirect. */
export const VERCEL_OAUTH_CALLBACK_PATH = '/oauth/vercel/callback';
/** What every sign-in asks for: the user's identity, and a refresh token. Vercel's API permissions are the app's own. */
export const VERCEL_OAUTH_SCOPE = 'openid offline_access';
/** The longest one request to Vercel's sign-in may take. */
export const VERCEL_OAUTH_REQUEST_MS = 30_000;
/**
 * The longest a renewal may take: longer than the credential store waits for one (HOSTING_RENEW_TIMEOUT_MS), so one
 * that answers after the store gave up still brings its rotated refresh token, which the store then keeps.
 */
export const VERCEL_OAUTH_RENEW_MS = 2 * 60_000;

export interface VercelOAuthConfig {
  /** Whether the app offers to sign in through the browser. Renewing and revoking a sign-in kept need only the client ID. */
  enabled: boolean;
  /** The public client's ID: empty while none is registered, when nothing here is offered. */
  clientId: string;
  /** The ports of the registered loopback redirects, in the order they are tried: apart from Cloudflare's and Netlify's. */
  ports: readonly number[];
}

/**
 * Whether browser sign-in to Vercel is offered: only when `env` asks for it with SITEORIGIN_VERCEL_OAUTH=1, while
 * Vercel's API permissions for Sign in with Vercel are in private beta and the token it gives cannot publish (#5207).
 */
export const vercelOAuthOptedIn = (env: NodeJS.ProcessEnv = process.env) => env.SITEORIGIN_VERCEL_OAUTH === '1';

/**
 * The app's Vercel client, registered under SiteOrigin's Vercel team (#5207): a public client (client authentication
 * `none`, PKCE S256, the refresh-token grant on) with the exact redirects `http://127.0.0.1:<port>/oauth/vercel/callback`
 * on these five ports. It still needs the API permissions publishing uses (projects, deployments, domains and
 * environment variables), which Vercel has yet to grant it: sign-in is off until then (vercelOAuthOptedIn).
 */
export const VERCEL_OAUTH: VercelOAuthConfig = {
  enabled: vercelOAuthOptedIn(),
  clientId: 'cl_hkhPSw831rPlEajluhLhBkZ1MTPU5gmW',
  ports: [45900, 45901, 45902, 45903, 45904]
};

/** Whether `config` can sign anyone in: switched on, a client, and a loopback port. */
export const vercelOAuthReady = (config: VercelOAuthConfig) => config.enabled && config.clientId.length > 0 && config.ports.length > 0;

export interface VercelOAuthOptions {
  fetch?: typeof fetch;
  now?(): number;
  requestMs?: number;
  renewMs?: number;
}

export interface VercelOAuth {
  /** Present only while the config switches sign-in on. */
  signIn?: HostingBrowserSignIn;
  /** Present once a client ID is configured. */
  renew?(refreshToken: string, signal: AbortSignal): Promise<HostingRenewal>;
  revoke?(auth: HostingAuth, signal: AbortSignal): Promise<void>;
}

/** Vercel's answer could not be had: not a refusal, so a kept sign-in stays. */
class OAuthUnreachable extends Error {}
/** Vercel answered with an error status, and the OAuth error code it gave (RFC 6749 §5.2). Nothing else it said is kept. */
class OAuthRefused extends Error {
  constructor(
    readonly status: number,
    readonly error: string | null
  ) {
    super(`Vercel refused the request (HTTP ${status}).`);
  }
}

/**
 * OAuth errors that are about the app's request or its client, never the author's grant (RFC 6749 §5.2): a renewal
 * refused with one of these leaves the sign-in kept, so a client misconfigured at Vercel never deletes every sign-in.
 */
const CLIENT_ERRORS = new Set(['invalid_client', 'invalid_request', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope']);

/** The most of an answer that is read: real ones are a few kilobytes (an ID token among them). */
const MAX_ANSWER_BYTES = 64 * 1024;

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
  return Buffer.concat(chunks).toString('utf8').replace(/^﻿/, '');
}

export function createVercelOAuth(config: VercelOAuthConfig, opts: VercelOAuthOptions = {}): VercelOAuth {
  if (!config.clientId) return {};
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const now = opts.now ?? Date.now;
  const requestMs = opts.requestMs ?? VERCEL_OAUTH_REQUEST_MS;

  /** POST `fields` form-encoded to `url`, bounded in time: the parsed JSON body (null when it has none). */
  async function post(url: string, fields: Record<string, string>, signal: AbortSignal, ms = requestMs): Promise<unknown> {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(fields).toString(),
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(ms)])
      });
    } catch {
      throw new OAuthUnreachable('Vercel could not be reached.');
    }
    let text: string | null;
    try {
      text = await readBounded(res, MAX_ANSWER_BYTES);
    } catch {
      // Cut off while the answer was read: not an answer either way.
      throw new OAuthUnreachable('Vercel’s answer was cut off.');
    }
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) {
      const error =
        !!body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string'
          ? (body as { error: string }).error
          : null;
      throw new OAuthRefused(res.status, error);
    }
    return body;
  }

  /**
   * The tokens in a token endpoint's answer, or null when it is not one. Their expiry counts from `asked`, when the
   * request was sent, so time the answer took to arrive is never counted as time the token has left.
   */
  function tokensOf(body: unknown, needRefresh: boolean, asked: number): HostingRenewal | null {
    const v = (body ?? {}) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; token_type?: unknown };
    if (!hostingTokenOk(v.access_token)) return null;
    if (typeof v.token_type !== 'string' || v.token_type.toLowerCase() !== 'bearer') return null;
    if (v.refresh_token !== undefined && !hostingTokenOk(v.refresh_token)) return null;
    if (needRefresh && v.refresh_token === undefined) return null;
    if (!Number.isSafeInteger(v.expires_in) || (v.expires_in as number) <= 0 || (v.expires_in as number) > 365 * 86_400) return null;
    return {
      accessToken: v.access_token,
      ...(v.refresh_token !== undefined ? { refreshToken: v.refresh_token as string } : {}),
      expiresAt: asked + (v.expires_in as number) * 1000
    };
  }

  async function renew(refreshToken: string, signal: AbortSignal): Promise<HostingRenewal> {
    let body: unknown;
    const asked = now();
    try {
      body = await post(
        VERCEL_OAUTH_TOKEN_URL,
        { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: config.clientId },
        signal,
        opts.renewMs ?? VERCEL_OAUTH_RENEW_MS
      );
    } catch (e) {
      // Refused outright: the grant is gone (revoked, expired, or a refresh token already used), and the author signs in
      // again. A busy or failing Vercel (429, 5xx) is never that, whatever its answer says, and neither is a refusal of
      // the app's request or client rather than the grant.
      const definite =
        e instanceof OAuthRefused &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 429 &&
        (e.error === 'invalid_grant' || ((e.status === 400 || e.status === 401) && !CLIENT_ERRORS.has(e.error ?? '')));
      if (definite) throw new HostingRenewalRefused('Vercel refused to renew the sign-in.');
      // Busy, failing or unreachable: the sign-in is kept for next time.
      throw e;
    }
    // Vercel rotates the refresh token on every renewal: an answer without a new one is not a renewal, as the one sent
    // may be spent.
    const renewed = tokensOf(body, true, asked);
    if (!renewed) throw new Error('Vercel’s answer to the renewal could not be read.');
    return renewed;
  }

  async function revoke(auth: HostingAuth, signal: AbortSignal): Promise<void> {
    if (auth.kind !== 'vercel-oauth') return;
    // The refresh token, which ends the grant (RFC 7009 §2.1), and with it the access tokens it brought.
    await post(VERCEL_OAUTH_REVOKE_URL, { token: auth.refreshToken, token_type_hint: 'refresh_token', client_id: config.clientId }, signal);
  }

  const signIn: HostingBrowserSignIn = {
    ports: config.ports,
    callbackPath: VERCEL_OAUTH_CALLBACK_PATH,
    async begin(redirectUri) {
      const state = randomBytes(24).toString('base64url');
      const { verifier, challenge } = pkcePair();
      const url = new URL(VERCEL_OAUTH_AUTHORIZE_URL);
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: config.clientId,
        redirect_uri: redirectUri,
        scope: VERCEL_OAUTH_SCOPE,
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256'
      }).toString();
      return {
        url: url.href,
        state,
        async finish(code, signal) {
          /** A grant this sign-in will not keep, ended at Vercel: best effort, never waited on, never said. */
          const end = (t: HostingRenewal) =>
            void revoke(
              { kind: 'vercel-oauth', accessToken: t.accessToken, refreshToken: t.refreshToken!, expiresAt: t.expiresAt },
              AbortSignal.timeout(requestMs)
            ).catch(() => undefined);
          // Traded on its own time, never cut off by Cancel: Vercel may have issued the grant before its answer came,
          // and an answer read after the sign-in was called off is ended at once rather than left live.
          const exchange = (async (): Promise<HostingAuth> => {
            let body: unknown;
            const asked = now();
            try {
              body = await post(
                VERCEL_OAUTH_TOKEN_URL,
                { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: config.clientId, code_verifier: verifier },
                new AbortController().signal
              );
            } catch (e) {
              if (e instanceof OAuthRefused && e.status < 500 && e.status !== 429)
                throw new HostingError('auth-rejected', 'Vercel did not accept the sign-in. Sign in to Vercel again.');
              throw new HostingError('failed', 'Vercel could not finish the sign-in just now. Try again in a few minutes.');
            }
            const t = tokensOf(body, true, asked);
            if (!t) {
              // An answer that is no sign-in but holds a grant (its lifetime unreadable, say): the grant is ended.
              const refresh = (body as { refresh_token?: unknown } | null)?.refresh_token;
              if (hostingTokenOk(refresh)) end({ accessToken: refresh, refreshToken: refresh, expiresAt: asked });
              throw new HostingError('failed', 'Vercel’s answer to the sign-in could not be read. Sign in to Vercel again.');
            }
            if (signal.aborted) throw (end(t), new HostingError('cancelled', 'The sign-in was called off.'));
            return { kind: 'vercel-oauth', accessToken: t.accessToken, refreshToken: t.refreshToken!, expiresAt: t.expiresAt };
          })();
          exchange.catch(() => undefined);
          // Called off: said at once, whatever the exchange comes to (ended above, should it bring a grant).
          let off = () => undefined as void;
          const calledOff = new Promise<never>((_, reject) => {
            off = () => reject(new HostingError('cancelled', 'The sign-in was called off.'));
            if (signal.aborted) off();
            else signal.addEventListener('abort', off, { once: true });
          });
          calledOff.catch(() => undefined);
          try {
            return await Promise.race([exchange, calledOff]);
          } finally {
            signal.removeEventListener('abort', off);
          }
        }
      };
    }
  };

  return { renew, revoke, ...(vercelOAuthReady(config) ? { signIn } : {}) };
}
