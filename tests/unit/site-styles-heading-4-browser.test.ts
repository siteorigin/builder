/**
 * Heading 4 in Site styles, in a real browser (#4183): Foundation's Heading 4 is listed after Heading 3 with the same
 * controls, says which sections use it and where, shows its size as relative to the text around it and its font as that text's,
 * and the type scale comparison and its size-order warnings take it as the heading after Heading 3.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { PANEL_DEFAULTS } from '../../src/renderer/src/lib/layout';
// The panel reaches the page through the bundle alone: imported here too, so a change to it runs this file.
import '../../src/renderer/src/panels/SiteStyles.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-styles-heading-4.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteStyles } from ${src('renderer/src/panels/SiteStyles')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  // The panel as the dock holds it, at the width the test names.
  "window.mount = (state, width) => { flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } })); flushSync(() => createRoot(document.getElementById('root')).render(h('aside', { className: 'dock', style: { width: width + 'px', height: '860px', display: 'flex', flexDirection: 'column' } }, h('div', { className: 'dock-panel', style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } }, h(SiteStyles))))); };"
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
        name: 'site-styles-heading-4',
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

describe.skipIf(!browserInstalled)('Heading 4 in Site styles (#4183)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 600, height: 900 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${packs};</script><script src="/app.js"></script></body>`
      });
    });
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  /** Site styles shows one section at a time, chosen from its list (#6719): back to the list first when another is open. */
  const showSection = async (id: string) => {
    if (await page.locator(`#site-styles-section-${id}`).isVisible()) return;
    const back = page.locator('.ss-section:not([hidden]) .ss-back');
    if (await back.count()) await back.click();
    await page.locator(`#site-styles-row-${id}`).click();
  };
  /** The panel on its Text section, for a site. */
  const openText = async (state: ProjectState) => {
    await page.evaluate(`window.mount(${JSON.stringify(state)}, ${PANEL_DEFAULTS.right})`);
    await showSection('tok-text');
  };
  const row = () => page.locator('#site-styles-panel-tok-text .ss-text[data-token-id="text.h4"]');

  it('lists Heading 4 after Heading 3, relative to the text around it and in its font, saying which sections use it', async () => {
    await openText(createStarterState('business', 'Test Studio', false));
    const ids = await page
      .locator('#site-styles-panel-tok-text .ss-text')
      .evaluateAll((els) =>
        (els as unknown as Array<{ getAttribute(n: string): string | null }>).map((e) => e.getAttribute('data-token-id'))
      );
    expect(ids.indexOf('text.h4')).toBe(ids.indexOf('text.h3') + 1);
    expect(await row().locator('.ss-text-meta').textContent()).toBe("1.05× the surrounding text, semibold, the surrounding text's font");
    await row().locator('.ss-text-toggle').click();
    // Rich text draws it, so the sections that show rich text are the ones that use it (#6934).
    await expect.poll(() => row().locator('.ss-reach .ss-theme-use').allTextContents()).toEqual(['Used by 2 sections:']);
    expect(await row().locator('.ss-reach li').allTextContents()).toEqual(['Content with image on Home and About', 'FAQ on Contact']);
    // The same fields as Heading 3: font, size, weight, case, line height and letter spacing.
    const labels = (id: string) =>
      page.locator(`#site-styles-panel-tok-text .ss-text[data-token-id="${id}"] .ss-field-name label`).evaluateAll((els) =>
        (els as unknown as Array<{ childNodes: ArrayLike<{ nodeType: number; textContent: string | null }> }>).map((e) =>
          [...Array.from(e.childNodes)]
            .filter((n) => n.nodeType === 3)
            .map((n) => n.textContent)
            .join('')
        )
      );
    // One row opens at a time: Heading 4's fields, then Heading 3's.
    const h4 = await labels('text.h4');
    await page.locator('#site-styles-panel-tok-text .ss-text[data-token-id="text.h3"] .ss-text-toggle').click();
    expect(h4).toEqual(await labels('text.h3'));
    // Font, size, weight, case, line height, letter spacing, and its OpenType features and variable axes (#4527).
    expect(h4).toHaveLength(8);
    // Its font is the text's around it, one choice among the fonts; its size is the CSS it is written in, not pixels.
    await row().locator('.ss-text-toggle').click();
    const font = row().locator('select').first();
    expect(await font.inputValue()).toBe('inherit');
    expect(await font.locator('option:checked').textContent()).toBe("Surrounding text's font");
    expect(await font.locator('option').count()).toBeGreaterThan(1);
    expect(await row().getByLabel('Heading 4 size as CSS').inputValue()).toBe('1.05em');
    const kase = row().locator('select').nth(2);
    expect(await kase.inputValue()).toBe('inherit');
    expect(await kase.locator('option:checked').textContent()).toBe("Surrounding text's case");
  });

  it('compares Heading 4 after Heading 3, worked out from Body, and says when it is bigger than Heading 3', async () => {
    const s = createStarterState('business', 'Test Studio', false);
    await openText(s);
    await page.getByTestId('ss-scale-fold').click();
    await page.locator('.ss-scale-exact > summary').click();
    const rows = page.locator('.ss-type-specimen tbody tr');
    const names = await rows.locator('th').allTextContents();
    expect(names.indexOf('Heading 4')).toBe(names.indexOf('Heading 3') + 1);
    // Body is 16px in Foundation at both widths, so its Heading 4 is 16.8px.
    expect(await rows.nth(names.indexOf('Heading 4')).locator('.ss-type-px').allTextContents()).toEqual(['16.8px', '16.8px']);
    expect(await page.locator('.ss-scale-warn').count()).toBe(0);

    const big = structuredClone(s);
    big.tokens.overrides['text.h4'] = { family: 'inherit', size: '3em', lineHeight: 'inherit', weight: 600, tracking: 'inherit' };
    await page.evaluate(
      'document.getElementById("root").remove(); const r = document.createElement("div"); r.id = "root"; document.body.append(r);'
    );
    await openText(big);
    await expect
      .poll(() => page.locator('.ss-scale-warn li').allTextContents())
      .toEqual(['On a phone, Heading 4 is bigger than Heading 3.', 'On a desktop, Heading 4 is bigger than Heading 3.']);

    // A Body in em is worked out from the page's 16px first: Heading 4 is then 1.05 times its 24px, bigger than Heading 3.
    const emBody = structuredClone(s);
    emBody.tokens.overrides['text.body'] = {
      family: { token: 'font.body' },
      size: '1.5em',
      lineHeight: '1.6',
      weight: 400,
      tracking: '0em'
    };
    await page.evaluate(
      'document.getElementById("root").remove(); const r = document.createElement("div"); r.id = "root"; document.body.append(r);'
    );
    await openText(emBody);
    await page.getByTestId('ss-scale-fold').click();
    await page.locator('.ss-scale-exact > summary').click();
    const emRows = page.locator('.ss-type-specimen tbody tr');
    const emNames = await emRows.locator('th').allTextContents();
    expect(await emRows.nth(emNames.indexOf('Heading 4')).locator('.ss-type-px').allTextContents()).toEqual(['25.2px', '25.2px']);
    expect(await page.locator('.ss-scale-warn li').allTextContents()).toContain('On a desktop, Heading 4 is bigger than Heading 3.');
  });
});
