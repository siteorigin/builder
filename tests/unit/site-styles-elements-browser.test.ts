/**
 * Site styles > Elements (#5386): the site's defaults for its headings, paragraphs, links and buttons, each choice one
 * edit and one undo step, keeping the element's other choices; a faint colour said beside its element; and Review
 * listing them, so Reset all takes them back. The real panel and store run in a real browser; what the panel sends is
 * applied by a real project session.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { PANEL_DEFAULTS } from '../../src/renderer/src/lib/layout';
import { ProjectSession } from '../../src/main/project/session';
// The panel reaches the page through the bundle alone: imported here too, so a change to it runs this file.
import '../../src/renderer/src/panels/SiteStyles.tsx?raw';
import '../../src/renderer/src/panels/SiteElements.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-styles-elements.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteStyles } from ${src('renderer/src/panels/SiteStyles')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  `import { openEditorDestination } from ${src('renderer/src/lib/open-destination')};`,
  'registerPacks(window.__packs);',
  // Where Project health sends a finding, as its "Go to" button does.
  'window.openDestination = openEditorDestination;',
  // The panel as the dock holds it, at the width the test names.
  "const root = createRoot(document.getElementById('root'));",
  "window.mount = (state, width, revision = 1) => { flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } })); flushSync(() => root.render(h('aside', { className: 'dock', style: { width: width + 'px', height: '860px', display: 'flex', flexDirection: 'column' } }, h('div', { className: 'dock-panel', style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } }, h(SiteStyles))))); };"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on' || path.endsWith('.on') || /\\.on[A-Z]/.test(path)) return () => {};
      if (path === 'project.apply') return window.calls.push(args), new Promise((done) => window.replies.push(done));
      if (path === 'app.info') return Promise.resolve({ dev: false });
      return Promise.resolve(undefined);
    }
  });
  window.calls = [];
  window.replies = [];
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
        name: 'site-styles-elements',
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

type Call = [{ operations: EditOperation[]; expectedRevision?: number }, { label: string; coalesceKey?: string }];

describe.skipIf(!browserInstalled)('Site styles’ Elements (#5386)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  let dir: string;
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'so-elements-panel-'));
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
    rmSync(dir, { recursive: true, force: true });
    expect(errors).toEqual([]);
  });

  /** Site styles at its Elements tab. */
  const show = async (state: ProjectState, revision = 0) => {
    await page.evaluate(`window.mount(${JSON.stringify(state)}, ${PANEL_DEFAULTS.right}, ${revision})`);
    await page.locator('#site-styles-tab-tok-elements').click();
  };
  /** Answer the oldest unanswered edit, and show the project as it left it. */
  const answer = async (state: ProjectState, revision: number) => {
    await page.evaluate(`window.replies.shift()({ ok: true, revision: ${revision}, results: [] })`);
    await show(state, revision);
  };
  const field = (element: string, name: string) =>
    page.getByRole('group', { name: element, exact: true }).getByRole('combobox', { name, exact: true });
  /** Choose, and take the one edit the panel sent for it. */
  const choose = async (select: ReturnType<typeof field>, value: string): Promise<Call> => {
    await page.evaluate('window.calls.length = 0');
    await select.selectOption(value);
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(1);
    return page.evaluate<Call>('window.calls[0]');
  };

  it('offers each element the fields it takes, each the theme’s own until the site chooses', async () => {
    await show(createStarterState('business', 'Test Studio', false));
    const groups = page.locator('#site-styles-panel-tok-elements [data-element]');
    await expect.poll(() => groups.count()).toBe(9);
    expect(
      await page.evaluate<string[]>(
        "[...document.querySelectorAll('#site-styles-panel-tok-elements [data-element]')].map((e) => e.dataset.element)"
      )
    ).toEqual(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'a', 'button']);
    for (const [element, names] of [
      ['Heading 2', ['Text style', 'Color']],
      ['Paragraphs', ['Text style', 'Color']],
      ['Links', ['Color', 'Underline', 'Focus ring']],
      ['Buttons', ['Focus ring']]
    ] as const) {
      const boxes = page.getByRole('group', { name: element, exact: true }).getByRole('combobox');
      expect(await boxes.count(), element).toBe(names.length);
      for (const name of names) expect(await field(element, name).inputValue(), `${element} ${name}`).toBe('');
    }
    expect(await field('Heading 2', 'Text style').locator('option').first().textContent()).toBe('The theme’s own');
    expect(await field('Links', 'Underline').locator('option').allTextContents()).toEqual([
      'The theme’s own',
      'Always',
      'On hover and focus, outside text'
    ]);
  });

  it('writes one undoable edit for each choice, keeping the element’s other choices', async () => {
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test Studio', false));
    const start = session.historyInfo().entries.length;
    await show(session.state);
    const steps = [
      [
        () => field('Heading 2', 'Text style'),
        'text.h3',
        { h2: { textStyle: { token: 'text.h3' } } },
        'Change the text style of Heading 2'
      ],
      [
        () => field('Heading 2', 'Color'),
        'color.brand',
        { h2: { textStyle: { token: 'text.h3' }, color: { token: 'color.brand' } } },
        'Change the color of Heading 2'
      ],
      [() => field('Heading 2', 'Text style'), '', { h2: { color: { token: 'color.brand' } } }, 'Reset the text style of Heading 2'],
      [
        () => field('Links', 'Focus ring'),
        'strong',
        { h2: { color: { token: 'color.brand' } }, a: { focus: 'strong' } },
        'Change the focus ring of Links'
      ]
    ] as const;
    for (const [select, value, after, label] of steps) {
      const [batch, opts] = await choose(select(), value);
      expect(batch.operations).toHaveLength(1);
      expect(batch.operations[0].type).toBe('token.setElementDefault');
      expect(opts.label).toBe(label);
      // Nothing joins it to the change before.
      expect(opts.coalesceKey).toBeUndefined();
      expect((await session.apply(batch, opts)).ok).toBe(true);
      expect(session.state.tokens.elementDefaults).toEqual(after);
      await answer(session.state, session.revision);
      await expect.poll(() => select().inputValue()).toBe(value);
    }
    expect(session.historyInfo().entries.length).toBe(start + 4);
    // Each undone on its own.
    expect((await session.undo()).ok).toBe(true);
    expect(session.state.tokens.elementDefaults).toEqual({ h2: { color: { token: 'color.brand' } } });
    expect((await session.undo()).ok).toBe(true);
    expect(session.state.tokens.elementDefaults).toEqual({ h2: { textStyle: { token: 'text.h3' }, color: { token: 'color.brand' } } });
  });

  it('says a colour too faint on the page beside its element, and lists the elements in Review for Reset all', async () => {
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test Studio', false));
    await show(session.state);
    const [batch, opts] = await choose(field('Paragraphs', 'Color'), 'color.surface');
    expect((await session.apply(batch, opts)).ok).toBe(true);
    await answer(session.state, session.revision);
    const warning = page.getByRole('group', { name: 'Paragraphs', exact: true }).locator('[data-element-contrast]');
    await expect
      .poll(() => warning.innerText())
      .toMatch(
        /^Paragraph text [a-z ]+ has a contrast of [\d.]+:1, below the 4\.5:1 that keeps it readable, and is low in 3 more places\.$/
      );
    // A readable one says nothing.
    const [fix, fixOpts] = await choose(field('Paragraphs', 'Color'), 'color.text');
    expect((await session.apply(fix, fixOpts)).ok).toBe(true);
    await answer(session.state, session.revision);
    await expect.poll(() => warning.count()).toBe(0);
    // Review, in Basics, lists them beside the other changes.
    await page.locator('#site-styles-tab-tok-basics').click();
    const review = page.locator('#site-styles-panel-tok-basics');
    await review
      .getByRole('button', { name: /^Review/ })
      .first()
      .click();
    await expect.poll(() => review.innerText()).toContain('Paragraphs instead of the theme’s own');
  });

  it('opens at the element a Project health contrast finding is about, in Elements, not Colors', async () => {
    await show(createStarterState('business', 'Test Studio', false));
    await page.locator('#site-styles-tab-tok-basics').click();
    // The destination a paragraph colour's contrast finding gives (lib/destinations.ts), opened as its button opens it.
    await page.evaluate("window.openDestination({ kind: 'colors', scheme: 'light', element: 'p' })");
    await expect.poll(() => page.locator('.ss-head [role="tab"][aria-selected="true"]').textContent()).toBe('Elements');
    await expect
      .poll(() => page.evaluate<string | null>("document.activeElement?.getAttribute('data-element-field') ?? null"))
      .toBe('p:color');
  });
});
