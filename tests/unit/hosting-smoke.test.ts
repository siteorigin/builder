/**
 * A full site's check at the host once it went live (#2524, main/hosting/smoke.ts), against a fake live site: a page,
 * an address the site does not have, an old address kept working and an endpoint, each asked again while a fresh
 * deployment settles and within one time budget; and what of it a receipt may keep (main/hosting/binding.ts).
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EndpointFile } from '@shared/endpoints';
import { keptSmokeAsks, receiptOk } from '../../src/main/hosting/binding';
import { smokeAsks, smokeCheck, smokeMessage } from '../../src/main/hosting/smoke';
import { newRelease, newReleaseKey, releaseAnswer, releaseAsk, type AppRelease } from '../../src/main/hosting/web-server-release';
import { NODE_APP_RELEASE_HEADER } from '@shared/web-server-app';
import { appRestartPending } from '@shared/hosting';
import { fakeLiveSite } from './fixtures/fake-hosting';
import { publishedState } from '@engine/published-state';
import { holdingState } from '@generator/holding';

/** A business site under /venue that keeps /old/ working as a permanent move to /contact/. */
function live() {
  const s = createStarterState('business', 'Harbour Lane', false);
  s.site.baseUrl = 'https://harbour.example/venue';
  s.site.deployTarget = 'node';
  return applyOperations(s, [{ type: 'redirect.add', from: '/old/', to: '/contact/' }]).state;
}

const HELLO: EndpointFile = { file: 'src/routes/api/hello/+server.js', route: '/api/hello', language: 'js', methods: ['GET'] };
const page = () => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } });
const fast = { budgetMs: 0, backoffMs: [0] } as const;

/** A live site that answers as the site should, unless `override` answers a path. */
const site = (override: (path: string, n: number) => Response | undefined = () => undefined) => {
  const counts = new Map<string, number>();
  return fakeLiveSite((path) => {
    const n = (counts.get(path) ?? 0) + 1;
    counts.set(path, n);
    const o = override(path, n);
    if (o) return o;
    if (path.includes('/siteorigin-check-')) return new Response('', { status: 404 });
    if (path === '/venue/old/') return new Response(null, { status: 301, headers: { location: '/venue/contact/' } });
    if (path === '/venue/api/hello') return Response.json({ ok: true });
    return page();
  });
};

