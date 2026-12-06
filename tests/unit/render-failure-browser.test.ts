/**
 * A screen that fails while rendering (#886) shows what happened and a way back, instead of React unmounting the whole
 * editor to a blank window: Reload editor loads the page again, and Close project, offered while a project is open,
 * leaves it. The real boundary runs in a real browser.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://render-failure.test';

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { RenderFailure, renderFailed } from ${JSON.stringify(resolve('src/renderer/src/components/RenderFailure'))};`,
  'window.renderFailed = renderFailed;',
  'function Screen() {',
  '  const [broken, setBroken] = useState(false);',
  '  window.breakScreen = (how = true) => flushSync(() => setBroken(how));',
  "  if (broken === 'bare') throw Object.create(null);",
  "  if (broken) throw new Error('Cannot read properties of undefined (reading \\'nodes\\')');",
  "  return h('main', { id: 'screen' }, h('input', { id: 'field', 'aria-label': 'Field' }));",
  '}',
  'function Page() {',
  '  const [closable, setClosable] = useState(true);',
  '  const [screen, setScreen] = useState(0);',
  '  window.setClosable = (on) => flushSync(() => setClosable(on));',
  '  window.nextScreen = () => flushSync(() => setScreen((n) => n + 1));',
  "  return h(RenderFailure, { key: screen, onFailure: () => window.failures.push(screen), onCloseProject: closable ? () => window.closings.push('close') : undefined }, h(Screen));",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Page)));"
].join('\n');

const css = ['tokens', 'reset', 'primitives'].map((n) => readFileSync(resolve(`src/renderer/src/styles/${n}.css`), 'utf8')).join('\n');

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'render-failure',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The boundary did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('a screen that fails while rendering (#886)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>window.closings = []; window.failures = [];</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('#screen').waitFor();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  // The failure takes the whole window: a main landmark named by its heading, which takes focus (not an alert).
  const failure = () => page.getByRole('main', { name: 'The editor stopped working' });

  it('shows what happened in place of the screen, and reloads the editor', async () => {
    await page.locator('#field').focus();
    await page.evaluate('window.beforeFailure = true; window.breakScreen()');
    await failure().getByRole('heading', { name: 'The editor stopped working' }).waitFor();
    expect(await page.getByRole('alert').count()).toBe(0);
    expect(await failure().innerText()).toContain(
      'Your work is safe. Text you were still typing in the Inspector or a code editor is offered back when the editor reloads.'
    );
    expect(await failure().innerText()).toContain('Reload the editor to go back to your project.');
    // What went wrong, with where in the editor, folded away under Technical details.
    const detail = await failure().locator('.failure-detail').textContent();
    expect(detail).toContain("Cannot read properties of undefined (reading 'nodes')");
    expect(detail).toContain('In the editor:');
    expect(detail).toContain('at Screen');
    // Focus went with the screen: the way back has it, once, and the keyboard reaches the help, then the way back
    // with the filled Reload editor last, as it reads.
    expect(await page.evaluate('document.activeElement.textContent')).toBe('The editor stopped working');
    expect(await page.evaluate('window.failures')).toEqual([0]);
    const order: string[] = [];
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('Tab');
      order.push((await page.evaluate('document.activeElement.textContent')) as string);
    }
    expect(order).toEqual(['Technical details', 'Copy details', 'Report a problem', 'Close project', 'Reload editor']);
    expect(await page.locator('#screen').count()).toBe(0);

    await failure().getByRole('button', { name: 'Reload editor' }).click();
    await page.locator('#screen').waitFor();
    expect(await page.evaluate('window.beforeFailure')).toBeUndefined();
    expect(await failure().count()).toBe(0);
  });

  it('still offers a way back when what was thrown cannot be put into words', async () => {
    await page.evaluate("window.breakScreen('bare')");
    await failure().getByRole('button', { name: 'Reload editor' }).waitFor();
    expect(await page.locator('.failure-detail').count()).toBe(0);
  });

  it('says where to report the problem when the report page cannot be opened', async () => {
    await page.evaluate("window.builder = { app: { openExternal: () => Promise.reject(new Error('no browser')) } }; window.breakScreen()");
    await failure().getByRole('button', { name: 'Report a problem' }).click();
    await expect.poll(() => failure().getByRole('status').first().innerText()).toContain('github.com/siteorigin/builder/issues/new');
  });

  it('offers to close the project only when one is open', async () => {
    await page.evaluate('window.breakScreen()');
    await failure().getByRole('button', { name: 'Close project' }).click();
    expect(await page.evaluate('window.closings')).toEqual(['close']);

    await page.evaluate('window.setClosable(false)');
    expect(await failure().getByRole('button', { name: 'Close project' }).count()).toBe(0);
    expect(await failure().getByRole('button', { name: 'Reload editor' }).count()).toBe(1);
    expect(await failure().innerText()).toContain('Reload the editor to carry on.');
  });

  it('holds File menu commands while a screen has failed, until another screen takes its place', async () => {
    expect(await page.evaluate('window.renderFailed()')).toBe(false);
    await page.evaluate('window.breakScreen()');
    expect(await page.evaluate('window.renderFailed()')).toBe(true);
    // The project closed: Welcome takes the failed screen's place.
    await page.evaluate('window.nextScreen()');
    await page.locator('#screen').waitFor();
    expect(await failure().count()).toBe(0);
    expect(await page.evaluate('window.renderFailed()')).toBe(false);
  });
});
