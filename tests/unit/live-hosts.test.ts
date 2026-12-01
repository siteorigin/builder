// The live publish check's own logic (tests/e2e/live-hosts.mjs, #2638), offline with a fake fetch: which hosts run,
// target names, keeping tokens out of what it prints, deleting each kind of target, and reading the live website.
import { describe, expect, it } from 'vitest';
import { CLOUDFLARE_API } from '../../src/main/hosting/cloudflare-api';
import { NETLIFY_API } from '../../src/main/hosting/netlify';
import { VERCEL_API } from '../../src/main/hosting/vercel';
import { HOSTING_PROVIDERS, HOSTING_PROVIDER_KINDS, PAGES_NAME_RE, hostingKindTakes } from '../../src/shared/hosting';
// @ts-expect-error: a plain module of the end-to-end scripts, with no types.
import { API, LIVE_HOSTS, checkLive, deleteTarget, deleteUrl, liveHosts, redactor, targetName, vercelScope } from '../e2e/live-hosts.mjs';

type Call = { url: string; init: RequestInit };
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
    const { run, skipped } = liveHosts({ SITEORIGIN_LIVE_NETLIFY_TOKEN: ' nfp_abcdefghijklmnop ', SITEORIGIN_LIVE_NETLIFY_ACCOUNT: 'acc-1', SITEORIGIN_LIVE_VERCEL_TOKEN: '  ' });
    expect(run.map((h: { provider: string }) => h.provider)).toEqual(['netlify']);
    expect(run[0]).toMatchObject({ token: 'nfp_abcdefghijklmnop', account: 'acc-1' });
    expect(skipped.map((h: { provider: string }) => h.provider)).toEqual(['vercel', 'cloudflare']);
  });

  it('covers every host, each with a kind of target the app takes for each way of publishing', () => {
    expect(LIVE_HOSTS.map((h: { provider: string }) => h.provider)).toEqual([...HOSTING_PROVIDERS]);
    for (const h of LIVE_HOSTS) {
      for (const mode of ['static', 'full'] as const) {
        expect(HOSTING_PROVIDER_KINDS[h.provider as 'vercel']).toContain(h.kinds[mode]);
        expect(hostingKindTakes(h.provider, h.kinds[mode], mode)).toBe(true);
      }
    }
  });

  it('names targets uniquely, in a form every host takes', () => {
    const a = targetName('cloudflare', 'static');
    expect(a).toMatch(/^so-live-cloudflare-static-[0-9a-f]{10}$/);
    expect(a.length).toBeLessThanOrEqual(58);
    expect(a).toMatch(PAGES_NAME_RE);
    expect(targetName('cloudflare', 'static')).not.toBe(a);
    expect(targetName('vercel', 'full', 'abc')).toBe('so-live-vercel-full-abc');
    expect(() => targetName('vercel', 'full', 'x'.repeat(60))).toThrow(/Not a name/);
  });

  it('takes every token, and its URL-encoded form, out of what it prints', () => {
    const redact = redactor(['tok/en+secret==', 'other-token-123', '', 'ab']);
    expect(redact('Bearer tok/en+secret== and tok%2Fen%2Bsecret%3D%3D, other-token-123; ab stays')).toBe('Bearer [token] and [token], [token]; ab stays');
  });

  it('calls the APIs the adapters call', () => {
    expect(API).toEqual({ vercel: VERCEL_API, netlify: NETLIFY_API, cloudflare: CLOUDFLARE_API });
  });
});