describe('checking a full site at the host', () => {
  it('passes a site whose page, not-found page, old address and endpoint answer as they should, asking each once', async () => {
    const at = site();
    const smoke = await smokeCheck({
      url: 'https://harbour.vercel.app/',
      live: live(),
      endpoints: [HELLO],
      signal: new AbortController().signal,
      fetch: at.fetch,
      ...fast
    });
    expect(smoke).toEqual({
      status: 'passed',
      checks: [
        { kind: 'page', result: 'passed', path: '/venue/' },
        { kind: 'not-found', result: 'passed', path: expect.stringMatching(/^\/venue\/siteorigin-check-[0-9a-f]{12}\/$/) },
        { kind: 'redirect', result: 'passed', path: '/venue/old/' },
        { kind: 'endpoint', result: 'passed', path: '/venue/api/hello' }
      ]
    });
    expect(at.requests).toHaveLength(4);
    // Asked at the deployment's own origin, never following a redirect for the site.
    expect(at.calls.every((call) => call.url.startsWith('https://harbour.vercel.app/venue/') && call.init?.redirect === 'manual')).toBe(
      true
    );
  });

  it('passes a held site that answers only with its holding page, asking for no old address or endpoint it left out (#2616)', async () => {
    // The holding page at Home, 404 everywhere else: the old address and the endpoint the whole site has answer 404 too.
    const holdingPage = () =>
      new Response('<!doctype html><section class="so-holding svelte-1x2y3z">', { status: 200, headers: { 'content-type': 'text/html' } });
    const at = site((path) => (path === '/venue/' ? holdingPage() : new Response('', { status: 404 })));
    const held = holdingState(publishedState(applyOperations(live(), [{ type: 'site.update', visibility: 'coming-soon' }]).state));
    const smoke = await smokeCheck({
      url: 'https://harbour.vercel.app/',
      live: held,
      endpoints: [],
      signal: new AbortController().signal,
      fetch: at.fetch,
      ...fast
    });
    expect(smoke).toEqual({
      status: 'passed',
      checks: [
        { kind: 'page', result: 'passed', path: '/venue/' },
        { kind: 'not-found', result: 'passed', path: expect.stringMatching(/^\/venue\/siteorigin-check-[0-9a-f]{12}\/$/) },
        { kind: 'redirect', result: 'skipped' },
        { kind: 'endpoint', result: 'skipped' }
      ]
    });
    expect(at.requests).toHaveLength(2);
    // The whole site's Home still answering there (the deployment didn't take) is not the holding page.
    const stale = site((path) => (path === '/venue/' ? undefined : new Response('', { status: 404 })));
    const failed = await smokeCheck({
      url: 'https://harbour.vercel.app/',
      live: held,
      endpoints: [],
      signal: new AbortController().signal,
      fetch: stale.fetch,
      budgetMs: 0,
      backoffMs: [0]
    });
    expect(failed.status).toBe('failed');
    expect(failed.checks[0]).toEqual({ kind: 'page', result: 'failed', path: '/venue/', answer: 'another page' });
    expect(smokeMessage(failed)).toContain('/venue/ showed another page instead of the holding page');
  });

  it('expects HTTP 401 and the lock page at every address of a Password protected site whose host checks it (#2618)', async () => {
    const lock = () =>
      new Response('<!doctype html><main class="so-holding so-lock"><form><input name="password" type="password"></form></main>', {
        status: 401,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' }
      });
    const locked = publishedState(applyOperations(live(), [{ type: 'site.update', visibility: 'password' }]).state);
    const at = site(() => lock());
    const smoke = await smokeCheck({
      url: 'https://harbour.workers.dev/',
      live: locked,
      endpoints: [HELLO],
      locked: true,
      signal: new AbortController().signal,
      fetch: at.fetch,
      ...fast
    });
    // The endpoint answers the lock page too; no old address is asked, since every address asks for the password.
    expect(smoke).toEqual({
      status: 'passed',
      checks: [
        { kind: 'page', result: 'passed', path: '/venue/' },
        { kind: 'not-found', result: 'passed', path: expect.stringMatching(/^\/venue\/siteorigin-check-[0-9a-f]{12}\/$/) },
        { kind: 'redirect', result: 'skipped' },
        { kind: 'endpoint', result: 'passed', path: '/venue/api/hello' }
      ]
    });
    // The whole site answering as it is, a bare 401, or one a cache may keep, is no lock.
    const open = site(() => undefined);
    const failed = await smokeCheck({
      url: 'https://harbour.workers.dev/',
      live: locked,
      endpoints: [HELLO],
      locked: true,
      signal: new AbortController().signal,
      fetch: open.fetch,
      ...fast
    });
    expect(failed.checks[0]).toEqual({ kind: 'page', result: 'failed', path: '/venue/', answer: 'HTTP 200' });
    expect(smokeMessage(failed, false, true)).toContain('/venue/ answered HTTP 200 instead of HTTP 401 and the lock page');
    const bare = site(
      () =>
        new Response('Unauthorized', {
          status: 401,
          headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'content-type': 'text/html' }
        })
    );
    expect(
      (
        await smokeCheck({
          url: 'https://harbour.workers.dev/',
          live: locked,
          endpoints: [],
          locked: true,
          signal: new AbortController().signal,
          fetch: bare.fetch,
          ...fast
        })
      ).checks[0].answer
    ).toBe('HTTP 401 without the lock page');
    const cached = site(
      () =>
        new Response('<main class="so-lock"><input type="password"></main>', {
          status: 401,
          headers: { 'content-type': 'text/html', 'x-robots-tag': 'noindex' }
        })
    );
    expect(
      (
        await smokeCheck({
          url: 'https://harbour.workers.dev/',
          live: locked,
          endpoints: [],
          locked: true,
          signal: new AbortController().signal,
          fetch: cached.fetch,
          ...fast
        })
      ).checks[0].answer
    ).toBe('HTTP 401 that may be stored');
    // A Public site is checked as it always was, whatever it is told.
    expect(
      (
        await smokeCheck({
          url: 'https://harbour.workers.dev/',
          live: live(),
          endpoints: [],
          locked: true,
          signal: new AbortController().signal,
          fetch: at.fetch,
          ...fast
        })
      ).checks[0]
    ).toMatchObject({ result: 'failed', answer: 'a sign-in to the host' });
  });

  it('expects HTTP 503 with Retry-After and the holding page at every address of a site in Maintenance whose host sends it (#2617)', async () => {
    const unavailable = () =>
      new Response('<!doctype html><section class="so-holding svelte-1x2y3z">', {
        status: 503,
        headers: { 'content-type': 'text/html', 'retry-after': '3600' }
      });
    const held = holdingState(publishedState(applyOperations(live(), [{ type: 'site.update', visibility: 'maintenance' }]).state));
    const at = site(() => unavailable());
    const smoke = await smokeCheck({
      url: 'https://harbour.workers.dev/',
      live: held,
      endpoints: [HELLO],
      unavailable: true,
      signal: new AbortController().signal,
      fetch: at.fetch,
      ...fast
    });
    // The endpoint answers 503 like every address, so it is not asked.
    expect(smoke).toEqual({
      status: 'passed',
      checks: [
        { kind: 'page', result: 'passed', path: '/venue/' },
        { kind: 'not-found', result: 'passed', path: expect.stringMatching(/^\/venue\/siteorigin-check-[0-9a-f]{12}\/$/) },
        { kind: 'redirect', result: 'skipped' },
        { kind: 'endpoint', result: 'skipped' }
      ]
    });
    expect(at.requests).toHaveLength(2);
    // The holding page answered 200 at Home and 404 elsewhere tells search engines nothing: both fail.
    const ok = site((path) =>
      path === '/venue/'
        ? new Response('<!doctype html><section class="so-holding">', { status: 200, headers: { 'content-type': 'text/html' } })
        : new Response('', { status: 404 })
    );
    const failed = await smokeCheck({
      url: 'https://harbour.workers.dev/',
      live: held,
      endpoints: [],
      unavailable: true,
      signal: new AbortController().signal,
      fetch: ok.fetch,
      ...fast
    });
    expect(failed.checks.slice(0, 2)).toEqual([
      { kind: 'page', result: 'failed', path: '/venue/', answer: 'HTTP 200' },
      { kind: 'not-found', result: 'failed', path: expect.any(String), answer: 'HTTP 404' }
    ]);
    expect(smokeMessage(failed, true)).toContain(
      '/venue/ answered HTTP 200 instead of HTTP 503 with Retry-After and the holding page; an address the site doesn’t have answered HTTP 404 instead of HTTP 503 with Retry-After and the holding page'
    );
    // A host's own 503 without Retry-After, or without the holding page, is no Maintenance answer either.
    const bare = site((path) =>
      path === '/venue/'
        ? new Response('<section class="so-holding">', { status: 503 })
        : new Response('Service Unavailable', { status: 503, headers: { 'retry-after': '120', 'content-type': 'text/html' } })
    );
    const wrong = await smokeCheck({
      url: 'https://harbour.workers.dev/',
      live: held,
      endpoints: [],
      unavailable: true,
      signal: new AbortController().signal,
      fetch: bare.fetch,
      ...fast
    });
    expect(wrong.checks.slice(0, 2).map((c) => c.answer)).toEqual(['HTTP 503 without Retry-After', 'HTTP 503 without the holding page']);
    // Coming soon, or a host that cannot send it, keeps the holding page's 200 and the not-found page's 404.
    const soon = holdingState(publishedState(applyOperations(live(), [{ type: 'site.update', visibility: 'coming-soon' }]).state));
    expect(
      (
        await smokeCheck({
          url: 'https://harbour.workers.dev/',
          live: soon,
          endpoints: [],
          unavailable: true,
          signal: new AbortController().signal,
          fetch: ok.fetch,
          ...fast
        })
      ).status
    ).toBe('passed');
    expect(
      (
        await smokeCheck({
          url: 'https://harbour.vercel.app/',
          live: held,
          endpoints: [],
          signal: new AbortController().signal,
          fetch: ok.fetch,
          ...fast
        })
      ).status
    ).toBe('passed');
    // A 503 that is no page, or names the class only in another attribute, is not the holding page.
    const text = site(
      () => new Response('<p data-class="so-holding">', { status: 503, headers: { 'retry-after': '60', 'content-type': 'text/plain' } })
    );
    expect(
      (
        await smokeCheck({
          url: 'https://harbour.workers.dev/',
          live: held,
          endpoints: [],
          unavailable: true,
          signal: new AbortController().signal,
          fetch: text.fetch,
          ...fast
        })
      ).checks[0].answer
    ).toBe('HTTP 503 without a page');
    const attr = site(
      () =>
        new Response('<p data-class="so-holding">', {
          status: 503,
          headers: { 'retry-after': 'Wed, 02 Dec 2026 07:28:00 GMT', 'content-type': 'text/html' }
        })
    );
    expect(
      (
        await smokeCheck({
          url: 'https://harbour.workers.dev/',
          live: held,
          endpoints: [],
          unavailable: true,
          signal: new AbortController().signal,
          fetch: attr.fetch,
          ...fast
        })
      ).checks[0].answer
    ).toBe('HTTP 503 without the holding page');
    const lookalike = site(
      () =>
        new Response('<p class="x-so-holding-other">', {
          status: 503,
          headers: { 'retry-after': '60', 'content-type': 'text/plain; note="text/html"' }
        })
    );
    expect(
      (
        await smokeCheck({
          url: 'https://harbour.workers.dev/',
          live: held,
          endpoints: [],
          unavailable: true,
          signal: new AbortController().signal,
          fetch: lookalike.fetch,
          ...fast
        })
      ).checks[0].answer
    ).toBe('HTTP 503 without a page');
    const near = site(
      () =>
        new Response('<p class="x-so-holding-other">', {
          status: 503,
          headers: { 'retry-after': '60', 'content-type': 'text/html; charset=utf-8' }
        })
    );
    expect(
      (
        await smokeCheck({
          url: 'https://harbour.workers.dev/',
          live: held,
          endpoints: [],
          unavailable: true,
          signal: new AbortController().signal,
          fetch: near.fetch,
          ...fast
        })
      ).checks[0].answer
    ).toBe('HTTP 503 without the holding page');
    const loose = site(
      () =>
        new Response('<section class="so-holding">', { status: 503, headers: { 'retry-after': '2026-12-02', 'content-type': 'text/html' } })
    );
    expect(
      (
        await smokeCheck({
          url: 'https://harbour.workers.dev/',
          live: held,
          endpoints: [],
          unavailable: true,
          signal: new AbortController().signal,
          fetch: loose.fetch,
          ...fast
        })
      ).checks[0].answer
    ).toBe('HTTP 503 without Retry-After');
  });

  it('asks again while a fresh deployment is not reachable yet, within its budget', async () => {
    const at = site((path, n) => (path === '/venue/' && n < 3 ? new Response('', { status: n === 1 ? 404 : 503 }) : undefined));
    const smoke = await smokeCheck({
      url: 'https://harbour.workers.dev/',
      live: live(),
      endpoints: [],
      signal: new AbortController().signal,
      fetch: at.fetch,
      budgetMs: 5_000,
      backoffMs: [1]
    });
    expect(smoke.status).toBe('passed');
    expect(at.requests.filter((p) => p === '/venue/')).toHaveLength(3);
  });

  it('fails what never answers as it should once the budget is spent, saying the last answer, and goes on to the rest', async () => {
    const at = site((path, n) =>
      path === '/venue/' ? new Response('', { status: n === 1 ? 503 : 502 }) : path.includes('siteorigin-check-') ? page() : undefined
    );
    const smoke = await smokeCheck({
      url: 'https://harbour.netlify.app/',
      live: live(),
      endpoints: [HELLO],
      signal: new AbortController().signal,
      fetch: at.fetch,
      budgetMs: 30,
      backoffMs: [5]
    });
    expect(smoke.status).toBe('failed');
    // The last answer, not the first.
    expect(smoke.checks.map((c) => [c.kind, c.result, c.answer])).toEqual([
      ['page', 'failed', 'HTTP 502'],
      ['not-found', 'failed', 'HTTP 200'],
      ['redirect', 'passed', undefined],
      ['endpoint', 'passed', undefined]
    ]);
    expect(at.requests.filter((p) => p === '/venue/').length).toBeGreaterThan(1);
    expect(smokeMessage(smoke)).toBe(
      '/venue/ didn’t load (HTTP 502); an address the site doesn’t have answered HTTP 200 instead of its not-found page (HTTP 404) during the check. Open the live site. If it still isn’t right, check it at the host, then publish again.'
    );
  });

  it('fails an old address that redirects elsewhere or only for now, a page that is no HTML, and an endpoint the host does not route', async () => {
    for (const [answer, kind, expected] of [
      [() => new Response(null, { status: 301, headers: { location: '/venue/' } }), 'redirect', 'a redirect elsewhere'],
      [() => new Response(null, { status: 302, headers: { location: '/venue/contact/' } }), 'redirect', 'a temporary redirect'],
      [() => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }), 'page', 'HTTP 200 without a page'],
      [() => new Response('', { status: 405 }), 'endpoint', 'HTTP 405'],
      [
        () => new Response(null, { status: 308, headers: { location: 'https://elsewhere.example/api/hello' } }),
        'endpoint',
        'a redirect elsewhere'
      ]
    ] as const) {
      const path = kind === 'redirect' ? '/venue/old/' : kind === 'page' ? '/venue/' : '/venue/api/hello';
      const at = site((p) => (p === path ? answer() : undefined));
      const smoke = await smokeCheck({
        url: 'https://harbour.vercel.app/',
        live: live(),
        endpoints: [HELLO],
        signal: new AbortController().signal,
        fetch: at.fetch,
        ...fast
      });
      expect(
        smoke.checks.find((c) => c.kind === kind),
        `${kind}: ${expected}`
      ).toEqual({ kind, result: 'failed', path, answer: expected });
    }
  });

  it('follows an endpoint’s move to its address with a trailing slash, and takes an answer of its own that refuses the request', async () => {
    for (const [second, result] of [
      [() => new Response('Bad request', { status: 400 }), 'passed'],
      [() => new Response('Not found', { status: 404 }), 'failed']
    ] as const) {
      const at = site((path) =>
        path === '/venue/api/hello'
          ? new Response(null, { status: 308, headers: { location: '/venue/api/hello/' } })
          : path === '/venue/api/hello/'
            ? second()
            : undefined
      );
      const smoke = await smokeCheck({
        url: 'https://harbour.vercel.app/',
        live: live(),
        endpoints: [HELLO],
        signal: new AbortController().signal,
        fetch: at.fetch,
        ...fast
      });
      expect(smoke.checks.find((c) => c.kind === 'endpoint')).toMatchObject({ kind: 'endpoint', result, path: '/venue/api/hello' });
      expect(at.requests.filter((p) => p.startsWith('/venue/api/hello'))).toEqual(['/venue/api/hello', '/venue/api/hello/']);
    }
  });

  it('skips an old address and an endpoint the site does not have, or that a GET cannot reach at a fixed address', async () => {
    const s = createStarterState('business', 'Harbour Lane', false);
    s.site.baseUrl = 'https://harbour.example';
    const at = site();
    const endpoints: EndpointFile[] = [
      { file: 'src/routes/api/posts/[id]/+server.js', route: '/api/posts/[id]', language: 'js', methods: ['GET'] },
      { file: 'src/routes/api/contact/+server.js', route: '/api/contact', language: 'js', methods: ['POST'] }
    ];
    const smoke = await smokeCheck({
      url: 'https://harbour.netlify.app/',
      live: s,
      endpoints,
      signal: new AbortController().signal,
      fetch: at.fetch,
      ...fast
    });
    expect(smoke.checks.map((c) => [c.kind, c.result])).toEqual([
      ['page', 'passed'],
      ['not-found', 'passed'],
      ['redirect', 'skipped'],
      ['endpoint', 'skipped']
    ]);
    expect(at.requests).toEqual(['/', expect.stringMatching(/^\/siteorigin-check-/)]);
  });

  it('is interrupted when called off, asking nothing more', async () => {
    const job = new AbortController();
    const at = site((path) => {
      if (path === '/venue/') job.abort();
      return undefined;
    });
    const smoke = await smokeCheck({
      url: 'https://harbour.vercel.app/',
      live: live(),
      endpoints: [HELLO],
      signal: job.signal,
      fetch: at.fetch,
      budgetMs: 60_000
    });
    // What answered before it was called off is kept; nothing is asked after.
    expect(smoke).toEqual({ status: 'interrupted', checks: [{ kind: 'page', result: 'passed', path: '/venue/' }] });
    expect(at.requests).toEqual(['/venue/']);
    expect(smokeMessage(smoke)).toContain('closed before the live site could be checked');
  });

  it('is kept on a receipt as the app writes it', () => {
    const receipt = {
      url: 'https://harbour.vercel.app/',
      revision: 3,
      publishedAt: '2026-11-30T10:00:00.000Z',
      deployId: 'dpl_1',
      digest: 'a'.repeat(64),
      kind: 'site',
      mode: 'full',
      forms: {}
    };
    const smoke = { status: 'failed', checks: [{ kind: 'page', result: 'failed', path: '/venue/', answer: 'HTTP 502' }] };
    expect(receiptOk({ ...receipt, smoke })).toBe(true);
    expect(receiptOk(receipt)).toBe(true);
    // The digest of what it uploaded (#2651): a SHA-256 in lowercase hex, and nothing else; or none, as Check what's
    // live records a publish (#2656).
    for (const digest of ['', 'A'.repeat(64), 'a'.repeat(63), `${'a'.repeat(63)}g`, 42, null])
      expect(receiptOk({ ...receipt, digest })).toBe(false);
    const { digest: _digest, ...undigested } = receipt;
    expect(receiptOk(undigested)).toBe(true);
    // A password-protected static website is checked at the host too, behind the check SiteOrigin Builder builds for
    // Cloudflare (#2619) or the host's own password protection (#2620).
    expect(receiptOk({ ...receipt, mode: 'static', smoke })).toBe(true);
    expect(receiptOk({ ...receipt, mode: 'static', smoke: { ...smoke, status: 'fine' } })).toBe(false);
    expect(receiptOk({ ...receipt, mode: 'static', smoke, hostProtected: true })).toBe(true);
    expect(receiptOk({ ...receipt, hostProtected: 'yes' })).toBe(false);
    expect(receiptOk({ ...receipt, smoke: { ...smoke, status: 'fine' } })).toBe(false);
    expect(
      receiptOk({ ...receipt, smoke: { ...smoke, checks: [{ kind: 'page', result: 'failed', path: 'https://elsewhere.example/' }] } })
    ).toBe(false);
    expect(receiptOk({ ...receipt, smoke: { ...smoke, checks: [{ kind: 'page', result: 'failed', answer: 'x'.repeat(500) }] } })).toBe(
      false
    );
    expect(receiptOk({ ...receipt, smoke: { ...smoke, checks: [{ kind: 'sitemap', result: 'failed' }] } })).toBe(false);
    expect(receiptOk({ ...receipt, smoke: { ...smoke, checks: [{ kind: 'page', result: 'maybe' }] } })).toBe(false);
    expect(
      receiptOk({ ...receipt, smoke: { ...smoke, checks: Array.from({ length: 5 }, () => ({ kind: 'page', result: 'passed' })) } })
    ).toBe(false);
  });

  it('keeps no address too long for a receipt, and still checks it', async () => {
    const long = `/api/${'x'.repeat(2100)}`;
    const at = site((path) => (path.startsWith('/venue/api/x') ? new Response('', { status: 500 }) : undefined));
    const smoke = await smokeCheck({
      url: 'https://harbour.vercel.app/',
      live: live(),
      endpoints: [{ ...HELLO, route: long }],
      signal: new AbortController().signal,
      fetch: at.fetch,
      ...fast
    });
    expect(smoke.checks.find((c) => c.kind === 'endpoint')).toEqual({ kind: 'endpoint', result: 'failed', answer: 'HTTP 500' });
    expect(
      receiptOk({
        url: 'https://harbour.vercel.app/',
        revision: 1,
        publishedAt: '2026-11-30T10:00:00.000Z',
        deployId: 'dpl_1',
        digest: 'a'.repeat(64),
        kind: 'site',
        mode: 'full',
        smoke,
        forms: {}
      })
    ).toBe(true);
    expect(smokeMessage(smoke)).toContain('The API endpoint answered HTTP 500');
  });
});

