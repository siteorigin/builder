/**
 * Signing in to Cloudflare through the browser (#2632), through the controller, against a fake Cloudflare: its OAuth
 * endpoints (a public client with PKCE S256, refresh-token rotation, revocation) and its v4 API (fake-cloudflare.ts),
 * with a stand-in for the system browser that follows the sign-in page back to the app's real loopback listener.
 * The sign-in becomes a stored connection whose accounts are listed as a pasted token's are; a callback without this
 * sign-in's state changes nothing; a busy port moves to the next and all of them busy offers the prefilled token
 * page; a sign-in called off or timed out leaves nothing listening and nothing kept; renewal keeps the rotated refresh
 * token; and signing out revokes the sign-in at Cloudflare.
 */
import { createHash } from 'node:crypto';
import { createServer, request, type Server } from 'node:http';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOUDFLARE_TOKEN_PERMISSIONS, CLOUDFLARE_TOKEN_TEMPLATE_URL } from '@shared/hosting';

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
const { createCloudflareAdapter } = await import('../../src/main/hosting/cloudflare');
const { CLOUDFLARE_OAUTH, CLOUDFLARE_OAUTH_CALLBACK_PATH, CLOUDFLARE_OAUTH_REVOKE_URL, CLOUDFLARE_OAUTH_TOKEN_URL, createCloudflareOAuth } = await import('../../src/main/hosting/cloudflare-oauth');
const { HOSTING_CREDENTIALS_FILE } = await import('../../src/main/hosting/credentials');
const { fakeCloudflare } = await import('./fake-cloudflare');
type CloudflareOAuthConfig = import('../../src/main/hosting/cloudflare-oauth').CloudflareOAuthConfig;

