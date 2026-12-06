import { SHOPIFY_SCOPES, SHOPIFY_SHOP_RE, type SignInProvider } from '../../src/shared/signin/protocol';
import type { Env } from './config';

/** What the Worker knows when it builds a provider's authorize URL or token request. */
interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}

interface TokenRequest {
  clientId: string;
  clientSecret: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
}

/**
 * The providers the Worker exchanges codes with. Their endpoints are fixed here, never configurable, so the client
 * secret only ever goes to the provider's own token endpoint. A Shopify store's endpoints are on its own
 * `<handle>.myshopify.com` host, the attempt's `shop`, checked against SHOPIFY_SHOP_RE again on every use.
 */
interface Provider {
  credentials(env: Env): { clientId: string; clientSecret: string } | null;
  /** The token's type when the provider's answer doesn't name one. */
  tokenType: string;
  authorizeUrl(shop: string | null, request: AuthorizeRequest): URL;
  tokenUrl(shop: string | null): string;
  tokenBody(request: TokenRequest): URLSearchParams;
}

const PROVIDERS: Record<SignInProvider, Provider> = {
  // Netlify's OAuth applications (https://app.netlify.com/user/applications). Its tokens don't expire, and it sends
  // no refresh token. Netlify takes no PKCE: its authorize page drops a challenge, and its token endpoint then refuses
  // any code sent with a `code_verifier` (checked live, #2627). So nothing of PKCE goes to Netlify, and only the
  // Worker's own check binds the code to the app's verifier.
  netlify: {
    credentials: (env) => pair(env.NETLIFY_CLIENT_ID, env.NETLIFY_CLIENT_SECRET),
    tokenType: 'Bearer',
    authorizeUrl: (_shop, { clientId, redirectUri, state }) =>
      withQuery('https://app.netlify.com/authorize', { response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state }),
    tokenUrl: () => 'https://api.netlify.com/oauth/token',
    tokenBody: ({ clientId, clientSecret, code, redirectUri }) =>
      new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        client_secret: clientSecret
      })
  },
  // A Shopify app's authorization code grant (https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/authorization-code-grant).
  // Shopify takes no PKCE, so only the Worker's own check binds the code to the app's verifier. It signs its callback
  // with the client secret (shopifyCallbackSigned). The token is an expiring offline one (`expiring=1`), which
  // Shopify requires of public apps made since April 2026; its refresh token is never passed on, since only the secret
  // could use it. Shopify's answer names no token type, and its Admin API takes the token in `X-Shopify-Access-Token`
  // rather than as a bearer token, so its type says so.
  shopify: {
    credentials: (env) => pair(env.SHOPIFY_CLIENT_ID, env.SHOPIFY_CLIENT_SECRET),
    tokenType: 'Shopify',
    authorizeUrl: (shop, { clientId, redirectUri, state }) =>
      withQuery(`https://${shopHost(shop)}/admin/oauth/authorize`, {
        client_id: clientId,
        scope: SHOPIFY_SCOPES.join(','),
        redirect_uri: redirectUri,
        state
      }),
    tokenUrl: (shop) => `https://${shopHost(shop)}/admin/oauth/access_token`,
    tokenBody: ({ clientId, clientSecret, code }) =>
      new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, expiring: '1' })
  }
};

function pair(clientId: string | undefined, clientSecret: string | undefined) {
  const id = clientId?.trim();
  const secret = clientSecret?.trim();
  return id && secret ? { clientId: id, clientSecret: secret } : null;
}

function withQuery(base: string, query: Record<string, string>): URL {
  const url = new URL(base);
  url.search = new URLSearchParams(query).toString();
  return url;
}

/** The store's host, which only a lower-case `<handle>.myshopify.com` is; anything else is a bug, never a request to send. */
function shopHost(shop: string | null): string {
  if (shop === null || !SHOPIFY_SHOP_RE.test(shop)) throw new Error('Not a Shopify store host.');
  return shop;
}

/** The provider's client credentials, or null when its secrets aren't set. */
export const providerCredentials = (provider: SignInProvider, env: Env) => PROVIDERS[provider].credentials(env);

/** Where the user's browser goes to authorize: the provider's fixed page, or for Shopify the attempt's store's. */
export function authorizeUrl(provider: SignInProvider, shop: string | null, request: AuthorizeRequest): string {
  return PROVIDERS[provider].authorizeUrl(shop, request).toString();
}

/** How long the provider has to answer the exchange. */
const EXCHANGE_TIMEOUT_MS = 10_000;
/** The most of the provider's answer read, and the longest token passed on. */
const MAX_TOKEN_RESPONSE_BYTES = 16_384;
const MAX_TOKEN_LENGTH = 4096;

/** The longest granted-scope list passed on, and the longest lifetime (a year, in seconds). */
const MAX_SCOPE_LENGTH = 1024;
const MAX_EXPIRES_IN = 366 * 86_400;

export type TokenResult = { ok: true; accessToken: string; tokenType: string; scope?: string; expiresIn?: number } | { ok: false };

