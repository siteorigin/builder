/**
 * Signing in to Vercel through the browser (#3886), through the controller, against a fake Vercel: Sign in with
 * Vercel's endpoints (a public client with PKCE S256, refresh-token rotation, revocation) and the few REST endpoints a
 * connection reads, with a stand-in for the system browser that follows the authorize page back to the app's real
 * loopback listener. The callback with this sign-in's state is the one claimed, and its code traded once; the sign-in
 * is kept in the user's own file as a Vercel sign-in and renewed one renewal at a time; a refused, cancelled or
 * unreadable sign-in keeps nothing; signing out revokes it at Vercel; and the token stays the way in where sign-in is
 * not offered.
 */
import { createHash } from 'node:crypto';
import { createServer, request, type Server } from 'node:http';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VERCEL_TOKENS_URL } from '@shared/hosting';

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
const { createVercelAdapter, VERCEL_API } = await import('../../src/main/hosting/vercel');
const {
  createVercelOAuth,
  VERCEL_OAUTH,
  VERCEL_OAUTH_AUTHORIZE_URL,
  VERCEL_OAUTH_CALLBACK_PATH,
  VERCEL_OAUTH_REVOKE_URL,
  VERCEL_OAUTH_SCOPE,
  VERCEL_OAUTH_TOKEN_URL,
  vercelOAuthOptedIn,
  vercelOAuthReady
} = await import('../../src/main/hosting/vercel-oauth');
const { HOSTING_CREDENTIALS_FILE, HostingRenewalRefused } = await import('../../src/main/hosting/credentials');
type VercelOAuthConfig = import('../../src/main/hosting/vercel-oauth').VercelOAuthConfig;