const CLIENT_ID = 'b6c1e0f4-2d3a-4c5b-9e8f-7a6b5c4d3e2f';
const ACCOUNT = '9a7806061c88ada191ed06f989cc3dac';
const SCOPES = ['account:read', 'pages:write', 'workers_scripts:write', 'offline_access'];

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const holders: Server[] = [];
beforeEach(() => {
  env.userData = realpathSync(mkdtempSync(join(tmpdir(), 'so-cf-signin-')));
  dirs.push(env.userData);
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  await Promise.all(holders.splice(0).map((s) => new Promise((r) => s.close(r))));
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** Ports free on this machine just now. */
async function freePorts(n: number): Promise<number[]> {
  const servers = await Promise.all(
    Array.from(
      { length: n },
      () =>
        new Promise<Server>((resolve) => {
          const s = createServer();
          s.listen(0, '127.0.0.1', () => resolve(s));
        })
    )
  );
  const ports = servers.map((s) => (s.address() as { port: number }).port);
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  return ports;
}
/** Another program on `port`. */
const occupy = (port: number) =>
  new Promise<void>((resolve) => {
    const s = createServer();
    holders.push(s);
    s.listen(port, '127.0.0.1', () => resolve());
  });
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

/**
 * Cloudflare's sign-in, as a public client meets it: the authorize page gives a code for the redirect, client and
 * challenge it was asked with; the token endpoint trades it once for the verifier, and renews a refresh token once,
 * rotating it; revoke ends a token. Its v4 API is fake-cloudflare.ts, which takes the latest access token.
 */
function fakeCloudflareSignIn(o: { expiresIn?: number } = {}) {
  const api = fakeCloudflare({ token: 'cfat_unused_0000000000000000' });
  api.accounts.push({ id: ACCOUNT, name: 'Bookshop Ltd' });
  let n = 0;
  const codes = new Map<string, { clientId: string; redirectUri: string; challenge: string }>();
  const oauth = {
    api,
    /** Every form posted to the token and revoke endpoints. */
    tokenRequests: [] as Record<string, string>[],
    revoked: [] as Record<string, string>[],
    /** Live refresh tokens. */
    refresh: new Set<string>(),
    expiresIn: o.expiresIn ?? 3600,
    /** Answers the next token request in place of the fake, when set. */
    tokenHook: null as null | ((form: Record<string, string>, signal: AbortSignal | null | undefined) => Promise<Response | undefined>),
    revokeStatus: 200,
    /** What the browser stand-in should do with a sign-in page: follow it back to the app (default), or nothing. */
    browser: 'follow' as 'follow' | 'ignore' | 'wrong-state-first' | 'deny',
    /** The OAuth error a denying sign-in page sends back. */
    denyError: 'access_denied',
    opened: [] as string[],
    callbacks: [] as number[]
  };
  const issue = () => {
    n++;
    const access = `cfat_issued_${n}_a1b2c3d4e5f6a7b8c9d0`;
    const refresh = `cfrt_issued_${n}_f9e8d7c6b5a4f3e2d1c0`;
    oauth.refresh.add(refresh);
    api.token = access;
    return { access_token: access, refresh_token: refresh, expires_in: oauth.expiresIn, token_type: 'Bearer', scope: SCOPES.join(' ') };
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url !== CLOUDFLARE_OAUTH_TOKEN_URL && url !== CLOUDFLARE_OAUTH_REVOKE_URL) return api.fetch(input, init);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/x-www-form-urlencoded');
    const form = Object.fromEntries(new URLSearchParams(String(init?.body)));
    if (url === CLOUDFLARE_OAUTH_REVOKE_URL) {
      oauth.revoked.push(form);
      if (oauth.revokeStatus !== 200) return json(oauth.revokeStatus, { error: 'server_error' });
      oauth.refresh.delete(form.token);
      return new Response(null, { status: 200 });
    }
    oauth.tokenRequests.push(form);
    const hooked = await oauth.tokenHook?.(form, init?.signal);
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (hooked) return hooked;
    if (form.client_id !== CLIENT_ID) return json(401, { error: 'invalid_client' });
    if (form.grant_type === 'authorization_code') {
      const c = codes.get(form.code);
      codes.delete(form.code);
      if (!c || c.redirectUri !== form.redirect_uri || c.clientId !== form.client_id) return json(400, { error: 'invalid_grant' });
      if (createHash('sha256').update(form.code_verifier ?? '').digest('base64url') !== c.challenge) return json(400, { error: 'invalid_grant' });
      return json(200, issue());
    }
    if (form.grant_type === 'refresh_token') {
      if (!oauth.refresh.delete(form.refresh_token)) return json(400, { error: 'invalid_grant' });
      return json(200, issue());
    }
    return json(400, { error: 'unsupported_grant_type' });
  }) as typeof globalThis.fetch;

  /** The system browser: opens Cloudflare's sign-in page, which, signed in, sends it back to the app. */
  const openBrowser = async (href: string) => {
    oauth.opened.push(href);
    const u = new URL(href);
    if (oauth.browser === 'ignore') return;
    const q = u.searchParams;
    const redirect = q.get('redirect_uri')!;
    const back = new URL(redirect);
    if (oauth.browser === 'deny') {
      back.search = new URLSearchParams({ error: oauth.denyError, state: q.get('state')! }).toString();
    } else {
      const code = `code_${codes.size + 1}_${Math.random().toString(36).slice(2)}`;
      codes.set(code, { clientId: q.get('client_id')!, redirectUri: redirect, challenge: q.get('code_challenge')! });
      back.search = new URLSearchParams({ code, state: q.get('state')! }).toString();
    }
    // Sent back after the page is opened, as a browser does.
    setTimeout(async () => {
      if (oauth.browser === 'wrong-state-first') {
        const forged = new URL(back.href);
        forged.searchParams.set('state', 'not-this-sign-ins');
        oauth.callbacks.push(await browse(forged.href));
        const missing = new URL(back.href);
        missing.searchParams.delete('state');
        oauth.callbacks.push(await browse(missing.href));
      }
      oauth.callbacks.push(await browse(back.href));
    }, 5);
  };
  return { oauth, fetch, openBrowser };
}

/** A controller whose Cloudflare adapter has sign-in switched on for `ports`, against the fake. */
async function signInController(ports: number[], o: { expiresIn?: number; config?: Partial<CloudflareOAuthConfig> } = {}) {
  const fake = fakeCloudflareSignIn(o);
  const c = new Controller(() => null);
  controllers.push(c);
  const config: CloudflareOAuthConfig = { enabled: true, clientId: CLIENT_ID, ports, scopes: SCOPES, ...o.config };
  c.hostingProviders = { cloudflare: createCloudflareAdapter({ fetch: fake.fetch, oauth: config }) };
  c.hostingOpenBrowser = fake.openBrowser;
  return { c, ...fake };
}

const fileText = () => readFileSync(join(env.userData, HOSTING_CREDENTIALS_FILE), 'utf8');

