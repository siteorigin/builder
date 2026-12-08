/**
 * Signing in to Netlify through the browser via the sign-in Worker (#2633), through the controller, against a fake
 * Worker (its /v1/start and /v1/exchange, signin/README.md) and a fake Netlify API, with a stand-in for the system
 * browser that follows Netlify's authorize page through the Worker's redirect back to the app's real loopback listener.
 * The sign-in becomes a stored connection whose sites are listed as a pasted token's are; the Worker refusing, a
 * callback without this sign-in's state, and a sign-in called off at each step keep nothing; signing out forgets the
 * token and links to Netlify's authorized applications; a token Netlify later refuses asks the author to sign in again.
 */
import { createHash } from 'node:crypto';
import { createServer, request, type Server } from 'node:http';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NETLIFY_AUTHORIZED_APPS_URL, NETLIFY_SIGNIN_NOTICE, NETLIFY_TOKEN_URL } from '@shared/hosting';
import { loopbackCallbackPath, PKCE_CHALLENGE_RE, SIGNIN_STATE_RE } from '@shared/signin/protocol';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined, openExternal: async () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: () => undefined }
}));

const { Controller } = await import('../../src/main/controller');
const { createNetlifyAdapter, NETLIFY_API } = await import('../../src/main/hosting/netlify');
// The app's own configuration is read as the module loads: never from the caller's address for a sign-in Worker.
delete process.env.SITEORIGIN_SIGNIN_URL;
const { NETLIFY_OAUTH, SIGNIN_DEV_URL, SIGNIN_URL_ENV, createNetlifyOAuth, signInWorkerOrigin, signInWorkerUrl } =
  await import('../../src/main/hosting/netlify-oauth');
const { HOSTING_CREDENTIALS_FILE } = await import('../../src/main/hosting/credentials');
const { HostingError, UnconfirmedAddressError, signedInAdapter } = await import('../../src/main/hosting/provider');
type HostingProviderAdapter = import('../../src/main/hosting/provider').HostingProviderAdapter;
type NetlifyOAuthConfig = import('../../src/main/hosting/netlify-oauth').NetlifyOAuthConfig;

