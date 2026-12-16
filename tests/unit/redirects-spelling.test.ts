/**
 * Old addresses kept as visitors' bookmarks spell them (#5965): accents, spaces, capitals and letters a new page's
 * address is never given stay through the form's operation, storage, Test an address, the import and every host's rules;
 * one the website can't hold is refused, never spelled anew.
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectState, SiteRedirect } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { parseRedirectImport } from '@shared/redirect-import';
import { planRedirectImport } from '@pipeline/redirect-import';
import { generateProject, generateSiteHandle, redirectFile, redirectModuleFile } from '@generator/index';
import { generateHostRedirects, generateHtaccess, generateVercelConfig } from '@generator/host-redirects';
import { buildFollowsRedirect } from '@generator/redirect-sections';
import { resolveRedirects, shownOldAddress, traceRedirect } from '@shared/redirects';
import { publishedState } from '@engine/published-state';
import { isFolderAddress, normalizeOldAddress, normalizeRoute, oldPageAddressProblem, validateRoute } from '@shared/routes';
import { foldName } from '../../src/main/project/snapshot-inventory';
import { fileAtAddress, redirectSectionFailure, withheldRoutes, withheldStaticFiles } from '../../src/main/export';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const refusal = (s: ProjectState, ...ops: EditOperation[]) => {
  try {
    applyOperations(s, ops);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('The change was not refused.');
};
const site = () =>
  run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'page.create', pageId: 'pg_port00001', title: 'Au port', route: '/au-port/' },
    { type: 'page.create', pageId: 'pg_cafe00001', title: 'Café du port', route: '/cafe-du-port/' }
  );
const withSite = (s: ProjectState, patch: Partial<ProjectState['site']>): ProjectState => ({ ...s, site: { ...s.site, ...patch } });
const withRedirects = (s: ProjectState, redirects: SiteRedirect[]) => withSite(s, { redirects });
const froms = (s: ProjectState) => (s.site.redirects ?? []).map((r) => r.from);
const rules = (text: string) => text.split('\n').filter((l) => l && !l.startsWith('#'));
/** Letters typed apart from their accents ("e" and a combining acute). */
const APART = '/été/';

/** The site's server hook, run: the status and address it answers `path` with, or 'page' when it leaves it to SvelteKit. */
function hook(s: ProjectState) {
  const code = generateSiteHandle(s)
    .replace(/^import .*$/gm, '')
    .replace('export function siteoriginHandle', 'function siteoriginHandle');
  // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
  const handle = new Function('building', 'dev', 'publishNotFound', `${code}\nreturn siteoriginHandle;`)(false, false, () => '') as (
    input: unknown
  ) => Response | 'page';
  return (path: string) => {
    const out = handle({
      event: { url: new URL(path, 'https://example.com'), request: { method: 'GET' }, route: { id: null } },
      resolve: () => 'page'
    });
    return out === 'page' ? out : [out.status, out.headers.get('location')];
  };
}

