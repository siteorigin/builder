/**
 * Who can see the site's four choices hold their labels at every dock width (#2909): none is clipped by its option or
 * touches the tray's border, whichever is chosen. The real fields and stylesheets, in a real browser.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Imported only so a change to the section or its styles reaches this test through the import graph (test:changed runs the tests
// a branch's changes reach). The page reads the stylesheets from disk below, and the section is bundled.
import '../../src/renderer/src/styles/tokens.css?raw';
import '../../src/renderer/src/styles/reset.css?raw';
import '../../src/renderer/src/styles/primitives.css?raw';
import '../../src/renderer/src/panels/SiteStyles.css?raw';
import sectionSource from '../../src/renderer/src/panels/SiteVisibility.tsx?raw';
import { PANEL_DEFAULTS, PANEL_LIMITS } from '../../src/renderer/src/lib/layout';
import { controlHeights } from './control-heights';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-visibility.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const LABELS = ['Public', 'Coming soon', 'Maintenance', 'Password protected'];

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteVisibilityFields } from ${renderer('panels/SiteVisibility')};`,
  'function App() {',
  "  const [visibility, setVisibility] = useState('public');",
  "  const site = { language: 'en', pageOrder: [], visibility };",
  "  return h('div', { className: 'ss' }, h('div', { className: 'section-body' },",
  '    h(SiteVisibilityFields, { site, onChange: (patch) => patch.visibility && setVisibility(patch.visibility) })));',
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = () => new Proxy(function () {}, { get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any()), apply: () => any() });
  window.builder = any();
`;

const read = (n: string) => readFileSync(resolve(`src/renderer/src/${n}.css`), 'utf8');
// The app's own layer order, which decides whether the section's rules beat the shared segmented control's.
const layers = /^@layer [\w, ]+;$/m.exec(read('styles/index'))?.[0];
if (!layers) throw new Error('styles/index.css no longer declares the layer order');
const css = [layers, ...['styles/tokens', 'styles/reset', 'styles/primitives', 'panels/SiteStyles'].map(read)].join('\n');
if (!sectionSource.includes('site-visibility-mode')) throw new Error('The section no longer names its choice');

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'site-visibility',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The section did not bundle');
  return chunk.code;
}

/** Each option as drawn: its room above and below its words inside the tray's border, and whether they fit in it. */
const MEASURE = `(() => {
  const tray = document.querySelector('#site-visibility-mode .segmented');
  const t = tray.getBoundingClientRect();
  const border = parseFloat(getComputedStyle(tray).borderTopWidth);
  return [...tray.querySelectorAll('button')].map((b) => {
    const r = b.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(b.querySelector('.seg-label').firstChild);
    const lines = [...range.getClientRects()];
    const top = Math.min(...lines.map((l) => l.top));
    const bottom = Math.max(...lines.map((l) => l.bottom));
    const left = Math.min(...lines.map((l) => l.left));
    const right = Math.max(...lines.map((l) => l.right));
    return {
      label: b.textContent,
      checked: b.getAttribute('aria-checked'),
      bordered: getComputedStyle(b).boxShadow.includes('inset'),
      inDock: t.left >= 0 && t.right <= document.documentElement.clientWidth,
      above: top - r.top,
      below: r.bottom - bottom,
      beside: Math.min(left - r.left, r.right - right),
      inTray: r.top >= t.top + border && r.bottom <= t.bottom - border && r.left >= t.left + border && r.right <= t.right - border
    };
  });
})()`;

/** The focused option's ring: whether it stays within the tray's border, and the other options it is drawn over. */
const RING = `(() => {
  const tray = document.querySelector('#site-visibility-mode .segmented');
  const el = document.activeElement;
  const s = getComputedStyle(el);
  const width = s.outlineStyle === 'none' ? 0 : parseFloat(s.outlineWidth);
  const reach = width + parseFloat(s.outlineOffset);
  const r = el.getBoundingClientRect();
  const ring = { top: r.top - reach, bottom: r.bottom + reach, left: r.left - reach, right: r.right + reach };
  const t = tray.getBoundingClientRect();
  const border = parseFloat(getComputedStyle(tray).borderTopWidth);
  const over = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  return {
    label: el.textContent,
    width,
    inTray: ring.top >= t.top + border - 0.5 && ring.bottom <= t.bottom - border + 0.5 && ring.left >= t.left + border - 0.5 && ring.right <= t.right - border + 0.5,
    covers: [...tray.querySelectorAll('button')].filter((b) => b !== el && over(ring, b.getBoundingClientRect())).map((b) => b.textContent)
  };
})()`;

