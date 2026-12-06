/**
 * Signing in to Cloudflare through the browser (#2632): the app is a public OAuth client of Cloudflare's own (no
 * secret, and no SiteOrigin server anywhere in the sign-in or its renewals), using the authorization code with PKCE
 * (S256). The browser opens Cloudflare's sign-in page and comes back to the app's loopback listener (loopback.ts) on
 * one of the registered `http://127.0.0.1:<port>/oauth/cloudflare/callback` redirects; the code it brings is traded,
 * with the verifier only this process holds, for an access token and a refresh token, kept and renewed through the
 * credential store (credentials.ts), and revoked when the author signs out.
 *
 * The client ID, the registered ports and the scopes are configuration (CLOUDFLARE_OAUTH), set once the client is
 * registered (#2627) and checked on a test account (#2628). Sign-in stays switched off until it has been checked live
 * (#2637): until then the app connects to Cloudflare with a pasted API token, the prefilled token page
 * (CLOUDFLARE_TOKEN_TEMPLATE_URL in shared/hosting.ts) being the way to make one.
 *
 * A sign-in asks for the least it needs (#2637): the base (the accounts, and a refresh token), and the scopes of what
 * the author is doing (CLOUDFLARE_OAUTH_SCOPES), asking for more, on the same connection, only once a feature needs
 * it. What Cloudflare granted is what its token answer's `scope` says, on the sign-in and every renewal: the author
 * may turn an optional scope off on its consent page.
 *
 * Tokens go only in a request's form body; what Cloudflare says of a failure is never repeated, and no request or
 * reply is logged.
 */
import { createHash, randomBytes } from 'node:crypto';
import { HOSTING_SIGNIN_FEATURES, hostingTokenOk, type HostingSignInFeature } from '@shared/hosting';
import { HostingRenewalRefused, type HostingAuth, type HostingRenewal } from './credentials';
import { HostingError, type HostingBrowserSignIn, type HostingGrantPolicy } from './provider';

export const CLOUDFLARE_OAUTH_AUTHORIZE_URL = 'https://dash.cloudflare.com/oauth2/auth';
export const CLOUDFLARE_OAUTH_TOKEN_URL = 'https://dash.cloudflare.com/oauth2/token';
export const CLOUDFLARE_OAUTH_REVOKE_URL = 'https://dash.cloudflare.com/oauth2/revoke';
/** The path of every registered redirect. */
export const CLOUDFLARE_OAUTH_CALLBACK_PATH = '/oauth/cloudflare/callback';
/** The longest one request to Cloudflare's sign-in may take. */
export const CLOUDFLARE_OAUTH_REQUEST_MS = 30_000;
/**
 * The longest a renewal may take: longer than the credential store waits for one (HOSTING_RENEW_TIMEOUT_MS), so one
 * that answers after the store gave up still brings its rotated refresh token, which the store then keeps.
 */
export const CLOUDFLARE_OAUTH_RENEW_MS = 2 * 60_000;

/** What a sign-in asks for: the base, always, and each feature's scopes once the author does that (#2637). */
export interface CloudflareOAuthScopes {
  /** Asked for by every sign-in: they must include `offline_access`, without which Cloudflare gives no refresh token. */
  base: readonly string[];
  features: Readonly<Record<HostingSignInFeature, readonly string[]>>;
}

export interface CloudflareOAuthConfig {
  /** Whether the app offers to sign in through the browser. Renewing and revoking a sign-in kept need only the client ID. */
  enabled: boolean;
  /** The public client's ID: empty while none is registered, when nothing here is offered. */
  clientId: string;
  /** The ports of the registered loopback redirects, in the order they are tried. */
  ports: readonly number[];
  scopes: CloudflareOAuthScopes;
}