describe('an old address as its visitors have it', () => {
  it('is saved with its accents and spaces, however it was typed or pasted, and says what it saved', () => {
    for (const [typed, saved] of [
      ['/été-au-port', '/été-au-port/'],
      ['/%C3%A9t%C3%A9-au-port/', '/été-au-port/'],
      ['/boulangerie%20maison/', '/boulangerie maison/'],
      ['/boulangerie maison', '/boulangerie maison/'],
      ['/Œuvres/Été_2019~/', '/Œuvres/Été_2019~/'],
      [APART, APART]
    ]) {
      const { state, results } = applyOperations(site(), [{ type: 'redirect.add', from: typed, pageId: 'pg_port00001' }]);
      expect(results[0], typed).toMatchObject({ from: saved });
      expect(state.site.redirects, typed).toEqual([{ from: saved, custom: true, pageId: 'pg_port00001' }]);
      expect(
        validateState(state).filter((d) => d.code.startsWith('REDIRECT_')),
        typed
      ).toEqual([]);
      // Named by either spelling of the same address, and by no other.
      expect(run(state, { type: 'redirect.remove', from: encodeURI(saved) }).site.redirects).toBeUndefined();
      expect(refusal(state, { type: 'redirect.remove', from: normalizeRoute(saved).replace(/\/$/, '-x/') })).toMatch(
        /is not an old address/
      );
    }
  });

  it('shows as a pasted address reads, only while that is still the same address', () => {
    const at = { baseUrl: 'https://example.com/studio/' };
    for (const [pasted, shown] of [
      ['https://old.example/caf%C3%A9/?p=1#menu', '/café/?p=1#menu'],
      // The website's own address is one within the folder it is published in.
      ['https://example.com/studio/caf%C3%A9/', '/café/'],
      ['https://old.example/studio/caf%C3%A9/', '/studio/café/'],
      // Read once more, each of these would be another address.
      ['https://old.example/caf%25C3%25A9/', '/caf%25C3%25A9/'],
      ['https://old.example/boulangerie%2520maison/', '/boulangerie%2520maison/'],
      ['https://old.example/caf%20', '/caf%20'],
      ['/caf%C3%A9/', '/caf%C3%A9/']
    ])
      expect(shownOldAddress(at, pasted), pasted).toBe(shown);
    for (const from of ['/caf%25C3%25A9/', '/boulangerie%2520maison/', '/caf%20'])
      expect(refusal(site(), { type: 'redirect.add', from, pageId: 'pg_port00001' }), from).toMatch(/can’t be part of an old address/);
  });

  it('is free where only a page spelled without its accents is, and leads on to that page', () => {
    const s = run(site(), { type: 'redirect.add', from: '/café-du-port/', pageId: 'pg_cafe00001' });
    expect(froms(s)).toEqual(['/café-du-port/']);
    expect(traceRedirect(s, 'https://old.example.com/caf%C3%A9-du-port/')).toMatchObject({ landing: '/cafe-du-port/' });
    expect(traceRedirect(s, '/cafe-du-port/')).toMatchObject({ hops: [], end: { kind: 'page', title: 'Café du port' } });
  });

  it('has a page at the address a browser asks for, and rules for the very same address', () => {
    const s = withSite(
      run(
        site(),
        { type: 'redirect.add', from: '/été-au-port/', pageId: 'pg_port00001' },
        { type: 'redirect.add', from: '/boulangerie%20maison/', pageId: 'pg_port00001' }
      ),
      { baseUrl: 'https://example.com/newsletter/' }
    );
    const files = generateProject(s);
    expect([...files.keys()].filter((f) => /t[ée]-au-port|boulangerie/.test(f)).sort()).toEqual([
      'src/routes/boulangerie maison/+page.svelte',
      'src/routes/été-au-port/+page.svelte'
    ]);
    expect(rules(generateHostRedirects(s)!)).toEqual([
      '/newsletter/%C3%A9t%C3%A9-au-port/ /newsletter/au-port/ 301!',
      '/newsletter/boulangerie%20maison/ /newsletter/au-port/ 301!',
      '/newsletter/%C3%A9t%C3%A9-au-port/ /newsletter/au-port/ 301',
      '/newsletter/%C3%A9t%C3%A9-au-port /newsletter/au-port/ 301',
      '/newsletter/boulangerie%20maison/ /newsletter/au-port/ 301',
      '/newsletter/boulangerie%20maison /newsletter/au-port/ 301'
    ]);
    const vercel = JSON.parse(generateVercelConfig(s)!) as { redirects: { source: string }[] };
    expect(vercel.redirects.map((r) => r.source)).toContain('/newsletter/%C3%A9t%C3%A9-au-port/');
    expect(generateHtaccess(s)).toContain('RedirectMatch 301 "^/newsletter/été-au-port/?$" "/newsletter/au-port/"');
    expect(generateHtaccess(s)).toContain('RedirectMatch 301 "^/newsletter/boulangerie maison/?$" "/newsletter/au-port/"');
  });

  it('is followed exactly as spelled by Test an address', () => {
    const s = run(
      site(),
      { type: 'redirect.add', from: '/été-au-port/', pageId: 'pg_port00001' },
      { type: 'redirect.add', from: '/Boutique/', pageId: 'pg_port00001' },
      { type: 'redirect.add', from: '/agenda/', pageId: 'pg_port00001' }
    );
    for (const reached of ['/été-au-port', '/%c3%a9t%c3%a9-au-port/', '/Boutique/', '/agenda'])
      expect(traceRedirect(s, reached)?.landing, reached).toBe('/au-port/');
    // One that differs only in capitals is named, as what the visitor asked for may be a slip.
    for (const [other, otherwise] of [
      ['/boutique/', '/Boutique/'],
      ['/Agenda/', '/agenda/'],
      ['/Au-Port/', '/au-port/']
    ])
      expect(traceRedirect(s, other), other).toMatchObject({ hops: [], end: { kind: 'none', otherwise } });
    for (const other of ['/ete-au-port/', '/nothing/', '/été-au-port/'])
      expect(traceRedirect(s, other), other).toMatchObject({ hops: [], end: { kind: 'none' } });
  });
});