interface Ring {
  label: string;
  width: number;
  inTray: boolean;
  covers: string[];
}

interface Option {
  label: string;
  checked: string;
  bordered: boolean;
  inDock: boolean;
  above: number;
  below: number;
  beside: number;
  inTray: boolean;
}

describe.skipIf(!browserInstalled)('Who can see the site fits its dock', { timeout: 30_000 }, () => {
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    let script: string;
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body style="margin:0"><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  it.each([PANEL_LIMITS.right.min, PANEL_DEFAULTS.right])(
    'shows every label inside its option at a %i px dock, whichever is chosen',
    async (width) => {
      // The dock, less the room a classic scrollbar takes from it.
      await page.setViewportSize({ width: width - 16, height: 900 });
      for (const chosen of LABELS) {
        await page.getByRole('radio', { name: chosen, exact: true }).click();
        const options = (await page.evaluate(MEASURE)) as Option[];
        expect(options.map((o) => o.label)).toEqual(LABELS);
        for (const o of options) {
          const where = `${o.label}, with ${chosen} chosen`;
          expect(o.checked, where).toBe(String(o.label === chosen));
          // The tray's border is the one edge; the chosen option is marked by its face, not a ring of its own (#2988).
          expect(o.bordered, where).toBe(false);
          expect(o.inDock, where).toBe(true);
          expect(o.inTray, where).toBe(true);
          expect(o.above, where).toBeGreaterThanOrEqual(3);
          expect(o.below, where).toBeGreaterThanOrEqual(3);
          expect(o.beside, where).toBeGreaterThanOrEqual(4);
        }
      }
      expect(errors).toEqual([]);
    }
  );

  it('keeps a focused option’s ring inside the tray and off the options beside it, the arrows going in reading order', async () => {
    await page.setViewportSize({ width: PANEL_LIMITS.right.min - 16, height: 900 });
    await page.getByRole('radio', { name: 'Public', exact: true }).click();
    // From the keyboard, so the ring shows.
    for (const [index, key] of ['ArrowRight', 'ArrowDown', 'ArrowRight', 'ArrowRight'].entries()) {
      await page.keyboard.press(key);
      const ring = (await page.evaluate(RING)) as Ring;
      expect(ring.label).toBe(LABELS[(index + 1) % LABELS.length]);
      expect(ring.width).toBeGreaterThanOrEqual(2);
      expect(ring.inTray, ring.label).toBe(true);
      expect(ring.covers, ring.label).toEqual([]);
    }
    expect(errors).toEqual([]);
  });

  it('breaks a word too long for its option, as in a wide fallback font, rather than letting it spill', async () => {
    await page.setViewportSize({ width: PANEL_LIMITS.right.min - 16, height: 900 });
    await page.addStyleTag({ content: '#site-visibility-mode .segmented button { font-size: 24px; }' });
    for (const chosen of LABELS) {
      await page.getByRole('radio', { name: chosen, exact: true }).click();
      for (const o of (await page.evaluate(MEASURE)) as Option[]) {
        expect(o.inDock, o.label).toBe(true);
        expect(o.inTray, o.label).toBe(true);
        expect(o.above, o.label).toBeGreaterThanOrEqual(0);
        expect(o.below, o.label).toBeGreaterThanOrEqual(0);
        expect(o.beside, o.label).toBeGreaterThanOrEqual(0);
      }
    }
    expect(errors).toEqual([]);
  });

  it('draws the password’s button as tall as its field (#3389)', async () => {
    await page.setViewportSize({ width: PANEL_DEFAULTS.right, height: 900 });
    await page.getByRole('radio', { name: 'Password protected', exact: true }).click();
    expect(await controlHeights(page.getByTestId('site-password'))).toEqual([30, 30]);
    expect(errors).toEqual([]);
  });
});
