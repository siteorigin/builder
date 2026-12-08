/**
 * Issue 2956: a site with a server sends the baseline security headers, and noindex while it is hidden from search
 * engines, as a static site's host rules give them: from its server hook for every answer the server makes, and from
 * a `_headers` at the project's top (which adapter-cloudflare and adapter-netlify read) for the files the host serves.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, generateSiteHandle } from '@generator/index';
import { BASELINE_SECURITY_HEADERS, HOST_HEADERS_FILE, SERVER_HEADERS_FILE, yieldsToOwnFile } from '@generator/host-redirects';
import { isGeneratedPath } from '../../src/main/sources/standalone';
import { SNAPSHOT_ROOT_FILES } from '../../src/main/project/snapshot-inventory';
import { maintenanceHeaders, nodeMaintenanceModule } from '../../src/main/maintenance';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const site = () => createStarterState('business', 'Riverside Studio', false);
const withServer = (s: ProjectState) => run(s, { type: 'site.update', deployTarget: 'node' });
const hide = (s: ProjectState) => run(s, { type: 'site.update', noindex: true });

/** The starter with About duplicated as "À propos", in French: its server hook carries the site's languages. */
function bilingual(): ProjectState {
  const s = site();
  const en = Object.values(s.pages).find((p) => p.title === 'About')!.id;
  const res = applyOperations(s, [{ type: 'page.duplicate', pageId: en, title: 'À propos' }]);
  const fr = (res.results[0] as { pageId: string }).pageId;
  return run(res.state, { type: 'page.update', pageId: fr, route: '/fr/a-propos/', language: 'fr', linkTranslationTo: en });
}

type Handle = (input: { event: unknown; resolve: (event: unknown, opts?: unknown) => Promise<Response> }) => Response | Promise<Response>;

/** The site's server hook, run as SvelteKit runs it: `answer` is what the rest of SvelteKit answers with. */
function handleOf(s: ProjectState, env: { building?: boolean; dev?: boolean } = {}) {
  const code = generateSiteHandle(s)
    .replace(/^import .*$/gm, '')
    .replace('export function siteoriginHandle', 'function siteoriginHandle');
  // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
  const handle = new Function('building', 'dev', 'publishNotFound', `${code}\nreturn siteoriginHandle;`)(
    !!env.building,
    !!env.dev,
    (html: string) => html
  ) as Handle;
  return async (answer: () => Response | Promise<Response>, path = '/', routeId: string | null = '/') =>
    handle({
      event: { url: new URL(path, 'https://example.com'), request: { method: 'GET', headers: new Headers() }, route: { id: routeId } },
      resolve: async () => answer()
    });
}