describe('checking a Password protected site behind its host’s own protection (#2620)', () => {
  const locked = () => {
    const state = live();
    state.site.visibility = 'password';
    return state;
  };
  const check = (answer: () => Response, hostProtected: 'vercel' | 'netlify' = 'vercel') => {
    const at = fakeLiveSite(answer);
    return smokeCheck({
      url: 'https://harbour.vercel.app/',
      live: locked(),
      endpoints: [HELLO],
      hostProtected,
      signal: new AbortController().signal,
      fetch: at.fetch,
      ...fast
    });
  };

  it('passes only a host that refuses every address: HTTP 401, or Vercel’s redirect to its sign-in', async () => {
    const signIn = () => new Response(null, { status: 302, headers: { location: 'https://vercel.com/sso-api?url=x' } });
    for (const answer of [() => new Response('', { status: 401 }), signIn]) {
      const smoke = await check(answer);
      expect(smoke.status).toBe('passed');
      expect(smoke.checks.map((c) => `${c.kind} ${c.result}`)).toEqual([
        'page passed',
        'not-found passed',
        'redirect skipped',
        'endpoint passed'
      ]);
    }
    // Netlify has no such redirect, and one anywhere else is the website's own.
    expect((await check(signIn, 'netlify')).status).toBe('failed');
    expect((await check(() => new Response(null, { status: 302, headers: { location: 'https://vercel.com.example.net/' } }))).status).toBe(
      'failed'
    );
    expect((await check(() => new Response(null, { status: 308, headers: { location: '/venue/' } }))).status).toBe('failed');
    // Nor is another page of vercel.com a sign-in, nor a 403, which a firewall rule gives this check alone.
    expect((await check(() => new Response(null, { status: 302, headers: { location: 'https://vercel.com/docs' } }))).status).toBe(
      'failed'
    );
    expect((await check(() => new Response('', { status: 403 }))).status).toBe('failed');
    // One address left open fails it, the endpoint alone too.
    const at = fakeLiveSite((path) => (path === '/venue/api/hello' ? Response.json({ ok: true }) : new Response('', { status: 401 })));
    const endpoint = await smokeCheck({
      url: 'https://harbour.vercel.app/',
      live: locked(),
      endpoints: [HELLO],
      hostProtected: 'vercel',
      signal: new AbortController().signal,
      fetch: at.fetch,
      ...fast
    });
    expect(endpoint.checks.filter((c) => c.result === 'failed').map((c) => c.kind)).toEqual(['endpoint']);
  });

  it('says a site that answers may be open to anyone, and one that doesn’t answer that nothing is known', async () => {
    const open = await check(page, 'netlify');
    expect(open.status).toBe('failed');
    expect(smokeMessage(open, false, false, 'netlify')).toContain('It may be open to anyone');
    expect(smokeMessage(open, false, false, 'netlify')).toContain('Asked without a password, /venue/ answered HTTP 200');
    const silent = await check(() => {
      throw new Error('offline');
    });
    expect(smokeMessage(silent, false, false, 'netlify')).toContain('isn’t known');
    expect(smokeMessage({ status: 'interrupted', checks: [] }, false, false, 'vercel')).toContain('may be open to anyone');
  });
});

