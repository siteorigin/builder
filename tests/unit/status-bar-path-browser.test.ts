/**
 * The status bar's selection path folds by the room it has, not by how many items it holds (#4075). A deep path shows
 * every item while it fits; a narrower window folds the items after the first into the `…` menu from the top down,
 * keeping the first item and the selection's own end of the path, and a wider one unfolds them again. The bar's other
 * items stay whole, a focused item that folds away hands focus to the `…` button, and the menu lists what it holds.
 * The real status bar, store and stylesheets run in a real browser.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { breadcrumb } from '@shared/breadcrumb';

/** What page code here reads of an element and the document. */
type El = {
  textContent: string;
  classList: { contains(name: string): boolean };
  scrollWidth: number;
  clientWidth: number;
  inert: boolean;
  contains(other: unknown): boolean;
  getBoundingClientRect(): { width: number };
};
declare const document: { activeElement: unknown };
declare function getComputedStyle(el: El): { visibility: string };
const on = <R>(fn: (el: El) => R) => fn as unknown as (el: unknown) => R;
const onAll = <R>(fn: (els: El[]) => R) => fn as unknown as (els: unknown[]) => R;

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://status-bar-path.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { StatusBar, pathFit } from ${renderer('panels/StatusBar')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], history: { canUndo: false, canRedo: false } }, selection: window.__selection }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(StatusBar)));",
  'window.selected = () => useStore.getState().selection;',
  'window.set = (patch) => flushSync(() => useStore.setState(patch));',
  'window.pathFit = pathFit;'
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
        name: 'status-bar-path',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The status bar did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

/** A home page whose first section holds Container > Stack > Row > Grid > Text: a path of seven items. */
function deep(): { state: ProjectState; selection: ElementRef; labels: string[] } {
  let s: ProjectState = createStarterState('business', 'Test Studio', false);
  const pageId = s.site.homePageId;
  const owner = { kind: 'page' as const, id: pageId };
  const run = (ops: EditOperation[]) => (s = applyOperations(s, ops).state);
  run([{ type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }]);
  const nodes = () => s.pages[pageId].nodes as Record<string, { slots?: Record<string, string[]>; children?: string[] }>;
  const section = s.pages[pageId].rootIds[0];
  run([{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'container' }]);
  let parent = nodes()[section].slots!.content.at(-1)!;
  for (const primitive of ['stack', 'row', 'grid'] as const) {
    run([{ type: 'node.insert', owner, parentId: parent, primitive }]);
    parent = nodes()[parent].children!.at(-1)!;
  }
  run([
    {
      type: 'node.insert',
      owner,
      parentId: parent,
      primitive: 'paragraph',
      text: 'Meet the makers. Download the exhibitor guide before the doors open on Saturday morning.'
    }
  ]);
  const selection: ElementRef = { owner, instancePath: [], nodeId: nodes()[parent].children!.at(-1)! };
  // The selection's own item says its excerpt unshortened; the ancestors keep Layers' short names.
  const crumbs = breadcrumb(s, selection);
  return { state: s, selection, labels: crumbs.map((c, i) => (i === crumbs.length - 1 ? (c.long ?? c.label) : c.label)) };
}

