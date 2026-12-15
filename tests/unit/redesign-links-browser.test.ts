/**
 * A link a redesign left with no page to go to (#5933), in a real browser: Project health names it and gives it another
 * page from its row, and the writer marks its words, which the website shows as plain ones, without losing where it went.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { carryOver } from '@engine/redesign';
import { pageIds } from '@generator/checks';
import type { EditOperation } from '@shared/ops';
import type { ProjectState, RichText } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://redesign-links.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  `import ${renderer('panels/Inspector.css')};`,
  `import ${renderer('panels/PostsPanel.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { useStore } from ${renderer('store')};`,
  `import * as postDom from ${renderer('lib/post-dom')};`,
  'window.postDom = postDom;',
  'registerPacks([]);',
  'window.__show = (state, diagnostics, revision) => flushSync(() => useStore.setState({ snapshot: { state, revision, workspaceKey: "w1", conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics } }));',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'health' }, keptSampleContent: [], heldEdits: [], packs: { ready: true, refused: [], userDir: '', devDirs: [] } }));",
  'window.__show(window.__project, window.__diagnostics, 1);',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(HealthModal)));"
].join('\n');

/** The preload bridge: an edit is kept for the test to make, and every other call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__applied = [];
  const apply = async (batch) => {
    window.__applied.push(batch);
    return { ok: true, revision: window.__applied.length + 1, results: [], entryId: 'h' + window.__applied.length };
  };
  const project = new Proxy({}, { get: (_, key) => (key === 'snapshot' ? async () => null : key === 'apply' ? apply : any('project.' + String(key))) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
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
        name: 'redesign-links',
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

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

/** A bakery's two posts linking to its Catering page, redesigned into a site with an Orders page instead. */
function redesigned(): ProjectState {
  let old = run(
    createStarterState('blank', 'Morning Crumb', false),
    { type: 'page.create', title: 'Catering and orders', route: '/catering/' },
    { type: 'collection.create', collectionId: 'notes', name: 'Seasonal notes', route: '/notes/', kind: 'editorial' }
  );
  const catering = Object.values(old.pages).find((p) => p.route === '/catering/')!.id;
  const post = (entryId: string, title: string, words: string): EditOperation =>
    ({
      type: 'entry.create',
      collectionId: 'notes',
      entryId,
      title,
      draft: false,
      body: [
        { type: 'p', spans: [{ text: 'Place an ' }, { text: words, link: { type: 'page', target: catering } }, { text: ' by noon.' }] }
      ]
    }) as EditOperation;
  old = run(old, post('en_buns', 'Cardamom buns are back', 'advance order'), post('en_ryes', 'Rye on Fridays', 'standing order'));
  const fresh = run(createStarterState('blank', 'Morning Crumb', false), { type: 'page.create', title: 'Orders', route: '/orders/' });
  carryOver(fresh, old, pageIds);
  return fresh;
}

