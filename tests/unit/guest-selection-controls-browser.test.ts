/**
 * The selection's controls for a guest in another computer's live session (#2778), in a real browser: the canvas's
 * selection chip and Layers' rows and menus offer a viewer or a copy editor only what its role can use (Edit text and
 * Inspect, never Edit with AI, a drag, a move, Duplicate, a style, a rename or Delete), and Edit with AI only to a
 * collaborator the host allows AI editing. The same project opened on this computer offers everything.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://guest-selection-controls.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SelectionChip } from ${renderer('panels/Canvas')};`,
  `import { LayersPanel } from ${renderer('panels/LayersPanel')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  'const { role, ai, text, dock } = window.__guest;',
  'const home = state.site.homePageId;',
  // Admitted as `role` to the host's project, shown under its remote opening; or the project on this computer.
  "const remote = role ? { phase: 'admitted', joinId: 'join-1', role, projectName: 'Acme', participants: [] } : { phase: 'idle', ended: null };",
  "const readOnly = role === 'viewer' ? { reason: 'Viewing', canUnlock: false } : role === 'copy-editor' ? { reason: 'Copy only', canUnlock: false, copyOnly: { props: {}, paused: false } } : null;",
  "const remoteAi = role === 'collaborator' ? { joinId: 'join-1', access: { allowed: ai, turnsLeft: null }, turns: [], activeRunId: null } : null;",
  "const selection = { owner: { kind: 'page', id: home }, instancePath: [], nodeId: state.pages[home].rootIds[1] };",
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', layersView: 'layers', dockOpen: dock, rightTab: 'inspect', pageId: home, snapshot: { state, revision: 1, workspaceKey: role ? 'remote:join-1' : 'w1', readOnly }, remote, remoteAi, selection }));",
  'const noop = () => {};',
  "const more = { 'aria-haspopup': 'menu', 'aria-expanded': false, 'data-menu-trigger': 'chip' };",
  "const chip = h(SelectionChip, { box: { left: 0, top: 80, width: 600, height: 200 }, frameWidth: 900, view: null, name: 'Hero', icon: null, parent: null, repeats: 1, repeatsLabel: 'heroes', item: null, sib: { index: 1, count: 3 }, axis: 'vertical', canMove: true, editing: false, onMore: noop, more, onGrip: noop, onWidth: noop, onLostFocus: noop, onDone: noop, onMove: noop, onStep: noop, stepBlocked: null, onEditText: text ? noop : null, onReveal: null });",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h('div', { className: 'side-panel-view' }, h(LayersPanel)), h('div', { id: 'chip', style: { position: 'relative', marginTop: '80px' } }, chip))));",
  'window.store = useStore;'
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
        name: 'guest-selection-controls',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the selection controls did not bundle');
  return chunk.code;
}

type Role = 'collaborator' | 'viewer' | 'copy-editor' | null;

/** What a guest's role may not be offered on the selection (#2778). */
const STRUCTURAL = [
  'Move up',
  'Move down',
  'Move into…',
  'Move to page…',
  'Duplicate',
  'Delete',
  'Copy style',
  'Paste style…',
  'Rename',
  'Copy',
  'Paste',
  'Wrap in Stack',
  'Create component…'
];