describe('signing in to Cloudflare through the browser', () => {
  it('opens Cloudflare’s sign-in with PKCE S256, trades the code the browser brings back, and keeps a connection for the account it reaches', async () => {
    const ports = await freePorts(2);
    const { c, oauth } = await signInController(ports);
    expect((await c.hostingStatus()) as unknown).toMatchObject({ ok: true, connections: expect.arrayContaining([expect.objectContaining({ provider: 'cloudflare', browserSignIn: true, connected: false })]) });

    const result = await c.hostingSignIn('cloudflare');
    expect(result).toEqual({
      ok: true,
      connection: expect.objectContaining({ provider: 'cloudflare', available: true, connected: true, accounts: [{ id: expect.stringMatching(/^hc_[0-9a-f]{24}$/), name: 'Bookshop Ltd', method: 'oauth' }], browserSignIn: true }),
      connectionId: expect.stringMatching(/^hc_[0-9a-f]{24}$/),
      accounts: [{ id: ACCOUNT, name: 'Bookshop Ltd' }]
    });

    // The page the browser opened: Cloudflare's, for this client, with the exact loopback redirect, the scopes, a
    // state and an S256 challenge, and no verifier.
    expect(oauth.opened).toHaveLength(1);
    const page = new URL(oauth.opened[0]);
    expect(`${page.origin}${page.pathname}`).toBe('https://dash.cloudflare.com/oauth2/auth');
    const q = page.searchParams;
    expect(q.get('response_type')).toBe('code');
    expect(q.get('client_id')).toBe(CLIENT_ID);
    expect(q.get('redirect_uri')).toBe(`http://127.0.0.1:${ports[0]}${CLOUDFLARE_OAUTH_CALLBACK_PATH}`);
    expect(q.get('scope')).toBe(SCOPES.join(' '));
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('state')).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(q.has('code_verifier')).toBe(false);
    // The code was traded once, as a public client trades it: no secret, the same redirect, and the verifier.
    expect(oauth.tokenRequests).toEqual([{ grant_type: 'authorization_code', code: expect.any(String), redirect_uri: q.get('redirect_uri'), client_id: CLIENT_ID, code_verifier: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) }]);
    expect(oauth.tokenRequests[0]).not.toHaveProperty('client_secret');
    // Its accounts were listed with the access token, as a pasted token's are.
    expect(oauth.api.requests.some((r) => r.path.startsWith('/accounts') && r.auth === 'cfat_issued_1_a1b2c3d4e5f6a7b8c9d0')).toBe(true);
    expect(oauth.callbacks).toEqual([200]);
    expect(await listening(ports[0])).toBe(false);

    // Kept in the user's own 0600 file as a Cloudflare sign-in, with its refresh token and expiry; never sent back.
    const kept = JSON.parse(fileText()).connections;
    expect(kept).toEqual([{ id: expect.any(String), provider: 'cloudflare', accountName: 'Bookshop Ltd', auth: { kind: 'cloudflare-oauth', accessToken: 'cfat_issued_1_a1b2c3d4e5f6a7b8c9d0', refreshToken: 'cfrt_issued_1_f9e8d7c6b5a4f3e2d1c0', expiresAt: expect.any(Number) } }]);
    expect(kept[0].auth.expiresAt).toBeGreaterThan(Date.now() + 3500_000);
    if (process.platform !== 'win32') expect(statSync(join(env.userData, HOSTING_CREDENTIALS_FILE)).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(result)).not.toMatch(/cfat_|cfrt_/);
    // Its sites are listed with it, as a pasted token's are.
    expect(await c.hostingListSites('cloudflare')).toMatchObject({ ok: true, accounts: [{ id: ACCOUNT }] });
  });

  it('refuses a callback without this sign-in’s state, and trades only the one that brings it back', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = await signInController(ports);
    oauth.browser = 'wrong-state-first';
    expect(await c.hostingSignIn('cloudflare')).toMatchObject({ ok: true });
    expect(oauth.callbacks).toEqual([400, 400, 200]);
    expect(oauth.tokenRequests).toHaveLength(1);
  });

  it('ends a sign-in declined in the browser without keeping anything', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = await signInController(ports);
    oauth.browser = 'deny';
    expect(await c.hostingSignIn('cloudflare')).toMatchObject({ ok: false, code: 'auth-rejected', message: expect.stringMatching(/declined/) });
    await vi.waitFor(() => expect(oauth.callbacks).toEqual([400]));
    expect(oauth.tokenRequests).toEqual([]);
    // Another refusal is not said to be the author's.
    oauth.denyError = 'server_error';
    const other = await c.hostingSignIn('cloudflare');
    expect(other).toMatchObject({ ok: false, code: 'auth-rejected', message: 'Cloudflare did not sign the app in. Try again.' });
    expect(await c.hostingCredentials.list()).toEqual([]);
    expect(await listening(ports[0])).toBe(false);
  });

  it('comes back on the next registered port when one is taken', async () => {
    const ports = await freePorts(3);
    await occupy(ports[0]);
    const { c, oauth } = await signInController(ports);
    expect(await c.hostingSignIn('cloudflare')).toMatchObject({ ok: true });
    expect(new URL(oauth.opened[0]).searchParams.get('redirect_uri')).toBe(`http://127.0.0.1:${ports[1]}${CLOUDFLARE_OAUTH_CALLBACK_PATH}`);
    expect(oauth.tokenRequests[0].redirect_uri).toBe(`http://127.0.0.1:${ports[1]}${CLOUDFLARE_OAUTH_CALLBACK_PATH}`);
  });

  it('offers the prefilled API-token page when every registered port is taken, without opening the browser', async () => {
    const ports = await freePorts(2);
    for (const p of ports) await occupy(p);
    const { c, oauth } = await signInController(ports);
    expect(await c.hostingSignIn('cloudflare')).toEqual({ ok: false, code: 'unavailable', message: expect.stringMatching(/every port.*API token/), fallbackUrl: CLOUDFLARE_TOKEN_TEMPLATE_URL });
    expect(oauth.opened).toEqual([]);
    expect(await c.hostingCredentials.list()).toEqual([]);
  });

  it('can be called off while it waits for the browser, leaving nothing listening and nothing kept, and started again', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = await signInController(ports);
    expect(await c.hostingSignInCancel()).toBe('not-found');
    oauth.browser = 'ignore';
    const waiting = c.hostingSignIn('cloudflare');
    await vi.waitFor(() => expect(oauth.opened).toHaveLength(1));
    expect(await listening(ports[0])).toBe(true);
    // One at a time.
    expect(await c.hostingSignIn('cloudflare')).toMatchObject({ ok: false, code: 'busy' });
    expect(await c.hostingSignInCancel()).toBe('requested');
    expect(await waiting).toEqual({ ok: false, code: 'cancelled', message: 'The sign-in was called off.' });
    expect(await listening(ports[0])).toBe(false);
    expect(oauth.tokenRequests).toEqual([]);
    expect(await c.hostingCredentials.list()).toEqual([]);
    // The same port is free for the next one.
    oauth.browser = 'follow';
    expect(await c.hostingSignIn('cloudflare')).toMatchObject({ ok: true });
  });

  it('can be called off while the code is traded, keeping nothing', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = await signInController(ports);
    let aborted = false;
    // Cloudflare never answers: only the sign-in's own signal ends the request.
    oauth.tokenHook = (_form, signal) =>
      new Promise((_, reject) =>
        signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('aborted', 'AbortError'));
        })
      );
    const waiting = c.hostingSignIn('cloudflare');
    await vi.waitFor(() => expect(oauth.tokenRequests).toHaveLength(1));
    expect(await c.hostingSignInCancel()).toBe('requested');
    expect(await waiting).toMatchObject({ ok: false, code: 'cancelled' });
    expect(aborted).toBe(true);
    expect(await c.hostingCredentials.list()).toEqual([]);
  });

  it('gives up when the browser does not come back in time, leaving nothing listening', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = await signInController(ports);
    oauth.browser = 'ignore';
    // A few minutes unless a test says otherwise.
    expect(c.hostingSignInTimeoutMs).toBeGreaterThanOrEqual(2 * 60_000);
    expect(c.hostingSignInTimeoutMs).toBeLessThanOrEqual(10 * 60_000);
    c.hostingSignInTimeoutMs = 50;
    expect(await c.hostingSignIn('cloudflare')).toMatchObject({ ok: false, code: 'failed', message: expect.stringMatching(/took too long/) });
    expect(await listening(ports[0])).toBe(false);
    expect(await c.hostingCredentials.list()).toEqual([]);
  });

  it('ends at once when the browser cannot be opened', async () => {
    const ports = await freePorts(1);
    const { c } = await signInController(ports);
    c.hostingOpenBrowser = async () => {
      throw new Error('no browser');
    };
    expect(await c.hostingSignIn('cloudflare')).toMatchObject({ ok: false, code: 'failed', message: expect.stringMatching(/browser could not be opened/) });
    expect(await listening(ports[0])).toBe(false);
    // Nothing is left under way: the next one starts.
    c.hostingOpenBrowser = async () => undefined;
    c.hostingSignInTimeoutMs = 20;
    expect(await c.hostingSignIn('cloudflare')).toMatchObject({ ok: false, code: 'failed', message: expect.stringMatching(/took too long/) });
  });

  it('renews the sign-in when it is about to expire, keeping the rotated refresh token, and asks to sign in again once Cloudflare refuses it', async () => {
    const ports = await freePorts(1);
    // An access token good for 30 seconds: less than any caller needs, so the first use renews it.
    const { c, oauth } = await signInController(ports, { expiresIn: 30 });
    const signedIn = await c.hostingSignIn('cloudflare');
    if (!signedIn.ok) throw new Error(signedIn.message);
    oauth.expiresIn = 3600;
    const [conn] = await c.hostingCredentials.list();
    const renewed = await c.hostingCredentials.access(conn.id);
    expect(renewed).toEqual({ ok: true, token: 'cfat_issued_2_a1b2c3d4e5f6a7b8c9d0', expiresAt: expect.any(Number), method: 'oauth' });
    expect(oauth.tokenRequests[1]).toEqual({ grant_type: 'refresh_token', refresh_token: 'cfrt_issued_1_f9e8d7c6b5a4f3e2d1c0', client_id: CLIENT_ID });
    expect(JSON.parse(fileText()).connections[0].auth).toMatchObject({ accessToken: 'cfat_issued_2_a1b2c3d4e5f6a7b8c9d0', refreshToken: 'cfrt_issued_2_f9e8d7c6b5a4f3e2d1c0' });
    // A refresh token Cloudflare refuses outright (revoked in the dashboard): the connection is removed, once. It was
    // asked with the rotated refresh token.
    // A 401 with nothing more said is a refusal too.
    oauth.tokenHook = async () => new Response('', { status: 401 });
    expect(await c.hostingCredentials.access(conn.id, { minValidMs: 2 * 3600_000 })).toMatchObject({ ok: false, code: 'auth-rejected', message: expect.stringMatching(/Sign in to Cloudflare again/) });
    expect(oauth.tokenRequests).toHaveLength(3);
    expect(oauth.tokenRequests[2].refresh_token).toBe('cfrt_issued_2_f9e8d7c6b5a4f3e2d1c0');
    expect(await c.hostingCredentials.list()).toEqual([]);
  });

  it('keeps a sign-in Cloudflare could not renew just now', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = await signInController(ports, { expiresIn: 30 });
    await c.hostingSignIn('cloudflare');
    const [conn] = await c.hostingCredentials.list();
    const answers: Array<() => Response | Promise<Response>> = [
      () => new Response('{}', { status: 429 }),
      () => new Response('{}', { status: 503 }),
      // Busy or failing, whatever the body says.
      () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 429 }),
      () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 502 }),
      // A success Cloudflare's answer does not make one of: no token type, another type, no expiry, not JSON.
      () => new Response(JSON.stringify({ access_token: 'cfat_x_0123456789abcdef', refresh_token: 'cfrt_x_0123456789abcdef', expires_in: 3600 }), { status: 200 }),
      () => new Response(JSON.stringify({ access_token: 'cfat_x_0123456789abcdef', expires_in: 3600, token_type: 'mac' }), { status: 200 }),
      () => new Response(JSON.stringify({ access_token: 'cfat_x_0123456789abcdef', token_type: 'bearer' }), { status: 200 }),
      () => new Response('<html>', { status: 200 }),
      // A refusal cut off as it was read is not one.
      () => new Response(new ReadableStream({ start: (ctl) => ctl.error(new Error('connection reset')) }), { status: 400 }),
      // A redirect is never followed, nor taken for a refusal.
      () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 302, headers: { Location: 'https://example.com/' } }),
      () => {
        throw new TypeError('fetch failed');
      }
    ];
    for (const answer of answers) {
      oauth.tokenHook = async () => answer();
      expect(await c.hostingCredentials.access(conn.id)).toMatchObject({ ok: false, code: 'failed' });
      expect(await c.hostingCredentials.list()).toEqual([conn]);
    }
    // Still the sign-in it was.
    expect(JSON.parse(fileText()).connections[0].auth.refreshToken).toBe('cfrt_issued_1_f9e8d7c6b5a4f3e2d1c0');
  });

  it('revokes the sign-in at Cloudflare as the author signs out, and signs out here even when Cloudflare cannot', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = await signInController(ports);
    await c.hostingSignIn('cloudflare');
    const out = await c.hostingDisconnect('cloudflare');
    expect(out).toMatchObject({ ok: true, connection: { connected: false } });
    expect(out).not.toHaveProperty('warning');
    expect(oauth.revoked).toEqual([{ token: 'cfrt_issued_1_f9e8d7c6b5a4f3e2d1c0', token_type_hint: 'refresh_token', client_id: CLIENT_ID }]);
    expect(oauth.refresh.size).toBe(0);
    expect(fileText()).not.toMatch(/cfat_|cfrt_/);

    // Renewed since: the refresh token revoked is the one it has now.
    await c.hostingSignIn('cloudflare');
    const [conn] = await c.hostingCredentials.list();
    await c.hostingCredentials.access(conn.id, { minValidMs: 2 * 3600_000 });
    expect(JSON.parse(fileText()).connections[0].auth.refreshToken).toBe('cfrt_issued_3_f9e8d7c6b5a4f3e2d1c0');
    oauth.revoked.length = 0;
    oauth.revokeStatus = 503;
    expect(await c.hostingDisconnect('cloudflare')).toMatchObject({ ok: true, connection: { connected: false }, warning: expect.stringMatching(/could not confirm the sign-in was revoked/) });
    expect(oauth.revoked).toEqual([{ token: 'cfrt_issued_3_f9e8d7c6b5a4f3e2d1c0', token_type_hint: 'refresh_token', client_id: CLIENT_ID }]);
    expect(await c.hostingCredentials.list()).toEqual([]);
  });
});

