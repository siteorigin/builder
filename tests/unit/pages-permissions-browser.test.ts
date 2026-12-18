/**
 * What Pages offers each person (#2723), in a real browser: the owner everything; a live session's collaborator what the
 * host takes from them; a viewer, a copy editor, a collaborator whose editing is paused and anyone with a read-only
 * project only browsing, by pointer, keyboard, menu or event.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { publicationPlan } from '@generator/checks';
import { checkEditBatch } from '@shared/live/capabilities';
import { remoteReadOnly, type AdmittedRemote } from '@shared/remote-snapshot';
import type { LiveProjectSnapshot } from '@shared/live/snapshot';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://pages-permissions.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PagesPanel } from ${renderer('panels/PagesPanel')};`,
  `import { FirstSteps } from ${renderer('panels/FirstSteps')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'pages', pageId: state.site.homePageId, remote: window.__remote, snapshot: { state, dir: window.__remote.joinId ? '' : '/sites/one', revision: 1, workspaceKey: window.__remote.joinId ? 'remote:' + window.__remote.joinId : 'w1', readOnly: window.__readOnly, conflicts: [], recentExports: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('aside', { id: 'editor-sidebar', className: 'side-panel', style: { width: 280, height: '100vh' } }, h('div', { className: 'side-panel-view' }, h(FirstSteps), h(PagesPanel)))));",
  'window.store = useStore;'
].join('\n');

/** The preload bridge: every call answers nothing and is recorded; an edit is answered as made, or as `window.reply` says. */
const BRIDGE = `
  window.edits = [];
  window.batches = [];
  window.calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      window.calls.push(path);
      if (path === 'project.editorialReviewList' && window.__inbox) return Promise.resolve({ ok: true, value: window.__inbox });
      // No picture of a layout's section: the form shows its sketch.
      if (path === 'app.packPreview') return Promise.resolve(null);
      if (path !== 'project.apply') return any('');
      window.edits.push(args[0].operations);
      window.batches.push(args[0]);
      return Promise.resolve(window.reply ?? { ok: true, revision: 2, results: [{}] });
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
        name: 'pages-permissions',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Pages panel did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const starter = createStarterState('business', 'Harbour Lane Studio', false);
/** Enough pages for Find, with one inside another to fold. */
const extra: EditOperation[] = [
  {
    type: 'page.create',
    title: 'Design',
    route: `${starter.pages[starter.site.pageOrder[1]].route}design/`,
    afterPageId: starter.site.pageOrder[1]
  },
  ...Array.from({ length: 6 }, (_, i): EditOperation => ({ type: 'page.create', title: `Extra ${i + 1}`, route: `/extra-${i + 1}/` })),
  { type: 'page.create', title: 'Unfinished', route: '/unfinished/', draft: true }
];
const state = applyOperations(starter, extra).state;
const [home, second] = state.site.pageOrder;
const third = starter.site.pageOrder[2];
const draftPage = state.site.pageOrder.find((id) => state.pages[id].title === 'Unfinished')!;

interface Who {
  remote: Record<string, unknown>;
  readOnly: ReturnType<typeof remoteReadOnly>;
}
const idle = { phase: 'idle', ended: null };
/** A guest as the editor holds one: its snapshot says what the live session's own rule says of its role. */
const guest = (role: 'viewer' | 'collaborator' | 'copy-editor', aiBusy = false): Who => {
  const remote = { phase: 'admitted', joinId: 'join-1', role, projectName: 'Harbour', participants: [], hostConnected: true };
  return {
    remote,
    readOnly: remoteReadOnly(
      remote as unknown as AdmittedRemote,
      { readOnly: false, aiBusy, copyEditable: {} } as unknown as LiveProjectSnapshot
    )
  };
};
const held = (reason: string) => ({ reason, canUnlock: false });
const OWNER: Who = { remote: idle, readOnly: null };
const COLLABORATOR = guest('collaborator');
const BROWSERS: Array<[string, Who]> = [
  ['a read-only project', { remote: idle, readOnly: held('This project is read-only.') }],
  ['a viewer', guest('viewer')],
  ['a copy editor', guest('copy-editor')],
  ['a paused collaborator', guest('collaborator', true)]
];

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const row = (p: Page, id: string) => p.locator(`.pages-list [data-page="${id}"]`);
const addButton = (p: Page) => p.locator('.pages-head-add');
const renameField = (p: Page) => p.locator('.pages-rename');
const form = (p: Page) => p.locator('#pages-add-form');
const edits = (p: Page) => p.evaluate<unknown[][]>('window.edits');
/** Whether the Pages options offer Edit header menu…; with nothing to offer there is no options button. */
const headerMenuOffered = async (p: Page) => {
  const button = p.getByRole('button', { name: 'Pages options' });
  if (!(await button.count())) return false;
  await button.click();
  await p.getByRole('menu').waitFor();
  const found = await p.getByRole('menuitem', { name: /^Edit header menu…/ }).count();
  await p.keyboard.press('Escape');
  await p.getByRole('menu').waitFor({ state: 'detached' });
  return !!found;
};
const addEvent = (p: Page) => p.evaluate("window.dispatchEvent(new Event('builder-add-page'))");
const setReadOnly = (p: Page, readOnly: Who['readOnly']) =>
  p.evaluate(`window.store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: ${json(readOnly)} } }))`);
const openMenu = async (p: Page, id: string) => {
  await row(p, id).click({ button: 'right' });
  await p.getByRole('menu').waitFor();
};
/** The labels of the open row menu's items, without their hints and shortcuts. */
const menuItems = async (p: Page, id: string) => {
  await openMenu(p, id);
  const labels = await p.getByRole('menuitem').allTextContents();
  await p.keyboard.press('Escape');
  await p.getByRole('menu').waitFor({ state: 'detached' });
  return labels;
};
const frames = (p: Page) => p.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
/** Whether the host takes every batch sent from a collaborator. */
const taken = (batches: unknown[][]) => batches.map((operations) => checkEditBatch('collaborator', { operations }).ok);
const drag = (p: Page, from: string, to: string) =>
  p.evaluate(`(() => {
    window.drag ??= new DataTransfer();
    const from = document.querySelector('[data-page="${from}"]');
    const to = document.querySelector('[data-page="${to}"]');
    const clientY = to.getBoundingClientRect().top + 1;
    for (const type of ['dragover', 'drop']) to.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: window.drag, clientY }));
  })()`);
const startDrag = async (p: Page, id: string) => {
  await p.evaluate(
    `window.drag = new DataTransfer(); document.querySelector('[data-page="${id}"]').dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.drag }))`
  );
  await p.locator('.page-row.dragging').first().waitFor();
};
const EDITS = [
  'Edit with AI',
  'Rename',
  'Add page inside',
  'Duplicate',
  'Make home page',
  'Publish page',
  'Make draft',
  'Move up',
  'Move down',
  'Delete page'
];
const offered = (labels: string[]) => EDITS.filter((e) => labels.some((l) => l.startsWith(e)));

describe.skipIf(!browserInstalled)('what Pages offers each person (#2723)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };

  beforeAll(async () => {
    [built] = await Promise.all([bundle(), chromium.launch({ headless: true }).then((b) => (browser = b))]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function withPanel(who: Who, run: (page: Page) => Promise<void>, given = '') {
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (url.pathname === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__packs = ${json(listThemes())}; window.__remote = ${json(who.remote)}; window.__readOnly = ${json(who.readOnly)};${given}</script><script src="/app.js"></script>`
      });
    });
    try {
      await page.goto(`${SITE}/`);
      await row(page, home).waitFor();
      await run(page);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }

  it('offers the owner every edit', () =>
    withPanel(OWNER, async (page) => {
      expect(await addButton(page).count()).toBe(1);
      expect(await headerMenuOffered(page)).toBe(true);
      expect(offered(await menuItems(page, second))).toEqual(EDITS.filter((e) => e !== 'Publish page'));
      expect(await row(page, second).getAttribute('draggable')).toBe('true');
      expect(await menuItems(page, draftPage)).toEqual(expect.arrayContaining([expect.stringMatching(/^Publish page/)]));
      await row(page, second).press('F2');
      expect(await renameField(page).count()).toBe(1);
      await page.keyboard.press('Escape');
      await row(page, third).dblclick();
      await renameField(page).waitFor();
      await page.keyboard.press('Escape');
      await addEvent(page);
      await form(page).waitFor();
    }));

  // #6827: with a contribution waiting for review, the head keeps its 15px title whole, and the badge, Add page and Pages
  // options inside the panel: the badge shows its count, and in a narrow sidebar Add page its +, each keeping its name.
  for (const [width, narrow] of [
    [260, false],
    [200, true]
  ] as const)
    it(`keeps Pages' title row inside a ${width}px sidebar with work waiting for review`, () =>
      withPanel(
        OWNER,
        async (page) => {
          await page.evaluate(
            `(() => { const aside = document.getElementById('editor-sidebar'); aside.style.width = '${width}px'; aside.classList.toggle('narrow', ${narrow}); })()`
          );
          const badge = page.getByRole('button', { name: '1 to review' });
          await badge.waitFor();
          expect(await addButton(page).getAttribute('aria-label')).toBeNull();
          expect(await page.getByRole('button', { name: 'Add page', exact: true }).count()).toBe(1);
          const head = await page.evaluate<{ inside: boolean; titleWhole: boolean; size: string; words: boolean }>(`(() => {
            const aside = document.getElementById('editor-sidebar').getBoundingClientRect();
            const head = document.querySelector('.pages-panel .panel-head');
            const title = head.querySelector('h3');
            const word = head.querySelector('.review-badge-word').getBoundingClientRect();
            return {
              inside: [...head.children].every((c) => { const r = c.getBoundingClientRect(); return r.left >= aside.left - 0.5 && r.right <= aside.right + 0.5; }),
              titleWhole: title.scrollWidth <= title.clientWidth,
              size: getComputedStyle(title).fontSize,
              words: word.width > 1
            };
          })()`);
          expect(head).toEqual({ inside: true, titleWhole: true, size: '15px', words: false });
          // Add page's name shows wherever there is room for it.
          expect(
            await page.locator('.pages-head-add-word').evaluate((el) => (el as unknown as { offsetWidth: number }).offsetWidth > 1)
          ).toBe(!narrow);
        },
        `window.__inbox = ${json({ waiting: { all: 1, entries: 0, pages: 1, byCollection: {} }, threads: [] })};`
      ));

  it('adds a page that starts with a theme layout as one change, and says when its sample pictures could not be added (#4055)', () =>
    withPanel(OWNER, async (page) => {
      await page.evaluate(
        `window.reply = ${json({ ok: true, revision: 2, results: [{ pageId: second }], samplePicturesProblem: 'they could not be read.' })}`
      );
      await addEvent(page);
      await page.getByRole('textbox', { name: 'New page title' }).fill('Portfolio');
      await form(page).getByLabel('Starts with').selectOption('foundation/portfolio');
      await form(page).getByRole('button', { name: 'Add page', exact: true }).click();
      await expect.poll(async () => (await edits(page)).length).toBe(1);
      // The page alone, against the revision its form was filled in on: main adds its pictures in the same change.
      const [batch] =
        await page.evaluate<Array<{ operations: Array<Record<string, unknown>>; expectedRevision?: number }>>('window.batches');
      expect(batch.expectedRevision).toBe(1);
      expect(batch.operations).toEqual([expect.objectContaining({ type: 'page.create', title: 'Portfolio', layoutId: 'portfolio' })]);
      expect(batch.operations[0].layoutTheme).toBeUndefined();
      expect(await page.evaluate<string[]>('window.calls')).not.toContain('project.importThemeSamples');
      await expect
        .poll(() => page.evaluate<string[]>('window.store.getState().toasts.map((t) => t.text)'))
        .toContain('The page’s sample pictures couldn’t be added: they could not be read.');
      await form(page).waitFor({ state: 'detached' });
    }));

  it('offers a collaborator what the host takes from them, never publishing or drafts', () =>
    withPanel(COLLABORATOR, async (page) => {
      expect(await addButton(page).count()).toBe(1);
      expect(await headerMenuOffered(page)).toBe(true);
      // Edit with AI waits for the host to allow it.
      const labels = await menuItems(page, second);
      expect(offered(labels)).toEqual(['Rename', 'Add page inside', 'Duplicate', 'Make home page', 'Move up', 'Move down', 'Delete page']);
      expect(labels.some((l) => l.startsWith('Duplicate as draft'))).toBe(false);
      await page.evaluate(
        "window.store.setState({ remoteAi: { joinId: 'join-1', access: { allowed: true, turnsLeft: 3 }, turns: [], activeRunId: null } })"
      );
      expect(offered(await menuItems(page, second))).toContain('Edit with AI');
      await openMenu(page, second);
      await page.getByRole('menuitem', { name: /^Duplicate/ }).click();
      await expect.poll(async () => (await edits(page)).length).toBe(1);
      await addEvent(page);
      await page.getByRole('textbox', { name: 'New page title' }).fill('Journal');
      await form(page).getByRole('button', { name: 'Add page', exact: true }).click();
      await expect.poll(async () => (await edits(page)).length).toBe(2);
      expect(taken(await edits(page))).toEqual([true, true]);
    }));

  it('starts an unfinished page as a draft with no menu links, which nothing published links to (#6864)', () =>
    withPanel(OWNER, async (page) => {
      await page.evaluate(`window.reply = ${json({ ok: true, revision: 2, results: [{ pageId: second }] })}`);
      const box = (name: string) => form(page).getByRole('checkbox', { name, exact: true });
      const add = form(page).getByRole('button', { name: 'Add page', exact: true });
      await addEvent(page);
      await page.getByRole('textbox', { name: 'New page title' }).fill('Repair areas');
      // Ready to publish unless said otherwise, and the menu choices come back as they were when the draft is turned off.
      expect(await box('Start as draft').isChecked()).toBe(false);
      await box('Footer links').uncheck();
      await box('Start as draft').check();
      expect(await box('Header menu').count()).toBe(0);
      expect(await box('Footer links').count()).toBe(0);
      expect(await form(page).textContent()).toContain('Add menu links once the page is ready and published.');
      await box('Start as draft').uncheck();
      expect(await box('Header menu').isChecked()).toBe(true);
      expect(await box('Footer links').isChecked()).toBe(false);
      // Made with both menus chosen, as they are by default: neither gets a link.
      await box('Footer links').check();
      await box('Start as draft').check();
      // The line over the actions in a short window says the same, and its Change goes to the draft choice.
      expect(await form(page).locator('.pages-add-sum').textContent()).toContain('Adds a draft, with no menu links.');
      await form(page).locator('.pages-add-sum button').dispatchEvent('click');
      expect(await page.evaluate("document.activeElement?.closest('.pages-add-draft') !== null")).toBe(true);
      await add.click();
      await expect.poll(async () => (await edits(page)).length).toBe(1);
      const [op] = (await edits(page))[0] as [EditOperation & { type: 'page.create' }];
      expect(op).toMatchObject({ type: 'page.create', title: 'Repair areas', draft: true });
      expect(op.addToNavigation).toBeUndefined();
      expect(op.addToFooter).toBeUndefined();
      const made = applyOperations(state, [op]);
      const id = made.results[0].pageId as string;
      expect(made.state.pages[id].draft).toBe(true);
      expect(publicationPlan(made.state).draftLinks.filter((l) => l.pageId === id)).toEqual([]);
      expect(made.state.site.shell).toEqual(state.site.shell);
      // The next page starts from the ordinary choices.
      await form(page).waitFor({ state: 'detached' });
      await addEvent(page);
      await page.getByRole('textbox', { name: 'New page title' }).fill('Journal');
      expect(await box('Start as draft').isChecked()).toBe(false);
      await add.click();
      await expect.poll(async () => (await edits(page)).length).toBe(2);
      const [next] = (await edits(page))[1] as [EditOperation & { type: 'page.create' }];
      expect(next.draft).toBeUndefined();
      expect(next.addToNavigation).toBe(true);
    }));

  it('offers a collaborator no draft choice for a new page, which is the host’s', () =>
    withPanel(COLLABORATOR, async (page) => {
      await addEvent(page);
      await form(page).getByRole('checkbox', { name: 'Header menu', exact: true }).waitFor();
      expect(await form(page).getByRole('checkbox', { name: 'Start as draft' }).count()).toBe(0);
    }));

  it('closes an open row menu when what it offers changes', () =>
    withPanel(COLLABORATOR, async (page) => {
      const closed = () => page.getByRole('menu').waitFor({ state: 'detached' });
      await openMenu(page, second);
      await page.evaluate(
        "window.store.setState({ remoteAi: { joinId: 'join-1', access: { allowed: true, turnsLeft: 3 }, turns: [], activeRunId: null } })"
      );
      await closed();
      await openMenu(page, second);
      await page.evaluate("window.store.setState((s) => ({ remote: { ...s.remote, role: 'viewer' } }))");
      await closed();
    }));

  it('holds the checklist’s Add a page over a read-only project only', () =>
    withPanel(OWNER, async (page) => {
      await page.evaluate(
        "window.store.setState({ firstSteps: { start: { name: 'Harbour', themeId: '', colors: '', colorIds: [], madeDark: {}, pages: [], headings: [] } } })"
      );
      const step = page.locator('.gs-step', { hasText: 'Add a page' });
      expect(await step.isEnabled()).toBe(true);
      await setReadOnly(page, held('Read-only.'));
      await expect.poll(() => step.isDisabled()).toBe(true);
    }));

  it('offers a collaborator the header menu’s one-off match, not the site setting', () =>
    withPanel(COLLABORATOR, async (page) => {
      await row(page, third).press(`${MOD}+Shift+ArrowUp`);
      await expect.poll(async () => (await edits(page)).length).toBe(1);
      expect(taken(await edits(page))).toEqual([true]);
      const [op] = (await edits(page))[0] as Array<{ pageIds: string[] }>;
      await page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, revision: 2, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, pageOrder: ${json(op.pageIds)} } } } }))`
      );
      await page.getByRole('button', { name: 'Match header menu' }).waitFor();
      expect(await page.getByRole('button', { name: 'Always follow page order' }).count()).toBe(0);
      await page.getByRole('button', { name: 'Match header menu' }).click();
      await expect.poll(async () => (await edits(page)).length).toBe(2);
      expect(taken(await edits(page))).toEqual([true, true]);
      await setReadOnly(page, held('Paused.'));
      await expect.poll(() => page.locator('.pages-order-note').count()).toBe(0);
    }));

  it('offers only renaming and page details in Content mode, which keeps how the site is arranged (#5243)', () =>
    withPanel(OWNER, async (page) => {
      // A form with a title typed goes as Content mode comes on: the page could never be added.
      await addButton(page).click();
      await page.getByRole('textbox', { name: 'New page title' }).fill('Journal');
      // So does a drag under way: dropping it afterwards moves nothing.
      await startDrag(page, third);
      await page.evaluate(
        "window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, manifest: { ...s.snapshot.state.manifest, editingMode: 'content' } } } }))"
      );
      await form(page).waitFor({ state: 'detached' });
      await page.locator('.page-row.dragging').waitFor({ state: 'detached' });
      expect(await addButton(page).count()).toBe(0);
      const labels = await menuItems(page, second);
      expect(offered(labels)).toEqual(['Edit with AI', 'Rename']);
      expect(labels).toEqual(expect.arrayContaining(['Page settings']));
      expect(labels.some((l) => /^(Add to|Remove from) header menu|^Add translation/.test(l))).toBe(false);
      expect(offered(await menuItems(page, draftPage))).toEqual(['Edit with AI', 'Rename']);
      expect(await row(page, second).getAttribute('draggable')).toBe('false');
      expect(await row(page, second).getAttribute('aria-keyshortcuts')).toBe('F2 Shift+F10');
      // Select mode deletes pages: neither its option nor its Command/Control+click is offered.
      await page.getByRole('button', { name: 'Pages options' }).click();
      await page.getByRole('menu').waitFor();
      expect(await page.getByRole('menuitem', { name: /^Select pages…/ }).count()).toBe(0);
      await page.keyboard.press('Escape');
      await page.getByRole('menu').waitFor({ state: 'detached' });
      await row(page, third).click({ modifiers: [MOD as 'Meta' | 'Control'] });
      await frames(page);
      expect(await page.locator('.pages-list[aria-multiselectable="true"]').count()).toBe(0);
      // Moving by keyboard or by the drag started before changes nothing.
      await row(page, third).press(`${MOD}+Shift+ArrowUp`);
      await drag(page, third, second);
      await frames(page);
      // Add page from the command menu or the toolbar says why instead of opening a form that would fail.
      await addEvent(page);
      await frames(page);
      expect(await form(page).count()).toBe(0);
      await expect
        .poll(() => page.evaluate<string[]>('window.store.getState().toasts.map((t) => t.text)'))
        .toContain(
          'Adding a page changes how the site is arranged. Content mode protects the site’s design: unlock design editing to change it.'
        );
      const find = page.getByRole('textbox', { name: 'Find a page by title or address' });
      await find.fill('zzz nothing');
      await page.locator('.pages-empty').waitFor();
      expect(await page.locator('.pages-empty button').count()).toBe(0);
      await find.fill('');
      expect(await edits(page)).toEqual([]);
      // A page's title is content: renaming it still works.
      await row(page, second).press('F2');
      await renameField(page).fill('Our story');
      await renameField(page).press('Enter');
      await expect.poll(async () => (await edits(page)).length).toBe(1);
      expect((await edits(page))[0]).toEqual([expect.objectContaining({ type: 'page.update', pageId: second, title: 'Our story' })]);
    }));

  it.each(BROWSERS)('lets %s browse, open, find and fold, and offers no edit', (_, who) =>
    withPanel(who, async (page) => {
      expect(await addButton(page).count()).toBe(0);
      expect(await headerMenuOffered(page)).toBe(false);
      expect(offered(await menuItems(page, second))).toEqual([]);
      expect(await menuItems(page, second)).toContain('Page settings');
      expect(await row(page, second).getAttribute('draggable')).toBe('false');
      expect(await row(page, second).getAttribute('aria-keyshortcuts')).not.toContain('F2');
      expect(offered(await menuItems(page, draftPage))).toEqual([]);
      await row(page, second).press('F2');
      await frames(page);
      expect(await renameField(page).count()).toBe(0);
      await row(page, third).press(`${MOD}+Shift+ArrowUp`);
      await addEvent(page);
      await frames(page);
      expect(await form(page).count()).toBe(0);
      // A double click opens the page rather than renaming it.
      await row(page, third).dblclick();
      await expect.poll(() => row(page, third).getAttribute('aria-selected')).toBe('true');
      expect(await renameField(page).count()).toBe(0);
      expect(await form(page).count()).toBe(0);
      // A parent folds and unfolds, and a find that matches nothing offers no page to add.
      const fold = page.locator('.pages-list .page-fold').first();
      await fold.click();
      expect(await fold.getAttribute('aria-expanded')).toBe('false');
      await fold.click();
      await expect.poll(() => fold.getAttribute('aria-expanded')).toBe('true');
      const find = page.getByRole('textbox', { name: 'Find a page by title or address' });
      await find.fill('Unfinished');
      await expect.poll(() => page.locator('.pages-list [data-page]').count()).toBe(1);
      await find.fill('zzz nothing');
      await page.locator('.pages-empty').waitFor();
      expect(await page.locator('.pages-empty button').count()).toBe(0);
      expect(await edits(page)).toEqual([]);
    })
  );

  it('drops nothing from a drag that editing paused during, even once it resumes', () =>
    withPanel(COLLABORATOR, async (page) => {
      await startDrag(page, third);
      await setReadOnly(page, held('Paused.'));
      await page.locator('.page-row.dragging').waitFor({ state: 'detached' });
      await drag(page, third, second);
      await setReadOnly(page, null);
      await frames(page);
      await drag(page, third, second);
      await frames(page);
      expect(await edits(page)).toEqual([]);
      // The same gesture with nothing in its way does move the page.
      await startDrag(page, third);
      await drag(page, third, second);
      await expect.poll(async () => (await edits(page)).length).toBe(1);
    }));

  it('closes an open row menu and an empty form when editing pauses', () =>
    withPanel(COLLABORATOR, async (page) => {
      await addButton(page).click();
      await form(page).waitFor();
      await setReadOnly(page, held('Paused.'));
      await form(page).waitFor({ state: 'detached' });
      await expect.poll(() => page.evaluate("document.activeElement?.getAttribute('role')")).toBe('treeitem');
      await setReadOnly(page, null);
      await openMenu(page, second);
      await setReadOnly(page, held('Paused.'));
      await page.getByRole('menu').waitFor({ state: 'detached' });
    }));

  it('keeps a typed new page while editing is paused, to add once it resumes', () =>
    withPanel(COLLABORATOR, async (page) => {
      await addButton(page).click();
      const title = page.getByRole('textbox', { name: 'New page title' });
      await title.fill('Journal');
      await setReadOnly(page, held('The host’s AI is making changes.'));
      const add = form(page).getByRole('button', { name: 'Add page', exact: true });
      await expect.poll(() => add.isDisabled()).toBe(true);
      expect(await title.getAttribute('readonly')).not.toBeNull();
      expect(await form(page).textContent()).toContain('The host’s AI is making changes.');
      await title.press('Enter');
      expect(await edits(page)).toEqual([]);
      await setReadOnly(page, null);
      expect(await title.inputValue()).toBe('Journal');
      await add.click();
      await expect.poll(async () => (await edits(page)).length).toBe(1);
    }));
});
