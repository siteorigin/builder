/**
 * Temporary (302) redirects, and old addresses sent on to an address of the site with a query or a section (#2238):
 * saved through the same operations, followed through chains, and written into the host's rules, the old address's page
 * and a Node.js server's module.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject, generateSiteHandle, nodeRedirectAnswer, redirectFile } from '@generator/index';
import { liveRedirects } from '@shared/redirects';
import { publishedState } from '@engine/published-state';
import { GenerationCache } from '@generator/cache';
import { generateHostRedirects, generateHtaccess, generateVercelConfig, HOST_REDIRECTS_FILE } from '@generator/host-redirects';
import { redirectTargetProblem } from '@shared/redirects';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const refusal = (s: ProjectState, ...ops: EditOperation[]) => {
  try {
    applyOperations(s, ops);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('The change was not refused.');
};

function site() {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'page.create', pageId: 'pg_pricing01', title: 'Pricing', route: '/pricing/' },
    { type: 'page.create', pageId: 'pg_docs00001', title: 'Docs', route: '/docs/' }
  );
}

/** What a Node.js server's module for `from` answers a request with the query `asked`. */
function answer(files: Map<string, string | Uint8Array>, from: string, asked = '') {
  const module = files.get(`src/routes${from}+page.js`) as string;
  const body = module.replace(/^import .*$/gm, '').replace(/^export (const|function)/gm, '$1');
  const redirect = (status: number, location: string) => {
    throw { status, location };
  };
  try {
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    new Function('redirect', 'dev', 'browser', `${body}\nreturn load;`)(
      redirect,
      false,
      false
    )({ url: new URL(`http://x.invalid${from}${asked}`) });
  } catch (thrown) {
    return thrown;
  }
}

/** Runs the script an old address's page goes with, on a request with this query and section. */
function visit(page: string, search: string, hash: string) {
  const declared = page
    .slice(page.indexOf("import { resolve } from '$app/paths';"), page.indexOf('/** @type'))
    .replace(/^.*import .*$/m, '');
  const go = /const go = (.*);\n/.exec(page)![1];
  // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
  const script = new Function('resolve', `${declared}\nreturn ${go};`)((p: string) => p) as string;
  let went = '';
  const link = { href: '' };
  // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
  new Function('location', 'document', script.slice('<script>'.length, -'</script>'.length))(
    { search, hash, replace: (u: string) => (went = u) },
    { currentScript: { previousElementSibling: link } }
  );
  expect(link.href).toBe(went);
  return went;
}

describe('a temporary redirect', () => {
  it('is permanent unless it says otherwise, and an update keeps or changes it', () => {
    let s = run(
      site(),
      { type: 'redirect.add', from: '/latest/', to: '/pricing/', temporary: true },
      { type: 'redirect.add', from: '/old/', to: '/docs/' }
    );
    expect(s.site.redirects).toEqual([
      { from: '/latest/', custom: true, to: '/pricing/', temporary: true },
      { from: '/old/', custom: true, to: '/docs/' }
    ]);
    s = run(s, { type: 'redirect.update', from: '/latest/', pageId: 'pg_docs00001' });
    expect(s.site.redirects![0]).toEqual({ from: '/latest/', custom: true, pageId: 'pg_docs00001', temporary: true });
    s = run(s, { type: 'redirect.update', from: '/latest/', pageId: 'pg_docs00001', temporary: false });
    expect(s.site.redirects![0]).toEqual({ from: '/latest/', custom: true, pageId: 'pg_docs00001' });
    s = run(s, { type: 'redirect.update', from: '/old/', to: '/docs/', temporary: true });
    expect(s.site.redirects![1]).toEqual({ from: '/old/', custom: true, to: '/docs/', temporary: true });
  });

  it('is written as a 302 in each host’s rules, and makes a chain through it temporary', () => {
    const s = run(
      site(),
      { type: 'redirect.add', from: '/latest/', to: '/pricing/', temporary: true },
      { type: 'redirect.add', from: '/older/', to: '/latest/' },
      { type: 'redirect.add', from: '/gone/', to: '/docs/' }
    );
    expect(liveRedirects(s).map((r) => [r.from, r.to, r.temporary])).toEqual([
      ['/latest/', '/pricing/', true],
      ['/older/', '/pricing/', true],
      ['/gone/', '/docs/', false]
    ]);
    const rules = generateHostRedirects(s)!;
    expect(rules).toContain('permanent (HTTP 301) or temporary (HTTP 302)');
    expect(rules).toContain(
      '\n/latest/ /pricing/ 302!\n/older/ /pricing/ 302!\n/gone/ /docs/ 301!\n/latest/ /pricing/ 302\n/latest /pricing/ 302\n/older/ /pricing/ 302\n/older /pricing/ 302\n/gone/ /docs/ 301\n'
    );
    expect(generateHtaccess(s)).toContain('  RedirectMatch 302 "^/older/?$" "/pricing/"\n');
    const vercel = JSON.parse(generateVercelConfig(s)!);
    expect(vercel.redirects.map((r: { statusCode: number }) => r.statusCode)).toEqual([302, 302, 302, 302, 301, 301]);
  });

  it('stays temporary in Project health’s advice about a chain through it', () => {
    const s = run(
      site(),
      { type: 'redirect.add', from: '/offer/', to: '/pricing/', temporary: true },
      { type: 'redirect.add', from: '/old/', to: '/offer/' }
    );
    expect(validateState(s).find((d) => d.code === 'REDIRECT_CHAIN')!.message).toContain(
      'send /old/ there, as a temporary redirect (302), in Site settings'
    );
  });

  it('names no canonical address on the old address’s page, which a permanent one does', () => {
    const s = run(
      site(),
      { type: 'site.update', baseUrl: 'https://example.org' },
      { type: 'redirect.add', from: '/latest/', to: '/pricing/', temporary: true },
      { type: 'redirect.add', from: '/gone/', to: '/docs/' }
    );
    const files = generateProject(s);
    expect(files.get(redirectFile('/latest/'))).not.toContain('rel="canonical"');
    expect(files.get(redirectFile('/gone/'))).toContain('rel="canonical" href={"https://example.org/docs/"}');
  });

  it('is answered with HTTP 302 by a Node.js server', () => {
    const s = run(
      site(),
      { type: 'site.update', deployTarget: 'node' },
      { type: 'redirect.add', from: '/latest/', pageId: 'pg_pricing01', temporary: true }
    );
    expect(answer(generateProject(s), '/latest/', '?utm=1')).toEqual({ status: 302, location: '/pricing/?utm=1' });
  });
});