describe.skipIf(!browserInstalled)('a link a redesign left with no page', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const broken = (s: ProjectState) => validateState(s).filter((d) => d.code === 'LINK_BROKEN');
  const open = async (project: ProjectState) => {
    page = await (await browser.newContext({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__diagnostics = ${json(broken(project))};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.health-row').first().waitFor();
  };
  const row = (words: string) => page.locator('.health-row', { hasText: words });
  /** Make the last edit asked for, and show the project it leaves. */
  const land = async (s: ProjectState) => {
    await page.waitForFunction('window.__applied.length > 0');
    const batch = await page.evaluate<EditOperation[] | { operations: EditOperation[] }>('window.__applied.at(-1)');
    const next = run(s, ...(Array.isArray(batch) ? batch : batch.operations));
    await page.evaluate(`window.__show(${json(next)}, ${json(broken(next))}, 2)`);
    return next;
  };

  it('is named in Project health and given another page there, on its own or everywhere', async () => {
    const s = redesigned();
    const orders = Object.values(s.pages).find((p) => p.route === '/orders/')!.id;
    await open(s);
    let buns = row('advance order');
    expect(await buns.locator('.health-text').innerText()).toContain('went to “Catering and orders” at /catering/ before the redesign');
    expect(await buns.getByRole('button', { name: 'Open post' }).count()).toBe(1);
    // Nothing is changed before a page is chosen.
    expect(await buns.getByRole('button', { name: 'Change here' }).count()).toBe(0);
    await buns.getByRole('button', { name: 'Page to link to' }).click();
    await buns.getByRole('option', { name: /Orders/ }).click();
    await buns.getByRole('button', { name: 'Change here' }).click();
    const one = await land(s);
    expect(one.collections.notes.entries.en_buns.body).toMatchObject([
      { spans: [{}, { text: 'advance order', link: { type: 'page', target: orders } }, {}] }
    ]);
    await expect.poll(() => buns.count()).toBe(0);
    expect(await row('standing order').count()).toBe(1);
    expect(await page.locator('.health-receipt').innerText()).toContain('The link goes to Orders now.');

    await page.context().close();
    await open(s);
    buns = row('advance order');
    await buns.getByRole('button', { name: 'Page to link to' }).click();
    await buns.getByRole('option', { name: /Orders/ }).click();
    await buns.getByRole('button', { name: 'Change everywhere' }).click();
    const all = await land(s);
    expect(broken(all)).toEqual([]);
    for (const id of ['en_buns', 'en_ryes'])
      expect(all.collections.notes.entries[id].body).toMatchObject([{ spans: [{}, { link: { type: 'page', target: orders } }, {}] }]);
  });

  it('leaves the places other links go to in the text where they are through the writer’s edits (#6187)', async () => {
    const s = redesigned();
    const body: RichText = [
      { type: 'h2', id: 'plans', spans: [{ text: 'Plans' }] },
      { type: 'p', spans: [{ text: 'Two notes: ' }, { text: 'one and ', id: 'fnref-1' }, { text: 'two', strong: true, id: 'fnref-2' }] }
    ];
    await open(s);
    const draw = () =>
      page.evaluate(
        `{ document.getElementById('w')?.remove(); document.body.insertAdjacentHTML('afterbegin', '<div id="w" class="post-body" contenteditable="true"></div>'); postDom.renderArticle(w, ${json(body)}, window.__project, null); w.focus(); }`
      );
    const read = () => page.evaluate<RichText>('postDom.readArticle(w, window.__project)');
    /** Put the caret before the words of the element `selector` finds. */
    const caret = (selector: string) =>
      page.evaluate(
        `getSelection().collapse(document.createTreeWalker(w.querySelector(${json(selector)}), NodeFilter.SHOW_TEXT).nextNode(), 0)`
      );
    const paste = (...lines: string[]) =>
      page.evaluate(`postDom.pasteArticle(w, ${json(lines.map((text) => ({ type: 'p', spans: [{ text }] })))}, window.__project, null)`);
    await draw();
    expect(await read()).toEqual(body);
    await caret('h2');
    await page.evaluate(`postDom.setBlock(w, 'h3')`);
    expect(await read()).toEqual([{ ...body[0], type: 'h3' }, body[1]]);

    // Blocks pasted before a heading's words, or a place's, leave it with them.
    await draw();
    await caret('h2');
    expect(await paste('First', 'Second')).toBe(true);
    const pasted = await read();
    expect(pasted.filter((b) => 'id' in b && b.id === 'plans')).toHaveLength(1);
    await draw();
    await caret('[data-place="fnref-1"]');
    expect(await paste('First', 'Second')).toBe(true);
    expect(JSON.stringify(await read())).toMatch(/"text":"one and ","id":"fnref-1"|"id":"fnref-1","text":"one and "/);
  });

  it('is marked in the writer, which keeps where it went until it goes somewhere else', async () => {
    const s = redesigned();
    const body = s.collections.notes.entries.en_buns.body;
    await open(s);
    await page.evaluate(
      `{ document.body.insertAdjacentHTML('afterbegin', '<div id="w" class="post-body"></div>'); postDom.renderArticle(w, ${json(body)}, window.__project, null); }`
    );
    const a = page.locator('#w a');
    expect(await a.getAttribute('data-link-lost')).toBe('');
    expect(await page.evaluate(`getComputedStyle(w.querySelector('a')).color === getComputedStyle(w).color`)).toBe(true);
    const read = () => page.evaluate<RichText>('postDom.readArticle(w, window.__project)');
    expect(await read()).toEqual(body);
    // Cut or copied and pasted, its words keep it, though the browser's own copy writes the address in full.
    await page.evaluate(`{
      w.contentEditable = 'true';
      w.focus();
      getSelection().selectAllChildren(w);
      w.addEventListener('paste', (e) => { e.preventDefault(); window.__copied = e.clipboardData.getData('text/html'); });
    }`);
    await page.keyboard.press('ControlOrMeta+C');
    await page.keyboard.press('ControlOrMeta+V');
    await page.waitForFunction('window.__copied !== undefined');
    expect(await page.evaluate<string>('window.__copied')).toContain(`${SITE}/`);
    expect(await page.evaluate<RichText>('postDom.pastedArticle(window.__copied, window.__project)')).toEqual(body);
    // An ordinary address of the editor's own is left as it was read before.
    const ordinary = `<p>x <a href="${SITE}/#team">a</a></p>`;
    expect(await page.evaluate(`JSON.stringify(postDom.pastedArticle(${JSON.stringify(ordinary)}, window.__project))`)).not.toContain(
      '"anchor"'
    );
    // Pointed at a page in the writer, it is a link like any other.
    await page.evaluate(`w.querySelector('a').setAttribute('href', '/orders/')`);
    expect((await read())[0]).toMatchObject({
      spans: [{}, { link: { target: Object.values(s.pages).find((p) => p.route === '/orders/')!.id, type: 'page' } }, {}]
    });
    expect(await a.getAttribute('data-link-lost')).toBeNull();
  });
});
