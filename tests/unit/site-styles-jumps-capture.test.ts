/**
 * Design captures of Site styles' jump links (Basics, Colors, Text, Buttons, Layout, Motion, Yours): the sticky strip
 * under the right column's head, in the panel as the dock holds it. Opt-in: it runs only with DESIGN_CAPTURE_DIR set,
 * and writes one PNG per state, width and appearance there (`<state>--<width>--<appearance>.png`). It never runs in CI.
 *
 *   DESIGN_CAPTURE_DIR=/abs/dir npx vitest run tests/unit/site-styles-jumps-capture.test.ts
 *   DESIGN_CAPTURE_ONLY=rest,hover narrows it to some states.
 *
 * Each capture is the top of the dock: the column's head, the strip, and the start of the theme card below it.
 */
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { PANEL_DEFAULTS, PANEL_LIMITS } from '../../src/renderer/src/lib/layout';

const OUT = process.env.DESIGN_CAPTURE_DIR ?? '';
const ONLY = (process.env.DESIGN_CAPTURE_ONLY ?? '').split(',').filter(Boolean);
const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-styles-jumps-capture.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const WIDTHS = { min: PANEL_LIMITS.right.min, default: PANEL_DEFAULTS.right, wide: 440, max: PANEL_LIMITS.right.max } as const;
const APPEARANCES = ['light', 'dark'] as const;

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  // The inspector's sheet, which the app loads with the Inspector: the strip's sticky head and base link rules are there.
  `import ${src('renderer/src/panels/Inspector.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteStyles } from ${src('renderer/src/panels/SiteStyles')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  // The dock as Editor.tsx draws it: the column's head naming the panel, then the panel.
  "window.mount = (state, width) => { flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } })); flushSync(() => createRoot(document.getElementById('root')).render(h('aside', { className: 'dock', style: { width: width + 'px', height: '760px', display: 'flex', flexDirection: 'column' } }, h('div', { id: 'dock-panel-styles', className: 'dock-panel', role: 'region', 'aria-label': 'Site styles', style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } }, h('div', { className: 'col-head' }, h('h2', { className: 'col-title', tabIndex: -1 }, 'Site styles')), h(SiteStyles))))); };"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on' || path.endsWith('.on') || /\\.on[A-Z]/.test(path)) return () => {};
      if (path === 'app.info') return Promise.resolve({ dev: false });
      return Promise.resolve(undefined);
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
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
        name: 'site-styles-jumps-capture',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Site styles did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const LINKS = '.ss-head .insp-jump button';

interface Scene {
  name: string;
  /** Puts the strip in the scene's state once the panel is mounted. */
  set: (page: Page) => Promise<void>;
}

const SCENES: Scene[] = [
  { name: 'rest', set: async () => {} },
  { name: 'hover', set: async (page) => void (await page.locator(LINKS, { hasText: 'Colors' }).hover()) },
  {
    name: 'focus',
    set: async (page) => {
      // Keyboard focus, so :focus-visible draws: the first link takes it from the column's head.
      await page.locator('.col-title').focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe('Colors');
    }
  },
  {
    name: 'focus-current',
    set: async (page) => {
      // The first Tab stop is the current link: the focus ring and the current bar together.
      await page.locator('.col-title').focus();
      await page.keyboard.press('Tab');
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe('Basics');
    }
  },
  {
    name: 'wrap',
    set: async (page) => {
      // A strip too narrow for one row, as larger text makes it: whole rows packed left, the current mark with its own
      // row. Text is current, so its bar sits on the upper row.
      await page.evaluate(() => void ((document.querySelector('.dock') as HTMLElement).style.width = '240px'));
      await page.locator(LINKS, { hasText: /^Text$/ }).click();
      await page.mouse.move(2, 740);
      await expect.poll(() => page.locator(`${LINKS}[aria-current="location"]`).textContent()).toBe('Text');
    }
  },
  {
    name: 'current-yours',
    set: async (page) => {
      await page.locator(LINKS, { hasText: 'Yours' }).click();
      await page.mouse.move(2, 740);
      await expect.poll(() => page.locator(`${LINKS}[aria-current="location"]`).textContent()).toBe('Yours');
    }
  },
  {
    name: 'current-text',
    set: async (page) => {
      await page.locator(LINKS, { hasText: /^Text$/ }).click();
      await page.mouse.move(2, 740);
      await expect.poll(() => page.locator(`${LINKS}[aria-current="location"]`).textContent()).toBe('Text');
    }
  }
];

describe.skipIf(!OUT || !browserInstalled)('design captures of Site styles’ jump links', { timeout: 600_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    mkdirSync(OUT, { recursive: true });
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  it('captures every state, width and appearance', async () => {
    const scenes = SCENES.filter((s) => !ONLY.length || ONLY.includes(s.name));
    const state = JSON.stringify(createStarterState('business', 'Test Studio', false));
    let written = 0;
    for (const appearance of APPEARANCES) {
      for (const [label, width] of Object.entries(WIDTHS)) {
        // Only the rest state is swept across every width; the rest are drawn at the default width and the narrowest,
        // and the wrapped strip (which sets its own width) once.
        for (const scene of scenes.filter((s) => s.name === 'rest' || label === 'default' || (label === 'min' && s.name !== 'wrap'))) {
          const context = await browser.newContext({
            viewport: { width: 620, height: 800 },
            deviceScaleFactor: 2,
            reducedMotion: 'reduce'
          });
          const page = await context.newPage();
          const errors: string[] = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await page.route(`${SITE}/**`, (route) => {
            const path = new URL(route.request().url()).pathname;
            if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
            if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
            return route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><html data-appearance="${appearance}"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="margin:0;background:var(--bg)"><div id="root"></div><script>${BRIDGE}window.__packs = ${packs};</script><script src="/app.js"></script></body></html>`
            });
          });
          await page.goto(`${SITE}/`);
          await page.evaluate(`window.mount(${state}, ${width})`);
          await expect.poll(() => page.locator(LINKS).count()).toBe(7);
          await page.evaluate(() => document.fonts.ready);
          await scene.set(page);
          await page.waitForTimeout(150);
          const dock = await page.locator('.dock').boundingBox();
          const head = await page.locator('.ss-head').boundingBox();
          if (!dock || !head) throw new Error('the dock did not draw');
          if (process.env.DESIGN_CAPTURE_DEBUG)
            console.log(
              scene.name,
              label,
              await page.evaluate(() =>
                [...document.querySelectorAll('.ss-jump-label')]
                  .map((e) => {
                    const r = e.getBoundingClientRect();
                    return `${e.textContent}:${r.left.toFixed(1)}-${r.right.toFixed(1)} ${getComputedStyle(e).fontSize}`;
                  })
                  .join(' ')
              )
            );
          const file = resolve(OUT, `${scene.name}--${label}-${width}--${appearance}.png`);
          await page.screenshot({ path: file, clip: { x: 0, y: 0, width: dock.width, height: head.y + head.height + 56 } });
          expect(errors, `${scene.name} ${label} ${appearance}`).toEqual([]);
          await context.close();
          written++;
        }
      }
    }
    const pngs = readdirSync(OUT).filter((f) => f.endsWith('.png'));
    expect(pngs.length).toBeGreaterThanOrEqual(written);
  });
});