const WORKER = 'https://signin.example.test';
const CLIENT_ID = 'netlify-client-0123456789';
const PAT = 'nfp_PastedPersonalToken0123456789abcd';

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
beforeEach(() => {
  env.userData = realpathSync(mkdtempSync(join(tmpdir(), 'so-nf-signin-')));
  dirs.push(env.userData);
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** Ports free on this machine just now. */
async function freePorts(n: number): Promise<number[]> {
  const servers = await Promise.all(
    Array.from(
      { length: n },
      () =>
        new Promise<Server>((resolve) =>
          createServer().listen(0, '127.0.0.1', function (this: Server) {
            resolve(this);
          })
        )
    )
  );
  const ports = servers.map((s) => (s.address() as { port: number }).port);
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  return ports;
}
/** Whether anything accepts a connection on `port`. */
const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const req = request({ host: '127.0.0.1', port, path: '/', agent: false }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.end();
  });
/** A browser's GET of `url`: its status. */
const browse = (url: string) =>
  new Promise<number>((resolve, reject) => {
    const req = request(url, { agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
    req.end();
  });

type Hook = (body: Record<string, unknown>, signal: AbortSignal | null | undefined) => Promise<Response | undefined>;

/**
 * The sign-in Worker and Netlify, as the app meets them. The Worker records an attempt per start (its port and
 * challenge), and on exchange checks the state, the code it pinned and the verifier, then issues a Netlify token once.
 * Netlify's API answers /user, /accounts and /sites for tokens it still accepts.
 */
function fakeServices() {
  let issued = 0;
  const attempts = new Map<string, { port: number; challenge: string; code: string | null }>();
  const svc = {
    /** Bodies posted to the Worker, and their headers. */
    starts: [] as Array<{ body: Record<string, unknown>; headers: Headers }>,
    exchanges: [] as Array<Record<string, unknown>>,
    /** Answers the next start or exchange in place of the fake, when set. */
    startHook: null as Hook | null,
    exchangeHook: null as Hook | null,
    /** The token type the exchange names. */
    tokenType: 'Bearer',
    /** Rewrites the authorize URL the start answers with. */
    authorize: (u: URL) => u,
    /** Tokens Netlify accepts, and whether it accepts the ones the Worker issues. */
    accepted: new Set<string>([PAT]),
    acceptIssued: true,
    /** Netlify refuses listing sites with 403 (a permission, not the token). */
    forbidSites: false,
    /** The teams a token reaches: one SSO team per token. */
    teams: [{ id: 'acc_books', slug: 'bookshop-team', name: 'Bookshop team' }],
    /** Every request to Netlify's API: its path and token. */
    api: [] as Array<{ path: string; auth: string | null }>,
    browser: 'follow' as 'follow' | 'ignore' | 'wrong-state-first',
    opened: [] as string[],
    callbacks: [] as number[]
  };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.origin === WORKER) {
      expect(init?.method).toBe('POST');
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (url.pathname === '/v1/start') {
        svc.starts.push({ body, headers });
        const hooked = await svc.startHook?.(body, init?.signal);
        if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
        if (hooked) return hooked;
        const state = randomState();
        attempts.set(state, { port: body.port as number, challenge: body.codeChallenge as string, code: null });
        const page = new URL('https://app.netlify.com/authorize');
        page.search = new URLSearchParams({
          client_id: CLIENT_ID,
          response_type: 'code',
          redirect_uri: `${WORKER}/callback/netlify`,
          state
        }).toString();
        return json(200, { state, authorizeUrl: svc.authorize(page).href, expiresAt: Date.now() + 300_000 });
      }
      if (url.pathname === '/v1/exchange') {
        svc.exchanges.push(body);
        const hooked = await svc.exchangeHook?.(body, init?.signal);
        if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
        if (hooked) return hooked;
        const a = attempts.get(body.state as string);
        if (!a) return json(400, { error: 'invalid_state' });
        if (a.code !== body.code || createHash('sha256').update(String(body.codeVerifier)).digest('base64url') !== a.challenge)
          return json(400, { error: 'invalid_grant' });
        attempts.delete(body.state as string);
        issued++;
        const token = `nfo_IssuedSignInToken_${issued}_0123456789abcdef`;
        if (svc.acceptIssued) svc.accepted.add(token);
        return json(200, { provider: 'netlify', accessToken: token, tokenType: svc.tokenType });
      }
      return json(404, { error: 'not_found' });
    }
    if (!url.href.startsWith(NETLIFY_API)) throw new Error(`Unexpected request to ${url.href}`);
    const auth = new Headers(init?.headers).get('authorization');
    const path = url.href.slice(NETLIFY_API.length);
    svc.api.push({ path, auth });
    if (!auth || !svc.accepted.has(auth.replace(/^Bearer /, ''))) return json(401, { code: 401, message: 'Access Denied' });
    if (path === '/user') return json(200, { id: 'user_1', full_name: 'Robin Reader', email: 'robin@example.test' });
    if (path === '/accounts') return json(200, svc.teams);
    if (path.startsWith('/sites?') && svc.forbidSites) return json(403, { code: 403, message: 'Forbidden' });
    if (path.startsWith('/sites?'))
      return json(200, [
        { id: 'site_1', name: 'bookshop', account_id: 'acc_books', account_slug: 'bookshop-team', ssl_url: 'https://bookshop.netlify.app' }
      ]);
    return json(404, { message: 'Not found' });
  }) as typeof globalThis.fetch;

  /**
   * The system browser: opens Netlify's authorize page, which, signed in, sends it to the Worker's callback, which
   * pins a code to the attempt and redirects to the app's listener at the attempt's port.
   */
  const openBrowser = async (href: string) => {
    svc.opened.push(href);
    if (svc.browser === 'ignore') return;
    const state = new URL(href).searchParams.get('state')!;
    const a = attempts.get(state);
    if (!a) return;
    a.code = `code_${Math.random().toString(36).slice(2)}`;
    const back = new URL(`http://127.0.0.1:${a.port}${loopbackCallbackPath('netlify')}`);
    back.search = new URLSearchParams({ code: a.code, state }).toString();
    setTimeout(
      () =>
        void (async () => {
          if (svc.browser === 'wrong-state-first') {
            const forged = new URL(back.href);
            forged.searchParams.set('state', randomState());
            svc.callbacks.push(await browse(forged.href));
            const missing = new URL(back.href);
            missing.searchParams.delete('state');
            svc.callbacks.push(await browse(missing.href));
          }
          svc.callbacks.push(await browse(back.href));
        })(),
      5
    );
  };
  return { svc, fetch, openBrowser };
}