describe('checking a static site on Netlify as a visitor (#2815)', () => {
  const ask = (answer: (path: string, n: number) => Response | undefined) => {
    const at = site(answer);
    return {
      at,
      smoke: smokeCheck({
        url: 'https://harbour.netlify.app/',
        live: live(),
        endpoints: [HELLO],
        pageOnly: true,
        signal: new AbortController().signal,
        fetch: at.fetch,
        ...fast
      })
    };
  };

  it('asks for its page alone', async () => {
    const { at, smoke } = ask(() => undefined);
    expect(await smoke).toEqual({ status: 'passed', checks: [{ kind: 'page', result: 'passed', path: '/venue/' }] });
    expect(at.requests).toEqual(['/venue/']);
  });

  it('says a site that asks visitors to sign in is private to the host’s team, never live', async () => {
    for (const refusal of [
      new Response('', { status: 401 }),
      new Response(null, { status: 302, headers: { location: 'https://app.netlify.com/edge-access?site=harbour' } })
    ]) {
      const { smoke } = ask(() => refusal.clone());
      const failed = await smoke;
      expect(failed).toEqual({
        status: 'failed',
        checks: [{ kind: 'page', result: 'failed', path: '/venue/', answer: 'a sign-in to the host' }]
      });
      const said = smokeMessage(failed, false, false, undefined, 'Netlify');
      expect(said).toMatch(/Visitors can’t see it: Netlify asks them to sign in instead of showing the website/);
      expect(said).toMatch(/private to your Netlify team/);
      expect(said).toMatch(/Who can see it/);
      expect(said).not.toMatch(/is live/);
      expect(smokeMessage(failed, false, false, undefined, 'Vercel')).toMatch(/Vercel asks them to sign in.*Turn off Vercel’s protection/);
    }
  });

  it('follows a Home that sends visitors on within the site, and a sign-in asked on the way is still one', async () => {
    const { at, smoke } = ask((path) =>
      path === '/venue/' ? new Response(null, { status: 302, headers: { location: '/venue/about/' } }) : undefined
    );
    expect(await smoke).toEqual({ status: 'passed', checks: [{ kind: 'page', result: 'passed', path: '/venue/' }] });
    expect(at.requests).toEqual(['/venue/', '/venue/about/']);
    const signIn = await ask((path) =>
      path === '/venue/'
        ? new Response(null, { status: 302, headers: { location: '/venue/about/' } })
        : path === '/venue/about/'
          ? new Response('', { status: 401 })
          : undefined
    ).smoke;
    expect(signIn.checks[0].answer).toBe('a sign-in to the host');
    // Elsewhere is no page of the site's, and moves that never end are not followed for ever.
    expect(
      (await ask(() => new Response(null, { status: 301, headers: { location: 'https://elsewhere.example/' } })).smoke).checks[0].answer
    ).toBe('HTTP 301');
    const loop = ask(() => new Response(null, { status: 302, headers: { location: '/venue/' } }));
    expect((await loop.smoke).checks[0].answer).toBe('HTTP 302');
    expect(loop.at.requests).toHaveLength(4);
  });

  it('says what else the page answered as it always has', async () => {
    const { smoke } = ask(() => new Response('', { status: 500 }));
    const failed = await smoke;
    expect(failed.checks).toEqual([{ kind: 'page', result: 'failed', path: '/venue/', answer: 'HTTP 500' }]);
    expect(smokeMessage(failed, false, false, undefined, 'Netlify')).toContain('/venue/ didn’t load (HTTP 500)');
    // A redirect elsewhere than the host's sign-in is no sign-in.
    const moved = await ask(() => new Response(null, { status: 302, headers: { location: 'https://app.netlify.com/teams/harbour' } }))
      .smoke;
    expect(moved.checks[0].answer).toBe('HTTP 302');
  });
});