describe.skipIf(!browserInstalled)('the selection’s controls for a live session’s guest (#2778)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Acme', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  async function open(role: Role, ai = true, { text = true, dock = false } = {}) {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const guest = JSON.stringify({ role, ai, text, dock });
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__guest = ${guest};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.layers-tree [role="treeitem"][data-owner^="page:"]').first().waitFor();
    await page.locator('#chip .ov-chip').waitFor();
  }

  /** The chip's controls by name, whether it has a drag handle, and whether two separators ever meet. */
  const chip = () =>
    page.evaluate<{ controls: string[]; grip: boolean; doubled: boolean }>(`(() => {
      const el = document.querySelector('#chip .ov-chip');
      const kids = [...el.children];
      return {
        controls: [...el.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')),
        grip: !!el.querySelector('.grip'),
        doubled: kids.some((k, i) => k.classList.contains('chip-sep') && kids[i + 1]?.classList.contains('chip-sep'))
      };
    })()`);
  const sections = () => page.locator('.layers-tree [role="treeitem"][data-owner^="page:"][aria-level="1"]');
  /** The open menu's commands, by their words, without their shortcuts. */
  const menuItems = async () => {
    await page.locator('[role="menu"] [role="menuitem"]').first().waitFor();
    return page.evaluate<string[]>(
      `[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((r) => (r.querySelector('.grow > span, .grow')?.textContent ?? '').replace(/\\s+/g, ' ').trim())`
    );
  };
  const rowMenu = async (n: number) => {
    await sections().nth(n).locator('.layer-name').dispatchEvent('contextmenu');
    const items = await menuItems();
    await page.keyboard.press('Escape');
    await page.locator('[role="menu"]').waitFor({ state: 'detached' });
    return items;
  };
  const has = (items: string[], label: string) => items.includes(label);

  it('offers every command on this computer’s own project', async () => {
    await open(null);
    const c = await chip();
    expect(c.controls).toEqual(
      expect.arrayContaining(['Edit with AI…', 'Edit text', 'Inspect', 'Move up', 'Move down', 'Duplicate', 'More actions'])
    );
    expect(c.grip).toBe(true);
    const items = await rowMenu(1);
    for (const label of ['Inspect', 'Edit with AI…', 'Move up', 'Duplicate', 'Delete', 'Rename'])
      expect(has(items, label), label).toBe(true);
    expect(await sections().nth(1).getAttribute('draggable')).toBe('true');
    // Each row has its eye, and F2 renames the row picked.
    expect(await page.locator('.layers-tree .layer-eye:not(.layer-hider)').count()).toBeGreaterThan(0);
    await sections().nth(1).locator('.layer-name').click();
    await page.keyboard.press('F2');
    await page.locator('.layers-tree input').waitFor();
  });

  it('steps Edit with AI aside while the AI column shows aimed at the selection, and offers it again once the AI is aimed elsewhere (#3357)', async () => {
    await open(null);
    expect((await chip()).controls).toContain('Edit with AI…');
    const ai = (patch: string) => page.evaluate(`window.store.setState(${patch})`);
    // The AI column showing, its next edit about the selection, as a pick leaves it: nothing for the button to add.
    await ai(`{ aiOpen: true, dockOpen: false, chatMode: 'edit', chatContextEnabled: { page: true, scope: 'selection' } }`);
    await expect.poll(async () => (await chip()).controls).not.toContain('Edit with AI…');
    // Inspect stays, the way to the Inspector in the AI's place, with no separator left doubled.
    expect(await chip()).toMatchObject({ controls: expect.arrayContaining(['Edit text', 'Inspect']), doubled: false });
    // Asking a question, or set to the page, the AI is not aimed at it: the button aims it there again.
    await ai(`{ chatMode: 'ask' }`);
    await expect.poll(async () => (await chip()).controls).toContain('Edit with AI…');
    await ai(`{ chatMode: 'edit', chatContextEnabled: { page: true, scope: 'page' } }`);
    await expect.poll(async () => (await chip()).controls).toContain('Edit with AI…');
    await page.locator('#chip button[aria-label="Edit with AI…"]').click();
    await expect.poll(async () => (await chip()).controls).not.toContain('Edit with AI…');
    expect(
      await page.evaluate(
        `(() => { const s = window.store.getState(); return { aiOpen: s.aiOpen, mode: s.chatMode, scope: s.chatContextEnabled.scope }; })()`
      )
    ).toEqual({ aiOpen: true, mode: 'edit', scope: 'selection' });
    // With the AI hidden, the button is back.
    await ai(`{ aiOpen: false, dockOpen: true }`);
    await expect.poll(async () => (await chip()).controls).toContain('Edit with AI…');
  });

  it.each<Role>(['copy-editor', 'viewer'])(
    'offers a %s Edit text and Inspect alone, with no AI, drag, move, copy, style or delete',
    async (role) => {
      await open(role);
      const c = await chip();
      expect(c.controls).toEqual(['Edit text', 'Inspect', 'More actions']);
      expect(c.grip).toBe(false);
      expect(c.doubled).toBe(false);
      const items = await rowMenu(1);
      expect(items).toEqual(['Inspect']);
      expect(items).not.toContain('Edit with AI…');
      for (const label of STRUCTURAL) expect(items, label).not.toContain(label);
      expect(items.some((i) => /^(Hide|Show|Also hide)\b/.test(i))).toBe(false);
      // Nothing in Layers is dragged, hidden or renamed.
      expect(await sections().nth(1).getAttribute('draggable')).not.toBe('true');
      expect(await page.locator('.layers-tree .layer-eye:not(.layer-hider)').count()).toBe(0);
      await sections().nth(1).locator('.layer-name').click();
      await page.keyboard.press('F2');
      expect(await page.locator('.layers-tree input').count()).toBe(0);
    }
  );

  it('gives a copy editor no group commands for layers selected together, and a member’s own menu', async () => {
    await open('copy-editor');
    await sections().nth(0).locator('.layer-name').click();
    await sections()
      .nth(1)
      .locator('.layer-name')
      .click({ modifiers: ['Shift'] });
    await page.locator('.layers-picked').waitFor();
    expect(await page.locator('.layers-picked-actions').count()).toBe(0);
    expect(await rowMenu(1)).toEqual(['Inspect']);
    // The keyboard's way to a member's menu (Shift+F10) is its own too, and Escape gives the row its focus back.
    await sections().nth(1).focus();
    await page.keyboard.press('Shift+F10');
    expect(await menuItems()).toEqual(['Inspect']);
    await page.keyboard.press('Escape');
    await page.locator('[role="menu"]').waitFor({ state: 'detached' });
    const row = await sections().nth(1).getAttribute('data-node');
    await expect.poll(() => page.evaluate(`document.activeElement?.closest('[role="treeitem"]')?.dataset.node ?? null`)).toBe(row);
  });

  it('leaves no separator standing alone when a copy editor’s chip has nothing between its name and More actions', async () => {
    await open('copy-editor', true, { text: false, dock: true });
    const c = await chip();
    expect(c.controls).toEqual(['More actions']);
    expect(c.doubled).toBe(false);
  });

  it('closes a collaborator’s open menu when the host makes it a copy editor', async () => {
    await open('collaborator', true);
    await sections().nth(1).locator('.layer-name').dispatchEvent('contextmenu');
    expect(await menuItems()).toContain('Duplicate');
    await page.evaluate(
      `window.store.setState((s) => ({ remote: { ...s.remote, role: 'copy-editor' }, snapshot: { ...s.snapshot, readOnly: { reason: 'Copy only', canUnlock: false, copyOnly: { props: {}, paused: false } } } }))`
    );
    await page.locator('[role="menu"]').waitFor({ state: 'detached' });
  });

  it('offers a collaborator the structure, and Edit with AI only while the host allows it', async () => {
    await open('collaborator', true);
    expect((await chip()).controls).toEqual(expect.arrayContaining(['Edit with AI…', 'Move up', 'Duplicate']));
    expect(has(await rowMenu(1), 'Edit with AI…')).toBe(true);
    await page.context().close();
    await open('collaborator', false);
    const c = await chip();
    expect(c.controls).not.toContain('Edit with AI…');
    expect(c.controls).toEqual(expect.arrayContaining(['Move up', 'Duplicate']));
    const items = await rowMenu(1);
    expect(has(items, 'Edit with AI…')).toBe(false);
    expect(has(items, 'Move up')).toBe(true);
  });
});