const randomState = () => createHash('sha256').update(String(Math.random())).digest('base64url');

/** A controller whose Netlify adapter has sign-in switched on for `ports`, through the fake Worker. */
function signInController(ports: number[], config: Partial<NetlifyOAuthConfig> = {}) {
  const fake = fakeServices();
  const c = new Controller(() => null);
  controllers.push(c);
  c.hostingProviders = {
    netlify: createNetlifyAdapter({
      fetch: (url, init) => fake.fetch(url, init),
      retryWaitMs: 0,
      sleep: async () => undefined,
      oauth: { enabled: true, workerUrl: WORKER, ports, ...config }
    })
  };
  c.hostingOpenBrowser = fake.openBrowser;
  return { c, ...fake };
}

const fileText = () => readFileSync(join(env.userData, HOSTING_CREDENTIALS_FILE), 'utf8');
/** A Worker refusal as it answers one. */
const refusal = (status: number, error: string) =>
  new Response(JSON.stringify({ error }), { status, headers: { 'Content-Type': 'application/json' } });
/** A request that waits until the sign-in's own signal ends it. */
const never: Hook = (_body, signal) =>
  new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));

describe('signing in to Netlify through the browser', () => {
  it('tells the author the sign-in reaches their whole account before it starts, and offers it only while switched on', async () => {
    const ports = await freePorts(1);
    const { c, svc } = signInController(ports);
    const status = await c.hostingStatus();
    expect(status).toMatchObject({
      ok: true,
      connections: expect.arrayContaining([
        expect.objectContaining({ provider: 'netlify', browserSignIn: true, browserSignInNotice: NETLIFY_SIGNIN_NOTICE, connected: false })
      ])
    });
    expect(NETLIFY_SIGNIN_NOTICE).toMatch(/whole Netlify account/);
    // Telling is the status's alone: nothing was started.
    expect(svc.starts).toEqual([]);

    // Switched off: neither the sign-in nor its notice is offered, and asking says to paste a token.
    const off = new Controller(() => null);
    controllers.push(off);
    off.hostingProviders = {
      netlify: createNetlifyAdapter({ fetch: (url, init) => fakeServices().fetch(url, init), oauth: { ...NETLIFY_OAUTH, enabled: false } })
    };
    const shown = ((await off.hostingStatus()) as unknown as { connections: Array<Record<string, unknown>> }).connections.find(
      (x) => x.provider === 'netlify'
    )!;
    expect(shown.browserSignIn).toBeUndefined();
    expect(shown.browserSignInNotice).toBeUndefined();
    expect(await off.hostingSignIn('netlify')).toEqual({
      ok: false,
      code: 'unavailable',
      message: expect.stringMatching(/isn’t available yet/),
      fallbackUrl: NETLIFY_TOKEN_URL
    });
  });

  it('starts an attempt at the Worker with the listener’s port and an S256 challenge, trades the code with its verifier, and keeps a connection whose sites are listed', async () => {
    const ports = await freePorts(2);
    const { c, svc } = signInController(ports);
    const result = await c.hostingSignIn('netlify');
    expect(result).toEqual({
      ok: true,
      connection: expect.objectContaining({
        provider: 'netlify',
        available: true,
        connected: true,
        accounts: [{ id: expect.any(String), name: 'Robin Reader', method: 'oauth' }],
        browserSignIn: true
      }),
      connectionId: expect.any(String),
      accounts: [{ id: 'acc_books', name: 'Bookshop team' }],
      user: 'Robin Reader'
    });

    // The start: the port the listener is on, an S256 challenge, sent as JSON and never as a browser would.
    expect(svc.starts).toHaveLength(1);
    const start = svc.starts[0];
    expect(start.body).toEqual({
      provider: 'netlify',
      port: ports[0],
      codeChallenge: expect.stringMatching(PKCE_CHALLENGE_RE),
      codeChallengeMethod: 'S256'
    });
    expect(start.headers.get('content-type')).toBe('application/json');
    expect(start.headers.has('origin')).toBe(false);
    expect(start.headers.has('sec-fetch-site')).toBe(false);
    // The browser opened Netlify's page, as the Worker answered it: never the verifier.
    expect(svc.opened).toHaveLength(1);
    expect(new URL(svc.opened[0]).origin).toBe('https://app.netlify.com');
    expect(svc.opened[0]).not.toMatch(/verifier/i);
    // The exchange: the attempt's state, the code the listener received, and the verifier whose digest is the challenge.
    expect(svc.exchanges).toEqual([
      {
        provider: 'netlify',
        state: expect.stringMatching(SIGNIN_STATE_RE),
        code: expect.stringMatching(/^code_/),
        codeVerifier: expect.any(String)
      }
    ]);
    expect(createHash('sha256').update(String(svc.exchanges[0].codeVerifier)).digest('base64url')).toBe(start.body.codeChallenge);
    expect(svc.callbacks).toEqual([200]);
    expect(await listening(ports[0])).toBe(false);

    // Kept as a Netlify sign-in in the user's own file, and checked with Netlify as a pasted token is.
    const token = 'nfo_IssuedSignInToken_1_0123456789abcdef';
    expect(JSON.parse(fileText()).connections).toEqual([
      {
        id: expect.any(String),
        provider: 'netlify',
        accountName: 'Robin Reader',
        auth: { kind: 'netlify-oauth', accessToken: token },
        grant: expect.stringMatching(/^[0-9a-f]{64}$/),
        reach: ['acc_books']
      }
    ]);
    expect(svc.api.some((r) => r.path === '/user' && r.auth === `Bearer ${token}`)).toBe(true);
    expect(JSON.stringify(result)).not.toContain(token);
    // Its sites are listed with it, as a pasted token's are.
    const sites = await c.hostingListSites('netlify');
    expect(sites).toMatchObject({ ok: true, accounts: [{ id: 'acc_books' }], sites: [{ id: 'site_1', name: 'bookshop' }] });
    expect(JSON.stringify(sites)).not.toContain(token);
  });

  it.each([
    [
      'the Worker has no Netlify application',
      'start',
      refusal(503, 'provider_unavailable'),
      { code: 'unavailable', message: /isn’t available just now/ }
    ],
    ['too many sign-ins started', 'start', refusal(429, 'rate_limited'), { code: 'failed', message: /Wait a minute/ }],
    ['the Worker failing', 'start', refusal(500, 'unavailable'), { code: 'failed', message: /could not sign you in/ }],
    ['an answer that is not JSON', 'start', new Response('<html>', { status: 200 }), { code: 'failed', message: /could not be read/ }],
    [
      'the code not the one pinned',
      'exchange',
      refusal(400, 'invalid_grant'),
      { code: 'auth-rejected', message: /Sign in to Netlify again/ }
    ],
    ['the attempt gone', 'exchange', refusal(400, 'invalid_state'), { code: 'auth-rejected', message: /no longer valid/ }],
    [
      'Netlify refusing the Worker’s exchange',
      'exchange',
      refusal(502, 'exchange_failed'),
      { code: 'failed', message: /Netlify could not finish the sign-in/ }
    ]
  ] as const)('keeps nothing when the Worker refuses: %s', async (_name, step, reply, expected) => {
    const ports = await freePorts(1);
    const { c, svc } = signInController(ports);
    const answer: Hook = async () => reply.clone();
    if (step === 'start') svc.startHook = answer;
    else svc.exchangeHook = answer;
    const result = await c.hostingSignIn('netlify');
    expect(result).toMatchObject({ ok: false, code: expected.code, message: expect.stringMatching(expected.message) });
    // Refused before the browser went anywhere: nothing is opened, and the token page is offered instead.
    if (step === 'start') {
      expect(svc.opened).toEqual([]);
      expect(result).toHaveProperty('fallbackUrl', NETLIFY_TOKEN_URL);
    } else expect(result).not.toHaveProperty('fallbackUrl');
    expect(await c.hostingCredentials.list()).toEqual([]);
    expect(await listening(ports[0])).toBe(false);
  });

  it('reads no more than a few kilobytes of the Worker’s answer', async () => {
    const ports = await freePorts(1);
    const { c, svc } = signInController(ports);
    c.hostingSignInTimeoutMs = 500;
    // A good answer in every other way: only its size refuses it.
    svc.startHook = async () => {
      const state = randomState();
      const page = new URL('https://app.netlify.com/authorize');
      page.search = new URLSearchParams({
        client_id: CLIENT_ID,
        response_type: 'code',
        redirect_uri: `${WORKER}/callback/netlify`,
        state
      }).toString();
      return new Response(
        JSON.stringify({ state, authorizeUrl: page.href, expiresAt: Date.now() + 300_000, padding: 'x'.repeat(64 * 1024) }),
        { status: 200 }
      );
    };
    expect(await c.hostingSignIn('netlify')).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringMatching(/could not be read/),
      fallbackUrl: NETLIFY_TOKEN_URL
    });
    expect(svc.opened).toEqual([]);
  });

  it('asks the author to sign in again when Netlify refuses the token the Worker just issued', async () => {
    const { c, svc } = signInController(await freePorts(1));
    svc.acceptIssued = false;
    expect(await c.hostingSignIn('netlify')).toEqual({
      ok: false,
      code: 'auth-rejected',
      message: expect.stringMatching(/Sign in to Netlify again/)
    });
    expect(await c.hostingCredentials.list()).toEqual([]);
  });

  it('keeps nothing, and opens no browser, when the Worker can’t be reached', async () => {
    const ports = await freePorts(1);
    const { c, svc } = signInController(ports);
    svc.startHook = async () => {
      throw new TypeError('fetch failed');
    };
    expect(await c.hostingSignIn('netlify')).toEqual({
      ok: false,
      code: 'failed',
      message: expect.stringMatching(/could not be reached/),
      fallbackUrl: NETLIFY_TOKEN_URL
    });
    expect(svc.opened).toEqual([]);
  });

  it('never opens an authorize page that is not Netlify’s for this attempt, and never keeps a token that is not a bearer token', async () => {
    const ports = await freePorts(1);
    const { c, svc } = signInController(ports);
    const pages: Array<(u: URL) => URL> = [
      (u) => new URL(`https://evil.example${u.pathname}${u.search}`),
      (u) => (u.searchParams.set('redirect_uri', 'https://evil.example/callback/netlify'), u),
      // PKCE passed on to Netlify, which then refuses the code (#2627).
      (u) => (u.searchParams.set('code_challenge', 'A'.repeat(43)), u.searchParams.set('code_challenge_method', 'S256'), u),
      (u) => (u.searchParams.set('state', randomState()), u),
      // This attempt's state, and another's beside it.
      (u) => (u.searchParams.append('state', randomState()), u),
      (u) => (u.searchParams.set('code_challenge_method', 'S256'), u)
    ];
    for (const page of pages) {
      svc.authorize = page;
      expect(await c.hostingSignIn('netlify')).toMatchObject({
        ok: false,
        code: 'failed',
        message: expect.stringMatching(/could not be read/)
      });
    }
    expect(svc.opened).toEqual([]);
    svc.authorize = (u) => u;
    svc.tokenType = 'mac';
    expect(await c.hostingSignIn('netlify')).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringMatching(/answer to the sign-in could not be read/)
    });
    expect(await c.hostingCredentials.list()).toEqual([]);
  });

  it('refuses a callback without this sign-in’s state, before its state is known and after, and trades only the one that brings it back', async () => {
    const ports = await freePorts(1);
    const { c, svc } = signInController(ports);
    // While the Worker is still asked for the attempt, the listener knows no state yet: every callback is refused.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    svc.startHook = async () => {
      await held;
      return undefined;
    };
    svc.browser = 'wrong-state-first';
    const signingIn = c.hostingSignIn('netlify');
    await vi.waitFor(() => expect(svc.starts).toHaveLength(1));
    expect(await browse(`http://127.0.0.1:${ports[0]}${loopbackCallbackPath('netlify')}?code=code_early&state=${randomState()}`)).toBe(400);
    release();
    expect(await signingIn).toMatchObject({ ok: true });
    expect(svc.callbacks).toEqual([400, 400, 200]);
    expect(svc.exchanges).toHaveLength(1);
  });

  it('can be called off while the Worker starts it, while it waits for the browser, and while the code is traded, keeping nothing', async () => {
    const ports = await freePorts(1);
    const { c, svc } = signInController(ports);
    const cancelled = { ok: false, code: 'cancelled', message: 'The sign-in was called off.' };

    // The Worker never answers the start: called off, the request is aborted and the browser never opens.
    svc.startHook = never;
    let waiting = c.hostingSignIn('netlify');
    await vi.waitFor(() => expect(svc.starts).toHaveLength(1));
    expect(await c.hostingSignInCancel()).toBe('requested');
    expect(await waiting).toEqual(cancelled);
    expect(svc.opened).toEqual([]);
    expect(await listening(ports[0])).toBe(false);

    // The browser never comes back.
    svc.startHook = null;
    svc.browser = 'ignore';
    waiting = c.hostingSignIn('netlify');
    await vi.waitFor(() => expect(svc.opened).toHaveLength(1));
    expect(await listening(ports[0])).toBe(true);
    expect(await c.hostingSignInCancel()).toBe('requested');
    expect(await waiting).toEqual(cancelled);
    expect(await listening(ports[0])).toBe(false);

    // The Worker never answers the exchange.
    svc.browser = 'follow';
    svc.exchangeHook = never;
    waiting = c.hostingSignIn('netlify');
    await vi.waitFor(() => expect(svc.exchanges).toHaveLength(1));
    expect(await c.hostingSignInCancel()).toBe('requested');
    expect(await waiting).toEqual(cancelled);

    expect(await c.hostingCredentials.list()).toEqual([]);
    // The same port serves the next one, which signs in.
    svc.exchangeHook = null;
    expect(await c.hostingSignIn('netlify')).toMatchObject({ ok: true });
  });

  it('signs out by forgetting the token here, and links to Netlify’s authorized applications to end it there', async () => {
    const ports = await freePorts(1);
    const { c, svc } = signInController(ports);
    expect(await c.hostingSignIn('netlify')).toMatchObject({ ok: true });
    const asked = svc.api.length;
    const [signedIn] = await c.hostingCredentials.list();
    const out = await c.hostingDisconnect('netlify');
    expect(out).toEqual({
      ok: true,
      connection: expect.objectContaining({ provider: 'netlify', connected: false, accounts: [] }),
      connectionId: signedIn.id,
      accounts: [],
      warning: expect.stringMatching(/authorized applications in Netlify/),
      revokeUrl: NETLIFY_AUTHORIZED_APPS_URL
    });
    expect(NETLIFY_AUTHORIZED_APPS_URL).toBe('https://app.netlify.com/user/applications');
    expect(JSON.parse(fileText()).connections).toEqual([]);
    // Nothing was sent anywhere to revoke it: Netlify has no endpoint for that.
    expect(svc.api.length).toBe(asked);
    expect(svc.exchanges).toHaveLength(1);

    // A pasted token signs out as it always has, with no link.
    expect(await c.hostingConnect('netlify', PAT)).toMatchObject({ ok: true });
    const pasted = await c.hostingDisconnect('netlify');
    expect(pasted).toMatchObject({ ok: true });
    expect(pasted).not.toHaveProperty('revokeUrl');
    expect(pasted).not.toHaveProperty('warning');
  });

  it('asks the author to sign in again when Netlify later refuses the sign-in’s token, and signing in again mends the same connection', async () => {
    const ports = await freePorts(1);
    const { c, svc } = signInController(ports);
    expect(await c.hostingSignIn('netlify')).toMatchObject({ ok: true });
    const [first] = await c.hostingCredentials.list();
    // The app was removed from the account's authorized applications.
    svc.accepted.delete('nfo_IssuedSignInToken_1_0123456789abcdef');
    expect(await c.hostingListSites('netlify')).toEqual({
      ok: false,
      code: 'auth-rejected',
      message: expect.stringMatching(/no longer accepts the app’s sign-in.*Sign in to Netlify again\.$/)
    });
    expect(await c.hostingCreateSite('netlify', 'acc_books', 'new-site')).toMatchObject({
      ok: false,
      code: 'auth-rejected',
      message: expect.stringMatching(/Sign in to Netlify again/)
    });
    // Kept until the author signs in again or out: a refusal never removes it by itself.
    expect(await c.hostingCredentials.list()).toEqual([first]);

    // Signing in again replaces the refused token in the same connection, so whatever it publishes to keeps working.
    expect(await c.hostingSignIn('netlify')).toMatchObject({ ok: true });
    expect(await c.hostingCredentials.list()).toEqual([first]);
    expect(JSON.parse(fileText()).connections[0].auth).toEqual({
      kind: 'netlify-oauth',
      accessToken: 'nfo_IssuedSignInToken_2_0123456789abcdef'
    });
    expect(await c.hostingListSites('netlify')).toMatchObject({ ok: true });

    // The same user granting another SSO team (Netlify grants one per token) is another connection, beside the first.
    svc.teams = [{ id: 'acc_sso', slug: 'sso-team', name: 'SSO team' }];
    expect(await c.hostingSignIn('netlify')).toMatchObject({ ok: true });
    const both = await c.hostingCredentials.list();
    expect(both).toHaveLength(2);
    expect(both[0]).toEqual(first);
    expect(await c.hostingCredentials.access(first.id)).toMatchObject({ token: 'nfo_IssuedSignInToken_2_0123456789abcdef' });
  });

  it('keeps Netlify’s words for a permission it refuses a sign-in, which signing in again would not mend', async () => {
    const { c, svc } = signInController(await freePorts(1));
    expect(await c.hostingSignIn('netlify')).toMatchObject({ ok: true });
    svc.forbidSites = true;
    expect(await c.hostingListSites('netlify')).toEqual({
      ok: false,
      code: 'auth-rejected',
      message: expect.stringMatching(/did not let this connection do that/)
    });
  });

  it('keeps the host’s own address when a sign-in is refused while its custom domain is checked', async () => {
    const refused = new HostingError('auth-rejected', 'Netlify refused the token.', { tokenRefused: true });
    const adapter = {
      id: 'netlify',
      readProductionUrl: async () => Promise.reject(new UnconfirmedAddressError(refused, 'https://bookshop.netlify.app/'))
    } as unknown as HostingProviderAdapter;
    const error = await signedInAdapter(adapter).readProductionUrl!('token', { accountId: 'a', kind: 'site', siteId: 's' }).catch(
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(UnconfirmedAddressError);
    expect(error).toMatchObject({
      code: 'auth-rejected',
      hostUrl: 'https://bookshop.netlify.app/',
      message: expect.stringMatching(/Sign in to Netlify again/)
    });
    // Anything else, and what is not a function, is the adapter's own.
    const plain = new HostingError('auth-rejected', 'Netlify did not let this token do that.');
    const other = {
      id: 'netlify',
      capabilities: { targets: {} },
      listSites: () => Promise.reject(plain)
    } as unknown as HostingProviderAdapter;
    expect(signedInAdapter(other).capabilities).toBe(other.capabilities);
    await expect(signedInAdapter(other).listSites('token')).rejects.toBe(plain);
  });

  it('keeps a pasted token’s own words when Netlify refuses it', async () => {
    const { c, svc } = signInController(await freePorts(1));
    expect(await c.hostingConnect('netlify', PAT)).toMatchObject({ ok: true });
    svc.accepted.delete(PAT);
    expect(await c.hostingListSites('netlify')).toEqual({
      ok: false,
      code: 'auth-rejected',
      message: expect.stringMatching(/new personal access token/)
    });
  });
});

