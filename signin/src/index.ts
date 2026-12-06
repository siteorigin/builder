import {
  AUTHORIZATION_CODE_RE,
  isLoopbackPort,
  isSignInProvider,
  loopbackCallbackUrl,
  MAX_SIGNIN_BODY_BYTES,
  PKCE_CHALLENGE_RE,
  PKCE_VERIFIER_RE,
  SIGNIN_EXCHANGE_PATH,
  SIGNIN_PROVIDERS,
  SIGNIN_START_PATH,
  SIGNIN_STATE_RE,
  shopifyShop,
  signInCallbackPath,
  type SignInError,
  type SignInExchangeResponse,
  type SignInProvider,
  type SignInStartResponse
} from '../../src/shared/signin/protocol';
import { statusPage, type StatusPage } from '../../src/shared/status-page';
import { attemptTtlMs, isLoopbackName, MIN_STATS_TOKEN_LENGTH, signInOrigin, type Env } from './config';
import type { CallbackResult } from './attempt';
import { outcomeCounts } from './outcomes';
import { authorizeUrl, exchangeCode, providerCredentials, readBounded, shopifyCallbackSigned } from './providers';

export { CodeClaim, SignInAttempt } from './attempt';
export { OutcomeCounts } from './outcomes';

/**
 * The sign-in Worker (README.md). It completes OAuth sign-in for hosts whose token exchange needs a client secret,
 * holding the secret and handing the app its token over TLS. It never stores a provider token: each attempt lives in
 * its own SignInAttempt object for at most five minutes and is deleted on first use.
 *
 * - `POST /v1/start` (app): record an attempt for the app's loopback port and PKCE challenge; answer the authorize URL.
 * - `GET /callback/<provider>` (browser): check the attempt, then redirect to the app's loopback listener only.
 * - `POST /v1/exchange` (app): check the code and verifier, delete the attempt, exchange the code, answer the token.
 * - `GET /v1/outcomes` (operator, with STATS_TOKEN): the outcome counts, the only record the Worker keeps.
 *
 * Nothing here logs: no request, header, code, verifier, state or token reaches a console, and observability is off.
 */
export default {
  async fetch(request, env, ctx): Promise<Response> {
    let routed: Routed;
    try {
      routed = await route(request, env);
    } catch {
      // A storage, limiter or network failure: answered here, with the same headers as any other answer, rather than
      // by the runtime's error page. Nothing about the request or the error is kept.
      // A browser arriving at a callback is shown the sign-in page that says so, not the app's JSON.
      const provider = callbackProvider(request);
      routed = {
        response: provider ? callbackPage(500, 'unavailable', PROVIDER_NAMES[provider]) : json(500, { error: 'unavailable' }),
        outcome: 'request:failed'
      };
    }
    const { response, outcome } = routed;
    if (outcome) {
      try {
        ctx.waitUntil(
          outcomeCounts(env)
            .add(outcome)
            .catch(() => {})
        );
      } catch {
        // A count is best effort; it never changes the answer.
      }
    }
    return withPrivacyHeaders(response);
  }
} satisfies ExportedHandler<Env>;

interface Routed {
  response: Response;
  /** What to count, when the request reached a route worth counting. */
  outcome: string | null;
}

async function route(request: Request, env: Env): Promise<Routed> {
  const url = new URL(request.url);
  const pinned = signInOrigin(env);
  if (pinned === false) {
    // Misconfigured: refused, but a browser arriving at a callback is shown the sign-in page that says so.
    const provider = callbackProvider(request);
    return {
      response: provider ? callbackPage(503, 'unavailable', PROVIDER_NAMES[provider]) : json(503, { error: 'provider_unavailable' }),
      outcome: null
    };
  }
  if (pinned && url.origin !== pinned) return { response: json(404, { error: 'not_found' }), outcome: null };
  // Codes, verifiers and tokens never cross plain HTTP, except on this machine for local runs.
  if (url.protocol !== 'https:' && !isLoopbackName(url.hostname))
    return { response: json(403, { error: 'insecure_transport' }), outcome: 'request:insecure_transport' };
  const origin = pinned ?? url.origin;

  if (url.pathname === SIGNIN_START_PATH) return appRoute(request, env, 'start', env.START_LIMITER, (body) => start(body, env, origin));
  if (url.pathname === SIGNIN_EXCHANGE_PATH) return appRoute(request, env, 'exchange', env.EXCHANGE_LIMITER, (body) => exchange(body, env));
  if (url.pathname === '/v1/outcomes') return outcomes(request, env);
  const provider = SIGNIN_PROVIDERS.find((name) => url.pathname === signInCallbackPath(name));
  if (provider) return callback(request, env, url, provider);
  return { response: json(404, { error: 'not_found' }), outcome: null };
}

