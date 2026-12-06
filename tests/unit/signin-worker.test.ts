import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Response as SimulatedResponse, type Request as SimulatedRequest } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unstable_startWorker } from 'wrangler';
import {
  MAX_SIGNIN_BODY_BYTES,
  SHOPIFY_SCOPES,
  SIGNIN_EXCHANGE_PATH,
  SIGNIN_START_PATH,
  type SignInStartResponse
} from '../../src/shared/signin/protocol';

/**
 * The sign-in Worker (signin/) run in Cloudflare's local simulator, offline, as the relay's tests run the relay. Its
 * outbound fetches go to a fake Netlify and a fake Shopify in this process, which issue codes from a fake authorize
 * step and exchange them like the real token endpoints; any other address the Worker tries is recorded and refused.
 */

const CLIENT_ID = 'test-client-id';
const CLIENT_SECRET = 'test-client-secret-0123456789';
const SHOPIFY_CLIENT_ID = 'test-shopify-client-id';
const SHOPIFY_CLIENT_SECRET = 'test-shopify-client-secret-0123456789';
const STATS_TOKEN = 'signin-test-stats-token-0123456789abcdef';
const TOKEN_URL = 'https://api.netlify.com/oauth/token';
const SHOP = 'example-store.myshopify.com';

type Worker = Awaited<ReturnType<typeof unstable_startWorker>>;

/** Netlify as the Worker sees it: the codes its authorize step issued, and every token request it received. */
class FakeNetlify {
  readonly codes = new Map<string, { redirectUri: string }>();
  readonly tokenRequests: Array<Record<string, string>> = [];
  readonly unexpected: string[] = [];
  /** When set, the token endpoint refuses every exchange, as Netlify does a code it no longer honours. */
  refuse = false;

  /** The user approves on Netlify's authorize page: a code for that request, as the redirect back would carry it. */
  authorize(authorizeUrl: string): { code: string; state: string; redirectUri: string } {
    const url = new URL(authorizeUrl);
    expect(url.origin + url.pathname).toBe('https://app.netlify.com/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
    // Netlify takes no PKCE, so none goes to its authorize page.
    expect(url.searchParams.has('code_challenge')).toBe(false);
    expect(url.searchParams.has('code_challenge_method')).toBe(false);
    const code = `code-${randomBytes(12).toString('hex')}`;
    const redirectUri = url.searchParams.get('redirect_uri')!;
    this.codes.set(code, { redirectUri });
    return { code, state: url.searchParams.get('state')!, redirectUri };
  }

  readonly outbound = async (request: SimulatedRequest): Promise<SimulatedResponse> => {
    if (request.url !== TOKEN_URL || request.method !== 'POST') {
      this.unexpected.push(`${request.method} ${request.url}`);
      return new SimulatedResponse('no', { status: 599 });
    }
    const form = Object.fromEntries(new URLSearchParams(await request.text()));
    this.tokenRequests.push(form);
    const issued = this.codes.get(form.code);
    this.codes.delete(form.code);
    const valid =
      !this.refuse &&
      issued &&
      form.grant_type === 'authorization_code' &&
      form.client_id === CLIENT_ID &&
      form.client_secret === CLIENT_SECRET &&
      form.redirect_uri === issued.redirectUri &&
      // As the real Netlify does (#2627): a code exchanged with any code_verifier is refused, since it stored none.
      !('code_verifier' in form);
    if (!valid)
      return SimulatedResponse.json(
        { error: 'invalid_grant', error_description: 'The provided authorization grant is invalid.' },
        { status: 401 }
      );
    return SimulatedResponse.json({ access_token: `token-for-${form.code}`, token_type: 'Bearer', created_at: 1 });
  };
}

/** A Shopify store as the Worker sees it: the codes its authorize page issued, and every token request it received. */
class FakeShopify {
  /** Each issued code and the store that issued it. */
  readonly codes = new Map<string, string>();
  readonly tokenRequests: Array<{ url: string; form: Record<string, string> }> = [];
  readonly unexpected: string[] = [];
  /** How the token endpoint answers: a token with its scope and lifetime, a bare token, a refusal, or a redirect. */
  answer: 'token' | 'bare' | 'refuse' | 'redirect' = 'token';

  /** The merchant approves on their store's authorize page: the callback's parameters Shopify signs and sends back. */
  authorize(authorizeUrl: string) {
    const url = new URL(authorizeUrl);
    expect(url.protocol).toBe('https:');
    expect(url.port).toBe('');
    expect(url.pathname).toBe('/admin/oauth/authorize');
    // Shopify takes no PKCE: the Worker sends only what Shopify's authorize page reads.
    expect([...url.searchParams.keys()].sort()).toEqual(['client_id', 'redirect_uri', 'scope', 'state']);
    expect(url.searchParams.get('client_id')).toBe(SHOPIFY_CLIENT_ID);
    expect(url.searchParams.get('scope')).toBe(SHOPIFY_SCOPES.join(','));
    const shop = url.hostname;
    const code = randomBytes(16).toString('hex');
    this.codes.set(code, shop);
    const state = url.searchParams.get('state')!;
    // `host` is the store's admin address in base64, padded: it carries `=` into the signed message.
    const host = Buffer.from(`admin.shopify.com/store/${shop.split('.')[0]}`).toString('base64');
    const params: Record<string, string> = { code, host, shop, state, timestamp: String(Math.floor(Date.now() / 1000)) };
    return { code, state, shop, redirectUri: url.searchParams.get('redirect_uri')!, params };
  }

  readonly outbound = async (request: SimulatedRequest): Promise<SimulatedResponse> => {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.protocol !== 'https:' || url.pathname !== '/admin/oauth/access_token' || url.search) {
      this.unexpected.push(`${request.method} ${request.url}`);
      return new SimulatedResponse('no', { status: 599 });
    }
    const form = Object.fromEntries(new URLSearchParams(await request.text()));
    this.tokenRequests.push({ url: request.url, form });
    const issuedBy = this.codes.get(form.code);
    this.codes.delete(form.code);
    if (this.answer === 'redirect') return new SimulatedResponse(null, { status: 307, headers: { location: 'https://evil.test/steal' } });
    const valid =
      this.answer !== 'refuse' &&
      issuedBy === url.hostname &&
      form.client_id === SHOPIFY_CLIENT_ID &&
      form.client_secret === SHOPIFY_CLIENT_SECRET &&
      form.expiring === '1';
    if (!valid)
      return SimulatedResponse.json(
        { error: 'invalid_request', error_description: 'The authorization code was not found or was already used' },
        { status: 400 }
      );
    if (this.answer === 'bare') return SimulatedResponse.json({ access_token: `shpat_${form.code}` });
    return SimulatedResponse.json({
      access_token: `shpat_${form.code}`,
      scope: SHOPIFY_SCOPES.join(','),
      expires_in: 3599,
      refresh_token: `shprt_${form.code}`,
      refresh_token_expires_in: 7775999
    });
  };
}

