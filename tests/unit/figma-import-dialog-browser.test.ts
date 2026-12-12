/**
 * Insert's Import from Figma dialog (#5378), in the real Insert panel and store in a real browser: a frame's link and,
 * while none is saved, the access token; what went wrong said beside what fixes it, the dialog staying; a saved token
 * replaced or removed; the frame placed once it arrives; and a saved export chosen instead.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
// Bundled from a string below, which Vitest's import graph can't see: these let a change to them pick this test.
import '../../src/renderer/src/panels/InsertPanel.tsx?raw';
import '../../src/renderer/src/panels/FigmaImportDialog.tsx?raw';
import '../../src/renderer/src/lib/figma-insert.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://figma-import.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const LINK = 'https://www.figma.com/design/AbCdEf1234567890/Site?node-id=1-2';
const TOKEN = 'figd_notARealToken-0123456789';
const FRAME = {
  type: 'FRAME',
  name: 'Pricing',
  layoutMode: 'VERTICAL',
  children: [{ type: 'TEXT', name: 'Heading', characters: 'Plans' }]
};

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { InsertPanel } from ${renderer('panels/InsertPanel')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { keepViewValid } from ${JSON.stringify(resolve('src/shared/model'))};`,
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  "const root = createRoot(document.getElementById('root'));",
  'window.view = () => useStore.getState().snapshot.state;',
  'window.store = useStore;',
  'window.engineApply = async ({ operations }) => {',
  '  const r = applyOperations(useStore.getState().snapshot.state, operations);',
  '  const s = useStore.getState();',
  '  const revision = s.snapshot.revision + 1;',
  '  flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision, state: r.state }, ...keepViewValid(r.state, s) }));',
  '  return { ok: true, revision, results: r.results };',
  '};',
  'window.show = (state) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection: null, leftTab: 'insert', mode: 'edit' }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-insert' }, h(InsertPanel))));",
  '};'
].join('\n');

/**
 * The preload bridge: an edit goes to the engine; the Figma calls and the chooser answer what the test set in
 * `window.answers` (each call kept in `window.calls`); every other call is a promise that never settles.
 */