const CLIENT_ID = 'cl_3b7f1d9e5a2c4e6f8a0b';

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const holders: Server[] = [];
beforeEach(() => {
  env.userData = realpathSync(mkdtempSync(join(tmpdir(), 'so-vercel-signin-')));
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
/** Every page the loopback listener answered the browser with, as the browser saw it. */
const pagesSeen: string[] = [];
/** A browser's GET of `url`: its status. */
const browse = (url: string) =>
  new Promise<number>((resolve, reject) => {
    const req = request(url, { agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => (pagesSeen.push(body), resolve(res.statusCode ?? 0)));
    });
    req.on('error', reject);
    req.end();
  });

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/**
 * Sign in with Vercel, as a public client meets it: the authorize page gives a code for the redirect, client and
 * challenge it was asked with; the token endpoint trades it once for the verifier, and renews a refresh token once,
 * rotating it; revoke ends a grant. Its REST API answers the latest access token alone, for a user whose personal
 * account is a default team.
 */
function fakeVercelSignIn(o: { expiresIn?: number } = {}) {
  let n = 0;
  const codes = new Map<string, { clientId: string; redirectUri: string; challenge: string }>();
  const oauth = {
    /** Every form posted to the token and revoke endpoints. */
    tokenRequests: [] as Record<string, string>[],
    revoked: [] as Record<string, string>[],
    /** Live refresh tokens, and the access tokens the REST API takes. */
    refresh: new Set<string>(),
    access: new Set<string>(),
    expiresIn: o.expiresIn ?? 3600,
    /** Answers the next token request in place of the fake, when set. */
    tokenHook: null as null | ((form: Record<string, string>, signal: AbortSignal | null | undefined) => Promise<Response | undefined>),
    revokeStatus: 200,
    /** What the browser stand-in does with the authorize page: follow it back to the app (default), or nothing. */
    browser: 'follow' as 'follow' | 'ignore' | 'wrong-state-first' | 'deny',
    opened: [] as string[],
    callbacks: [] as number[],
    /** Every REST request, with the bearer it carried. */
    api: [] as { path: string; auth: string | null }[],
    /** The REST API refuses every token, even one Vercel just issued. */
    apiRefuses: false
  };
  const issue = () => {
    n++;
    const access = `vca_issued_${n}_a1b2c3d4e5f6a7b8c9d0`;
    const refresh = `vcr_issued_${n}_f9e8d7c6b5a4f3e2d1c0`;
    oauth.refresh.add(refresh);
    oauth.access.add(access);
    // An ID token, which the app never keeps.
    return {
      access_token: access,
      refresh_token: refresh,
      id_token: `eyJ.id_token_${n}.sig`,
      expires_in: oauth.expiresIn,
      token_type: 'Bearer',
      scope: VERCEL_OAUTH_SCOPE
    };
  };
  const fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.startsWith(VERCEL_API) && url !== VERCEL_OAUTH_TOKEN_URL && url !== VERCEL_OAUTH_REVOKE_URL) {
      const u = new URL(url);
      const auth = new Headers(init?.headers).get('authorization');
      oauth.api.push({ path: `${u.pathname}${u.search}`, auth });
      if (oauth.apiRefuses || !auth || !oauth.access.has(auth.replace(/^Bearer /, '')))
        return json(401, { error: { code: 'forbidden', message: 'Not authorized' } });
      if (u.pathname === '/v2/user')
        return json(200, { user: { id: 'user_sam', username: 'sam', name: 'Sam Example', defaultTeamId: 'team_sam' } });
      if (u.pathname === '/v2/teams')
        return json(200, { teams: [{ id: 'team_sam', slug: 'sam', name: 'Sam’s projects' }], pagination: { next: null } });
      if (u.pathname === '/v10/projects')
        return json(200, { projects: [{ id: 'prj_books', name: 'bookshop' }], pagination: { next: null } });
      return json(404, { error: { code: 'not_found' } });
    }
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/x-www-form-urlencoded');
    const form = Object.fromEntries(new URLSearchParams(String(init?.body)));
    if (url === VERCEL_OAUTH_REVOKE_URL) {
      oauth.revoked.push(form);
      if (oauth.revokeStatus !== 200) return json(oauth.revokeStatus, { error: 'server_error' });
      oauth.refresh.delete(form.token);
      return new Response(null, { status: 200 });
    }
    expect(url).toBe(VERCEL_OAUTH_TOKEN_URL);
    oauth.tokenRequests.push(form);
    const hooked = await oauth.tokenHook?.(form, init?.signal);
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (hooked) return hooked;
    if (form.client_id !== CLIENT_ID) return json(401, { error: 'invalid_client' });
    if (form.grant_type === 'authorization_code') {
      const c = codes.get(form.code);
      codes.delete(form.code);
      if (!c || c.redirectUri !== form.redirect_uri || c.clientId !== form.client_id) return json(400, { error: 'invalid_grant' });
      if (
        createHash('sha256')
          .update(form.code_verifier ?? '')
          .digest('base64url') !== c.challenge
      )
        return json(400, { error: 'invalid_grant' });
      return json(200, issue());
    }
    if (form.grant_type === 'refresh_token') {
      if (!oauth.refresh.delete(form.refresh_token)) return json(400, { error: 'invalid_grant' });
      return json(200, issue());
    }
    return json(400, { error: 'unsupported_grant_type' });
  }) as typeof globalThis.fetch;

  /** The system browser: opens Vercel's authorize page, which, signed in, sends it back to the app. */
  const openBrowser = async (href: string) => {
    oauth.opened.push(href);
    if (oauth.browser === 'ignore') return;
    const q = new URL(href).searchParams;
    const back = new URL(q.get('redirect_uri')!);
    if (oauth.browser === 'deny') back.search = new URLSearchParams({ error: 'access_denied', state: q.get('state')! }).toString();
    else {
      const code = `code_${codes.size + 1}_${Math.random().toString(36).slice(2)}`;
      codes.set(code, { clientId: q.get('client_id')!, redirectUri: back.href, challenge: q.get('code_challenge')! });
      back.search = new URLSearchParams({ code, state: q.get('state')! }).toString();
    }
    setTimeout(
      () =>
        void (async () => {
          if (oauth.browser === 'wrong-state-first') {
            const forged = new URL(back.href);
            forged.searchParams.set('state', 'not-this-sign-ins');
            oauth.callbacks.push(await browse(forged.href));
            const missing = new URL(back.href);
            missing.searchParams.delete('state');
            oauth.callbacks.push(await browse(missing.href));
          }
          oauth.callbacks.push(await browse(back.href));
        })(),
      5
    );
  };
  return { oauth, fetch, openBrowser };
}