/**
 * Form-encode as Shopify's library does when it forms the signed message, written out byte by byte rather than with
 * URLSearchParams, so the test doesn't share the Worker's serializer: letters, digits and `*-._` stay, a space is
 * `%20`, and every other byte of the UTF-8 is `%XX`.
 */
const shopifyEncode = (text: string) =>
  [...Buffer.from(text, 'utf8')]
    .map((byte) =>
      /[A-Za-z0-9*\-._]/.test(String.fromCharCode(byte))
        ? String.fromCharCode(byte)
        : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
    )
    .join('');

type ShopifyParams = Record<string, string> | Array<[string, string]>;
const entriesOf = (params: ShopifyParams) => (Array.isArray(params) ? params : Object.entries(params));

/**
 * Shopify's signature: HMAC-SHA256, in hex, of every parameter but `hmac` and `signature`, sorted by name as its
 * library sorts them (`localeCompare`) and encoded. A list may name a parameter twice, signed as given.
 */
function shopifyHmac(params: ShopifyParams, secret = SHOPIFY_CLIENT_SECRET): string {
  const message = entriesOf(params)
    .filter(([name]) => name !== 'hmac' && name !== 'signature')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${shopifyEncode(name)}=${shopifyEncode(value)}`)
    .join('&');
  return createHmac('sha256', secret).update(message).digest('hex');
}

/** A callback query as Shopify sends it: the parameters, signed (unless `hmac` is given), in no particular order. */
function shopifyQuery(params: ShopifyParams, hmac: string | null = shopifyHmac(params)): string {
  const entries = [...entriesOf(params)].reverse();
  return new URLSearchParams(hmac === null ? entries : [['hmac', hmac], ...entries]).toString();
}

const pkce = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
const newVerifier = () => randomBytes(32).toString('base64url');

/** A client address no other request uses, so the per-address limits only bite when a test means them to. */
const randomAddress = () => `10.${[...randomBytes(3)].join('.')}`;

class SignIn {
  constructor(
    readonly worker: Worker,
    readonly netlify: FakeNetlify,
    readonly shopify: FakeShopify
  ) {}

  /** An app-facing call, as the app's main process makes it (no browser headers). */
  async post(path: string, body: unknown, headers: Record<string, string> = {}) {
    const response = await this.worker.fetch(`http://signin.localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': randomAddress(), ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text ? (JSON.parse(text) as Record<string, unknown>) : null };
  }

  /** The browser arriving at the callback. Over a real connection with redirects not followed, as a browser sees the 302. */
  async callback(path: string, address = randomAddress()): Promise<Response> {
    return fetch(new URL(path, await this.worker.url), { redirect: 'manual', headers: { 'cf-connecting-ip': address } });
  }

  async start(port = 49152, verifier = newVerifier(), provider = 'netlify') {
    const started = await this.post(SIGNIN_START_PATH, { provider, port, codeChallenge: pkce(verifier), codeChallengeMethod: 'S256' });
    return { ...started, verifier, start: started.body as unknown as SignInStartResponse };
  }

  async startShopify(shop: unknown = SHOP, port = 49152, verifier = newVerifier()) {
    const started = await this.post(SIGNIN_START_PATH, {
      provider: 'shopify',
      shop,
      port,
      codeChallenge: pkce(verifier),
      codeChallengeMethod: 'S256'
    });
    return { ...started, verifier, start: started.body as unknown as SignInStartResponse };
  }

  /** Start a Shopify sign-in and approve it on the fake store; the callback is the test's to send. */
  async approveShopify(port = 49152, shop = SHOP) {
    const started = await this.startShopify(shop, port);
    expect(started.status).toBe(200);
    return { ...started, ...this.shopify.authorize(started.start.authorizeUrl) };
  }

  /** Start, approve on the fake store, and follow the browser through Shopify's signed callback. */
  async throughShopifyCallback(port = 49152) {
    const approved = await this.approveShopify(port);
    const response = await this.callback(`/callback/shopify?${shopifyQuery(approved.params)}`);
    await response.arrayBuffer();
    return { ...approved, response };
  }

  /** Start, approve on the fake Netlify, and follow the browser through the callback; the app's listener gets `location`. */
  async throughCallback(port = 49152) {
    const started = await this.start(port);
    expect(started.status).toBe(200);
    const approved = this.netlify.authorize(started.start.authorizeUrl);
    const response = await this.callback(`/callback/netlify?code=${encodeURIComponent(approved.code)}&state=${approved.state}`);
    await response.arrayBuffer();
    return { ...started, ...approved, response };
  }

  exchange(body: Record<string, unknown>, headers: Record<string, string> = {}) {
    return this.post(SIGNIN_EXCHANGE_PATH, { provider: 'netlify', ...body }, headers);
  }

  /** The stored outcome rows, exactly as the Worker keeps them. */
  async outcomeRows(): Promise<Array<Record<string, unknown>>> {
    const response = await this.worker.fetch('http://signin.localhost/v1/outcomes', {
      headers: { authorization: `Bearer ${STATS_TOKEN}` }
    });
    return ((await response.json()) as { counts: Array<Record<string, unknown>> }).counts;
  }

  /** Outcome totals by label, once `ready` holds for them: counts are written after the answer goes out. */
  async outcomes(ready: (totals: Record<string, number>) => boolean = () => true): Promise<Record<string, number>> {
    for (let tries = 0; ; tries++) {
      const totals: Record<string, number> = {};
      for (const row of await this.outcomeRows())
        totals[row.outcome as string] = (totals[row.outcome as string] ?? 0) + (row.count as number);
      if (ready(totals) || tries >= 100) return totals;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

async function startSignIn(vars: Record<string, string> = {}): Promise<SignIn> {
  const netlify = new FakeNetlify();
  const shopify = new FakeShopify();
  const bindings: Record<string, { type: 'plain_text' | 'secret_text'; value: string }> = {
    NETLIFY_CLIENT_ID: { type: 'secret_text', value: CLIENT_ID },
    NETLIFY_CLIENT_SECRET: { type: 'secret_text', value: CLIENT_SECRET },
    SHOPIFY_CLIENT_ID: { type: 'secret_text', value: SHOPIFY_CLIENT_ID },
    SHOPIFY_CLIENT_SECRET: { type: 'secret_text', value: SHOPIFY_CLIENT_SECRET },
    STATS_TOKEN: { type: 'secret_text', value: STATS_TOKEN }
  };
  // Every store's endpoints go to the fake Shopify; everything else to the fake Netlify, which refuses what isn't its own.
  const outbound = (request: SimulatedRequest) =>
    new URL(request.url).hostname.endsWith('.myshopify.com') ? shopify.outbound(request) : netlify.outbound(request);
  for (const [name, value] of Object.entries(vars)) bindings[name] = { type: 'plain_text', value };
  const worker = await unstable_startWorker({
    config: 'signin/wrangler.toml',
    bindings,
    dev: {
      server: { hostname: '127.0.0.1', port: 0 },
      inspector: false,
      watch: false,
      persist: false,
      logLevel: 'none',
      outboundService: outbound as never
    }
  });
  await worker.ready;
  return new SignIn(worker, netlify, shopify);
}

let signIn: SignIn;
beforeAll(async () => {
  signIn = await startSignIn();
}, 60_000);
afterAll(() => signIn?.worker.dispose());

function expectPrivate(headers: Headers) {
  expect(headers.get('cache-control')).toBe('no-store');
  expect(headers.get('referrer-policy')).toBe('no-referrer');
  expect(headers.get('x-content-type-options')).toBe('nosniff');
  expect(headers.get('content-security-policy')).toMatch(/^default-src 'none';/);
}

describe('a sign-in', () => {
  it('starts, sends the browser to the app’s loopback listener, and exchanges the code for the token once', async () => {
    const before = await signIn.outcomes();
    const flow = await signIn.throughCallback(51234);
    expectPrivate(flow.headers);
    expect(flow.start.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(flow.state).toBe(flow.start.state);
    // Five minutes from the start, give or take the request's own time.
    expect(Math.abs(flow.start.expiresAt - (Date.now() + 5 * 60_000))).toBeLessThan(10_000);
    // Unpinned (no SIGNIN_ORIGIN), the callback URI is on the origin the app called (plain HTTP only on a loopback name).
    expect(flow.redirectUri).toBe('http://signin.localhost/callback/netlify');

    expect(flow.response.status).toBe(302);
    expectPrivate(flow.response.headers);
    const location = new URL(flow.response.headers.get('location')!);
    expect(location.origin).toBe('http://127.0.0.1:51234');
    expect(location.pathname).toBe('/oauth/netlify/callback');
    expect(Object.fromEntries(location.searchParams)).toEqual({ code: flow.code, state: flow.state });

    const requestsBefore = signIn.netlify.tokenRequests.length;
    const exchanged = await signIn.exchange({ state: flow.state, code: flow.code, codeVerifier: flow.verifier });
    expect(exchanged.status).toBe(200);
    expectPrivate(exchanged.headers);
    expect(exchanged.body).toEqual({ provider: 'netlify', accessToken: `token-for-${flow.code}`, tokenType: 'Bearer' });
    expect(signIn.netlify.tokenRequests.slice(requestsBefore)).toEqual([
      {
        grant_type: 'authorization_code',
        code: flow.code,
        redirect_uri: flow.redirectUri,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET
      }
    ]);

    // The attempt is gone: the same exchange again never reaches Netlify.
    const again = await signIn.exchange({ state: flow.state, code: flow.code, codeVerifier: flow.verifier });
    expect(again).toMatchObject({ status: 400, body: { error: 'invalid_state' } });
    expect(signIn.netlify.tokenRequests.length).toBe(requestsBefore + 1);
    expect(signIn.netlify.unexpected).toEqual([]);

    const delta = (totals: Record<string, number>, label: string) => (totals[label] ?? 0) - (before[label] ?? 0);
    const after = await signIn.outcomes((totals) => delta(totals, 'exchange:invalid_state') >= 1);
    expect((after['start:ok'] ?? 0) - (before['start:ok'] ?? 0)).toBe(1);
    expect((after['callback:redirected'] ?? 0) - (before['callback:redirected'] ?? 0)).toBe(1);
    expect((after['exchange:ok'] ?? 0) - (before['exchange:ok'] ?? 0)).toBe(1);
    expect((after['exchange:invalid_state'] ?? 0) - (before['exchange:invalid_state'] ?? 0)).toBe(1);
  });

  it('passes a denial on to the app as a fixed value and ends the attempt', async () => {
    const started = await signIn.start(50000);
    const response = await signIn.callback(
      `/callback/netlify?error=access_denied&error_description=${encodeURIComponent('<script>')}&state=${started.start.state}`
    );
    expect(response.status).toBe(302);
    expect(Object.fromEntries(new URL(response.headers.get('location')!).searchParams)).toEqual({
      error: 'access_denied',
      state: started.start.state
    });
    const odd = await signIn.start(50000);
    const other = await signIn.callback(`/callback/netlify?error=${encodeURIComponent('https://evil.test')}&state=${odd.start.state}`);
    expect(new URL(other.headers.get('location')!).searchParams.get('error')).toBe('server_error');
    expect((await signIn.callback(`/callback/netlify?code=late&state=${started.start.state}`)).status).toBe(400);
  });
});

describe('the callback', () => {
  it('refuses a replayed callback, and the original exchange still works', async () => {
    const flow = await signIn.throughCallback();
    expect(flow.response.status).toBe(302);
    const replay = await signIn.callback(`/callback/netlify?code=${encodeURIComponent(flow.code)}&state=${flow.state}`);
    expect(replay.status).toBe(400);
    expect(replay.headers.get('location')).toBeNull();
    expectPrivate(replay.headers);
    // Another code under the same state is refused too: the first callback pinned its code.
    const swapped = await signIn.callback(`/callback/netlify?code=other-code&state=${flow.state}`);
    expect(swapped.status).toBe(400);
    const exchanged = await signIn.exchange({ state: flow.state, code: flow.code, codeVerifier: flow.verifier });
    expect(exchanged.status).toBe(200);
  });

  it('refuses an unknown or malformed state, a duplicated parameter, and a missing code', async () => {
    const unknown = randomBytes(32).toString('base64url');
    expect((await signIn.callback(`/callback/netlify?code=abc&state=${unknown}`)).status).toBe(400);
    expect((await signIn.callback('/callback/netlify?code=abc&state=short')).status).toBe(400);
    const started = await signIn.start();
    expect((await signIn.callback(`/callback/netlify?code=a&code=b&state=${started.start.state}`)).status).toBe(400);
    expect((await signIn.callback(`/callback/netlify?state=${started.start.state}`)).status).toBe(400);
  });

  it('serves a self-contained page when it refuses, loading nothing from anywhere', async () => {
    const response = await signIn.callback(`/callback/netlify?code=abc&state=${randomBytes(32).toString('base64url')}`);
    const html = await response.text();
    expect(response.headers.get('content-type')).toMatch(/^text\/html/);
    expect(response.headers.get('content-security-policy')).toMatch(/default-src 'none'/);
    // The app's mark is drawn in the page; its fills refer only to its own definitions (`url(#…)`).
    expect(html).not.toMatch(/<script|<link|<img|src=|href=|url\((?!#)/i);
    expect(html).toMatch(/<p class="brand"><svg class="mark"[^>]*aria-hidden="true"/);
  });

  it('names the provider and the way on in each page, and never what the link carried', async () => {
    const code = `code-${randomBytes(8).toString('hex')}`;
    const state = randomBytes(32).toString('base64url');
    const expired = await signIn.callback(`/callback/netlify?code=${code}&state=${state}`);
    const html = await expired.text();
    expect(expired.status).toBe(400);
    expect(html).toContain('<title>Netlify sign-in ended · SiteOrigin Builder</title>');
    expect(html).toContain('<h1>This Netlify sign-in link isn’t active</h1>');
    expect(html).toContain('nothing was connected');
    expect(html).toContain('You can close this tab, then start signing in to Netlify again from SiteOrigin Builder.');
    expect(html).not.toContain(code);
    expect(html).not.toContain(state);

    // A link used twice: check the connection before starting again.
    const flow = await signIn.throughCallback();
    const again = await signIn.callback(`/callback/netlify?code=${encodeURIComponent(flow.code)}&state=${flow.state}`);
    const used = await again.text();
    expect(again.status).toBe(400);
    expect(used).toContain('<h1>This Netlify sign-in link was already used</h1>');
    expect(used).toContain('Check your Netlify connection in SiteOrigin Builder.');

    // Anything but GET at the callback is refused as the page, saying what it allows.
    const posted = await signIn.worker.fetch('http://signin.localhost/callback/netlify', { method: 'POST' });
    expect(posted.status).toBe(405);
    expect(posted.headers.get('allow')).toBe('GET');
    expect(await posted.text()).toContain('<title>Netlify sign-in request refused · SiteOrigin Builder</title>');
  });

  it('refuses a callback at another provider’s path and keeps the attempt for its own', async () => {
    // A provider the Worker doesn't have has no callback at all.
    const flow = await signIn.start();
    const approved = signIn.netlify.authorize(flow.start.authorizeUrl);
    const wrong = await signIn.callback(`/callback/github?code=${approved.code}&state=${approved.state}`);
    expect(wrong.status).toBe(404);
    expect(wrong.headers.get('location')).toBeNull();
    // Another provider's callback, even one Shopify signed, never reaches a Netlify attempt.
    const params = {
      code: approved.code,
      host: 'aG9zdA',
      shop: SHOP,
      state: approved.state,
      timestamp: String(Math.floor(Date.now() / 1000))
    };
    const crossed = await signIn.callback(`/callback/shopify?${shopifyQuery(params)}`);
    expect(crossed.status).toBe(400);
    expect(crossed.headers.get('location')).toBeNull();
    const right = await signIn.callback(`/callback/netlify?code=${approved.code}&state=${approved.state}`);
    expect(right.status).toBe(302);
  });

  it('pins a code to the attempt it came back for: a code taken from one sign-in can’t finish another', async () => {
    const victim = await signIn.throughCallback(41000);
    expect(victim.response.status).toBe(302);
    // Someone who has the victim's code starts their own attempt and brings the code to its callback.
    const other = await signIn.start(42000);
    const stolen = await signIn.callback(`/callback/netlify?code=${encodeURIComponent(victim.code)}&state=${other.start.state}`);
    expect(stolen.status).toBe(400);
    expect(stolen.headers.get('location')).toBeNull();
    const requests = signIn.netlify.tokenRequests.length;
    expect(await signIn.exchange({ state: other.start.state, code: victim.code, codeVerifier: other.verifier })).toMatchObject({
      status: 400,
      body: { error: 'invalid_grant' }
    });
    expect(signIn.netlify.tokenRequests.length).toBe(requests);
    // The victim's own sign-in finishes.
    expect((await signIn.exchange({ state: victim.state, code: victim.code, codeVerifier: victim.verifier })).status).toBe(200);
  });

  it('never burns a code on a callback whose state is wrong', async () => {
    const started = await signIn.start(43000);
    const approved = signIn.netlify.authorize(started.start.authorizeUrl);
    // The code arrives first with a state that isn't live (mistyped, spent or someone else's)...
    expect((await signIn.callback(`/callback/netlify?code=${approved.code}&state=${randomBytes(32).toString('base64url')}`)).status).toBe(
      400
    );
    // ...and still works with its own.
    const response = await signIn.callback(`/callback/netlify?code=${approved.code}&state=${approved.state}`);
    expect(response.status).toBe(302);
    expect((await signIn.exchange({ state: approved.state, code: approved.code, codeVerifier: started.verifier })).status).toBe(200);
  });

  it('takes a code or a denial, never both, and never an empty denial', async () => {
    const started = await signIn.start();
    const approved = signIn.netlify.authorize(started.start.authorizeUrl);
    expect((await signIn.callback(`/callback/netlify?code=${approved.code}&error=access_denied&state=${approved.state}`)).status).toBe(400);
    expect((await signIn.callback(`/callback/netlify?error=&state=${approved.state}`)).status).toBe(400);
    // Neither touched the attempt.
    expect((await signIn.callback(`/callback/netlify?code=${approved.code}&state=${approved.state}`)).status).toBe(302);
  });

  it('never redirects anywhere a request names', async () => {
    const flow = await signIn.start(40000);
    const approved = signIn.netlify.authorize(flow.start.authorizeUrl);
    const response = await signIn.callback(
      `/callback/netlify?code=${approved.code}&state=${approved.state}&next=https://evil.test/&redirect_uri=https://evil.test/`
    );
    expect(new URL(response.headers.get('location')!).origin).toBe('http://127.0.0.1:40000');
    expect(response.headers.get('location')).not.toContain('evil');
  });
});

describe('the exchange', () => {
  it('refuses a wrong verifier without burning the attempt or calling Netlify', async () => {
    const flow = await signIn.throughCallback();
    const requests = signIn.netlify.tokenRequests.length;
    const wrong = await signIn.exchange({ state: flow.state, code: flow.code, codeVerifier: newVerifier() });
    expect(wrong).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
    const wrongCode = await signIn.exchange({ state: flow.state, code: 'another-code', codeVerifier: flow.verifier });
    expect(wrongCode).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
    expect(signIn.netlify.tokenRequests.length).toBe(requests);
    expect((await signIn.exchange({ state: flow.state, code: flow.code, codeVerifier: flow.verifier })).status).toBe(200);
  });

  it('refuses an exchange before the callback, and for another provider', async () => {
    const started = await signIn.start();
    const approved = signIn.netlify.authorize(started.start.authorizeUrl);
    expect(await signIn.exchange({ state: started.start.state, code: approved.code, codeVerifier: started.verifier })).toMatchObject({
      status: 400,
      body: { error: 'invalid_grant' }
    });
    expect(
      await signIn.exchange({ provider: 'github', state: started.start.state, code: approved.code, codeVerifier: started.verifier })
    ).toMatchObject({ status: 400, body: { error: 'unsupported_provider' } });
  });

  it('answers a refused exchange with a failure and no detail, and the attempt is spent', async () => {
    const flow = await signIn.throughCallback();
    signIn.netlify.refuse = true;
    try {
      const refused = await signIn.exchange({ state: flow.state, code: flow.code, codeVerifier: flow.verifier });
      expect(refused).toMatchObject({ status: 502, body: { error: 'exchange_failed' } });
      expect(JSON.stringify(refused.body)).not.toContain('grant');
    } finally {
      signIn.netlify.refuse = false;
    }
    expect(await signIn.exchange({ state: flow.state, code: flow.code, codeVerifier: flow.verifier })).toMatchObject({
      status: 400,
      body: { error: 'invalid_state' }
    });
  });

  it('exchanges a code once when two exchanges race', async () => {
    const flow = await signIn.throughCallback();
    const requests = signIn.netlify.tokenRequests.length;
    const both = await Promise.all([0, 1].map(() => signIn.exchange({ state: flow.state, code: flow.code, codeVerifier: flow.verifier })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(signIn.netlify.tokenRequests.length).toBe(requests + 1);
  });
});

describe('starting', () => {
  it('takes only ports from 1024 to 65535', async () => {
    for (const port of [0, 80, 1023, 65536, 70000, -1, 1.5, '50000', null])
      expect((await signIn.start(port as number)).status, String(port)).toBe(400);
    for (const port of [1024, 65535]) expect((await signIn.start(port)).status, String(port)).toBe(200);
  });

  it('takes only an S256 challenge and a provider it knows', async () => {
    const base = { provider: 'netlify', port: 50000, codeChallenge: pkce(newVerifier()), codeChallengeMethod: 'S256' };
    expect((await signIn.post(SIGNIN_START_PATH, { ...base, codeChallengeMethod: 'plain' })).status).toBe(400);
    expect((await signIn.post(SIGNIN_START_PATH, { ...base, codeChallenge: 'short' })).status).toBe(400);
    expect(await signIn.post(SIGNIN_START_PATH, { ...base, provider: 'github' })).toMatchObject({
      status: 400,
      body: { error: 'unsupported_provider' }
    });
  });

  it('refuses browser requests, other content types and bodies over the cap', async () => {
    const body = { provider: 'netlify', port: 50000, codeChallenge: pkce(newVerifier()), codeChallengeMethod: 'S256' };
    for (const path of [SIGNIN_START_PATH, SIGNIN_EXCHANGE_PATH]) {
      for (const headers of [{ origin: 'https://evil.test' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'none' }] as Array<
        Record<string, string>
      >) {
        const refused = await signIn.post(path, body, headers);
        expect(refused, `${path} ${JSON.stringify(headers)}`).toMatchObject({ status: 403, body: { error: 'browser_request' } });
        expectPrivate(refused.headers);
      }
      expect((await signIn.post(path, body, { 'content-type': 'text/plain' })).status).toBe(415);
      // At the cap the body is read (and is then not valid JSON); one byte over, it isn't. 4096 bytes, written out.
      expect(MAX_SIGNIN_BODY_BYTES).toBe(4096);
      expect((await signIn.post(path, '{' + ' '.repeat(4095))).status).toBe(400);
      expect((await signIn.post(path, '{' + ' '.repeat(4096))).status).toBe(413);
      // A body sent without a length is cut off at the cap too.
      const streamed = await signIn.worker.fetch(`http://signin.localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': randomAddress() },
        body: new ReadableStream({
          start(controller) {
            for (let i = 0; i < 5; i++) controller.enqueue(new TextEncoder().encode(' '.repeat(1000)));
            controller.close();
          }
        }),
        duplex: 'half'
      } as never);
      expect(streamed.status).toBe(413);
      await streamed.arrayBuffer();
      expect((await signIn.post(path, '{not json')).status).toBe(400);
    }
    const get = await signIn.worker.fetch(`http://signin.localhost${SIGNIN_START_PATH}`);
    expect(get.status).toBe(405);
    await get.arrayBuffer();
  });

  it('limits starts and exchanges per client address', async () => {
    // The simulator's limiter counts per wall-clock minute; start well inside one so both bursts land in the same window.
    const intoMinute = Date.now() % 60_000;
    if (intoMinute > 45_000) await new Promise((resolve) => setTimeout(resolve, 60_000 - intoMinute + 100));
    const address = randomAddress();
    const statuses: number[] = [];
    // Every provider's starts count against the same limit.
    for (let i = 0; i < 12; i++) {
      const provider = i % 2 ? { provider: 'shopify', shop: SHOP } : { provider: 'netlify' };
      statuses.push(
        (
          await signIn.post(
            SIGNIN_START_PATH,
            { ...provider, port: 50000, codeChallenge: pkce(newVerifier()), codeChallengeMethod: 'S256' },
            { 'cf-connecting-ip': address }
          )
        ).status
      );
    }
    expect(statuses.slice(0, 10).every((status) => status === 200)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
    // Exchanges have their own count, shared by every provider.
    const exchanges: number[] = [];
    for (let i = 0; i < 12; i++) {
      const provider = i % 2 ? 'shopify' : 'netlify';
      exchanges.push(
        (
          await signIn.exchange(
            { provider, state: randomBytes(32).toString('base64url'), code: 'c', codeVerifier: newVerifier() },
            { 'cf-connecting-ip': address }
          )
        ).status
      );
    }
    expect(exchanges.slice(0, 10).every((status) => status === 400)).toBe(true);
    expect(exchanges.slice(10)).toEqual([429, 429]);
    // The limit is the address's own: another address still gets through.
    expect((await signIn.start()).status).toBe(200);
    // Callbacks have their own count, by the browser's address, shared by every provider.
    const callbacks: number[] = [];
    for (let i = 0; i < 22; i++) {
      const response = await signIn.callback(
        `/callback/${i % 2 ? 'shopify' : 'netlify'}?code=c${i}&state=${randomBytes(32).toString('base64url')}`,
        address
      );
      await response.arrayBuffer();
      callbacks.push(response.status);
    }
    expect(callbacks.slice(0, 20).every((status) => status === 400)).toBe(true);
    expect(callbacks.slice(20)).toEqual([429, 429]);
  }, 90_000);

  it('refuses plain HTTP anywhere but on this machine', async () => {
    const response = await signIn.worker.fetch(`http://signin.example.com${SIGNIN_START_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': randomAddress() },
      body: JSON.stringify({ provider: 'netlify', port: 50000, codeChallenge: pkce(newVerifier()), codeChallengeMethod: 'S256' })
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'insecure_transport' });
    expectPrivate(response.headers);
  });

  it('answers 503 for a provider whose secrets aren’t set', async () => {
    const bare = await startSignIn({ NETLIFY_CLIENT_SECRET: '' });
    try {
      expect(await bare.start()).toMatchObject({ status: 503, body: { error: 'provider_unavailable' } });
    } finally {
      await bare.worker.dispose();
    }
  }, 60_000);
});

describe('a Shopify sign-in', () => {
  it('starts for one store, sends the browser to the app’s listener, and exchanges the code at that store once', async () => {
    const flow = await signIn.throughShopifyCallback(51235);
    expect(flow.status).toBe(200);
    expectPrivate(flow.headers);
    // The state the app is told is the one Shopify carries back.
    expect(flow.state).toBe(flow.start.state);
    const authorize = new URL(flow.start.authorizeUrl);
    expect(authorize.origin + authorize.pathname).toBe(`https://${SHOP}/admin/oauth/authorize`);
    expect(flow.redirectUri).toBe('http://signin.localhost/callback/shopify');

    expect(flow.response.status).toBe(302);
    expectPrivate(flow.response.headers);
    const location = new URL(flow.response.headers.get('location')!);
    expect(location.origin).toBe('http://127.0.0.1:51235');
    expect(location.pathname).toBe('/oauth/shopify/callback');
    // Only the code and state reach the app: never the store's signature, host or timestamp.
    expect(Object.fromEntries(location.searchParams)).toEqual({ code: flow.code, state: flow.state });

    const requestsBefore = signIn.shopify.tokenRequests.length;
    const exchanged = await signIn.exchange({ provider: 'shopify', state: flow.state, code: flow.code, codeVerifier: flow.verifier });
    expect(exchanged.status).toBe(200);
    expectPrivate(exchanged.headers);
    // The token, its kind, what Shopify granted and how long it lasts; never the refresh token, which only the secret can use.
    expect(exchanged.body).toEqual({
      provider: 'shopify',
      accessToken: `shpat_${flow.code}`,
      tokenType: 'Shopify',
      scope: SHOPIFY_SCOPES.join(','),
      expiresIn: 3599
    });
    expect(signIn.shopify.tokenRequests.slice(requestsBefore)).toEqual([
      {
        url: `https://${SHOP}/admin/oauth/access_token`,
        form: { client_id: SHOPIFY_CLIENT_ID, client_secret: SHOPIFY_CLIENT_SECRET, code: flow.code, expiring: '1' }
      }
    ]);

    const again = await signIn.exchange({ provider: 'shopify', state: flow.state, code: flow.code, codeVerifier: flow.verifier });
    expect(again).toMatchObject({ status: 400, body: { error: 'invalid_state' } });
    expect(signIn.shopify.tokenRequests.length).toBe(requestsBefore + 1);
    expect(signIn.shopify.unexpected).toEqual([]);
    expect(signIn.netlify.unexpected).toEqual([]);
  });

  it('signs in to the store the start named, as given in any case', async () => {
    const approved = await signIn.approveShopify(51236, 'Second-Shop.MyShopify.com');
    expect(approved.shop).toBe('second-shop.myshopify.com');
    expect(approved.params.shop).toBe('second-shop.myshopify.com');
    expect((await signIn.callback(`/callback/shopify?${shopifyQuery(approved.params)}`)).status).toBe(302);
    const requests = signIn.shopify.tokenRequests.length;
    const exchanged = await signIn.exchange({
      provider: 'shopify',
      state: approved.state,
      code: approved.code,
      codeVerifier: approved.verifier
    });
    expect(exchanged).toMatchObject({ status: 200, body: { accessToken: `shpat_${approved.code}` } });
    expect(signIn.shopify.tokenRequests.slice(requests).map((request) => request.url)).toEqual([
      'https://second-shop.myshopify.com/admin/oauth/access_token'
    ]);
  });

  it('takes only a store’s own myshopify.com host, in any case', async () => {
    const refused = [
      null,
      42,
      '',
      'example-store',
      'myshopify.com',
      '.myshopify.com',
      'example.com',
      'example-store.myshopify.com.evil.test',
      'example-store.myshopify.com.',
      'shop.example-store.myshopify.com',
      'evil.test/.myshopify.com',
      'evil.test#.myshopify.com',
      'example-store.myshopify.com:443',
      'example-store.myshopify.com/admin',
      'user@example-store.myshopify.com',
      'https://example-store.myshopify.com',
      ' example-store.myshopify.com',
      'example-store.myshopify.com\n',
      '-store.myshopify.com',
      'store-.myshopify.com',
      'exam_ple.myshopify.com',
      `${'a'.repeat(64)}.myshopify.com`,
      '127.0.0.1',
      '[::1].myshopify.com',
      // The Kelvin sign lower-cases to a plain k: it is still not a letter a store's host can have.
      'exaKmple.myshopify.com'
    ];
    for (const shop of refused)
      expect(await signIn.startShopify(shop), JSON.stringify(shop)).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
    expect(
      await signIn.post(SIGNIN_START_PATH, {
        provider: 'shopify',
        port: 50000,
        codeChallenge: pkce(newVerifier()),
        codeChallengeMethod: 'S256'
      })
    ).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
    // Netlify takes no store.
    expect(
      await signIn.post(SIGNIN_START_PATH, {
        provider: 'netlify',
        shop: SHOP,
        port: 50000,
        codeChallenge: pkce(newVerifier()),
        codeChallengeMethod: 'S256'
      })
    ).toMatchObject({ status: 400, body: { error: 'invalid_request' } });

    for (const [given, host] of [
      ['Example-Store.MyShopify.COM', 'example-store.myshopify.com'],
      ['a.myshopify.com', 'a.myshopify.com'],
      [`${'b'.repeat(63)}.myshopify.com`, `${'b'.repeat(63)}.myshopify.com`]
    ]) {
      const started = await signIn.startShopify(given);
      expect(started.status, given).toBe(200);
      expect(new URL(started.start.authorizeUrl).host).toBe(host);
    }
  });

  it('refuses a callback without Shopify’s signature or for another store, and never claims its code', async () => {
    const approved = await signIn.approveShopify(41500);
    const { params } = approved;
    const now = Math.floor(Date.now() / 1000);
    const refusals: Array<[string, string]> = [
      ['no signature', shopifyQuery(params, null)],
      ['an empty signature', shopifyQuery(params, '')],
      ['a signature by another secret', shopifyQuery(params, shopifyHmac(params, 'another-secret'))],
      ['an upper-case signature', shopifyQuery(params, shopifyHmac(params).toUpperCase())],
      ['a changed parameter', shopifyQuery({ ...params, shop: 'other-store.myshopify.com' }, shopifyHmac(params))],
      ['an added parameter', shopifyQuery({ ...params, next: 'https://evil.test/' }, shopifyHmac(params))],
      ['a signed callback for another store', shopifyQuery({ ...params, shop: 'other-store.myshopify.com' })],
      [
        'a signed callback naming no store',
        shopifyQuery({ code: params.code, host: params.host, state: params.state, timestamp: params.timestamp })
      ],
      ['a signed callback naming a host that is not a store', shopifyQuery({ ...params, shop: 'evil.test' })],
      ['a stale timestamp', shopifyQuery({ ...params, timestamp: String(now - 100) })],
      ['a future timestamp', shopifyQuery({ ...params, timestamp: String(now + 100) })],
      ['no timestamp', shopifyQuery({ code: params.code, host: params.host, shop: params.shop, state: params.state })],
      // Signed with the second value too, so only the refusal of a parameter named twice turns them away.
      ['a duplicated store', shopifyQuery([...Object.entries(params), ['shop', params.shop]])],
      ['a duplicated timestamp', shopifyQuery([...Object.entries(params), ['timestamp', params.timestamp]])],
      ['a duplicated signature', `${shopifyQuery(params)}&hmac=${shopifyHmac(params)}`]
    ];
    for (const [what, query] of refusals) {
      const response = await signIn.callback(`/callback/shopify?${query}`);
      expect(response.status, what).toBe(400);
      expect(response.headers.get('location'), what).toBeNull();
      expectPrivate(response.headers);
      await response.arrayBuffer();
    }
    // None of them pinned or claimed the code: Shopify's own callback still goes through, and the exchange works.
    const genuine = await signIn.callback(`/callback/shopify?${shopifyQuery(params)}`);
    expect(genuine.status).toBe(302);
    expect(new URL(genuine.headers.get('location')!).searchParams.get('code')).toBe(approved.code);
    expect(
      (await signIn.exchange({ provider: 'shopify', state: approved.state, code: approved.code, codeVerifier: approved.verifier })).status
    ).toBe(200);
  });

  it('checks every signed parameter as Shopify’s library encodes it, spaces and all', async () => {
    const approved = await signIn.approveShopify();
    // Shopify may add parameters; each is signed, whatever it holds.
    // A name in another case sorts as the library sorts it, and a legacy `signature` is never part of the message.
    const params = { ...approved.params, locale: 'en de+fr/é=~!*', Locale: 'x', signature: 'unsigned' };
    expect(shopifyEncode(params.locale)).toBe('en%20de%2Bfr%2F%C3%A9%3D%7E%21*');
    expect(approved.params.host).toMatch(/=$/);
    const response = await signIn.callback(`/callback/shopify?${shopifyQuery(params)}`);
    expect(response.status).toBe(302);
  });

  it('takes a callback Shopify signed up to 90 seconds ago', async () => {
    const approved = await signIn.approveShopify();
    const response = await signIn.callback(
      `/callback/shopify?${shopifyQuery({ ...approved.params, timestamp: String(Math.floor(Date.now() / 1000) - 80) })}`
    );
    expect(response.status).toBe(302);
  });

  it('claims a code per provider: a Netlify code never blocks the same code from a store', async () => {
    const netlify = await signIn.start(42100);
    const approvedNetlify = signIn.netlify.authorize(netlify.start.authorizeUrl);
    const shopify = await signIn.approveShopify(42200);
    // The store happens to issue the very code Netlify did.
    signIn.shopify.codes.delete(shopify.code);
    signIn.shopify.codes.set(approvedNetlify.code, SHOP);
    expect((await signIn.callback(`/callback/netlify?code=${approvedNetlify.code}&state=${approvedNetlify.state}`)).status).toBe(302);
    expect((await signIn.callback(`/callback/shopify?${shopifyQuery({ ...shopify.params, code: approvedNetlify.code })}`)).status).toBe(
      302
    );
    expect(
      (await signIn.exchange({ state: approvedNetlify.state, code: approvedNetlify.code, codeVerifier: netlify.verifier })).status
    ).toBe(200);
    expect(
      (await signIn.exchange({ provider: 'shopify', state: shopify.state, code: approvedNetlify.code, codeVerifier: shopify.verifier }))
        .status
    ).toBe(200);
  });

  it('passes on a signed denial and ends the attempt, but an unsigned one changes nothing', async () => {
    const approved = await signIn.approveShopify(50001);
    const denial = { error: 'access_denied', shop: SHOP, state: approved.state, timestamp: String(Math.floor(Date.now() / 1000)) };
    const unsigned = await signIn.callback(`/callback/shopify?${shopifyQuery(denial, null)}`);
    expect(unsigned.status).toBe(400);
    const elsewhere = await signIn.callback(`/callback/shopify?${shopifyQuery({ ...denial, shop: 'other-store.myshopify.com' })}`);
    expect(elsewhere.status).toBe(400);
    const signed = await signIn.callback(`/callback/shopify?${shopifyQuery(denial)}`);
    expect(signed.status).toBe(302);
    const location = new URL(signed.headers.get('location')!);
    expect(location.origin + location.pathname).toBe('http://127.0.0.1:50001/oauth/shopify/callback');
    expect(Object.fromEntries(location.searchParams)).toEqual({ error: 'access_denied', state: approved.state });
    expect((await signIn.callback(`/callback/shopify?${shopifyQuery(approved.params)}`)).status).toBe(400);
  });

  it('refuses a Shopify state at Netlify’s callback, and a Shopify exchange for a Netlify attempt', async () => {
    const approved = await signIn.approveShopify();
    expect((await signIn.callback(`/callback/netlify?code=${approved.code}&state=${approved.state}`)).status).toBe(400);
    expect((await signIn.callback(`/callback/shopify?${shopifyQuery(approved.params)}`)).status).toBe(302);
    const netlify = await signIn.throughCallback();
    const requests = signIn.shopify.tokenRequests.length;
    expect(
      await signIn.exchange({ provider: 'shopify', state: netlify.state, code: netlify.code, codeVerifier: netlify.verifier })
    ).toMatchObject({ status: 400, body: { error: 'invalid_state' } });
    expect(signIn.shopify.tokenRequests.length).toBe(requests);
    expect((await signIn.exchange({ state: netlify.state, code: netlify.code, codeVerifier: netlify.verifier })).status).toBe(200);
  });

  it('checks the app’s verifier itself, since Shopify takes no PKCE', async () => {
    const flow = await signIn.throughShopifyCallback();
    const requests = signIn.shopify.tokenRequests.length;
    const wrong = await signIn.exchange({ provider: 'shopify', state: flow.state, code: flow.code, codeVerifier: newVerifier() });
    expect(wrong).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
    // The code is the one the callback pinned, too.
    const wrongCode = await signIn.exchange({ provider: 'shopify', state: flow.state, code: 'another-code', codeVerifier: flow.verifier });
    expect(wrongCode).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
    expect(signIn.shopify.tokenRequests.length).toBe(requests);
    expect((await signIn.exchange({ provider: 'shopify', state: flow.state, code: flow.code, codeVerifier: flow.verifier })).status).toBe(
      200
    );
  });

  it('never follows the store’s redirect, and passes on only what Shopify said', async () => {
    const redirected = await signIn.throughShopifyCallback();
    const before = {
      requests: signIn.shopify.tokenRequests.length,
      netlify: signIn.netlify.unexpected.length,
      shopify: signIn.shopify.unexpected.length
    };
    signIn.shopify.answer = 'redirect';
    try {
      const refused = await signIn.exchange({
        provider: 'shopify',
        state: redirected.state,
        code: redirected.code,
        codeVerifier: redirected.verifier
      });
      expect(refused.status).toBe(502);
      expect(refused.body).toEqual({ error: 'exchange_failed' });
    } finally {
      signIn.shopify.answer = 'token';
    }
    // The secret went to the store's token endpoint once and nowhere else: the redirect was never followed.
    expect(signIn.shopify.tokenRequests.length).toBe(before.requests + 1);
    expect(signIn.netlify.unexpected.length).toBe(before.netlify);
    expect(signIn.shopify.unexpected.length).toBe(before.shopify);

    const refusedFlow = await signIn.throughShopifyCallback();
    signIn.shopify.answer = 'refuse';
    try {
      const refused = await signIn.exchange({
        provider: 'shopify',
        state: refusedFlow.state,
        code: refusedFlow.code,
        codeVerifier: refusedFlow.verifier
      });
      expect(refused.status).toBe(502);
      expect(refused.body).toEqual({ error: 'exchange_failed' });
    } finally {
      signIn.shopify.answer = 'token';
    }

    const bare = await signIn.throughShopifyCallback();
    signIn.shopify.answer = 'bare';
    try {
      const exchanged = await signIn.exchange({ provider: 'shopify', state: bare.state, code: bare.code, codeVerifier: bare.verifier });
      expect(exchanged.body).toEqual({ provider: 'shopify', accessToken: `shpat_${bare.code}`, tokenType: 'Shopify' });
    } finally {
      signIn.shopify.answer = 'token';
    }
  });

  it('answers 503 when either of Shopify’s secrets isn’t set', async () => {
    for (const unset of ['SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET']) {
      const bare = await startSignIn({ [unset]: '' });
      try {
        expect(await bare.startShopify(), unset).toMatchObject({ status: 503, body: { error: 'provider_unavailable' } });
        // Netlify, whose secrets are set, still starts.
        expect((await bare.start()).status, unset).toBe(200);
      } finally {
        await bare.worker.dispose();
      }
    }
  }, 120_000);
});

describe('the public origin', () => {
  it('builds callback URIs on SIGNIN_ORIGIN and serves no other host', async () => {
    const pinned = await startSignIn({ SIGNIN_ORIGIN: 'http://signin.localhost' });
    try {
      const body = { provider: 'netlify', port: 50000, codeChallenge: pkce(newVerifier()), codeChallengeMethod: 'S256' };
      const call = (origin: string) =>
        pinned.worker.fetch(`${origin}${SIGNIN_START_PATH}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': randomAddress() },
          body: JSON.stringify(body)
        });
      // The simulator hands the Worker every request as http:, so the pinned origin is a local one here.
      const started = await call('http://signin.localhost');
      expect(started.status).toBe(200);
      const { authorizeUrl } = (await started.json()) as SignInStartResponse;
      expect(new URL(authorizeUrl).searchParams.get('redirect_uri')).toBe('http://signin.localhost/callback/netlify');
      const elsewhere = await call('http://attacker.example');
      expect(elsewhere.status).toBe(404);
      await elsewhere.arrayBuffer();
    } finally {
      await pinned.worker.dispose();
    }
  }, 60_000);

  it('serves nothing when SIGNIN_ORIGIN is not an origin, showing a browser at a callback the page that says so', async () => {
    const broken = await startSignIn({ SIGNIN_ORIGIN: 'not an origin' });
    try {
      const page = await broken.callback(`/callback/netlify?code=abc&state=${randomBytes(32).toString('base64url')}`);
      expect(page.status).toBe(503);
      expect(page.headers.get('content-type')).toMatch(/^text\/html/);
      expect(page.headers.get('cache-control')).toBe('no-store');
      expect(await page.text()).toContain('<h1>Signing in to Netlify isn’t available right now</h1>');
      // The app's own routes keep their JSON refusal.
      expect(await broken.start()).toMatchObject({ status: 503, body: { error: 'provider_unavailable' } });
    } finally {
      await broken.worker.dispose();
    }
  }, 60_000);
});

describe('expiry', () => {
  it('refuses the callback and the exchange once an attempt has expired', async () => {
    const quick = await startSignIn({ ATTEMPT_TTL_MS: '2000' });
    try {
      const started = await quick.start();
      const approved = quick.netlify.authorize(started.start.authorizeUrl);
      expect(started.start.expiresAt - Date.now()).toBeLessThanOrEqual(2000);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      expect((await quick.callback(`/callback/netlify?code=${approved.code}&state=${approved.state}`)).status).toBe(400);

      const late = await quick.throughCallback();
      expect(late.response.status).toBe(302);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      expect(await quick.exchange({ state: late.state, code: late.code, codeVerifier: late.verifier })).toMatchObject({
        status: 400,
        body: { error: 'invalid_state' }
      });
      expect(quick.netlify.tokenRequests).toEqual([]);
    } finally {
      await quick.worker.dispose();
    }
  }, 60_000);
});

describe('what the Worker keeps', () => {
  it('counts outcomes by fixed label only, and shows them only to the stats token', async () => {
    const flow = await signIn.throughCallback();
    await signIn.exchange({ state: flow.state, code: flow.code, codeVerifier: flow.verifier });
    const counts = await signIn.outcomes();
    expect(counts['exchange:ok']).toBeGreaterThan(0);
    for (const label of Object.keys(counts)) expect(label).toMatch(/^(start|callback|exchange|request):[a-z_]+$/);
    // Each stored row is a day, a fixed label and a number, and nothing else.
    const rows = await signIn.outcomeRows();
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(['count', 'day', 'outcome']);
      expect(row.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(typeof row.count).toBe('number');
    }
    const raw = JSON.stringify(rows);
    expect(raw).not.toContain(flow.state);
    expect(raw).not.toContain(flow.code);
    const refused = await signIn.worker.fetch('http://signin.localhost/v1/outcomes', { headers: { authorization: 'Bearer wrong' } });
    expect(refused.status).toBe(404);
    await refused.arrayBuffer();
  });

  it('logs nothing and keeps observability off', () => {
    const dir = 'signin/src';
    for (const file of readdirSync(dir)) expect(readFileSync(join(dir, file), 'utf8'), file).not.toMatch(/\bconsole\./);
    const toml = readFileSync('signin/wrangler.toml', 'utf8');
    expect(toml).toMatch(/^\[observability\]\nenabled = false$/m);
    expect(toml).toMatch(/^\[env\.production\.observability\]\nenabled = false$/m);
    // Secrets are never in the config; the repository holds only the example vars file.
    expect(toml).not.toMatch(/^\s*(NETLIFY_CLIENT_SECRET|NETLIFY_CLIENT_ID|SHOPIFY_CLIENT_SECRET|SHOPIFY_CLIENT_ID|STATS_TOKEN)\s*=/m);
    const example = readFileSync('signin/.dev.vars.example', 'utf8');
    for (const name of ['NETLIFY_CLIENT_ID', 'NETLIFY_CLIENT_SECRET', 'SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET'])
      expect(example).toMatch(new RegExp(`^${name}=$`, 'm'));
  });
});
