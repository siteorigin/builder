import { SIGNIN_ATTEMPT_TTL_MS } from '../../src/shared/signin/protocol';
import type { CodeClaim, SignInAttempt } from './attempt';
import type { OutcomeCounts } from './outcomes';

/** What the Worker and its objects are given: wrangler.toml's bindings and vars, and the secrets (README.md). */
export interface Env {
  ATTEMPTS: DurableObjectNamespace<SignInAttempt>;
  CODES: DurableObjectNamespace<CodeClaim>;
  OUTCOMES: DurableObjectNamespace<OutcomeCounts>;
  START_LIMITER: RateLimit;
  EXCHANGE_LIMITER: RateLimit;
  CALLBACK_LIMITER: RateLimit;
  /**
   * The Worker's public origin, such as `https://signin.example.com`, set in production. Provider callback URIs are
   * built on it, never on the request's host, and only it is served. Unset (local development, tests), the request's
   * own origin is used.
   */
  SIGNIN_ORIGIN?: string;
  /** How long an attempt lasts, in milliseconds; at most five minutes, which is also the default. For tests. */
  ATTEMPT_TTL_MS?: string;
  /** Netlify's OAuth application (README.md). Secrets: never in wrangler.toml. */
  NETLIFY_CLIENT_ID?: string;
  NETLIFY_CLIENT_SECRET?: string;
  /** Shopify's OAuth app (README.md): its client ID and secret, which also signs Shopify's callbacks. Secrets. */
  SHOPIFY_CLIENT_ID?: string;
  SHOPIFY_CLIENT_SECRET?: string;
  /** Reads the outcome counts (`GET /v1/outcomes`). A secret; unset, the counts can't be read over HTTP. */
  STATS_TOKEN?: string;
}

/** How long a new attempt lasts: ATTEMPT_TTL_MS when it is a whole number of milliseconds up to five minutes. */
export function attemptTtlMs(env: Env): number {
  const raw = env.ATTEMPT_TTL_MS?.trim();
  if (!raw || !/^\d{1,9}$/.test(raw)) return SIGNIN_ATTEMPT_TTL_MS;
  const value = Number(raw);
  return value >= 1 && value <= SIGNIN_ATTEMPT_TTL_MS ? value : SIGNIN_ATTEMPT_TTL_MS;
}

/**
 * SIGNIN_ORIGIN as a canonical origin, null when it is unset, or `false` when it is set to something that is not an
 * HTTPS origin (or HTTP on a loopback name, for local runs). A bad value never falls back to the request's host: the
 * Worker then serves nothing.
 */
export function signInOrigin(env: Env): string | null | false {
  const raw = env.SIGNIN_ORIGIN?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const local = url.protocol === 'http:' && isLoopbackName(url.hostname);
    if ((url.protocol !== 'https:' && !local) || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
      return false;
    return url.origin;
  } catch {
    return false;
  }
}

/** A name only this machine answers: `localhost`, a name under it, or 127.0.0.1. Plain HTTP is allowed only there. */
export const isLoopbackName = (hostname: string) => /(^|\.)localhost$|^127\.0\.0\.1$/i.test(hostname);

/** The shortest STATS_TOKEN the Worker accepts, in characters. */
export const MIN_STATS_TOKEN_LENGTH = 32;