/** A controller whose Vercel adapter has sign-in switched on for `ports`, against the fake. */
function signInController(ports: number[], o: { expiresIn?: number; config?: Partial<VercelOAuthConfig> } = {}) {
  const fake = fakeVercelSignIn(o);
  const c = new Controller(() => null);
  controllers.push(c);
  const config: VercelOAuthConfig = { enabled: true, clientId: CLIENT_ID, ports, ...o.config };
  c.hostingProviders = {
    vercel: createVercelAdapter({ fetch: (url, init) => fake.fetch(url, init), oauth: config, sleep: async () => undefined })
  };
  c.hostingOpenBrowser = fake.openBrowser;
  return { c, ...fake };
}

const fileText = () => readFileSync(join(env.userData, HOSTING_CREDENTIALS_FILE), 'utf8');

describe('signing in to Vercel through the browser', () => {
  it('opens Vercel’s authorize page with PKCE S256, trades the code the browser brings back, and keeps a Vercel sign-in for the account it reaches', async () => {
    const ports = await freePorts(2);
    const { c, oauth } = signInController(ports);
    expect((await c.hostingStatus()) as unknown).toMatchObject({
      ok: true,
      connections: expect.arrayContaining([expect.objectContaining({ provider: 'vercel', browserSignIn: true, connected: false })])
    });

    const result = await c.hostingSignIn('vercel');
    expect(result).toEqual({
      ok: true,
      connection: expect.objectContaining({
        provider: 'vercel',
        connected: true,
        accounts: [{ id: expect.stringMatching(/^hc_[0-9a-f]{24}$/), name: 'Sam’s projects', method: 'oauth' }],
        browserSignIn: true
      }),
      connectionId: expect.stringMatching(/^hc_[0-9a-f]{24}$/),
      accounts: [{ id: 'team_sam', name: 'Sam’s projects' }]
    });

    // Vercel's page, for this client, with the exact loopback redirect, the scope, a state and an S256 challenge.
    expect(oauth.opened).toHaveLength(1);
    const page = new URL(oauth.opened[0]);
    expect(`${page.origin}${page.pathname}`).toBe(VERCEL_OAUTH_AUTHORIZE_URL);
    const q = page.searchParams;
    expect(q.get('response_type')).toBe('code');
    expect(q.get('client_id')).toBe(CLIENT_ID);
    expect(q.get('redirect_uri')).toBe(`http://127.0.0.1:${ports[0]}${VERCEL_OAUTH_CALLBACK_PATH}`);
    expect(q.get('scope')).toBe('openid offline_access');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get('state')).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(q.has('code_verifier')).toBe(false);
    // Traded once, as a public client trades it: no secret, the same redirect, and the verifier.
    expect(oauth.tokenRequests).toEqual([
      {
        grant_type: 'authorization_code',
        code: expect.any(String),
        redirect_uri: q.get('redirect_uri'),
        client_id: CLIENT_ID,
        code_verifier: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/)
      }
    ]);
    expect(oauth.tokenRequests[0]).not.toHaveProperty('client_secret');
    // Its account was read with the access token, as a pasted token's is.
    expect(oauth.api.some((r) => r.path === '/v2/user' && r.auth === 'Bearer vca_issued_1_a1b2c3d4e5f6a7b8c9d0')).toBe(true);
    expect(oauth.callbacks).toEqual([200]);
    expect(await listening(ports[0])).toBe(false);

    // Kept in the user's own 0600 file as a Vercel sign-in, with its refresh token and expiry, never the ID token.
    const kept = JSON.parse(fileText()).connections;
    expect(kept).toEqual([
      {
        id: expect.any(String),
        provider: 'vercel',
        accountName: 'Sam’s projects',
        auth: {
          kind: 'vercel-oauth',
          accessToken: 'vca_issued_1_a1b2c3d4e5f6a7b8c9d0',
          refreshToken: 'vcr_issued_1_f9e8d7c6b5a4f3e2d1c0',
          expiresAt: expect.any(Number)
        },
        reach: ['team_sam']
      }
    ]);
    expect(kept[0].auth.expiresAt).toBeGreaterThan(Date.now() + 3500_000);
    expect(fileText()).not.toMatch(/id_token/);
    if (process.platform !== 'win32') expect(statSync(join(env.userData, HOSTING_CREDENTIALS_FILE)).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(result)).not.toMatch(/vca_|vcr_/);
    // Its projects are listed with it, as a pasted token's are.
    expect(await c.hostingListSites('vercel')).toMatchObject({ ok: true, sites: [{ id: 'prj_books', name: 'bookshop' }] });
  });

  it('claims only the callback that brings this sign-in’s state, and trades its code once', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = signInController(ports);
    oauth.browser = 'wrong-state-first';
    expect(await c.hostingSignIn('vercel')).toMatchObject({ ok: true });
    expect(oauth.callbacks).toEqual([400, 400, 200]);
    expect(oauth.tokenRequests).toHaveLength(1);
    // Nothing the browser was shown holds a token.
    expect(pagesSeen.join('\n')).not.toMatch(/vca_|vcr_/);
  });

  it('ends a sign-in declined in the browser without keeping anything', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = signInController(ports);
    oauth.browser = 'deny';
    expect(await c.hostingSignIn('vercel')).toMatchObject({ ok: false, code: 'auth-rejected', message: expect.stringMatching(/declined/) });
    expect(oauth.tokenRequests).toEqual([]);
    expect(await c.hostingCredentials.list()).toEqual([]);
    expect(await listening(ports[0])).toBe(false);
  });

  it('keeps nothing when Vercel refuses the code or answers what is no sign-in, and never repeats what it said', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = signInController(ports);
    oauth.tokenHook = async () => json(400, { error: 'invalid_grant', error_description: 'secret-detail vca_leaked_0123456789' });
    const refused = await c.hostingSignIn('vercel');
    expect(refused).toEqual({ ok: false, code: 'auth-rejected', message: 'Vercel did not accept the sign-in. Sign in to Vercel again.' });
    oauth.tokenHook = async () => json(503, { error: 'temporarily_unavailable' });
    expect(await c.hostingSignIn('vercel')).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringMatching(/could not finish the sign-in just now/)
    });
    for (const answer of [
      // No refresh token: a sign-in that could not be renewed in an hour is not kept.
      { access_token: 'vca_x_0123456789abcdef', expires_in: 3600, token_type: 'Bearer' },
      // No lifetime: not kept, and the grant it holds is ended.
      { access_token: 'vca_x_0123456789abcdef', refresh_token: 'vcr_nolife_0123456789abcdef', token_type: 'Bearer' },
      { access_token: 'vca_x_0123456789abcdef', refresh_token: 'vcr_x_0123456789abcdef', expires_in: 3600, token_type: 'mac' },
      { access_token: 'vca_x_0123456789abcdef', refresh_token: 'vcr_x_0123456789abcdef', token_type: 'Bearer' },
      { access_token: 'short', refresh_token: 'vcr_x_0123456789abcdef', expires_in: 3600, token_type: 'Bearer' }
    ]) {
      oauth.tokenHook = async () => json(200, answer);
      expect(await c.hostingSignIn('vercel')).toMatchObject({
        ok: false,
        code: 'failed',
        message: expect.stringMatching(/could not be read/)
      });
    }
    expect(await c.hostingCredentials.list()).toEqual([]);
    expect(JSON.stringify(refused)).not.toMatch(/secret-detail|vca_leaked/);
    await vi.waitFor(() => expect(oauth.revoked.map((r) => r.token)).toContain('vcr_nolife_0123456789abcdef'));
  });

  it('comes back on the next registered port when one is taken, and offers the token page when all are', async () => {
    const ports = await freePorts(3);
    await occupy(ports[0]);
    const { c, oauth } = signInController(ports);
    expect(await c.hostingSignIn('vercel')).toMatchObject({ ok: true });
    expect(new URL(oauth.opened[0]).searchParams.get('redirect_uri')).toBe(`http://127.0.0.1:${ports[1]}${VERCEL_OAUTH_CALLBACK_PATH}`);

    const busy = await freePorts(2);
    for (const p of busy) await occupy(p);
    const other = signInController(busy);
    expect(await other.c.hostingSignIn('vercel')).toEqual({
      ok: false,
      code: 'unavailable',
      message: expect.stringMatching(/every port.*API token/),
      fallbackUrl: VERCEL_TOKENS_URL
    });
    expect(other.oauth.opened).toEqual([]);
  });

  it('can be called off while the code is traded, keeping nothing, and ends a grant Vercel issued meanwhile', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = signInController(ports);
    let aborted = false;
    let answer!: (r: Response) => void;
    oauth.tokenHook = (_form, signal) =>
      new Promise((resolve) => {
        answer = resolve;
        signal?.addEventListener('abort', () => (aborted = true));
      });
    const waiting = c.hostingSignIn('vercel');
    await vi.waitFor(() => expect(oauth.tokenRequests).toHaveLength(1));
    expect(await c.hostingSignInCancel()).toBe('requested');
    expect(await waiting).toMatchObject({ ok: false, code: 'cancelled' });
    // The exchange is never cut off: a grant it brings is ended rather than left live.
    expect(aborted).toBe(false);
    answer(
      json(200, {
        access_token: 'vca_late_0123456789abcdef',
        refresh_token: 'vcr_late_0123456789abcdef',
        expires_in: 3600,
        token_type: 'bearer'
      })
    );
    await vi.waitFor(() =>
      expect(oauth.revoked).toEqual([{ token: 'vcr_late_0123456789abcdef', token_type_hint: 'refresh_token', client_id: CLIENT_ID }])
    );
    expect(await c.hostingCredentials.list()).toEqual([]);
  });

  it('ends a sign-in Vercel issued that reaches no account, keeping nothing', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = signInController(ports);
    // Vercel took the grant, then refuses its own token: the sign-in is not kept, and its grant is ended.
    oauth.apiRefuses = true;
    expect(await c.hostingSignIn('vercel')).toMatchObject({ ok: false, code: 'auth-rejected' });
    expect(await c.hostingCredentials.list()).toEqual([]);
    await vi.waitFor(() =>
      expect(oauth.revoked).toEqual([
        { token: 'vcr_issued_1_f9e8d7c6b5a4f3e2d1c0', token_type_hint: 'refresh_token', client_id: CLIENT_ID }
      ])
    );
  });

  it('renews the sign-in once for every caller that needs it, keeping the rotated refresh token, and asks to sign in again once Vercel refuses it', async () => {
    const ports = await freePorts(1);
    // An access token good for 30 seconds: less than any caller needs, so the first use renews it.
    const { c, oauth } = signInController(ports, { expiresIn: 30 });
    expect(await c.hostingSignIn('vercel')).toMatchObject({ ok: true });
    oauth.expiresIn = 3600;
    const [conn] = await c.hostingCredentials.list();
    // Three callers at once share one renewal: a rotated refresh token is sent once.
    const all = await Promise.all([
      c.hostingCredentials.access(conn.id),
      c.hostingCredentials.access(conn.id, { provider: 'vercel' }),
      c.hostingCredentials.access(conn.id)
    ]);
    for (const renewed of all)
      expect(renewed).toEqual({ ok: true, token: 'vca_issued_2_a1b2c3d4e5f6a7b8c9d0', expiresAt: expect.any(Number), method: 'oauth' });
    expect(oauth.tokenRequests.slice(1)).toEqual([
      { grant_type: 'refresh_token', refresh_token: 'vcr_issued_1_f9e8d7c6b5a4f3e2d1c0', client_id: CLIENT_ID }
    ]);
    expect(JSON.parse(fileText()).connections[0].auth).toEqual({
      kind: 'vercel-oauth',
      accessToken: 'vca_issued_2_a1b2c3d4e5f6a7b8c9d0',
      refreshToken: 'vcr_issued_2_f9e8d7c6b5a4f3e2d1c0',
      expiresAt: expect.any(Number)
    });
    // A refresh token Vercel refuses outright: the connection is removed, once, and the author signs in again.
    oauth.tokenHook = async () => json(400, { error: 'invalid_grant' });
    expect(await c.hostingCredentials.access(conn.id, { minValidMs: 2 * 3600_000 })).toMatchObject({
      ok: false,
      code: 'auth-rejected',
      message: expect.stringMatching(/Sign in to Vercel again/)
    });
    expect(oauth.tokenRequests.at(-1)?.refresh_token).toBe('vcr_issued_2_f9e8d7c6b5a4f3e2d1c0');
    expect(await c.hostingCredentials.list()).toEqual([]);
  });

  it('keeps a sign-in Vercel could not renew just now', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = signInController(ports, { expiresIn: 30 });
    await c.hostingSignIn('vercel');
    const [conn] = await c.hostingCredentials.list();
    const answers: Array<() => Response> = [
      () => json(429, {}),
      () => json(503, {}),
      () => json(502, { error: 'invalid_grant' }),
      () => json(200, { access_token: 'vca_x_0123456789abcdef', refresh_token: 'vcr_x_0123456789abcdef', expires_in: 3600 }),
      // No rotated refresh token: Vercel rotates it on every renewal, so this is no renewal.
      () => json(200, { access_token: 'vca_x_0123456789abcdef', expires_in: 3600, token_type: 'Bearer' }),
      // The app's client or request refused, not the author's grant: never a reason to remove the sign-in.
      () => json(401, { error: 'invalid_client' }),
      () => json(400, { error: 'invalid_request' }),
      () => new Response('<html>', { status: 200 }),
      () => {
        throw new TypeError('fetch failed');
      }
    ];
    for (const answer of answers) {
      oauth.tokenHook = async () => answer();
      expect(await c.hostingCredentials.access(conn.id)).toMatchObject({ ok: false, code: 'failed' });
      expect(await c.hostingCredentials.list()).toEqual([conn]);
    }
    expect(JSON.parse(fileText()).connections[0].auth.refreshToken).toBe('vcr_issued_1_f9e8d7c6b5a4f3e2d1c0');
  });

  it('asks to sign in again, not for a new token, when Vercel refuses the sign-in’s access token', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = signInController(ports);
    await c.hostingSignIn('vercel');
    oauth.access.clear();
    expect(await c.hostingListSites('vercel')).toMatchObject({
      ok: false,
      code: 'auth-rejected',
      message: expect.stringMatching(/Sign in to Vercel again/)
    });
  });

  it('revokes the sign-in at Vercel as the author signs out, and signs out here even when Vercel cannot', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = signInController(ports);
    await c.hostingSignIn('vercel');
    const out = await c.hostingDisconnect('vercel');
    expect(out).toMatchObject({ ok: true, connection: { connected: false } });
    expect(out).not.toHaveProperty('warning');
    expect(oauth.revoked).toEqual([{ token: 'vcr_issued_1_f9e8d7c6b5a4f3e2d1c0', token_type_hint: 'refresh_token', client_id: CLIENT_ID }]);
    expect(fileText()).not.toMatch(/vca_|vcr_/);

    await c.hostingSignIn('vercel');
    oauth.revoked.length = 0;
    oauth.revokeStatus = 503;
    expect(await c.hostingDisconnect('vercel')).toMatchObject({
      ok: true,
      connection: { connected: false },
      warning: expect.stringMatching(/Vercel could not confirm the sign-in was revoked/)
    });
    expect(oauth.revoked).toEqual([{ token: 'vcr_issued_2_f9e8d7c6b5a4f3e2d1c0', token_type_hint: 'refresh_token', client_id: CLIENT_ID }]);
    expect(await c.hostingCredentials.list()).toEqual([]);
  });

  it('keeps a pasted token beside a sign-in, and never puts one in a sign-in’s place', async () => {
    const ports = await freePorts(1);
    const { c, oauth } = signInController(ports);
    const signedIn = await c.hostingSignIn('vercel');
    if (!signedIn.ok) throw new Error(signedIn.message);
    // A token Vercel takes, pasted to replace the sign-in: refused, and the sign-in kept as it was.
    oauth.access.add('vcp_pasted_0123456789abcdef');
    expect(await c.hostingConnect('vercel', 'vcp_pasted_0123456789abcdef', signedIn.connectionId)).toMatchObject({
      ok: false,
      code: 'invalid',
      message: expect.stringMatching(/signing in through the browser/)
    });
    expect(JSON.parse(fileText()).connections.map((x: { auth: { kind: string } }) => x.auth.kind)).toEqual(['vercel-oauth']);
    // Pasted as another account's, it is kept beside the sign-in.
    expect(await c.hostingConnect('vercel', 'vcp_pasted_0123456789abcdef')).toMatchObject({ ok: true });
    expect(JSON.parse(fileText()).connections.map((x: { auth: { kind: string } }) => x.auth.kind)).toEqual(['vercel-oauth', 'token']);
  });
});