const page = () => new Response('<!doctype html><p>Hello</p>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
const baseline = (res: Response) => BASELINE_SECURITY_HEADERS.map(([name]) => [name, res.headers.get(name)]);
const EXPECTED = BASELINE_SECURITY_HEADERS.map(([name, value]) => [name, value]);

describe('the server hook of a site with a server', () => {
  it('adds the baseline headers to every answer, and noindex only while the site is hidden', async () => {
    for (const s of [site(), bilingual()]) {
      const res = await handleOf(s)(page);
      expect(baseline(res)).toEqual(EXPECTED);
      expect(res.headers.get('x-robots-tag')).toBeNull();
      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(await res.text()).toBe('<!doctype html><p>Hello</p>');
      const hidden = await handleOf(hide(s))(page);
      expect(baseline(hidden)).toEqual(EXPECTED);
      expect(hidden.headers.get('x-robots-tag')).toBe('noindex');
    }
  });

  it('adds them to a page in another language than the site’s, whose <html lang> it rewrites', async () => {
    const s = hide(bilingual());
    const code = generateSiteHandle(s);
    const languages = JSON.parse(code.match(/const LANGUAGES = (\{[^]*?\});/)![1]) as Record<string, string>;
    const [route] = Object.entries(languages).find(([, lang]) => lang === 'fr')!;
    const res = await handleOf(s)(page, `${route}/`, route);
    expect(baseline(res)).toEqual(EXPECTED);
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
  });

  it('keeps a header a page or endpoint sets itself, whatever the case of its name', async () => {
    const own = () =>
      new Response('{}', { headers: { 'x-frame-options': 'DENY', 'REFERRER-POLICY': 'no-referrer', 'x-robots-tag': 'all' } });
    const res = await handleOf(hide(site()))(own);
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('X-Robots-Tag')).toBe('all');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('copies an answer whose headers cannot change, keeping its status, body and redirect', async () => {
    const moved = await handleOf(site())(() => Response.redirect('https://example.com/elsewhere/', 302));
    expect([moved.status, moved.headers.get('location')]).toEqual([302, 'https://example.com/elsewhere/']);
    expect(baseline(moved)).toEqual(EXPECTED);
    const fetched = await handleOf(site())(() => fetch('data:text/plain,fetched%20body'));
    expect(fetched.status).toBe(200);
    expect(baseline(fetched)).toEqual(EXPECTED);
    expect(await fetched.text()).toBe('fetched body');
  });

  it('adds them to a file’s old address it sends on itself', async () => {
    const s = run(site(), { type: 'redirect.add', from: '/brochure.pdf', to: '/contact/' });
    const res = await handleOf(s)(
      () => {
        throw new Error('The redirect is answered before SvelteKit.');
      },
      '/brochure.pdf',
      null
    );
    expect([res.status, res.headers.get('location')]).toEqual([301, '/contact/']);
    expect(baseline(res)).toEqual(EXPECTED);
  });

  it('adds nothing while the site is built or on the development server', async () => {
    for (const env of [{ building: true }, { dev: true }]) {
      const res = await handleOf(hide(site()), env)(page);
      expect(
        baseline(res).every(([, value]) => value === null),
        JSON.stringify(env)
      ).toBe(true);
      expect(res.headers.get('x-robots-tag')).toBeNull();
    }
  });
});

describe('the _headers of a site with a server', () => {
  it('is written at the project’s top for a site with a server, and never in static/', () => {
    const files = generateProject(withServer(site()), { instrument: false });
    expect(files.has(HOST_HEADERS_FILE)).toBe(false);
    expect(files.get(SERVER_HEADERS_FILE)).toBe(
      [
        '# Baseline browser security and privacy headers for every file the host serves.',
        "# Written for Cloudflare Workers and Netlify by SiteOrigin Builder; the site's server hook sends the same with every page it makes.",
        '/*',
        ...BASELINE_SECURITY_HEADERS.map(([name, value]) => `  ${name}: ${value}`)
      ].join('\n') + '\n'
    );
    // A static site keeps its own in static/, and none at the top.
    const statics = generateProject(site(), { instrument: false });
    expect(statics.has(SERVER_HEADERS_FILE)).toBe(false);
    expect(statics.get(HOST_HEADERS_FILE)).toContain('X-Frame-Options: SAMEORIGIN');
  });

  it('covers the site’s sub-path, and hides the site from search engines while it is hidden', () => {
    const s = run(withServer(site()), { type: 'site.update', baseUrl: 'https://example.com/studio' });
    const text = generateProject(hide(s), { instrument: false }).get(SERVER_HEADERS_FILE)!;
    // One rule, for every file under the sub-path, noindex among its headers.
    expect(text.split('\n').filter((line) => line && !line.startsWith('#'))).toEqual([
      '/studio/*',
      ...BASELINE_SECURITY_HEADERS.map(([name, value]) => `  ${name}: ${value}`),
      '  X-Robots-Tag: noindex'
    ]);
    expect(generateProject(s, { instrument: false }).get(SERVER_HEADERS_FILE)).not.toContain('X-Robots-Tag');
  });

  it('gives way to a file of the author’s own, is one a standalone sync may write, and is held in a saved version', () => {
    expect(yieldsToOwnFile(SERVER_HEADERS_FILE)).toBe(true);
    expect(isGeneratedPath(SERVER_HEADERS_FILE)).toBe(true);
    expect(SNAPSHOT_ROOT_FILES).toContain(SERVER_HEADERS_FILE);
  });
});

describe('the Maintenance answer', () => {
  it('says noindex only while the holding page is hidden from search engines', () => {
    expect(maintenanceHeaders(true)).toMatchObject({ 'x-robots-tag': 'noindex', ...Object.fromEntries(BASELINE_SECURITY_HEADERS) });
    expect(maintenanceHeaders(false)).not.toHaveProperty('x-robots-tag');
    expect(nodeMaintenanceModule('<p>Back soon</p>', [], true)).toContain('"x-robots-tag":"noindex"');
    expect(nodeMaintenanceModule('<p>Back soon</p>', [])).not.toContain('x-robots-tag');
  });
});