/** Every answer: never cached, never sending a Referer on, never sniffed, framed or given a script to run. */
function withPrivacyHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('cache-control', 'no-store');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('x-content-type-options', 'nosniff');
  if (!headers.has('content-security-policy'))
    headers.set('content-security-policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  return new Response(response.body, { status: response.status, headers });
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });
}

function refuse(route: string, status: number, error: SignInError, headers: Record<string, string> = {}): Routed {
  return { response: json(status, { error }, headers), outcome: `${route}:${error}` };
}

/**
 * The app's endpoints. A browser never calls them: any request carrying `Origin` or `Sec-Fetch-Site` is refused,
 * so a page can't start or finish an attempt in the visitor's name. They take a small JSON body and are limited per
 * client address.
 */
async function appRoute(
  request: Request,
  env: Env,
  name: 'start' | 'exchange',
  limiter: RateLimit,
  handle: (body: Record<string, unknown>) => Promise<Routed>
): Promise<Routed> {
  if (request.headers.has('origin') || request.headers.has('sec-fetch-site')) return refuse(name, 403, 'browser_request');
  if (request.method !== 'POST') return refuse(name, 405, 'invalid_request', { allow: 'POST' });
  const { success } = await limiter.limit({ key: request.headers.get('cf-connecting-ip') || 'unknown' });
  if (!success) return refuse(name, 429, 'rate_limited', { 'retry-after': '60' });
  if (!/^application\/json(\s*;|$)/i.test(request.headers.get('content-type') ?? '')) return refuse(name, 415, 'invalid_request');
  const text = await readBounded(request, MAX_SIGNIN_BODY_BYTES);
  if (text === null) return refuse(name, 413, 'too_large');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return refuse(name, 400, 'invalid_request');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return refuse(name, 400, 'invalid_request');
  return handle(body as Record<string, unknown>);
}

async function start(body: Record<string, unknown>, env: Env, origin: string): Promise<Routed> {
  const { provider, port, codeChallenge, codeChallengeMethod } = body;
  if (!isSignInProvider(provider)) return refuse('start', 400, 'unsupported_provider');
  if (
    !isLoopbackPort(port) ||
    codeChallengeMethod !== 'S256' ||
    typeof codeChallenge !== 'string' ||
    !PKCE_CHALLENGE_RE.test(codeChallenge)
  )
    return refuse('start', 400, 'invalid_request');
  // A Shopify sign-in is for one store, named by its own myshopify.com host; no other provider takes one.
  const shop = provider === 'shopify' ? shopifyShop(body.shop) : null;
  if (provider === 'shopify' ? shop === null : 'shop' in body) return refuse('start', 400, 'invalid_request');
  const credentials = providerCredentials(provider, env);
  if (!credentials) return refuse('start', 503, 'provider_unavailable');

  const state = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const redirectUri = `${origin}${signInCallbackPath(provider)}`;
  const expiresAt = Date.now() + attemptTtlMs(env);
  const created = await attempt(env, state).create({ provider, port, codeChallenge, redirectUri, shop, expiresAt, codeHash: null });
  if (!created) return refuse('start', 503, 'provider_unavailable');
  const answer: SignInStartResponse = {
    state,
    authorizeUrl: authorizeUrl(provider, shop, { clientId: credentials.clientId, redirectUri, state, codeChallenge }),
    expiresAt
  };
  return { response: json(200, answer), outcome: 'start:ok' };
}

/**
 * The provider's redirect back. The browser goes on to the app's own listener, `http://127.0.0.1:<port>`, at the
 * port the attempt recorded and the provider's fixed path; nothing in the request names any part of where it goes.
 */