describe('an old address a disk could take for another', () => {
  const s = () =>
    run(
      site(),
      { type: 'redirect.add', from: '/Boutique/Été/', pageId: 'pg_port00001' },
      { type: 'redirect.add', from: '/straße/', to: '/au-port/?de=1', temporary: true },
      { type: 'redirect.add', from: APART, pageId: 'pg_port00001' }
    );

  it('is kept as typed with rules for each host, and no page', () => {
    const state = s();
    expect(froms(state)).toEqual(['/Boutique/Été/', '/straße/', APART]);
    expect(rules(generateHostRedirects(state)!)).toEqual(
      expect.arrayContaining([
        '/Boutique/%C3%89t%C3%A9 /au-port/ 301',
        '/stra%C3%9Fe/ /au-port/?de=1 302',
        '/e%CC%81te%CC%81/ /au-port/ 301'
      ])
    );
    const vercel = JSON.parse(generateVercelConfig(state)!) as { redirects: { source: string }[] };
    expect(vercel.redirects.map((r) => r.source)).toEqual(
      expect.arrayContaining(['/Boutique/%C3%89t%C3%A9/', '/stra%C3%9Fe/', '/e%CC%81te%CC%81/'])
    );
    for (const from of froms(state)) expect(generateHtaccess(state), from).toContain(`"^${from.slice(0, -1)}/?$" "/au-port/`);
    for (const st of [state, withSite(state, { deployTarget: 'node' })]) {
      const files = generateProject(st);
      for (const from of froms(st)) {
        expect(files.has(redirectFile(from)), from).toBe(false);
        expect(files.has(redirectModuleFile(from)), from).toBe(false);
        // With no page, the build has nothing to follow to a section.
        expect(buildFollowsRedirect(st, from), from).toBe(false);
      }
    }
    expect(buildFollowsRedirect(state, '/été/')).toBe(true);
  });

  it('is answered by the site’s server hook, with its final slash and without, and by no other spelling', () => {
    const ask = hook(withSite(s(), { baseUrl: 'https://example.com/studio/', deployTarget: 'node' }));
    expect(ask('/studio/Boutique/%C3%89t%C3%A9/?src=qr')).toEqual([301, '/studio/au-port/?src=qr']);
    expect(ask('/studio/Boutique/%C3%89t%C3%A9')).toEqual([301, '/studio/au-port/']);
    expect(ask('/studio/stra%C3%9Fe/?x=1')).toEqual([302, '/studio/au-port/?de=1']);
    expect(ask('/studio/e%CC%81te%CC%81/')).toEqual([301, '/studio/au-port/']);
    expect(ask('/studio/boutique/%C3%A9t%C3%A9/')).toBe('page');
    expect(ask('/studio/%C3%A9t%C3%A9/')).toBe('page');
    expect(ask('/Boutique/%C3%89t%C3%A9/')).toBe('page');
  });

  it('never shares a folder with another address, while every page’s own address keeps one when it moves', () => {
    // Each of these is one folder with another spelling to a disk that folds names.
    for (const at of ['/Blog/', '/blog/Old/', '/straße/', '/ſoap/', '/ﬁn/', APART, '/ı/', '/ΐ/old/', '/ΐ/', '/longfi~1/'])
      expect(isFolderAddress(at), at).toBe(false);
    for (const at of ['/blog/', '/été/', '/a b/', '/œuvre/', '/お知らせ/', '/ΐ/', '/οδος/', '/~sam/']) {
      expect(isFolderAddress(at), at).toBe(true);
      // Composed, and folded as the project's own disk check folds a name.
      expect(foldName(at).normalize('NFC'), at).toBe(at);
    }
    for (let cp = 0x21; cp < 0x2000; cp++) {
      const route = normalizeRoute(`/a${String.fromCodePoint(cp)}b/`);
      if (validateRoute(route)) continue;
      expect(isFolderAddress(route), route).toBe(true);
      expect(oldPageAddressProblem(route), route).toBeNull();
    }
  });

  it('gives way to a file of the author’s own only at that spelling', () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-old-spelling-'));
    try {
      mkdirSync(join(dir, 'Boutique'));
      writeFileSync(join(dir, 'Boutique/index.html'), 'page');
      writeFileSync(join(dir, 'Agenda.html'), 'page');
      writeFileSync(join(dir, 'Plan'), 'page');
      expect(fileAtAddress([dir], '/Plan/')).toBe(join(dir, 'Plan'));
      expect(fileAtAddress([dir], '/plan~1/')).toBeNull();
      expect(fileAtAddress([dir], '/Boutique/')).toBe(join(dir, 'Boutique/index.html'));
      expect(fileAtAddress([dir], '/Agenda/')).toBe(join(dir, 'Agenda.html'));
      expect(fileAtAddress([dir], '/boutiquE/')).toBeNull();
      expect(fileAtAddress([dir], '/Contact/')).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is kept back with the draft it leads to, whatever page is there at another spelling', () => {
    const state = run(
      site(),
      { type: 'page.create', pageId: 'pg_draft0001', title: 'Programme', route: '/programme/', draft: true },
      { type: 'page.create', pageId: 'pg_draft0002', title: 'Agenda', route: '/agenda/', draft: true },
      { type: 'redirect.add', from: APART, pageId: 'pg_draft0001' }
    );
    // A rule at a draft's address in other capitals has no page there: nothing of the website's answers at the draft's.
    const ruled = withRedirects(state, [...state.site.redirects!, { from: '/Agenda/', custom: true, to: '/au-port/' }]);
    const held = withheldRoutes(ruled, publishedState(ruled));
    expect(held).toContainEqual({ route: '/agenda/', draft: 'Agenda' });
    expect(held).toContainEqual({ route: APART, draft: 'Programme' });
    const dir = mkdtempSync(join(tmpdir(), 'so-old-withheld-'));
    try {
      mkdirSync(join(dir, 'static/été'), { recursive: true });
      writeFileSync(join(dir, 'static/été/index.html'), 'page');
      writeFileSync(join(dir, 'static/été/index.html.md'), 'page');
      expect(withheldStaticFiles(dir, state)).toEqual([]);
      rmSync(join(dir, 'static/été'), { recursive: true });
      mkdirSync(join(dir, 'static', APART), { recursive: true });
      writeFileSync(join(dir, 'static', APART, 'index.html'), 'page');
      expect(withheldStaticFiles(dir, state)).toEqual([{ file: `static${APART}index.html`, route: APART, draft: 'Programme' }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is refused at an address that is taken in other capitals, saying so', () => {
    const state = run(site(), { type: 'redirect.add', from: '/Agenda/', pageId: 'pg_port00001' });
    expect(refusal(state, { type: 'redirect.add', from: '/Au-Port/', to: '/contact/' })).toBe(
      '/au-port/ is the address of the page “Au port”. Some hosts read /Au-Port/ and /au-port/ as one address, so the website can’t keep both. Move the page first, or choose another address.'
    );
    expect(refusal(state, { type: 'redirect.add', from: '/agenda/', to: '/contact/' })).toBe(
      '/Agenda/ already sends visitors on. Some hosts read /agenda/ and /Agenda/ as one address, so the website can’t keep both. Change where it goes instead.'
    );
    // Taken as it is spelled, it says only that.
    expect(refusal(state, { type: 'redirect.add', from: '/au-port/', to: '/contact/' })).toBe(
      '/au-port/ is the address of the page “Au port”. Move the page first, or choose another address.'
    );
  });
});

describe('an old address the website can’t hold', () => {
  it('is refused before it is saved, naming what can’t be in it', () => {
    const add = (from: string) => refusal(site(), { type: 'redirect.add', from, pageId: 'pg_port00001' });
    for (const from of ['/menu!/', '/a*b/', '/prix (2019)/', '/l’été/', '/a:b/', '/a%00b/', '/v2.0/'])
      expect(add(from), from).toMatch(
        /can’t be part of an old address: use only letters, numbers, spaces, hyphens, underscores and tildes/
      );
    for (const from of ['/%E9t%E9/', '/100%25/']) expect(add(from), from).toMatch(/the website can’t read the “%” in it/);
    for (const from of ['/ /a/', '/a%20/', '/a/%20b/']) expect(add(from), from).toMatch(/it starts or ends with a space/);
    for (const from of ['/a//b/', '/a//', '/a//b.pdf']) expect(add(from), from).toMatch(/empty part/);
    expect(add('/old.html/')).toMatch(/^\/old.html\/: "old.html" can’t be part of a page’s old address, .* leave out the “\/” after it/);
    // Only a host's rule sends on one with capitals, and a rule can be only so long. One with a page can be longer.
    const long = `/${Array(4).fill('界'.repeat(39)).join('/')}/`;
    expect(add(long.replace('界', 'A'))).toMatch(/too long: a host’s redirect rules can leave out one this long/);
    expect(froms(run(site(), { type: 'redirect.add', from: long, pageId: 'pg_port00001' }))).toEqual([long]);
    expect(add('/été%2Fport/')).toMatch(/cannot hold a backslash, or a “\/” written as an escape/);
    expect(add('/COM1/')).toMatch(/Windows keeps the name for a device/);
    for (const from of ['/api/été/', '/API/', '/_app/', '/Index/', '/404/'])
      expect(add(from), from).toMatch(/kept for the website’s own files/);
    expect(add(`/${'é'.repeat(61)}/`)).toMatch(/at most 60 characters/);
    expect(add('/a/b/c/d/e/f/g/h/')).toMatch(/at most 7 levels/);
    expect(normalizeOldAddress('/')).toBe('/');
    expect(add('//')).toMatch(/starting with "\/"/);
  });

  it('is an error in Project health when a hand-edited project has one', () => {
    const found = validateState(
      withRedirects(site(), [
        { from: '/a*b/', to: '/au-port/' },
        { from: '/Vieille page/', to: '/au-port/' }
      ])
    );
    expect(found.filter((d) => /old address/i.test(d.message)).map((d) => [d.code, d.severity, d.message])).toEqual([
      [
        'ROUTE_INVALID',
        'error',
        'Old address /a*b/: "a*b" can’t be part of an old address: use only letters, numbers, spaces, hyphens, underscores and tildes.'
      ]
    ]);
  });
});

describe('where a redirect goes, beside old addresses', () => {
  it('is an address of this website, unless it names an old one no page could have', () => {
    const base = site();
    // A page's, however it is typed, whether the page is there yet or not.
    const s = run(
      base,
      { type: 'redirect.add', from: '/a/', to: '/Café Du Port' },
      { type: 'redirect.add', from: '/b/', to: '/Été' },
      { type: 'redirect.add', from: '/été/', pageId: 'pg_port00001' },
      { type: 'redirect.add', from: '/c/', to: '/%C3%A9t%C3%A9?ref=c' }
    );
    expect(s.site.redirects!.map((r) => r.to)).toEqual(['/cafe-du-port/', '/ete/', undefined, '/été/?ref=c']);
    expect(traceRedirect(s, '/c/')).toMatchObject({ hops: [{ from: '/c/' }, { from: '/été/' }], landing: '/au-port/?ref=c' });
    expect(refusal(s, { type: 'redirect.update', from: '/été/', to: '/c/' })).toMatch(/loop|round/);
    expect(refusal(s, { type: 'redirect.add', from: '/île/', to: '/île' })).toMatch(/cannot send visitors to itself/);
  });

  it('goes on through an old address with underscores or capitals, at that spelling alone', () => {
    const s = run(
      site(),
      { type: 'redirect.add', from: '/old_menu/', pageId: 'pg_port00001' },
      { type: 'redirect.add', from: '/Carte/', pageId: 'pg_port00001' },
      { type: 'redirect.add', from: '/a/', to: '/old_menu' },
      { type: 'redirect.add', from: '/b/', to: '/Carte/' },
      { type: 'redirect.add', from: '/c/', to: '/carte/' }
    );
    expect(s.site.redirects!.map((r) => r.to)).toEqual([undefined, undefined, '/old_menu/', '/Carte/', '/carte/']);
    for (const from of ['/a/', '/b/']) expect(traceRedirect(s, from)?.landing, from).toBe('/au-port/');
    expect(resolveRedirects(s).problems.filter((p) => p.kind !== 'chain')).toEqual([{ kind: 'missing', from: '/c/', to: '/carte/' }]);
    expect(refusal(s, { type: 'redirect.add', from: '/d/', to: '/no_menu/' })).toMatch(/can’t be part of an address/);
  });

  it('stays the old address it was once that one is gone, whatever else changes about the redirect', () => {
    let s = run(
      site(),
      { type: 'page.create', pageId: 'pg_ete000001', title: 'Été', route: '/ete/' },
      { type: 'redirect.add', from: '/été/', pageId: 'pg_port00001' },
      { type: 'redirect.add', from: '/start/', to: '/été/' },
      { type: 'redirect.remove', from: '/été/' }
    );
    const missing = [{ kind: 'missing', from: '/start/', to: '/été/' }];
    expect(resolveRedirects(s).problems).toEqual(missing);
    expect(
      validateState(s)
        .filter((d) => d.code.startsWith('REDIRECT_'))
        .map((d) => [d.code, d.severity])
    ).toEqual([['REDIRECT_PATH_MISSING', 'warning']]);
    // Its type alone changed: the form sends where it goes back as it was.
    s = run(s, { type: 'redirect.update', from: '/start/', to: '/été/', temporary: true });
    expect(s.site.redirects).toEqual([{ from: '/start/', custom: true, to: '/été/', temporary: true }]);
    expect(resolveRedirects(s).problems).toEqual(missing);
    // Another redirect to those words is to the page they spell here, and an old address in other capitals is not it.
    s = run(s, { type: 'redirect.add', from: '/b/', to: '/été/' }, { type: 'redirect.add', from: '/Été/', pageId: 'pg_port00001' });
    expect(s.site.redirects![1]).toEqual({ from: '/b/', custom: true, to: '/ete/' });
    expect(resolveRedirects(s).problems).toEqual(missing);
    expect(resolveRedirects(s).live.map((r) => r.from)).toEqual(['/b/', '/Été/']);
  });
});

describe('an import of old addresses', () => {
  it('keeps each line’s as pasted, and goes on through one whichever line comes first', () => {
    const s = site();
    const plan = planRedirectImport(
      s,
      parseRedirectImport(
        'https://old.example.com/start/ /%C3%A9t%C3%A9/\n/été/ /Boulangerie%20maison/\n/boulangerie%20maison/ /au-port/\n/a*b/ /au-port/\n/Plan/ /au-port/ 302'
      )
    );
    expect(plan.rows.map((r) => [r.line, r.from ?? 'left out', r.note])).toEqual([
      [1, '/start/', 'The site has nothing at /boulangerie-maison/ yet, so the website leaves this out until something is there.'],
      [2, '/été/', 'The site has nothing at /boulangerie-maison/ yet, so the website leaves this out until something is there.'],
      [3, '/boulangerie maison/', undefined],
      [4, 'left out', undefined],
      [5, '/Plan/', undefined]
    ]);
    expect(plan.rows[3].problem).toBe(
      '/a*b/: "a*b" can’t be part of an old address: use only letters, numbers, spaces, hyphens, underscores and tildes.'
    );
    // An old address in other capitals is another one (line 2 asks for "/Boulangerie maison/").
    // What it checked is what is saved: the operations, in their own order, against the project itself.
    const after = run(s, ...plan.ops);
    expect(after.site.redirects).toContainEqual({ from: '/start/', custom: true, to: '/été/' });
    const chain = planRedirectImport(
      s,
      parseRedirectImport('/start/ /été/\n/été/ /boulangerie%20maison/\n/boulangerie%20maison/ /au-port/')
    );
    expect(chain.rows.map((r) => [r.line, r.note])).toEqual([
      [1, undefined],
      [2, undefined],
      [3, undefined]
    ]);
    expect(traceRedirect(run(s, ...chain.ops), '/start/')).toMatchObject({ landing: '/au-port/', hops: [{}, {}, {}] });
  });

  /** Each line's old address, or why it is left out, with the project the operations make. */
  const imported = (text: string, s = site()) => {
    const plan = planRedirectImport(s, parseRedirectImport(text));
    return { rows: plan.rows.map((r) => r.from ?? r.problem), redirects: run(s, ...plan.ops).site.redirects };
  };

  it('gives an address to the first line that can have it, whichever line goes on through it', () => {
    const first = imported('/start/ /été/\n/Été/ /contact/\n/été/ /au-port/');
    expect(first.rows).toEqual(['/start/', '/Été/', expect.stringMatching(/^\/Été\/ already sends visitors on/)]);
    expect(first.redirects!.map((r) => [r.from, r.to])).toContainEqual(['/start/', '/ete/']);
    // The first can't be added, so the next has it, and the line before them both goes on through it.
    const next = imported('/start/ /été/\n/été/ /a*b/\n/été/ /au-port/');
    expect(next.rows).toEqual(['/start/', expect.stringMatching(/can’t be part of an address/), '/été/']);
    expect(next.redirects!.map((r) => [r.from, r.to ?? r.pageId])).toEqual([
      ['/été/', 'pg_port00001'],
      ['/start/', '/été/']
    ]);
    // A line held up by one that waits for it never lets a later one take its address.
    const held = imported('/Été/ /île/\n/île/ /été/\n/été/ /au-port/');
    expect(held.rows).toEqual(['/Été/', '/île/', expect.stringMatching(/^\/Été\/ already sends visitors on/)]);
  });

  it('says which line closes a loop, however long, rather than sending it somewhere else', () => {
    const loop = /^Sending (\S+) there would make a loop of old addresses (\(.+\) )?that never arrives anywhere/;
    expect(imported('/été/ /île/\n/île/ /été/').rows).toEqual(['/été/', expect.stringMatching(loop)]);
    expect(imported('/été/ /île/\n/île/ /œuvre/\n/œuvre/ /été/').rows).toEqual(['/été/', '/île/', expect.stringMatching(loop)]);
    expect(imported('/été/ /île/\n/œuvre/ /été/\n/île/ /œuvre/').rows).toEqual(['/été/', expect.stringMatching(loop), '/île/']);
    // One a second line for an address closes, as the first can't be added.
    expect(imported('/été/ /île/\n/île/ /œuvre/#\n/œuvre/ /été/\n/île/ /œuvre/').rows).toEqual([
      '/été/',
      expect.stringMatching(/section/),
      expect.stringMatching(loop),
      '/île/'
    ]);
    // One through an address a page could have, which capitals do not tell apart.
    expect(imported('/été/ /ANCIEN/\n/ancien/ /été/').rows).toEqual(['/été/', expect.stringMatching(loop)]);
    const other = imported('/été/ /ANCIEN/\n/ancien/ /été/\n/ANCIEN/ /au-port/');
    expect(other.rows).toEqual(['/été/', expect.stringMatching(loop), '/ANCIEN/']);
    expect(other.redirects![1]).toEqual({ from: '/été/', custom: true, to: '/ANCIEN/' });
    expect(imported('/été/ /été/').rows).toEqual([expect.stringMatching(/cannot send visitors to itself/)]);
    // No loop: the line that would close it can't be added, as the address is kept already, or is a page's.
    const kept = run(site(), { type: 'redirect.add', from: '/été/', pageId: 'pg_port00001' });
    const on = imported('/été/ /île/\n/île/ /été/', kept);
    expect(on.rows).toEqual([expect.stringMatching(/^\/été\/ already sends visitors on/), '/île/']);
    expect(on.redirects![1]).toEqual({ from: '/île/', custom: true, to: '/été/' });
    // Nor when a line on the way can't be added, wherever it is: the others can.
    for (const suffix of ['#', '?']) {
      expect(imported(`/été/ /île/${suffix}\n/île/ /été/`).rows).toEqual([expect.stringMatching(/section|query/), '/île/']);
      const refused = expect.stringMatching(/section|query/);
      expect(imported(`/été/ /île/\n/île/ /œuvre/${suffix}\n/œuvre/ /été/`).rows).toEqual(['/été/', refused, '/œuvre/']);
    }
    // Nor when one goes on to the next in other capitals, which is another address.
    expect(imported('/été/ /île/\n/Île/ /été/').rows).toEqual(['/été/', '/Île/']);
    // A line refused for its own reason says that one.
    expect(imported('/été/ /île/\n/île/ /au-port/\n/île/ /été/').rows[2]).toMatch(/^\/île\/ already sends visitors on/);
    const taken = imported('/Au-Port/ /île/\n/île/ /Au-Port/');
    expect(taken.rows).toEqual([expect.stringMatching(/^\/au-port\/ is the address of the page/), '/île/']);
    expect(taken.redirects).toEqual([{ from: '/île/', custom: true, pageId: 'pg_port00001' }]);
  });

  it('sends every line where it says, for any three lines of a few addresses', () => {
    const s = site();
    const lines = ['/été/', '/île/', '/Île/', '/ancien/', '/ANCIEN/'].flatMap((from) =>
      ['/été/', '/île/', '/ANCIEN/', '/île/#'].map((to) => ({ from, to, text: `${from} ${to}` }))
    );
    const wrong: string[] = [];
    for (const a of lines)
      for (const b of lines)
        for (const c of lines) {
          const paste = [a, b, c];
          const plan = planRedirectImport(s, parseRedirectImport(paste.map((l) => l.text).join('\n')));
          const kept = new Map(plan.ops.map((op) => [op.from, op.to ?? s.pages[op.pageId!].route]));
          const added = paste.filter((_, i) => plan.rows[i].from !== undefined);
          // Exactly the old address it names when that is kept, else the page those words spell here.
          const ends = (to: string) => (kept.has(to) ? to : normalizeRoute(to));
          // Another line has its address: the one before it, as the first that can be added does.
          const taken = (i: number) =>
            paste.some((l, j) => j < i && plan.rows[j].from !== undefined && l.from.toLowerCase() === paste[i].from.toLowerCase());
          const right = paste.every(({ from, to }, i) => {
            const { problem } = plan.rows[i];
            if (problem === undefined) return kept.get(from) === ends(to);
            if (to.endsWith('#')) return true;
            if (from === to || from === normalizeRoute(to)) return problem.includes('to itself') || taken(i);
            if (!problem.includes('would make a loop')) return taken(i);
            // A loop it says is one: the lines added lead from where this one goes back to it.
            let on: string | undefined = to;
            for (let n = 0; n < 3 && on !== undefined && on !== from && normalizeRoute(on) !== from; n++) {
              const at = ends(on);
              on = added.find((l) => l.from === at)?.to;
            }
            return on !== undefined && (on === from || normalizeRoute(on) === from);
          });
          if (!right) wrong.push(paste.map((l) => l.text).join(', '));
        }
    expect(wrong).toEqual([]);
  });

  it('puts a long run of lines, each on from the next, in order', () => {
    const name = (i: number) => `/é${i}/`;
    const long = Array.from({ length: 900 }, (_, i) => `${name(i)} ${i === 899 ? '/au-port/' : name(i + 1)}`).join('\n');
    const { redirects } = imported(long);
    expect(redirects).toHaveLength(900);
    expect(redirects![0]).toMatchObject({ from: name(899) });
    expect(redirects![899]).toMatchObject({ from: name(0), to: name(1) });
  });
});

describe('a build stopped by a redirect to a missing section', () => {
  it('names the redirect whose address has a space in it', () => {
    const s = withRedirects(site(), [{ from: '/boulangerie maison/', to: '/au-port/#equipe' }]);
    const failure = redirectSectionFailure(s, [
      'The following pages contain links to `/au-port/#equipe`, but no element with `id="equipe"` exists on `/au-port/` - see the `handleMissingId` option:\n  - /boulangerie maison/'
    ]);
    expect(failure?.message).toContain(
      'The production build failed because the redirect from /boulangerie maison/ sends visitors to #equipe'
    );
  });
});

describe('two spellings of one accented address (#6120)', () => {
  /** "é" as one letter, and as an "e" with its accent typed apart: one folder to macOS. */
  const COMPOSED = '/café/';
  const APART_CAFE = '/café/';
  const SOME_HOSTS = (typed: string, kept: string) =>
    `${kept} already sends visitors on. Some hosts read ${typed} and ${kept} as one address, so the website can’t keep both. Change where it goes instead.`;

  it('lets only the first be kept, however the other is spelled, one change at a time or in one batch', () => {
    for (const [first, second] of [
      [COMPOSED, APART_CAFE],
      [APART_CAFE, COMPOSED]
    ]) {
      const kept = run(site(), { type: 'redirect.add', from: first, pageId: 'pg_port00001' });
      expect(refusal(kept, { type: 'redirect.add', from: second, pageId: 'pg_cafe00001' })).toBe(SOME_HOSTS(second, first));
      // One saved before, and so looked up without the batch's own index of addresses.
      const saved = withRedirects(site(), [{ from: first, custom: true, pageId: 'pg_port00001' }]);
      expect(refusal(saved, { type: 'redirect.add', from: second, to: '/contact/' })).toBe(SOME_HOSTS(second, first));
      expect(
        refusal(
          site(),
          { type: 'redirect.add', from: first, pageId: 'pg_port00001' },
          { type: 'redirect.add', from: second, pageId: 'pg_cafe00001' }
        )
      ).toBe(`Operation 2 (redirect.add): ${SOME_HOSTS(second, first)}`);
    }
    // In other capitals as well.
    expect(
      refusal(run(site(), { type: 'redirect.add', from: COMPOSED, pageId: 'pg_port00001' }), {
        type: 'redirect.add',
        from: '/CAFÉ/',
        to: '/contact/'
      })
    ).toBe(SOME_HOSTS('/CAFÉ/', COMPOSED));
  });

  it('is refused at a page’s address spelled with its accents apart', () => {
    const s = run(site(), { type: 'page.create', pageId: 'pg_guide0001', title: 'Guide', route: '/ガイド/' });
    expect(refusal(s, { type: 'redirect.add', from: '/ガイド/', to: '/contact/' })).toBe(
      '/ガイド/ is the address of the page “Guide”. Some hosts read /ガイド/ and /ガイド/ as one address, so the website can’t keep both. Move the page first, or choose another address.'
    );
  });

  it('gives the second line of an import the reason, and keeps the first as it was pasted', () => {
    for (const [lines, kept, refused, rule] of [
      ['/caf%C3%A9/ /au-port/ 301\n/cafe%CC%81/ /cafe-du-port/ 301', COMPOSED, APART_CAFE, '/caf%C3%A9/ /au-port/ 301'],
      ['/cafe%CC%81/ /au-port/ 301\n/caf%C3%A9/ /cafe-du-port/ 301', APART_CAFE, COMPOSED, '/cafe%CC%81/ /au-port/ 301']
    ]) {
      const plan = planRedirectImport(site(), parseRedirectImport(lines));
      expect(plan.rows.map((r) => r.from ?? r.problem)).toEqual([kept, SOME_HOSTS(refused, kept)]);
      expect(plan.ops).toHaveLength(1);
      const state = run(site(), ...plan.ops);
      expect(state.site.redirects).toEqual([{ from: kept, custom: true, pageId: 'pg_port00001' }]);
      expect(rules(generateHostRedirects(state)!)).toContain(rule);
    }
  });

  it('is not taken by Test an address for the one the site keeps', () => {
    const s = run(site(), { type: 'redirect.add', from: COMPOSED, pageId: 'pg_port00001' });
    expect(traceRedirect(s, '/caf%C3%A9/')?.landing).toBe('/au-port/');
    expect(traceRedirect(s, '/cafe%CC%81/')).toMatchObject({ hops: [], end: { kind: 'none', otherwise: COMPOSED } });
    expect(traceRedirect(s, APART)).toMatchObject({ hops: [], end: { kind: 'none' } });
    expect(traceRedirect(s, APART)?.end).not.toHaveProperty('otherwise');
    // One kept with its accent typed apart is found at that spelling alone.
    const apart = run(site(), { type: 'redirect.add', from: APART_CAFE, pageId: 'pg_port00001' });
    expect(traceRedirect(apart, '/cafe%CC%81/')?.landing).toBe('/au-port/');
    expect(traceRedirect(apart, '/caf%C3%A9/')).toMatchObject({ hops: [], end: { kind: 'none', otherwise: APART_CAFE } });
  });

  it('keeps a page moved along out of an old address spelled with its accents apart', () => {
    const s = run(
      site(),
      { type: 'page.create', pageId: 'pg_drafts001', title: 'Drafts', route: '/drafts/' },
      { type: 'page.create', pageId: 'pg_guide0001', title: 'Guide', route: '/drafts/\u30ac\u30a4\u30c9/' },
      { type: 'redirect.add', from: '/news/\u30ab\u3099\u30a4\u30c9/', to: '/contact/' }
    );
    expect(refusal(s, { type: 'page.update', pageId: 'pg_drafts001', route: '/news/' })).toMatch(
      /would move “Guide” to \/news\/\u30ac\u30a4\u30c9\/, an old address kept working for visitors going to \/contact\//
    );
  });

  it('is an error in Project health when a hand-edited project keeps both, and the website keeps the first', () => {
    const s = withRedirects(site(), [
      { from: COMPOSED, custom: true, pageId: 'pg_port00001' },
      { from: APART_CAFE, custom: true, pageId: 'pg_cafe00001' }
    ]);
    expect(validateState(s).filter((d) => d.code === 'ROUTE_DUPLICATE')).toEqual([
      expect.objectContaining({
        severity: 'error',
        message: `The old address ${COMPOSED} and the old address ${APART_CAFE} share an address: some hosts read ${COMPOSED} and ${APART_CAFE} as one.`
      })
    ]);
    expect(resolveRedirects(s).live.map((r) => [r.from, r.to])).toEqual([[COMPOSED, '/au-port/']]);
  });
});