describe('the sign-in Worker’s address', () => {
  it('is the environment’s when set, such as `npm run signin:dev`’s, and never another when that is unusable', () => {
    expect(signInWorkerUrl({ [SIGNIN_URL_ENV]: SIGNIN_DEV_URL })).toBe('http://127.0.0.1:8788');
    expect(signInWorkerUrl({ [SIGNIN_URL_ENV]: ' https://SignIn.Example.com/ ' })).toBe('https://signin.example.com');
    expect(signInWorkerUrl({ [SIGNIN_URL_ENV]: 'http://signin.example.com' })).toBe('');
    // None set: the production Worker (#2627).
    expect(signInWorkerUrl({})).toBe('https://oauth.siteorigin.com');
    expect(signInWorkerUrl({ [SIGNIN_URL_ENV]: '  ' })).toBe('https://oauth.siteorigin.com');
  });

  it.each([
    ['https://signin.example.com', 'https://signin.example.com'],
    ['https://signin.example.com:8443/', 'https://signin.example.com:8443'],
    ['http://localhost:8788', 'http://localhost:8788'],
    ['http://127.0.0.1:8788', 'http://127.0.0.1:8788'],
    ['http://signin.example.com', null],
    ['https://user:pass@signin.example.com', null],
    ['https://signin.example.com/v1', null],
    ['https://signin.example.com?x=1', null],
    ['https://signin.example.com#x', null],
    ['ftp://signin.example.com', null],
    ['https://signin.example.com\\@evil.example', null],
    ['https://sign%69n.example.com', null],
    ['', null]
  ])('takes %j as %j', (raw, origin) => {
    expect(signInWorkerOrigin(raw)).toBe(origin);
  });

  it('ships switched on, and offers nothing switched off or without a usable Worker', () => {
    expect(NETLIFY_OAUTH.enabled).toBe(true);
    expect(createNetlifyAdapter().signIn).toMatchObject({ ports: NETLIFY_OAUTH.ports, callbackPath: '/oauth/netlify/callback' });
    expect(createNetlifyOAuth({ enabled: true, workerUrl: '', ports: [45895] })).toEqual({});
    expect(createNetlifyOAuth({ enabled: true, workerUrl: 'http://signin.example.com', ports: [45895] })).toEqual({});
    expect(createNetlifyOAuth({ enabled: false, workerUrl: WORKER, ports: [45895] })).toEqual({});
    expect(createNetlifyOAuth({ enabled: true, workerUrl: WORKER, ports: [45895] }).signIn).toMatchObject({
      ports: [45895],
      callbackPath: '/oauth/netlify/callback'
    });
  });
});