async function callback(request: Request, env: Env, url: URL, provider: SignInProvider): Promise<Routed> {
  const name = PROVIDER_NAMES[provider];
  const page = (status: number, outcome: string, kind: CallbackPage, headers: Record<string, string> = {}): Routed => ({
    response: callbackPage(status, kind, name, headers),
    outcome: `callback:${outcome}`
  });
  if (request.method !== 'GET') return page(405, 'invalid_request', 'not-redirect', { allow: 'GET' });
  const { success } = await env.CALLBACK_LIMITER.limit({ key: request.headers.get('cf-connecting-ip') || 'unknown' });
  if (!success) return page(429, 'rate_limited', 'rate-limited', { 'retry-after': '60' });
  const params = url.searchParams;
  for (const name of ['state', 'code', 'error']) if (params.getAll(name).length > 1) return page(400, 'invalid_request', 'malformed');
  const state = params.get('state');
  if (!state || !SIGNIN_STATE_RE.test(state)) return page(400, 'invalid_state', 'malformed');

  const error = params.get('error');
  const code = params.get('code');
  // Either a code or a denial, never both or neither, and never an empty denial.
  const malformed =
    error === null ? code === null || !AUTHORIZATION_CODE_RE.test(code) : code !== null || !/^[\x21-\x7e]{1,64}$/.test(error);
  if (malformed) return page(400, 'invalid_request', 'malformed');

  // Shopify signs its callback with the client secret and names the store it came from. Every Shopify callback, a
  // denial too, must carry a good signature and the attempt's own store before it reaches the attempt or claims a code.
  let shop: string | null = null;
  if (provider === 'shopify') {
    const credentials = providerCredentials(provider, env);
    if (!credentials) return page(503, 'provider_unavailable', 'unavailable');
    if (!(await shopifyCallbackSigned(params, credentials.clientSecret))) return page(400, 'invalid_signature', 'malformed');
    shop = shopifyShop(params.get('shop'));
    if (shop === null) return page(400, 'invalid_request', 'malformed');
  }

  const stub = attempt(env, state);
  let result: CallbackResult;
  if (error === null) {
    const codeHash = await sha256(code!);
    // A code is pinned to the first attempt whose callback brings it, and never to another. It is claimed only for an
    // attempt still waiting for its callback, so a callback with a wrong or spent state can't burn a good code, and
    // claims are bounded by attempts, which are rate-limited. Claims are per provider, so one provider's callback can't
    // claim, and so burn, a code another provider issued.
    result = await stub.awaitsCallback(provider, shop);
    if (result.ok && !(await env.CODES.get(env.CODES.idFromName(`${provider}:${codeHash}`)).claim()))
      result = { ok: false, reason: 'replayed' };
    if (result.ok) result = await stub.callback(provider, shop, codeHash);
  } else {
    result = await stub.deny(provider, shop);
  }
  if (!result.ok) {
    const kind: CallbackPage = result.reason === 'replayed' ? 'used' : result.reason === 'wrong_shop' ? 'wrong-shop' : 'expired';
    return page(400, result.reason === 'unknown' ? 'invalid_state' : result.reason, kind);
  }
  const target = new URL(loopbackCallbackUrl(provider, result.port));
  // A provider's denial reaches the app as one fixed value, never the provider's own text.
  target.search = new URLSearchParams(
    error === null ? { code: code!, state } : { error: error === 'access_denied' ? 'access_denied' : 'server_error', state }
  ).toString();
  return {
    response: new Response(null, { status: 302, headers: { location: target.toString() } }),
    outcome: error === null ? 'callback:redirected' : 'callback:denied'
  };
}

async function exchange(body: Record<string, unknown>, env: Env): Promise<Routed> {
  const { provider, state, code, codeVerifier } = body;
  if (!isSignInProvider(provider)) return refuse('exchange', 400, 'unsupported_provider');
  if (typeof state !== 'string' || !SIGNIN_STATE_RE.test(state)) return refuse('exchange', 400, 'invalid_state');
  if (
    typeof code !== 'string' ||
    !AUTHORIZATION_CODE_RE.test(code) ||
    typeof codeVerifier !== 'string' ||
    !PKCE_VERIFIER_RE.test(codeVerifier)
  )
    return refuse('exchange', 400, 'invalid_request');
  const credentials = providerCredentials(provider, env);
  if (!credentials) return refuse('exchange', 503, 'provider_unavailable');

  const result = await attempt(env, state).exchange(provider, await sha256(code), await sha256(codeVerifier));
  if (!result.ok)
    return refuse('exchange', 400, result.reason === 'unknown' || result.reason === 'wrong_provider' ? 'invalid_state' : 'invalid_grant');
  const token = await exchangeCode(provider, result.shop, credentials, code, codeVerifier, result.redirectUri);
  if (!token.ok) return refuse('exchange', 502, 'exchange_failed');
  const answer: SignInExchangeResponse = { provider, accessToken: token.accessToken, tokenType: token.tokenType };
  if (token.scope !== undefined) answer.scope = token.scope;
  if (token.expiresIn !== undefined) answer.expiresIn = token.expiresIn;
  return { response: json(200, answer), outcome: 'exchange:ok' };
}

/** The outcome counts, for whoever holds STATS_TOKEN. Without a usable token set, the route doesn't exist. */
async function outcomes(request: Request, env: Env): Promise<Routed> {
  const token = env.STATS_TOKEN?.trim();
  if (!token || token.length < MIN_STATS_TOKEN_LENGTH || request.method !== 'GET')
    return { response: json(404, { error: 'not_found' }), outcome: null };
  const given = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
  if (!(await sameSecret(given, token))) return { response: json(404, { error: 'not_found' }), outcome: null };
  return { response: json(200, { counts: await outcomeCounts(env).list() }), outcome: null };
}

