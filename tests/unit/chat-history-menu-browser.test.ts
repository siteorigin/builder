/**
 * The conversation switcher's More actions menu (#1326, #5430): a row's reason (the disabled Clear history… while the
 * AI runs) sits on its own line under the label, and the menu closes once its button turns read-only.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://chat-history-menu.test';
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'panels/Chat.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { useMenu } from ${JSON.stringify(resolve('src/renderer/src/components/ui'))};`,
  'function Host() {',
  '  const menu = useMenu();',
  '  const [, setShown] = useState(0);',
  '  window.rerender = () => flushSync(() => setShown((n) => n + 1));',
  '  const rows = [',
  '    { heading: "This conversation" },',
  '    { label: "Copy chat as Markdown", onSelect: () => {} },',
  '    { heading: "Every conversation in this project" },',
  '    { label: "Clear history…", danger: true, disabled: true, description: "Available when the AI finishes.", onSelect: () => {} }',
  '  ];',
  '  return h("div", { className: "side-panel-view" }, h("button", { id: "other" }, "Other"), h("div", { id: "zone" }, h("button", { id: "a", ...menu.triggerProps("a"), onClick: (e) => menu.openAt(e.currentTarget, rows, "More conversation actions", { above: true }) }, "A")), menu.node);',
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Host)));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
`;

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
        name: 'chat-history-menu',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The menu did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the conversation switcher’s More actions menu', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext({ viewport: { width: 600, height: 500 } })).newPage();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await page.context().close();
  });

  it('closes once its button turns read-only, as when someone else in a live session takes over what it is about (#4647)', async () => {
    // Opened from the keyboard, so focus is in the menu when it closes.
    await page.focus('#a');
    await page.keyboard.press('Enter');
    await page.getByRole('menu').waitFor();
    await expect.poll(() => page.evaluate("!!document.activeElement?.closest('[role=menu]')")).toBe(true);
    await page.evaluate("document.getElementById('zone').setAttribute('inert', '')");
    await page.evaluate('window.rerender()');
    await page.getByRole('menu').waitFor({ state: 'detached' });
    // Focus stays in the panel, on what can still be used there, not on the read-only button.
    await expect.poll(() => page.evaluate('document.activeElement?.id')).toBe('other');
  });

  it('puts a disabled row’s reason on its own line under the label', async () => {
    await page.click('#a');
    await page.getByRole('menu').waitFor();
    const box = await page.evaluate<{ label: { top: number; bottom: number }; desc: { top: number; bottom: number } }>(`(() => {
      const row = [...document.querySelectorAll('.menu-item')].find((r) => r.textContent.includes('Clear history'));
      const r = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; };
      return { label: r(row.querySelector('.menu-text > :first-child')), desc: r(row.querySelector('.menu-desc')) };
    })()`);
    expect(box.desc.top).toBeGreaterThanOrEqual(box.label.bottom - 0.5);
  });
});