describe('Vercel browser sign-in as shipped', () => {
  it('has its registered client but is not offered until Vercel lets its token publish, and the token stays the way in', async () => {
    expect(process.env.SITEORIGIN_VERCEL_OAUTH).toBeUndefined();
    expect(VERCEL_OAUTH.clientId).toBe('cl_hkhPSw831rPlEajluhLhBkZ1MTPU5gmW');
    expect(VERCEL_OAUTH.ports).toEqual([45900, 45901, 45902, 45903, 45904]);
    expect(VERCEL_OAUTH.enabled).toBe(false);
    expect(vercelOAuthReady(VERCEL_OAUTH)).toBe(false);
    // A sign-in kept from a test run is still renewed and revoked.
    const shipped = createVercelOAuth(VERCEL_OAUTH);
    expect(shipped.signIn).toBeUndefined();
    expect(shipped.renew).toBeDefined();
    expect(shipped.revoke).toBeDefined();
    const c = new Controller(() => null);
    controllers.push(c);
    const status = await c.hostingStatus();
    expect(status.ok && status.connections.find((x) => x.provider === 'vercel')).not.toHaveProperty('browserSignIn');
    let opened = 0;
    c.hostingOpenBrowser = async () => void opened++;
    expect(await c.hostingSignIn('vercel')).toEqual({
      ok: false,
      code: 'unavailable',
      message: expect.stringMatching(/API token/),
      fallbackUrl: VERCEL_TOKENS_URL
    });
    expect(opened).toBe(0);
  });

  it('is offered only when SITEORIGIN_VERCEL_OAUTH=1 asks for it', () => {
    expect(vercelOAuthOptedIn({ SITEORIGIN_VERCEL_OAUTH: '1' })).toBe(true);
    expect(vercelOAuthOptedIn({})).toBe(false);
    expect(vercelOAuthOptedIn({ SITEORIGIN_VERCEL_OAUTH: '0' })).toBe(false);
    expect(vercelOAuthOptedIn({ SITEORIGIN_VERCEL_OAUTH: 'true' })).toBe(false);
  });

  it('is off without a client ID or a port, and renews and revokes a kept sign-in with the client alone', () => {
    const on: VercelOAuthConfig = { enabled: true, clientId: CLIENT_ID, ports: [45900] };
    expect(createVercelOAuth(on).signIn).toBeDefined();
    expect(vercelOAuthReady({ ...on, clientId: '' })).toBe(false);
    expect(createVercelOAuth({ ...on, clientId: '' })).toEqual({});
    expect(createVercelOAuth({ ...on, ports: [] }).signIn).toBeUndefined();
    expect(createVercelOAuth({ ...on, enabled: false }).signIn).toBeUndefined();
    expect(createVercelOAuth({ ...on, enabled: false }).renew).toBeDefined();
    expect(createVercelOAuth({ ...on, enabled: false }).revoke).toBeDefined();
    // Its ports are apart from Cloudflare’s (45890–45894) and Netlify’s (45895–45899).
    expect(VERCEL_OAUTH.ports.every((p) => p < 45890 || p > 45899)).toBe(true);
  });

  it('says a refusal is the grant gone only on a definite 4xx, never a busy Vercel', async () => {
    const answers: Array<[Response, boolean]> = [
      [json(400, { error: 'invalid_grant' }), true],
      [json(400, {}), true],
      [json(401, {}), true],
      [json(401, { error: 'invalid_client' }), false],
      [json(400, { error: 'invalid_request' }), false],
      [json(400, { error: 'unsupported_grant_type' }), false],
      [json(403, { error: 'invalid_grant' }), true],
      [json(403, {}), false],
      [json(429, { error: 'invalid_grant' }), false],
      [json(500, { error: 'invalid_grant' }), false]
    ];
    for (const [answer, refused] of answers) {
      const oauth = createVercelOAuth({ enabled: true, clientId: CLIENT_ID, ports: [45900] }, { fetch: async () => answer.clone() });
      const renewal = oauth.renew!('vcr_0123456789abcdef', new AbortController().signal);
      if (refused) await expect(renewal).rejects.toBeInstanceOf(HostingRenewalRefused);
      else await expect(renewal).rejects.not.toBeInstanceOf(HostingRenewalRefused);
    }
  });

  it('counts a token’s lifetime from when it was asked for, and waits for a renewal longer than the credential store does', async () => {
    let clock = 1_000_000;
    const oauth = createVercelOAuth(
      { enabled: true, clientId: CLIENT_ID, ports: [45900] },
      {
        now: () => clock,
        fetch: async () => {
          clock += 5_000;
          return json(200, {
            access_token: 'vca_r_0123456789abcdef',
            refresh_token: 'vcr_r_0123456789abcdef',
            expires_in: 3600,
            token_type: 'Bearer'
          });
        }
      }
    );
    expect(await oauth.renew!('vcr_0123456789abcdef', new AbortController().signal)).toEqual({
      accessToken: 'vca_r_0123456789abcdef',
      refreshToken: 'vcr_r_0123456789abcdef',
      expiresAt: 1_000_000 + 3600_000
    });
    const { HOSTING_RENEW_TIMEOUT_MS } = await import('../../src/main/hosting/credentials');
    const { VERCEL_OAUTH_RENEW_MS } = await import('../../src/main/hosting/vercel-oauth');
    expect(VERCEL_OAUTH_RENEW_MS).toBeGreaterThan(HOSTING_RENEW_TIMEOUT_MS);
  });
});