describe('a full site whose own code asks for a sign-in (#2815)', () => {
  it('is not said to be private to the host’s team when only an address it does not have answers 401', async () => {
    const at = site((path) => (path.includes('/siteorigin-check-') ? new Response('', { status: 401 }) : undefined));
    const smoke = await smokeCheck({
      url: 'https://harbour.netlify.app/',
      live: live(),
      endpoints: [HELLO],
      signal: new AbortController().signal,
      fetch: at.fetch,
      ...fast
    });
    expect(smoke.checks[1]).toMatchObject({ kind: 'not-found', result: 'failed', answer: 'HTTP 401' });
    expect(smokeMessage(smoke, false, false, undefined, 'Netlify')).not.toMatch(/private to your Netlify team/);
  });
});

/**
 * A Node.js app on a web server (#3340), checked once it answers as the release just published: Passenger restarts it
 * at a request some time after it is asked to, and until then the release before answers, which would pass a check of
 * the site for the new one.
 */
describe('checking that a Node.js app runs the release just published', () => {
  const key = newReleaseKey();
  const published: AppRelease = { key, release: newRelease() };
  const before: AppRelease = { key, release: newRelease() };
  const releaseFast = { budgetMs: 0, releaseBudgetMs: 10_000, backoffMs: [0] } as const;
  /**
   * The site, run by an app that answers a release check as the startup file does: `running(n)` is the release it runs
   * at its nth request of any kind (null: it answers as an app that doesn't know of releases, or `answer` it gives).
   */
  const app = (
    running: (n: number) => AppRelease | null | Response,
    override: (path: string, n: number) => Response | undefined = () => undefined
  ) => {
    let n = 0;
    const at = site((path, k) => override(path, k));
    /** How each release check was asked. */
    const asked: RequestInit[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      n++;
      if (init?.method === 'OPTIONS') asked.push(init);
      const now = running(n);
      if (now instanceof Response) return now;
      if (init?.method === 'OPTIONS') {
        at.requests.push(`OPTIONS ${new URL(String(input)).pathname}`);
        const asked = new Headers(init.headers).get(NODE_APP_RELEASE_HEADER);
        const signed = now && asked ? releaseAnswer(now, asked) : null;
        return new Response(null, { status: 204, headers: signed ? { [NODE_APP_RELEASE_HEADER]: signed } : {} });
      }
      return at.fetch(input, init);
    }) as typeof globalThis.fetch;
    return { ...at, fetch, asked };
  };
  const check = (fetch: typeof globalThis.fetch, extra: Partial<Parameters<typeof smokeCheck>[0]> = {}) =>
    smokeCheck({
      url: 'https://books.example/',
      live: live(),
      endpoints: [HELLO],
      signal: new AbortController().signal,
      fetch,
      release: published,
      ...releaseFast,
      ...extra
    } as Parameters<typeof smokeCheck>[0]);

  it('asks the app first, and checks the site as any full site once it answers as the new release at once', async () => {
    const at = app(() => published);
    const smoke = await check(at.fetch);
    expect(smoke).toEqual({
      status: 'passed',
      checks: [
        { kind: 'release', result: 'passed', path: '/venue/' },
        { kind: 'page', result: 'passed', path: '/venue/' },
        { kind: 'not-found', result: 'passed', path: expect.stringMatching(/^\/venue\/siteorigin-check-[0-9a-f]{12}\/$/) },
        { kind: 'redirect', result: 'passed', path: '/venue/old/' },
        { kind: 'endpoint', result: 'passed', path: '/venue/api/hello' }
      ]
    });
    expect(at.requests[0]).toBe('OPTIONS /venue/');
    // Asked past any cache, and never following a redirect for the site.
    expect(at.asked).toHaveLength(1);
    expect(at.asked[0]).toMatchObject({ redirect: 'manual', headers: { 'cache-control': 'no-cache' } });
  });

  it('asks again while the release before answers, and the app as it restarts, until the new one answers', async () => {
    // The release before twice, then a restart's gateway error, then the new release.
    const at = app((n) => (n <= 2 ? before : n === 3 ? new Response('Bad gateway', { status: 502 }) : published));
    const smoke = await check(at.fetch);
    expect(smoke.status).toBe('passed');
    expect(smoke.checks.map((c) => `${c.kind} ${c.result}`)).toEqual([
      'release passed',
      'page passed',
      'not-found passed',
      'redirect passed',
      'endpoint passed'
    ]);
    expect(at.requests.filter((r) => r.startsWith('OPTIONS '))).toHaveLength(3);
    // The site is asked only once the new release answers.
    expect(at.requests.indexOf('/venue/')).toBe(at.requests.lastIndexOf('OPTIONS /venue/') + 1);
  });

  it('fails as an app that hasn’t restarted when the release before answers until its time runs out, keeping what is still to ask', async () => {
    const at = app(() => before);
    const began = Date.now();
    const smoke = await check(at.fetch, { releaseBudgetMs: 60, backoffMs: [10] });
    // Within its own time, not the check's whole budget.
    expect(Date.now() - began).toBeLessThan(1_000);
    expect(smoke).toEqual({
      status: 'failed',
      checks: [{ kind: 'release', result: 'failed', path: '/venue/', answer: 'the previous version' }],
      asks: { mount: '/venue', page: '/venue/', redirect: { path: '/venue/old/', to: '/venue/contact/' }, endpoint: '/venue/api/hello' }
    });
    // Asked again within its time, and nothing else of the site's asked of the release before.
    expect(at.requests.length).toBeGreaterThan(1);
    expect(at.requests.every((r) => r === 'OPTIONS /venue/')).toBe(true);
    expect(smokeMessage(smoke, false, false, undefined, 'your web server')).toBe(
      'The upload finished, but the app still runs the previous version, so visitors don’t get the new one. In cPanel’s Setup Node.js App, choose Stop app, then Start app straight after it (the site is down between the two), then choose Restart app and check again.'
    );
    // Kept on the receipt as it is, and said to be waiting on a restart.
    const receipt = {
      url: 'https://books.example/',
      revision: 2,
      publishedAt: '2026-12-04T10:00:00.000Z',
      deployId: 'ws_0123456789abcdef',
      kind: 'app',
      mode: 'full',
      forms: {},
      smoke
    };
    expect(receiptOk(receipt)).toBe(true);
    expect(appRestartPending(receipt as never)).toBe(true);
    expect(appRestartPending({ ...receipt, kind: 'site' } as never)).toBe(false);
    expect(appRestartPending({ ...receipt, smoke: { status: 'failed', checks: [{ kind: 'page', result: 'failed' }] } } as never)).toBe(
      false
    );
    expect(receiptOk({ ...receipt, smoke: { ...smoke, asks: { mount: 'venue' } } })).toBe(false);
    expect(receiptOk({ ...receipt, smoke: { ...smoke, asks: { mount: '/venue', page: 'https://elsewhere.example/' } } })).toBe(false);
    expect(receiptOk({ ...receipt, smoke: { ...smoke, checks: [...smoke.checks, ...smoke.checks] } })).toBe(false);

    // Checked again from what it kept, once the app answers as that release: as the publish would have checked it.
    const restarted = app(() => published);
    const again = await smokeCheck({
      url: 'https://books.example/',
      asks: smoke.asks!,
      release: published,
      signal: new AbortController().signal,
      fetch: restarted.fetch,
      ...releaseFast
    });
    const masked = (r: Awaited<ReturnType<typeof smokeCheck>>) => ({
      ...r,
      checks: r.checks.map((c) =>
        c.kind === 'not-found' ? { ...c, path: c.path?.replace(/siteorigin-check-[0-9a-f]{12}/, 'siteorigin-check-*') } : c
      )
    });
    const fresh = app(() => published);
    expect(masked(again)).toEqual(masked(await check(fresh.fetch)));
    expect(again.status).toBe('passed');
    // What is kept is what the publish would have asked, as smokeAsks gives it to keep before the app is asked.
    expect(smokeAsks(live(), [HELLO], {})).toEqual(smoke.asks);
    expect(restarted.requests.map((r) => r.replace(/siteorigin-check-[0-9a-f]{12}/, '*'))).toEqual(
      fresh.requests.map((r) => r.replace(/siteorigin-check-[0-9a-f]{12}/, '*'))
    );
  });

  it('takes no answer but the app’s own to this question: none, one reflected back, one signed with another key, or one asked before', async () => {
    const other: AppRelease = { key: newReleaseKey(), release: published.release };
    const replayed = releaseAsk(published);
    // The answer an app with another key would sign for this very question's nonce, and for the same release.
    const otherKeys = (asked: string) => releaseAnswer(other, releaseAsk(other, asked.split('.')[0]).header)!;
    const answers: Array<[string, (asked: string) => Response]> = [
      ['an app with no release', () => new Response('It works!', { status: 200 })],
      ['the question reflected back', (asked) => new Response(null, { status: 204, headers: { [NODE_APP_RELEASE_HEADER]: asked } })],
      ['another key’s', (asked) => new Response(null, { status: 204, headers: { [NODE_APP_RELEASE_HEADER]: otherKeys(asked) } })],
      [
        'an answer to another question',
        () => new Response(null, { status: 204, headers: { [NODE_APP_RELEASE_HEADER]: releaseAnswer(published, replayed.header)! } })
      ]
    ];
    expect(otherKeys(releaseAsk(published).header)).toMatch(/^[0-9a-f]{64}$/);
    for (const [, answer] of answers) {
      const fetch = (async (_input: string | URL | Request, init?: RequestInit) =>
        answer(new Headers(init?.headers).get(NODE_APP_RELEASE_HEADER) ?? '')) as typeof globalThis.fetch;
      const smoke = await check(fetch, { releaseBudgetMs: 0 });
      expect(smoke.status).toBe('failed');
      expect(smoke.checks).toEqual([
        { kind: 'release', result: 'failed', path: '/venue/', answer: expect.stringMatching(/^HTTP (200|204)$/) }
      ]);
    }
    expect(
      smokeMessage(await check((async () => new Response('', { status: 200 })) as typeof globalThis.fetch, { releaseBudgetMs: 0 }))
    ).toBe(
      'The upload finished, but the app didn’t answer as the new version when checked (it answered HTTP 200), so it may not have restarted yet. Restart the app and check again. If it answers the same way once restarted, something in front of the app, such as a proxy or the host’s own protection, may be answering for it.'
    );
    // No answer at all: its log says why.
    const down = await check((async () => Promise.reject(new TypeError('fetch failed'))) as typeof globalThis.fetch, {
      releaseBudgetMs: 0
    });
    expect(down.checks).toEqual([{ kind: 'release', result: 'failed', path: '/venue/', answer: 'no answer' }]);
    expect(smokeMessage(down)).toContain('stderr.log');
  });

  it('asks a question that names neither the key nor the release, and proves it holds the key', () => {
    const ask = releaseAsk(published);
    expect(ask.header).not.toContain(published.key);
    expect(ask.header).not.toContain(published.release);
    expect(ask.header).toMatch(/^[0-9a-f]{32}\.[0-9a-f]{64}\.[0-9a-f]{64}$/);
    expect(ask.answer(releaseAnswer(published, ask.header))).toBe('same');
    expect(ask.answer(releaseAnswer(before, ask.header))).toBe('different');
    // Without the key's proof, the app gives no answer at all.
    const [nonce, compare] = ask.header.split('.');
    expect(releaseAnswer(published, `${nonce}.${compare}.${'0'.repeat(64)}`)).toBeNull();
    expect(releaseAnswer(published, 'nonsense')).toBeNull();
    expect(releaseAnswer({ key: newReleaseKey(), release: published.release }, ask.header)).toBeNull();
  });

  it('is interrupted when the project closes while it asks, keeping what is still to ask, and says the app is to be restarted and checked again', async () => {
    const stop = new AbortController();
    const fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      stop.abort();
      if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      return new Response(null, { status: 204 });
    }) as typeof globalThis.fetch;
    const smoke = await check(fetch, { signal: stop.signal });
    expect(smoke).toEqual({ status: 'interrupted', checks: [], asks: smokeAsks(live(), [HELLO], {}) });
    expect(smokeMessage(smoke, false, false, undefined, 'your web server')).toBe(
      'The project was closed before the app was checked, so it isn’t known whether it runs the new version yet. Restart the app and check again.'
    );
    const receipt = {
      url: 'https://books.example/',
      revision: 2,
      publishedAt: '2026-12-04T10:00:00.000Z',
      deployId: 'ws_0123456789abcdef',
      kind: 'app',
      mode: 'full',
      forms: {},
      smoke
    };
    expect(receiptOk(receipt)).toBe(true);
    expect(appRestartPending(receipt as never)).toBe(true);
    // Not once the app answered as the release before the project closed, nor for a check that kept nothing to ask.
    expect(
      appRestartPending({ ...receipt, smoke: { ...smoke, checks: [{ kind: 'release', result: 'passed', path: '/venue/' }] } } as never)
    ).toBe(false);
    expect(appRestartPending({ ...receipt, smoke: { status: 'interrupted', checks: [] } } as never)).toBe(false);
    expect(smokeMessage({ status: 'interrupted', checks: [] }, false, false, undefined, 'Netlify')).toContain(
      'before the live site could be checked at Netlify'
    );
  });

  it('asks once more as its time runs out, rather than leaving the end of it unasked', async () => {
    // Restarted 1.2 s in: with 3 s between asks, the last ask comes at the 1.5 s the app is given, not 3 s in.
    const began = Date.now();
    const at = app(() => (Date.now() - began >= 1_200 ? published : before));
    const smoke = await check(at.fetch, { releaseBudgetMs: 1_500, backoffMs: [3_000] });
    expect(smoke.checks[0]).toEqual({ kind: 'release', result: 'passed', path: '/venue/' });
    expect(at.asked).toHaveLength(2);
    expect(Date.now() - began).toBeLessThan(2_700);
  }, 10_000);

  it('keeps any address a check asks, however long or written, whole or not at all (#3340)', () => {
    // Another site's address as the author wrote it, with a long query: a redirect's answer as the site gives it.
    const to = `https://例え.example/パス?${'q='.repeat(1_500)}`;
    const asks = { mount: '/venue', page: '/venue/', redirect: { path: `/venue/${'%E3%81%82'.repeat(300)}/`, to } };
    expect(keptSmokeAsks(asks)).toEqual(asks);
    const receipt = {
      url: 'https://books.example/',
      revision: 2,
      publishedAt: '2026-12-04T10:00:00.000Z',
      deployId: 'ws_0123456789abcdef',
      kind: 'app',
      mode: 'full',
      forms: {},
      smoke: { status: 'failed', checks: [{ kind: 'release', result: 'failed', path: '/venue/', answer: 'the previous version' }], asks }
    };
    expect(receiptOk(receipt)).toBe(true);
    // Too long or with a control character: none of it is kept, so nothing is asked again without it.
    expect(keptSmokeAsks({ ...asks, endpoint: `/venue/${'x'.repeat(20_000)}` })).toBeNull();
    expect(keptSmokeAsks({ ...asks, redirect: { ...asks.redirect, to: 'https://elsewhere.example/\n' } })).toBeNull();
    expect(keptSmokeAsks({ ...asks, page: 'venue/' })).toBeNull();
  });
});