describe('live publish check: deleting targets', () => {
  it('addresses each kind of target as its host deletes it', () => {
    expect(deleteUrl({ provider: 'vercel', kind: 'site', accountId: 'team_1', siteId: 'prj_1', siteName: 'n' }, '?teamId=team_1')).toBe('https://api.vercel.com/v9/projects/prj_1?teamId=team_1');
    expect(deleteUrl({ provider: 'netlify', kind: 'site', accountId: 'acc', siteId: 'abc-123', siteName: 'n' })).toBe('https://api.netlify.com/api/v1/sites/abc-123');
    expect(deleteUrl({ provider: 'cloudflare', kind: 'pages', accountId: 'a1', siteId: 'so-live-x', siteName: 'so-live-x' })).toBe('https://api.cloudflare.com/client/v4/accounts/a1/pages/projects/so-live-x');
    expect(deleteUrl({ provider: 'cloudflare', kind: 'worker', accountId: 'a1', siteId: 'so-live-y', siteName: 'so-live-y' })).toBe('https://api.cloudflare.com/client/v4/accounts/a1/workers/scripts/so-live-y');
    expect(deleteUrl({ provider: 'netlify', kind: 'site', accountId: 'acc', siteId: '../x', siteName: 'n' })).toBe('https://api.netlify.com/api/v1/sites/..%2Fx');
  });

  it("scopes a Vercel deletion as the adapter does: a team's ID, or the user's own scope without a default team", async () => {
    const user = (u: object) => fakeFetch(() => Response.json({ user: u }));
    expect(await vercelScope('t', 'team_9', user({}).f)).toBe('?teamId=team_9');
    expect(await vercelScope('t', 'usr_1', user({ id: 'usr_1', defaultTeamId: null }).f)).toBe('');
    expect(await vercelScope('t', 'usr_1', user({ id: 'usr_1', defaultTeamId: 'team_2' }).f)).toBe('?teamId=usr_1');
    expect(await vercelScope('t', 'other', user({ id: 'usr_1' }).f)).toBe('?teamId=other');
  });

  it('deletes with the token in its header only, and says deleted, gone or failed without the answer', async () => {
    const ok = fakeFetch(() => new Response(null, { status: 204 }));
    expect(await deleteTarget({ provider: 'netlify', kind: 'site', accountId: 'a', siteId: 's1', siteName: 'n' }, 'secret-token-xyz', ok.f)).toEqual({ result: 'deleted' });
    expect(ok.calls).toHaveLength(1);
    expect(ok.calls[0].init.method).toBe('DELETE');
    expect(ok.calls[0].init.headers).toEqual({ authorization: 'Bearer secret-token-xyz' });
    expect(ok.calls[0].url).not.toContain('secret');

    const vercel = fakeFetch((url) => (url.endsWith('/v2/user') ? Response.json({ user: { id: 'usr_1' } }) : new Response(null, { status: 204 })));
    expect(await deleteTarget({ provider: 'vercel', kind: 'site', accountId: 'usr_1', siteId: 'prj_1', siteName: 'n' }, 'tok', vercel.f)).toEqual({ result: 'deleted' });
    expect(vercel.calls.map((c) => c.url)).toEqual(['https://api.vercel.com/v2/user', 'https://api.vercel.com/v9/projects/prj_1']);

    const gone = fakeFetch(() => Response.json({ success: false }, { status: 404 }));
    expect(await deleteTarget({ provider: 'cloudflare', kind: 'worker', accountId: 'a', siteId: 'w', siteName: 'w' }, 'tok', gone.f)).toEqual({ result: 'gone' });
    const refused = fakeFetch(() => new Response('token secret-token-xyz is not allowed', { status: 403 }));
    expect(await deleteTarget({ provider: 'netlify', kind: 'site', accountId: 'a', siteId: 's', siteName: 'n' }, 'secret-token-xyz', refused.f)).toEqual({ result: 'failed', answer: 'HTTP 403' });
    const down = fakeFetch(() => Promise.reject(new TypeError('fetch failed with secret-token-xyz')));
    expect(await deleteTarget({ provider: 'netlify', kind: 'site', accountId: 'a', siteId: 's', siteName: 'n' }, 'secret-token-xyz', down.f)).toEqual({ result: 'failed', answer: 'request failed' });
  });
});