describe.skipIf(!browserInstalled)('Status bar selection path (#4075)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let styles: string;
  let page: Page;
  let errors: string[];
  const { state, selection, labels } = deep();
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [{ script, styles }, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext({ viewport: { width: 1600, height: 400 } })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(`${e.message}\n${e.stack ?? ''}`));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${styles}</style><body style="margin:0"><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__selection = ${json(selection)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.status-bar nav.crumbs').waitFor();
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  // Code run in the page: this file is compiled without the DOM's types (a `lib` reference would bring them to every test).
  const isFocused = (l: Locator) => l.evaluate(on((el) => el === document.activeElement)) as Promise<boolean>;
  const texts = (l: Locator) => l.evaluateAll(onAll((els) => els.map((el) => el.textContent.trim())));
  const nav = () => page.getByRole('navigation', { name: 'Selected element' });
  /** The path's drawn list, not the measuring copy beside it. */
  const path = () => nav().locator(':scope > ol:not(.crumbs-measure)');
  /** The path as drawn: each item's name, `…` for the fold. */
  const drawn = () =>
    path()
      .locator(':scope > li > button')
      .evaluateAll(onAll((els) => els.map((el) => (el.classList.contains('more') ? '…' : el.textContent.trim()))));
  const resize = async (width: number) => {
    await page.setViewportSize({ width, height: 400 });
    // The observer measures on the next frame, and the path refolds once React has rendered what it found.
    const frame = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))');
    await frame();
    await frame();
  };
  /** Every item the bar draws beside the path ends inside the bar, and no item of the path draws past its own room. */
  const whole = () =>
    page.evaluate(`(() => {
      const bar = document.querySelector('.status-bar').getBoundingClientRect();
      const nav = document.querySelector('.status-bar nav.crumbs').getBoundingClientRect();
      const others = [...document.querySelectorAll('.status-bar > :not(nav, .status-sep, [role="status"])')].map((el) => el.getBoundingClientRect());
      return {
        others: others.every((r) => r.left >= bar.left - 0.5 && r.right <= bar.right + 0.5 && r.width > 0),
        path: [...document.querySelectorAll('.status-bar nav.crumbs > ol:not(.crumbs-measure) > li')].every((li) => li.getBoundingClientRect().right <= nav.right + 0.5)
      };
    })()`) as Promise<{ others: boolean; path: boolean }>;

  /** The drawn items whose names the stylesheet cuts short. */
  const cut = () =>
    path()
      .locator(':scope > li > button')
      .evaluateAll(onAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent.trim()))) as Promise<
      string[]
    >;
  const fold = (items: string[]) => expect.poll(drawn).toEqual(items);

  it('shows the whole path of seven items when it fits', async () => {
    expect(labels.length).toBe(7);
    expect(await drawn()).toEqual(labels);
    expect(await path().locator('button.more').count()).toBe(0);
    expect(await whole()).toEqual({ others: true, path: true });
  });

  it('draws the selection’s whole name, past the width its measure is capped at, while the bar has room for it', async () => {
    // A window wide enough for the whole excerpt beside the bar's other items.
    await resize(2400);
    await fold(labels);
    const last = path().locator(':scope > li:last-child');
    // The excerpt is wider than the cap the fold is decided with, so a capped item would cut it here.
    expect(await last.evaluate(on((el) => el.getBoundingClientRect().width))).toBeGreaterThan(360);
    expect(await cut()).toEqual([]);
    expect(await whole()).toEqual({ others: true, path: true });
  });

  it('draws no path while Assets is widened over the page, and draws it again as Assets goes back (#5228)', async () => {
    const set = (patch: Record<string, unknown>) => page.evaluate(`window.set(${JSON.stringify(patch)})`);
    await set({ leftTab: 'assets', assetsExpanded: 'w1' });
    await fold([]);
    await set({ assetsExpanded: null });
    await fold(labels);
  });

  it('folds from the top as the window narrows, keeping the first item and the selection’s end, and unfolds again', async () => {
    const seen: string[][] = [];
    // Down to 550, the 1100px narrowest window at 200% zoom.
    for (let width = 1600; width >= 550; width -= 10) {
      await resize(width);
      const items = await drawn();
      seen.push(items);
      expect({ width, ...(await whole()) }).toEqual({ width, others: true, path: true });
      // The first item always, then either the whole rest or the fold and an unbroken run up to the selection.
      expect(items[0]).toBe(labels[0]);
      expect(items.at(-1)).toBe(labels.at(-1));
      if (items[1] === '…') {
        expect(items.slice(2)).toEqual(labels.slice(labels.length - (items.length - 2)));
        // Short of the narrowest fold, the ancestors it keeps fit whole: none is cut short by an ellipsis. (The selection
        // fills only the room they leave, so a long name is cut where the bar ends.)
        if (items.length > 3) expect({ width, cut: (await cut()).filter((t) => t !== labels.at(-1)) }).toEqual({ width, cut: [] });
      } else expect(items).toEqual(labels);
    }
    // It passed through partial folds on its way to the narrowest, where the selection alone remains beside the first.
    expect(seen.some((s) => s[1] === '…' && s.length - 2 > 2)).toBe(true);
    expect(seen.some((s) => s[1] === '…' && s.length - 2 === 2)).toBe(true);
    expect(seen.at(-1)).toEqual([labels[0], '…', labels.at(-1)]);
    // The fold only ever deepens as the window narrows.
    const folded = seen.map((s) => (s[1] === '…' ? labels.length - (s.length - 1) : 0));
    expect(folded).toEqual([...folded].sort((a, b) => a - b));
    await resize(1600);
    expect(await drawn()).toEqual(labels);
  });

  it('opens the `…` menu with the folded items, and moves focus to it when a focused item folds away', async () => {
    await path().locator('li > button').nth(1).focus();
    await resize(560);
    await expect.poll(async () => (await drawn())[1]).toBe('…');
    const more = path().locator('button.more');
    expect(await isFocused(more)).toBe(true);
    const folded = labels.slice(1, labels.length - ((await drawn()).length - 2));
    expect(await more.getAttribute('aria-label')).toBe(`${folded.length} more parent elements`);
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu', { name: 'Parent elements' });
    await menu.waitFor();
    expect(await texts(menu.getByRole('menuitem'))).toEqual(folded);
    // Unfolding under the open menu takes its `…` button away, and the menu with it.
    await resize(1600);
    expect(await path().locator('button.more').count()).toBe(0);
    expect(await menu.count()).toBe(0);
    // Focus, which was in the menu, comes back to the selection's own item rather than the page's body.
    await expect
      .poll(() =>
        nav()
          .locator('[aria-current]')
          .evaluate(on((el) => el === document.activeElement))
      )
      .toBe(true);
  });

  it('refolds when the bar itself narrows in a window that keeps its size', async () => {
    await page.addStyleTag({ content: '#root { width: 700px; }' });
    await expect.poll(async () => (await drawn())[1]).toBe('…');
    expect(await whole()).toEqual({ others: true, path: true });
    await page.addStyleTag({ content: '#root { width: auto; }' });
    await fold(labels);
  });

  it('works the folded path from the keyboard: Tab to `…`, choose an ancestor, focus on the new selection', async () => {
    await resize(700);
    await expect.poll(async () => (await drawn())[1]).toBe('…');
    await path().locator('li > button').first().focus();
    await page.keyboard.press('Tab');
    expect(
      await path()
        .locator('button.more')
        .evaluate(on((el) => el === document.activeElement))
    ).toBe(true);
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu', { name: 'Parent elements' });
    await menu.waitFor();
    // The menu opens on its first row, the path's second item.
    await expect
      .poll(() =>
        menu
          .getByRole('menuitem')
          .first()
          .evaluate(on((el) => el.contains(document.activeElement)))
      )
      .toBe(true);
    // Down to the second row, the path's third item, and choose it.
    await page.keyboard.press('ArrowDown');
    await expect
      .poll(() =>
        menu
          .getByRole('menuitem')
          .nth(1)
          .evaluate(on((el) => el.contains(document.activeElement)))
      )
      .toBe(true);
    await page.keyboard.press('Enter');
    expect(await page.evaluate('window.selected()')).toEqual(breadcrumb(state, selection)[2].ref);
    await expect.poll(async () => (await drawn()).at(-1)).toBe(labels[2]);
    await expect.poll(() => menu.count()).toBe(0);
    await expect
      .poll(() =>
        nav()
          .locator('[aria-current]')
          .evaluate(on((el) => el === document.activeElement))
      )
      .toBe(true);
    // Radix's roving focus reaches for a row the chosen ancestor's shorter path removed, and may throw; it does the same
    // on develop with the count-based fold, and the menu still closes and focus still lands as above. Nothing else may.
    errors = errors.filter((m) => !(m.startsWith("Cannot read properties of null (reading 'focus')") && /\bat focusFirst\b/.test(m)));
  });

  it('folds only when it saves room, and keeps the parent while the selection and it fit', async () => {
    const fit = (w: number[], more: number, room: number) =>
      page.evaluate(`window.pathFit(${JSON.stringify(w)}, ${more}, 2, ${room})`) as Promise<number>;
    // Whole when it fits.
    expect(await fit([40, 60, 60, 80], 30, 400)).toBe(Infinity);
    // The parent stays beside the selection while both fit: 40 + 30 + 60 + 80 + 6.
    expect(await fit([40, 60, 60, 80], 30, 216)).toBe(2);
    // Then the selection alone beside the first.
    expect(await fit([40, 60, 60, 80], 30, 215)).toBe(1);
    // Nothing fits: fold to the selection when the ancestors it holds are wider than the `…` button…
    expect(await fit([40, 60, 80], 15, 110)).toBe(1);
    expect(await fit([120, ...Array(10).fill(60), 200], 41, 180)).toBe(1);
    // …never when a short ancestor squeezes better than the button that would replace it.
    expect(await fit([40, 20, 80], 15, 110)).toBe(Infinity);
    expect(await fit([60, 44, 200], 41, 70)).toBe(Infinity);
  });

  it('keeps the measuring copy out of the accessibility tree and off the keyboard', async () => {
    const copy = nav().locator('ol.crumbs-measure');
    expect(await copy.getAttribute('aria-hidden')).toBe('true');
    expect(await copy.evaluate(on((el) => el.inert))).toBe(true);
    expect(await nav().getByRole('button').count()).toBe(labels.length);
    expect(await nav().locator('[aria-current]').count()).toBe(1);
    expect(await copy.evaluate(on((el) => [getComputedStyle(el).visibility, el.getBoundingClientRect().width > 0]))).toEqual([
      'hidden',
      true
    ]);
  });
});
