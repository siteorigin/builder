/**
 * Site styles > Elements (#5386, #5943): the site's defaults for its headings, paragraphs, links and buttons, each drawn
 * as the site draws it and said in words, the site's choices told from the theme's own, each choice one edit and one
 * undo step, keeping the element's other choices; a reset for a whole element; two levels drawn alike said to; a faint
 * colour said beside its element; and Review listing them, so Reset all takes them back. The real panel and store run in a real browser; what the panel sends is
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

  /** Site styles shows one section at a time, chosen from its list (#6719): back to the list first when another is open. */
  const showSection = async (id: string) => {
    if (await page.locator(`#site-styles-section-${id}`).isVisible()) return;
    const back = page.locator('.ss-section:not([hidden]) .ss-back');
    if (await back.count()) await back.click();
    await page.locator(`#site-styles-row-${id}`).click();
  };
  /** Site styles at its Elements section. */
  const show = async (state: ProjectState, revision = 0) => {
    await page.evaluate(`window.mount(${JSON.stringify(state)}, ${PANEL_DEFAULTS.right}, ${revision})`);
    await showSection('tok-elements');
  };
  /** Answer the oldest unanswered edit, and show the project as it left it. */
  const answer = async (state: ProjectState, revision: number) => {
    await page.evaluate(`window.replies.shift()({ ok: true, revision: ${revision}, results: [] })`);
    await show(state, revision);
  };
  const row = (element: string) => page.getByRole('group', { name: element, exact: true });
  const field = (element: string, name: string) => row(element).getByRole('combobox', { name, exact: true });
  /** What a row says its element is drawn in. */
  const said = (element: string) => row(element).locator('.ss-el-meta').innerText();
  /** Open an element's row at its fields, as a click on its head does. */
  const open = async (element: string) => {
    const toggle = row(element).locator('.ss-el-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await expect.poll(() => toggle.getAttribute('aria-expanded')).toBe('true');
  };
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
    // Closed, a row shows its element and no fields.
    expect(await page.locator('#site-styles-panel-tok-elements select').count()).toBe(0);
    for (const [element, names] of [
      ['Heading 2', ['Text style', 'Color']],
      ['Paragraphs', ['Text style', 'Color']],
      ['Links', ['Color', 'Underline on links standing alone', 'Focus ring']],
      ['Buttons', ['Focus ring']]
    ] as const) {
      await open(element);
      const boxes = row(element).getByRole('combobox');
      expect(await boxes.count(), element).toBe(names.length);
      for (const name of names) expect(await field(element, name).inputValue(), `${element} ${name}`).toBe('');
      // One open at a time.
      expect(await page.locator('#site-styles-panel-tok-elements .ss-el-toggle[aria-expanded="true"]').count()).toBe(1);
    }
    // Each says what the theme's own is.
    await open('Heading 2');
    expect(await field('Heading 2', 'Text style').locator('option').first().textContent()).toBe('Heading 2 (the theme’s own)');
    expect(await field('Heading 2', 'Color').locator('option').first().textContent()).toBe('Primary text (the theme’s own)');
    await open('Links');
    expect(await field('Links', 'Underline on links standing alone').locator('option').allTextContents()).toEqual([
      'Always (the theme’s own)',
      'Always',
      'On hover and focus'
    ]);
    expect(await field('Links', 'Focus ring').locator('option').allTextContents()).toEqual(['2px (the theme’s own)', 'Stronger, 3px']);
    // Untouched, each row says the theme's own in words, and has nothing to reset.
    expect(await said('Heading 2')).toBe('Theme: Heading 2 in Primary text');
    expect(await said('Links')).toBe('Theme: Brand, always underlined, 2px focus ring');
    expect(await said('Buttons')).toBe('Theme: 2px focus ring');
    expect(await page.locator('#site-styles-panel-tok-elements .reset-dot').count()).toBe(0);
    // The toggle's name starts with the words it shows.
    expect(await row('Paragraphs').locator('.ss-el-toggle').innerText()).toMatch(/^Text/);
  });

  it('says the site’s choices apart from the theme’s, resets a whole element in one step, and says two levels drawn alike', async () => {
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test Studio', false));
    await show(session.state);
    await open('Heading 2');
    const [batch, opts] = await choose(field('Heading 2', 'Text style'), 'text.h3');
    expect((await session.apply(batch, opts)).ok).toBe(true);
    await answer(session.state, session.revision);
    // Its choice said as it is, the theme's colour said as the theme's; Heading 3, untouched, now looks the same.
    await expect.poll(() => said('Heading 2')).toBe('Heading 3 in the theme’s Primary text. Looks the same as H3');
    await expect.poll(() => said('Heading 3')).toBe('Theme: Heading 3 in Primary text. Looks the same as H2');
    expect(await row('Heading 2').locator('.ss-el-chosen').allTextContents()).toEqual(['Heading 3']);
    // The row's reset takes every field of it back, as one edit.
    await page.evaluate('window.calls.length = 0');
    await row('Heading 2').getByRole('button', { name: "Set Heading 2 back to the theme's look", exact: true }).click();
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(1);
    const [reset, resetOpts] = await page.evaluate<Call>('window.calls[0]');
    expect(reset.operations).toEqual([{ type: 'token.setElementDefault', tag: 'h2', patch: { textStyle: null, color: null } }]);
    expect(resetOpts.label).toBe('Reset Heading 2 to the theme’s own');
    expect((await session.apply(reset, resetOpts)).ok).toBe(true);
    expect(session.state.tokens.elementDefaults ?? {}).toEqual({});
    await answer(session.state, session.revision);
    await expect.poll(() => said('Heading 2')).toBe('Theme: Heading 2 in Primary text');
    await expect.poll(() => said('Heading 3')).toBe('Theme: Heading 3 in Primary text');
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
      await open(label.endsWith('Links') ? 'Links' : 'Heading 2');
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
    await open('Paragraphs');
    const [batch, opts] = await choose(field('Paragraphs', 'Color'), 'color.surface');
    expect((await session.apply(batch, opts)).ok).toBe(true);
    await answer(session.state, session.revision);
    const warning = row('Paragraphs').locator('[data-element-contrast]');
    await expect
      .poll(() => warning.innerText())
      .toMatch(
        /^Paragraph text [a-z ]+ has a contrast of [\d.]+:1, below the 4\.5:1 that keeps it readable, and is low in 3 more places\.$/
      );
    // The colour field is described by the advice, and the advice arrives in a polite live region, so it is heard there.
    const warningId = await warning.getAttribute('id');
    expect(await field('Paragraphs', 'Color').getAttribute('aria-describedby')).toBe(warningId);
    expect(await warning.locator('xpath=..').getAttribute('aria-live')).toBe('polite');
    // A readable one says nothing.
    const [fix, fixOpts] = await choose(field('Paragraphs', 'Color'), 'color.text');
    expect((await session.apply(fix, fixOpts)).ok).toBe(true);
    await answer(session.state, session.revision);
    await expect.poll(() => warning.count()).toBe(0);
    expect(await field('Paragraphs', 'Color').getAttribute('aria-describedby')).toBeNull();
    // Review, in Basics, lists them beside the other changes.
    await showSection('tok-basics');
    const review = page.locator('#site-styles-panel-tok-basics');
    await review
      .getByRole('button', { name: /^Review/ })
      .first()
      .click();
    await expect.poll(() => review.innerText()).toContain('Paragraphs instead of the theme’s own');
  });

  it('opens at the element a Project health contrast finding is about, in Elements, not Colors', async () => {
    await show(createStarterState('business', 'Test Studio', false));
    await showSection('tok-basics');
    // The destination a paragraph colour's contrast finding gives (lib/destinations.ts), opened as its button opens it.
    await page.evaluate("window.openDestination({ kind: 'colors', scheme: 'light', element: 'p' })");
    await expect.poll(() => page.locator('.ss-section:not([hidden]) .ss-section-title').textContent()).toBe('Elements');
    // The row it is about opens to show it.
    await expect.poll(() => row('Paragraphs').locator('.ss-el-toggle').getAttribute('aria-expanded')).toBe('true');
    await expect
      .poll(() => page.evaluate<string | null>("document.activeElement?.getAttribute('data-element-field') ?? null"))
      .toBe('p:color');
  });
});
