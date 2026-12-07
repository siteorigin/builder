/**
 * The API endpoints editor in the right dock, in a real browser with the app's stylesheets (#2239): at every dock
 * width the code editor stays inside the panel, long unwrapped lines scroll within it, and its status strip shows
 * every control whole.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PANEL_DEFAULTS, PANEL_LIMITS } from '../../src/renderer/src/lib/layout';
// Read through fs below; imported too, so a change to either selects this test (`vitest --changed`).
import '../../src/renderer/src/panels/EndpointsPanel.css?raw';
import '../../src/renderer/src/panels/SourceModal.css?raw';
import '../../src/renderer/src/panels/EndpointsPanel.tsx?raw';
import '../../src/renderer/src/components/CodeEditor.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://endpoint-editor.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
/** The app's own stylesheets, in its cascade order. */
const CSS = [
  '@layer tokens, reset, base, primitives, layout, components;',
  ...[
    'styles/tokens.css',
    'styles/reset.css',
    'styles/primitives.css',
    'styles/layout.css',
    'panels/SiteStyles.css',
    'panels/SourceModal.css',
    'panels/EndpointsPanel.css'
  ].map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
].join('\n');

// The dock as Editor.tsx and Site styles lay it out around the panel.
const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { EndpointsPanel } from ${renderer('panels/EndpointsPanel')};`,
  `import { Section } from ${renderer('components/ui')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { ConfirmHost } from ${renderer('components/ConfirmDialog')};`,
  "import { Fragment } from 'react';",
  "flushSync(() => useStore.setState({ runtime: { state: 'ready', url: 'http://127.0.0.1:1' }, snapshot: { readOnly: window.__readOnly ? { reason: 'Open in another window.' } : undefined, dir: '/projects/site', state: { site: { name: 'Site', language: 'en', pageOrder: [], deployTarget: 'node' } }, revision: 1, workspaceKey: 'w1', conflicts: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Fragment, null, h('aside', { className: 'dock', style: { width: window.__dock, height: 900 } }, h('div', { className: 'dock-panel' }, h('div', { className: 'panel-body ss' }, h(Section, { title: 'API endpoints' }, h(EndpointsPanel))))), h(ConfirmHost))));"
].join('\n');

const LONG = `export const GET = () => Response.json({ message: '${'a very long line of text '.repeat(12)}' });\n`;
const TEXT = LONG + '\n'.repeat(29);

const BRIDGE = `
  window.__deleted = [];
  window.__refuseDelete = false;
  const any = () => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any()),
    apply: () => Promise.resolve(undefined)
  });
  const file = 'src/routes/api/pricing-quote/+server.ts';
  const answers = {
    listEndpoints: async () => ({ ok: true, endpoints: window.__deleted.length ? [] : [{ file, route: '/api/pricing-quote', methods: ['GET'], language: 'ts' }] }),
    // Deleting answers as the main process does: refused once on purpose (window.__refuseDelete), else done.
    deleteEndpoint: async (...a) => (window.__refuseDelete ? ((window.__refuseDelete = false), { ok: false, message: file + ' changed outside SiteOrigin Builder since it was opened. Open it again to see the change.', conflict: true }) : (window.__deleted.push(a), { ok: true, removed: ['src/routes/api/pricing-quote'] })),
    readEndpoint: async () => ({ ok: true, text: ${JSON.stringify(TEXT)}, hash: 'h1' }),
    endpointEnvironment: async () => ({ ok: true, environment: { variables: [] } }),
    checkEndpoint: async () => ({ diagnostics: [] })
  };
  const project = new Proxy({}, { get: (_, key) => answers[key] ?? any() });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'on' ? () => () => {} : key === 'platform' ? 'darwin' : key === 'then' ? undefined : any()) });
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
        name: 'endpoint-editor',
        enforce: 'pre',
        // The stylesheets go into the page in the app's order instead.
        resolveId: (id) => (id === '\0entry' ? id : id.endsWith('.css') ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the endpoints panel did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the API endpoint editor in the right dock (#2239)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    // Real scrollbars, so the panel's gutter takes its room from the strip as it does in the app.
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  async function openEditor(dock: number, readOnly = false, wrapped = false) {
    const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    // The editor wraps by default (#4123); these checks are about long unwrapped lines unless a test asks for the default.
    if (!wrapped) await page.addInitScript("localStorage.setItem('code-wrap:endpoint', '0')");
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${CSS}</style><body><div id="root"></div><script>window.__dock = ${dock}; window.__readOnly = ${readOnly};${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    await page
      .getByRole('button', { name: /pricing-quote/ })
      .first()
      .click();
    await page.locator('.ep-editor .cm-content').waitFor();
    // Editable code is checked as it is typed (#3050): its strip settles on the check's answer.
    if (!readOnly) await page.locator('.ep-editor .code-status', { hasText: 'No problems' }).waitFor();
  }

  /** The editor's boxes, and every shown piece of the strip: its elements and each run of their text. */
  const MEASURE = `(() => {
    const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    const strip = document.querySelector('.ep-editor .code-status');
    const pieces = [];
    for (const el of strip.querySelectorAll('.code-status-item, .code-status-hint, .code-status-pos, .code-status-keys')) {
      if (!el.getClientRects().length) continue;
      const rects = [el.getBoundingClientRect()];
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        rects.push(...range.getClientRects());
      }
      for (const r of rects) pieces.push({ what: el.textContent.trim(), left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    }
    return { dock: box('.dock'), frame: box('.ep-editor .code-frame'), strip: box('.ep-editor .code-status'), scroller: box('.ep-editor .cm-scroller'), pieces };
  })()`;
  type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };
  const measure = () =>
    page.evaluate(MEASURE) as Promise<{
      dock: Box;
      frame: Box;
      strip: Box;
      scroller: Box;
      pieces: (Pick<Box, 'left' | 'right' | 'top' | 'bottom'> & { what: string })[];
    }>;

  const wrapButton = () => page.getByRole('button', { name: 'Wrap' });
  const scrollTop = () => page.evaluate<number>("document.querySelector('.ep-editor .cm-scroller').scrollTop");
  const shownText = () =>
    page.locator('.ep-editor .code-status').evaluate((el) => (el as unknown as { innerText: string }).innerText.replace(/\s+/g, ' '));

  /** The editor inside the dock, and the whole strip inside the editor. */
  async function expectWhole(state: string, shown: string[]) {
    const text = await shownText();
    for (const part of shown) expect(text, state).toContain(part);
    const m = await measure();
    expect(m.frame.right, state).toBeLessThanOrEqual(m.dock.right);
    expect(m.scroller.right, state).toBeLessThanOrEqual(m.frame.right);
    expect(m.strip.right, state).toBeLessThanOrEqual(m.frame.right);
    for (const p of m.pieces) {
      const where = `${state}: ${p.what}`;
      expect(p.left, where).toBeGreaterThanOrEqual(m.strip.left - 0.5);
      expect(p.right, where).toBeLessThanOrEqual(m.strip.right + 0.5);
      expect(p.top, where).toBeGreaterThanOrEqual(m.strip.top - 0.5);
      expect(p.bottom, where).toBeLessThanOrEqual(m.strip.bottom + 0.5);
    }
    return m;
  }

  it.each([PANEL_LIMITS.right.min, PANEL_DEFAULTS.right, PANEL_LIMITS.right.max])(
    'keeps the editor and its status strip whole and still in a %ipx dock',
    async (dock) => {
      await openEditor(dock);
      const rest = await expectWhole('at rest', ['No problems', 'Wrap', 'Ln 1, Col 1']);
      expect(rest.dock.width).toBe(dock);
      const wrapAt = async () => {
        const b = (await wrapButton().boundingBox())!;
        return { x: Math.round(b.x), y: Math.round(b.y) };
      };
      const wrapRest = await wrapAt();
      // The strip and the code's own viewport keep their size, so Wrap and the code stay where they are.
      const expectStill = (m: Awaited<ReturnType<typeof measure>>, state: string) => {
        expect(m.strip.height, state).toBe(rest.strip.height);
        expect(m.scroller.height, state).toBe(rest.scroller.height);
      };

      await page.locator('.ep-editor .cm-content').click({ position: { x: 20, y: 12 } });
      await page.locator('.ep-editor .code-status-hint').waitFor();
      expectStill(await expectWhole('focused', ['Esc then Tab leaves the editor', 'Wrap', 'Ln 1, Col']), 'focused');
      expect((await wrapAt()).y).toBe(wrapRest.y);

      // Scrolled away from the caret, arming the way out leaves the code where the author put it.
      await page.evaluate("document.querySelector('.ep-editor .cm-scroller').scrollTop = 200");
      const scrolled = await scrollTop();
      expect(scrolled).toBeGreaterThan(0);
      await page.keyboard.press('Escape');
      await page.locator('.ep-editor .code-status-hint.active').waitFor();
      const armed = await expectWhole('armed', ['Press Tab to leave the editor', 'Wrap', 'Ln 1, Col']);
      expectStill(armed, 'armed');
      expect(await shownText()).not.toContain('to close');
      expect(await scrollTop()).toBe(scrolled);

      await page.keyboard.press('Tab');
      await page.locator('.ep-editor .code-status-hint').waitFor({ state: 'detached' });
      expectStill(await expectWhole('left', ['No problems', 'Wrap']), 'left');
      expect(await wrapAt()).toEqual(wrapRest);

      // A wide caret label, with the endpoint unsaved.
      await page.evaluate("document.querySelector('.ep-editor .cm-scroller').scrollTop = 0");
      await page.locator('.ep-editor .cm-content').click({ position: { x: 20, y: 12 } });
      await page.keyboard.press('End');
      await page.keyboard.type('x');
      await expect.poll(() => page.locator('.code-status-pos').textContent()).toMatch(/Col \d{3}/);
      await expect.poll(() => page.getByRole('button', { name: 'Save', exact: true }).isEnabled()).toBe(true);
      // Wider than any file the editor opens could make it.
      await page.evaluate("document.querySelector('.ep-editor .code-status-pos').textContent = 'Ln 100000, Col 100000'");
      expectStill(await expectWhole('unsaved', ['Esc then Tab leaves the editor', 'Wrap', 'Ln 100000, Col 100000']), 'unsaved');
      expect((await wrapAt()).y).toBe(wrapRest.y);
    }
  );

  it('wraps an endpoint by default, so its long lines read in full, and remembers the choice apart from other editors (#4123)', async () => {
    await openEditor(PANEL_LIMITS.right.min, false, true);
    const fits = () =>
      page.evaluate<boolean>(
        "(() => { const s = document.querySelector('.ep-editor .cm-scroller'); return s.scrollWidth <= s.clientWidth + 1; })()"
      );
    expect(await wrapButton().getAttribute('aria-pressed')).toBe('true');
    expect(await fits()).toBe(true);
    await wrapButton().click();
    expect(await fits()).toBe(false);
    expect(await page.evaluate("[localStorage.getItem('code-wrap:endpoint'), localStorage.getItem('code-wrap:edit')]")).toEqual([
      '0',
      null
    ]);
  });

  it('keeps the strip whole on a read-only endpoint', async () => {
    await openEditor(PANEL_LIMITS.right.min, true);
    await expectWhole('read only', ['Read only', '31 lines', 'Wrap', 'Ln 1, Col 1']);
  });

  it('deletes the endpoint open once the author confirms, saying unsaved changes go with it, and keeps it on a conflict (#2141)', async () => {
    await openEditor(PANEL_DEFAULTS.right);
    await page.locator('.ep-editor .cm-content').click({ position: { x: 60, y: 12 } });
    await page.keyboard.type('// edited');
    const del = page.getByRole('button', { name: 'Delete src/routes/api/pricing-quote/+server.ts' });
    // Asked first: keeping it changes nothing.
    await del.click();
    const ask = page.getByRole('dialog', { name: 'Delete src/routes/api/pricing-quote/+server.ts?' });
    expect(await ask.innerText()).toContain('Your unsaved changes to it go too.');
    await ask.getByRole('button', { name: 'Keep it' }).click();
    expect(await page.evaluate('window.__deleted')).toEqual([]);
    expect(await page.locator('.ep-editor').count()).toBe(1);
    // Changed in another editor since it was opened: said, and the editor stays with its changes.
    await page.evaluate('window.__refuseDelete = true');
    await del.click();
    await ask.getByRole('button', { name: 'Delete endpoint' }).click();
    await expect.poll(() => page.getByRole('alert').innerText()).toContain('changed outside SiteOrigin Builder');
    expect(await page.locator('.ep-editor .cm-content').innerText()).toContain('// edited');
    await del.click();
    await ask.getByRole('button', { name: 'Delete endpoint' }).click();
    await expect.poll(() => page.evaluate('window.__deleted')).toEqual([['src/routes/api/pricing-quote/+server.ts', 'h1', 'w1']]);
    await expect.poll(() => page.locator('.ep-editor').count()).toBe(0);
    expect(await page.getByRole('status').innerText()).toContain('Deleted src/routes/api/pricing-quote/+server.ts.');
    await expect.poll(() => page.locator('.ep-list').count()).toBe(0);
    expect(await page.evaluate('document.activeElement?.textContent')).toBe('Refresh list');
  });

  it('offers no Delete on a read-only endpoint', async () => {
    await openEditor(PANEL_DEFAULTS.right, true);
    expect(await page.getByRole('button', { name: /^Delete / }).count()).toBe(0);
  });

  it('scrolls unwrapped lines inside the editor', async () => {
    await openEditor(PANEL_DEFAULTS.right);
    const widths = () =>
      page.evaluate<{ view: number; content: number }>(
        "(() => { const s = document.querySelector('.ep-editor .cm-scroller'); return { view: s.clientWidth, content: s.scrollWidth }; })()"
      );
    if ((await wrapButton().getAttribute('aria-pressed')) !== 'true') await wrapButton().click();
    await expect.poll(async () => (await widths()).content - (await widths()).view).toBeLessThanOrEqual(0);
    // Turned off from inside the editor, as an author would.
    await page.locator('.ep-editor .cm-content').click({ position: { x: 60, y: 12 } });
    await wrapButton().click();
    expect(await wrapButton().getAttribute('aria-pressed')).toBe('false');
    await expect.poll(async () => (await widths()).content - (await widths()).view).toBeGreaterThan(0);
    await page.locator('.ep-editor .cm-scroller').hover();
    await page.mouse.wheel(400, 0);
    await expect.poll(() => page.evaluate<number>("document.querySelector('.ep-editor .cm-scroller').scrollLeft")).toBeGreaterThan(0);
    const m = await measure();
    expect(m.scroller.right).toBeLessThanOrEqual(m.frame.right);
    expect(m.frame.right).toBeLessThanOrEqual(m.dock.right);
  });
});