/**
 * Exchange a code for a token at the provider's token endpoint (for Shopify, the attempt's store's). Nothing of the
 * provider's answer but the token, its type, its granted scope and its lifetime is read or passed on, and a refusal
 * says only that it failed.
 */
export async function exchangeCode(
  provider: SignInProvider,
  shop: string | null,
  credentials: { clientId: string; clientSecret: string },
  code: string,
  codeVerifier: string,
  redirectUri: string
): Promise<TokenResult> {
  const { tokenUrl, tokenBody, tokenType: defaultTokenType } = PROVIDERS[provider];
  let response: Response;
  try {
    response = await fetch(tokenUrl(shop), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: tokenBody({
        clientId: credentials.clientId,
        clientSecret: credentials.clientSecret,
        code,
        codeVerifier,
        redirectUri
      }).toString(),
      // The secret goes to this endpoint and nowhere a redirect points.
      redirect: 'manual',
      signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS)
    });
  } catch {
    return { ok: false };
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    return { ok: false };
  }
  try {
    // The timeout still runs while the body is read; a stream that fails or stalls is a failed exchange.
    const text = await readBounded(response, MAX_TOKEN_RESPONSE_BYTES);
    if (text === null) return { ok: false };
    const body = JSON.parse(text) as { access_token?: unknown; token_type?: unknown; scope?: unknown; expires_in?: unknown };
    const accessToken = body.access_token;
    if (typeof accessToken !== 'string' || !/^[\x21-\x7e]+$/.test(accessToken) || accessToken.length > MAX_TOKEN_LENGTH)
      return { ok: false };
    const tokenType = typeof body.token_type === 'string' && /^[A-Za-z]{1,32}$/.test(body.token_type) ? body.token_type : defaultTokenType;
    const result: Extract<TokenResult, { ok: true }> = { ok: true, accessToken, tokenType };
    // A scope list or lifetime that isn't plainly one is left out rather than passed on.
    if (typeof body.scope === 'string' && body.scope.length <= MAX_SCOPE_LENGTH && /^[\x21-\x7e]+(?: [\x21-\x7e]+)*$/.test(body.scope))
      result.scope = body.scope;
    if (
      typeof body.expires_in === 'number' &&
      Number.isInteger(body.expires_in) &&
      body.expires_in > 0 &&
      body.expires_in <= MAX_EXPIRES_IN
    )
      result.expiresIn = body.expires_in;
    return result;
  } catch {
    return { ok: false };
  }
}

/** How a Shopify callback's `hmac` looks: a SHA-256 HMAC, lower-case hex. */
const SHOPIFY_HMAC_RE = /^[0-9a-f]{64}$/;
/** How far a signed callback's `timestamp` may be from now, either way, in seconds: what Shopify's own library allows. */
const SHOPIFY_TIMESTAMP_TOLERANCE_S = 90;

/**
 * Whether Shopify signed this callback, just now: its `hmac` is the HMAC-SHA256, keyed with the client secret, of
 * every other parameter (less `signature`), sorted by name and form-encoded with spaces as `%20`, as Shopify's own
 * library (@shopify/shopify-api's hmac-validator) checks it; and its `timestamp` is within 90 seconds of now. A
 * parameter named twice makes the message ambiguous and is refused. The comparison takes the same time wherever the
 * two differ.
 */
export async function shopifyCallbackSigned(params: URLSearchParams, clientSecret: string, now = Date.now()): Promise<boolean> {
  const hmac = params.getAll('hmac');
  if (hmac.length !== 1 || !SHOPIFY_HMAC_RE.test(hmac[0])) return false;
  const signed = [...params].filter(([name]) => name !== 'hmac' && name !== 'signature');
  if (new Set(signed.map(([name]) => name)).size !== signed.length) return false;
  const timestamp = params.get('timestamp');
  if (
    timestamp === null ||
    !/^\d{1,12}$/.test(timestamp) ||
    Math.abs(Math.floor(now / 1000) - Number(timestamp)) > SHOPIFY_TIMESTAMP_TOLERANCE_S
  )
    return false;
  // Ordered as the library orders them, so a name in another case sorts where Shopify put it.
  signed.sort(([a], [b]) => a.localeCompare(b));
  const message = new URLSearchParams(signed).toString().replace(/\+/g, '%20');
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(clientSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expected = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
  const given = new Uint8Array(32);
  for (let i = 0; i < 32; i++) given[i] = parseInt(hmac[0].slice(i * 2, i * 2 + 2), 16);
  return crypto.subtle.timingSafeEqual(expected, given);
}

/** A body as text, or null when it is longer than `max` bytes; reading stops as soon as it is. */
export async function readBounded(source: Request | Response, max: number): Promise<string | null> {
  const declared = source.headers.get('content-length');
  if (declared !== null && !(Number(declared) <= max)) {
    await source.body?.cancel().catch(() => {});
    return null;
  }
  if (!source.body) return '';
  const reader = source.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return new TextDecoder().decode(bytes);
}