describe('a redirect to an address with a query or a section', () => {
  const added = () =>
    run(
      site(),
      { type: 'redirect.add', from: '/annual-gpu-plans/', to: '/pricing/?term=annual' },
      { type: 'redirect.add', from: '/docs/auth/', to: '/Docs#Authentication' }
    );

  it('is saved, with its path spelled as routes are and the rest as typed', () => {
    const s = added();
    expect(s.site.redirects!.map((r) => r.to)).toEqual(['/pricing/?term=annual', '/docs/#Authentication']);
    expect(validateState(s).filter((d) => d.code.startsWith('REDIRECT_'))).toEqual([]);
    expect(run(s, { type: 'redirect.add', from: '/home-offer/', to: '/?offer=1' }).site.redirects![2].to).toBe('/?offer=1');
  });

  it('says what is wrong with an address it cannot take', () => {
    const add = (to: string, from = '/a/') => refusal(site(), { type: 'redirect.add', from, to });
    expect(add('/pricing/?')).toContain('Nothing follows the “?”');
    expect(add('/pricing/#')).toContain('Nothing follows the “#”');
    expect(add('/pricing/?term=a year')).toContain('Write a space as %20');
    expect(add('/pricing/?off=50%')).toContain('Write a percent sign as %25');
    expect(add('/pricing/?at=10:30')).toContain('reads as part of a rule');
    expect(add('/pricing/?at=10%3A30')).toContain('reads as part of a rule');
    expect(add('/pricing/?q=%C3')).toContain('spells no character');
    expect(add('/pricing\\x?a=1')).toContain('cannot hold a backslash');
    expect(add('?term=annual')).toContain('must be an address of this site');
    expect(add('/a/#top')).toContain('cannot send visitors to itself');
    expect(refusal(site(), { type: 'redirect.add', from: '/a/?x=1', to: '/docs/' })).toContain('The old address cannot hold a query');
    expect(redirectTargetProblem(`/docs/?q=${'x'.repeat(460)}`)).toContain('too long');
  });

  it('finds a loop whatever the queries say', () => {
    const s = run(site(), { type: 'redirect.add', from: '/a/', to: '/b/' });
    expect(
      refusal(run(s, { type: 'redirect.update', from: '/a/', to: '/b/?x=1' }), { type: 'redirect.add', from: '/b/', to: '/a/#intro' })
    ).toContain('loop');
  });

  it('writes them into the host’s rules under the site’s sub-path, escaped once', () => {
    const s = run(
      added(),
      { type: 'site.update', baseUrl: 'https://example.org/studio' },
      { type: 'redirect.add', from: '/x/', to: '/docs/?label=A%26B#über' }
    );
    const rules = generateHostRedirects(s)!;
    expect(rules).toContain('/studio/annual-gpu-plans/ /studio/pricing/?term=annual 301\n');
    expect(rules).toContain('/studio/docs/auth/ /studio/docs/#Authentication 301\n');
    expect(rules).toContain('/studio/x/ /studio/docs/?label=A%26B#%C3%BCber 301\n');
    expect(rules).toContain('/studio/x/ /studio/docs/?label=A%26B#%C3%BCber 301!\n');
    const vercel = JSON.parse(generateVercelConfig(s)!);
    expect(vercel.redirects).toContainEqual({ source: '/studio/x', destination: '/studio/docs/?label=A%26B#%C3%BCber', statusCode: 301 });
  });

  it('carries the last query and section named along a chain', () => {
    const s = run(
      site(),
      { type: 'redirect.add', from: '/docs-latest/', to: '/docs/?v=2' },
      { type: 'redirect.add', from: '/install/', to: '/docs-latest/?channel=preview#QuickStart' },
      { type: 'redirect.add', from: '/setup/', to: '/install/' },
      { type: 'redirect.add', from: '/start/', to: '/install/#Overview' },
      { type: 'redirect.add', from: '/shop/', to: 'https://shop.example/book' },
      { type: 'redirect.add', from: '/buy/', to: '/shop/?ref=old' }
    );
    const sent = Object.fromEntries(liveRedirects(s).map((r) => [r.from, r.to + r.query + r.hash]));
    expect(sent['/install/']).toBe('/docs/?v=2#QuickStart');
    expect(sent['/setup/']).toBe('/docs/?v=2#QuickStart');
    expect(sent['/start/']).toBe('/docs/?v=2#QuickStart');
    // Another site's address keeps only its own.
    expect(sent['/buy/']).toBe('https://shop.example/book');
  });

  it('keeps them on the website when a draft makes it work the redirects out again', () => {
    const s = run(
      added(),
      { type: 'redirect.add', from: '/to-docs/', to: '/docs/auth/', temporary: true },
      { type: 'page.create', pageId: 'pg_draft0001', title: 'Later', route: '/later/' },
      { type: 'page.update', pageId: 'pg_draft0001', draft: true }
    );
    const live = publishedState(s);
    expect(live).not.toBe(s);
    expect(live.site.redirects).toContainEqual({ from: '/to-docs/', to: '/docs/#Authentication', temporary: true });
    expect(generateHostRedirects(live)).toBe(generateHostRedirects(s));
  });

  it('keeps a long query joined to a long section when a draft makes it work the redirects out again', () => {
    const long = 'x'.repeat(300);
    const s = run(
      site(),
      { type: 'redirect.add', from: '/next/', to: `/docs/#${long}` },
      { type: 'redirect.add', from: '/a/', to: `/next/?q=${long}` },
      { type: 'page.create', pageId: 'pg_draft0001', title: 'Later', route: '/later/' },
      { type: 'page.update', pageId: 'pg_draft0001', draft: true }
    );
    expect(liveRedirects(publishedState(s)).map((r) => r.from)).toEqual(['/next/', '/a/']);
    expect(generateHostRedirects(publishedState(s))).toBe(generateHostRedirects(s));
  });

  it('is used in place of the old link’s query or section by the old address’s page', () => {
    const s = run(
      added(),
      { type: 'redirect.add', from: '/both/', to: '/docs/?v=2#top' },
      { type: 'redirect.add', from: '/plain/', to: '/docs/' }
    );
    const files = generateProject(s);
    const page = (from: string) => files.get(redirectFile(from)) as string;
    expect(visit(page('/annual-gpu-plans/'), '?utm=1', '#faq')).toBe('/pricing/?term=annual#faq');
    expect(visit(page('/docs/auth/'), '?utm=1', '#faq')).toBe('/docs/?utm=1#Authentication');
    expect(visit(page('/both/'), '?utm=1', '#faq')).toBe('/docs/?v=2#top');
    expect(visit(page('/plain/'), '?utm=1', '#faq')).toBe('/docs/?utm=1#faq');
    expect(page('/both/')).toContain('const to = address + "?v=2#top";');
  });

  it('is answered by a Node.js server as its check expects', () => {
    const s = run(added(), { type: 'site.update', deployTarget: 'node' }, { type: 'redirect.add', from: '/plain/', to: '/docs/' });
    const files = generateProject(s);
    for (const r of liveRedirects(s)) {
      for (const asked of ['', '?utm=1']) {
        const got = answer(files, r.from, asked) as { status: number; location: string };
        expect(got).toEqual({ status: 301, location: nodeRedirectAnswer(s, r, asked) });
      }
    }
    expect(answer(files, '/annual-gpu-plans/', '?term=monthly')).toEqual({ status: 301, location: '/pricing/?term=annual' });
    expect(answer(files, '/docs/auth/', '?utm=1')).toEqual({ status: 301, location: '/docs/?utm=1#Authentication' });
    const both = generateProject(run(s, { type: 'redirect.add', from: '/both/', to: '/docs/?v=2#top' }));
    expect(answer(both, '/both/', '?utm=1')).toEqual({ status: 301, location: '/docs/?v=2#top' });
  });

  it('makes the old address’s files again when only what follows the address changes', () => {
    const cache = new GenerationCache();
    let s = added();
    generateProject(s, {}, cache);
    s = run(s, { type: 'redirect.update', from: '/docs/auth/', to: '/docs/#tokens' });
    expect(generateProject(s, {}, cache)).toEqual(generateProject(s));
    expect(generateProject(s, {}, cache).get(HOST_REDIRECTS_FILE)).toContain('/docs/#tokens 301');
    s = run(s, { type: 'site.update', baseUrl: 'https://example.org', deployTarget: 'node' });
    generateProject(s, {}, cache);
    s = run(s, { type: 'redirect.update', from: '/docs/auth/', to: '/docs/#tokens', temporary: true });
    const made = generateProject(s, {}, cache);
    expect(made).toEqual(generateProject(s));
    expect(made.get(redirectFile('/docs/auth/'))).not.toContain('rel="canonical"');
    expect(answer(made, '/docs/auth/')).toEqual({ status: 302, location: '/docs/#tokens' });
  });

  it('answers an old file’s address from the server hook with the status, query and section', () => {
    const s = run(
      site(),
      { type: 'site.update', deployTarget: 'node' },
      { type: 'redirect.add', from: '/brochure.pdf', to: '/docs/?v=2#top', temporary: true },
      { type: 'redirect.add', from: '/old.html', to: '/pricing/#plans' }
    );
    const hook = generateSiteHandle(s);
    const body = hook.slice(hook.indexOf('const FILES'), hook.indexOf('\n}\n', hook.indexOf('function fileRedirect(')) + 3);
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    const fileRedirect = new Function('dev', 'building', 'Response', `${body}\nreturn fileRedirect;`)(false, false, Response) as (
      event: unknown
    ) => Response;
    const ask = (path: string) => {
      const res = fileRedirect({ request: { method: 'GET' }, url: new URL(`http://x.invalid${path}`) });
      return [res.status, res.headers.get('location')];
    };
    expect(ask('/brochure.pdf?utm=1')).toEqual([302, '/docs/?v=2#top']);
    expect(ask('/old.html?utm=1')).toEqual([301, '/pricing/?utm=1#plans']);
    expect(generateHostRedirects(run(s, { type: 'site.update', deployTarget: 'static' }))).toContain(
      '\n/brochure.pdf /docs/?v=2#top 302\n/old.html /pricing/#plans 301\n'
    );
  });

  it('warns about a rule too long for Cloudflare Pages', () => {
    const long = 'x'.repeat(440);
    const from = `/${'a'.repeat(60)}/${'b'.repeat(60)}/`;
    const s = run(
      site(),
      { type: 'redirect.add', from: '/next/', to: `/docs/#${long}` },
      { type: 'redirect.add', from, to: `/next/?q=${long}` }
    );
    expect(
      validateState(s)
        .filter((d) => d.code === 'REDIRECT_TOO_LONG')
        .map((d) => d.site)
    ).toEqual([`redirect:${from}`]);
    // A Node.js server answers it itself, with no host's line to fit.
    expect(validateState(run(s, { type: 'site.update', deployTarget: 'node' })).filter((d) => d.code === 'REDIRECT_TOO_LONG')).toEqual([]);
  });

  it('follows a collection that moves, and a replaced entry keeps its redirect temporary', () => {
    let s = run(
      site(),
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_winter',
        title: 'Winter workshop',
        publishedAt: '2026-01-12',
        draft: false,
        body: ['Bring an apron.']
      },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_spring',
        title: 'Spring workshop',
        publishedAt: '2026-03-12',
        draft: false,
        body: ['Bring gloves.']
      }
    );
    s = run(
      s,
      { type: 'redirect.add', from: '/news/', to: '/blog/?sort=new', archiveOf: 'posts' },
      { type: 'redirect.add', from: '/workshop/', entryId: 'en_winter', temporary: true }
    );
    s = run(
      s,
      { type: 'collection.update', collectionId: 'posts', route: '/journal/' },
      { type: 'entry.remove', collectionId: 'posts', entryId: 'en_winter', replacementEntryId: 'en_spring' }
    );
    expect(s.site.redirects).toContainEqual({ from: '/news/', custom: true, to: '/journal/?sort=new', archiveOf: 'posts' });
    expect(s.site.redirects).toContainEqual({ from: '/workshop/', custom: true, entryId: 'en_spring', temporary: true });
  });
});