/**
 * The least each publishing workflow needs, as the live checks of 4 December 2026 found it (#2628): provisional until
 * the owner's checks of each grant on its own (#2637) settle it, so tuned here and nowhere else. The client's only
 * required scope is `account-settings.read` (listing the accounts, `GET /accounts`); every other scope is optional on
 * Cloudflare's consent page. `zone.read` is asked for by none. `/zones` lists a sign-in's zones only once it has a zone
 * scope: with Pages Write alone it lists none, and with DNS Write it lists them (live, #4006). So a custom domain on
 * Cloudflare's name servers with no zone in sight is offered DNS Write (cloudflare-domains.ts, unseenZone), which shows
 * the zone when it is the sign-in's.
 *
 * - pages: a static site to a Pages project (its projects, uploads, deployments and custom domains).
 * - workers: a full site to a Worker (scripts, assets, secrets, the workers.dev subdomain, reading `/workers/domains`).
 *   Workers Scripts Write: Workers Editor (`workers-scripts.edit`) reads Workers but is refused every write (live, #2628).
 * - pages-dns: a Pages custom domain's record in Cloudflare DNS (reading DNS records takes it too).
 * - worker-domains: attaching and detaching a Worker's custom domain.
 * - www-redirect: sending www to a bare domain (#3328), with the record at www it stands on.
 */
export const CLOUDFLARE_OAUTH_SCOPES: CloudflareOAuthScopes = {
  base: ['account-settings.read', 'offline_access'],
  features: {
    pages: ['page.write'],
    workers: ['workers-scripts.write'],
    'pages-dns': ['dns.write'],
    'worker-domains': ['workers-routes.write'],
    'www-redirect': ['dynamic-redirect.write', 'dns.write']
  }
};

/** Each scope as the author is told of it: as Cloudflare's consent page names it. */
export const CLOUDFLARE_SCOPE_NAMES: Readonly<Record<string, string>> = {
  'account-settings.read': 'Account Settings Read',
  offline_access: 'Offline Access',
  'page.write': 'Pages Write',
  'workers-scripts.write': 'Workers Scripts Write',
  'dns.write': 'DNS Write',
  'workers-routes.write': 'Workers Routes Write',
  'dynamic-redirect.write': 'Dynamic URL Redirects Write',
  'zone.read': 'Zone Read'
};

/**
 * The app's Cloudflare client, registered in #2627 as a public client (PKCE, no secret) with the exact redirects
 * `http://127.0.0.1:<port>/oauth/cloudflare/callback` on these five ports. Switched off until checked live (#2637).
 */
export const CLOUDFLARE_OAUTH: CloudflareOAuthConfig = {
  enabled: true,
  clientId: '2c6412b8b0d3cbaddcb1523903636c1f',
  ports: [45890, 45891, 45892, 45893, 45894],
  scopes: CLOUDFLARE_OAUTH_SCOPES
};

/** What `scopes` says may be asked for, as the adapter and the controller read a sign-in by it. */
export function cloudflareGrantPolicy(scopes: CloudflareOAuthScopes): HostingGrantPolicy {
  const known = new Set([...scopes.base, ...HOSTING_SIGNIN_FEATURES.flatMap((f) => scopes.features[f] ?? [])]);
  return {
    base: [...new Set(scopes.base)],
    known,
    scopesFor: (features) => [...new Set(features.flatMap((f) => scopes.features[f] ?? []))],
    names: (list) => [...new Set(list)].map((id) => CLOUDFLARE_SCOPE_NAMES[id] ?? id)
  };
}

/** The scope ids `v` (a token answer's `scope`, space-separated) holds that `known` has, sorted and once each; null when it is not one. */
export function grantedScopesOf(v: unknown, known: ReadonlySet<string>): string[] | null {
  if (typeof v !== 'string' || v.length > 4096) return null;
  return [...new Set(v.split(/\s+/).filter((id) => known.has(id)))].sort();
}

/** A PKCE pair (RFC 7636): the verifier this process keeps, and the S256 challenge the browser carries. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export interface CloudflareOAuthOptions {
  fetch?: typeof fetch;
  now?(): number;
  requestMs?: number;
  renewMs?: number;
}

export interface CloudflareOAuth {
  /** Present only while the config switches sign-in on. */
  signIn?: HostingBrowserSignIn;
  /** Present once a client ID is configured: what a sign-in may be asked for, and what each feature needs. */
  grants?: HostingGrantPolicy;
  /** Present once a client ID is configured. */
  renew?(refreshToken: string, signal: AbortSignal): Promise<HostingRenewal>;
  revoke?(auth: HostingAuth, signal: AbortSignal): Promise<void>;
}

/** Cloudflare's answer could not be had: not a refusal, so a kept sign-in stays. */
class OAuthUnreachable extends Error {}
/** Cloudflare answered with an error status, and whether it said `invalid_grant`. Nothing else it said is kept. */
class OAuthRefused extends Error {
  constructor(
    readonly status: number,
    readonly invalidGrant: boolean
  ) {
    super(`Cloudflare refused the request (HTTP ${status}).`);
  }
}

