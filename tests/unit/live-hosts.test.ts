// The live publish check's own logic (tests/e2e/live-hosts.mjs, #2638), offline with a fake fetch: which hosts run,
// target names, keeping tokens out of what it prints, deleting each kind of target, and reading the live website.
import { describe, expect, it } from 'vitest';
import { CLOUDFLARE_API } from '../../src/main/hosting/cloudflare-api';
import { CLOUDFLARE_OAUTH_AUTHORIZE_URL } from '../../src/main/hosting/cloudflare-oauth';
import { NETLIFY_AUTHORIZE_URL } from '../../src/main/hosting/netlify-oauth';
import { NETLIFY_API } from '../../src/main/hosting/netlify';
import { netlifyRuntime } from '../../src/main/hosting/netlify-build';
import { VERCEL_API } from '../../src/main/hosting/vercel';
import { CLOUD_HOSTING_PROVIDERS, HOSTING_PROVIDER_KINDS, PAGES_NAME_RE, hostingKindTakes } from '../../src/shared/hosting';
// prettier-ignore
// @ts-expect-error: a plain module of the end-to-end scripts, with no types.
import { API, BASELINE_HEADERS, LIVE_HOSTS, NETLIFY_NODE_MAJOR, SERVED_FILE, checkLive, confirmedResult, deleteTarget, deleteUrl, liveHosts, netlifyReaches, redactor, signsIn, targetName, vercelScope } from '../e2e/live-hosts.mjs';
import { BASELINE_SECURITY_HEADERS } from '../../src/generator/host-redirects';
import { WEB_MANIFEST } from '../../src/shared/site-icons';

type Call = { url: string; init: RequestInit };
type Check = { kind: string; path: string; result: string; answer?: string; node?: string };
/** A fetch answering by address (and method), recording every call. */
function fakeFetch(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    return answer(url, init);
  };
  return { f, calls };
}
const page = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
const moved = (location: string, status = 301) => new Response(null, { status, headers: { location } });
const fast = { budgetMs: 50, attemptMs: 1000, backoffMs: [5] };

