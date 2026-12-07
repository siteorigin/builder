/**
 * The sign-in Worker's contract with the app (signin/README.md). The Worker completes OAuth sign-in for hosts whose
 * token exchange needs a client secret: the app starts an attempt with its loopback listener's port and a PKCE S256
 * challenge, the provider sends the browser to the Worker's callback, the Worker sends it on to the app's listener,
 * and the app exchanges the code with its verifier for the token. Shared by the Worker and the app so both sides read
 * the same paths, limits and shapes.
 */

/** The providers the Worker signs in to. Each has its own callback path, so a code can't arrive for another (RFC 9207's mix-up). */
export const SIGNIN_PROVIDERS = ['netlify', 'shopify'] as const;
export type SignInProvider = (typeof SIGNIN_PROVIDERS)[number];

export const isSignInProvider = (value: unknown): value is SignInProvider =>
  typeof value === 'string' && (SIGNIN_PROVIDERS as readonly string[]).includes(value);

/** The app's endpoints on the Worker: POST, JSON, never from a browser. */
export const SIGNIN_START_PATH = '/v1/start';
export const SIGNIN_EXCHANGE_PATH = '/v1/exchange';

/** Where the provider sends the browser back, on the Worker: one path per provider. */
export const signInCallbackPath = (provider: SignInProvider) => `/callback/${provider}`;

/** Where the Worker sends the browser on to, on the app's loopback listener: `http://127.0.0.1:<port>` and this path. */
export const loopbackCallbackPath = (provider: SignInProvider) => `/oauth/${provider}/callback`;

/** The loopback URL the Worker redirects to; nothing in a request ever changes its host or path. */
export const loopbackCallbackUrl = (provider: SignInProvider, port: number) => `http://127.0.0.1:${port}${loopbackCallbackPath(provider)}`;

/** The listener's port: an unprivileged one (RFC 8252 §7.3 has the app pick any free port). */
export const MIN_LOOPBACK_PORT = 1024;
export const MAX_LOOPBACK_PORT = 65535;

export const isLoopbackPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= MIN_LOOPBACK_PORT && value <= MAX_LOOPBACK_PORT;

/** How long an attempt lasts from its start: the browser round trip and the exchange both have to fit in it. */
export const SIGNIN_ATTEMPT_TTL_MS = 5 * 60 * 1000;

/** The most an app-facing request body may hold, in bytes. Real ones are a few hundred. */
export const MAX_SIGNIN_BODY_BYTES = 4096;

/** `state`: 32 random bytes, base64url without padding. */
export const SIGNIN_STATE_RE = /^[A-Za-z0-9_-]{43}$/;
/** A PKCE S256 challenge: a SHA-256 digest, base64url without padding (RFC 7636 §4.2). */
export const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
/** A PKCE verifier: 43 to 128 unreserved characters (RFC 7636 §4.1). */
export const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
/** An authorization code as the Worker accepts one: bounded, printable, no spaces. */
export const AUTHORIZATION_CODE_RE = /^[\x21-\x7e]{1,512}$/;

/**
 * A Shopify store's own hostname, `<handle>.myshopify.com`, in lower case: one DNS label of letters, digits and inner
 * hyphens before the fixed domain. No port, path, credentials, IP address, subdomain or other domain fits, so the
 * Worker only ever sends the browser, and the client secret, to Shopify's own hosts.
 */
export const SHOPIFY_SHOP_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/;

/**
 * A store hostname as given, in any case, lower-cased; null when it isn't one (SHOPIFY_SHOP_RE). It must be the store's
 * original myshopify.com host, the one Shopify names in its callback: a store that has since taken another
 * myshopify.com name still signs in under its first, and a callback naming another host than the start is refused.
 */
export function shopifyShop(value: unknown): string | null {
  // Checked as given, ASCII only, before lower-casing, so no other character can lower-case its way into a match.
  if (typeof value !== 'string' || !new RegExp(SHOPIFY_SHOP_RE.source, 'i').test(value)) return null;
  return value.toLowerCase();
}

/**
 * The access a Shopify sign-in asks for: the Storefront API's catalogue (products, collections, availability and tags)
 * and carts. Fixed here, not chosen per request, so the merchant always sees the same consent screen. The Admin token
 * is for creating a Storefront access token, which can carry only the scopes granted here.
 */
export const SHOPIFY_SCOPES = [
  'unauthenticated_read_product_listings',
  'unauthenticated_read_product_inventory',
  'unauthenticated_read_product_tags',
  'unauthenticated_read_checkouts',
  'unauthenticated_write_checkouts'
] as const;

interface SignInStartFields {
  port: number;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
}

/**
 * POST SIGNIN_START_PATH. A Shopify sign-in names the store by its original myshopify.com host (shopifyShop); its OAuth
 * endpoints are on that host.
 */
export type SignInStartRequest =
  (SignInStartFields & { provider: 'netlify' }) | (SignInStartFields & { provider: 'shopify'; shop: string });

export interface SignInStartResponse {
  /** The attempt's `state`; the app checks the one its listener receives against it. */
  state: string;
  /** Where to send the user's browser. */
  authorizeUrl: string;
  /** When the attempt expires, in milliseconds since the epoch. */
  expiresAt: number;
}

/** POST SIGNIN_EXCHANGE_PATH, with what the app's listener received and the verifier it kept. */
export interface SignInExchangeRequest {
  provider: SignInProvider;
  state: string;
  code: string;
  codeVerifier: string;
}

export interface SignInExchangeResponse {
  provider: SignInProvider;
  accessToken: string;
  tokenType: string;
  /** The scopes the provider granted, as it lists them, when it says (Shopify does: comma-separated). */
  scope?: string;
  /** How long the token lasts from the exchange, in seconds, when the provider says (Shopify's expiring tokens). */
  expiresIn?: number;
}

/** Why the Worker refused a request, in every refusal's JSON body (`{ error }`). */
export type SignInError =
  | 'invalid_request'
  | 'unsupported_provider'
  | 'provider_unavailable'
  | 'invalid_state'
  | 'invalid_grant'
  | 'exchange_failed'
  | 'browser_request'
  | 'too_large'
  | 'rate_limited'
  | 'insecure_transport'
  | 'unavailable'
  | 'not_found';
