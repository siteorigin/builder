import type { SignInProvider } from '../../src/shared/signin/protocol';
import type { Env } from './config';

/**
 * The providers the Worker exchanges codes with. Their endpoints are fixed here, never configurable, so the client
 * secret only ever goes to the provider's own token endpoint.
 */
interface Provider {
  authorizeUrl: string;
  tokenUrl: string;
  credentials(env: Env): { clientId: string; clientSecret: string } | null;
}

const PROVIDERS: Record<SignInProvider, Provider> = {
  // Netlify's OAuth applications (https://app.netlify.com/user/applications). Its tokens don't expire, and it sends
  // no refresh token.
  netlify: {
    authorizeUrl: 'https://app.netlify.com/authorize',
    tokenUrl: 'https://api.netlify.com/oauth/token',
    credentials: (env) => pair(env.NETLIFY_CLIENT_ID, env.NETLIFY_CLIENT_SECRET)
  }
};

function pair(clientId: string | undefined, clientSecret: string | undefined) {
  const id = clientId?.trim();
  const secret = clientSecret?.trim();
  return id && secret ? { clientId: id, clientSecret: secret } : null;
}

/** The provider's client credentials, or null when its secrets aren't set. */
export const providerCredentials = (provider: SignInProvider, env: Env) => PROVIDERS[provider].credentials(env);

/**
 * Where the user's browser goes to authorize. The app's PKCE challenge goes to the provider too: where the provider
 * honours PKCE, it binds the code to the app's verifier as well as the Worker's own check does.
 */
export function authorizeUrl(provider: SignInProvider, clientId: string, redirectUri: string, state: string, codeChallenge: string): string {
  const url = new URL(PROVIDERS[provider].authorizeUrl);
  url.search = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state, code_challenge: codeChallenge, code_challenge_method: 'S256' }).toString();
  return url.toString();
}

/** How long the provider has to answer the exchange. */
const EXCHANGE_TIMEOUT_MS = 10_000;
/** The most of the provider's answer read, and the longest token passed on. */
const MAX_TOKEN_RESPONSE_BYTES = 16_384;
const MAX_TOKEN_LENGTH = 4096;

export type TokenResult = { ok: true; accessToken: string; tokenType: string } | { ok: false };

/**
 * Exchange a code for a token at the provider's token endpoint. Nothing of the provider's answer but the token and
 * its type is read or passed on, and a refusal says only that it failed.
 */
export async function exchangeCode(provider: SignInProvider, credentials: { clientId: string; clientSecret: string }, code: string, codeVerifier: string, redirectUri: string): Promise<TokenResult> {
  let response: Response;
  try {
    response = await fetch(PROVIDERS[provider].tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        code_verifier: codeVerifier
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
    const body = JSON.parse(text) as { access_token?: unknown; token_type?: unknown };
    const accessToken = body.access_token;
    if (typeof accessToken !== 'string' || !/^[\x21-\x7e]+$/.test(accessToken) || accessToken.length > MAX_TOKEN_LENGTH) return { ok: false };
    const tokenType = typeof body.token_type === 'string' && /^[A-Za-z]{1,32}$/.test(body.token_type) ? body.token_type : 'Bearer';
    return { ok: true, accessToken, tokenType };
  } catch {
    return { ok: false };
  }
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