describe('live publish check: hosts and names', () => {
  it('runs each host whose token is set and skips the rest, with an account when one is named', () => {
    const { run, skipped } = liveHosts({
      SITEORIGIN_LIVE_NETLIFY_TOKEN: ' nfp_abcdefghijklmnop ',
      SITEORIGIN_LIVE_NETLIFY_ACCOUNT: ' acc-1 ',
      SITEORIGIN_LIVE_VERCEL_TOKEN: '  ',
      SITEORIGIN_LIVE_CLOUDFLARE_TOKEN: 'cf-token-0123456789'
    });
    expect(run.map((h: { provider: string }) => h.provider)).toEqual(['cloudflare', 'netlify']);
    expect(run[0]).toMatchObject({ token: 'cf-token-0123456789', account: null });
    expect(run[1]).toMatchObject({ token: 'nfp_abcdefghijklmnop', account: 'acc-1' });
    expect(skipped.map((h: { provider: string }) => h.provider)).toEqual(['vercel']);
  });

  it('reads the tokens from the variables the issue and CLAUDE.md name', () => {
    expect(LIVE_HOSTS.map((h: { tokenVar: string }) => h.tokenVar)).toEqual([
      'SITEORIGIN_LIVE_CLOUDFLARE_TOKEN',
      'SITEORIGIN_LIVE_NETLIFY_TOKEN',
      'SITEORIGIN_LIVE_VERCEL_TOKEN'
    ]);
  });

  it('signs in through the browser only where a host has it and its own variable asks, at the page the app opens', () => {
    const [cloudflare, netlify, vercel] = LIVE_HOSTS;
    expect(signsIn(netlify, { SITEORIGIN_LIVE_NETLIFY_SIGNIN: '1' })).toBe(true);
    expect(signsIn(netlify, { SITEORIGIN_LIVE_CLOUDFLARE_SIGNIN: '1' })).toBe(false);
    expect(signsIn(cloudflare, { SITEORIGIN_LIVE_CLOUDFLARE_SIGNIN: '1' })).toBe(true);
    expect(signsIn(vercel, { SITEORIGIN_LIVE_VERCEL_SIGNIN: '1' })).toBe(false);
    expect(signsIn(netlify, { SITEORIGIN_LIVE_NETLIFY_SIGNIN: '0' })).toBe(false);
    expect(netlify.authorizeUrl).toBe(NETLIFY_AUTHORIZE_URL);
    expect(cloudflare.authorizeUrl).toBe(CLOUDFLARE_OAUTH_AUTHORIZE_URL);
  });

  it('takes the Netlify token for cleanup only when it reaches the team signed in to', async () => {
    const asked: string[] = [];
    const answers = (status: number, body: unknown) => async (url: string, init: RequestInit) => {
      asked.push(`${url} ${(init.headers as Record<string, string>).authorization}`);
      return new Response(JSON.stringify(body), { status });
    };
    expect(await netlifyReaches('nfp_token', 'team-1', answers(200, [{ id: 'team-0' }, { id: 'team-1' }]))).toBe(true);
    expect(asked).toEqual([`${API.netlify}/accounts Bearer nfp_token`]);
    expect(await netlifyReaches('nfp_token', 'team-1', answers(200, []))).toBe(false);
    expect(await netlifyReaches('nfp_token', 'team-2', answers(200, [{ id: 'team-1' }]))).toBe(false);
    expect(await netlifyReaches('nfp_token', 'team-1', answers(401, [{ id: 'team-1' }]))).toBe(false);
    expect(await netlifyReaches('nfp_token', 'team-1', async () => Promise.reject(new Error('offline')))).toBe(false);
  });

  it('does not take a Netlify 404 for deleted when a sign-in made the site and the token deletes it', () => {
    expect(confirmedResult('netlify', true, 'gone')).toMatch(/check at the host/);
    expect(confirmedResult('netlify', true, 'deleted')).toBe('deleted');
    expect(confirmedResult('netlify', false, 'gone')).toBe('gone');
    expect(confirmedResult('cloudflare', true, 'gone')).toBe('gone');
  });

  it('covers every host with an account to sign in to (not the author’s own web server), each with a kind of target the app takes for each way of publishing', () => {
    expect(LIVE_HOSTS.map((h: { provider: string }) => h.provider)).toEqual([...CLOUD_HOSTING_PROVIDERS]);
    for (const h of LIVE_HOSTS) {
      for (const mode of ['static', 'full'] as const) {
        expect(HOSTING_PROVIDER_KINDS[h.provider as 'vercel']).toContain(h.kinds[mode]);
        expect(hostingKindTakes(h.provider, h.kinds[mode], mode)).toBe(true);
      }
    }
  });

  it('names targets uniquely, in a form every host takes, refusing what one would not', () => {
    const a = targetName('cloudflare', 'static');
    expect(a).toMatch(/^so-live-cloudflare-static-[0-9a-f]{10}$/);
    expect(a).toMatch(PAGES_NAME_RE);
    expect(targetName('cloudflare', 'static')).not.toBe(a);
    expect(targetName('vercel', 'full', 'abc')).toBe('so-live-vercel-full-abc');
    // 'so-live-vercel-full-' is 20 characters: 38 more make the longest Cloudflare Pages takes.
    expect(targetName('vercel', 'full', 'a'.repeat(38))).toHaveLength(58);
    expect(() => targetName('vercel', 'full', 'a'.repeat(39))).toThrow(/Not a name/);
    expect(() => targetName('vercel', 'full', 'abc-')).toThrow(/Not a name/);
    expect(() => targetName('vercel', 'full', 'a_b')).toThrow(/Not a name/);
  });

  it('takes every token out of what it prints: as it is, URL-encoded in either case, JSON-escaped, and inside another', () => {
    const redact = redactor(['tok/en+secret==', 'other-token-123', 'other-token-123-long', 'quo"te\\token', '', 'ab']);
    expect(redact('Bearer tok/en+secret== and tok%2Fen%2Bsecret%3D%3D and tok%2fen%2bsecret%3d%3d, other-token-123-long; ab stays')).toBe(
      'Bearer [token] and [token] and [token], [token]; ab stays'
    );
    expect(redact(JSON.stringify({ t: 'quo"te\\token' }))).toBe('{"t":"[token]"}');
  });

  it("names the hosts' APIs as the app's adapters do", () => {
    expect(API).toEqual({ vercel: VERCEL_API, netlify: NETLIFY_API, cloudflare: CLOUDFLARE_API });
  });

  it("expects Netlify to run a function on the runtime the app's upload asks for when its config names none", () => {
    expect(netlifyRuntime(undefined)).toBe(`nodejs${NETLIFY_NODE_MAJOR}.x`);
  });
});

