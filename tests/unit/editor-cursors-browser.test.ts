/**
 * The cursor over the editor (#5750), in a real browser with every stylesheet of the renderer: the arrow on what
 * operates it (buttons, menu items, rows, disclosures), the hand on a link that opens the browser and never on one
 * that is off, a drag's own cursor on sliders and drag handles; and in the canvas, the arrow on the editor's chrome
 * whatever cursor the site sets, while Preview keeps the site's.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mediaCueMarkup } from '@generator/media-cue';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://cursors.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

/** Every stylesheet of the renderer, the app's entry first, so each component's rules meet the others' as they do there. */
const sheets = (dir: string): string[] =>
  readdirSync(resolve(dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sheets(join(dir, e.name)) : e.name.endsWith('.css') ? [join(dir, e.name)] : []
  );

/** The layer order the app's page declares ahead of every stylesheet (src/renderer/index.html). */
const LAYERS = /<style>(@layer [^<]*)<\/style>/.exec(readFileSync(resolve('src/renderer/index.html'), 'utf8'))?.[1] ?? '';

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  ...sheets('src/renderer/src').map((f) => `import ${JSON.stringify(resolve(f))};`),
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { useMenu } from ${renderer('components/ui')};`,
  `import { LinkedText } from ${renderer('components/LinkedText')};`,
  `import { ConfirmHost } from ${renderer('components/ConfirmDialog')};`,
  `import { HostLink } from ${renderer('panels/HostPanelParts')};`,
  `import { confirmOpenExternal } from ${renderer('lib/open-external')};`,
  'function Controls() {',
  '  const menu = useMenu();',
  '  window.openMenu = () => menu.open(20, 20, [',
  "    { label: 'Rename' },",
  "    { label: 'Open in browser', external: true },",
  "    { label: 'Open without an address', external: true, disabled: true }",
  '  ]);',
  "  return h('div', null,",
  "    h('p', null, h(LinkedText, { text: 'Read the guide in Site details', links: [",
  "      { words: 'Read the guide', external: true, run: () => {} }, { words: 'Site details', run: () => {} }] })),",
  "    h(HostLink, { url: 'https://example.com' }, 'Open the dashboard'),",
  "    h(HostLink, { url: 'https://example.com', disabled: true }, 'Not yet'),",
  '    menu.node);',
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(Controls), h(ConfirmHost))));",
  "window.ask = () => confirmOpenExternal({ kind: 'web', href: 'https://example.com/', target: 'https://example.com/' });",
  "window.askEmail = () => confirmOpenExternal({ kind: 'email', href: 'mailto:a@example.com', target: 'a@example.com' });"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
`;

/** Controls as their components draw them, by class: each `data-at` is one the test points at. */
const MARKUP = `
  <button class="btn" data-at="button">Save</button>
  <button class="icon-btn" data-at="icon-button">x</button>
  <button class="link-btn" data-at="link-button">Show all</button>
  <div class="entry-list-row" role="option" data-at="row">Entry</div>
  <button class="review-thread" disabled data-at="blocked-row">Thread</button>
  <details><summary data-at="disclosure">More</summary>Inside</details>
  <label class="paste-pick" data-at="choice"><input type="checkbox">Colour</label>
  <a href="https://example.com/" data-at="anchor">A page</a>
  <a href="https://example.com/" aria-disabled="true" data-at="anchor-off">A page</a>
  <fieldset disabled><button class="link-btn" data-external-link data-at="link-in-fieldset">Docs</button></fieldset>
  <div class="layers-tree"><div class="list-item layer-row" draggable="true"><span class="layer-kind" data-at="layer-glyph">G</span><span data-at="layer-name">Heading</span></div></div>
  <div class="color-pop-track" style="width:200px" data-at="colour-slider"></div>
  <input type="range" data-at="slider">
  <input type="range" disabled data-at="slider-off">
  <div class="frame-timeline" style="width:200px"><div class="frame-thumb" role="option" data-at="scrubber">1</div></div>
  <div contenteditable="true" style="user-select:text"><a href="https://example.com/" data-at="edited-link">Linked words</a></div>
  <div class="style-row" data-prop="opacity"><div class="style-label" data-at="scrub-name">Opacity</div><span data-scrub><input value="1"></span></div>
  <div class="style-row" data-prop="width"><div class="style-label" data-at="scrub-name-off">Width</div><span data-scrub><input value="1" disabled></span></div>
  <div class="token-expr"><div contenteditable="true" style="user-select:text"><span class="token-chip" data-at="token">Space</span></div></div>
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
        name: 'editor-cursors',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the controls did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

/** The styles of the link field and formatting toolbar, which their shadow roots hold (the module needs a window). */
const CHROME_CSS = /export const CHROME_CSS = `([^`]*)`/.exec(readFileSync(resolve('src/runtime/bridge/chrome.js'), 'utf8'))?.[1] ?? '';

/** What `cursorOf` reads of the page's elements (the tests' types have no DOM). */
interface Hit {
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
  getRootNode(): { elementFromPoint(x: number, y: number): unknown };
}
type Computed = (el: unknown) => { cursor: string; userSelect: string };

/**
 * The cursor shown with the pointer on an element: the computed cursor of what is hit there, which inherits. `auto` is
 * left as it is over selectable text, where it draws the text cursor, and is the arrow elsewhere.
 */
function cursorOf(el: unknown): string {
  const { getComputedStyle } = globalThis as unknown as { getComputedStyle: Computed };
  const node = el as Hit;
  const r = node.getBoundingClientRect();
  const style = getComputedStyle(node.getRootNode().elementFromPoint(r.left + Math.min(r.width / 2, 8), r.top + r.height / 2));
  return style.cursor === 'default' || (style.cursor === 'auto' && style.userSelect === 'none') ? 'arrow' : style.cursor;
}

describe.skipIf(!browserInstalled)('the cursor over the editor (#5750)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let bundled: { script: string; styles: string };

  beforeAll(async () => {
    [bundled, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function serve(body: string, errors: string[]): Promise<Page> {
    const page = await (await browser.newContext({ viewport: { width: 700, height: 900 } })).newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: bundled.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: bundled.styles });
      if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: bridge });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body });
    });
    await page.goto(`${SITE}/`);
    return page;
  }

  const at = (page: Page, selector: string) => page.locator(selector).evaluate(cursorOf);

  it('is the arrow on controls, the hand on links, and a drag’s own on sliders and handles', async () => {
    const errors: string[] = [];
    const page = await serve(
      `<!doctype html><meta charset="utf-8"><style>${LAYERS}</style><link rel="stylesheet" href="/app.css"><body><div id="root"></div><div id="markup">${MARKUP}</div><script>${BRIDGE}</script><script src="/app.js"></script>`,
      errors
    );
    // The document scrolls here, so everything can be pointed at.
    await page.addStyleTag({ content: '#root, html, body { height: auto; overflow: visible; }' });
    const mark = (name: string) => at(page, `[data-at="${name}"]`);
    const names = [...MARKUP.matchAll(/data-at="([^"]+)"/g)].map((m) => m[1]);
    const found = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await mark(n)])));
    expect(found).toEqual({
      button: 'arrow',
      'icon-button': 'arrow',
      'link-button': 'arrow',
      row: 'arrow',
      'blocked-row': 'arrow',
      disclosure: 'arrow',
      choice: 'arrow',
      anchor: 'pointer',
      'anchor-off': 'arrow',
      'link-in-fieldset': 'arrow',
      'layer-glyph': 'grab',
      'layer-name': 'arrow',
      'colour-slider': 'ew-resize',
      slider: 'ew-resize',
      'slider-off': 'arrow',
      scrubber: 'ew-resize',
      'edited-link': 'text',
      'scrub-name': 'ew-resize',
      'scrub-name-off': 'arrow',
      token: 'arrow'
    });

    // The components that open the browser mark their own element.
    expect(await at(page, 'button.linked-text:has-text("Read the guide")')).toBe('pointer');
    expect(await at(page, 'button.linked-text:has-text("Site details")')).toBe('arrow');
    expect(await at(page, 'button.host-plan-link:has-text("Open the dashboard")')).toBe('pointer');
    expect(await at(page, 'button.host-plan-link:has-text("Not yet")')).toBe('arrow');

    await page.evaluate('window.openMenu()');
    await page.getByRole('menu').waitFor();
    const item = (name: string) => at(page, `[role="menuitem"]:has-text("${name}")`);
    expect(await item('Rename')).toBe('arrow');
    expect(await item('Open in browser')).toBe('pointer');
    expect(await item('Open without an address')).toBe('arrow');
    await page.keyboard.press('Escape');

    await page.evaluate('window.ask()');
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await dialog.waitFor();
    expect(await at(page, 'button:has-text("Cancel")')).toBe('arrow');
    expect(await at(page, 'button:text-is("Open in browser")')).toBe('pointer');
    // A question asked after it that opens no browser page has the arrow again.
    await page.getByRole('button', { name: 'Cancel' }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.evaluate('window.askEmail()');
    await page.locator('button:text-is("Open email app")').waitFor();
    expect(await at(page, 'button:text-is("Open email app")')).toBe('arrow');
    expect(errors).toEqual([]);
  });

  it('is the arrow on the canvas’s chrome whatever the site sets, and the site’s own in Preview', async () => {
    const errors: string[] = [];
    const page = await serve(
      `<!doctype html><meta charset="utf-8"><style>body { cursor: crosshair } button { cursor: pointer }</style><body>
        <button type="button" class="so-overlay-peek" data-so-overlay-peek aria-controls="dlg" aria-expanded="false">Dialog: Signup</button>
        <div id="dlg" data-so-overlay="dialog"><p>Signup</p></div>
        <div data-so-slot-empty><strong>Empty slot</strong></div>
        ${mediaCueMarkup(
          { kind: 'images', label: 'Images', text: 'Choose the pictures to show from Assets.', action: 'Choose images', prop: 'images' },
          null,
          'data-so-list-empty="images"'
        )
          // The component's text expressions, as Svelte prints them.
          .replace(/\{(['"])(.*?)\1\}/g, '$2')}
        <div data-so-empty-layout="Grid" style="width:200px"></div>
        <div id="chrome" style="display:block"></div>
        <script type="module" src="/bridge.js"></script>`,
      errors
    );
    // The bridge has added its styles once its entry module ran.
    await page.waitForFunction(`[...document.querySelectorAll('style')].some((s) => s.textContent.includes('so-overlay-peek'))`);
    await page.evaluate(`
      document.documentElement.setAttribute('data-so-editing', '');
      const root = document.getElementById('chrome').attachShadow({ mode: 'open' });
      root.innerHTML = '<style>' + ${JSON.stringify(CHROME_CSS)} + '</style><div class="bar row"><button type="button">B</button></div><div role="listbox"><div role="option">About</div></div>';
    `);
    expect(CHROME_CSS).toContain(':host');
    expect(await at(page, '[data-so-overlay-peek]')).toBe('arrow');
    expect(await at(page, '[data-so-slot-empty]')).toBe('arrow');
    // An empty Gallery's placeholder, as the generator writes it (#6771), and the button in it.
    expect(await at(page, '[data-so-list-empty]')).toBe('arrow');
    expect(await page.locator('[data-so-media-action]').innerText()).toBe('Choose images');
    expect(await at(page, '[data-so-media-action]')).toBe('arrow');
    expect(await at(page, '[data-so-empty-layout]')).toBe('arrow');
    expect(await at(page, '#chrome button')).toBe('arrow');
    expect(await at(page, '#chrome [role="option"]')).toBe('arrow');

    await page.evaluate(`document.documentElement.removeAttribute('data-so-editing')`);
    expect(await at(page, '[data-so-overlay-peek]')).toBe('pointer');
    expect(errors).toEqual([]);
  });
});