describe('a sign-in through the browser among the app’s other changes', () => {
  it('uses a new state, verifier and challenge for every sign-in', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = await signInController(ports);
    await c.hostingSignIn('cloudflare');
    await c.hostingDisconnect('cloudflare');
    await c.hostingSignIn('cloudflare');
    const [a, b] = oauth.opened.map((u) => new URL(u).searchParams);
    expect(a.get('state')).not.toBe(b.get('state'));
    expect(a.get('code_challenge')).not.toBe(b.get('code_challenge'));
    const [x, y] = oauth.tokenRequests.map((f) => f.code_verifier);
    expect(x).not.toBe(y);
    // Each verifier is the one its own challenge was made from.
    expect(createHash('sha256').update(x).digest('base64url')).toBe(a.get('code_challenge'));
    expect(createHash('sha256').update(y).digest('base64url')).toBe(b.get('code_challenge'));
  });

  it('is called off by a sign-out while the code is traded, and never brings the connection back', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = await signInController(ports);
    let release!: () => void;
    oauth.tokenHook = () => new Promise((r) => (release = () => r(undefined)));
    const waiting = c.hostingSignIn('cloudflare');
    await vi.waitFor(() => expect(oauth.tokenRequests).toHaveLength(1));
    expect(await c.hostingDisconnect('cloudflare')).toMatchObject({ ok: true, connection: { connected: false } });
    release();
    expect(await waiting).toMatchObject({ ok: false, code: 'cancelled' });
    expect(await c.hostingCredentials.list()).toEqual([]);
  });

  it('gives way to a pasted token only once the token is accepted, and never to a change asked for before it began', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = await signInController(ports);
    oauth.browser = 'ignore';
    const waiting = c.hostingSignIn('cloudflare');
    await vi.waitFor(() => expect(oauth.opened).toHaveLength(1));
    // A token Cloudflare refuses: the sign-in goes on waiting.
    expect(await c.hostingConnect('cloudflare', 'cfut_refused_0123456789abcdef')).toMatchObject({ ok: false, code: 'auth-rejected' });
    expect(await listening(ports[0])).toBe(true);
    // One it accepts: the sign-in gives way to it.
    oauth.api.token = 'cfut_accepted_0123456789abcdef';
    expect(await c.hostingConnect('cloudflare', 'cfut_accepted_0123456789abcdef')).toMatchObject({ ok: true, connection: { accounts: [{ method: 'token' }] } });
    expect(await waiting).toMatchObject({ ok: false, code: 'cancelled' });
    expect(await listening(ports[0])).toBe(false);

    // A sign-out asked for before a sign-in began, still waiting its turn, leaves that sign-in alone.
    let releaseOther!: () => void;
    c.hostingProviders.netlify = { ...c.hostingProviders.cloudflare!, id: 'netlify', signIn: undefined, verifyToken: () => new Promise((r) => (releaseOther = () => r({ accounts: [{ id: 'team', name: 'Team' }] }))) };
    const other = c.hostingConnect('netlify', 'nfp_0123456789abcdefghij');
    await vi.waitFor(() => expect(releaseOther).toBeTypeOf('function'));
    const signOut = c.hostingDisconnect('cloudflare');
    oauth.opened.length = 0;
    const next = c.hostingSignIn('cloudflare');
    await vi.waitFor(() => expect(oauth.opened).toHaveLength(1));
    releaseOther();
    await other;
    expect(await signOut).toMatchObject({ ok: true, connection: { connected: false } });
    expect(await listening(ports[0])).toBe(true);
    expect(await c.hostingSignInCancel()).toBe('requested');
    expect(await next).toMatchObject({ ok: false, code: 'cancelled' });
  });

  it('is called off at once while it waits its turn behind another connection, and keeps nothing once that one ends', async () => {
    const ports = await freePorts(1);
    const { c } = await signInController(ports);
    // Another host's token being checked holds the hosting queue.
    let releaseOther!: () => void;
    c.hostingProviders.netlify = {
      ...c.hostingProviders.cloudflare!,
      id: 'netlify',
      signIn: undefined,
      verifyToken: () => new Promise((r) => (releaseOther = () => r({ accounts: [{ id: 'team', name: 'Team' }] })))
    };
    const other = c.hostingConnect('netlify', 'nfp_0123456789abcdefghij');
    await vi.waitFor(() => expect(releaseOther).toBeTypeOf('function'));
    const waiting = c.hostingSignIn('cloudflare');
    // The code is traded, and the sign-in waits for the queue.
    await new Promise((r) => setTimeout(r, 100));
    expect(await c.hostingSignInCancel()).toBe('requested');
    expect(await waiting).toMatchObject({ ok: false, code: 'cancelled' });
    // Nothing is left under way: another one starts at once (and is called off in turn).
    const next = c.hostingSignIn('cloudflare');
    expect(await c.hostingSignInCancel()).toBe('requested');
    expect(await next).toMatchObject({ ok: false, code: 'cancelled' });
    releaseOther();
    expect(await other).toMatchObject({ ok: true });
    expect((await c.hostingCredentials.list()).map((x) => x.provider)).toEqual(['netlify']);
  });

  it('ends when the listener does, and never opens the browser, should a sign-in take longer to begin than it may wait', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = await signInController(ports);
    const cf = c.hostingProviders.cloudflare!;
    const slow = cf.signIn!;
    let release!: () => void;
    c.hostingProviders.cloudflare = { ...cf, signIn: { ...slow, begin: async (uri, signal) => (await new Promise<void>((r) => (release = r)), slow.begin(uri, signal)) } };
    c.hostingSignInTimeoutMs = 50;
    expect(await c.hostingSignIn('cloudflare')).toMatchObject({ ok: false, code: 'failed', message: expect.stringMatching(/took too long/) });
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(oauth.opened).toEqual([]);
    expect(await listening(ports[0])).toBe(false);
  });

  it('counts a token’s lifetime from when it was asked for, not from when the answer arrived', async () => {
    const clock = { t: Date.UTC(2026, 11, 1, 9) };
    const t0 = clock.t;
    const oauth = createCloudflareOAuth(
      { enabled: true, clientId: CLIENT_ID, ports: [45890], scopes: SCOPES },
      {
        now: () => clock.t,
        fetch: (async () => {
          clock.t += 25_000;
          return new Response(JSON.stringify({ access_token: 'cfat_late_0123456789abcdef', expires_in: 70, token_type: 'bearer' }), { status: 200 });
        }) as typeof fetch
      }
    );
    expect(await oauth.renew!('cfrt_old_0123456789abcdef', new AbortController().signal)).toEqual({ accessToken: 'cfat_late_0123456789abcdef', expiresAt: t0 + 70_000 });
  });

  it('waits for a renewal longer than the credential store does, so a late rotated token is still kept', async () => {
    const { HOSTING_RENEW_TIMEOUT_MS } = await import('../../src/main/hosting/credentials');
    const { CLOUDFLARE_OAUTH_RENEW_MS } = await import('../../src/main/hosting/cloudflare-oauth');
    expect(CLOUDFLARE_OAUTH_RENEW_MS).toBeGreaterThan(HOSTING_RENEW_TIMEOUT_MS);
    let signal: AbortSignal | null | undefined;
    const oauth = createCloudflareOAuth({ enabled: false, clientId: CLIENT_ID, ports: [], scopes: [] }, { renewMs: 40, requestMs: 10, fetch: (async (_u: unknown, init?: RequestInit) => ((signal = init?.signal), await new Promise((r) => setTimeout(r, 25)), new Response(JSON.stringify({ access_token: 'cfat_slow_0123456789abcdef', expires_in: 3600, token_type: 'bearer' }), { status: 200 }))) as typeof fetch });
    // Past the ordinary request deadline, within the renewal's own.
    expect(await oauth.renew!('cfrt_old_0123456789abcdef', new AbortController().signal)).toMatchObject({ accessToken: 'cfat_slow_0123456789abcdef' });
    expect(signal?.aborted).toBe(false);
  });

  it('never repeats what Cloudflare said of a failure', async () => {
    const secret = 'cfrt_echoed_secret_value';
    const oauth = createCloudflareOAuth({ enabled: false, clientId: CLIENT_ID, ports: [], scopes: [] }, { fetch: (async () => new Response(JSON.stringify({ error: secret, error_description: secret }), { status: 500 })) as typeof fetch });
    const e = await oauth.revoke!({ kind: 'cloudflare-oauth', accessToken: 'cfat_0123456789abcdef', refreshToken: secret, expiresAt: Date.now() + 1000 }, new AbortController().signal).catch((x) => x);
    expect(e).toBeInstanceOf(Error);
    expect(String(e.message)).not.toContain(secret);
    const r = await oauth.renew!(secret, new AbortController().signal).catch((x) => x);
    expect(String(r.message)).not.toContain(secret);
    const refusing = createCloudflareOAuth({ enabled: false, clientId: CLIENT_ID, ports: [], scopes: [] }, { fetch: (async () => new Response(JSON.stringify({ error: secret, error_description: secret }), { status: 400 })) as typeof fetch });
    const refused = await refusing.renew!(secret, new AbortController().signal).catch((x) => x);
    expect(refused.constructor.name).toBe('HostingRenewalRefused');
    expect(String(refused.message)).not.toContain(secret);
  });
});

