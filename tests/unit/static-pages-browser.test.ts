/**
 * Pages served as plain HTML (#1754): a page that asks for it, and shows nothing that needs scripts, has a route module
 * saying `csr = false` in the website and `csr = true` in the editor's preview, and its head carries no script; any page
 * with something that needs scripts keeps them, and its author's preference, with the first reason. Cached generation
 * gives the same files as a full run at every step.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import type { ComponentDefinition, ElementNode, InstanceNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { GenerationCache } from '@generator/cache';
import { SCRIPTS_CLASS, generateProject, pageFile } from '@generator/index';
import { defFile } from '@shared/component-paths';
import {
  HEADER_MENU_SCRIPT,
  HYDRATED_PAGE_JS,
  STATIC_HTML_DATA,
  STATIC_PAGE_JS,
  staticPageJs,
  staticHeaderPageIds,
  staticHtmlReason,
  staticHtmlVerdict,
  staticPageIds,
  staticPageModule
} from '@generator/static-pages';
import { sha256Hex } from '@shared/sha256';
import { withoutCodeMarkers } from '../../src/main/codecheck';
import { ownRouteFiles } from '../../src/main/project/page-module';
import { settlePageModules } from '../../src/main/export';
import { ProjectSession } from '../../src/main/project/session';
import { projectDesign } from './fixtures/packs';
import { LOCKED_RELEASES } from '../../scripts/packs/locked-releases';
import { PAGE_TRANSITION_JS, STATIC_PAGE_FADE_TYPE, STATIC_PAGE_TRANSITION_CSS } from '@generator/runtime-files';
import { appearCss, STATIC_APPEAR_SCRIPT } from '@generator/appear';
import { IDLE_STATE } from './helpers/app-state';

const LANDING = 'pg_landing';
const MARKER = `<script>document.documentElement.classList.add("${SCRIPTS_CLASS}");</script>`;
/** A script the browser runs: any but structured data. */
const EXECUTABLE = /<script(?![^>]*type="application\/ld\+json")[\s>]/;
const page = (id: string) => ({ kind: 'page' as const, id });
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

/** The business starter with a landing page: a centred hero, the shared footer, no header, asking for plain HTML. */
function landing(): ProjectState {
  let s = createStarterState('business', 'Plain Studio', false);
  // Isolate the landing page's preference from the starter's automatic pages.
  for (const id of s.site.pageOrder) s.pages[id].preferStaticHtml = false;
  s = run(s, { type: 'page.create', pageId: LANDING, title: 'Landing', route: '/landing/' });
  s = run(s, { type: 'node.insert', owner: page(LANDING), componentId: 'hero.centered', index: 0 } as EditOperation);
  return run(s, { type: 'page.update', pageId: LANDING, showHeader: false, preferStaticHtml: true });
}

/** The shared header's placement in a state. */
const headerNode = (s: ProjectState) => Object.values(s.site.shell!.header!.nodes).find((n) => n.kind === 'instance') as InstanceNode;

/** The state with the shared header's placement changed. */
function withHeader(s: ProjectState, change: (n: InstanceNode) => void): ProjectState {
  const header = structuredClone(s.site.shell!.header!);
  change(Object.values(header.nodes).find((n) => n.kind === 'instance') as InstanceNode);
  return { ...s, site: { ...s.site, shell: { ...s.site.shell, header } } };
}

/** The state with one more link in the shared header, shown under the link above it. */
const withSubmenu = (s: ProjectState) =>
  withHeader(
    s,
    (n) => (n.props.links = [...(n.props.links as unknown[]), { id: 'i9', label: 'Team', link: { type: 'none', target: '' }, sub: true }])
  );

const blocked = (s: ProjectState, pageId = LANDING) => {
  const v = staticHtmlVerdict(s, pageId);
  return v.static ? null : v;
};

/** Both kinds of generation through `cache`, each checked against a full run. */
function generated(state: ProjectState, cache: GenerationCache) {
  const out = { clean: new Map<string, string>(), dev: new Map<string, string>() };
  for (const [mode, opts] of [
    ['clean', {}],
    ['dev', { instrument: true }]
  ] as const) {
    const incremental = generateProject(state, opts, cache);
    expect([...incremental]).toEqual([...generateProject(state, opts)]);
    out[mode] = incremental;
  }
  return out;
}

const roots: string[] = [];
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

const GEN = '\0gen:';
/**
 * The head the website prerenders for a route, the layout's and the page's, without comments: its generated layout
 * around its page, compiled for the server, with the data the page's route module loads, as SvelteKit gives them.
 */
async function renderedHead(files: Map<string, string>, routeId: string, route: string): Promise<string> {
  const module = route.replace(/\+page\.svelte$/, '+page.js');
  const entry = `export { render } from 'svelte/server';\nexport { createRawSnippet } from 'svelte';\nexport { page } from '$app/state';\nexport { default as Layout } from ${JSON.stringify(GEN + 'src/routes/+layout.svelte')};\nexport { default as Page } from ${JSON.stringify(GEN + route)};\n${files.has(module) ? `export * as routeModule from ${JSON.stringify(GEN + module)};` : 'export const routeModule = {};'}`;
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ssr: { noExternal: true },
    plugins: [
      {
        name: 'generated-route',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths' || id === '$app/state' || id === '$app/navigation' || id === '$app/env') return `\0${id}`;
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (files.has(path)) return GEN + path;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === '\0$app/paths') return "export const resolve = (p) => p; export const asset = (p) => '/' + p; export const base = '';";
          if (id === '\0$app/state')
            return `export const page = { route: { id: ${JSON.stringify(routeId)} }, url: new URL('https://site.test${routeId}/'), data: {} }; ${IDLE_STATE}`;
          if (id === '\0$app/navigation')
            return 'export const afterNavigate = () => {}; export const onNavigate = () => {}; export const beforeNavigate = () => {}; export const snapshot = () => {};';
          if (id === '\0$app/env') return 'export const dev = false; export const building = true;';
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          if (path.endsWith('.css')) return { code: '', moduleType: 'js' };
          const source = files.get(path)!;
          if (!path.endsWith('.svelte')) return { code: source, moduleType: 'js' };
          return { code: compile(source, { filename: path, generate: 'server', runes: true, css: 'external' }).js.code, moduleType: 'js' };
        }
      }
    ],
    build: {
      write: false,
      ssr: true,
      minify: false,
      rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The route did not bundle');
  const dir = mkdtempSync(join(tmpdir(), 'so-static-route-'));
  roots.push(dir);
  const file = join(dir, 'route.mjs');
  writeFileSync(file, chunk.code);
  type Rendered = { head: string; body: string };
  const mod = (await import(pathToFileURL(file).href)) as {
    render: (c: unknown, o: { props: Record<string, unknown> }) => Rendered;
    createRawSnippet: (f: () => { render: () => string }) => unknown;
    page: { data: Record<string, unknown> };
    routeModule: { load?: () => Record<string, unknown> };
    Layout: unknown;
    Page: unknown;
  };
  mod.page.data = mod.routeModule.load?.() ?? {};
  const own = mod.render(mod.Page, { props: { data: mod.page.data } });
  const children = mod.createRawSnippet(() => ({ render: () => `<div>${own.body}</div>` }));
  const clean = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');
  return clean(mod.render(mod.Layout, { props: { children } }).head + own.head);
}