describe('live publish check: deleting targets', () => {
  it('addresses each kind of target as its host deletes it', () => {
    expect(deleteUrl({ provider: 'vercel', kind: 'site', accountId: 'team_1', siteId: 'prj_1', siteName: 'n' }, '?teamId=team_1')).toBe(
      'https://api.vercel.com/v9/projects/prj_1?teamId=team_1'
    );
    expect(deleteUrl({ provider: 'netlify', kind: 'site', accountId: 'acc', siteId: 'abc-123', siteName: 'n' })).toBe(
      'https://api.netlify.com/api/v1/sites/abc-123'
    );
    expect(deleteUrl({ provider: 'cloudflare', kind: 'pages', accountId: 'a1', siteId: 'so-live-x', siteName: 'shown' })).toBe(
      'https://api.cloudflare.com/client/v4/accounts/a1/pages/projects/so-live-x'
    );
    expect(deleteUrl({ provider: 'cloudflare', kind: 'worker', accountId: 'a1', siteId: 'so-live-y', siteName: 'shown' })).toBe(
      'https://api.cloudflare.com/client/v4/accounts/a1/workers/scripts/so-live-y'
    );
    expect(deleteUrl({ provider: 'netlify', kind: 'site', accountId: 'acc', siteId: '../x', siteName: 'n' })).toBe(
      'https://api.netlify.com/api/v1/sites/..%2Fx'
    );
  });

  it('scopes a Vercel deletion as the adapter does, refusing a personal scope that is gone', async () => {
    const user = (body: object) => fakeFetch(() => Response.json(body));
    const team = user({});
    expect(await vercelScope('t', 'team_9', team.f)).toBe('?teamId=team_9');
    expect(team.calls).toHaveLength(0);
    const own = user({ user: { id: 'usr_1', defaultTeamId: null } });
    expect(await vercelScope('t', 'usr_1', own.f)).toBe('');
    expect(own.calls[0].init).toMatchObject({ redirect: 'error', headers: { authorization: 'Bearer t' } });
    expect(await vercelScope('t', 'other', user({ user: { id: 'usr_1' } }).f)).toBe('?teamId=other');
    await expect(vercelScope('t', 'usr_1', user({ user: { id: 'usr_1', defaultTeamId: 'team_2' } }).f)).rejects.toThrow(/gone/);
    await expect(vercelScope('t', 'usr_1', user({ id: 'usr_1' }).f)).rejects.toThrow(/no user/);
    await expect(vercelScope('t', '', user({ user: { id: '' } }).f)).rejects.toThrow(/no user/);
  });

  it('deletes with the token in its header only, refusing redirects, and says deleted, gone or failed without the answer', async () => {
    const ok = fakeFetch(() => new Response(null, { status: 204 }));
    expect(
      await deleteTarget({ provider: 'netlify', kind: 'site', accountId: 'a', siteId: 's1', siteName: 'n' }, 'secret-token-xyz', ok.f)
    ).toEqual({ result: 'deleted' });
    expect(ok.calls).toHaveLength(1);
    expect(ok.calls[0].init).toMatchObject({ method: 'DELETE', redirect: 'error', headers: { authorization: 'Bearer secret-token-xyz' } });
    expect(ok.calls[0].url).not.toContain('secret');

    const vercel = fakeFetch((url) =>
      url.endsWith('/v2/user') ? Response.json({ user: { id: 'usr_1' } }) : new Response(null, { status: 204 })
    );
    expect(
      await deleteTarget({ provider: 'vercel', kind: 'site', accountId: 'usr_1', siteId: 'prj_1', siteName: 'n' }, 'tok', vercel.f)
    ).toEqual({ result: 'deleted' });
    expect(vercel.calls.map((c) => [c.url, c.init.method])).toEqual([
      ['https://api.vercel.com/v2/user', undefined],
      ['https://api.vercel.com/v9/projects/prj_1', 'DELETE']
    ]);
    const scopeGone = fakeFetch(() => Response.json({ user: { id: 'usr_1', defaultTeamId: 'team_2' } }));
    expect(
      await deleteTarget({ provider: 'vercel', kind: 'site', accountId: 'usr_1', siteId: 'prj_1', siteName: 'n' }, 'tok', scopeGone.f)
    ).toEqual({ result: 'failed', answer: 'request failed' });
    expect(scopeGone.calls).toHaveLength(1);

    expect(
      await deleteTarget(
        { provider: 'netlify', kind: 'site', accountId: 'a', siteId: 's', siteName: 'n' },
        't',
        fakeFetch(() => new Response('{}', { status: 404 })).f
      )
    ).toEqual({ result: 'gone' });
    const refused = fakeFetch(() => new Response('token secret-token-xyz is not allowed', { status: 403 }));
    expect(
      await deleteTarget({ provider: 'netlify', kind: 'site', accountId: 'a', siteId: 's', siteName: 'n' }, 'secret-token-xyz', refused.f)
    ).toEqual({ result: 'failed', answer: 'HTTP 403' });
    const down = fakeFetch(() => Promise.reject(new TypeError('fetch failed with secret-token-xyz')));
    expect(
      await deleteTarget({ provider: 'netlify', kind: 'site', accountId: 'a', siteId: 's', siteName: 'n' }, 'secret-token-xyz', down.f)
    ).toEqual({ result: 'failed', answer: 'request failed' });
  });

  it("reads Cloudflare's envelope: success, an empty Worker answer, its own missing codes, and nothing else as gone", async () => {
    const del = (kind: string, res: () => Response) =>
      deleteTarget({ provider: 'cloudflare', kind, accountId: 'a', siteId: 'so-live-x', siteName: 'so-live-x' }, 't', fakeFetch(res).f);
    expect(await del('pages', () => Response.json({ success: true, errors: [], result: null }))).toEqual({ result: 'deleted' });
    expect(await del('worker', () => new Response(null, { status: 200 }))).toEqual({ result: 'deleted' });
    expect(await del('pages', () => new Response(null, { status: 200, headers: { 'content-length': '0' } }))).toEqual({
      result: 'failed',
      answer: 'HTTP 200 without success'
    });
    expect(await del('pages', () => new Response(`{"success":true,"pad":"${'x'.repeat(70_000)}"}`))).toEqual({
      result: 'failed',
      answer: 'HTTP 200 without success'
    });
    expect(await del('pages', () => Response.json({ success: false, errors: [{ code: 8000000 }] }))).toEqual({
      result: 'failed',
      answer: 'HTTP 200 without success'
    });
    expect(await del('pages', () => Response.json({ success: false, errors: [{ code: 8000007 }] }, { status: 404 }))).toEqual({
      result: 'gone'
    });
    expect(await del('worker', () => Response.json({ success: false, errors: [{ code: 10007 }] }, { status: 404 }))).toEqual({
      result: 'gone'
    });
    expect(await del('worker', () => Response.json({ success: false, errors: [{ code: 10090 }] }, { status: 404 }))).toEqual({
      result: 'gone'
    });
    expect(await del('pages', () => Response.json({ success: false, errors: [{ code: 10007 }] }, { status: 404 }))).toEqual({
      result: 'failed',
      answer: 'HTTP 404'
    });
    expect(await del('worker', () => new Response('<html>Not Found</html>', { status: 404 }))).toEqual({
      result: 'failed',
      answer: 'HTTP 404'
    });
  });
});

