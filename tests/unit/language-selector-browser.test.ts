/**
 * The visitor's built-in language selector at phone and desktop widths (#2836), in a real browser as the instrumented
 * layout prerenders it, measured by the preview's own readability checks (src/runtime/bridge/readability.js): every link in
 * `.so-language-selector` meets the 44×44px tap-target minimum below 768px without horizontal overflow or overlapping
 * boxes, in LTR and RTL, while staying compact (32px minimum height) at tablet and desktop widths.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { compile } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { InspectionChecks, InspectionIssue } from '../../src/shared/inspection';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, routeId } from '@generator/index';
import { pageDirection } from '@shared/languages';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://lang-selector.test';
const TARGET_DESC = { ctx: 'page:p', node: 'lang-selector', items: '' } as const;

const fresh = () => createStarterState('business', 'Test Studio', false);
const apply = (s: ProjectState, ...ops: Parameters<typeof applyOperations>[1]) => applyOperations(s, ops).state;
const byTitle = (s: ProjectState, title: string) => Object.values(s.pages).find((p) => p.title === title)!;

/** Prerender the instrumented `+layout.svelte` and collect only the CSS files it actually imports. */
async function exportedSite(
  state: ProjectState,
  opts: { beforeCss?: string; afterCss?: string } = {}
): Promise<{ renderRoute: (route: string, lang: string, dir: 'ltr' | 'rtl') => string }> {
  const files = generateProject(state, { instrument: true });
  mkdirSync(resolve('.tmp'), { recursive: true });
  const GEN = '\0gen:';
  const importedCss: string[] = [];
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
          if (id.startsWith('@fontsource') || id === 'virtual:siteorigin-bridge') return '\0empty';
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
          if (id === '\0$app/state')
            return "export const page = { get route() { return { id: globalThis.__langSelRoute }; }, get url() { return new URL('http://lang-selector.test' + globalThis.__langSelRoute); } };";
          if (id === '\0$app/navigation')
            return 'export const afterNavigate = () => {}; export const onNavigate = () => {}; export const beforeNavigate = () => {}; export const snapshot = () => {};';
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          if (path.endsWith('.css')) {
            importedCss.push(files.get(path) ?? '');
            return { code: '', moduleType: 'js' };
          }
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The layout did not bundle');
  const scoped = [...files]
    .filter(([path]) => path.startsWith('src/') && path.endsWith('.svelte'))
    .map(([path, source]) => compile(source, { filename: path, generate: 'client', runes: true }).css?.code ?? '');
  const css = [opts.beforeCss ?? '', ...importedCss, ...scoped, opts.afterCss ?? ''].join('\n');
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
      const body = mod
        .render(mod.Layout, {
          props: { children: mod.createRawSnippet(() => ({ render: () => '<section style="padding:24px"><h1>Page</h1></section>' })) }
        })
        .body.replace(
          '<nav class="so-language-selector"',
          `<nav data-so-ctx="${TARGET_DESC.ctx}" data-so-node="${TARGET_DESC.node}" class="so-language-selector"`
        );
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
 * Português (Brasil)), Arabic (`ar`), and a 20-character fallback tag (`zz-WWWWWWWW-MMMMMMMM`).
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
  lang: string | null;
  dir: string | null;
  href: string | null;
  hreflang: string | null;
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
  minWidth: string;
  minHeight: string;
  lineRects: Array<{ left: number; right: number; top: number; bottom: number }>;
}

interface InspectResult {
  viewportWidth: number;
  docDir: string;
  checks: InspectionChecks;
  issues: InspectionIssue[];
  links: Box[];
  currentCount: number;
  current: Box | null;
  itemTops: number[];
  sideways: number;
}