/** Whether `config` can sign anyone in: a client, a loopback port, and a base that brings a refresh token. */
export const cloudflareOAuthReady = (config: CloudflareOAuthConfig) =>
  config.enabled && config.clientId.length > 0 && config.ports.length > 0 && config.scopes.base.includes('offline_access');

export function createCloudflareOAuth(config: CloudflareOAuthConfig, opts: CloudflareOAuthOptions = {}): CloudflareOAuth {
  if (!config.clientId) return {};
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const now = opts.now ?? Date.now;
  const grants = cloudflareGrantPolicy(config.scopes);

  /** POST `fields` form-encoded to `url`, bounded in time: the parsed JSON body (null when it has none) and the status. */
  async function post(
    url: string,
    fields: Record<string, string>,
    signal: AbortSignal,
    ms = opts.requestMs ?? CLOUDFLARE_OAUTH_REQUEST_MS
  ): Promise<unknown> {
    const timer = AbortSignal.timeout(ms);
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(fields).toString(),
        redirect: 'error',
        signal: AbortSignal.any([signal, timer])
      });
    } catch {
      throw new OAuthUnreachable('Cloudflare could not be reached.');
    }
    let text: string;
    try {
      text = await res.text();
    } catch {
      // Cut off while the answer was read: not an answer either way.
      throw new OAuthUnreachable('Cloudflare’s answer was cut off.');
    }
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok)
      throw new OAuthRefused(res.status, !!body && typeof body === 'object' && (body as { error?: unknown }).error === 'invalid_grant');
    return body;
  }

  /**
   * The tokens in a token endpoint's answer, or null when it is not one. Their expiry counts from `asked`, when the
   * request was sent, so time the answer took to arrive is never counted as time the token has left.
   */
  function tokensOf(
    body: unknown,
    needRefresh: boolean,
    asked: number
  ): (Omit<HostingRenewal, 'grantedScopes'> & { grantedScopes: string[] | null }) | null {
    const v = (body ?? {}) as {
      access_token?: unknown;
      refresh_token?: unknown;
      expires_in?: unknown;
      token_type?: unknown;
      scope?: unknown;
    };
    if (!hostingTokenOk(v.access_token)) return null;
    if (typeof v.token_type !== 'string' || v.token_type.toLowerCase() !== 'bearer') return null;
    if (v.refresh_token !== undefined && !hostingTokenOk(v.refresh_token)) return null;
    if (needRefresh && v.refresh_token === undefined) return null;
    if (!Number.isSafeInteger(v.expires_in) || (v.expires_in as number) <= 0 || (v.expires_in as number) > 365 * 86_400) return null;
    // What was granted is the answer's to say (#2637): an author may turn an optional scope off on the consent page.
    const grantedScopes = grantedScopesOf(v.scope, grants.known);
    return {
      accessToken: v.access_token,
      ...(v.refresh_token !== undefined ? { refreshToken: v.refresh_token as string } : {}),
      expiresAt: asked + (v.expires_in as number) * 1000,
      grantedScopes
    };
  }

  async function renew(refreshToken: string, signal: AbortSignal): Promise<HostingRenewal> {
    let body: unknown;
    const asked = now();
    try {
      body = await post(
        CLOUDFLARE_OAUTH_TOKEN_URL,
        { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: config.clientId },
        signal,
        opts.renewMs ?? CLOUDFLARE_OAUTH_RENEW_MS
      );
    } catch (e) {
      // Refused outright: the grant is gone (revoked, expired, or a refresh token already used), and the author signs in
      // again. A busy or failing Cloudflare (429, 5xx) is never that, whatever its answer says.
      const definite =
        e instanceof OAuthRefused &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 429 &&
        (e.status === 400 || e.status === 401 || e.invalidGrant);
      if (definite) throw new HostingRenewalRefused('Cloudflare refused to renew the sign-in.');
      // Busy, failing or unreachable: the sign-in is kept for next time.
      throw e;
    }
    const renewed = tokensOf(body, false, asked);
    if (!renewed) throw new Error('Cloudflare’s answer to the renewal could not be read.');
    // Tokens rotated whatever the scopes say, and kept: a renewal whose scopes can't be read is kept allowing nothing
    // beyond the accounts, so whatever needs more asks the author to sign in again, never assumes it.
    return {
      accessToken: renewed.accessToken,
      ...(renewed.refreshToken !== undefined ? { refreshToken: renewed.refreshToken } : {}),
      expiresAt: renewed.expiresAt,
      grantedScopes: renewed.grantedScopes ?? []
    };
  }

  async function revoke(auth: HostingAuth, signal: AbortSignal): Promise<void> {
    if (auth.kind !== 'cloudflare-oauth') return;
    // The refresh token, which ends the grant (RFC 7009 §2.1): revoking access tokens is optional for a server, and one
    // that does not would make every sign-out say it could not be confirmed.
    await post(
      CLOUDFLARE_OAUTH_REVOKE_URL,
      { token: auth.refreshToken, token_type_hint: 'refresh_token', client_id: config.clientId },
      signal
    );
  }

  const signIn: HostingBrowserSignIn = {
    ports: config.ports,
    callbackPath: CLOUDFLARE_OAUTH_CALLBACK_PATH,
    async begin(redirectUri, _signal, request) {
      const state = randomBytes(24).toString('base64url');
      const { verifier, challenge } = pkcePair();
      // The base, and what the controller asked for this time: only scopes the app knows, each once.
      const scope = [...new Set([...grants.base, ...(request?.scopes ?? []).filter((id) => grants.known.has(id))])].join(' ');
      const url = new URL(CLOUDFLARE_OAUTH_AUTHORIZE_URL);
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: config.clientId,
        redirect_uri: redirectUri,
        scope,
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256'
      }).toString();
      return {
        url: url.href,
        state,
        async finish(code, signal) {
          /** A grant this sign-in will not keep, ended at Cloudflare: best effort, never waited on, never said. */
          const end = (t: { accessToken: string; refreshToken?: string; expiresAt: number }) =>
            void revoke(
              {
                kind: 'cloudflare-oauth',
                accessToken: t.accessToken,
                refreshToken: t.refreshToken!,
                expiresAt: t.expiresAt,
                grantedScopes: []
              },
              AbortSignal.timeout(opts.requestMs ?? CLOUDFLARE_OAUTH_REQUEST_MS)
            ).catch(() => undefined);
          // Traded on its own time, never cut off by Cancel: Cloudflare may have issued the grant before its answer came,
          // and an answer read after the sign-in was called off is ended at once rather than left live (#2637).
          const exchange = (async (): Promise<HostingAuth> => {
            let body: unknown;
            const asked = now();
            try {
              body = await post(
                CLOUDFLARE_OAUTH_TOKEN_URL,
                { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: config.clientId, code_verifier: verifier },
                new AbortController().signal
              );
            } catch (e) {
              if (e instanceof OAuthRefused && e.status < 500 && e.status !== 429)
                throw new HostingError('auth-rejected', 'Cloudflare did not accept the sign-in. Sign in to Cloudflare again.');
              throw new HostingError('failed', 'Cloudflare could not finish the sign-in just now. Try again in a few minutes.');
            }
            const t = tokensOf(body, true, asked);
            const unread = new HostingError('failed', 'Cloudflare’s answer to the sign-in could not be read. Sign in to Cloudflare again.');
            if (!t) throw unread;
            // Tokens whose grant can't be told are not kept, and the grant they hold is ended.
            if (!t.grantedScopes) throw (end(t), unread);
            if (signal.aborted) throw (end(t), new HostingError('cancelled', 'The sign-in was called off.'));
            return {
              kind: 'cloudflare-oauth',
              accessToken: t.accessToken,
              refreshToken: t.refreshToken!,
              expiresAt: t.expiresAt,
              grantedScopes: t.grantedScopes
            };
          })();
          exchange.catch(() => undefined);
          // Called off: said at once, whatever the exchange comes to (ended above, should it bring a grant).
          const calledOff = new Promise<never>((_, reject) => {
            const off = () => reject(new HostingError('cancelled', 'The sign-in was called off.'));
            if (signal.aborted) off();
            else signal.addEventListener('abort', off, { once: true });
          });
          calledOff.catch(() => undefined);
          return Promise.race([exchange, calledOff]);
        }
      };
    }
  };

  return { renew, revoke, grants, ...(cloudflareOAuthReady(config) ? { signIn } : {}) };
}
