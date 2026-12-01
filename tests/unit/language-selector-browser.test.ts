/**
 * The visitor's built-in language selector at phone and desktop widths (#2836), in a real browser as the exported site
 * prerenders it, measured by the preview's own readability checks (bridge.client.js): every link in `.so-language-selector`
 * meets the 44×44px tap-target minimum below 768px without horizontal overflow or overlapping boxes, in LTR and RTL,
 * while staying compact (32px minimum height) at tablet and desktop widths.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { compile } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { InspectionChecks, InspectionIssue } from '../../src/shared/inspection';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { STYLES_DIR, generateProject, routeId } from '@generator/index';
import { pageDirection } from '@shared/languages';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://lang-selector.test';
const bridge = readFileSync(resolve('src/runtime/bridge.client.js'), 'utf8');
/** The preview's minimum tap target, and the half pixel it forgives (bridge.client.js TAP_TARGET_PX). */
const TAP = 44 - 0.5;

const fresh = () => createStarterState('business', 'Test Studio', false);
const apply = (s: ProjectState, ...ops: Parameters<typeof applyOperations>[1]) => applyOperations(s, ops).state;
const byTitle = (s: ProjectState, title: string) => Object.values(s.pages).find((p) => p.title === title)!;

/** Prerender `+layout.svelte` for any route ID and collect the exported stylesheet bundle. */
async function exportedSite(state: ProjectState, extraCss = ''): Promise<{ renderRoute: (route: string, lang: string, dir: 'ltr' | 'rtl') => string }> {
  const files = generateProject(state);
  mkdirSync(resolve('.tmp'), { recursive: true });
  const GEN = '\0gen:';
  const entry = `export { render } from 'svelte/server';\nexport { createRawSnippet } from 'svelte';\nexport { default as Layout } from ${JSON.stringify(GEN + 'src/routes/+layout.svelte')};`;
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ssr: { noExternal: true },
    plugins: [
      {
        name: 'language-selector-prerender',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths' || id === '$app/state' || id === '$app/navigation') return `\0${id}`;
          if (id.startsWith('@fontsource')) return '\0empty';
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (files.has(path)) return GEN + path;
            if (path.endsWith('.css')) return '\0empty';
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === '\0empty') return { code: '', moduleType: 'js' };
          if (id === '\0$app/paths') return 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";';
          if (id === '\0$app/state') return "export const page = { get route() { return { id: globalThis.__langSelRoute }; }, get url() { return new URL('http://lang-selector.test' + globalThis.__langSelRoute); } };";
          if (id === '\0$app/navigation') return 'export const afterNavigate = () => {}; export const onNavigate = () => {}; export const beforeNavigate = () => {}; export const snapshot = () => {};';
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          if (path.endsWith('.css')) return { code: '', moduleType: 'js' };
          const source = files.get(path)!;
          if (!path.endsWith('.svelte')) return { code: source, moduleType: 'js' };
          return { code: compile(source, { filename: path, generate: 'server', runes: true, css: 'external' }).js.code, moduleType: 'js' };
        }
      }
    ],
    build: { write: false, ssr: true, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The layout did not bundle');
  const scoped = [...files]
    .filter(([path]) => path.startsWith('src/') && path.endsWith('.svelte'))
    .map(([path, source]) => compile(source, { filename: path, generate: 'client', runes: true }).css?.code ?? '');
  const css = [...['tokens', 'theme', 'components', 'site'].map((f) => files.get(`${STYLES_DIR}/${f}.css`) ?? ''), ...scoped, extraCss].join('\n');
  const tmp = mkdtempSync(join(resolve('.tmp'), 'language-selector-browser-'));
  try {
    const file = join(tmp, 'layout.mjs');
    writeFileSync(file, chunk.code);
    const mod = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as {
      render: (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
      createRawSnippet: (f: () => { render: () => string }) => unknown;
      Layout: unknown;
    };
    const renderRoute = (route: string, lang: string, dir: 'ltr' | 'rtl') => {
      (globalThis as unknown as { __langSelRoute: string }).__langSelRoute = route;
      const body = mod.render(mod.Layout, { props: { children: mod.createRawSnippet(() => ({ render: () => '<section style="padding:24px"><h1>Page</h1></section>' })) } }).body;
      return `<!doctype html><html lang="${lang}" dir="${dir}" class="so-js"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body><div id="app">${body}</div><script type="module" src="/bridge.js"></script></body></html>`;
    };
    return { renderRoute };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Multilingual starter site with English, French, and Arabic linked translations. */
function multilingualSite(): ProjectState {
  let s = fresh();
  const about = byTitle(s, 'About').id;
  const copy = (title: string) => {
    const res = applyOperations(s, [{ type: 'page.duplicate', pageId: about, title }]);
    s = res.state;
    return (res.results[0] as { pageId: string }).pageId;
  };
  const fr = copy('À propos');
  const ar = copy('حول');
  return apply(
    s,
    { type: 'page.update', pageId: fr, route: '/fr/a-propos/', language: 'fr', linkTranslationTo: about },
    { type: 'page.update', pageId: ar, route: '/ar/about/', language: 'ar', linkTranslationTo: about },
    { type: 'site.update', languageSelector: true }
  );
}

/**
 * Stress fixture: 2-character fallback code (`zz`), short RTL name (`ur` -> اردو), long regional name (`pt-BR` ->
 * Português (Brasil)), Arabic (`ar`), and a 20-character unbroken fallback tag (`zz-WWWWWWWW-MMMMMMMM`).
 */
function stressSite(): ProjectState {
  let s = fresh();
  const about = byTitle(s, 'About').id;
  const copy = (title: string) => {
    const res = applyOperations(s, [{ type: 'page.duplicate', pageId: about, title }]);
    s = res.state;
    return (res.results[0] as { pageId: string }).pageId;
  };
  const ar = copy('حول');
  const ur = copy('تعارف');
  const zz = copy('Short');
  const ptBr = copy('Sobre');
  const longCode = copy('Long');
  return apply(
    s,
    { type: 'page.update', pageId: ar, route: '/ar/about/', language: 'ar', linkTranslationTo: about },
    { type: 'page.update', pageId: ur, route: '/ur/about/', language: 'ur', linkTranslationTo: about },
    { type: 'page.update', pageId: zz, route: '/zz/about/', language: 'zz', linkTranslationTo: about },
    { type: 'page.update', pageId: ptBr, route: '/pt-br/sobre/', language: 'pt-BR', linkTranslationTo: about },
    { type: 'page.update', pageId: longCode, route: '/zz-long/about/', language: 'zz-WWWWWWWW-MMMMMMMM', linkTranslationTo: about },
    { type: 'site.update', languageSelector: true }
  );
}

interface Box {
  text: string;
  tag: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
  minWidth: string;
  minHeight: string;
}

interface InspectResult {
  checks: InspectionChecks;
  issues: InspectionIssue[];
  links: Box[];
  current: Box | null;
  sideways: number;
}

/** True when two boxes overlap by more than 0.5px on both axes. */
const boxesOverlap = (a: Box, b: Box) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

describe.skipIf(!browserInstalled)('built-in language selector at phone and desktop widths (#2836)', () => {
  let browser: Browser;
  const pages = new Map<string, string>();

  beforeAll(async () => {
    const standard = multilingualSite();
    const standardSite = await exportedSite(standard);
    for (const [key, route, lang] of [
      ['en', routeId('/about/'), 'en'],
      ['fr', routeId('/fr/a-propos/'), 'fr'],
      ['ar', routeId('/ar/about/'), 'ar']
    ] as const) {
      pages.set(key, standardSite.renderRoute(route, lang, pageDirection(standard.site, { language: lang })));
    }
    const stress = stressSite();
    const enlarged = await exportedSite(stress, '.so-language-selector { font-size: 24px; }');
    pages.set('stress-ar', enlarged.renderRoute(routeId('/ar/about/'), 'ar', 'rtl'));
    pages.set('stress-zz', enlarged.renderRoute(routeId('/zz/about/'), 'zz', 'ltr'));
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 120_000);

  afterAll(async () => {
    delete (globalThis as unknown as { __langSelRoute?: string }).__langSelRoute;
    await browser?.close();
  });

  async function inspect(key: string, width: number): Promise<InspectResult> {
    const page = await browser.newPage();
    try {
      await page.route(`${ORIGIN}/**`, (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
        if (path === '/frame') return route.fulfill({ contentType: 'text/html', body: pages.get(key)! });
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>editor</title>' });
      });
      await page.goto(`${ORIGIN}/`);
      return await page.evaluate<InspectResult>(`new Promise((done, fail) => {
        const frame = document.createElement('iframe');
        frame.name = 'so-test';
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
        Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '${width}px', height: '900px', border: '0', visibility: 'hidden', pointerEvents: 'none' });
        window.addEventListener('message', (e) => {
          if (e.data?.sessionId !== 'so-test') return;
          if (e.data.type === 'ready') frame.contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'inspect', payload: { requestId: 'r' } }, '*');
          if (e.data.type !== 'inspectResult') return;
          const doc = frame.contentDocument;
          const win = frame.contentWindow;
          const box = (el) => {
            const r = el.getBoundingClientRect();
            const s = win.getComputedStyle(el);
            return { text: el.textContent.trim(), tag: el.tagName, left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, minWidth: s.minWidth, minHeight: s.minHeight };
          };
          const currentEl = doc.querySelector('.so-language-selector__current');
          done({
            checks: e.data.payload.report.checks,
            issues: e.data.payload.report.issues,
            links: [...doc.querySelectorAll('.so-language-selector a')].map(box),
            current: currentEl ? box(currentEl) : null,
            sideways: doc.documentElement.scrollWidth - doc.documentElement.clientWidth
          });
        });
        setTimeout(() => fail(new Error('No inspection result.')), 15000);
        frame.src = '/frame';
        document.body.appendChild(frame);
      })`);
    } finally {
      await page.close();
    }
  }

  it.each([
    ['en', 320],
    ['en', 390],
    ['en', 767],
    ['fr', 390],
    ['ar', 390]
  ] as const)('gives every language link and current marker a 44×44px target without overflow on %s at %ipx', async (lang, width) => {
    const result = await inspect(lang, width);
    expect(result.links).toHaveLength(2);
    expect(result.current).not.toBeNull();
    const all = [...result.links, result.current!];
    for (const item of all) {
      expect(item.width, `${item.text} width`).toBeGreaterThanOrEqual(TAP);
      expect(item.height, `${item.text} height`).toBeGreaterThanOrEqual(TAP);
      expect(item.left, `${item.text} left`).toBeGreaterThanOrEqual(-0.5);
      expect(item.right, `${item.text} right`).toBeLessThanOrEqual(width + 0.5);
    }
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        expect(boxesOverlap(all[i], all[j]), `${all[i].text} vs ${all[j].text}`).toBe(false);
      }
    }
    expect(result.sideways).toBeLessThanOrEqual(0);
    expect(result.checks.tapTargets.checked).toBeGreaterThanOrEqual(result.links.length);
    expect(result.checks.tapTargets.failed).toBe(0);
    expect(result.issues.filter((i) => i.kind === 'small-tap-target' || i.kind === 'horizontal-overflow')).toEqual([]);
  }, 30_000);

  it.each([768, 1280])('keeps the compact 32px minimum height at %ipx', async (width) => {
    const result = await inspect('en', width);
    expect(result.links).toHaveLength(2);
    expect(result.current).not.toBeNull();
    for (const item of [...result.links, result.current!]) {
      expect(item.minHeight, `${item.text} min-height`).toBe('32px');
      expect(item.height, `${item.text} height`).toBeLessThan(44);
    }
  }, 30_000);

  it.each(['stress-ar', 'stress-zz'] as const)('handles short fallback codes and enlarged unbroken labels at 320px (%s) without overflow', async (key) => {
    const result = await inspect(key, 320);
    expect(result.links).toHaveLength(5);
    expect(result.current).not.toBeNull();
    const all = [...result.links, result.current!];
    // Short codes (`zz`, `اردو`) and the current marker still reach 44×44px, and the 20-char fallback wraps inside 320px.
    for (const item of all) {
      expect(item.width, `${item.text} width`).toBeGreaterThanOrEqual(TAP);
      expect(item.height, `${item.text} height`).toBeGreaterThanOrEqual(TAP);
      expect(item.left, `${item.text} left`).toBeGreaterThanOrEqual(-0.5);
      expect(item.right, `${item.text} right`).toBeLessThanOrEqual(320.5);
    }
    const longItem = all.find((item) => item.text === 'zz-WWWWWWWW-MMMMMMMM')!;
    expect(longItem).toBeDefined();
    expect(longItem.height, 'enlarged unbroken fallback wraps across lines').toBeGreaterThan(44);
    // Multiple rows are used when 6 items wrap at 320px.
    const rows = new Set(all.map((item) => Math.round(item.top / 10)));
    expect(rows.size).toBeGreaterThan(1);
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        expect(boxesOverlap(all[i], all[j]), `${all[i].text} vs ${all[j].text}`).toBe(false);
      }
    }
    expect(result.sideways).toBeLessThanOrEqual(0);
    expect(result.checks.tapTargets.failed).toBe(0);
    expect(result.issues.filter((i) => i.kind === 'small-tap-target' || i.kind === 'horizontal-overflow')).toEqual([]);
  }, 30_000);
});