/** True when two boxes overlap by more than 0.5px on both axes. */
const boxesOverlap = (a: Box, b: Box) =>
  Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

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
    // Negative control: a page that overrides one link back to 32px proves bridge inspection catches selector regressions.
    const shrunk = await exportedSite(standard, { afterCss: '.so-language-selector a[hreflang="fr"] { min-height: 32px; height: 32px; }' });
    pages.set('shrunk-en', shrunk.renderRoute(routeId('/about/'), 'en', 'ltr'));
    // Theme override control: targeted `.so-language-selector a` after `site.css` still wins over the phone rule.
    const themed = await exportedSite(standard, { afterCss: '.so-language-selector a { min-height: 52px; }' });
    pages.set('themed-en', themed.renderRoute(routeId('/about/'), 'en', 'ltr'));
    // Stress fixture: hostile generic nav/reset rules before `site.css`, `overflow-wrap: normal` on body, and 48px
    // selector text on `zz-WWWWWWWW-MMMMMMMM` so a single 8-char segment exceeds the 320px row and requires wrapping.
    const stress = stressSite();
    const stressRendered = await exportedSite(stress, {
      beforeCss:
        '*, *::before, *::after { box-sizing: content-box; } nav ul { width: 100%; } nav { white-space: nowrap; } nav a { min-height: 32px; }',
      afterCss:
        'body { overflow-wrap: normal; } .so-language-selector { font-family: monospace; } .so-language-selector [lang="zz-WWWWWWWW-MMMMMMMM"] { font-size: 48px; }'
    });
    pages.set('stress-ar', stressRendered.renderRoute(routeId('/ar/about/'), 'ar', 'rtl'));
    pages.set('stress-zz', stressRendered.renderRoute(routeId('/zz/about/'), 'zz', 'ltr'));
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 120_000);

  afterAll(async () => {
    delete (globalThis as unknown as { __langSelRoute?: string }).__langSelRoute;
    await browser?.close();
  });

  async function inspect(key: string, width: number, scoped = true): Promise<InspectResult> {
    const page = await browser.newPage();
    try {
      await page.route(`${ORIGIN}/**`, (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
        if (path === '/frame') return route.fulfill({ contentType: 'text/html', body: pages.get(key)! });
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>editor</title>' });
        return route.fulfill({ status: 404, body: '' });
      });
      const payload = scoped ? { requestId: 'r', targets: [TARGET_DESC] } : { requestId: 'r' };
      const errors: string[] = [];
      page.on('pageerror', (err) => errors.push(err.message));
      await page.goto(`${ORIGIN}/`);
      const res = await page.evaluate<InspectResult>(`new Promise((done, fail) => {
        const frame = document.createElement('iframe');
        frame.name = 'so-test';
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
        Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '${width}px', height: '900px', border: '0', visibility: 'hidden', pointerEvents: 'none' });
        const finish = (fn, arg) => { clearTimeout(timer); window.removeEventListener('message', onMsg); fn(arg); };
        const onMsg = (e) => {
          if (e.source !== frame.contentWindow || e.data?.sessionId !== 'so-test') return;
          if (e.data.type === 'ready') frame.contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'inspect', payload: ${JSON.stringify(payload)} }, '*');
          if (e.data.type !== 'inspectResult' || e.data.payload?.requestId !== 'r') return;
          const report = e.data.payload.report;
          if (report?.error) return finish(fail, new Error(report.error));
          const doc = frame.contentDocument;
          const win = frame.contentWindow;
          const box = (el) => {
            const r = el.getBoundingClientRect();
            const s = win.getComputedStyle(el);
            const range = doc.createRange();
            range.selectNodeContents(el);
            const lineRects = [...range.getClientRects()].map((lr) => ({ left: lr.left, right: lr.right, top: lr.top, bottom: lr.bottom }));
            return { text: el.textContent.trim(), lang: el.getAttribute('lang'), dir: el.getAttribute('dir'), href: el.getAttribute('href'), hreflang: el.getAttribute('hreflang'), left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, minWidth: s.minWidth, minHeight: s.minHeight, lineRects };
          };
          const currents = [...doc.querySelectorAll('.so-language-selector [aria-current="page"]')];
          finish(done, {
            viewportWidth: report.viewportWidth,
            docDir: doc.documentElement.dir,
            checks: report.checks,
            issues: report.issues,
            links: [...doc.querySelectorAll('.so-language-selector a')].map(box),
            currentCount: currents.length,
            current: currents[0] ? box(currents[0]) : null,
            itemTops: [...doc.querySelectorAll('.so-language-selector__list > li')].map((li) => Math.round(li.getBoundingClientRect().top)),
            sideways: doc.documentElement.scrollWidth - doc.documentElement.clientWidth
          });
        };
        const timer = setTimeout(() => finish(fail, new Error('No inspection result.')), 15000);
        window.addEventListener('message', onMsg);
        frame.src = '/frame';
        document.body.appendChild(frame);
      })`);
      expect(errors).toEqual([]);
      return res;
    } finally {
      await page.close();
    }
  }

  it.each([
    ['en', 320, 'ltr', 'English', ['/ar/about/', '/fr/a-propos/']],
    ['en', 390, 'ltr', 'English', ['/ar/about/', '/fr/a-propos/']],
    ['en', 767, 'ltr', 'English', ['/ar/about/', '/fr/a-propos/']],
    ['fr', 390, 'ltr', 'Français', ['/about/', '/ar/about/']],
    ['ar', 390, 'rtl', 'العربية', ['/about/', '/fr/a-propos/']]
  ] as const)(
    'gives every language link and current marker a 44×44px target without overflow on %s at %ipx',
    async (lang, width, dir, currentLabel, expectedHrefs) => {
      const result = await inspect(lang, width);
      expect(result.viewportWidth).toBe(width);
      expect(result.docDir).toBe(dir);
      expect(result.currentCount).toBe(1);
      expect(result.current).toMatchObject({ text: currentLabel, lang, dir });
      expect(result.links.map((l) => l.href).sort()).toEqual([...expectedHrefs]);
      const all = [...result.links, result.current!];
      for (const item of all) {
        expect(item.width, `${item.text} width`).toBeGreaterThanOrEqual(44);
        expect(item.height, `${item.text} height`).toBeGreaterThanOrEqual(44);
        expect(item.left, `${item.text} left`).toBeGreaterThanOrEqual(-0.5);
        expect(item.right, `${item.text} right`).toBeLessThanOrEqual(width + 0.5);
      }
      for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) {
          expect(boxesOverlap(all[i], all[j]), `${all[i].text} vs ${all[j].text}`).toBe(false);
        }
      }
      expect(result.sideways).toBeLessThanOrEqual(0);
      expect(result.checks.tapTargets.checked).toBe(result.links.length);
      expect(result.checks.tapTargets.failed).toBe(0);
      expect(result.checks.tapTargets.skipped).toBeUndefined();
      expect(result.checks.tapTargets.incomplete).toBeUndefined();
      expect(result.issues.filter((i) => i.kind === 'small-tap-target' || i.kind === 'horizontal-overflow')).toEqual([]);
    },
    30_000
  );

  it('catches a 32px selector link regression through the bridge and still lets targeted theme CSS override height', async () => {
    const shrunk = await inspect('shrunk-en', 390);
    expect(shrunk.checks.tapTargets.checked).toBe(2);
    expect(shrunk.checks.tapTargets.failed).toBe(1);
    expect(shrunk.issues.filter((i) => i.kind === 'small-tap-target')).toHaveLength(1);
    const themed = await inspect('themed-en', 390);
    for (const link of themed.links) expect(link.height).toBeGreaterThanOrEqual(52);
  }, 30_000);

  it.each([768, 1280])(
    'keeps the compact 32px minimum height at %ipx',
    async (width) => {
      const result = await inspect('en', width);
      expect(result.viewportWidth).toBe(width);
      expect(result.links).toHaveLength(2);
      expect(result.current).not.toBeNull();
      for (const item of [...result.links, result.current!]) {
        expect(item.minHeight, `${item.text} min-height`).toBe('32px');
        expect(item.height, `${item.text} height`).toBeLessThan(44);
      }
    },
    30_000
  );

  it('expands narrow codes (`zz`), resists generic nav rules, and wraps enlarged unbroken segments at 320px without overflow', async () => {
    // Precondition: at tablet width `zz` is naturally narrower than 43.5px, so 44px on phone depends on `min-width: 44px`.
    const tablet = await inspect('stress-ar', 768);
    const naturalZz = tablet.links.find((l) => l.text === 'zz')!;
    expect(naturalZz.width).toBeLessThan(43.5);

    for (const key of ['stress-ar', 'stress-zz'] as const) {
      const result = await inspect(key, 320);
      expect(result.viewportWidth).toBe(320);
      expect(result.links).toHaveLength(5);
      expect(result.currentCount).toBe(1);
      const all = [...result.links, result.current!];
      for (const item of all) {
        expect(item.minWidth, `${item.text} min-width`).toBe('44px');
        expect(item.width, `${item.text} width`).toBeGreaterThanOrEqual(44);
        expect(item.height, `${item.text} height`).toBeGreaterThanOrEqual(44);
        expect(item.left, `${item.text} left`).toBeGreaterThanOrEqual(-0.5);
        expect(item.right, `${item.text} right`).toBeLessThanOrEqual(320.5);
      }
      // Enlarged `zz-WWWWWWWW-MMMMMMMM` must break across multiple lines inside its box even with `body { overflow-wrap: normal }` and `nav { white-space: nowrap }`.
      const longItem = all.find((item) => item.text === 'zz-WWWWWWWW-MMMMMMMM')!;
      expect(longItem.lineRects.length, 'enlarged label wraps across lines').toBeGreaterThan(1);
      for (const rect of longItem.lineRects) {
        expect(rect.left).toBeGreaterThanOrEqual(longItem.left - 0.5);
        expect(rect.right).toBeLessThanOrEqual(longItem.right + 0.5);
      }
      // List items wrap across multiple rows.
      expect(new Set(result.itemTops).size).toBeGreaterThan(1);
      for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) {
          expect(boxesOverlap(all[i], all[j]), `${all[i].text} vs ${all[j].text}`).toBe(false);
        }
      }
      expect(result.sideways).toBeLessThanOrEqual(0);
      expect(result.checks.tapTargets.checked).toBe(result.links.length);
      expect(result.checks.tapTargets.failed).toBe(0);
      expect(result.checks.tapTargets.skipped).toBeUndefined();
      expect(result.checks.tapTargets.incomplete).toBeUndefined();
      expect(result.issues.filter((i) => i.kind === 'small-tap-target' || i.kind === 'horizontal-overflow')).toEqual([]);
    }
  }, 30_000);
});