const BRIDGE = `
  window.calls = [];
  window.answers = {
    'figma.tokenStatus': () => ({ ok: true, saved: false }),
    'figma.setToken': (token) => ({ ok: true, saved: token !== null }),
    'figma.fetchFrame': () => ({ ok: false, problem: 'network', message: 'Figma couldn’t be reached.' }),
    'figma.cancelFetch': () => undefined,
    'dialogs.chooseFigmaFile': () => ({ ok: false })
  };
  window.answer = (path, value) => (window.answers[path] = () => value);
  // Asked, and never answered: a reply still on its way.
  window.hold = (path) => (window.answers[path] = () => new Promise(() => {}));
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') return window.engineApply(args[0]);
      if (path in window.answers) {
        window.calls.push([path, ...args]);
        return Promise.resolve(window.answers[path](...args));
      }
      return new Promise(() => {});
    }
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
        name: 'figma-import',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The editor did not bundle');
  return chunk.code;
}

type Win = {
  show: (s: unknown) => void;
  view: () => ProjectState;
  answer: (path: string, value: unknown) => void;
  hold: (path: string) => void;
  calls: unknown[][];
};

describe.skipIf(!browserInstalled)('Import from Figma by link (#5378)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const s: ProjectState = createStarterState('blank', 'Kowhai Studio', false);

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 900, height: 1000 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    // The menu's anchor placed as the app places it (styles/primitives.css), so Import's menu opens at its button
    // rather than below the unstyled panel, out of the viewport.
    await page.addStyleTag({ content: '.menu-anchor { position: fixed; pointer-events: none; visibility: hidden; }' });
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const answer = (path: string, value: unknown) =>
    page.evaluate(([p, v]) => (globalThis as unknown as Win).answer(p as string, v), [path, value]);
  const calls = () => page.evaluate(() => (globalThis as unknown as Win).calls);
  const roots = () =>
    page.evaluate(() => {
      const st = (globalThis as unknown as Win).view();
      return st.pages[st.site.homePageId].rootIds.length;
    });
  /** Import from Figma, from Insert's Import menu beside search. */
  const chooseFigma = async () => {
    await page.locator('#dock-panel-insert').getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByRole('menuitem', { name: /^Import from Figma/ }).click();
  };
  const open = async () => {
    await page.evaluate((state) => (globalThis as unknown as Win).show(state), s as unknown);
    await chooseFigma();
    return page.getByRole('dialog', { name: 'Import from Figma' });
  };

  const focusedId = () => page.evaluate('document.activeElement?.id');

  it('asks for a token while none is saved, sends it with the fetch, and places the frame once it arrives', async () => {
    const dialog = await open();
    const link = dialog.getByRole('textbox', { name: 'Frame link' });
    const token = dialog.getByLabel('Figma access token');
    await expect.poll(() => token.count()).toBe(1);
    expect(await focusedId()).toBe(await link.getAttribute('id'));
    const before = await roots();

    // A link that names no frame is said beside the link, and Figma isn't asked.
    await link.fill('https://www.figma.com/design/AbCdEf1234567890/Site');
    await dialog.getByRole('button', { name: 'Import' }).click();
    await expect.poll(() => link.getAttribute('aria-invalid')).toBe('true');
    expect(await dialog.textContent()).toContain('That link is to the whole file, not a frame.');
    expect(await calls()).toEqual([['figma.tokenStatus']]);

    // Part of a token is said beside the token, and Figma isn't asked.
    await link.fill(LINK);
    await token.fill('figd_short');
    await link.press('Enter');
    await expect.poll(() => token.getAttribute('aria-invalid')).toBe('true');
    expect(await dialog.textContent()).toContain('That isn’t a whole Figma access token.');
    expect(await calls()).toEqual([['figma.tokenStatus']]);

    // A token Figma refuses goes with the request, is said beside the token, and is offered again; nothing is saved.
    await token.fill(TOKEN);
    await answer('figma.fetchFrame', { ok: false, problem: 'token', message: 'Figma refused your access token for this file.' });
    await link.press('Enter');
    await expect.poll(() => dialog.getByLabel('Figma access token').getAttribute('aria-invalid')).toBe('true');
    expect(await calls()).toEqual([['figma.tokenStatus'], ['figma.fetchFrame', LINK, TOKEN, 'w']]);
    await expect.poll(focusedId).toBe(await token.getAttribute('id'));
    expect(await roots()).toBe(before);

    // Put right: the frame arrives, the dialog closes, and the frame is placed, with the frame's own heading.
    await token.fill(`${TOKEN}-fixed`);
    await answer('figma.fetchFrame', { ok: true, node: FRAME });
    await dialog.getByRole('button', { name: 'Import' }).click();
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    await expect.poll(roots).toBe(before + 1);
    expect((await calls()).at(-1)).toEqual(['figma.fetchFrame', LINK, `${TOKEN}-fixed`, 'w']);
    expect((await calls()).filter(([p]) => p === 'figma.setToken')).toEqual([]);
    expect(await page.evaluate(() => JSON.stringify((globalThis as unknown as Win).view()))).toContain('Plans');
  });

  it('replaces or removes a saved token, and keeps the dialog over a failure with the link as typed', async () => {
    await page.evaluate(() => (globalThis as unknown as Win).answer('figma.tokenStatus', { ok: true, saved: true }));
    const dialog = await open();
    const saved = dialog.getByText('Your Figma access token is saved on this computer.');
    await expect.poll(() => saved.count()).toBe(1);
    expect(await dialog.getByLabel('Figma access token').count()).toBe(0);

    // A mistyped replacement Figma refuses leaves the saved token as it was, to keep.
    await dialog.getByRole('button', { name: 'Replace' }).click();
    const token = dialog.getByLabel('Figma access token');
    expect(await token.count()).toBe(1);
    await expect.poll(focusedId).toBe(await token.getAttribute('id'));
    await dialog.getByRole('textbox', { name: 'Frame link' }).fill(LINK);
    await token.fill(`${TOKEN}-mistyped`);
    await answer('figma.fetchFrame', { ok: false, problem: 'token', message: 'Figma refused your access token for this file.' });
    await dialog.getByRole('button', { name: 'Import' }).click();
    await expect.poll(() => token.getAttribute('aria-invalid')).toBe('true');
    expect((await calls()).some(([p]) => p === 'figma.setToken')).toBe(false);
    await dialog.getByRole('button', { name: 'Keep the saved token' }).click();
    const replace = dialog.getByRole('button', { name: 'Replace' });
    // Focus is back on Replace (the test's tsconfig has no DOM types, so the element is read untyped).
    await expect
      .poll(() =>
        replace.evaluate((b) => {
          const el = b as unknown as { ownerDocument: { activeElement: unknown } };
          return el.ownerDocument.activeElement === el;
        })
      )
      .toBe(true);
    await dialog.getByRole('button', { name: 'Remove' }).click();
    await expect.poll(() => dialog.getByLabel('Figma access token').count()).toBe(1);
    expect((await calls()).at(-1)).toEqual(['figma.setToken', null]);
    await expect.poll(focusedId).toBe(await dialog.getByLabel('Figma access token').getAttribute('id'));

    // Figma's limit is said under the fields; nothing is placed and the link stays. The token it took was kept, so it
    // is no longer asked for.
    await dialog.getByLabel('Figma access token').fill(TOKEN);
    await dialog.getByRole('textbox', { name: 'Frame link' }).fill(LINK);
    await answer('figma.fetchFrame', {
      ok: false,
      problem: 'busy',
      message: 'Figma is limiting how often your token can read files. Try again in 2 days.',
      kept: true
    });
    await dialog.getByRole('button', { name: 'Import' }).click();
    await expect.poll(() => dialog.locator('.figma-import-failed').textContent()).toContain('Try again in 2 days.');
    expect((await calls()).filter(([p]) => p === 'figma.fetchFrame').at(-1)).toEqual(['figma.fetchFrame', LINK, TOKEN, 'w']);
    expect(await dialog.getByRole('textbox', { name: 'Frame link' }).inputValue()).toBe(LINK);
    expect(await dialog.getByLabel('Figma access token').count()).toBe(0);

    // Closed and opened again on the same project, the link typed is still there.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await chooseFigma();
    expect(await page.getByRole('dialog', { name: 'Import from Figma' }).getByRole('textbox', { name: 'Frame link' }).inputValue()).toBe(
      LINK
    );
  });

  it('calls off a fetch when the dialog closes, so a saved export can be chosen at once', async () => {
    await page.evaluate(() => (globalThis as unknown as Win).answer('figma.tokenStatus', { ok: true, saved: true }));
    await page.evaluate(() => (globalThis as unknown as Win).hold('figma.fetchFrame'));
    let dialog = await open();
    await expect.poll(() => dialog.getByText('Your Figma access token is saved on this computer.').count()).toBe(1);
    await dialog.getByRole('textbox', { name: 'Frame link' }).fill(LINK);
    await dialog.getByRole('button', { name: 'Import' }).click();
    await expect.poll(() => dialog.getByText('Fetching the frame from Figma…').count()).toBe(1);
    // Nothing typed can change what is being fetched.
    expect(await dialog.getByRole('textbox', { name: 'Frame link' }).getAttribute('readonly')).not.toBeNull();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    expect((await calls()).map(([p]) => p)).toEqual(['figma.tokenStatus', 'figma.fetchFrame', 'figma.cancelFetch']);

    await answer('dialogs.chooseFigmaFile', { ok: true, name: 'pricing.json', text: JSON.stringify(FRAME) });
    const before = await roots();
    await chooseFigma();
    dialog = page.getByRole('dialog', { name: 'Import from Figma' });
    await dialog.getByRole('button', { name: 'Choose a saved JSON file…' }).click();
    await expect.poll(roots).toBe(before + 1);
  });

  it('gives way to the chooser for a saved export', async () => {
    const dialog = await open();
    await answer('dialogs.chooseFigmaFile', { ok: true, name: 'pricing.json', text: JSON.stringify(FRAME) });
    const before = await roots();
    await dialog.getByRole('button', { name: 'Choose a saved JSON file…' }).click();
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    await expect.poll(roots).toBe(before + 1);
    expect((await calls()).map(([p]) => p)).toEqual(['figma.tokenStatus', 'dialogs.chooseFigmaFile']);
  });
});