describe('live publish check: the live website', () => {
  const expectFull = {
    pageMarker: 'Live Check 1a2b',
    notFoundMarker: 'Nothing here (1a2b)',
    redirect: { from: '/old-live-check/', to: '/about', marker: 'Moved here (1a2b)' },
    endpoint: { path: '/api/live-publish', value: 'live-canary' }
  };
  const noEndpoint = { ...expectFull, endpoint: null };

  /** A host serving the fixture as it should, with `change` answering any address in its place. */
  const host = (change: (path: string) => Response | undefined = () => undefined) =>
    fakeFetch((url) => {
      const path = new URL(url).pathname;
      const instead = change(path);
      if (instead) return instead;
      if (path === '/') return page('<title>Home · Live Check 1a2b</title>');
      if (path === '/about/') return page('<meta name="description" content="Moved here (1a2b)"><h1>About</h1>');
      if (path === '/about') return moved('/about/', 308);
      if (path === '/old-live-check/') return moved('https://x.example/about');
      if (path === '/api/live-publish') return Response.json({ value: 'live-canary', node: 'v24.11.0' });
      return page('<h1>Nothing here (1a2b)</h1>', 404);
    });
  const check = (fetch: (u: string, i?: RequestInit) => Promise<Response>, expected: object = expectFull): Promise<Check[]> =>
    checkLive('https://x.example/some/path', expected, { ...fast, fetch });

  it('passes a site that answers as it should, following a tidy trailing-slash move, and says the Node.js it ran on', async () => {
    const { f, calls } = host();
    expect(await check(f)).toEqual([
      { kind: 'page', path: '/', result: 'passed' },
      { kind: 'not-found', path: expect.stringMatching(/^\/siteorigin-live-[0-9a-f]{12}\/$/), result: 'passed' },
      { kind: 'redirect', path: '/old-live-check/', result: 'passed' },
      { kind: 'endpoint', path: '/api/live-publish', result: 'passed', node: '24.11.0' }
    ]);
    expect(calls.map((c) => new URL(c.url).pathname).filter((p) => !p.startsWith('/siteorigin-live-'))).toEqual([
      '/',
      '/old-live-check/',
      '/about',
      '/about/',
      '/api/live-publish'
    ]);
    expect(calls.every((c) => c.init.redirect === 'manual' && new URL(c.url).origin === 'https://x.example')).toBe(true);
  });

  it('keeps only a Node.js version of what the endpoint says', async () => {
    const odd = host((path) =>
      path === '/api/live-publish' ? Response.json({ value: 'live-canary', node: 'secret-token-abc' }) : undefined
    );
    expect((await check(odd.f))[3]).toEqual({ kind: 'endpoint', path: '/api/live-publish', result: 'passed' });
  });

  it("fails the host's own not-found page, a soft 404, and a not-found that is no page", async () => {
    const missing = (r: () => Response) => host((path) => (path.startsWith('/siteorigin-live-') ? r() : undefined)).f;
    expect((await check(missing(() => page('<h1>Page not found</h1>', 404))))[1]).toMatchObject({
      kind: 'not-found',
      result: 'failed',
      answer: "the host's own not-found page"
    });
    expect((await check(missing(() => page('<h1>Nothing here (1a2b)</h1>'))))[1]).toMatchObject({ result: 'failed', answer: 'HTTP 200' });
    expect(
      (await check(missing(() => new Response('Nothing here (1a2b)', { status: 404, headers: { 'content-type': 'text/plain' } }))))[1]
    ).toMatchObject({ result: 'failed', answer: 'HTTP 404 without a page' });
  });

  it('fails an endpoint without the value, with an error, as text, or cut off', async () => {
    const endpoint = (r: () => Response) => host((path) => (path === '/api/live-publish' ? r() : undefined)).f;
    expect((await check(endpoint(() => Response.json({ value: null }))))[3]).toMatchObject({
      kind: 'endpoint',
      result: 'failed',
      answer: 'an answer without the variable'
    });
    expect((await check(endpoint(() => new Response('oops', { status: 500 }))))[3]).toMatchObject({ result: 'failed', answer: 'HTTP 500' });
    expect(
      (await check(endpoint(() => new Response('{"value":"live-canary"}', { headers: { 'content-type': 'text/plain' } }))))[3]
    ).toMatchObject({ result: 'failed', answer: 'HTTP 200 without JSON' });
    expect((await check(endpoint(() => new Response('{"value":', { headers: { 'content-type': 'application/json' } }))))[3]).toMatchObject({
      result: 'failed',
      answer: 'an answer that is not JSON'
    });
    const huge = `{"value":"live-canary","pad":"${'x'.repeat(300_000)}"}`;
    expect((await check(endpoint(() => new Response(huge, { headers: { 'content-type': 'application/json' } }))))[3]).toMatchObject({
      result: 'failed',
      answer: 'an answer that is not JSON'
    });
  });

  it('passes a 308 as a permanent redirect, and one straight to the tidy address', async () => {
    const at = (r: () => Response) => host((path) => (path === '/old-live-check/' ? r() : undefined)).f;
    expect(
      (
        await check(
          at(() => moved('/about/', 308)),
          noEndpoint
        )
      )[2]
    ).toMatchObject({ result: 'passed' });
    expect(
      (
        await check(
          at(() => moved('/about/')),
          noEndpoint
        )
      )[2]
    ).toMatchObject({ result: 'passed' });
  });

  it('fails a redirect that is temporary, missing, leads elsewhere or to another page, or lands on the wrong page', async () => {
    const answer = async (r: () => Response) =>
      (await check(host((path) => (path === '/old-live-check/' ? r() : undefined)).f, noEndpoint))[2];
    expect(await answer(() => moved('/about/', 302))).toMatchObject({ result: 'failed', answer: 'a temporary redirect' });
    expect(await answer(() => page('<meta http-equiv="refresh" content="0;url=/about/">'))).toMatchObject({
      result: 'failed',
      answer: 'HTTP 200 (no redirect)'
    });
    expect(await answer(() => moved('https://elsewhere.example/about/'))).toMatchObject({
      result: 'failed',
      answer: 'a redirect elsewhere'
    });
    expect(await answer(() => moved('http://x.example/about/'))).toMatchObject({ result: 'failed', answer: 'a redirect elsewhere' });
    expect(await answer(() => moved('/contact/'))).toMatchObject({ result: 'failed', answer: 'a redirect elsewhere' });
    expect(await answer(() => moved('/about/?mode=wrong'))).toMatchObject({ result: 'failed', answer: 'a redirect elsewhere' });
    expect(await answer(() => moved('/about/#top'))).toMatchObject({ result: 'failed', answer: 'a redirect elsewhere' });
    const home = host((path) =>
      path === '/old-live-check/' ? moved('/about/') : path === '/about/' ? page('<title>Home · Live Check 1a2b</title>') : undefined
    );
    expect((await check(home.f, noEndpoint))[2]).toMatchObject({ result: 'failed', answer: 'a redirect to a page without its marker' });
    const lost = host((path) =>
      path === '/old-live-check/' ? moved('/about') : path === '/about' ? moved('/about/?x=1', 308) : undefined
    );
    expect((await check(lost.f, noEndpoint))[2]).toMatchObject({ result: 'failed', answer: 'a redirect to HTTP 308 (a redirect)' });
  });

  it('asks again while a new deployment is not reachable yet, within one budget', async () => {
    let tries = 0;
    const late = host((path) => {
      if (path === '/' && ++tries < 3) throw new TypeError('getaddrinfo ENOTFOUND');
      return undefined;
    });
    const checks: Check[] = await checkLive('https://x.example/', noEndpoint, {
      budgetMs: 5000,
      attemptMs: 1000,
      backoffMs: [5],
      fetch: late.f
    });
    expect(tries).toBe(3);
    expect(checks.map((c) => c.result)).toEqual(['passed', 'passed', 'passed']);
    const never = host((path) => (path === '/' ? page('wrong site') : undefined));
    expect((await check(never.f, noEndpoint))[0]).toMatchObject({ result: 'failed', answer: 'a page without its marker' });
  });

  describe('headers (#2956)', () => {
    const secured = (res: Response, extra: Record<string, string> = { 'X-Robots-Tag': 'noindex' }) => {
      const out = new Response(res.body, res);
      for (const [name, value] of [...BASELINE_HEADERS, ...Object.entries(extra)]) out.headers.set(name, value);
      return out;
    };
    const securedHost = (change: (path: string) => Response | undefined = () => undefined) =>
      host((path) => {
        const instead = change(path);
        if (instead) return instead;
        if (path === '/') return secured(page('<title>Home · Live Check 1a2b</title>'));
        if (path === '/manifest.webmanifest')
          return secured(new Response('{}', { headers: { 'content-type': 'application/manifest+json' } }));
        if (path === '/api/live-publish') return secured(Response.json({ value: 'live-canary', node: 'v24.11.0' }));
        return undefined;
      });
    const headerChecks = async (f: (u: string, i?: RequestInit) => Promise<Response>, headers: object, expected: object = expectFull) =>
      (await check(f, { ...expected, headers })).filter((c) => c.kind === 'headers');

    it('are the generator’s own, asked of the site’s web app manifest', () => {
      expect(BASELINE_HEADERS).toEqual(BASELINE_SECURITY_HEADERS.map(([name, value]) => [name, value]));
      expect(SERVED_FILE).toBe(`/${WEB_MANIFEST}`);
    });

    it('pass a page, a file and the endpoint that each carry them, noindex among them, however the host joins it', async () => {
      expect(await headerChecks(securedHost().f, { noindex: true })).toEqual([
        { kind: 'headers', path: '/', result: 'passed' },
        { kind: 'headers', path: '/manifest.webmanifest', result: 'passed' },
        { kind: 'headers', path: '/api/live-publish', result: 'passed' }
      ]);
      const joined = securedHost((path) =>
        path === '/manifest.webmanifest' ? secured(new Response('{}'), { 'X-Robots-Tag': 'noindex, noindex' }) : undefined
      );
      expect((await headerChecks(joined.f, { noindex: true }))[1]).toMatchObject({ result: 'passed' });
      // A header two of the host's rules both set, joined, and spaced otherwise, still says the same.
      const twice = securedHost((path) =>
        path === '/'
          ? secured(page('<title>Home · Live Check 1a2b</title>'), {
              'X-Robots-Tag': 'noindex',
              'X-Frame-Options': 'SAMEORIGIN, SAMEORIGIN',
              'Permissions-Policy': 'camera=(),microphone=(), geolocation=()'
            })
          : undefined
      );
      expect((await headerChecks(twice.f, { noindex: true }))[0]).toMatchObject({ result: 'passed' });
      // Each is asked for as what it is.
      const asked = securedHost();
      await headerChecks(asked.f, { noindex: true });
      const accepts = asked.calls
        .filter((c) => c.init.headers && new URL(c.url).pathname !== '/old-live-check/')
        .map((c) => [new URL(c.url).pathname, new Headers(c.init.headers).get('accept')]);
      expect(accepts).toContainEqual(['/manifest.webmanifest', 'application/manifest+json, application/json']);
      expect(accepts.filter(([p]) => p === '/api/live-publish').every(([, a]) => a === 'application/json')).toBe(true);
      // Not hidden, noindex is not asked for.
      const shown = securedHost((path) => (path === '/' ? secured(page('<title>Home · Live Check 1a2b</title>'), {}) : undefined));
      expect((await headerChecks(shown.f, { noindex: false }))[0]).toMatchObject({ result: 'passed' });
    });

    it('fail an answer without one of them, naming the header and never its value', async () => {
      const without = (name: string) => (res: Response) => {
        const out = secured(res);
        out.headers.delete(name);
        return out;
      };
      const bare = securedHost((path) =>
        path === '/manifest.webmanifest'
          ? without('X-Frame-Options')(new Response('{}'))
          : path === '/'
            ? page('<title>Home · Live Check 1a2b</title>')
            : undefined
      );
      const checks = await headerChecks(bare.f, { noindex: true });
      expect(checks[0]).toMatchObject({
        path: '/',
        result: 'failed',
        answer: 'without X-Content-Type-Options, Referrer-Policy, X-Frame-Options, Permissions-Policy, X-Robots-Tag'
      });
      expect(checks[1]).toMatchObject({ path: '/manifest.webmanifest', result: 'failed', answer: 'without X-Frame-Options' });
      const indexed = securedHost((path) =>
        path === '/api/live-publish' ? secured(Response.json({ value: 'live-canary' }), { 'X-Robots-Tag': 'all' }) : undefined
      );
      expect((await headerChecks(indexed.f, { noindex: true }))[2]).toMatchObject({ result: 'failed', answer: 'without X-Robots-Tag' });
      const gone = securedHost((path) => (path === '/manifest.webmanifest' ? new Response('nope', { status: 404 }) : undefined));
      expect((await headerChecks(gone.f, { noindex: true }))[1]).toMatchObject({ result: 'failed', answer: 'HTTP 404' });
      // A missing manifest answered with a page, headers and all, is no manifest.
      const paged = securedHost((path) => (path === '/manifest.webmanifest' ? secured(page('<h1>Home</h1>')) : undefined));
      expect((await headerChecks(paged.f, { noindex: true }))[1]).toMatchObject({ result: 'failed', answer: 'HTTP 200 with a page' });
      // A value other than the baseline's is wrong, and never said.
      const loose = securedHost((path) =>
        path === '/'
          ? secured(page('<title>Home · Live Check 1a2b</title>'), {
              'X-Robots-Tag': 'noindex',
              'X-Frame-Options': 'ALLOW-FROM https://evil.example'
            })
          : undefined
      );
      const said = (await headerChecks(loose.f, { noindex: true }))[0];
      expect(said).toMatchObject({ result: 'failed', answer: 'without X-Frame-Options' });
      expect(JSON.stringify(said)).not.toContain('evil');
      // Nor is an empty value, or two run together.
      for (const value of [' ', 'SAMEORIGINSAMEORIGIN', 'SAMEORIGIN,', 'DENY, SAMEORIGIN']) {
        const odd = securedHost((path) =>
          path === '/'
            ? secured(page('<title>Home · Live Check 1a2b</title>'), { 'X-Robots-Tag': 'noindex', 'X-Frame-Options': value })
            : undefined
        );
        expect((await headerChecks(odd.f, { noindex: true }))[0], value).toMatchObject({
          result: 'failed',
          answer: 'without X-Frame-Options'
        });
      }
    });

    it('ask only the endpoint where the host’s own files are not checked, and nothing without `headers`', async () => {
      expect((await headerChecks(securedHost().f, { noindex: true, served: false })).map((c) => c.path)).toEqual(['/api/live-publish']);
      expect((await headerChecks(securedHost().f, { noindex: true }, noEndpoint)).map((c) => c.path)).toEqual([
        '/',
        '/manifest.webmanifest'
      ]);
      expect((await check(securedHost().f)).some((c) => c.kind === 'headers')).toBe(false);
    });
  });

  it('shares one budget: a check after it has run out is asked once, and a hung request ends with its attempt', async () => {
    let home = 0;
    let missing = 0;
    const slow = fakeFetch((url, init) => {
      const path = new URL(url).pathname;
      if (path === '/') {
        home++;
        return page('wrong site');
      }
      if (path.startsWith('/siteorigin-live-')) missing++;
      // Never answers, until its attempt's signal ends it.
      return new Promise<Response>((_, reject) =>
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      );
    });
    const t0 = Date.now();
    const checks: Check[] = await checkLive('https://x.example/', noEndpoint, {
      budgetMs: 300,
      attemptMs: 100,
      backoffMs: [50],
      fetch: slow.f
    });
    expect(home).toBeGreaterThan(1);
    expect(missing).toBe(1);
    expect(checks.map((c) => [c.kind, c.result, c.answer])).toEqual([
      ['page', 'failed', 'a page without its marker'],
      ['not-found', 'failed', 'no answer'],
      ['redirect', 'failed', 'no answer']
    ]);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