describe('live publish check: the live website', () => {
  const expectFull = { pageMarker: 'Live Check 1a2b', notFoundMarker: 'Nothing here (1a2b)', redirect: { from: '/old-live-check/', to: '/about' }, endpoint: { path: '/api/live-publish', value: 'live-canary' } };

  /** A host serving the fixture as it should, with `change` answering any address in its place. */
  const host = (change: (path: string, init: RequestInit) => Response | undefined = () => undefined) =>
    fakeFetch((url, init) => {
      const path = new URL(url).pathname;
      const instead = change(path, init);
      if (instead) return instead;
      if (path === '/') return page('<title>Home · Live Check 1a2b</title>');
      if (path === '/about/') return page('<h1>About</h1>');
      if (path === '/about') return moved('/about/', 308);
      if (path === '/old-live-check/') return moved('https://x.example/about/');
      if (path === '/api/live-publish') return Response.json({ value: 'live-canary', node: 'v22.11.0' });
      return page('<h1>Nothing here (1a2b)</h1>', 404);
    });

  it('passes a site that answers as it should, following a tidy trailing-slash move, and says the Node.js it ran on', async () => {
    const { f, calls } = host();
    const checks = await checkLive('https://x.example/some/path', expectFull, { ...fast, fetch: f });
    expect(checks).toEqual([
      { kind: 'page', path: '/', result: 'passed' },
      { kind: 'not-found', path: expect.stringMatching(/^\/siteorigin-live-[0-9a-f]{12}\/$/), result: 'passed' },
      { kind: 'redirect', path: '/old-live-check/', result: 'passed' },
      { kind: 'endpoint', path: '/api/live-publish', result: 'passed', node: 'v22.11.0' }
    ]);
    expect(calls.every((c) => c.init.redirect === 'manual' && new URL(c.url).origin === 'https://x.example')).toBe(true);
  });

  it("fails the host's own not-found page, a soft 404 and a missing endpoint value", async () => {
    const generic = host((path) => (path.startsWith('/siteorigin-live-') ? page('<h1>Page not found</h1>', 404) : undefined));
    expect((await checkLive('https://x.example/', expectFull, { ...fast, fetch: generic.f }))[1]).toMatchObject({ kind: 'not-found', result: 'failed', answer: "the host's own not-found page" });
    const soft = host((path) => (path.startsWith('/siteorigin-live-') ? page('<title>Home · Live Check 1a2b</title>') : undefined));
    expect((await checkLive('https://x.example/', expectFull, { ...fast, fetch: soft.f }))[1]).toMatchObject({ result: 'failed', answer: 'HTTP 200' });
    const unset = host((path) => (path === '/api/live-publish' ? Response.json({ value: null }) : undefined));
    expect((await checkLive('https://x.example/', expectFull, { ...fast, fetch: unset.f }))[3]).toMatchObject({ kind: 'endpoint', result: 'failed', answer: 'an answer without the variable' });
    const broken = host((path) => (path === '/api/live-publish' ? new Response('oops', { status: 500 }) : undefined));
    expect((await checkLive('https://x.example/', expectFull, { ...fast, fetch: broken.f }))[3]).toMatchObject({ result: 'failed', answer: 'HTTP 500' });
  });

  it('fails a redirect that is temporary, missing, leads elsewhere, or leads nowhere', async () => {
    const answer = async (r: Response) => (await checkLive('https://x.example/', { ...expectFull, endpoint: null }, { ...fast, fetch: host((path) => (path === '/old-live-check/' ? r : undefined)).f }))[2];
    expect(await answer(moved('/about/', 302))).toMatchObject({ result: 'failed', answer: 'a temporary redirect' });
    expect(await answer(page('<meta http-equiv="refresh" content="0;url=/about/">'))).toMatchObject({ result: 'failed', answer: 'HTTP 200 (no redirect)' });
    expect(await answer(moved('https://elsewhere.example/about/'))).toMatchObject({ result: 'failed', answer: 'a redirect elsewhere' });
    expect(await answer(moved('/contact/'))).toMatchObject({ result: 'failed', answer: 'a redirect elsewhere' });
    const lost = host((path) => (path === '/old-live-check/' ? moved('/about/') : path === '/about/' ? page('gone', 404) : undefined));
    expect((await checkLive('https://x.example/', { ...expectFull, endpoint: null }, { ...fast, fetch: lost.f }))[2]).toMatchObject({ result: 'failed', answer: 'a redirect to HTTP 404' });
  });

  it('asks again while a new deployment is not reachable yet, within one budget', async () => {
    let tries = 0;
    const late = host((path) => (path === '/' && ++tries < 3 ? (() => { throw new TypeError('getaddrinfo ENOTFOUND'); })() : undefined));
    const checks = await checkLive('https://x.example/', { ...expectFull, endpoint: null }, { budgetMs: 5000, attemptMs: 1000, backoffMs: [5], fetch: late.f });
    expect(tries).toBe(3);
    expect(checks.map((c: { result: string }) => c.result)).toEqual(['passed', 'passed', 'passed']);
    const never = host((path) => (path === '/' ? page('wrong site') : undefined));
    expect((await checkLive('https://x.example/', { ...expectFull, endpoint: null }, { ...fast, fetch: never.f }))[0]).toMatchObject({ result: 'failed', answer: 'a page without the site in it' });
  });
});