const attempt = (env: Env, state: string) => env.ATTEMPTS.get(env.ATTEMPTS.idFromName(state));

/** The provider whose callback a browser's GET is for, if it is one: such a request is answered with a page. */
function callbackProvider(request: Request): SignInProvider | undefined {
  if (request.method !== 'GET') return undefined;
  const path = new URL(request.url).pathname;
  return SIGNIN_PROVIDERS.find((name) => path === signInCallbackPath(name));
}

/** Each provider's name, as its pages say it. */
const PROVIDER_NAMES: Record<SignInProvider, string> = { netlify: 'Netlify', shopify: 'Shopify' };

type CallbackPage = 'not-redirect' | 'rate-limited' | 'malformed' | 'unavailable' | 'used' | 'wrong-shop' | 'expired';
type PageCopy = Pick<StatusPage, 'title' | 'heading' | 'text' | 'next' | 'icon' | 'tone'>;

const again = (host: string) => `You can close this tab, then start signing in to ${host} again from SiteOrigin Builder.`;

/** What each page says: what happened, then what to do now. `host` is the provider's name. */
const CALLBACK_PAGES: Record<CallbackPage, (host: string) => PageCopy> = {
  'not-redirect': (host) => ({
    title: `${host} sign-in request refused`,
    heading: `This address is only for signing in to ${host}`,
    text: 'It takes the browser back to SiteOrigin Builder after a sign-in, and has nothing to show on its own.',
    next: again(host),
    icon: 'unlink'
  }),
  'rate-limited': (host) => ({
    title: `${host} sign-in paused`,
    heading: `Too many ${host} sign-in attempts`,
    text: 'This network has started more sign-ins than can be taken at once, so nothing was connected.',
    next: `You can close this tab. Wait a minute, then start signing in to ${host} again from SiteOrigin Builder.`,
    icon: 'clock',
    tone: 'amber'
  }),
  malformed: (host) => ({
    title: `${host} sign-in link not valid`,
    heading: `This ${host} sign-in link isn’t valid`,
    text: 'It’s missing information or carries values that don’t belong, so nothing was connected.',
    next: again(host),
    icon: 'unlink',
    tone: 'amber'
  }),
  unavailable: (host) => ({
    title: `${host} sign-in unavailable`,
    heading: `Signing in to ${host} isn’t available right now`,
    text: 'Something went wrong on SiteOrigin’s side, so nothing was connected.',
    next: `You can close this tab, then try again in a few minutes from SiteOrigin Builder.`,
    icon: 'alert',
    tone: 'red'
  }),
  used: (host) => ({
    title: `${host} sign-in link used`,
    heading: `This ${host} sign-in link was already used`,
    text: 'Each sign-in link works once.',
    next: `Check your ${host} connection in SiteOrigin Builder. If it isn’t connected, start signing in again there.`,
    icon: 'clock'
  }),
  'wrong-shop': () => ({
    title: 'Shopify sign-in from another store',
    heading: 'This Shopify sign-in came back from a different store',
    text: 'Shopify sent it back from another store address than the one it started with, so nothing was connected.',
    next: 'You can close this tab, then start signing in again from SiteOrigin Builder with the store’s original myshopify.com address.',
    icon: 'unlink',
    tone: 'amber'
  }),
  expired: (host) => ({
    title: `${host} sign-in ended`,
    heading: `This ${host} sign-in link isn’t active`,
    text: 'It doesn’t match a sign-in that’s still waiting. Sign-ins end after a few minutes, so nothing was connected.',
    next: again(host),
    icon: 'clock',
    tone: 'amber'
  })
};

/**
 * The page a browser is shown when the callback can't send it on: the app's own status page
 * (src/shared/status-page.ts), its mark drawn in the page. It loads nothing: no script, font, image or stylesheet
 * from anywhere, its own styles inline.
 */
function callbackPage(status: number, kind: CallbackPage, host: string, headers: Record<string, string> = {}): Response {
  const html = statusPage({ ...CALLBACK_PAGES[kind](host), brand: { mark: 'inline' } });
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy':
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      ...headers
    }
  });
}

/** SHA-256 of a string's UTF-8 bytes, base64url without padding: the PKCE S256 transform (RFC 7636 §4.2). */
async function sha256(text: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Compare a presented secret with the real one without leaking where they differ: compare their digests. */
async function sameSecret(given: string, secret: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(given), sha256(secret)]);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length && i < b.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
