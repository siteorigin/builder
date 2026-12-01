/**
 * The sign-in Worker's contract with the app (signin/README.md). The Worker completes OAuth sign-in for hosts whose
 * token exchange needs a client secret: the app starts an attempt with its loopback listener's port and a PKCE S256
 * challenge, the provider sends the browser to the Worker's callback, the Worker sends it on to the app's listener,
 * and the app exchanges the code with its verifier for the token. Shared by the Worker and the app so both sides read
 * the same paths, limits and shapes.
 */

/** The providers the Worker signs in to. Each has its own callback path, so a code can't arrive for another (RFC 9207's mix-up). */
export const SIGNIN_PROVIDERS = ['netlify'] as const;
export type SignInProvider = (typeof SIGNIN_PROVIDERS)[number];

export const isSignInProvider = (value: unknown): value is SignInProvider => typeof value === 'string' && (SIGNIN_PROVIDERS as readonly string[]).includes(value);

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

export const isLoopbackPort = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= MIN_LOOPBACK_PORT && value <= MAX_LOOPBACK_PORT;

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

/** POST SIGNIN_START_PATH. */
export interface SignInStartRequest {
  provider: SignInProvider;
  port: number;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
}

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
