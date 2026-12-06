/**
 * The list an Add button opens is fixed to the window, so it follows its button as what holds the button scrolls, and
 * is put away once the button has scrolled out of sight (#2331). With nothing matching its search, the arrows and
 * Enter reach Clear search and Open Insert. The real component runs in a real browser inside a scrolling panel.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://quick-insert.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { QuickInsert } from ${src('renderer/src/panels/QuickInsert')};`,
  'window.so = { closed: [], closedBy: [], chosen: [] };',
  'window.mount = () => {',
  "  const trigger = document.getElementById('add');",
  '  const r = trigger.getBoundingClientRect();',
  "  const items = ['Heading', 'Text', 'Button'].map((name) => ({ key: name, kind: 'element', name, hay: name.toLowerCase(), group: 'Basic elements', spec: {} }));",
  "  const root = createRoot(document.getElementById('root'));",
  '  const anchor = { left: r.left, top: r.top, width: r.width, height: r.height };',
  "  window.so.render = (by) => flushSync(() => root.render(h(QuickInsert, { title: 'Add to Content', search: 'Search what fits', items, anchor, trigger, refused: null,",
  '    onChoose: (it) => window.so.chosen.push(it.key),',
  '    onClose: (back) => { window.so.closed.push(back); window.so.closedBy.push(by); root.unmount(); if (back) trigger.focus({ preventScroll: true }); } })));',
  "  window.so.render('first');",
  '};'
].join('\n');

// A panel that scrolls, holding the button, and another that scrolls beside it.
const HTML = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; }
  .panel { position: absolute; top: 100px; width: 320px; height: 400px; overflow: auto; }
  .panel > div { width: 2000px; height: 2000px; position: relative; }
  #add { position: absolute; top: 150px; left: 100px; width: 80px; height: 30px; }
  .quick-insert-veil { position: fixed; inset: 0; z-index: 1; }
  .quick-insert { position: fixed; z-index: 2; width: 304px; background: #fff; }
  .qi-list { max-height: var(--qi-list-max); overflow: auto; }
  .qi-list > [role=option] { height: 60px; }
  .qi-list { height: 90px; }
  #head { position: sticky; z-index: 1; top: 0; height: 100px; margin-bottom: -100px; background: #eee; }
</style><body><div class="panel" id="panel" style="left:0"><header id="head"></header><div><button id="add">Add</button></div></div><div class="panel" id="other" style="left:600px"><div></div></div><div id="root"></div><script src="/app.js"></script>`;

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
        name: 'quick-insert',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('QuickInsert did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the quick insert list (#2331)', { timeout: 30_000 }, () => {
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
    errors = [];
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: HTML })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate('mount()');
    await page.getByRole('dialog').waitFor();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const list = () => page.getByRole('dialog');
  const search = () => page.getByRole('combobox', { name: 'Search what fits' });
  const closed = () => page.evaluate('so.closed') as Promise<boolean[]>;
  const top = async () => (await list().boundingBox())!.y;
  /** Scroll a panel, and wait until its scroll event has been delivered and drawn. */
  const scroll = async (id: string, to: number, axis: 'scrollTop' | 'scrollLeft' = 'scrollTop') => {
    await page.evaluate(`document.getElementById('${id}').${axis} = ${to}`);
    expect(await page.evaluate(`document.getElementById('${id}').${axis}`)).toBe(to);
    await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
  };
  const focusedId = () => page.evaluate('document.activeElement.id');
  const onAction = () => page.evaluate('!!document.activeElement.closest(".qi-actions")');
  const focused = () => page.evaluate('document.activeElement.textContent || document.activeElement.getAttribute("aria-label")');

  it('moves with its button as the panel holding it scrolls', async () => {
    const before = await top();
    await scroll('panel', 60);
    await expect.poll(top).toBe(before - 60);
    expect(await closed()).toEqual([]);
  });

  it('is put away, handing focus back without scrolling, once its button scrolls out of sight', async () => {
    await scroll('panel', 400);
    await expect.poll(closed).toEqual([true]);
    expect(await list().count()).toBe(0);
    expect(await focusedId()).toBe('add');
    expect(await page.evaluate('document.getElementById("panel").scrollTop')).toBe(400);
    // Gone, it listens no more.
    await scroll('panel', 420);
    expect(await closed()).toEqual([true]);
  });

  it('closes by the way it was last given, not the one it opened with', async () => {
    await page.evaluate('so.render("latest")');
    await scroll('panel', 400);
    await expect.poll(() => page.evaluate('so.closedBy')).toEqual(['latest']);
  });

  it('follows its button to where the list itself was just drawn', async () => {
    const before = await top();
    await scroll('panel', 120 - 60);
    await expect.poll(top).toBe(before - 60);
    // Back down, the button passes under where the list now is.
    await scroll('panel', 0);
    await expect.poll(top).toBe(before);
    expect(await closed()).toEqual([]);
  });

  it('stays while only a side of its button shows', async () => {
    // The button's middle is past the panel's left edge; its right 30px are not.
    await scroll('panel', 150, 'scrollLeft');
    expect(await closed()).toEqual([]);
  });

  it('stays while part of its button still shows below what stays put over it', async () => {
    const before = await top();
    // All but the button's bottom 10px are under the heading.
    await scroll('panel', 70);
    await expect.poll(top).toBe(before - 70);
    expect(await closed()).toEqual([]);
  });

  it('is put away once its button is wholly under what stays put over it', async () => {
    // Still inside the panel's box, but the heading covers all of it.
    await scroll('panel', 110);
    await expect.poll(closed).toEqual([true]);
  });

  it('stays open as its own list scrolls', async () => {
    const before = await top();
    await page.locator('.qi-list').evaluate((el) => {
      (el as unknown as { scrollTop: number }).scrollTop = 60;
    });
    await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
    expect(await page.locator('.qi-list').evaluate((el) => (el as unknown as { scrollTop: number }).scrollTop)).toBeGreaterThan(0);
    expect(await top()).toBe(before);
    expect(await closed()).toEqual([]);
  });

  it('stays open and where it is while something that does not hold its button scrolls', async () => {
    const before = await top();
    // The button moved with no scroll, so a list that placed itself again would show it.
    await page.evaluate('document.getElementById("add").style.top = "190px"');
    await scroll('other', 500);
    expect(await top()).toBe(before);
    expect(await closed()).toEqual([]);
  });

  it('moves through what matches with the arrows and adds it with Enter', async () => {
    await search().press('ArrowDown');
    await search().press('Enter');
    expect(await page.evaluate('so.chosen')).toEqual(['Text']);
  });

  it('acts once on a held Enter when nothing matches', async () => {
    await search().fill('zzz');
    await page.keyboard.down('Enter');
    // Down again with no release between: auto-repeat.
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    expect(await search().inputValue()).toBe('zzz');
    expect(await onAction()).toBe(true);
    expect(await page.evaluate('so.chosen')).toEqual([]);
  });

  it('reaches Clear search and Open Insert with the arrows when nothing matches', async () => {
    await search().fill('zzz');
    await search().press('ArrowDown');
    expect(await focused()).toBe('Clear search');
    expect(await onAction()).toBe(true);
    await page.keyboard.press('ArrowDown');
    expect(await focused()).toBe('Open Insert');
    await page.keyboard.press('ArrowDown');
    expect(await focused()).toBe('Search what fits');
    await search().press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    expect(await focused()).toBe('Clear search');
    await page.keyboard.press('ArrowUp');
    expect(await focused()).toBe('Search what fits');
    await search().press('ArrowUp');
    expect(await focused()).toBe('Open Insert');
  });

  it('moves to Clear search on Enter when nothing matches, and a second Enter clears', async () => {
    await search().fill('zzz');
    await search().press('Enter');
    expect(await focused()).toBe('Clear search');
    expect(await onAction()).toBe(true);
    expect(await search().inputValue()).toBe('zzz');
    await page.keyboard.press('Enter');
    expect(await search().inputValue()).toBe('');
    expect(await focused()).toBe('Search what fits');
    expect(await page.evaluate('so.chosen')).toEqual([]);
    expect(await closed()).toEqual([]);
  });
});