describe('a page that asks for plain HTML', () => {
  it.skipIf(!existsSync(chromium.executablePath()))(
    'leaves the first screen visible when the automatic page finishes parsing before its styles load',
    async () => {
      const browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
      try {
        for (const reducedMotion of ['no-preference', 'reduce'] as const) {
          const tab = await browser.newPage({ viewport: { width: 640, height: 480 }, reducedMotion });
          let release!: () => void;
          const ready = new Promise<void>((resolve) => (release = resolve));
          await tab.route('https://studio.test/**', async (route) => {
            if (route.request().url().endsWith('.css')) {
              await ready;
              return route.fulfill({ contentType: 'text/css', body: 'header { display: none; }' });
            }
            return route.fulfill({
              contentType: 'text/html',
              body: `<!doctype html><head>${STATIC_APPEAR_SCRIPT}<style>${appearCss()}</style><link rel="stylesheet" href="/page.css"></head>
                <body><header style="height: 700px"></header><h1 data-appear="lift">Visible</h1>
                <main style="height: 800px"></main><footer data-appear="lift">Below</footer></body>`
            });
          });
          await tab.goto('https://studio.test/', { waitUntil: 'domcontentloaded' });
          const states = () =>
            tab.evaluate("Array.from(document.querySelectorAll('[data-appear]'), el => el.getAttribute('data-appear-state'))");
          const early = await states();
          release();
          await tab.waitForLoadState('load');
          expect(early).toEqual([null, null]);
          expect(await states()).toEqual([null, reducedMotion === 'reduce' ? null : 'waiting']);
          await tab.locator('footer').scrollIntoViewIfNeeded();
          await expect.poll(states).toEqual([null, null]);
          await tab.close();
        }
      } finally {
        await browser.close();
      }
    },
    30_000
  );

  it('is served without scripts while it shows nothing that needs them, its editor preview running them as ever', async () => {
    const s = landing();
    const module = staticPageModule(s.pages[LANDING]);
    expect(module).toBe('src/routes/landing/+page.js');
    expect(staticPageIds(s)).toEqual([LANDING]);
    const clean = generateProject(s);
    const dev = generateProject(s, { instrument: true });
    expect(clean.get(module)).toBe(STATIC_PAGE_JS);
    expect(STATIC_PAGE_JS).toMatch(/^export const csr = false;$/m);
    expect(STATIC_PAGE_JS).toContain(`export const load = () => ({ ${STATIC_HTML_DATA}: true });`);
    // The editor's preview loads the same route module from its own copy, which runs the page's scripts.
    expect(dev.get(module)).toBe(HYDRATED_PAGE_JS);
    expect(HYDRATED_PAGE_JS).toMatch(/^export const csr = true;$/m);
    expect(HYDRATED_PAGE_JS).not.toContain(STATIC_HTML_DATA);
    // No other page has one, and none is written for the Home page that did not ask.
    expect([...clean.keys()].filter((p) => p.endsWith('/+page.js') && p !== module && !p.includes('404'))).toEqual([]);
    // No script in app.html: the mark that a page's scripts run is the layout's, left out where the route module says
    // the page is plain. The editor's preview marks every page.
    expect(clean.get('src/app.html')).not.toContain('<script');
    expect(clean.get('src/routes/+layout.svelte')).toContain(`<svelte:head>\n\t{#if !page.data?.${STATIC_HTML_DATA}}${MARKER}{/if}`);
    expect(dev.get('src/routes/+layout.svelte')).toContain(`<svelte:head>\n\t${MARKER}\n`);
    // As the website prerenders them: the landing page's head has no script the browser runs, Home's marks it first.
    const plain = await renderedHead(clean, '/landing', pageFile(s.pages[LANDING]));
    expect(plain).toContain('<title>');
    expect(plain).not.toMatch(EXECUTABLE);
    const home = await renderedHead(clean, '/', pageFile(s.pages[s.site.homePageId]));
    expect(home.trimStart().startsWith(MARKER)).toBe(true);
    // A route whose module the project's own files replace (no data saying it is plain) is marked again.
    const replaced = new Map(clean);
    replaced.set(module, 'export const csr = true;\n');
    expect((await renderedHead(replaced, '/landing', pageFile(s.pages[LANDING]))).trimStart().startsWith(MARKER)).toBe(true);
  }, 60_000);

  it('serves the Home page as plain HTML too, from the route module beside it', async () => {
    const s0 = createStarterState('business', 'Plain Home', false);
    const home = s0.site.homePageId;
    let s = run(s0, ...s0.pages[home].rootIds.map((nodeId): EditOperation => ({ type: 'node.remove', owner: page(home), nodeId })));
    s = run(s, { type: 'node.insert', owner: page(home), componentId: 'hero.split', index: 0 } as EditOperation, {
      type: 'page.update',
      pageId: home,
      showHeader: false,
      preferStaticHtml: true
    });
    expect(staticPageModule(s.pages[home])).toBe('src/routes/+page.js');
    const clean = generateProject(s);
    expect(clean.get('src/routes/+page.js')).toBe(STATIC_PAGE_JS);
    expect(generateProject(s, { instrument: true }).get('src/routes/+page.js')).toBe(HYDRATED_PAGE_JS);
    expect(await renderedHead(clean, '/', pageFile(s.pages[home]))).not.toMatch(EXECUTABLE);
  }, 60_000);

  it('is served without scripts with the site’s pages as the starters build them, the shared header and footer shown', async () => {
    const s0 = createStarterState('business', 'Plain Studio', false);
    const [home, about, contact] = s0.site.pageOrder;
    const s = run(s0, ...[home, about, contact].map((pageId): EditOperation => ({ type: 'page.update', pageId, preferStaticHtml: true })));
    expect(s.pages[about].showHeader).not.toBe(false);
    expect(blocked(s, about)).toBeNull();
    expect(blocked(s, contact)).toBeNull();
    // Home's gallery opens its images in the viewer.
    expect(blocked(s, home)).toMatchObject({ blocker: 'code', name: 'Gallery' });
    expect(staticPageIds(s)).toEqual([about, contact]);
    expect(staticHeaderPageIds(s)).toEqual([about, contact]);
    const clean = generateProject(s);
    expect(clean.get(staticPageModule(s.pages[about]))).toBe(staticPageJs(true, false));
    expect(clean.get(staticPageModule(s.pages[contact]))).toBe(staticPageJs(true, false));
    expect(clean.has(staticPageModule(s.pages[home]))).toBe(false);
    expect(generateProject(s, { instrument: true }).get(staticPageModule(s.pages[about]))).toBe(HYDRATED_PAGE_JS);
    // The one script is the header's menu dismissal (#1843).
    const head = await renderedHead(clean, '/about', pageFile(s.pages[about]));
    expect(head.split(HEADER_MENU_SCRIPT)).toHaveLength(2);
    expect(head.replace(HEADER_MENU_SCRIPT, '')).not.toMatch(EXECUTABLE);
  }, 60_000);

  it('closes the header’s phone menu with a script of its own where it shows the header, and carries none elsewhere', async () => {
    const cache = new GenerationCache();
    const hidden = landing();
    const module = staticPageModule(hidden.pages[LANDING]);
    const route = pageFile(hidden.pages[LANDING]);
    let files = generated(hidden, cache);
    expect(staticHeaderPageIds(hidden)).toEqual([]);
    expect(files.clean.get(module)).not.toContain('soStaticHeader');
    expect(await renderedHead(files.clean, '/landing', route)).not.toMatch(EXECUTABLE);

    // Shown, the page's head carries the dismissal, and only the page's: Home, which loads SvelteKit, has its own.
    const shown = run(hidden, { type: 'page.update', pageId: LANDING, showHeader: true });
    files = generated(shown, cache);
    expect(staticHeaderPageIds(shown)).toEqual([LANDING]);
    expect(files.clean.get(module)).toBe(staticPageJs(true, false));
    const layout = files.clean.get('src/routes/+layout.svelte')!;
    expect(layout).not.toContain('/landing');
    expect(layout).toContain('{#if import.meta.env.SSR && page.data?.soStaticHeader}{@html ');
    const head = await renderedHead(files.clean, '/landing', route);
    expect(head.split(HEADER_MENU_SCRIPT)).toHaveLength(2);
    expect(head.replace(HEADER_MENU_SCRIPT, '')).not.toMatch(EXECUTABLE);
    expect(await renderedHead(files.clean, '/', pageFile(shown.pages[shown.site.homePageId]))).not.toContain(HEADER_MENU_SCRIPT);
    // The editor's preview runs the header's own script.
    expect(files.dev.get('src/routes/+layout.svelte')).not.toContain('soStaticHeader');

    // A header with a submenu is plain HTML too, and its page carries the same dismissal (#2256).
    files = generated(withSubmenu(shown), cache);
    expect(staticHeaderPageIds(withSubmenu(shown))).toEqual([LANDING]);
    expect(files.clean.get(module)).toBe(staticPageJs(true, false));
    expect(files.clean.get(module)).toContain('soStaticHeader: true');
    // A notice on the sticky header keeps the page's scripts, so the page needs no dismissal of its own.
    const noticed = withHeader(shown, (n) => (n.props.notice = 'Closed for the holidays.'));
    files = generated(noticed, cache);
    expect(staticHeaderPageIds(noticed)).toEqual([]);
    expect(files.clean.has(module)).toBe(false);

    // The header placed in the page's own content, the shared one hidden, gets it too: inside a component of the
    // page's as well.
    const inPage = structuredClone(hidden);
    inPage.pages[LANDING] = {
      ...inPage.pages[LANDING],
      rootIds: [...inPage.pages[LANDING].rootIds, 'n_menu'],
      nodes: { ...inPage.pages[LANDING].nodes, n_menu: { ...structuredClone(headerNode(hidden)), id: 'n_menu' } }
    };
    expect(staticHeaderPageIds(inPage)).toEqual([LANDING]);
    const wrapper = {
      id: 'c_menu_wrap',
      kind: 'managed',
      name: 'Menu wrap',
      properties: {},
      tree: { rootIds: ['w_menu'], nodes: { w_menu: { ...structuredClone(headerNode(hidden)), id: 'w_menu' } } }
    } as unknown as ComponentDefinition;
    const wrapped = structuredClone(hidden);
    wrapped.components.c_menu_wrap = wrapper;
    wrapped.pages[LANDING] = {
      ...wrapped.pages[LANDING],
      rootIds: [...wrapped.pages[LANDING].rootIds, 'n_wrap'],
      nodes: {
        ...wrapped.pages[LANDING].nodes,
        n_wrap: { id: 'n_wrap', kind: 'instance', definitionId: 'c_menu_wrap', props: {} } as InstanceNode
      }
    };
    expect(blocked(wrapped)).toBeNull();
    // The component is looked at once; a second page placing it shows the header as well.
    const twice = run(
      wrapped,
      { type: 'page.create', pageId: 'pg_two', title: 'Two', route: '/two/' },
      { type: 'page.update', pageId: 'pg_two', showHeader: false, preferStaticHtml: true }
    );
    twice.pages.pg_two = {
      ...twice.pages.pg_two,
      rootIds: ['n_wrap2'],
      nodes: { n_wrap2: { id: 'n_wrap2', kind: 'instance', definitionId: 'c_menu_wrap', props: {} } as InstanceNode }
    };
    expect(staticHeaderPageIds(twice)).toEqual([LANDING, 'pg_two']);
    // A page after them that shows no header has none, whatever the pages before it showed.
    const after = run(
      twice,
      { type: 'page.create', pageId: 'pg_three', title: 'Three', route: '/three/' },
      { type: 'page.update', pageId: 'pg_three', showHeader: false, preferStaticHtml: true }
    );
    expect(staticPageIds(after)).toEqual([LANDING, 'pg_two', 'pg_three']);
    expect(staticHeaderPageIds(after)).toEqual([LANDING, 'pg_two']);
  }, 60_000);

  it('stays plain HTML while the header shows a submenu, which opens without scripts (#2256)', () => {
    const cache = new GenerationCache();
    let s = run(landing(), { type: 'page.update', pageId: LANDING, showHeader: true });
    const flat = s;
    const module = staticPageModule(s.pages[LANDING]);
    let files = generated(s, cache);
    expect(files.clean.get(module)).toBe(staticPageJs(true, false));

    s = withSubmenu(s);
    expect(s.pages[LANDING].preferStaticHtml).toBe(true);
    expect(blocked(s)).toBeNull();
    files = generated(s, cache);
    expect(files.clean.get(module)).toBe(staticPageJs(true, false));
    // The editor's preview runs the header's own script, submenus and all.
    expect(files.dev.get(module)).toBe(HYDRATED_PAGE_JS);

    // Hidden on the page, the menu to close is not the page's.
    s = run(s, { type: 'page.update', pageId: LANDING, showHeader: false });
    files = generated(s, cache);
    expect(files.clean.get(module)).toBe(STATIC_PAGE_JS);
    expect(files.clean.get(module)).not.toContain('soStaticHeader');

    s = flat;
    files = generated(s, cache);
    expect(files.clean.get(module)).toBe(staticPageJs(true, false));

    // Turned off, the page always loads its scripts. The choice survives future edits.
    expect(files.clean.get(module)).toContain('soStaticHeader: true');
    s = run(s, { type: 'page.update', pageId: LANDING, preferStaticHtml: false });
    expect(s.pages[LANDING].preferStaticHtml).toBe(false);
    files = generated(s, cache);
    expect(files.clean.has(module)).toBe(false);
    expect(files.dev.has(module)).toBe(false);
  });

  it('follows its route when it moves, and a copy keeps the preference', () => {
    let s = run(landing(), { type: 'page.update', pageId: LANDING, route: '/welcome/' });
    expect(generateProject(s).get('src/routes/welcome/+page.js')).toBe(STATIC_PAGE_JS);
    expect(generateProject(s).has('src/routes/landing/+page.js')).toBe(false);
    const copy = applyOperations(s, [{ type: 'page.duplicate', pageId: LANDING, title: 'Welcome again' }]);
    s = copy.state;
    const id = s.site.pageOrder.find((p) => p !== LANDING && s.pages[p].title === 'Welcome again')!;
    expect(s.pages[id].preferStaticHtml).toBe(true);
    expect(staticPageIds(s)).toEqual([LANDING, id]);
  });

  it('is never served as plain HTML while it is a draft, and accepts only a boolean or auto', () => {
    const s = run(landing(), { type: 'page.update', pageId: LANDING, draft: true });
    expect(blocked(s)).toMatchObject({ blocker: 'draft' });
    expect(generateProject(s).has('src/routes/landing/+page.js')).toBe(false);
    for (const value of ['false', 'true', null, 0, 1])
      expect(validateOperation({ type: 'page.update', pageId: LANDING, preferStaticHtml: value }).ok, String(value)).toBe(false);
    expect(validateOperation({ type: 'page.update', pageId: LANDING, preferStaticHtml: true }).ok).toBe(true);
    expect(validateOperation({ type: 'page.update', pageId: LANDING, preferStaticHtml: false }).ok).toBe(true);
    expect(validateOperation({ type: 'page.update', pageId: LANDING, preferStaticHtml: 'auto' }).ok).toBe(true);
  });
});