describe('browser sign-in switched off', () => {
  it('ships switched off, offering the prefilled API-token page instead', async () => {
    expect(CLOUDFLARE_OAUTH.enabled).toBe(false);
    expect(createCloudflareOAuth(CLOUDFLARE_OAUTH).signIn).toBeUndefined();
    const c = new Controller(() => null);
    controllers.push(c);
    const status = await c.hostingStatus();
    expect(status.ok && status.connections.find((x) => x.provider === 'cloudflare')).not.toHaveProperty('browserSignIn');
    let opened = 0;
    c.hostingOpenBrowser = async () => void opened++;
    expect(await c.hostingSignIn('cloudflare')).toEqual({ ok: false, code: 'unavailable', message: expect.stringMatching(/API token/), fallbackUrl: CLOUDFLARE_TOKEN_TEMPLATE_URL });
    expect(opened).toBe(0);
  });

  it('is off without a client ID, a port, or the scope that brings a refresh token', () => {
    const on: CloudflareOAuthConfig = { enabled: true, clientId: CLIENT_ID, ports: [45890], scopes: SCOPES };
    expect(createCloudflareOAuth(on).signIn).toBeDefined();
    expect(createCloudflareOAuth({ ...on, clientId: '' })).toEqual({});
    expect(createCloudflareOAuth({ ...on, ports: [] }).signIn).toBeUndefined();
    expect(createCloudflareOAuth({ ...on, scopes: ['account:read'] }).signIn).toBeUndefined();
    expect(createCloudflareOAuth({ ...on, enabled: false }).signIn).toBeUndefined();
    // Renewing and revoking a kept sign-in need only the client.
    expect(createCloudflareOAuth({ ...on, enabled: false }).renew).toBeDefined();
    expect(createCloudflareOAuth({ ...on, enabled: false }).revoke).toBeDefined();
    // Shipped with no scopes until #2628 records them, so it cannot be switched on with unchecked ones.
    expect(createCloudflareOAuth({ ...CLOUDFLARE_OAUTH, enabled: true, clientId: CLIENT_ID }).signIn).toBeUndefined();
  });

  it('prefills the API-token page with every permission publishing needs, for every account and zone', () => {
    const url = new URL(CLOUDFLARE_TOKEN_TEMPLATE_URL);
    expect(`${url.origin}${url.pathname}`).toBe('https://dash.cloudflare.com/profile/api-tokens');
    expect(url.searchParams.get('accountId')).toBe('*');
    expect(url.searchParams.get('zoneId')).toBe('all');
    expect(url.searchParams.get('name')).toBe('SiteOrigin Builder');
    for (const k of ['permissionGroupKeys', 'accountId', 'zoneId', 'name']) expect(url.searchParams.getAll(k)).toHaveLength(1);
    expect([...url.searchParams.keys()].sort()).toEqual(['accountId', 'name', 'permissionGroupKeys', 'zoneId']);
    expect(JSON.parse(url.searchParams.get('permissionGroupKeys')!)).toEqual([
      { key: 'account_settings', type: 'read' },
      { key: 'user_details', type: 'read' },
      { key: 'page', type: 'edit' },
      { key: 'workers_scripts', type: 'edit' },
      { key: 'workers_routes', type: 'edit' },
      { key: 'zone', type: 'read' },
      { key: 'dns', type: 'edit' },
      // Zone › Single Redirect › Edit, for sending www to a bare domain (#3328).
      { key: 'dynamic_redirect', type: 'edit' }
    ]);
    expect(CLOUDFLARE_TOKEN_PERMISSIONS.every((p) => p.type === 'read' || p.type === 'edit')).toBe(true);
  });
});
