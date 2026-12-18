/**
 * Project health's on-demand checks, in a real browser (#5307): the responsive layout check runs only when Check
 * responsive layout is pressed (never as the project changes), says what each width found with the way to the element
 * at the width it was measured at, and is called off when Project health closes; the project's own styles nothing uses
 * are listed with a Remove that asks for nothing in their place; and a design warning offers Fix with AI. An entry's own
 * page is checked as a page is (#6369). The last check completed is listed again when Project health is reopened (#6983).
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import type { ResponsiveCheckResult } from '@shared/responsive-check';
import type { InstanceNode } from '@shared/types';
import { FOUNDATION_AUTHOR } from './fixtures/packs';
import { placeOnHome, servicesGrid } from './fixtures/inspection-ref-designs';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://responsive-health.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { setOpenWriter } from ${renderer('lib/post-draft')};`,
  // A writer whose text is saved, or not, when asked.
  'window.__writer = (saves) => void setOpenWriter(async () => saves);',
  'window.__slowWriter = () => void setOpenWriter(() => new Promise((done) => (window.__saved = done)));',
  'const snapshot = (revision) => ({ state: window.__project, revision, workspaceKey: window.__opening ?? "w1", conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: window.__diagnostics, history: { entries: [] } });',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'health' }, pageId: window.__project.site.homePageId, viewport: 1280, keptSampleContent: [], snapshot: snapshot(1) }));",
  "let root = createRoot(document.getElementById('root'));",
  'flushSync(() => root.render(h(HealthModal)));',
  // An edit landing: the project sent again at a later revision.
  'window.__edit = (revision) => flushSync(() => useStore.setState({ snapshot: snapshot(revision) }));',
  // Project health closing.
  'window.__close = () => flushSync(() => root.unmount());',
  // And opened again, as the store then stands.
  "window.__reopen = () => { root = createRoot(document.getElementById('root')); flushSync(() => { useStore.setState({ modal: { kind: 'health' } }); root.render(h(HealthModal)); }); };",
  // The editor showing something else (a post previewed).
  'window.__show = (view) => flushSync(() => useStore.setState(view));',
  // The Inspector beside it, for an edit made where a jump lands.
  "window.__inspect = () => { const at = document.body.appendChild(document.createElement('div')); flushSync(() => createRoot(at).render(h('div', { id: 'dock-panel-inspect' }, h(Inspector)))); };",
  'window.__store = () => { const s = useStore.getState(); return { modal: s.modal, selection: s.selection, viewport: s.viewport, styleScope: s.styleScope, pageId: s.pageId, templateMode: s.templateMode }; };'
].join('\n');

/**
 * The preload bridge: every call answers nothing; each responsive check asked for (window.__checks) waits for
 * window.__answer, each one called off is recorded (window.__cancels), and each edit applied (window.__applied) is
 * recorded and answered as done.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__checks = [];
  window.__cancels = [];
  window.__applied = [];
  window.__undone = [];
  const own = {
    undoEntry: async (entryId, opening) => (window.__undone.push([entryId, opening]), { ok: true, revision: 3 }),
    checkResponsiveLayout: (opening, pageId) => new Promise((resolve) => { window.__checks.push([opening, pageId]); window.__answer = resolve; }),
    cancelResponsiveLayout: async (opening) => void window.__cancels.push(opening),
    apply: async (batch, opts) => (window.__applied.push([batch, opts?.label]), { ok: true, revision: 2, entryId: 'e' + window.__applied.length })
  };
  const project = new Proxy({}, { get: (_, key) => (Object.hasOwn(own, key) ? own[key] : any('project.' + String(key))) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
  for (const id of ['style', 'prim-style']) localStorage.setItem('section:' + id, '1');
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
        name: 'responsive-health',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Project health did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

describe.skipIf(!browserInstalled)('Project health’s on-demand checks (#5307)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const base = createStarterState('business', 'Test Studio', false);
  const state = applyOperations(base, [
    { type: 'token.create', group: 'color', label: 'Teal', value: '#008080' },
    { type: 'collection.create', collectionId: 'journal', name: 'Journal', kind: 'editorial', singularName: 'Post', route: '/journal/' },
    {
      type: 'entry.create',
      collectionId: 'journal',
      entryId: 'en_spring',
      title: 'Spring classes',
      slug: 'spring-classes',
      publishedAt: '2026-01-02',
      draft: false
    },
    { type: 'entry.create', collectionId: 'journal', entryId: 'en_autumn', title: 'Autumn notes', slug: 'autumn-notes' },
    {
      type: 'node.insert',
      newNodeId: 'n_welcome',
      owner: { kind: 'page', id: base.site.homePageId },
      primitive: 'heading',
      text: 'Welcome'
    },
    // Its own widths at every size and on desktops alone, which a phone's repair leaves as they are.
    ...(['base', 'desktop'] as const).map((scope, i) => ({
      type: 'node.setStyle',
      owner: { kind: 'page', id: base.site.homePageId },
      nodeId: 'n_welcome',
      scope,
      property: 'maxWidth',
      value: `${640 + i * 80}px`
    }))
  ] as EditOperation[]).state;
  const home = state.site.homePageId;
  const hero = state.pages[home].rootIds[0];
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const open = async (diagnostics: object[] = []) => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__diagnostics = ${json(diagnostics)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByTestId('health-responsive').waitFor();
  };
  const section = () => page.getByTestId('health-responsive');
  const rows = () => section().locator('.health-row');

  it('checks a page only when asked, says what each width found, and shows its element at the width measured', async () => {
    await open();
    // Opened, and edited meanwhile: nothing is measured.
    await page.evaluate('window.__edit(2)');
    await page.evaluate('window.__edit(3)');
    expect(await page.evaluate('window.__checks')).toEqual([]);
    expect(await section().locator('select').inputValue()).toBe(home);

    await section().getByRole('button', { name: 'Check responsive layout' }).click();
    expect(await page.evaluate('window.__checks')).toEqual([['w1', home]]);
    await expect.poll(() => section().getByRole('button', { name: 'Cancel' }).count()).toBe(1);
    expect(await section().locator('select').isDisabled()).toBe(true);

    const ref = { owner: { kind: 'page', id: home }, nodeId: hero };
    const width = (viewport: string, px: number, findings: object[]) => ({ viewport, width: px, findings });
    const answer: ResponsiveCheckResult = {
      ok: true,
      pageId: home,
      widths: [
        width('phone', 390, [
          { kind: 'horizontal-overflow', message: 'The page is 420px wide in a 390px viewport.' },
          { kind: 'element-overflow', message: 'Extends beyond the viewport (0–420px of 390px).', text: 'Book a visit', ref }
        ]),
        width('tablet', 834, [
          { kind: 'element-overflow', message: 'Extends beyond the viewport (0–900px of 834px).', text: 'Book a visit', ref },
          { kind: 'clipped-text', message: 'Text is cut off at its bottom.', text: 'Opening hours', ref }
        ]),
        { ...width('desktop', 1280, []), error: 'The preview did not respond in time.' }
      ] as never
    };
    await page.evaluate(`window.__answer(${json(answer)})`);
    await expect.poll(() => rows().count()).toBe(4);
    // Each width's own measurement, where they differ.
    expect(await rows().locator('.health-text').allTextContents()).toEqual([
      'The page scrolls sidewaysAt phone width: The page is 420px wide in a 390px viewport.',
      'Goes past the edge of the screen “Book a visit”At phone width: Extends beyond the viewport (0–420px of 390px). At tablet width: Extends beyond the viewport (0–900px of 834px).',
      'Text is cut off “Opening hours”At tablet width: Text is cut off at its bottom.',
      'Couldn’t measure at desktop width. The preview did not respond in time.'
    ]);
    expect(await section().locator('h3').textContent()).toBe('Responsive layout 3');
    // The page measured is named, and the live region says what was found and what couldn't be measured.
    expect(await section().locator('.health-note').last().textContent()).toMatch(/^ ?Checked the “?Home”? page\.$/);
    expect(await section().getByRole('status').textContent()).toBe('3 layout problems found, and one width couldn’t be measured.');
    expect(await rows().nth(0).getByRole('button').allTextContents()).toEqual(['Open page', ' Fix with AI']);

    // An edit since: said, with the way to check again.
    await page.evaluate('window.__edit(4)');
    await expect.poll(() => section().locator('.health-note.stale').count()).toBe(1);
    expect(await section().getByRole('button', { name: 'Check again' }).count()).toBe(1);

    // Found at tablet width alone: shown at tablet width, with Tablet alone styled (#6975).
    await rows().nth(2).getByRole('button', { name: 'Show on page' }).click();
    expect(await page.evaluate('window.__store()')).toMatchObject({
      modal: null,
      viewport: 834,
      styleScope: 'tablet',
      selection: { owner: { kind: 'page', id: home }, instancePath: [], nodeId: hero }
    });
  });

  it('checks the entry in preview, or any other, names it, and shows its element in the layout on that entry (#6369)', async () => {
    await open();
    const select = section().locator('select');
    const labels = (await select.locator('optgroup').all()).map((g) => g.getAttribute('label'));
    expect(await Promise.all(labels)).toEqual(['Pages', 'Journal']);
    expect((await select.locator('optgroup').nth(1).locator('option').allTextContents()).sort()).toEqual([
      'Draft: Autumn notes (/journal/autumn-notes/)',
      'Spring classes (/journal/spring-classes/)'
    ]);
    expect(await select.inputValue()).toBe(home);

    // Previewed: the entry on the canvas, then wherever a visitor's link went on to.
    const preview = (at: string | null) =>
      page.evaluate(
        `window.__show(${json({ post: { collectionId: 'journal', entryId: 'en_spring' }, workspace: null, mode: 'preview', postView: 'preview', postPreviewAt: at })})`
      );
    await preview(null);
    await expect.poll(() => select.inputValue()).toBe('en_spring');
    await preview('/journal/autumn-notes/');
    await expect.poll(() => select.inputValue()).toBe('en_autumn');
    await preview('/');
    await expect.poll(() => select.inputValue()).toBe(home);
    // Spring stays the post open in Content: Autumn is the one checked, and shown.
    await preview('/journal/autumn-notes/');
    await expect.poll(() => select.inputValue()).toBe('en_autumn');

    await section().getByRole('button', { name: 'Check responsive layout' }).click();
    expect(await page.evaluate('window.__checks')).toEqual([['w1', 'en_autumn']]);
    const layout = state.collections.journal.settings.template!;
    const ref = { owner: { kind: 'template', id: 'journal' }, nodeId: layout.rootIds[0] };
    const finding = { kind: 'element-overflow', message: 'Extends beyond the viewport.', text: 'Autumn notes', ref };
    const widths = [
      { viewport: 'phone', width: 390, findings: [finding] },
      { viewport: 'tablet', width: 834, findings: [] },
      { viewport: 'desktop', width: 1280, findings: [] }
    ];
    await page.evaluate(`window.__answer(${json({ ok: true, pageId: 'en_autumn', widths })})`);
    await expect.poll(() => rows().count()).toBe(1);
    expect((await section().locator('.health-note').last().textContent())?.trim()).toBe('Checked the “Autumn notes” post.');

    // What is being written could not be saved: nothing moves.
    await page.evaluate('window.__writer(false)');
    await rows().nth(0).getByRole('button', { name: 'Show on page' }).click();
    await page.waitForTimeout(100);
    expect(await page.evaluate('window.__store()')).toMatchObject({ modal: { kind: 'health' }, viewport: 1280, templateMode: null });
    // Checked again while it saves: the jump gives way to the new check, which is not called off.
    await page.evaluate('window.__slowWriter()');
    await rows().nth(0).getByRole('button', { name: 'Show on page' }).click();
    await section().getByRole('button', { name: 'Check again' }).click();
    await page.evaluate('window.__saved(true)');
    await page.waitForTimeout(100);
    expect(await page.evaluate('window.__store()')).toMatchObject({ modal: { kind: 'health' }, templateMode: null });
    expect(await page.evaluate('window.__cancels')).toEqual([]);
    await page.evaluate(`window.__answer(${json({ ok: true, pageId: 'en_autumn', widths })})`);
    await expect.poll(() => rows().count()).toBe(1);
    await page.evaluate('window.__writer(true)');

    await rows().nth(0).getByRole('button', { name: 'Show on page' }).click();
    await expect
      .poll(() => page.evaluate('window.__store()'))
      .toMatchObject({
        modal: null,
        viewport: 390,
        styleScope: 'phone',
        templateMode: { collectionId: 'journal', entryId: 'en_autumn' },
        selection: { ...ref, instancePath: [] }
      });
  });

  it('styles a size alone where a finding at that size alone is shown, as choosing the size does (#6975)', async () => {
    const heading = { owner: { kind: 'page', id: home }, instancePath: [], nodeId: 'n_welcome' };
    const other = { owner: { kind: 'page', id: home }, instancePath: [], nodeId: hero };
    const gone = { owner: { kind: 'page', id: home }, nodeId: 'gone' };
    const clipped = { kind: 'clipped-text', message: 'Text is cut off at its right.', text: 'Welcome', ref: heading };
    const wide = { kind: 'element-overflow', message: 'Extends beyond the viewport.', text: 'Book a visit', ref: other };
    const lost = { kind: 'clipped-text', message: 'Text is cut off at its bottom.', text: 'Opening hours', ref: gone };
    const answer = {
      ok: true,
      pageId: home,
      widths: [
        { viewport: 'phone', width: 390, findings: [clipped, wide, lost] },
        { viewport: 'tablet', width: 834, findings: [wide] },
        { viewport: 'desktop', width: 1280, findings: [] }
      ]
    };
    // At Desktop, with `scope` styled on what is selected (the design locked, or not), a finding's Show on page is pressed.
    const jump = async (
      text: string,
      scope: string,
      { selection = null as object | null, locked = false, project = null as ProjectState | null, close = true } = {}
    ) => {
      await open();
      if (locked)
        await page.evaluate(
          'window.__project = { ...window.__project, manifest: { ...window.__project.manifest, editingMode: "content" } }; window.__edit(1)'
        );
      if (project) await page.evaluate(`window.__project = ${json(project)}; window.__edit(1)`);
      // Selected first: another selection starts a container width or Desktop alone back at All sizes.
      await page.evaluate(`window.__show(${json({ selection, viewport: 1280 })})`);
      await page.evaluate(`window.__show(${json({ styleScope: scope })})`);
      await section().getByRole('button', { name: 'Check responsive layout' }).click();
      await page.evaluate(`window.__answer(${json(answer)})`);
      await expect.poll(() => rows().count()).toBe(3);
      // A finding whose element is no longer there offers Open page in its place (#6983); it too only changes the width.
      await rows()
        .filter({ hasText: text })
        .getByRole('button', { name: text === 'Opening hours' ? 'Open page' : 'Show on page' })
        .click();
      const at = (await page.evaluate('window.__store()')) as { viewport: number; styleScope: string; modal: unknown };
      if (close) await page.context().close();
      return { viewport: at.viewport, styleScope: at.styleScope, modal: at.modal };
    };
    const phone = { viewport: 390, styleScope: 'phone', modal: null };
    const widthOnly = { viewport: 390, styleScope: 'base', modal: null };
    // At phone width alone: Phone alone is styled, from All sizes and from Desktop alone, as the toolbar's Phone does.
    expect(await jump('Welcome', 'base')).toEqual(phone);
    expect(await jump('Welcome', 'desktop', { selection: heading })).toEqual(phone);
    // A container width being edited on the element applies at every screen size, and stays; one being edited on
    // another element goes back to All sizes as the heading is selected, as it always does, and Phone is then styled.
    expect(await jump('Welcome', 'cq-medium', { selection: heading })).toEqual({ ...phone, styleScope: 'cq-medium' });
    expect(await jump('Welcome', 'cq-medium', { selection: other })).toEqual(phone);
    // Found at phone and tablet widths, with nothing left to select, or with the design locked: only the width changes.
    expect(await jump('Book a visit', 'base')).toEqual(widthOnly);
    expect(await jump('Opening hours', 'base')).toEqual(widthOnly);
    expect(await jump('Welcome', 'base', { locked: true })).toEqual(widthOnly);
    // Nor does a heading locked where it is, whose styles can't be changed until it is unlocked.
    const fixed = applyOperations(state, [
      { type: 'node.setLocked', owner: { kind: 'page', id: home }, nodeId: 'n_welcome', locked: true }
    ] as EditOperation[]).state;
    expect(await jump('Welcome', 'base', { project: fixed })).toEqual(widthOnly);

    // A change made in the Inspector where the jump landed is the phone's alone: the desktop keeps its own.
    expect(await jump('Welcome', 'base', { close: false })).toEqual(phone);
    await page.evaluate('window.__inspect()');
    const field = page.locator('.style-row[data-prop="maxWidth"] input');
    await field.fill('300px');
    await field.press('Enter');
    await expect.poll(() => page.evaluate('window.__applied.length')).toBe(1);
    const [[{ operations: batch }]] = (await page.evaluate('window.__applied')) as [[{ operations: EditOperation[] }]];
    expect(batch).toEqual([expect.objectContaining({ type: 'node.setStyle', nodeId: 'n_welcome', scope: 'phone', property: 'maxWidth' })]);
    const was = state.pages[home].nodes.n_welcome.styles;
    const styles = applyOperations(state, batch).state.pages[home].nodes.n_welcome.styles;
    expect(styles?.phone?.maxWidth).toBe('300px');
    expect(styles?.base?.maxWidth).toBe('640px');
    expect(styles?.desktop?.maxWidth).toBe('720px');
    expect({ ...styles, phone: undefined }).toEqual({ ...was, phone: undefined });
  });

  it('keeps a container width being edited on the element a layout’s finding shows, as its layout opens again (#6975)', async () => {
    await open();
    const layout = state.collections.journal.settings.template!;
    const ref = { owner: { kind: 'template', id: 'journal' }, instancePath: [], nodeId: layout.rootIds[0] };
    const finding = { kind: 'clipped-text', message: 'Text is cut off at its right.', text: 'Autumn notes', ref };
    const widths = [
      { viewport: 'phone', width: 390, findings: [finding] },
      { viewport: 'tablet', width: 834, findings: [] },
      { viewport: 'desktop', width: 1280, findings: [] }
    ];
    // The layout open on the entry, its element selected with a container width styled.
    await page.evaluate(`window.__show(${json({ templateMode: { collectionId: 'journal', entryId: 'en_autumn' }, selection: ref })})`);
    await page.evaluate(`window.__show(${json({ styleScope: 'cq-narrow' })})`);
    await expect.poll(() => section().locator('select').inputValue()).toBe('en_autumn');
    await section().getByRole('button', { name: 'Check responsive layout' }).click();
    await page.evaluate(`window.__answer(${json({ ok: true, pageId: 'en_autumn', widths })})`);
    await expect.poll(() => rows().count()).toBe(1);
    await page.evaluate('window.__writer(true)');
    await rows().nth(0).getByRole('button', { name: 'Show on page' }).click();
    await expect
      .poll(() => page.evaluate('window.__store()'))
      .toMatchObject({
        modal: null,
        viewport: 390,
        styleScope: 'cq-narrow',
        templateMode: { collectionId: 'journal', entryId: 'en_autumn' },
        selection: ref
      });
  });

  it('lists text whose contrast couldn’t be measured, never as a clean page, until a check measures it', async () => {
    await open();
    const ref = { owner: { kind: 'page', id: home }, nodeId: hero };
    const widths = (unverified: number) =>
      (['phone', 'tablet', 'desktop'] as const).map((viewport, i) => ({
        viewport,
        width: [390, 834, 1280][i],
        checks: { contrast: { checked: 5, failed: 0, unverified } },
        findings: unverified
          ? [{ kind: 'contrast-unverified', message: 'It is over an image.', text: 'Now only the exceptions wait', ref }]
          : []
      }));
    const run = async (name: string, unverified: number) => {
      await section().getByRole('button', { name }).click();
      await page.evaluate(`window.__answer(${json({ ok: true, pageId: home, widths: widths(unverified) })})`);
    };

    await run('Check responsive layout', 1);
    await expect.poll(() => rows().count()).toBe(1);
    expect(await rows().locator('.health-text').allTextContents()).toEqual([
      'Check this text’s contrast by eye “Now only the exceptions wait”At every width: It is over an image.'
    ]);
    expect(await rows().nth(0).getAttribute('class')).toContain('quiet');
    expect(await rows().nth(0).getByRole('button').allTextContents()).toEqual(['Show on page', ' Review with AI']);
    expect(await section().locator('h3').textContent()).toBe('Responsive layout ');
    expect(await section().getByRole('status').textContent()).toBe(
      'No layout problems found. Some text’s contrast couldn’t be measured, so check it by eye.'
    );

    // More unmeasured than listed: said too.
    await run('Check again', 3);
    await expect.poll(() => rows().count()).toBe(4);
    expect(await rows().nth(1).textContent()).toContain('More text to check at phone width. The contrast of 2 more pieces of text');

    await run('Check again', 0);
    await expect.poll(() => rows().allTextContents()).toEqual(['No layout problems found at phone, tablet or desktop width.']);
    expect(await section().getByRole('status').textContent()).toBe('No layout problems found.');

    // Not all of the page measured: no clean claim for the whole of it.
    await section().getByRole('button', { name: 'Check again' }).click();
    const partial = widths(0).map((w) => ({ ...w, checks: { contrast: { checked: 5, failed: 0, unverified: 0, incomplete: true } } }));
    await page.evaluate(`window.__answer(${json({ ok: true, pageId: home, widths: partial })})`);
    await expect.poll(() => rows().allTextContents()).toEqual(['No layout problems found in what this check covered.']);
    expect(await section().getByRole('status').textContent()).toBe('No layout problems found in what this check covered.');
  });

  /** A check of the home page that finds two elements at phone width: its hero, and a text in another section. */
  const second = state.pages[home].rootIds[1];
  const twoFound = (extra: object = {}) => ({
    ok: true,
    pageId: home,
    widths: [
      {
        viewport: 'phone',
        width: 390,
        findings: [hero, second].map((nodeId) => ({
          kind: 'small-tap-target',
          message: 'Is 20px tall.',
          text: 'Read more',
          ref: { owner: { kind: 'page', id: home }, nodeId }
        }))
      },
      { viewport: 'tablet', width: 834, findings: [] },
      { viewport: 'desktop', width: 1280, findings: [] }
    ].map((w) => ({ ...w, ...extra }))
  });
  const note = async () => (await section().locator('.health-note').nth(1).textContent())?.trim();
  const checkTwo = async () => {
    await section().getByRole('button', { name: 'Check responsive layout' }).click();
    await page.evaluate(`window.__answer(${json(twoFound())})`);
    await expect.poll(() => rows().count()).toBe(2);
  };
  const leaveFrom = async (row: number) => {
    await rows().nth(row).getByRole('button', { name: 'Show on page' }).click();
    await page.evaluate('window.__close()');
  };
  const carryOn = () => page.getByRole('button', { name: 'Carry on in Responsive layout' }).click();
  const summary = () => page.locator('.health-summary .health-review-line').textContent();
  const GONE = 'This element is no longer on the page.';
  const selected = () => page.evaluate('window.__store().selection.nodeId');

  it('lists the last check again when the author comes back from a finding, without measuring again (#6983)', async () => {
    await open();
    await checkTwo();
    await leaveFrom(1);
    expect(await selected()).toBe(second);

    // Back from another page: the page checked is named, and is the one Check again measures.
    const other = state.site.pageOrder.find((id) => id !== home)!;
    await page.evaluate(`window.__show({ pageId: ${json(other)} })`);
    await page.evaluate('window.__reopen()');
    await expect.poll(() => rows().count()).toBe(2);
    expect(await note()).toMatch(/^Checked the “?Home”? page\.$/);
    expect(await section().locator('select').inputValue()).toBe(home);
    expect(await page.evaluate('window.__checks')).toHaveLength(1);
    // The summary carries on from the finding left, not the one above it that says the same.
    expect(await summary()).toBe('You went to fix this: Too small to tap “Read more”');
    await carryOn();
    expect(await rows().nth(1).getAttribute('class')).toContain('arrived');
    await leaveFrom(0);
    expect(await selected()).toBe(hero);

    // An edit made meanwhile: still listed, and said to be out of date until the page is checked again.
    await page.evaluate(`window.__edit(2); window.__show({ pageId: ${json(other)} })`);
    await page.evaluate('window.__reopen()');
    await expect.poll(() => rows().count()).toBe(2);
    expect(await note()).toContain('The project has changed since');
    expect(await section().locator('.health-note.stale').count()).toBe(1);
    await section().getByRole('button', { name: 'Check again' }).click();
    expect(await page.evaluate('window.__checks')).toEqual([
      ['w1', home],
      ['w1', home]
    ]);
    // What is still listed isn't known while it measures; the one left for has gone once a check no longer finds it.
    await page.evaluate('window.__edit(2)');
    expect(await summary()).toBe('You went to fix this: Too small to tap “Read more”');
    await page.evaluate(`window.__answer(${json(twoFound({ findings: [] }))})`);
    await expect.poll(() => rows().allTextContents()).toEqual(['No layout problems found at phone, tablet or desktop width.']);
    expect(await section().locator('.health-note.stale').count()).toBe(0);
    await expect.poll(summary).toBe('What you went to fix is no longer listed, so carry on with the next one.');
  });

  it('opens on the page last checked, not the one shown, and carries on by finding when their order changed (#6983)', async () => {
    await open();
    const other = state.site.pageOrder.find((id) => id !== home)!;
    await section().locator('select').selectOption(other);
    await section().getByRole('button', { name: 'Check responsive layout' }).click();
    const roots = state.pages[other].rootIds;
    const answer = (nodeIds: string[]) =>
      json({
        ok: true,
        pageId: other,
        widths: ['phone', 'tablet', 'desktop'].map((viewport, i) => ({
          viewport,
          width: [390, 834, 1280][i],
          findings: nodeIds.map((nodeId) => ({
            kind: 'small-tap-target',
            message: 'Is 20px tall.',
            text: 'Read more',
            ref: { owner: { kind: 'page', id: other }, nodeId }
          }))
        }))
      });
    await page.evaluate(`window.__answer(${answer([roots[0], roots[1]])})`);
    await expect.poll(() => rows().count()).toBe(2);
    await leaveFrom(1);
    await page.evaluate(`window.__show({ pageId: ${json(home)} }); window.__reopen()`);
    expect(await section().locator('select').inputValue()).toBe(other);
    await section().getByRole('button', { name: 'Check again' }).click();
    expect((await page.evaluate<unknown[]>('window.__checks')).at(-1)).toEqual(['w1', other]);
    await page.evaluate(`window.__answer(${answer([roots[1], roots[0]])})`);
    await expect.poll(() => rows().count()).toBe(2);
    await carryOn();
    expect(await rows().nth(0).getAttribute('class')).toContain('arrived');
  });

  it('keeps the last completed check when a later one is cancelled, closed on or fails (#6983)', async () => {
    await open();
    await checkTwo();
    const again = () => section().getByRole('button', { name: 'Check again' }).click();
    await again();
    expect(await rows().count()).toBe(0);
    await section().getByRole('button', { name: 'Cancel' }).click();
    await page.evaluate(`window.__answer(${json(twoFound({ findings: [] }))})`);
    await page.waitForTimeout(50);
    expect(await rows().count()).toBe(2);

    // Closed while it measures: called off, and its answer that comes anyway is no one's.
    await again();
    await page.evaluate('window.__close()');
    expect(await page.evaluate('window.__cancels')).toEqual(['w1', 'w1']);
    await page.evaluate(`window.__answer(${json(twoFound({ findings: [] }))})`);
    await page.evaluate('window.__reopen()');
    await expect.poll(() => rows().count()).toBe(2);

    // Nothing measured at any width: said above the findings of the last check, which are there to come back to.
    await again();
    await page.evaluate(`window.__answer(${json(twoFound({ findings: [], error: 'The preview did not respond in time.' }))})`);
    await expect.poll(() => rows().count()).toBe(3);
    expect(await rows().nth(0).textContent()).toBe('Couldn’t check “Home”. The preview did not respond in time.');
    expect(await section().getByRole('status').textContent()).toBe('Couldn’t check “Home”. The preview did not respond in time.');
    expect(await rows().nth(1).textContent()).toContain('Too small to tap');
    // Left from the first finding under what failed: carried on there, though the rows have moved up.
    await leaveFrom(1);
    expect(await selected()).toBe(hero);
    await page.evaluate('window.__reopen()');
    await expect.poll(() => rows().count()).toBe(2);
    await carryOn();
    expect(await rows().nth(0).getAttribute('class')).toContain('arrived');

    // Another page that couldn't be checked is the one named, above the findings of this one.
    const other = state.site.pageOrder.find((id) => id !== home)!;
    await section().locator('select').selectOption(other);
    await section().getByRole('button', { name: 'Check responsive layout' }).click();
    await page.evaluate(`window.__answer(${json({ ok: false, message: 'The preview is unavailable.' })})`);
    await expect.poll(() => rows().count()).toBe(3);
    expect(await rows().nth(0).textContent()).toBe(`Couldn’t check “${state.pages[other].title}”. The preview is unavailable.`);
    expect(await note()).toMatch(/^Checked the “?Home”? page\.$/);
  });

  it('says when a finding’s element, or the page checked, has gone since (#6983)', async () => {
    await open();
    await checkTwo();
    await leaveFrom(0);
    const without = applyOperations(state, [
      { type: 'node.remove', owner: { kind: 'page', id: home }, nodeId: hero }
    ] as EditOperation[]).state;
    await page.evaluate(`window.__project = ${json(without)}; window.__edit(2)`);
    await page.evaluate('window.__reopen()');
    await expect.poll(() => rows().count()).toBe(2);
    expect(await rows().nth(0).textContent()).toContain(GONE);
    expect(await rows().nth(1).textContent()).not.toContain(GONE);
    expect(await rows().nth(0).getByRole('button').allTextContents()).toEqual(['Open page']);
    expect(await rows().nth(1).getByRole('button').allTextContents()).toEqual(['Show on page', ' Fix with AI']);

    const other = state.site.pageOrder.find((id) => id !== home)!;
    await page.evaluate(`window.__show({ pageId: ${json(other)} })`);
    await rows().nth(0).getByRole('button', { name: 'Open page' }).click();
    expect(await page.evaluate('window.__store()')).toMatchObject({ modal: null, pageId: home, selection: null, viewport: 390 });

    const pages = { ...state.pages };
    delete pages[home];
    const gone = {
      ...state,
      pages,
      site: { ...state.site, homePageId: other, pageOrder: state.site.pageOrder.filter((id) => id !== home) }
    };
    await page.evaluate(
      `window.__close(); window.__project = ${json(gone)}; window.__show({ pageId: ${json(other)} }); window.__edit(3); window.__reopen()`
    );
    await expect.poll(() => rows().count()).toBe(2);
    expect(await note()).toMatch(/^The “?Home”? page this check measured has since been deleted\.$/);
    expect(await rows().getByRole('button').count()).toBe(0);
    expect(await section().textContent()).not.toContain(GONE);
    // The picker has moved on to a page the site still has, which has not been checked.
    expect(await section().locator('select').inputValue()).toBe(other);
    expect(await section().getByRole('button', { name: 'Check responsive layout' }).count()).toBe(1);
  });

  it('says when a list’s item, or a header the page no longer shows, has gone since, though what held it is there (#6983)', async () => {
    const before = structuredClone(state);
    placeOnHome(before, servicesGrid(before));
    const grid = Object.values(before.pages[home].nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && n.definitionId === FOUNDATION_AUTHOR.definitionId('project.features')
    )!;
    const items = grid.props.items as Array<{ id: string }>;
    const owner = { kind: 'page', id: home };
    const refs = [
      { owner, nodeId: grid.id, partId: 'cardTitle', itemId: items[0].id },
      { owner, nodeId: grid.id, partId: 'cardTitle', itemId: items[1].id },
      { owner: { kind: 'shell', id: 'header' }, nodeId: before.site.shell.header.rootIds[0] },
      // Named by a part the component never declared: the component is what is shown, then and now.
      { owner, nodeId: grid.id, partId: 'undeclared' }
    ];
    const found = twoFound();
    found.widths[0].findings = refs.map((ref) => ({ kind: 'small-tap-target', message: 'Is 20px tall.', text: 'Read more', ref })) as never;

    await open();
    await page.evaluate(`window.__project = ${json(before)}; window.__edit(1)`);
    await section().getByRole('button', { name: 'Check responsive layout' }).click();
    await page.evaluate(`window.__answer(${json(found)})`);
    await expect.poll(() => rows().count()).toBe(4);
    expect(await section().textContent()).not.toContain(GONE);

    const after = applyOperations(before, [
      { type: 'instance.setProp', owner, nodeId: grid.id, prop: 'items', value: items.slice(1) },
      { type: 'page.update', pageId: home, showHeader: false }
    ] as EditOperation[]).state;
    await page.evaluate(`window.__project = ${json(after)}; window.__edit(2)`);
    await expect.poll(() => rows().nth(0).textContent()).toContain(GONE);
    expect(await rows().nth(0).getByRole('button').allTextContents()).toEqual(['Open page']);
    expect(await rows().nth(1).textContent()).not.toContain(GONE);
    expect(await rows().nth(2).textContent()).toContain(GONE);
    expect(await rows().nth(2).getByRole('button').allTextContents()).toEqual(['Open page']);
    expect(await rows().nth(3).textContent()).not.toContain(GONE);
    expect(await rows().nth(3).getByRole('button').first().textContent()).toBe('Show on page');
    // Open page stays with the page measured, never another that still shows the header.
    await rows().nth(2).getByRole('button', { name: 'Open page' }).click();
    expect(await page.evaluate('window.__store()')).toMatchObject({ modal: null, pageId: home, selection: null });
    await page.evaluate('window.__close(); window.__reopen()');
    await rows().nth(0).getByRole('button', { name: 'Open page' }).click();
    expect(await page.evaluate('window.__store()')).toMatchObject({ modal: null, pageId: home, selection: null });

    // An item added while the page is measured, and found by the check, is there to show.
    await page.evaluate('window.__close(); window.__reopen()');
    await section().getByRole('button', { name: 'Check again' }).click();
    await page.evaluate(`window.__project = ${json(before)}; window.__edit(3)`);
    await page.evaluate(`window.__answer(${json(found)})`);
    await expect.poll(() => rows().count()).toBe(4);
    expect(await section().textContent()).not.toContain(GONE);
    // Removed afterwards, it has gone like any other.
    await page.evaluate(`window.__project = ${json(after)}; window.__edit(4)`);
    await expect.poll(() => rows().nth(0).textContent()).toContain(GONE);
    expect(await rows().nth(0).getByRole('button').allTextContents()).toEqual(['Open page']);
  });

  it('says when the header an entry’s page showed has given way to its language’s own (#6983)', async () => {
    const ops = (s: typeof state, operations: object[]) => applyOperations(s, operations as EditOperation[]).state;
    const before = ops(state, [{ type: 'collection.update', collectionId: 'journal', language: 'es' }]);
    await open();
    await page.evaluate(`window.__project = ${json(before)}; window.__edit(1)`);
    await section().locator('select').selectOption('en_spring');
    await section().getByRole('button', { name: 'Check responsive layout' }).click();
    const found = { ...twoFound(), pageId: 'en_spring' };
    const ref = { owner: { kind: 'shell', id: 'header' }, nodeId: before.site.shell.header.rootIds[0] };
    found.widths[0].findings = [{ kind: 'small-tap-target', message: 'Is 20px tall.', text: 'Menu', ref }] as never;
    await page.evaluate(`window.__answer(${json(found)})`);
    await expect.poll(() => rows().count()).toBe(1);
    expect(await rows().nth(0).getByRole('button').first().textContent()).toBe('Show on page');
    const after = ops(before, [{ type: 'shell.localize', part: 'header', language: 'es' }]);
    await page.evaluate(`window.__project = ${json(after)}; window.__edit(2)`);
    await expect.poll(() => rows().nth(0).textContent()).toContain(GONE);
    expect(await rows().nth(0).getByRole('button').allTextContents()).toEqual(['Open page']);
  });

  it('lists nothing from the check of another project opening (#6983)', async () => {
    await open();
    await checkTwo();
    // In the same dialog, then in one opened afresh: the same site opened again is another opening too.
    await page.evaluate('window.__opening = "w2"; window.__edit(1)');
    await expect.poll(() => rows().count()).toBe(0);
    await page.evaluate('window.__close(); window.__reopen()');
    expect(await rows().count()).toBe(0);
    // One under way as the project is switched is called off, and what it answers is no one's.
    await section().getByRole('button', { name: 'Check responsive layout' }).click();
    await page.evaluate('window.__opening = "w3"; window.__edit(1)');
    await expect.poll(() => page.evaluate('window.__cancels')).toEqual(['w2']);
    await page.evaluate(`window.__answer(${json(twoFound())})`);
    await page.evaluate('window.__opening = "w2"; window.__edit(1)');
    expect(await rows().count()).toBe(0);
    expect(await section().getByRole('button', { name: 'Check responsive layout' }).count()).toBe(1);
  });

  it('is called off when Project health closes while it measures, and when the author cancels', async () => {
    await open();
    await section().getByRole('button', { name: 'Check responsive layout' }).click();
    await section().getByRole('button', { name: 'Cancel' }).click();
    expect(await page.evaluate('window.__cancels')).toEqual(['w1']);
    // The answer that comes anyway is no one's.
    await page.evaluate(`window.__answer(${json({ ok: false, message: 'The check was stopped.', stopped: true })})`);
    expect(await section().getByRole('button', { name: 'Check responsive layout' }).count()).toBe(1);
    expect(await rows().count()).toBe(0);

    await section().getByRole('button', { name: 'Check responsive layout' }).click();
    await page.evaluate('window.__close()');
    expect(await page.evaluate('window.__cancels')).toEqual(['w1', 'w1']);
  });

  it('lists a style nothing uses, removed with nothing in its place', async () => {
    await open();
    const group = page.locator('[data-group="unused-styles"]');
    await expect.poll(() => group.locator('.health-row').count()).toBe(1);
    expect(await group.locator('.health-text').textContent()).toBe('TealA color nothing uses.');
    await group.getByRole('button', { name: 'Remove Teal' }).click();
    await expect
      .poll(() => page.evaluate('window.__applied'))
      .toEqual([[{ operations: [{ type: 'token.remove', tokenId: 'color.custom-teal' }] }, 'Remove Teal color']]);
    // Said in the footer, with its Undo: pressed, it takes back that step once, and says the style is back.
    const receipt = page.locator('.health-receipt-line').first();
    await expect.poll(() => receipt.locator('[id$="-did"]').textContent()).toBe('Removed “Teal”.');
    await receipt.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => page.evaluate('window.__undone')).toEqual([['e1', 'w1']]);
    await expect.poll(() => receipt.locator('[id$="-did"]').textContent()).toBe('“Teal” is back.');
    expect(await receipt.getByRole('button', { name: 'Undo' }).count()).toBe(0);
  });

  it('lists no unused style with the design locked, nor a link to one in the overview', async () => {
    await open();
    const jump = () => page.locator('.health-nav').getByText('Unused styles');
    await expect.poll(() => jump().count()).toBe(1);
    await page.evaluate(
      'window.__project = { ...window.__project, manifest: { ...window.__project.manifest, editingMode: "content" } }; window.__edit(2)'
    );
    await expect.poll(() => page.locator('[data-group="unused-styles"]').count()).toBe(0);
    expect(await jump().count()).toBe(0);
  });

  it('offers Fix with AI for text too close to its background and a layout guardrail', async () => {
    const at = { severity: 'warning', owner: { kind: 'page', id: home }, nodeId: hero };
    await open([
      { ...at, code: 'TEXT_CONTRAST_LOW', message: 'Home: text has a contrast of 2.1:1.' },
      { ...at, code: 'LAYOUT_SPAN_OVERFLOW', message: 'Home: it spans 4 columns, but its grid has only 3 columns.' }
    ]);
    const warnings = page.locator('[data-group="warnings"] .health-row');
    await expect.poll(() => warnings.count()).toBe(2);
    for (const w of await warnings.all()) expect(await w.getByRole('button', { name: 'Fix with AI' }).count()).toBe(1);
  });
});