describe('a page that asks for plain HTML, on a site with a motion style (#3497)', () => {
  const motion = (entrance: 'lift' | 'none'): EditOperation => ({ type: 'token.setMotion', motion: { entrance, speed: 'standard' } });
  const appear = (pageId: string, nodeId: string, value: unknown): EditOperation => ({
    type: 'node.setContent',
    owner: page(pageId),
    nodeId,
    field: 'appear',
    value
  });
  const runtime = 'src/lib/siteorigin/runtime/appear.js';
  const entrances = (files: Map<string, string>, s: ProjectState, pageId: string) =>
    (files.get(pageFile(s.pages[pageId]))!.match(/\b(?:so_appear=\{"[^"]*"\}|data-appear="[^"]*")/g) ?? []).map((m) =>
      m.replace(/=\{("[^"]*")\}$/, '=$1')
    );

  it('stays plain HTML when its only motion is the site’s, its sections simply showing, while other pages play it', () => {
    const cache = new GenerationCache();
    const s = run(landing(), motion('lift'));
    expect(blocked(s)).toBeNull();
    expect(staticPageIds(s)).toEqual([LANDING]);
    const { clean, dev } = generated(s, cache);
    for (const files of [clean, dev]) {
      expect(entrances(files, s, LANDING)).toEqual([]);
      // Home, which loads its scripts, plays it on its sections.
      expect(entrances(files, s, s.site.homePageId).length).toBeGreaterThan(0);
      expect(entrances(files, s, s.site.homePageId).every((e) => e === 'so_appear="lift"')).toBe(true);
      expect(files.has(runtime)).toBe(true);
    }
    expect(clean.get(staticPageModule(s.pages[LANDING]))).toBe(STATIC_PAGE_JS);
    expect(dev.get(staticPageModule(s.pages[LANDING]))).toBe(HYDRATED_PAGE_JS);

    // An entrance the page's section chooses still needs scripts, as before: then the site's plays on its other sections.
    const hero = s.pages[LANDING].rootIds[0];
    const chosen = run(s, appear(LANDING, hero, 'fade'));
    expect(blocked(chosen)).toMatchObject({ blocker: 'appear' });
    const withBanner = run(chosen, { type: 'node.insert', owner: page(LANDING), componentId: 'cta.banner' } as EditOperation);
    const both = generated(withBanner, cache);
    expect(both.clean.has(staticPageModule(withBanner.pages[LANDING]))).toBe(false);
    for (const files of [both.clean, both.dev])
      expect(entrances(files, withBanner, LANDING)).toEqual(['so_appear="fade"', 'so_appear="lift"']);
    // Its own choice turned back off, the page is plain again and its sections show.
    const plain = run(withBanner, appear(LANDING, hero, null));
    expect(blocked(plain)).toBeNull();
    const again = generated(plain, cache);
    expect(again.clean.get(staticPageModule(plain.pages[LANDING]))).toBe(STATIC_PAGE_JS);
    expect(entrances(again.clean, plain, LANDING)).toEqual([]);
  });

  it('ships no observer when every page the site’s style reaches is served as plain HTML', () => {
    const cache = new GenerationCache();
    const s0 = createStarterState('business', 'Plain Studio', false);
    const home = s0.site.homePageId;
    let s = run(s0, ...s0.pages[home].rootIds.map((nodeId): EditOperation => ({ type: 'node.remove', owner: page(home), nodeId })));
    s = run(s, { type: 'node.insert', owner: page(home), componentId: 'hero.split', index: 0 } as EditOperation);
    s = run(
      s,
      ...s.site.pageOrder.map((pageId): EditOperation => ({ type: 'page.update', pageId, preferStaticHtml: true })),
      motion('lift')
    );
    expect(staticPageIds(s)).toEqual(s.site.pageOrder);
    const { clean, dev } = generated(s, cache);
    for (const files of [clean, dev]) {
      expect(files.has(runtime)).toBe(false);
      expect(files.get('src/routes/+layout.svelte')).not.toContain('observeAppear');
      expect(files.get('src/lib/siteorigin/styles/site.css')).not.toContain('so-appear');
      for (const id of s.site.pageOrder) expect(entrances(files, s, id)).toEqual([]);
    }
    // One page that loads its scripts plays the site's entrance, and brings the observer with it.
    const about = s.site.pageOrder[1];
    const loaded = run(s, { type: 'page.update', pageId: about, preferStaticHtml: false });
    const after = generated(loaded, cache);
    for (const files of [after.clean, after.dev]) {
      expect(files.has(runtime)).toBe(true);
      expect(files.get('src/routes/+layout.svelte')).toContain('observeAppear');
      expect(entrances(files, loaded, about).length).toBeGreaterThan(0);
      expect(entrances(files, loaded, home)).toEqual([]);
    }
  });
});

describe('pages served as plain HTML, on a site whose pages cross-fade (#5050)', () => {
  const SECOND = 'pg_second';
  const STYLE = `<style>${STATIC_PAGE_TRANSITION_CSS}</style>`;
  const crossFade = (s: ProjectState, on: boolean) =>
    run(s, { type: 'token.setMotion', motion: on ? { entrance: 'none', speed: 'standard', pageTransition: 'cross-fade' } : null });
  /** The landing page and a second page like it, both served as plain HTML. */
  function twoPlainPages(on: boolean): ProjectState {
    let s = landing();
    s = run(s, { type: 'page.create', pageId: SECOND, title: 'Second', route: '/second/' });
    s = run(s, { type: 'node.insert', owner: page(SECOND), componentId: 'hero.centered', index: 0 } as EditOperation);
    s = run(s, { type: 'page.update', pageId: SECOND, showHeader: false, preferStaticHtml: true });
    return crossFade(s, on);
  }

  it('opts the plain pages into the browser’s cross-document transition, with no script, only while the site asks', async () => {
    const on = twoPlainPages(true);
    expect(staticPageIds(on).sort()).toEqual([LANDING, SECOND].sort());
    const clean = generateProject(on);
    expect(clean.get('src/routes/+layout.svelte')).toContain(
      `{#if page.data?.${STATIC_HTML_DATA}}{@html ${JSON.stringify(STYLE).replace(/</g, '\\u003c')}}{/if}`
    );
    for (const id of [LANDING, SECOND]) {
      const head = await renderedHead(clean, on.pages[id].route.replace(/\/$/, ''), pageFile(on.pages[id]));
      expect(head).toContain(STYLE);
      // A style, never a script: the page still runs nothing.
      expect(head).not.toMatch(EXECUTABLE);
    }
    // The browser's transition only follows a visitor who has not asked for reduced motion.
    expect(STATIC_PAGE_TRANSITION_CSS).toMatch(
      /^@media \(prefers-reduced-motion: no-preference\) \{ @view-transition \{ navigation: auto; types: so-page-fade; \} \}$/m
    );
    // A page whose scripts run fades with them, as before, and never opts in to the browser's own.
    const home = await renderedHead(clean, '/', pageFile(on.pages[on.site.homePageId]));
    expect(home).not.toContain('@view-transition');
    expect(clean.get('src/lib/siteorigin/runtime/page-transition.js')).toBe(PAGE_TRANSITION_JS);
    // Never in the editor's preview, which runs every page's scripts.
    expect(generateProject(on, { instrument: true }).get('src/routes/+layout.svelte')).not.toContain('@view-transition');
    // A site whose pages do not cross-fade has none of it.
    const off = generateProject(twoPlainPages(false));
    expect(off.get('src/routes/+layout.svelte')).not.toContain('@view-transition');
    expect(await renderedHead(off, '/landing', pageFile(on.pages[LANDING]))).not.toContain('view-transition');
  }, 60_000);

  it.skipIf(!existsSync(chromium.executablePath()))(
    'cross-fades from one plain page to the next in Chromium, and not for a visitor who asks for reduced motion',
    async () => {
      const s = twoPlainPages(true);
      const clean = generateProject(s);
      const ORIGIN = 'http://plain.test';
      const docs = new Map<string, string>();
      for (const [id, next] of [
        [LANDING, '/second/'],
        [SECOND, '/landing/']
      ]) {
        const head = await renderedHead(clean, s.pages[id].route.replace(/\/$/, ''), pageFile(s.pages[id]));
        expect(head).not.toMatch(EXECUTABLE);
        docs.set(
          s.pages[id].route,
          `<!doctype html><html><head><meta charset="utf-8">${head}</head><body style="margin:0;background:#fff"><a id="next" href="${next}">Next</a><p style="height:2000px;view-transition-name:own">${id}</p></body></html>`
        );
      }
      const browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
      try {
        /** How the next page arrives from a link on the landing page: faded by the site's transition, or none. */
        const transitions = async (reducedMotion: 'reduce' | 'no-preference') => {
          const tab = await browser.newPage({ reducedMotion });
          await tab.route('**/*', (route) => {
            const url = new URL(route.request().url());
            const doc = url.origin === ORIGIN ? docs.get(url.pathname) : undefined;
            return doc ? route.fulfill({ contentType: 'text/html', body: doc }) : route.abort();
          });
          // The test's own listener, added to every document before the page's: the page itself carries no script. It
          // records whether the next page arrives with a transition that runs (ready), of the site's type, with nothing
          // on the page captured on its own.
          await tab.addInitScript(`addEventListener('pagereveal', (e) => {
            const t = e.viewTransition;
            if (!t) return void (window.revealed = 'none');
            t.ready.then(
              () => (window.revealed = document.documentElement.matches(':active-view-transition-type(${STATIC_PAGE_FADE_TYPE})') && getComputedStyle(document.querySelector('p')).viewTransitionName === 'none' ? 'faded' : 'untyped'),
              () => (window.revealed = 'skipped')
            );
          });`);
          await tab.goto(`${ORIGIN}/landing/`);
          expect(await tab.evaluate('document.scripts.length')).toBe(0);
          // Outside a transition the page's own names stand: the rules hold only while it fades.
          expect(await tab.evaluate(`getComputedStyle(document.querySelector('p')).viewTransitionName`)).toBe('own');
          await tab.click('#next');
          await tab.waitForURL(`${ORIGIN}/second/`);
          await tab.waitForFunction("typeof window.revealed === 'string'");
          const revealed = (await tab.evaluate('window.revealed')) as string;
          // The next page is there either way, with no script of its own.
          expect(await tab.evaluate('document.scripts.length')).toBe(0);
          expect(await tab.textContent('p')).toBe(SECOND);
          await tab.close();
          return revealed;
        };
        expect(await transitions('no-preference')).toBe('faded');
        expect(await transitions('reduce')).toBe('none');
      } finally {
        await browser.close();
      }
    },
    60_000
  );
});

describe('what keeps a page’s scripts', () => {
  /** The landing page with one more section of the theme's. */
  const withSection = (componentId: string, props: Record<string, unknown> = {}) =>
    run(landing(), { type: 'node.insert', owner: page(LANDING), componentId, index: 1, props } as EditOperation);

  it('passes the theme’s sections that show the same without scripts, by their code as it ships, and none that do not', () => {
    const sections = [
      'hero.split',
      'hero.screenshot',
      'intro.page',
      'content.text',
      'content.media',
      'content.steps',
      'content.schedule',
      'features.grid',
      'features.bento',
      'features.alternating',
      'stats.row',
      'testimonials.grid',
      'team.grid',
      'logos.strip',
      'cta.banner',
      'contact.details',
      'pricing.plans',
      'pricing.compare',
      'pricing.menu',
      'data.table',
      'faq.list',
      'blog.featured',
      'blog.posts',
      'layout.section',
      'layout.split',
      'media.audio'
    ];
    for (const id of sections) expect(blocked(withSection(id)), id).toBeNull();
    expect(blocked(withSection('contact.form'))).toMatchObject({ blocker: 'form' });
    expect(blocked(withSection('site.search'))).toMatchObject({ blocker: 'search' });
    expect(blocked(withSection('media.video'))).toMatchObject({ blocker: 'video' });
    for (const id of ['tabs.showcase', 'pricing.toggle', 'content.steps-media', 'content.pages', 'media.gallery', 'media.carousel'])
      expect(blocked(withSection(id)), id).toMatchObject({ blocker: 'code' });
    // With the centred hero, the footer and the eight blocks below, every component Foundation's release declares
    // checked is listed here; the header and the Logo strip are checked by their placement alone.
    const checks = Object.entries(LOCKED_RELEASES.find((r) => r.id === 'foundation')!.staticHtml);
    const of = (check: string) => checks.filter(([, c]) => c === check).map(([id]) => id);
    expect(of('static')).toHaveLength(sections.length - 1 + 10);
    expect(of('ticker')).toEqual(['logos.strip']);
    expect(of('header')).toEqual(['shell.header']);
  });

  it('passes the Logo strip while it wraps, and keeps the scripts of a page with it as a ticker (#3496)', () => {
    const strip = withSection('logos.strip');
    const nodeId = (s: ProjectState) =>
      Object.values(s.pages[LANDING].nodes).find(
        (n) => n.kind === 'instance' && s.components[n.definitionId].componentId === 'logos.strip'
      )!.id;
    const choose = (s: ProjectState, variants: unknown) => {
      const copy = structuredClone(s);
      (copy.pages[LANDING].nodes[nodeId(s)] as InstanceNode).variants = variants as InstanceNode['variants'];
      return copy;
    };
    // Without a choice it takes the axis default, the wrapping row; so does a choice the axis no longer offers.
    expect(blocked(strip)).toBeNull();
    expect(
      blocked(
        run(strip, {
          type: 'instance.setVariant',
          owner: page(LANDING),
          nodeId: nodeId(strip),
          axis: 'layout',
          variant: 'wrap'
        } as EditOperation)
      )
    ).toBeNull();
    expect(blocked(choose(strip, { layout: 'marquee' }))).toBeNull();
    // The ticker, or a layout bound to data that could be it, keeps the page's scripts, with its own reason.
    const ticker = run(strip, {
      type: 'instance.setVariant',
      owner: page(LANDING),
      nodeId: nodeId(strip),
      axis: 'layout',
      variant: 'ticker'
    } as EditOperation);
    const verdict = blocked(ticker);
    expect(verdict).toMatchObject({ blocker: 'ticker', name: 'Logo strip' });
    expect(staticHtmlReason(verdict!)).toBe('‘Logo strip’ needs JavaScript to move as a ticker.');
    expect(blocked(choose(strip, { layout: { $prop: 'layout' } }))).toMatchObject({ blocker: 'ticker' });
    // Its code moves only for `ticker`: a choice the axis no longer offers takes the axis default, so with a manifest
    // whose default is the Ticker it moves; and a manifest that passes `variant_layout` other than through its axis may.
    const def = strip.components[(strip.pages[LANDING].nodes[nodeId(strip)] as InstanceNode).definitionId];
    const manifest = (s: ProjectState, change: (d: ComponentDefinition) => void) => {
      const copy = structuredClone(s);
      change(copy.components[def.id]);
      return copy;
    };
    expect(blocked(manifest(choose(strip, { layout: 'marquee' }), (d) => (d.variantAxes!.layout.default = 'ticker')))).toMatchObject({
      blocker: 'ticker'
    });
    expect(
      blocked(manifest(choose(strip, { layout: 'compact' }), (d) => (d.variantAxes!.layout.options.compact = { label: 'Compact' })))
    ).toBeNull();
    expect(
      blocked(
        manifest(strip, (d) => {
          delete d.variantAxes!.layout;
          d.properties.variant_layout = {
            type: 'enum',
            label: 'Layout',
            default: 'wrap',
            options: [
              { value: 'wrap', label: 'Wrap' },
              { value: 'ticker', label: 'Ticker' }
            ]
          } as ComponentDefinition['properties'][string];
        })
      )
    ).toMatchObject({ blocker: 'ticker' });
    expect(blocked(manifest(strip, (d) => delete d.variantAxes!.layout))).toBeNull();
    // The verdict is the placement's, never the component's: a wrapping strip and a ticker of the same component on two
    // pages each get their own, in either order.
    const other = 'pg_other';
    const two = (first: 'wrap' | 'ticker') => {
      let s = run(
        ticker,
        { type: 'page.create', pageId: other, title: 'Other', route: '/other/' },
        { type: 'page.update', pageId: other, showHeader: false, preferStaticHtml: true }
      );
      const def = s.pages[LANDING].nodes[nodeId(s)] as InstanceNode;
      s = run(s, { type: 'node.insert', owner: page(other), componentId: 'logos.strip', index: 0 } as EditOperation);
      const placed = Object.values(s.pages[other].nodes).find((n) => n.kind === 'instance') as InstanceNode;
      expect(placed.definitionId).toBe(def.definitionId);
      s = run(s, { type: 'instance.setVariant', owner: page(LANDING), nodeId: def.id, axis: 'layout', variant: first }, {
        type: 'instance.setVariant',
        owner: page(other),
        nodeId: placed.id,
        axis: 'layout',
        variant: first === 'wrap' ? 'ticker' : 'wrap'
      } as EditOperation);
      // The landing page is checked first: the wrapping strip before the ticker, then the ticker before the wrapping one.
      s = { ...s, site: { ...s.site, pageOrder: [LANDING, other, ...s.site.pageOrder.filter((id) => id !== LANDING && id !== other)] } };
      return staticPageIds(s);
    };
    expect(two('wrap')).toEqual([LANDING]);
    expect(two('ticker')).toEqual([other]);
  });

  it('holds the Logo strip’s ticker to its checked code: an edited copy is code it cannot vouch for, whatever its layout', () => {
    const strip = withSection('logos.strip');
    const node = Object.values(strip.pages[LANDING].nodes).find(
      (n) => n.kind === 'instance' && strip.components[n.definitionId].componentId === 'logos.strip'
    ) as InstanceNode;
    const def = strip.components[node.definitionId];
    const edited = {
      ...strip,
      components: {
        ...strip.components,
        [def.id]: { ...def, source: def.source!.replace('</script>', '\n\t$effect(() => {});\n</script>') }
      }
    };
    expect(blocked(edited)).toMatchObject({ blocker: 'code', name: def.name });
  });

  it('passes the Logo strip as both exports read it, without the editor’s markers, still by its layout', async () => {
    const strip = withSection('logos.strip');
    const node = Object.values(strip.pages[LANDING].nodes).find(
      (n) => n.kind === 'instance' && strip.components[n.definitionId].componentId === 'logos.strip'
    ) as InstanceNode;
    const def = strip.components[node.definitionId];
    const unmarked = await withoutCodeMarkers(def.source!);
    expect(unmarked).not.toBe(def.source);
    const plain = { ...strip, components: { ...strip.components, [def.id]: { ...def, source: unmarked } } };
    expect(blocked(plain)).toBeNull();
    expect(
      blocked(
        run(plain, {
          type: 'instance.setVariant',
          owner: page(LANDING),
          nodeId: node.id,
          axis: 'layout',
          variant: 'ticker'
        } as EditOperation)
      )
    ).toMatchObject({ blocker: 'ticker' });
  });

  it('passes the theme’s blocks in a layout’s slot, and finds one that needs scripts there', () => {
    for (const block of [
      'block.feature',
      'block.stat',
      'block.testimonial',
      'block.callout',
      'block.download',
      'block.facts',
      'block.table',
      'block.audio',
      'block.video'
    ]) {
      let s = landing();
      const result = applyOperations(s, [
        { type: 'node.insert', owner: page(LANDING), parentId: null, componentId: 'layout.section', index: 1 } as EditOperation
      ]);
      const section = result.results[0].nodeId as string;
      s = run(result.state, {
        type: 'node.insert',
        owner: page(LANDING),
        parentId: section,
        slot: 'content',
        componentId: block
      } as EditOperation);
      expect(Object.values(s.pages[LANDING].nodes).filter((n) => n.kind === 'instance')).toHaveLength(3);
      if (block === 'block.video') expect(blocked(s), block).toMatchObject({ blocker: 'video' });
      else expect(blocked(s), block).toBeNull();
    }
  });

  it('passes the shared header whatever its links show, submenus included (#2256), while its code is the theme’s', async () => {
    const shown = run(landing(), { type: 'page.update', pageId: LANDING, showHeader: true });
    expect(blocked(shown)).toBeNull();
    const links = headerNode(shown).props.links as Array<Record<string, unknown>>;
    expect(links.length).toBeGreaterThan(1);
    expect(blocked(withSubmenu(shown))).toBeNull();
    const def = shown.components[headerNode(shown).definitionId];
    expect(blocked(withHeader(shown, (n) => delete n.props.links))).toBeNull();
    const subByDefault = structuredClone(def);
    (subByDefault.properties.links as { fields: Record<string, { default: unknown }> }).fields.sub.default = true;
    expect(blocked({ ...shown, components: { ...shown.components, [def.id]: subByDefault } })).toBeNull();
    // Links bound to the enclosing component's, or connected to a collection, render on the server like its own.
    expect(blocked(withHeader(shown, (n) => (n.props.links = { $prop: 'links' })))).toBeNull();
    expect(
      blocked(
        withHeader(
          shown,
          (n) =>
            (n.listSources = {
              links: { query: { collectionId: 'c_news' }, fields: { label: 'title' } }
            } as unknown as InstanceNode['listSources'])
        )
      )
    ).toBeNull();
    // Edited, it is code it cannot vouch for; as both exports read it, without the editor's markers, it is the theme's.
    const withSource = (source: string) => ({ ...shown, components: { ...shown.components, [def.id]: { ...def, source } } });
    expect(blocked(withSource(def.source!.replace('</script>', '\n\t$effect(() => {});\n</script>')))).toMatchObject({
      blocker: 'code',
      part: 'header'
    });
    const unmarked = await withoutCodeMarkers(def.source!);
    expect(unmarked).not.toBe(def.source);
    expect(blocked(withSource(unmarked))).toBeNull();
    expect(blocked(withSubmenu(withSource(unmarked)))).toBeNull();
  });

  it('keeps the scripts while the sticky header shows a notice, which only its script lets scroll away (#1839)', () => {
    const shown = run(landing(), { type: 'page.update', pageId: LANDING, showHeader: true });
    expect(blocked(shown)).toBeNull();
    const notice = 'We are closed for the holidays from 24 December and open again on 3 January, with the usual hours.';
    const noticed = withHeader(shown, (n) => (n.props.notice = notice));
    expect(headerNode(noticed).props.sticky ?? true).toBe(true);
    const v = blocked(noticed)!;
    expect(v).toMatchObject({ blocker: 'notice', part: 'header', name: 'Header' });
    expect(staticHtmlReason(v)).toBe(
      '‘Header’ in the shared header needs JavaScript to keep its notice from covering the page while it sticks.'
    );
    expect(staticPageIds(noticed)).toEqual([]);
    expect(generateProject(noticed).has(staticPageModule(noticed.pages[LANDING]))).toBe(false);
    // A header that scrolls away with the page, or a notice of nothing but spaces, needs no measuring.
    expect(blocked(withHeader(noticed, (n) => (n.props.sticky = false)))).toBeNull();
    expect(blocked(withHeader(shown, (n) => (n.props.notice = '  \n ')))).toBeNull();
    // Hidden on the page, the header's notice is not the page's.
    expect(blocked(run(noticed, { type: 'page.update', pageId: LANDING, showHeader: false }))).toBeNull();
    // No value of its own: the property's default decides.
    const def = shown.components[headerNode(shown).definitionId];
    const defaults = (s: ProjectState, change: (d: ComponentDefinition) => void) => {
      const d = structuredClone(def);
      change(d);
      return { ...s, components: { ...s.components, [d.id]: d } };
    };
    const unset = withHeader(shown, (n) => {
      delete n.props.notice;
      delete n.props.sticky;
    });
    expect(blocked(unset)).toBeNull();
    expect(blocked(defaults(unset, (d) => ((d.properties.notice as { default: unknown }).default = notice)))).toMatchObject({
      blocker: 'notice'
    });
    expect(
      blocked(
        defaults(
          withHeader(noticed, (n) => delete n.props.sticky),
          (d) => ((d.properties.sticky as { default: unknown }).default = false)
        )
      )
    ).toBeNull();
    // An empty value takes the default, as the generator writes it; one of another kind sticks by default too.
    const noticeByDefault = (d: ComponentDefinition) => ((d.properties.notice as { default: unknown }).default = notice);
    expect(
      blocked(
        defaults(
          withHeader(shown, (n) => (n.props.notice = null)),
          noticeByDefault
        )
      )
    ).toMatchObject({ blocker: 'notice' });
    // A notice of its own of nothing but spaces is a cleared one, whatever the default says.
    expect(
      blocked(
        defaults(
          withHeader(shown, (n) => (n.props.notice = '  ')),
          noticeByDefault
        )
      )
    ).toBeNull();
    expect(blocked(withHeader(noticed, (n) => (n.props.sticky = null)))).toMatchObject({ blocker: 'notice' });
    expect(blocked(withHeader(noticed, (n) => (n.props.sticky = 'no')))).toMatchObject({ blocker: 'notice' });
    // Values it cannot read: bound, damaged.
    expect(blocked(withHeader(shown, (n) => (n.props.notice = { $prop: 'notice' })))).toMatchObject({ blocker: 'unknown', part: 'header' });
    expect(blocked(withHeader(shown, (n) => (n.props.notice = 42)))).toMatchObject({ blocker: 'unknown', part: 'header' });
    expect(blocked(withHeader(noticed, (n) => (n.props.sticky = { $prop: 'sticky' })))).toMatchObject({
      blocker: 'unknown',
      part: 'header'
    });
    // Told not to stick, it still pins where its own style places it.
    const unstuck = (overrides: unknown) =>
      withHeader(noticed, (n) => {
        n.props.sticky = false;
        n.overrides = overrides as InstanceNode['overrides'];
      });
    expect(blocked(unstuck({ root: { phone: { position: 'sticky', top: '0' } } }))).toMatchObject({ blocker: 'notice' });
    expect(blocked(unstuck({ root: { desktop: { position: 'sticky' } } }))).toMatchObject({ blocker: 'notice' });
    // A position no control offers may pin it too; one that scrolls with the page, or another part's, does not.
    expect(blocked(unstuck({ root: { base: { position: 'fixed' } } }))).toMatchObject({ blocker: 'notice' });
    expect(
      blocked(unstuck({ root: { base: { position: 'absolute', customCss: 'background-position: top' }, phone: { position: 'static' } } }))
    ).toBeNull();
    expect(
      blocked(unstuck({ root: { base: { position: 'relative', paddingBlock: '1rem' } }, brand: { base: { position: 'sticky' } } }))
    ).toBeNull();
    expect(blocked(unstuck({ root: 'sticky' }))).toMatchObject({ blocker: 'unknown' });
    // A submenu changes nothing: the notice is what keeps the scripts.
    expect(blocked(withSubmenu(noticed))).toMatchObject({ blocker: 'notice' });
  });

  it('judges each placement of the header by its own notice, whichever page is looked at first', () => {
    const s0 = run(landing(), { type: 'page.update', pageId: LANDING, showHeader: true });
    const def = headerNode(s0).definitionId;
    const s = run(
      s0,
      { type: 'page.create', pageId: 'pg_menu', title: 'Menu', route: '/menu/' },
      { type: 'page.update', pageId: 'pg_menu', showHeader: false, preferStaticHtml: true }
    );
    // The header placed in the page's own content (the editor never inserts one, but a document can hold it).
    const placed = structuredClone(headerNode(s));
    placed.id = 'n_menu';
    placed.props.notice = 'Closed for the holidays.';
    s.pages.pg_menu = { ...s.pages.pg_menu, rootIds: ['n_menu'], nodes: { n_menu: placed } };
    expect(placed.definitionId).toBe(def);
    expect(blocked(s, 'pg_menu')).toMatchObject({ blocker: 'notice', name: 'Header' });
    expect(staticPageIds(s)).toEqual([LANDING]);
    const reversed = { ...s, site: { ...s.site, pageOrder: ['pg_menu', ...s.site.pageOrder.filter((id) => id !== 'pg_menu')] } };
    expect(staticPageIds(reversed)).toEqual([LANDING]);
  });

  it('keeps the scripts of a list visitors search, filter and sort, but not of one only connected to a collection', () => {
    const s = withSection('team.grid');
    const team = Object.values(s.pages[LANDING].nodes).find(
      (n) => n.kind === 'instance' && s.components[n.definitionId].id === 'foundation.team.grid'
    ) as InstanceNode;
    const connect = (browse: boolean) => {
      const copy = structuredClone(s);
      (copy.pages[LANDING].nodes[team.id] as InstanceNode).listSources = {
        people: { query: { collectionId: 'c_team' }, fields: { name: 'title' }, ...(browse ? { browse: true } : {}) }
      } as unknown as InstanceNode['listSources'];
      return copy;
    };
    expect(blocked(connect(false))).toBeNull();
    expect(blocked(connect(true))).toMatchObject({ blocker: 'filter', name: 'Team' });
    // One whose query compares a date with today is kept to each visitor's date by its script (#2266).
    const upcoming = structuredClone(s);
    (upcoming.pages[LANDING].nodes[team.id] as InstanceNode).listSources = {
      people: { query: { collectionId: 'c_team', where: [{ field: 'publishedAt', op: 'gte', value: 'today' }] }, fields: { name: 'title' } }
    } as unknown as InstanceNode['listSources'];
    expect(blocked(upcoming)).toMatchObject({ blocker: 'today', name: 'Team' });
    // A text that reads "today" is that text: the list is fixed when the site is generated.
    const events = run(s, {
      type: 'collection.create',
      collectionId: 'events',
      kind: 'structured',
      hasBody: false,
      pages: { detail: false, archive: false },
      fields: { when: { type: 'date', label: 'Date' } }
    } as EditOperation);
    const source = (field: string) => {
      const copy = structuredClone(events);
      (copy.pages[LANDING].nodes[team.id] as InstanceNode).listSources = {
        people: { query: { collectionId: 'events', where: [{ field, op: 'eq', value: 'today' }] }, fields: { name: 'title' } }
      } as unknown as InstanceNode['listSources'];
      return copy;
    };
    expect(blocked(source('title'))).toBeNull();
    expect(blocked(source('field.when'))).toMatchObject({ blocker: 'today', name: 'Team' });
  });

  it('takes any edit to checked code as code it cannot vouch for, even one that keeps its name and ID', async () => {
    const s = landing();
    expect(blocked(s)).toBeNull();
    const hero = Object.values(s.pages[LANDING].nodes).find((n) => n.kind === 'instance') as InstanceNode;
    const def = s.components[hero.definitionId];
    const withSource = (source: string) => ({ ...s, components: { ...s.components, [def.id]: { ...def, source } } });
    expect(blocked(withSource(def.source!.replace('</script>', '\n\t$effect(() => {});\n</script>')))).toMatchObject({
      blocker: 'code',
      name: def.name
    });
    // As both exports read it, without the editor's markers, the same code is still the theme's.
    const unmarked = await withoutCodeMarkers(def.source!);
    expect(unmarked).not.toBe(def.source);
    expect(blocked(withSource(unmarked))).toBeNull();
  });

  it('keeps every page’s scripts for the Light/Dark switch and the search the site offers AI agents', () => {
    expect(blocked(run(landing(), { type: 'token.setColorScheme', mode: 'toggle' }))).toMatchObject({ blocker: 'theme-toggle' });
    const searching = run(landing(), { type: 'site.update', webmcp: true });
    expect(blocked(searching)).toBeNull();
    const home = searching.site.homePageId;
    const offered = run(searching, { type: 'node.insert', owner: page(home), componentId: 'site.search', index: 0 } as EditOperation);
    expect(blocked(offered)).toMatchObject({ blocker: 'search-tool' });
    // The site's own head code and integrations run on a page without SvelteKit's scripts as on any other.
    expect(
      blocked(run(landing(), { type: 'site.update', headCode: '<script src="https://stats.example/a.js" defer></script>' }))
    ).toBeNull();
  });

  it('finds what needs scripts anywhere in a design: nested, in a slot or its fallback, on either side of a condition', () => {
    const base = landing();
    const note = projectDesign(base, {
      componentId: 'project.note',
      name: 'Note',
      properties: {},
      parts: { root: { nodeId: 'root', label: 'Note' } },
      build: (b) => b.el('root', 'section', {}, [b.el('inner', 'div', {}, [b.el('list', 'ul', {}, [])])])
    });
    let s = run(base, { type: 'node.insert', owner: page(LANDING), definitionId: note.id, index: 1 } as EditOperation);
    expect(blocked(s)).toBeNull();
    /** The state with the Note's design changed. */
    const design = (change: (d: ComponentDefinition) => void) => {
      const d = structuredClone(s.components[note.id]);
      change(d);
      return { ...s, components: { ...s.components, [note.id]: d } };
    };
    const el = (d: ComponentDefinition, id: string) => d.tree!.nodes[id] as ElementNode;
    expect(blocked(design((d) => (el(d, 'list').carousel = true)))).toMatchObject({ blocker: 'carousel', name: 'Note' });
    expect(blocked(design((d) => (el(d, 'inner').action = 'image')))).toMatchObject({ blocker: 'image-viewer' });
    expect(blocked(design((d) => (el(d, 'inner').action = { $prop: 'open' })))).toMatchObject({ blocker: 'image-viewer' });
    expect(blocked(design((d) => (el(d, 'inner').action = 'link')))).toBeNull();
    expect(blocked(design((d) => (el(d, 'inner').appear = 'fade')))).toMatchObject({ blocker: 'appear' });
    expect(blocked(design((d) => (el(d, 'inner').overlay = 'dialog' as ElementNode['overlay'])))).toMatchObject({ blocker: 'state' });
    expect(
      blocked(
        design(
          (d) =>
            (d.tree!.nodes.list = {
              id: 'list',
              kind: 'link',
              link: { type: 'none' },
              label: 'Open',
              appearance: 'primary',
              stateAction: { state: 'open', action: 'toggle' }
            } as unknown as ElementNode)
        )
      )
    ).toMatchObject({ blocker: 'state' });
    // A condition that hides it today still leaves it in the page's code.
    expect(blocked(design((d) => Object.assign(el(d, 'inner'), { when: { $prop: 'never' }, appear: 'fade' })))).toMatchObject({
      blocker: 'appear'
    });
    expect(blocked(design((d) => Object.assign(el(d, 'list'), { unless: { $prop: 'always' }, carousel: true })))).toMatchObject({
      blocker: 'carousel'
    });
    expect(blocked(design((d) => (d.state = { open: { type: 'boolean', label: 'Open', initial: false } })))).toMatchObject({
      blocker: 'state'
    });
    expect(
      blocked(
        design(
          (d) => (d.tree!.nodes.list = { id: 'list', kind: 'repeat', list: { $prop: 'items' }, children: [], filter: { field: 'kind' } })
        )
      )
    ).toMatchObject({ blocker: 'filter' });
    // A collection's entries visitors search, filter and sort; the same entries only shown are plain.
    const query = (browse: boolean) =>
      design(
        (d) =>
          (d.tree!.nodes.list = {
            id: 'list',
            kind: 'repeat',
            list: { $query: { collectionId: 'c_news' }, ...(browse ? { browse: true } : {}) },
            children: []
          } as unknown as ElementNode)
      );
    expect(blocked(query(true))).toMatchObject({ blocker: 'filter', name: 'Note' });
    expect(blocked(query(false))).toBeNull();
    // A loop over a query comparing a date with today, and one comparing with a fixed date (#2266).
    const dated = (value: string) =>
      design(
        (d) =>
          (d.tree!.nodes.list = {
            id: 'list',
            kind: 'repeat',
            list: { $query: { collectionId: 'c_news', where: [{ field: 'publishedAt', op: 'lt', value }] } },
            children: []
          } as unknown as ElementNode)
      );
    expect(blocked(dated('today'))).toMatchObject({ blocker: 'today', name: 'Note' });
    expect(blocked(dated('2026-05-01'))).toBeNull();
    // A slot's fallback, shown while a placement gives it nothing.
    expect(
      blocked(
        design((d) => {
          d.tree!.nodes.list = { id: 'list', kind: 'slot', slot: 'extra', children: ['late'] };
          d.tree!.nodes.late = { id: 'late', kind: 'element', tag: 'div', children: [], appear: 'lift' } as ElementNode;
        })
      )
    ).toMatchObject({ blocker: 'appear' });
    // What a placement puts in a slot is checked in the page that puts it there.
    const placed = Object.values(s.pages[LANDING].nodes).find((n) => n.kind === 'instance' && n.definitionId === note.id) as InstanceNode;
    const slotted = structuredClone(s);
    (slotted.pages[LANDING].nodes[placed.id] as InstanceNode).slots = { extra: ['given'] };
    slotted.pages[LANDING].nodes.given = { id: 'given', kind: 'element', tag: 'ul', children: [], carousel: true } as ElementNode;
    expect(blocked(slotted)).toMatchObject({ blocker: 'carousel' });
    // A placement's own entrance.
    const entering = structuredClone(s);
    (entering.pages[LANDING].nodes[placed.id] as InstanceNode).appear = 'fade';
    expect(blocked(entering)).toMatchObject({ blocker: 'appear', name: 'Note' });
    // A placement's entrance turned off (`none`) turns off the design's root entrance, and only the root's (#3489).
    const rootEntering = design((d) => (el(d, 'root').appear = 'fade'));
    expect(blocked(rootEntering)).toMatchObject({ blocker: 'appear', name: 'Note' });
    const off = (st: ProjectState) => {
      const c = structuredClone(st);
      (c.pages[LANDING].nodes[placed.id] as InstanceNode).appear = 'none';
      return c;
    };
    expect(blocked(off(rootEntering))).toBeNull();
    const innerEntering = design((d) => {
      el(d, 'root').appear = 'fade';
      el(d, 'inner').appear = 'fade';
    });
    expect(blocked(off(innerEntering))).toMatchObject({ blocker: 'appear', name: 'Note' });

    // A design inside another: the inner one's state keeps the page's scripts, named as the inner one.
    const inner = projectDesign(s, {
      componentId: 'project.toggle',
      name: 'Toggle',
      properties: {},
      parts: { root: { nodeId: 'root', label: 'Toggle' } },
      build: (b) => b.el('root', 'div', {}, [])
    });
    s = {
      ...s,
      components: { ...s.components, [inner.id]: { ...inner, state: { open: { type: 'boolean', label: 'Open', initial: false } } } }
    };
    const nested = design(
      (d) => (d.tree!.nodes.list = { id: 'list', kind: 'instance', definitionId: inner.id, props: {} } as InstanceNode)
    );
    expect(blocked(nested)).toMatchObject({ blocker: 'state', name: 'Toggle' });
    // A design that places itself, and one that names a component or node the project does not have.
    expect(
      blocked(design((d) => (d.tree!.nodes.list = { id: 'list', kind: 'instance', definitionId: note.id, props: {} } as InstanceNode)))
    ).toMatchObject({ blocker: 'cycle' });
    expect(
      blocked(design((d) => (d.tree!.nodes.list = { id: 'list', kind: 'instance', definitionId: 'gone', props: {} } as InstanceNode)))
    ).toMatchObject({ blocker: 'missing' });
    expect(blocked(design((d) => el(d, 'inner').children.push('nowhere')))).toMatchObject({ blocker: 'missing' });
    expect(blocked(design((d) => (d.tree!.nodes.list = { id: 'list', kind: 'widget' } as unknown as ElementNode)))).toMatchObject({
      blocker: 'unknown'
    });
  });

  it('says why in words, naming the component and the shared part it is in', () => {
    expect(staticHtmlReason({ static: false, blocker: 'form', name: 'Contact form' })).toBe('‘Contact form’ needs JavaScript to send.');
    expect(staticHtmlReason({ static: false, blocker: 'code', part: 'header', name: 'Header' })).toBe(
      '‘Header’ in the shared header may need JavaScript.'
    );
    expect(staticHtmlReason({ static: false, blocker: 'appear', part: 'footer' })).toBe(
      'The shared footer needs JavaScript for its entrance.'
    );
    expect(staticHtmlReason({ static: false, blocker: 'carousel' })).toBe('Something on this page needs JavaScript for its carousel.');
    expect(staticHtmlReason({ static: false, blocker: 'draft' })).toBe('Drafts are left out of the website.');
  });
});

describe('a project’s own route files', () => {
  it('win over the generated module: any page or layout file of its own in the page’s folder, a layout above it, a client hook', () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-page-module-'));
    roots.push(dir);
    mkdirSync(join(dir, 'src/routes/services/design'), { recursive: true });
    const path = 'src/routes/services/design/+page.js';
    const ours = new Set([
      'src/routes/+layout.svelte',
      'src/routes/+layout.js',
      'src/routes/+page.svelte',
      'src/routes/services/+page.svelte',
      'src/routes/services/+page.js',
      'src/routes/services/design/+page.svelte'
    ]);
    for (const p of ours) writeFileSync(join(dir, p), '\n');
    const claimed = (p: string) => ours.has(p);
    expect(ownRouteFiles(dir, claimed)(path)).toBe(false);
    /** Whether a file of the project's own at `rel` keeps the page's scripts; it is removed again after. */
    const own = (rel: string) => {
      mkdirSync(join(dir, posix.dirname(rel)), { recursive: true });
      writeFileSync(join(dir, rel), '\n');
      try {
        return ownRouteFiles(dir, claimed)(path);
      } finally {
        rmSync(join(dir, rel), { recursive: true });
      }
    };
    // Its module at the generated one's path, or as TypeScript, unclaimed: SvelteKit takes one.
    expect(own(path)).toBe(true);
    expect(own('src/routes/services/design/+page.ts')).toBe(true);
    // A server module, which may turn server rendering off, or a layout of its own around it.
    expect(own('src/routes/services/design/+page.server.js')).toBe(true);
    expect(own('src/routes/services/design/+layout.svelte')).toBe(true);
    expect(own('src/routes/services/+layout.svelte')).toBe(true);
    expect(own('src/routes/+layout.server.ts')).toBe(true);
    // Under a module extension a project's own config adds.
    expect(own('src/routes/services/+layout.mjs')).toBe(true);
    expect(own('src/hooks.client.js')).toBe(true);
    expect(own('src/hooks.client.ts')).toBe(true);
    expect(own('src/hooks.client/index.ts')).toBe(true);
    // Another page's files above it are not its own, and SvelteKit passes by names it does not take.
    expect(own('src/routes/services/+page.server.js')).toBe(false);
    expect(own('src/routes/services/design/notes.txt')).toBe(false);
    expect(own('src/routes/+layout.svelte.bak')).toBe(false);
    expect(own('src/routes/services/design/+page.test.ts')).toBe(false);
    expect(own('src/hooks.client/helpers.js')).toBe(false);
    // A folder by a route file's name is no route file.
    mkdirSync(join(dir, 'src/routes/services/design/+page.ts'));
    expect(ownRouteFiles(dir, claimed)(path)).toBe(false);
    rmSync(join(dir, 'src/routes/services/design/+page.ts'), { recursive: true });
  });

  it('leave the generated module out of a staged copy, which then lists only what it has', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-page-module-stage-'));
    roots.push(dir);
    mkdirSync(join(dir, 'src/routes/landing'), { recursive: true });
    mkdirSync(join(dir, 'siteorigin'), { recursive: true });
    const path = 'src/routes/landing/+page.js';
    writeFileSync(join(dir, path), STATIC_PAGE_JS);
    writeFileSync(join(dir, 'src/routes/landing/+page.svelte'), '<p>Landing</p>\n');
    const files = { [path]: sha256Hex(STATIC_PAGE_JS), 'src/routes/landing/+page.svelte': 'abc' };
    writeFileSync(join(dir, 'siteorigin/generated-manifest.json'), JSON.stringify({ files }));
    await settlePageModules(dir);
    expect(readFileSync(join(dir, path), 'utf8')).toBe(STATIC_PAGE_JS);
    // A module claimed as anything else, or a path that leads out of the copy, is never touched.
    mkdirSync(join(dir, 'src/routes/other'), { recursive: true });
    writeFileSync(join(dir, 'src/routes/other/+page.js'), 'export const csr = true;\n');
    writeFileSync(join(dir, 'src/routes/other/+page.ts'), '\n');
    const outside = mkdtempSync(join(tmpdir(), 'so-page-module-outside-'));
    roots.push(outside);
    writeFileSync(join(outside, '+page.js'), STATIC_PAGE_JS);
    writeFileSync(join(outside, '+page.ts'), '\n');
    const escape = `src/routes/${posix.relative(join(dir, 'src/routes'), outside).split('\\').join('/')}/+page.js`;
    writeFileSync(
      join(dir, 'siteorigin/generated-manifest.json'),
      JSON.stringify({
        files: { ...files, 'src/routes/other/+page.js': sha256Hex('export const csr = true;\n'), [escape]: sha256Hex(STATIC_PAGE_JS) }
      })
    );
    await settlePageModules(dir);
    expect(readFileSync(join(dir, 'src/routes/other/+page.js'), 'utf8')).toBe('export const csr = true;\n');
    expect(readFileSync(join(outside, '+page.js'), 'utf8')).toBe(STATIC_PAGE_JS);
    writeFileSync(join(dir, 'siteorigin/generated-manifest.json'), JSON.stringify({ files }));
    writeFileSync(join(dir, 'src/routes/landing/+page.ts'), 'export const prerender = true;\n');
    await settlePageModules(dir);
    expect(existsSync(join(dir, path))).toBe(false);
    expect(readFileSync(join(dir, 'src/routes/landing/+page.ts'), 'utf8')).toBe('export const prerender = true;\n');
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin/generated-manifest.json'), 'utf8')).files).toEqual({
      'src/routes/landing/+page.svelte': 'abc'
    });
  });

  it('keeps a page with one of its own on its own module, and serves no page as plain HTML while generated code is edited outside the app', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-static-session-'));
    roots.push(dir);
    const s = await ProjectSession.create(dir, landing());
    const module = join(dir, 'src/routes/landing/+page.js');
    try {
      expect(readFileSync(module, 'utf8')).toBe(STATIC_PAGE_JS);
      expect(readFileSync(join(dir, '.siteorigin/cache/dev/src/routes/landing/+page.js'), 'utf8')).toBe(HYDRATED_PAGE_JS);

      // A TypeScript route module of the project's own: SvelteKit takes one, and it is that one.
      const own = join(dir, 'src/routes/landing/+page.ts');
      writeFileSync(own, 'export const prerender = true;\n');
      await s.apply({ operations: [{ type: 'page.update', pageId: LANDING, title: 'Landing page' }] }, { label: 'Rename' });
      expect(existsSync(module)).toBe(false);
      expect(existsSync(join(dir, '.siteorigin/cache/dev/src/routes/landing/+page.js'))).toBe(false);
      expect(readFileSync(own, 'utf8')).toBe('export const prerender = true;\n');
      expect(s.conflicts).toEqual([]);
      // The Inspector is told: the documents alone would say the page is plain.
      expect(s.keptPageModules).toEqual(['src/routes/landing/+page.js']);
      rmSync(own);
      await s.apply({ operations: [{ type: 'page.update', pageId: LANDING, title: 'Landing' }] }, { label: 'Rename' });
      expect(readFileSync(module, 'utf8')).toBe(STATIC_PAGE_JS);
      expect(s.keptPageModules).toEqual([]);

      // The hero's generated code edited outside the app: what the edit runs is not in the documents.
      const hero = Object.values(s.state.pages[LANDING].nodes).find((n) => n.kind === 'instance') as InstanceNode;
      const heroPath = defFile(s.state.components[hero.definitionId]);
      const heroFile = join(dir, heroPath);
      const generatedHero = readFileSync(heroFile, 'utf8');
      writeFileSync(
        heroFile,
        generatedHero.replace('</script>', "\n\timport { onMount } from 'svelte';\n\tonMount(() => console.log('hi'));\n</script>")
      );
      await s.apply({ operations: [{ type: 'page.update', pageId: LANDING, title: 'Landing again' }] }, { label: 'Rename' });
      expect(s.conflicts.map((c) => c.path)).toContain(heroPath);
      expect(existsSync(module)).toBe(false);
      expect(s.keptPageModules).toEqual(['src/routes/landing/+page.js']);
      expect(existsSync(join(dir, '.siteorigin/cache/dev/src/routes/landing/+page.js'))).toBe(false);
      expect(JSON.parse(readFileSync(join(dir, 'siteorigin/generated-manifest.json'), 'utf8')).files).not.toHaveProperty(
        'src/routes/landing/+page.js'
      );
      // Restored, the page is plain again.
      writeFileSync(heroFile, generatedHero);
      await s.apply({ operations: [{ type: 'page.update', pageId: LANDING, title: 'Landing' }] }, { label: 'Rename' });
      expect(readFileSync(module, 'utf8')).toBe(STATIC_PAGE_JS);
      expect(s.conflicts).toEqual([]);

      // Its module edited outside the app, then no longer the page's: it stays claimed, in conflict, so no export
      // carries a page served without the scripts it now needs.
      writeFileSync(module, `${STATIC_PAGE_JS}// mine\n`);
      await s.apply({ operations: [{ type: 'page.update', pageId: LANDING, preferStaticHtml: false }] }, { label: 'Load scripts' });
      expect(readFileSync(module, 'utf8')).toContain('// mine');
      expect(s.conflicts.find((c) => c.path === 'src/routes/landing/+page.js')?.reason).toContain('route module');
      expect(JSON.parse(readFileSync(join(dir, 'siteorigin/generated-manifest.json'), 'utf8')).files).toHaveProperty(
        'src/routes/landing/+page.js'
      );
    } finally {
      await s.close();
    }
  });
});
